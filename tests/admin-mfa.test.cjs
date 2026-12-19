// Local admin journeys only. This process owns its data folder, synthetic
// identities, test clock and mail sink. No deployment or external APIs.
const { test, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

for (const key of Object.keys(process.env)) {
  if (/^(ADMIN_|AUTH0_|TEAM_|GOOGLE_|VERCEL|KV_REST_|QD_STORAGE|RAILWAY_|SUPABASE_|UPSTASH_|REDIS_|RESEND_|EMAIL_|RAZORPAY_|UPI_|COMPANY_|ANTHROPIC_|OPENROUTER_|INTAKE_|PUBLIC_URL|DATA_DIR|TRUST_PROXY)/i.test(key)) {
    delete process.env[key];
  }
}
const scratch = fs.mkdtempSync(path.join(__dirname, '..', '.audit-test-admin-'));
const random = () => crypto.randomBytes(24).toString('hex');
const admin = 'owner@fixture.invalid';
const password = random() + 'Z7';
const mailKey = random();
const sender = 'QuoteDesk <mail@fixture.invalid>';
Object.assign(process.env, {
  DATA_DIR: scratch, PUBLIC_URL: 'https://fixture.invalid',
  ADMIN_EMAIL: admin, ADMIN_PASSWORD: password,
});
const sendLocal = global.fetch;
const messages = [];
const responses = [];
let provider;
let jar;
let clock;
let origin;
let generateRecovery;
const realNow = Date.now;
const advance = ms => { clock += ms; };
const mailRequests = () => messages.filter(row => row.subject.endsWith('code'));
function readCode() {
  const match = mailRequests().at(-1)?.text.match(/\b(\d{6})\b/);
  if (!match) throw new Error('Expected a synthetic confirmation email');
  return match[1];
}

global.fetch = async (url, opts) => {
  if (String(url) !== 'https://api.resend.com/emails') throw new Error('No external connections allowed');
  const payload = JSON.parse(opts.body);
  messages.push(payload);
  if (provider === 'unavailable') throw new Error('Mail delivery unavailable');
  if (provider === 'refused') return Response.json({ message: mailKey }, { status: 403 });
  if (provider === 'incomplete') return Response.json({});
  return Response.json({ id: random() });
};
const db = require('../backend/src/db');
const mfa = require('../backend/src/admin-mfa');
const sec = require('../backend/src/security');
const server = http.createServer(require('../backend/server'));
const empty = structuredClone(db.load());

before(async () => {
  ({ generateRecovery } = await import('../frontend/js/views/admin.js'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = `http://127.0.0.1:${server.address().port}`;
  clock = realNow();
  Date.now = () => clock;
});
beforeEach(() => {
  for (const key of ['VERCEL', 'VERCEL_ENV', 'VERCEL_TARGET_ENV']) delete process.env[key];
  delete process.env.ADMIN_EMAIL_OTP_ENABLED;
  Object.assign(process.env, {
    NODE_ENV: 'production',
    RESEND_API_KEY: mailKey, EMAIL_FROM: sender,
  });
  // Advance past every fixture quota between independent user journeys.
  advance(16 * 60000);
  messages.length = 0;
  responses.length = 0;
  provider = 'accepted';
  jar = new Map();
  const store = db.load();
  for (const key of Object.keys(store)) delete store[key];
  Object.assign(store, structuredClone(empty));
  db.save();
});
afterEach(() => {
  const output = JSON.stringify([db.load().audit, responses]);
  for (const secret of [password, mailKey]) assert.ok(!output.includes(secret), 'Private fixture data must stay out of responses and audit');
  for (const message of mailRequests()) {
    const digits = message.text.match(/code is (\d{6})\./)?.[1];
    assert.ok(digits && !output.includes(`"${digits}"`), 'Do not return an email code');
  }
});
after(async () => {
  global.fetch = sendLocal;
  Date.now = realNow;
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  fs.rmSync(scratch, { recursive: true, force: true });
});

async function request(route, body, expected = 200, method = 'POST') {
  const response = await sendLocal(origin + route, {
    method, redirect: 'error',
    headers: {
      'Content-Type': 'application/json', 'X-Requested-With': 'quotedesk',
      Cookie: [...jar.values()].join('; '),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  for (const line of response.headers.getSetCookie()) {
    const pair = line.split(';')[0];
    const key = pair.split('=')[0];
    if (key.startsWith('qd_mfa_')) assert.ok(line.includes('HttpOnly') && line.includes('SameSite=Strict'));
    if (pair.endsWith('=')) jar.delete(key);
    else jar.set(key, pair);
  }
  const data = await response.json();
  responses.push(data);
  assert.equal(response.status, expected, `Expected ${expected}, got ${response.status} in ${route}`);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return data;
}
const login = (expected = 200, options = {}) => request('/api/auth/direct/login', { email: admin, password, ...options }, expected);
const adminView = () => request('/api/admin/settings', undefined, 200, 'GET');
async function enterAdmin() {
  const start = await login();
  assert.deepEqual(Object.keys(start).sort(), ['expiresInSeconds', 'step']);
  assert.equal(start.step, 'email-otp');
  assert.equal(start.expiresInSeconds, 300);
  assert.equal(jar.has('qd_session'), false);
  const done = await request('/api/auth/direct/email-otp', { code: readCode() });
  assert.equal(done.ok, true);
  assert.equal(jar.has('qd_mfa_login'), false);
  assert.equal(jar.has('qd_session'), true);
}
async function registerCode() {
  const { verifier, display } = await generateRecovery();
  const input = { current: password, verifier };
  const path = '/api/admin/recovery-code';
  assert.equal((await request(path, input)).step, 'email-otp');
  const done = await request(path, { ...input, code: readCode() });
  assert.equal(done.ok, true);
  assert.equal(done.notified, true);
  const record = db.load().admin;
  assert.ok(record.recoveryHash.startsWith('scrypt$'));
  assert.equal(Date.parse(done.expiresAt) - clock, 365 * 86400000);
  const saved = JSON.stringify([responses, messages, db.load()]);
  assert.ok(![display, display.replaceAll('-', ''), verifier].some(v => saved.includes(v)), 'Recovery material must stay private');
  return display;
}

test('production and unknown environments use email codes unless the owner explicitly opts out', () => {
  assert.equal(mfa.policy().mandatory, true);
  assert.equal(mfa.policy().enabled, true);
  delete process.env.NODE_ENV;
  assert.equal(mfa.policy().enabled, true);
  Object.assign(process.env, { VERCEL_ENV: 'production', NODE_ENV: 'development' });
  assert.equal(mfa.policy().enabled, true);
  process.env.ADMIN_EMAIL_OTP_ENABLED = 'unknown';
  assert.equal(mfa.policy().enabled, true);
  process.env.ADMIN_EMAIL_OTP_ENABLED = 'false';
  assert.equal(mfa.policy().enabled, false, 'An explicit opt-out by the deployment owner is honoured');
  delete process.env.ADMIN_EMAIL_OTP_ENABLED;
  process.env.VERCEL_ENV = 'preview';
  process.env.VERCEL_TARGET_ENV = 'production';
  assert.equal(mfa.policy().enabled, true);
});

test('only an explicit non-production opt-out permits password-only sign-in', async () => {
  for (const environment of ['development', 'staging', 'test']) {
    process.env.NODE_ENV = environment;
    delete process.env.ADMIN_EMAIL_OTP_ENABLED;
    assert.equal(mfa.policy().enabled, true);
    process.env.ADMIN_EMAIL_OTP_ENABLED = 'unknown';
    assert.equal(mfa.policy().enabled, true);
    process.env.ADMIN_EMAIL_OTP_ENABLED = 'false';
    assert.equal(mfa.policy().enabled, false);
  }
  process.env.VERCEL_ENV = 'preview';
  assert.equal(mfa.policy().enabled, false);
  delete process.env.VERCEL_ENV;
  delete process.env.RESEND_API_KEY;
  assert.equal((await login()).ok, true);
  assert.equal((await adminView()).security.emailOtp, false);
  assert.equal(messages.length, 0);
  // Turning email codes back on ends sessions that signed in with a password only.
  delete process.env.ADMIN_EMAIL_OTP_ENABLED;
  process.env.NODE_ENV = 'production';
  const me = await request('/api/team/me', undefined, 200, 'GET');
  assert.equal(me.admin, false);
});

test('correct credentials in production wait for a confirmed email; wrong credentials do not send mail', async () => {
  await login(401, { password: random() });
  assert.equal(messages.length, 0);
  await enterAdmin();
  const settings = (await adminView()).security;
  assert.ok(settings.mandatory && settings.emailOtp && settings.mailReady);
  assert.equal(settings.recoverySet, false);
  assert.equal(db.load().sessions.length, 1);
  assert.equal(db.load().sessions[0].factor, 'email');
});

test('the deployment owner can move a saved administrator to a new mailbox once', async () => {
  await enterAdmin();
  const moved = 'new.owner@fixture.invalid';
  const movedPassword = random() + 'Q9';
  Object.assign(process.env, { ADMIN_RESET_FROM: admin, ADMIN_EMAIL: moved, ADMIN_PASSWORD: movedPassword });
  try {
    jar = new Map();
    await request('/api/auth/direct/login', { email: moved, password: random() }, 401);
    assert.equal(db.load().admin.email, admin, 'A wrong deployment password must not move the account');
    advance(16 * 60000);
    const start = await request('/api/auth/direct/login', { email: moved, password: movedPassword });
    assert.equal(start.step, 'email-otp');
    assert.deepEqual(mailRequests().at(-1).to, [moved], 'The code goes to the new mailbox');
    await request('/api/auth/direct/email-otp', { code: readCode() });
    assert.equal(db.load().admin.email, moved);
    assert.equal(db.load().sessions.length, 1, 'Earlier administrator sessions end');
    assert.ok(db.load().audit.some(row => row.type === 'admin_reset'));
    jar = new Map();
    await request('/api/auth/direct/login', { email: admin, password }, 401);
    advance(16 * 60000);
    assert.equal((await request('/api/auth/direct/login', { email: moved, password: movedPassword })).step, 'email-otp');
    assert.equal(db.load().audit.filter(row => row.type === 'admin_reset').length, 1, 'The switch runs once');
  } finally {
    Object.assign(process.env, { ADMIN_EMAIL: admin, ADMIN_PASSWORD: password });
    delete process.env.ADMIN_RESET_FROM;
  }
});

test('missing key, missing sender or malformed sender blocks admin login', async () => {
  delete process.env.RESEND_API_KEY;
  await login(502);
  process.env.RESEND_API_KEY = mailKey;
  delete process.env.EMAIL_FROM;
  await login(502);
  process.env.EMAIL_FROM = 'not-an-email';
  await login(502);
  assert.equal(jar.size, 0);
  assert.equal(messages.length, 0);
  assert.equal(mfa.policy().mailReady, false);
  assert.equal(db.load().sessions.length, 0);
});

test('Resend rejection, incomplete response and network outage do not issue a challenge or session', async () => {
  for (const mode of ['refused', 'incomplete', 'unavailable']) {
    provider = mode;
    await login(502);
    assert.equal(jar.size, 0);
    assert.equal(db.load().sessions.length, 0);
    advance(61000);
  }
  assert.equal(fs.existsSync(path.join(scratch, 'outbox')), false);
  provider = 'accepted';
  await enterAdmin();
});

test('a test email is confirmed by the recipient, not by Resend acceptance', async () => {
  Object.assign(process.env, { NODE_ENV: 'staging', ADMIN_EMAIL_OTP_ENABLED: 'false' });
  await login();
  const route = '/api/admin/test-delivery';
  const start = await request(route, { current: password });
  assert.equal(start.step, 'email-otp');
  assert.equal((await adminView()).security.deliveryCheckedAt, null);
  const result = await request(route, { code: readCode() });
  assert.equal(result.ok, true);
  assert.ok((await adminView()).security.deliveryCheckedAt);
});

test('password change requires current password, fresh code and exact pending change', async () => {
  await enterAdmin();
  const before = db.load().admin.passHash;
  const next = random() + 'X8';
  const route = '/api/admin/password';
  await request(route, { current: random(), next }, 400);
  assert.equal(mailRequests().length, 1);
  const pending = await request(route, { current: password, next });
  assert.equal(pending.step, 'email-otp');
  assert.ok(db.load().admin.passHash === before);
  const code = readCode();
  await request(route, { current: password, next: random() + 'Y8', code }, 400);
  assert.ok(db.load().admin.passHash === before);
  const done = await request(route, { next, code });
  assert.ok(done.ok && done.notified);
  assert.ok(db.load().admin.passHash !== before);
  assert.ok(!JSON.stringify([db.load(), messages, responses]).includes(next));
  assert.equal(db.load().sessions.length, 1);
  assert.equal((await adminView()).security.emailOtp, true);
});

test('admin email changes require confirmation in both inboxes and retire the old recovery credential', async () => {
  await enterAdmin();
  await registerCode();
  advance(61000);
  const path = '/api/admin/email';
  const input = { current: password, next: 'new-owner@fixture.invalid' };
  assert.equal((await request(path, input)).step, 'email-otp');
  assert.equal(mailRequests().at(-1).to[0], admin);
  const pending = await request(path, { ...input, code: readCode() });
  assert.equal(pending.step, 'new-email-otp');
  assert.equal(mailRequests().at(-1).to[0], input.next);
  assert.equal(db.load().admin.email, admin);
  const done = await request(path, { next: input.next, addressCode: readCode() });
  assert.ok(done.ok && done.notified);
  assert.equal(messages.at(-1).to[0], admin);
  const record = (await adminView()).security;
  assert.equal(record.email, input.next);
  assert.equal(record.recoverySet, false);
});

test('workspace membership and UPI destination wait for separate fresh confirmations', async () => {
  await enterAdmin();
  const members = { current: password, members: ['staff@fixture.invalid'] };
  const staffPath = '/api/admin/google-members';
  assert.equal((await request(staffPath, members, 200, 'PUT')).step, 'email-otp');
  assert.equal((await adminView()).google.members.length, 0);
  const approved = await request(staffPath, { ...members, code: readCode() }, 200, 'PUT');
  assert.equal(approved.google.members.length, 1);
  advance(61000);
  const payment = { current: password, upiId: 'fixture@bank', qrMinutes: 5 };
  const payPath = '/api/admin/payment';
  assert.equal((await request(payPath, payment, 200, 'PUT')).step, 'email-otp');
  assert.notEqual((await adminView()).payment.upiId, payment.upiId);
  const confirmed = await request(payPath, { ...payment, code: readCode() }, 200, 'PUT');
  assert.equal(confirmed.payment.upiId, payment.upiId);
});

test('a saved code with the password is an explicit one-use second factor during a mail outage', async () => {
  await enterAdmin();
  const display = await registerCode();
  await request('/api/auth/logout', {});
  advance(61000);
  provider = 'unavailable';
  await login(502);
  assert.equal(db.load().sessions.length, 0);
  const done = await login(200, { backup: display });
  assert.ok(done.ok && done.replaceRecovery && !done.notified);
  const settings = (await adminView()).security;
  assert.ok(settings.emailOtp && !settings.recoverySet);
  assert.equal(db.load().admin.recoveryHash, undefined);
  assert.ok(!JSON.stringify([responses, messages, db.load()]).includes(display));
  await request('/api/auth/logout', {});
  await login(401, { backup: display });
  assert.equal(db.load().sessions.length, 0);
});

test('a forgotten password cannot be reset by a recovery code without email confirmation', async () => {
  await enterAdmin();
  const backup = await registerCode();
  await request('/api/auth/logout', {});
  const before = db.load().admin.passHash;
  provider = 'refused';
  await request('/api/auth/recovery/start', { email: admin, backup }, 502);
  assert.ok(db.load().admin.passHash === before);
  assert.ok(db.load().admin.recoveryHash);
  assert.equal(db.load().sessions.length, 0);
  assert.ok(!JSON.stringify([responses, db.load()]).includes(backup));
});

test('replacement retires the previous code, and the new recovery code expires', async () => {
  await enterAdmin();
  const first = await registerCode();
  advance(61000);
  const replacement = await registerCode();
  await request('/api/auth/logout', {});
  await login(401, { backup: first });
  advance(366 * 86400000);
  await login(401, { backup: replacement });
  assert.equal(db.load().sessions.length, 0);
  assert.equal(sec.adminSecurity(db.load().admin).recoverySet, false);
});

// Public RFC 6238 Appendix B test identity, not an account or external device.
// The SHA-1 vector at 2,000,000,000 seconds ends in 279037.
test('an opted-in owner pairs an app after recovery and email verification', async t => {
  process.env.QD_TOTP_KEY = crypto.randomBytes(32).toString('hex');
  const bytes = crypto.randomBytes;
  t.mock.method(crypto, 'randomBytes', size => size === 20 ? Buffer.from('12345678901234567890') : bytes(size));
  clock = 2000000000000 - 65000;
  await enterAdmin();
  await registerCode();
  advance(65000);
  const path = '/api/admin/authenticator';
  const challenge = await request(path,{operation:'enroll',current:password});
  assert.equal(challenge.step, 'email-otp');
  const setup = await request(path,{operation:'enroll',code:readCode()});
  assert.ok(setup.image?.startsWith('data:image/png;base64,'));
  assert.equal((await adminView()).security.authenticator, false);
  await request(path,{operation:'activate',appCode:'279037'});
  assert.equal((await adminView()).security.authenticator, true);
  const saved = db.load();
  assert.ok(saved.admin.authenticator.encrypted && !saved.sessions[0].enrollment);
  assert.ok(!JSON.stringify(saved).includes(setup.image));
  assert.equal(saved.admin.authenticator.used, Math.floor(clock / 30000));
  await request('/api/auth/logout',{});
  clock = 20000000000000;
  // Second published SHA-1 vector, to exercise the complete app + email login.
  const signin = await login(200, { appCode: '353130' });
  assert.equal(signin.step,'email-otp');
  assert.equal((await request('/api/auth/direct/email-otp', { code:readCode() })).ok,true);
  delete process.env.QD_TOTP_KEY;
});

test('standalone password guesses are capped per account without locking team sign-in', async () => {
  clock = 30000000000000;
  for (let i = 0; i < 10; i++) await request('/api/auth/direct/login', { email: admin, password: random() }, 401);
  assert.equal(db.load().directFails.count, 10);
  assert.equal(db.load().loginFails?.count || 0, 0, 'shared account lockout is untouched');
  advance(16 * 60000);
  db.load().directFails = { count: 10, at: clock };
  const blocked = await request('/api/auth/direct/login', { email: admin, password }, 429);
  assert.match(blocked.error, /Too many wrong attempts/);
  advance(16 * 60000);
  assert.equal((await login()).step, 'email-otp');
  assert.equal(db.load().directFails, undefined);
});
