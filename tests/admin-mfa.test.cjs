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
const keys = [];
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
  keys.push(opts.headers['Idempotency-Key']);
  if (provider === 'unavailable') throw new Error('Mail delivery unavailable');
  if (provider === 'refused') return Response.json({ message: mailKey }, { status: 403 });
  if (provider === 'incomplete') return Response.json({});
  return Response.json({ id: random() });
};
const fixture = require('./owner-fixture.cjs');
const identity = fixture.install(admin);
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
    NODE_ENV: 'production', ADMIN_EMAIL_OTP_ENABLED: 'true',
    RESEND_API_KEY: mailKey, EMAIL_FROM: sender,
  });
  // Advance past every fixture quota between independent user journeys.
  advance(16 * 60000);
  delete process.env.CRON_SECRET;
  keys.length = 0;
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
const nextApp = () => {
  advance(31000);
  return fixture.appCode();
};
const login = () => request('/api/auth/login', { appCode: nextApp() });
const getStatus = () => request('/api/team/me', undefined, 200, 'GET');
const adminView = () => request('/api/admin/settings', undefined, 200, 'GET');
async function enterAdmin() {
  assert.equal((await identity.google(request)).workspace, 'owner');
  const result = await fixture.enroll(request);
  assert.deepEqual(result, { ok: true, email: admin });
  assert.equal(mailRequests().length, 0);
  assert.equal(db.load().admin.passHash, undefined);
  assert.equal(jar.has('qd_mfa_login'), false);
  assert.equal(jar.has('qd_session'), true);
}
async function registerCode() {
  const { verifier, display } = await generateRecovery();
  const input = { verifier, appCode: nextApp() };
  const path = '/api/admin/recovery-code';
  assert.equal((await request(path, input)).step, 'email-otp');
  const done = await request(path, { verifier, code: readCode() });
  assert.equal(done.ok, true);
  assert.equal(done.notified, true);
  const record = db.load().admin;
  assert.ok(record.recoveryHash.startsWith('scrypt$'));
  assert.equal(Date.parse(done.expiresAt) - clock, 365 * 86400000);
  const saved = JSON.stringify([responses, messages, db.load()]);
  assert.ok(![display, display.replaceAll('-', ''), verifier].some(v => saved.includes(v)), 'Recovery material must stay private');
  return display;
}

