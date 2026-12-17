// Inquiries that arrive without anyone typing them in:
//  - Resend inbound email: the client emails your Resend receiving address, Resend calls our webhook,
//    we fetch the email body and turn it into a quote (cache -> rules -> AI).
//  - Any other forwarder (Zapier, Make, Gmail script): POST {from, name, subject, text} with INTAKE_SECRET.
const crypto = require('crypto');
const { providerFetch } = require('./urls');

const RESEND_KEY = process.env.RESEND_API_KEY || '';
const WEBHOOK_SECRET = process.env.RESEND_WEBHOOK_SECRET || '';
const INTAKE_SECRET = process.env.INTAKE_SECRET || '';

const bad = (msg, code = 400) => Object.assign(new Error(msg), { code });

// Resend signs webhooks with Svix: HMAC-SHA256 over "<svix-id>.<svix-timestamp>.<raw body>",
// keyed with the base64 part of the whsec_ secret; svix-signature holds space-separated "v1,<base64>" values.
function verifySvix(raw, headers) {
  if (!WEBHOOK_SECRET) throw bad('RESEND_WEBHOOK_SECRET is not set', 401);
  const id = headers['svix-id'], ts = headers['svix-timestamp'], sig = headers['svix-signature'];
  if (!id || id.length > 200 || !ts || !sig) throw bad('Missing webhook signature', 401);
  if (!/^\d{1,12}$/.test(ts) || Math.abs(Date.now() / 1000 - Number(ts)) > 300) throw bad('Webhook timestamp too old', 401);
  const key = Buffer.from(WEBHOOK_SECRET.replace(/^whsec_/, ''), 'base64');
  const expected = crypto.createHmac('sha256', key).update(`${id}.${ts}.${raw}`).digest();
  const ok = String(sig).split(' ').some((part) => {
    const [version, b64] = part.split(',');
    if (version !== 'v1') return false;
    const got = Buffer.from(b64 || '', 'base64');
    return got.length === expected.length && crypto.timingSafeEqual(got, expected);
  });
  if (!ok) throw bad('Webhook signature does not match', 401);
}

function checkSecret(headers) {
  const given = headers['x-intake-secret'] || '';
  if (!INTAKE_SECRET || Buffer.byteLength(given) !== Buffer.byteLength(INTAKE_SECRET) || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(INTAKE_SECRET))) throw bad('Wrong or missing intake secret', 401);
}

// "Rohit Mehra <rohit@mehratraders.in>" -> { name, email }
function parseAddress(s) {
  const str = String(s || '').trim();
  const m = str.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
  const email = (m ? m[2] : str).trim().toLowerCase();
  let name = m ? m[1].trim() : '';
  if (!name) name = email.split('@')[0].replace(/[._-]+/g, ' ').replace(/\d+/g, '').trim().replace(/\b\w/g, (c) => c.toUpperCase()) || 'Client';
  return { name, email };
}

const FREE_MAIL = /^(gmail|googlemail|yahoo|ymail|hotmail|outlook|live|icloud|me|aol|proton|protonmail|rediffmail|zoho)\./i;
function companyFromEmail(email) {
  const domain = String(email).split('@')[1] || '';
  if (!domain || FREE_MAIL.test(domain)) return '';
  const base = domain.split('.')[0];
  return base.charAt(0).toUpperCase() + base.slice(1);
}

const htmlToText = (h) => String(h || '').replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d)>/gi, '\n').replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"');

// Keep only what the client wrote: drop quoted replies, forwarded history and the usual signature line
function cleanBody(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  const out = [];
  for (const line of lines) {
    if (/^\s*>/.test(line)) continue;
    if (/^\s*On .+wrote:\s*$/i.test(line) || /^-{2,}\s*(Original|Forwarded) Message/i.test(line) || /^\s*From:\s.+/i.test(line) && out.length) break;
    if (/^\s*--\s*$/.test(line)) break;
    if (/^\s*Sent from my /i.test(line)) continue;
    out.push(line);
  }
  return out.join('\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

async function fetchReceived(emailId) {
  if (!RESEND_KEY) throw bad('RESEND_API_KEY is not set', 500);
  if (typeof emailId !== 'string' || !/^[a-zA-Z\d_-]{1,128}$/.test(emailId)) throw bad('Invalid email reference');
  const r = await providerFetch('resend', `https://api.resend.com/emails/receiving/${emailId}`, {
    headers: { Authorization: `Bearer ${RESEND_KEY}` },
  });
  const out = await r.json().catch(() => ({}));
  if (!r.ok) throw bad('The incoming email could not be read.', 502);
  return out;
}

// Turn a received email into the body createQuote() expects
function inquiryFromEmail({ from, subject, text, html }) {
  const who = parseAddress(from);
  const body = cleanBody(text || htmlToText(html));
  const message = [subject && !/^(re|fwd?):?\s*$/i.test(subject) ? subject : '', body].filter(Boolean).join('\n\n');
  return { name: who.name, email: who.email, company: companyFromEmail(who.email), source: 'email', text: message };
}

module.exports = { verifySvix, checkSecret, parseAddress, inquiryFromEmail, fetchReceived, cleanBody };
