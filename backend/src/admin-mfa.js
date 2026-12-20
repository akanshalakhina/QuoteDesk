// Administrator verification only. No API keys, provider responses or OTPs are logged.
const crypto = require('node:crypto');
const db = require('./db');
const { digest } = require('./operations');
const { suppression } = require('./emailcheck');
const { providerFetch } = require('./urls');

const error = (message, code) => Object.assign(new Error(message), { code });
const value = name => String(process.env[name] || '').trim().toLowerCase();
const address = /^[^\s@<>"'`(),;:\\[\]]{1,64}@[^\s@<>"'`(),;:\\[\]]+\.[^\s@<>"'`(),;:\\[\]]{2,}$/;
const validAddress = text => typeof text === 'string' && text.length <= 254 && address.test(text);

function mailConfig() {
  const key = (process.env.RESEND_API_KEY || '').trim().replace(/^['"]|['"]$/g, '').replace(/^Bearer\s+/i, '');
  const from = (process.env.EMAIL_FROM || '').trim();
  const enclosed = from.match(/^[^<>,;\r\n]+<([^<>]+)>$/);
  if (!key || /\s/.test(key) || !validAddress(enclosed ? enclosed[1] : from)) return null;
  return { key, from };
}

// Unknown runtimes and unrecognised values keep the code on; only an explicit 'false' opts out.
// Vercel identifies Preview explicitly even when its build runs in production mode.
function policy() {
  const deployment = value('VERCEL_ENV');
  const target = value('VERCEL_TARGET_ENV');
  const node = value('NODE_ENV');
  const hosted = !!(value('VERCEL') || deployment || target);
  const nonProduction = hosted
    ? ['preview', 'development'].includes(deployment) && target !== 'production'
    : ['development', 'staging', 'test'].includes(node);
  // On by default everywhere. The deployment owner can explicitly switch the
  // login email code off with ADMIN_EMAIL_OTP_ENABLED=false (e.g. for testing).
  const mandatory = !!value('RAILWAY_ENVIRONMENT_ID') || !nonProduction;
  const enabled = value('ADMIN_EMAIL_OTP_ENABLED') !== 'false';
  return { mandatory, enabled, mailReady: !!mailConfig() };
}

const ttl = db.otpLife;
const purposes = Object.freeze({
  login: 'sign-in',
  recovery: 'password reset',
  change: 'account change',
  address: 'new email confirmation',
  test: 'delivery check',
});

async function send(to, subject, text, timeout = 9000, deliveryKey = `admin-${crypto.randomUUID()}`) {
  const cfg = mailConfig();
  if (!cfg || !validAddress(to) || suppression(to)) return false;
  try {
    const response = await providerFetch('resend', 'https://api.resend.com/emails', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeout),
      headers: {
        Authorization: `Bearer ${cfg.key}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': deliveryKey,
      },
      body: JSON.stringify({ from: cfg.from, to: [to], subject, text }),
    });
    if (!response.ok) return false;
    const accepted = await response.json();
    return typeof accepted?.id === 'string' && !!accepted.id.trim();
  } catch {
    // Neither network exceptions nor provider bodies belong in application errors.
    return false;
  }
}

// The browser keeps an opaque nonce in a short-lived HttpOnly cookie. Combine
// it with the server-only verifier to derive a per-challenge MAC key. Neither
// that key nor an OTP appears in API JSON, audit records or the challenge store.
function proof(nonce, purpose, context, code) {
  const key = crypto.createHmac('sha256', db.principal().admin.passHash)
    .update('quotedesk:admin:challenge:v2:').update(nonce, 'hex').digest();
  const mac = (label, input) => crypto.createHmac('sha256', key)
    .update(JSON.stringify(['quotedesk:admin:v2', purpose, label, input])).digest('hex');
  return [mac('id', null), mac('context', context), mac('code', code)];
}

async function issue(purpose, context, to) {
  const action = purposes[purpose];
  if (!action || !mailConfig() || !validAddress(to)) {
    throw error('Admin email verification is not configured. Contact the workspace owner.', 502);
  }
  const nonce = crypto.randomBytes(32).toString('hex');
  const code = crypto.randomInt(1000000).toString().padStart(6, '0');
  const [id, ctx, digest] = proof(nonce, purpose, context, code);
  if (!await db.reserveOtp(id, ctx, digest, purpose)) {
    throw error('A code was requested recently. Use the latest email or try again later.', 429);
  }
  const delivered = await send(to, `QuoteDesk admin ${action} code`,
    `Your QuoteDesk admin ${action} code is ${code}. It expires in ${ttl / 60} minutes. ` +
    'Do not share it. If you did not request this code, contact the workspace owner.');
  if (!delivered) {
    await db.cancelOtp(id, purpose);
    throw error('Could not send the verification code. Check delivery with the workspace owner.', 502);
  }
  return nonce;
}

async function verify(purpose, context, nonce, code) {
  if (!nonce || !/^[a-f0-9]{64}$/.test(nonce)) return false;
  const submitted = typeof code === 'string' && /^\d{6}$/.test(code) ? code : 'invalid';
  return db.consumeOtp(...proof(nonce, purpose, context, submitted), purpose);
}

// A notification is not an authentication factor. Only send it after the account
// mutation is durable; never prompt the user to repeat a committed change.
async function notify(to, event) {
  if (!mailConfig()) return false;
  const messages = {
    password: 'The administrator password was changed.',
    reset: 'The administrator password was reset. All administrator devices were signed out.',
    email: 'The administrator sign-in email was changed.',
    created: 'A new single-use administrator recovery code was registered.',
    used: 'A saved recovery code was used to sign in. It can no longer be used.',
  };
  // The caller has finished updating its snapshot. Do not hold the workspace
  // write lock while waiting for delivery of this informational message.
  await db.settle();
  return send(to, 'QuoteDesk administrator security notice',
    `${messages[event]} If this was not you, contact the workspace owner immediately.`, 4000);
}

// A team invitation contains only the public sign-in address. It is never
// an access token. The named Google account still has to be approved at use.
function sendStaffInvite(email, base, workspaceId) {
  const subject = 'Your QuoteDesk staff workspace is ready';
  const text = [
    'An administrator has set up your private staff workspace in QuoteDesk.', '',
    'Open the site and sign in with the Google account that received this invitation:',
    `${base}/?access=account#overview`, '',
    'If you work with multiple businesses, choose the appropriate staff workspace in the menu.',
    'You do not need an administrator password. If you did not expect this, contact your administrator.',
  ].join('\n');
  const key = digest('staff invitation', db.workspaceId(), workspaceId, email, base,
    new Date(Date.now()).toISOString().slice(0, 10));
  return send(email, subject, text, 7000, 'qd-invite-' + key);
}

// Automatic admin reminders use the same approved sender and a durable key for each inbox.
function sendDigest(to, subject, text, deliveryKey) {
  return send(to, subject, text, 7000, deliveryKey);
}
module.exports = { policy, validAddress, issue, verify, notify, ttl, sendDigest, sendStaffInvite };