test('legacy migration keeps inbox verification unless explicitly disabled', () => {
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

test('Google plus the first app code opens the dashboard without a local password', async () => {
  delete process.env.ADMIN_EMAIL_OTP_ENABLED;
  assert.equal((await identity.google(request)).workspace, 'owner');
  assert.equal((await getStatus()).ownerAccess.step, 'enroll');
  await request('/api/admin/reminders', undefined, 403, 'GET');
  await request('/api/auth/direct/login', {}, 404);
  const setup = await request('/api/auth/setup', { action: 'start' });
  assert.equal(setup.step, 'verify');
  assert.ok(setup.image.startsWith('data:image/png;base64,'));
  assert.equal(Object.hasOwn(setup, 'encrypted'), false);
  await request('/api/auth/setup', { action: 'finish', next: password }, 403);
  assert.ok(!db.load().admin);
  await request('/api/auth/setup', { action: 'verify', appCode: 'wrong' }, 400);
  assert.equal(jar.has('qd_session'), false);
  const result = await request('/api/auth/setup', { action: 'verify', appCode: fixture.appCode() });
  assert.deepEqual(result, { ok: true, email: admin });
  assert.equal((await getStatus()).admin, true);
  assert.equal(jar.has('qd_session'), true);
  assert.equal(db.load().admin.passHash, undefined);
  assert.equal((await adminView()).security.passwordChangedAt, undefined);
  assert.equal((await adminView()).security.email, admin);
  assert.equal((await adminView()).security.authenticator, true);
  assert.equal(mailRequests().length, 0);
  assert.ok(!db.load().teamSessions.some(row => row.setup));
  await request('/api/auth/logout', {});
  assert.equal((await getStatus()).ownerAccess.step, 'login');
  await request('/api/auth/login', { password }, 401);
  assert.equal((await login()).ok, true);
});

test('the old password-creation screen resumes with a fresh code for the same device', async () => {
  delete process.env.ADMIN_EMAIL_OTP_ENABLED;
  await identity.google(request);
  await request('/api/auth/setup', { action: 'start' });
  const draft = db.load().teamSessions.at(-1).setup;
  // Prior releases retained a verified QR draft, but no admin or session.
  delete draft.purpose;
  draft.verifiedBy = null;
  draft.verified = true;
  draft.used = Math.floor(clock / 30000);
  const enrolled = draft.encrypted;
  db.save();
  const status = await getStatus();
  assert.equal(status.ownerAccess.step, 'verify');
  assert.equal(status.ownerAccess.image, undefined);
  assert.equal(status.admin, false);
  await request('/api/auth/setup', { action: 'verify', appCode: fixture.appCode() }, 400);
  const done = await request('/api/auth/setup', { action: 'verify', appCode: nextApp() });
  assert.equal(done.ok, true);
  assert.equal(db.load().admin.authenticator.encrypted, enrolled);
  assert.equal(db.load().admin.passHash, undefined);
});

test('a setup expires after five minutes and cannot follow a different Google session', async () => {
  await identity.google(request);
  await request('/api/auth/setup', { action: 'start' });
  const first = jar;
  jar = new Map();
  await identity.google(request);
  await request('/api/auth/setup', { action: 'verify', appCode: fixture.appCode() }, 409);
  jar = first;
  advance(300001);
  await request('/api/auth/setup', { action: 'verify', appCode: fixture.appCode() }, 409);
  assert.ok(!db.load().admin);
});

test('a workspace with a saved password and email verification must confirm both before linking', async () => {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  const saved = `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
  db.load().admin = { email: 'original@fixture.invalid', passHash: saved, createdAt: new Date().toISOString() };
  db.save();
  await identity.google(request);
  await request('/api/auth/setup', { action: 'start' }, 403);
  const status = await getStatus();
  assert.equal(status.ownerAccess.step, 'login');
  assert.equal(status.ownerAccess.legacy, true);
  await request('/api/auth/login', { appCode: fixture.appCode() }, 401);
  assert.equal(mailRequests().length, 0);
  assert.equal((await request('/api/auth/login', { password })).step, 'email-otp');
  assert.deepEqual(mailRequests().at(-1).to, ['original@fixture.invalid']);
  const verify = await request('/api/auth/email-otp', { code: readCode() });
  assert.equal(verify.step, 'verify');
  assert.equal(db.load().sessions.length, 0);
  assert.equal((await request('/api/auth/setup', { action: 'verify', appCode: fixture.appCode() })).ok, true);
  assert.equal(db.load().admin.email, admin);
  assert.equal(db.load().admin.passHash, undefined);
  await request('/api/auth/logout', {});
  assert.equal((await getStatus()).ownerAccess.legacy, false);
  assert.equal((await login()).ok, true);
  assert.equal(mailRequests().length, 1);
  assert.equal((await getStatus()).admin, true);
});

test('a linked account keeps its existing authenticator and retires the old password after successful verification', async () => {
  await enterAdmin();
  await request('/api/team/logout', {});
  const prior = db.load().admin;
  const encrypted = prior.authenticator.encrypted;
  prior.passHash = random();
  prior.passChangedAt = new Date().toISOString();
  db.save();
  await identity.google(request);
  assert.equal((await getStatus()).ownerAccess.legacy, false);
  await request('/api/auth/login', { password }, 401);
  assert.ok(db.load().admin.passHash);
  await request('/api/auth/setup', { action: 'start' }, 403);
  assert.equal((await login()).ok, true);
  assert.equal(db.load().admin.authenticator.encrypted, encrypted);
  assert.equal(db.load().admin.passHash, undefined);
  assert.equal(db.load().admin.passChangedAt, undefined);
  assert.equal(messages.length, 0);
});

test('the authenticator key remains mandatory; optional mail outages do not block sign-in', async () => {
  await identity.google(request);
  const savedKey = process.env.QD_TOTP_KEY;
  try {
    delete process.env.QD_TOTP_KEY;
    assert.equal((await getStatus()).ownerAccess.step, 'unavailable');
    await request('/api/auth/setup', { action: 'start' }, 503);
    assert.equal((await getStatus()).admin, false);
  } finally { process.env.QD_TOTP_KEY = savedKey; }
  delete process.env.RESEND_API_KEY;
  await fixture.enroll(request);
  assert.equal((await getStatus()).admin, true);
  await request('/api/admin/company', { name: 'Studio', appCode: nextApp() }, 403, 'PUT');
  await request('/api/auth/logout', {});
  assert.equal((await login()).ok, true);
  assert.equal(mailRequests().length, 0);
});

test('a provider error or a missing receipt never completes an extra email challenge', async () => {
  await enterAdmin();
  const original = (await adminView()).company.name;
  for (const mode of ['unavailable', 'incomplete', 'refused']) {
    advance(61000);
    provider = mode;
    await request('/api/admin/company', { name: 'Pending', appCode: nextApp() }, 502, 'PUT');
    assert.equal((await adminView()).company.name, original);
  }
});

test('a test email is confirmed by the recipient, not by Resend acceptance', async () => {
  Object.assign(process.env, { NODE_ENV: 'staging', ADMIN_EMAIL_OTP_ENABLED: 'false' });
  await identity.google(request);
  await fixture.enroll(request);
  const route = '/api/admin/test-delivery';
  await request(route, {}, 400);
  const start = await request(route, { appCode: nextApp() });
  assert.equal(start.step, 'email-otp');
  assert.equal((await adminView()).security.deliveryCheckedAt, null);
  const result = await request(route, { code: readCode() });
  assert.equal(result.ok, true);
  assert.ok((await adminView()).security.deliveryCheckedAt);
});

test('protected changes require a fresh app code and any extra email code matches the exact edit', async () => {
  await enterAdmin();
  const original = (await adminView()).company.name;
  const path = '/api/admin/company';
  const name = 'New Office';
  const submit = (body, status) => request(path, body, status, 'PUT');
  await submit({ name, current: password }, 400);
  assert.equal(mailRequests().length, 0);
  const pending = await submit({ name, appCode: nextApp() });
  assert.equal(pending.step, 'email-otp');
  assert.equal((await adminView()).company.name, original);
  const code = readCode();
  await submit({ name: 'Different Office', code }, 400);
  assert.equal((await adminView()).company.name, original);
  assert.equal((await submit({ name, code })).company.name, name);
  await submit({ name, code }, 400);
  assert.equal(db.load().sessions.length, 1);
  assert.equal((await adminView()).security.emailOtp, true);
});

test('the verified owner is fixed after setup; the legacy email editor is retired', async () => {
  await enterAdmin();
  process.env.GOOGLE_OWNER_EMAIL = 'different@fixture.invalid';
  try {
    await request('/api/admin/email', {}, 404);
    await request('/api/admin/authenticator', {}, 404);
    assert.equal((await adminView()).google.owner, admin);
  } finally { process.env.GOOGLE_OWNER_EMAIL = admin; }
});

test('workspace membership and UPI destination wait for separate fresh confirmations', async () => {
  await enterAdmin();
  const members = { appCode: nextApp(), members: ['staff@fixture.invalid'] };
  const staffPath = '/api/admin/google-members';
  assert.equal((await request(staffPath, members, 200, 'PUT')).step, 'email-otp');
  assert.equal((await adminView()).google.members.length, 0);
  const approved = await request(staffPath, { ...members, code: readCode() }, 200, 'PUT');
  assert.equal(approved.google.members.length, 1);
  advance(61000);
  const payment = { appCode: nextApp(), upiId: 'fixture@bank', qrMinutes: 5 };
  const payPath = '/api/admin/payment';
  assert.equal((await request(payPath, payment, 200, 'PUT')).step, 'email-otp');
  assert.notEqual((await adminView()).payment.upiId, payment.upiId);
  const confirmed = await request(payPath, { ...payment, code: readCode() }, 200, 'PUT');
  assert.equal(confirmed.payment.upiId, payment.upiId);
});

test('a saved recovery code never replaces the authenticator at login, even during a mail outage', async () => {
  await enterAdmin();
  const backup = await registerCode();
  await request('/api/auth/logout', {});
  provider = 'unavailable';
  await request('/api/auth/login', { backup }, 401);
  assert.equal(db.load().sessions.length, 0);
  assert.equal((await login()).ok, true);
  assert.equal((await adminView()).security.recoverySet, true);
  assert.ok(!JSON.stringify([responses, messages, db.load()]).includes(backup));
});

test('a saved code without inbox confirmation cannot replace the authenticator', async () => {
  await enterAdmin();
  const backup = await registerCode();
  await request('/api/auth/logout', {});
  const before = db.load().admin.authenticator.encrypted;
  provider = 'refused';
  await request('/api/auth/recovery/start', { email: admin, backup }, 502);
  assert.equal(db.load().admin.authenticator.encrypted, before);
  assert.ok(db.load().admin.recoveryHash);
  assert.equal(db.load().sessions.length, 0);
  assert.ok(!JSON.stringify([responses, db.load()]).includes(backup));
});

test('recovery replaces the app only after verification, retires the saved code and ends other admin sessions', async () => {
  await enterAdmin();
  const backup = await registerCode();
  const original = db.load().admin.authenticator.encrypted;
  const firstDevice = jar;
  jar = new Map();
  await identity.google(request);
  assert.equal((await getStatus()).ownerAccess.recovery, true);
  const start = await request('/api/auth/recovery/start', { backup });
  assert.equal(start.step, 'email-otp');
  const replacement = await request('/api/auth/recovery/finish', { code: readCode() });
  assert.equal(replacement.step, 'verify');
  assert.ok(replacement.image.startsWith('data:image/png;base64,'));
  assert.equal((await getStatus()).admin, false);
  await request('/api/auth/setup', { action: 'verify', appCode: 'wrong' }, 400);
  assert.equal(db.load().admin.authenticator.encrypted, original);
  assert.ok(db.load().admin.recoveryHash);
  assert.equal((await request('/api/auth/setup', { action: 'verify', appCode: nextApp() })).ok, true);
  assert.notEqual(db.load().admin.authenticator.encrypted, original);
  assert.equal(db.load().admin.recoveryHash, undefined);
  assert.equal(db.load().admin.passHash, undefined);
  assert.equal(db.load().sessions.length, 1);
  assert.equal((await getStatus()).admin, true);
  jar = firstDevice;
  assert.equal((await getStatus()).admin, false);
  await request('/api/auth/recovery/start', { backup }, 400);
});

test('replacement retires the previous code, and the new recovery code expires', async () => {
  await enterAdmin();
  const first = await registerCode();
  advance(61000);
  const replacement = await registerCode();
  await request('/api/auth/logout', {});
  await request('/api/auth/recovery/start', { backup: first }, 400);
  advance(366 * 86400000);
  await identity.google(request);
  await request('/api/auth/recovery/start', { backup: replacement }, 400);
  assert.equal(db.load().sessions.length, 0);
  assert.equal(sec.adminSecurity(db.load().admin).recoverySet, false);
});

test('authenticator uses the RFC 6238 device and accepts a time step only once', async () => {
  clock = 2000000000 * 1000;
  assert.equal(fixture.appCode(), '279037');
  process.env.ADMIN_EMAIL_OTP_ENABLED = 'false';
  await identity.google(request);
  await fixture.enroll(request);
  await request('/api/auth/logout', {});
  await request('/api/auth/login', { appCode: fixture.appCode() }, 401);
  assert.equal((await login()).ok, true);
});

test('repeated wrong app codes lock sign-in with 429 and Retry-After, even for the right code', async () => {
  process.env.ADMIN_EMAIL_OTP_ENABLED = 'false';
  await identity.google(request);
  await fixture.enroll(request);
  await request('/api/auth/logout', {});
  const wrong = () => { const code = nextApp(); return code.slice(0, 5) + String((Number(code[5]) + 1) % 10); };
  for (let i = 0; i < 5; i++) await request('/api/auth/login', { appCode: wrong() }, 401);
  assert.match((await request('/api/auth/login', { appCode: wrong() }, 429)).error, /Too many wrong attempts/);
  const locked = await sendLocal(origin + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'quotedesk', Cookie: [...jar.values()].join('; ') },
    body: JSON.stringify({ appCode: nextApp() }),
  });
  assert.equal(locked.status, 429, 'The correct code stays locked out');
  const wait = Number(locked.headers.get('retry-after'));
  assert.ok(wait > 0 && wait <= 15 * 60, `Retry-After should be the seconds left, got ${wait}`);
  advance(15 * 60000);
  await identity.google(request);
  assert.equal((await login()).ok, true, 'Sign-in works again after the lockout');
});

// Scheduled GETs use a separate server credential. No browser session is sent.
async function runCron(secret, expected = 200) {
  const answer = await sendLocal(origin + '/api/cron/reminders', {
    headers: secret ? { Authorization: `Bearer ${secret}` } : {},
  });
  assert.equal(answer.status, expected);
  assert.equal(answer.headers.get('cache-control'), 'no-store');
  return answer.json();
}
function receivable(id, total, paid, extra = {}) {
  return {
    id, number: 'QT-' + id, invoiceNumber: 'INV-' + id, status: paid === total ? 'paid' : 'accepted',
    client: { name: 'Customer ' + id, email: id + '@fixture.invalid' },
    createdAt: new Date().toISOString(), acceptedAt: new Date().toISOString(),
    extraction: { source: 'catalog', items: [] }, pricing: { total }, paidAmount: paid, payments: paid ? [{ id: 'pay-' + id, amount: paid }] : [], ...extra,
  };
}
const reminderList = () => request('/api/admin/reminders', undefined, 200, 'GET');

test('collection dates use the accepted invoice in India, not delivery or project estimates', () => {
  const { timing } = require('../backend/src/reminders');
  const q = receivable('Dates', 100, 50, {
    acceptedAt: '2026-12-19T19:00:00.000Z', provisional: { dueAt: '2026-12-21' },
    payments: [{ amount: 50, at: '2026-12-23T20:00:00.000Z' }],
  });
  const collection = (when, day = '2026-12-26') => timing(q, { key: 'balance', when }, day);
  for (const when of ['Net 14', 'Within 14 days of invoice', '14 days after acceptance',
    'By 3 Jan 2027', 'Due on 03/01/2027', '2027-01-03']) {
    const row = collection(when);
    assert.equal(row.dueOn, '2027-01-03', when);
    assert.equal(row.timing, 'upcoming');
    assert.equal(row.dateText, 'Collect by 3 Jan 2027');
    assert.equal(row.followUpOn, null);
  }
  assert.equal(collection('On acceptance').dueOn, '2026-12-20');
  assert.equal(collection('Net 14', '2027-01-03').timing, 'today');
  assert.equal(collection('Net 14', '2027-01-04').timing, 'overdue');
  for (const when of ['On go-live', 'Within 14 days of delivery', '31/02/2027', '']) {
    const row = collection(when);
    assert.equal(row.dueOn, null);
    assert.equal(row.timing, 'follow-up');
    assert.equal(row.followUpOn, '2026-12-31', 'review seven days after the latest receipt');
    assert.equal(collection(when, '2027-01-05').followUpOn, '2027-01-05');
  }
});

test('a half-paid invoice supplies the due date, amount and percentage without manual reminder entry', async () => {
  await enterAdmin();
  process.env.CRON_SECRET = random();
  const acceptedAt = new Date(clock).toISOString();
  const terms = { milestones: [
    { key: 'advance', label: 'Advance', pct: 50, when: 'On acceptance' },
    { key: 'balance', label: 'Balance', pct: 50, when: 'Net 14' },
  ] };
  db.load().quotes.push(receivable('Half', 100000, 50000, { acceptedAt, terms }));
  db.save();
  const { rows: [row], day, delivery, preview } = await reminderList();
  assert.deepEqual(delivery.recipients, [admin]);
  assert.equal(row.dueOn, new Date(Date.parse(day) + 14 * 86400000).toISOString().slice(0, 10));
  assert.equal(row.amount, 50000);
  assert.equal(row.balance, 50000);
  assert.equal(row.remainingPct, 50);
  assert.equal(row.milestone, 'Balance');
  assert.match(preview.text, /₹50,000 left of ₹1,00,000 · ₹50,000 received · Half the payment is pending \(50%\)/);
  assert.ok(preview.text.includes(`${row.dateText} — ₹50,000 (Balance)`));
  assert.equal(messages.length, 0, 'preview does not send an email');
  assert.equal((await runCron(process.env.CRON_SECRET)).status, 'accepted');
  assert.equal(messages.at(-1).text, preview.text);
  assert.equal(messages.at(-1).subject, preview.subject);
  assert.deepEqual(messages.at(-1).to, [admin]);
});

test('a 40/40/20 invoice distinguishes the unpaid half from the next instalment and a review date', async () => {
  await enterAdmin();
  const acceptedAt = new Date(clock).toISOString();
  db.load().quotes.push(receivable('Stages', 100, 50, { acceptedAt }));
  db.save();
  const { rows: [row], balance, next, preview } = await reminderList();
  assert.equal(balance, 50);
  assert.equal(next, 30);
  assert.equal(row.dueOn, null);
  assert.equal(row.timing, 'follow-up');
  assert.match(preview.text, /Half the payment is pending \(50%\)/);
  assert.match(preview.text, /Follow up by .* — ₹30 \(Beta\)/);
  assert.match(preview.text, /Internal follow-up only/);
  assert.doesNotMatch(preview.text, /Overdue|Collect by|Due today/);
});

test('open invoices drive the owner list, partial ₹30 balance and one summary per India day', async () => {
  await enterAdmin();
  const secret = random();
  process.env.CRON_SECRET = secret;
  await runCron('', 401);
  assert.equal((await runCron(secret)).status, 'empty');
  db.load().quotes.push(
    receivable('Part', 100, 70), receivable('Paid', 200, 200),
    receivable('Waiting', 500, 0, { payRequests: [{ status: 'claimed' }] }),
    receivable('Open', 300, 0, { payRequests: [{ status: 'open', expiresAt: new Date(clock + 60000).toISOString() }] }),
    receivable('Draft', 200, 0, { status: 'ready', invoiceNumber: undefined }),
    receivable('Unissued', 250, 0, { status: 'sent', invoiceNumber: undefined }),
    receivable('Discarded', 60, 0, { status: 'discarded', invoiceNumber: undefined }),
  );
  db.save();
  const snapshot = JSON.stringify(db.load().quotes);
  const result = await reminderList();
  assert.equal(result.rows.length, 3);
  assert.equal(result.balance, 830);
  assert.equal(result.checking, 2);
  const partial = result.rows.find(row => row.id === 'Part');
  assert.equal(partial.balance, 30);
  assert.equal(partial.remainingPct, 30);
  assert.equal(result.next, partial.amount);
  assert.equal(result.rows.find(row => row.id === 'Waiting').state, 'verify');
  assert.equal(result.rows.find(row => row.id === 'Open').state, 'progress');
  for (const row of result.rows.filter(row => row.state !== 'collect')) {
    assert.equal(row.dueOn, null);
    assert.equal(row.followUpOn, null);
    assert.equal(row.timing, 'hold');
  }
  assert.equal((await getStatus()).reminderCount, 3);
  assert.deepEqual(await reminderList(), result);
  assert.equal(messages.length, 0, 'page reads never dispatch notifications');
  const jobs = await Promise.all([runCron(secret), runCron(secret)]);
  assert.deepEqual(jobs.map(job => job.status).sort(), ['accepted', 'already-sent']);
  assert.equal(messages.length, 1);
  const report = messages.at(-1);
  assert.deepEqual(report.to, [admin]);
  assert.match(report.text, /INV-Part\n₹30 left/);
  assert.match(report.text, /Verify payment first/);
  assert.match(report.text, /Payment in progress/);
  assert.doesNotMatch(report.text, /INV-Paid|Customer Draft|Customer Unissued|Customer Discarded|\?t=|@fixture/);
  assert.equal(JSON.stringify(db.load().quotes), snapshot);
  assert.equal((await reminderList()).delivery.last.state, 'accepted');
  const day = db.load().reminderDigest.day;
  clock = Date.parse(day + 'T23:59:59.999+05:30');
  assert.equal((await runCron(secret)).status, 'already-sent');
  advance(1);
  assert.equal((await runCron(secret)).status, 'accepted');
  assert.equal(messages.length, 2);
});

test('a recorded payment clears the balance immediately; a settled invoice produces no email', async () => {
  await enterAdmin();
  process.env.CRON_SECRET = random();
  db.load().quotes.push(receivable('Remaining', 100, 70, { events: [] }));
  db.save();
  assert.equal((await reminderList()).balance, 30);
  await request('/api/quotes/Remaining/pay', { mode: 'Cash', amount: 30, expectedPaid: 70 });
  assert.equal((await reminderList()).rows.length, 0);
  assert.equal((await getStatus()).reminderCount, 0);
  assert.equal((await runCron(process.env.CRON_SECRET)).status, 'empty');
  assert.equal(messages.length, 0);
});

test('unconfirmed daily delivery uses one retry key and never changes the recipient or payload', async () => {
  await enterAdmin();
  const secret = random();
  process.env.CRON_SECRET = secret;
  db.load().quotes.push(receivable('Hold', 300, 0));
  db.save();
  provider = 'unavailable';
  assert.equal((await runCron(secret, 503)).status, 'unconfirmed');
  assert.equal((await reminderList()).delivery.last.state, 'unconfirmed');
  const reserved = keys.at(-1);
  const recipient = db.load().googleBindings;
  db.load().googleBindings = [];
  db.save();
  assert.equal((await runCron(secret, 503)).status, 'not-configured');
  db.load().googleBindings = recipient;
  db.load().quotes.push(receivable('Other', 250, 0));
  db.save();
  assert.equal((await runCron(secret, 503)).status, 'changed');
  db.load().quotes.pop();
  db.save();
  provider = 'accepted';
  assert.equal((await runCron(secret)).status, 'accepted');
  assert.ok(reserved && keys.at(-1) === reserved);
  assert.equal(messages.length, 2);
  assert.deepEqual(messages.at(-1), messages.at(-2));
});

test('legacy owner receipts prevent another same-day send after upgrade', async () => {
  await enterAdmin();
  process.env.CRON_SECRET = random();
  db.load().quotes.push(receivable('Legacy', 100, 50));
  const day = (await reminderList()).day;
  db.load().reminderDigest = { day, state: 'accepted', at: new Date(clock).toISOString(), fingerprint: random() };
  db.save();
  assert.equal((await runCron(process.env.CRON_SECRET)).status, 'already-sent');
  assert.equal(messages.length, 0);
});

test('a paused owner inbox receives no reminder, even if its role is still active', async () => {
  await enterAdmin();
  process.env.CRON_SECRET = random();
  db.load().quotes.push(receivable('Paused', 100, 50));
  require('../backend/src/emailcheck').suppress(admin, 'bounce');
  const { delivery } = await reminderList();
  assert.deepEqual(delivery.recipients, []);
  assert.equal(delivery.paused, 1);
  assert.equal(delivery.status, 'suppressed');
  assert.equal((await runCron(process.env.CRON_SECRET, 503)).status, 'not-configured');
  assert.equal(messages.length, 0);
});
