// Offline regression tests. No deployment, provider or existing data store is used.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const dns = require('node:dns').promises;
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const scratch = fs.mkdtempSync(path.join(root, '.audit-test-'));
for (const key of Object.keys(process.env)) {
  if (/^(VERCEL|GOOGLE_|TEAM_|AUTH0_|ADMIN_|QD_STORAGE|RAILWAY_|SUPABASE_|UPSTASH_|KV_REST_|REDIS_|RESEND_|RAZORPAY_|OPENROUTER_|ANTHROPIC_|COMPANY_|UPI_|EMAIL_|INTAKE_SECRET|PUBLIC_URL)/i.test(key)) delete process.env[key];
}
const random = () => crypto.randomBytes(24).toString('hex');
Object.assign(process.env, {
  NODE_ENV: 'test', ADMIN_EMAIL_OTP_ENABLED: 'false',
  DATA_DIR: scratch, PUBLIC_URL: 'https://desk.invalid', ADMIN_EMAIL: 'admin@desk.invalid',
  AUTH0_DOMAIN: 'accounts.desk.invalid', AUTH0_CLIENT_ID: 'fixture-app', AUTH0_CLIENT_SECRET: random(),
  ADMIN_ACCOUNT_SUB: 'auth0|owner-fixture',
  GOOGLE_CLIENT_ID: 'fixture.apps.googleusercontent.com', GOOGLE_OWNER_EMAIL: 'fixtureowner@gmail.com',
  ADMIN_PASSWORD: random(), RAZORPAY_WEBHOOK_SECRET: random(), RAZORPAY_KEY_ID: random(),
  RAZORPAY_KEY_SECRET: random(), RESEND_WEBHOOK_SECRET: 'whsec_' + crypto.randomBytes(32).toString('base64'),
});
const networkFetch = global.fetch;
let lookup = [];
let providerNonce;
let identity;
let pkceChallenge;
const signKeys = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
global.fetch = async (url, opts) => {
  if (['https://accounts.desk.invalid/.well-known/jwks.json', 'https://www.googleapis.com/oauth2/v3/certs'].includes(String(url))) {
    return Response.json({ keys: [{ ...signKeys.publicKey.export({ format: 'jwk' }), kid: 'fixture', alg: 'RS256' }] });
  }
  if (String(url) === 'https://accounts.desk.invalid/oauth/token') {
    assert.equal(crypto.createHash('sha256').update(opts.body.get('code_verifier')).digest('base64url'), pkceChallenge);
    const { SignJWT } = await import('jose');
    const signed = await new SignJWT({ nonce: providerNonce, ...identity })
      .setProtectedHeader({ alg: 'RS256', kid: 'fixture' }).setIssuedAt().setExpirationTime('5m')
      .setIssuer('https://accounts.desk.invalid/').setAudience('fixture-app').sign(signKeys.privateKey);
    return Response.json({ id_token: signed });
  }
  if (String(url).startsWith('https://api.razorpay.com/v1/payments/qr_codes/')) return Response.json({ items: lookup });
  throw new Error('Unexpected external request');
};
dns.resolveMx = async () => [{ exchange: 'mx.desk.invalid', priority: 1 }];
const handler = require('../backend/server');
const db = require('../backend/src/db');
const sec = require('../backend/src/security');
const pay = require('../backend/src/payments');
const intake = require('../backend/src/intake');
const { extract, learn } = require('../backend/src/extractor');
const { suppress } = require('../backend/src/emailcheck');
const server = http.createServer(handler);
// Some tests run child processes synchronously, which pauses this process. The server must not
// close idle keep-alive sockets during such a pause, or the next request races a closed socket.
server.keepAliveTimeout = 0;
const ready = new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
async function httpCall(route, method = 'GET', body, headers = {}) {
  await ready;
  const url = `http://127.0.0.1:${server.address().port}${route}`;
  const res = await networkFetch(url, {
    method, redirect: 'manual', headers: { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  const content = await res.text();
  return { status: res.status, headers: res.headers, value: res.headers.get('content-type')?.includes('application/json') ? JSON.parse(content) : content };
}
after(async () => {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  fs.rmSync(scratch, { recursive: true, force: true });
});
let session, quote, primary, rotatedPassword;
async function signIn(sub, email, verified = true, method = 'email') {
  const start = await httpCall('/api/account/start?method=' + method);
  assert.equal(start.status, 303);
  const u = new URL(start.headers.get('location'));
  providerNonce = u.searchParams.get('nonce');
  pkceChallenge = u.searchParams.get('code_challenge');
  assert.equal(u.searchParams.get('connection'), method === 'google' ? 'google-oauth2' : 'Username-Password-Authentication');
  if (method === 'signup') assert.equal(u.searchParams.get('screen_hint'), 'signup');
  identity = { sub, email, email_verified: verified };
  const transaction = start.headers.get('set-cookie').split(';')[0];
  const callback = await httpCall(`/api/account/callback?code=fixture&state=${u.searchParams.get('state')}`, 'GET', undefined, { cookie: transaction });
  assert.equal(callback.status, 303);
  if (!verified) {
    assert.equal(callback.headers.get('location'), '/?signin=verify');
    assert.ok(!callback.headers.getSetCookie().some(x => x.startsWith('qd_account=')));
    return;
  }
  assert.equal(callback.headers.get('location'), '/');
  return callback.headers.getSetCookie().find(x => x.startsWith('qd_account=')).split(';')[0];
}
const appHeaders = { 'x-requested-with': 'quotedesk' };
async function googleAttempt(claims = {}, browserCookie = true, tokenOptions = {}) {
  const begin = await httpCall('/api/team/google/start', 'POST', {}, appHeaders);
  const challenge = begin.headers.getSetCookie()[0].split(';')[0];
  const { SignJWT } = await import('jose');
  const credential = await new SignJWT({ email: process.env.GOOGLE_OWNER_EMAIL, email_verified: true, sub: 'owner-fixture',
    nonce: begin.value.nonce, ...claims }).setProtectedHeader({ alg: 'RS256', kid: 'fixture' })
    .setIssuer(tokenOptions.issuer || 'https://accounts.google.com').setAudience(tokenOptions.audience || process.env.GOOGLE_CLIENT_ID).setIssuedAt().setExpirationTime(tokenOptions.expires || '5m').sign(signKeys.privateKey);
  return httpCall('/api/team/google/verify', 'POST', { credential }, { ...appHeaders, cookie: browserCookie ? challenge : '' });
}
async function teamSignIn() {
  const response = await googleAttempt();
  assert.equal(response.status, 200);
  return response.headers.getSetCookie().find(c => c.startsWith('qd_team=')).split(';')[0];
}
const primaryAuth = () => ({ cookie: primary, 'x-requested-with': 'quotedesk' });
const auth = () => ({ cookie: `${primary}; ${session}`, 'x-requested-with': 'quotedesk' });

test('anonymous requests cannot read private routes; logout does not create anonymous audit rows', async () => {
  for (const route of ['quotes', 'stats', 'ratecard', 'history', 'history.csv', 'admin/settings']) {
    assert.equal((await httpCall('/api/' + route)).status, 401);
  }
  const n = db.load().audit.length;
  await httpCall('/api/auth/logout', 'POST', {}, { 'x-requested-with': 'quotedesk' });
  assert.equal(db.load().audit.length, n);
});
test('bounded request reader supports JSON and rejects wrong shape or oversized input', async () => {
  assert.equal((await httpCall('/api/public/enquiry', 'POST', [])).status, 400);
  assert.equal((await httpCall('/api/public/enquiry', 'POST', 'x'.repeat(1000001))).status, 413);
  assert.equal((await httpCall('/api/public/enquiry', 'POST', { website: 'bot' })).status, 200);
});
test('team-bound admin login cannot be initiated without a provisioned internal team session', async () => {
  const res = await httpCall('/api/auth/login', 'POST', { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD }, appHeaders);
  assert.equal(res.status, 401);
  assert.equal(res.headers.get('set-cookie'), null);
});
test('standalone bootstrap checks env credentials and creates a browser-bound password session', async () => {
  const direct = () => httpCall('/api/auth/direct/login', 'POST', {
    email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD,
  }, appHeaders);
  // Email codes are off and Google sign-in is configured: the owner's Google account is required.
  const refused = await direct();
  assert.equal(refused.status, 403);
  assert.equal(refused.headers.get('set-cookie'), null);
  // Without Google sign-in configured, the password-only fallback still bootstraps.
  const googleId = process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_ID;
  let attempt;
  try { attempt = await direct(); } finally { process.env.GOOGLE_CLIENT_ID = googleId; }
  assert.equal(attempt.status, 200);
  assert.deepEqual(attempt.value, { ok: true, email: process.env.ADMIN_EMAIL });
  const cookies = attempt.headers.getSetCookie().map(line => line.split(';')[0]);
  const device = cookies.find(c => c.startsWith('qd_admin_device='));
  assert.equal((await httpCall('/api/admin/settings', 'GET', undefined, { cookie: device })).status, 401);
  assert.equal((await httpCall('/api/admin/settings', 'GET', undefined, { cookie: cookies.join('; ') })).status, 200);
});

test('team sign-in does not grant admin; verified admin email and password grant access in one step', async () => {
  primary = await teamSignIn();
  assert.equal((await httpCall('/api/admin/settings', 'GET', undefined, primaryAuth())).status, 403);
  const result = await httpCall('/api/auth/login', 'POST', { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD }, primaryAuth());
  assert.equal(result.status, 200);
  assert.deepEqual(result.value, { ok: true, email: process.env.ADMIN_EMAIL });
  const cookie = result.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  session = cookie.split(';')[0];
  assert.equal((await httpCall('/api/admin/settings', 'GET', undefined, auth())).status, 200);
});

test('UPI settings need the app header and step-up authentication', async () => {
  const cfg = { upiId: 'merchant@bank', payeeName: 'Test', qrMinutes: 10 };
  assert.equal((await httpCall('/api/admin/payment', 'PUT', cfg, { cookie: `${primary}; ${session}` })).status, 403);
  assert.equal((await httpCall('/api/admin/payment', 'PUT', cfg, auth())).status, 400);
  assert.equal((await httpCall('/api/admin/payment', 'PUT', { ...cfg, current: process.env.ADMIN_PASSWORD }, auth())).status, 200);
});
test('admin approval grants Google users read-only access, and removing approval invalidates their sessions', async () => {
  const member = { email: 'fixture-member@gmail.com', sub: 'member-fixture' };
  const changes = { members: [member.email] };
  assert.equal((await httpCall('/api/admin/google-members', 'PUT', changes, primaryAuth())).status, 403);
  assert.equal((await httpCall('/api/admin/google-members', 'PUT', changes, auth())).status, 400);
  assert.equal((await httpCall('/api/admin/google-members', 'PUT', { ...changes, current: process.env.ADMIN_PASSWORD }, auth())).status, 200);
  const signed = await googleAttempt(member);
  assert.equal(signed.status, 200);
  const memberHeaders = { ...appHeaders, cookie: signed.headers.getSetCookie().find(c => c.startsWith('qd_team=')).split(';')[0] };
  assert.equal((await httpCall('/api/history', 'GET', undefined, memberHeaders)).status, 200);
  assert.equal((await httpCall('/api/admin/settings', 'GET', undefined, memberHeaders)).status, 403);
  assert.equal((await httpCall('/api/admin/google-members', 'PUT', { members: [], current: process.env.ADMIN_PASSWORD }, auth())).status, 200);
  assert.equal((await httpCall('/api/history', 'GET', undefined, memberHeaders)).status, 401);
});
test('dynamic templates cover the saved service catalogue and reprice without creating an enquiry', async () => {
  const rc = db.getRateCard();
  const list = await httpCall('/api/public/templates');
  assert.equal(list.status, 200);
  assert.equal(list.value.templates.filter(t => t.group === 'Service templates').length, rc.catalog.length);
  assert.deepEqual(list.value.services.map(s => s.id), rc.catalog.map(c => c.id));
  const template = list.value.templates.find(t => t.id === 'bundle_simple_website');
  assert.deepEqual(template.items.map(i => i.id), ['web_pages', 'auth', 'deployment']);
  const before = db.load().quotes.length;
  const preview = body => httpCall('/api/public/templates/estimate', 'POST', body, appHeaders);
  const first = await preview(template);
  assert.equal(first.status, 200);
  assert.equal(first.value.total, require('../backend/src/pricing').price(template, rc).total);
  const increased = { ...template, complexity: 'high', urgency: 'rush', items: template.items.map(i => ({ ...i, qty: i.qty + 1 })) };
  const second = await preview(increased);
  assert.ok(second.value.total > first.value.total);
  assert.equal(second.value.total, require('../backend/src/pricing').price(increased, rc).total);
  assert.equal((await preview({ ...template, items: [{ id: 'missing-fixture', qty: 1 }] })).status, 400);
  assert.equal((await preview({ ...template, items: [{ id: 'web_pages', qty: -1 }] })).status, 400);
  assert.equal(db.load().quotes.length, before);
});
test('a named template persists with scope only, stays team-only, and follows changed rate-card prices', async () => {
  const before = db.getRateCard();
  const data = { name: 'Fixture maintenance plan', items: [{ id: 'maintenance', qty: 3 }], complexity: 'low', urgency: 'normal' };
  try {
    for (const headers of [appHeaders, primaryAuth()]) {
      assert.notEqual((await httpCall('/api/admin/templates', 'POST', data, headers)).status, 201);
    }
    const saved = await httpCall('/api/admin/templates', 'POST', data, auth());
    assert.equal(saved.status, 201);
    const id = saved.value.id;
    assert.equal((await httpCall('/api/admin/templates', 'POST', data, auth())).status, 400);
    const internal = await httpCall('/api/templates', 'GET', undefined, primaryAuth());
    assert.ok(internal.value.templates.some(t => t.id === id && t.name === data.name));
    assert.ok(!(await httpCall('/api/public/templates')).value.templates.some(t => t.id === id));
    const fromDisk = JSON.parse(fs.readFileSync(path.join(scratch, 'ratecard.json'), 'utf8'));
    assert.deepEqual(fromDisk.templates.find(t => t.id === id).items, data.items);
    assert.ok(!Object.hasOwn(fromDisk.templates.find(t => t.id === id), 'total'));
    const preview = () => httpCall('/api/public/templates/estimate', 'POST', data, appHeaders);
    const oldPrice = (await preview()).value.total;
    fromDisk.rates.dev += 100;
    db.saveRateCard(fromDisk);
    assert.ok((await preview()).value.total > oldPrice);
    fromDisk.catalog = fromDisk.catalog.filter(c => c.id !== 'maintenance');
    db.saveRateCard(fromDisk);
    const refreshed = await httpCall('/api/templates', 'GET', undefined, primaryAuth());
    assert.equal(refreshed.value.templates.find(t => t.id === id).unavailable, true);
    assert.equal((await preview()).status, 400);
  } finally { db.saveRateCard(before); }
});
test('password rotation invalidates other sessions and outstanding login tickets', async () => {
  const other = crypto.randomBytes(32).toString('hex');
  db.load().sessions.push({ accountSid: db.load().sessions.find(s => s.accountSid).accountSid, hash: crypto.createHash('sha256').update(other).digest('hex'), until: Date.now() + 60000 });
  const next = random() + 'a1';
  rotatedPassword = next;
  const result = await httpCall('/api/admin/password', 'POST', { current: process.env.ADMIN_PASSWORD, next }, auth());
  assert.equal(result.status, 200);
  assert.equal(db.load().loginTicket, null);
  assert.equal((await httpCall('/api/admin/settings', 'GET', undefined, { cookie: `${primary}; qd_session=${other}` })).status, 403);
  assert.equal((await httpCall('/api/quotes', 'GET', undefined, auth())).status, 200);
});
test('accepted local quote survives on disk; document links use the canonical origin', async () => {
  const res = await httpCall('/api/inquiries', 'POST', {
    name: 'Fixture', email: 'client@desk.invalid', mode: 'catalog', items: [{ id: 'web_pages', qty: 2 }],
  }, { ...auth(), 'x-forwarded-host': 'unconfigured.invalid' });
  assert.equal(res.value.status, 'sent');
  assert.equal(res.value.token, undefined);
  quote = db.load().quotes.find(q => q.id === res.value.id);
  const folder = path.join(scratch, 'outbox');
  const mail = fs.readFileSync(path.join(folder, fs.readdirSync(folder)[0]), 'utf8');
  assert.ok(mail.includes('https://desk.invalid/api/public/accept/'));
  assert.ok(!mail.includes('unconfigured.invalid'));
  const base = `/api/public/accept/${quote.id}`;
  assert.equal((await httpCall(base)).status, 404);
  const page = await httpCall(`${base}?t=${quote.token}`, 'POST', {});
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
  assert.match(page.headers.get('content-security-policy'), /script-src 'nonce-/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(scratch, 'db.json'))).quotes[0].status, 'accepted');
});
test('invoice resend respects delivery suppression and cannot write another outbox message', async () => {
  suppress(quote.client.email, 'bounce');
  const n = fs.readdirSync(path.join(scratch, 'outbox')).length;
  await httpCall(`/api/quotes/${quote.id}/resend-invoice`, 'POST', {}, auth());
  assert.match(quote.invoiceDelivery.error, /bounced/);
  assert.equal(fs.readdirSync(path.join(scratch, 'outbox')).length, n);
});
test('cache preserves scope but never returns prior client prose or unresolved scope', async () => {
  const brief = 'fixture with twenty pages and login';
  learn(brief, [{ id: 'web_pages', qty: 20 }], 'medium', 'normal');
  const entry = db.load().cache.at(-1);
  entry.extraction.summary = 'private fixture summary';
  assert.equal((await extract(brief)).source, 'cache-exact');
  assert.equal((await extract(brief)).summary, '');
  const near = await extract(brief + ' localized');
  assert.equal(near.source, 'cache-similar');
  assert.equal(near.summary, '');
  entry.extraction.unmatched = ['private fixture detail'];
  assert.ok(!(await extract(brief)).source.startsWith('cache-'));
});
test('Svix expects a supported version, fresh numeric timestamp and authentic signature', () => {
  const payload = JSON.stringify({ type: 'fixture' });
  const id = 'fixture-event';
  const key = Buffer.from(process.env.RESEND_WEBHOOK_SECRET.slice(6), 'base64');
  function headers(ts, version = 'v1') {
    const digest = crypto.createHmac('sha256', key).update(`${id}.${ts}.${payload}`).digest('base64');
    return { 'svix-id': id, 'svix-timestamp': ts, 'svix-signature': `${version},${digest}` };
  }
  const now = String(Math.floor(Date.now()/1000));
  assert.doesNotThrow(() => intake.verifySvix(payload, headers(now)));
  for (const h of [headers('0'), headers('invalid'), headers(now, 'unknown'), {}]) assert.throws(() => intake.verifySvix(payload, h));
});
const request = { id: 'request-fixture', gateway: 'razorpay', gatewayId: 'qr_fixture', amount: 500, status: 'open' };
function charge(id = 'pay_fixture') {
  return { id, status: 'captured', currency: 'INR', amount: 50000, notes: { quote_id: quote.id, request_id: request.id } };
}
async function deliver(p, qr = { id: request.gatewayId }, event = 'qr_code.credited') {
  const raw = JSON.stringify({ event, payload: { payment: { entity: p }, qr_code: { entity: qr } } });
  const signature = crypto.createHmac('sha256', process.env.RAZORPAY_WEBHOOK_SECRET).update(raw).digest('hex');
  const res = await httpCall('/api/payments/razorpay', 'POST', raw, { 'x-razorpay-signature': signature });
  assert.equal(res.status, 200);
  return res.value;
}
test('signed but inconsistent payment records go to reconciliation, not revenue', async () => {
  quote.payRequests = [request];
  assert.equal((await httpCall('/api/payments/razorpay', 'POST', {})).status, 401);
  for (const p of [{ ...charge(), currency: 'USD' }, { ...charge(), status: 'authorized' }, { ...charge(), amount: 40000 }]) {
    assert.equal((await deliver(p)).review, true);
  }
  assert.equal(quote.paidAmount || 0, 0);
  assert.equal(quote.events.filter(e => e.gatewayId === charge().id).length, 1);
});
test('capture-only notes need independent provider association; exact charge credits once', async () => {
  assert.equal((await deliver(charge(), null, 'payment.captured')).review, true);
  lookup = [charge()];
  assert.equal((await deliver(charge(), null, 'payment.captured')).ok, true);
  assert.equal((await deliver(charge())).duplicate, true);
  assert.equal(quote.paidAmount, 500);
  assert.equal((await deliver(charge('pay_second'))).review, true);
});
test('normal QR credit, manual payment, milestone balance and History still work', async () => {
  const second = { ...request, id: 'second', gatewayId: 'qr_second', status: 'open' };
  quote.payRequests.push(second);
  const p = charge('pay_other');
  p.notes.request_id = second.id;
  assert.equal((await deliver(p, { id: second.gatewayId })).ok, true);
  const paid = await httpCall(`/api/quotes/${quote.id}/pay`, 'POST', { mode: 'Cash', amount: 100 }, auth());
  assert.equal(paid.value.paidAmount, 1100);
  assert.equal(paid.value.balance, quote.pricing.total - 1100);
  assert.equal((await httpCall('/api/history', 'GET', undefined, auth())).value.filter(r => r.type === 'payment').length, 3);
});
test('corrupt local database fails closed and remains unchanged', () => {
  const dir = fs.mkdtempSync(path.join(scratch, 'corrupt-'));
  const file = path.join(dir, 'db.json');
  fs.writeFileSync(file, 'incomplete');
  const child = spawnSync(process.execPath, ['-e', `require('node:assert/strict').throws(() => require('./backend/src/db').load())`], { cwd: root, env: { ...process.env, DATA_DIR: dir } });
  assert.equal(child.status, 0);
  assert.equal(fs.readFileSync(file, 'utf8'), 'incomplete');
});
// A small in-memory stand-in for the Upstash REST API, used inside child processes below.
// The Lua scripts themselves are checked separately against a real Lua interpreter.
const REDIS_MOCK = `
  const assert = require('node:assert/strict');
  const store = new Map();
  const calls = [];
  const bump = key => { const n = Number(store.get(key) ?? 0) + 1; store.set(key, String(n)); return n; };
  const mockRedis = async opts => {
    const [name, ...a] = JSON.parse(opts.body);
    calls.push({ name, sync: opts.headers['upstash-sync-token'] || null });
    let result = null;
    if (name === 'GET') result = store.has(a[0]) ? store.get(a[0]) : null;
    else if (name === 'MGET') {
      assert.deepEqual(a, ['quotedesk:db', 'quotedesk:ratecard', 'quotedesk:rev']);
      result = a.map(key => store.get(key) ?? null);
    }
    else if (name === 'SET') { if (a.includes('NX') && store.has(a[0])) result = null; else { store.set(a[0], a[1]); result = 'OK'; } }
    else if (name === 'EVAL') {
      const [script, count, ...rest] = a;
      const keys = rest.slice(0, count), argv = rest.slice(count).map(String);
      if (script.includes('qd:release')) result = store.get(keys[0]) === argv[0] ? (store.delete(keys[0]), 1) : 0;
      else if (script.includes('qd:lock-read')) {
        if (store.has(keys[0])) result = 0;
        else { store.set(keys[0], argv[0]); result = [store.get(keys[1]) ?? '', store.get(keys[2]) ?? '', store.get(keys[3]) ?? '0']; }
      }
      else if (script.includes('qd:write')) {
        const allowed = script.includes('qd:write-locked') ? store.get(keys[0]) === argv[0] && String(store.get(keys[3]) ?? '0') === argv[3]
          : !store.has(keys[0]) && String(store.get(keys[3]) ?? '0') === argv[0];
        if (!allowed) result = 0;
        else {
          if (argv[1]) store.set(keys[1], argv[1]);
          if (argv[2]) store.set(keys[2], argv[2]);
          if (script.includes('qd:write-locked') && argv[4] === '1') store.delete(keys[0]);
          result = bump(keys[3]);
        }
      } else if (script.includes('qd:limit')) {
        if (Number(store.get(keys[0]) ?? 0) >= Number(argv[1]) || bump(keys[1]) > Number(argv[2])) result = 0;
        else {
          bump(keys[0]);
          result = 1;
        }
      }
      else throw new Error('Unexpected script');
    } else throw new Error('Unexpected command ' + name);
    return Response.json({ result }, { headers: { 'upstash-sync-token': 'sync-' + calls.length } });
  };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
`;
const redisChild = (code, extra = {}) => spawnSync(process.execPath, ['-e', REDIS_MOCK + code], {
  cwd: root, encoding: 'utf8', timeout: 30000,
  env: { ...process.env, UPSTASH_REDIS_REST_URL: 'https://redis.invalid', UPSTASH_REDIS_REST_TOKEN: random(), QD_LOCK_WAIT_MS: '300', ...extra },
});

test('Redis write lock: overlapping saves both survive, stale or unlocked writers cannot overwrite newer data', () => {
  const child = redisChild(`
    global.fetch = (url, opts) => mockRedis(opts);
    const db = require('./backend/src/db');
    const saved = () => JSON.parse(store.get('quotedesk:db')).quotes.map(q => q.id).sort();
    async function writer(id, hold) {
      return db.requestScope(async () => {
        try {
          await db.init({ lock: true });
          db.load().quotes.push({ id, status: 'sent' });
          db.save();
          await sleep(hold);
          await db.flush();
        } finally { await db.release(); }
      });
    }
    (async () => {
      await Promise.all([writer('first', 60), writer('second', 5)]);
      assert.deepEqual(saved(), ['first', 'second']);
      assert.equal(store.has('quotedesk:lock'), false);

      await db.requestScope(async () => {          // a reader holding old data
        await db.init();
        db.load().quotes.length = 0;
        db.save();
        await writer('third', 0);                   // someone else saves meanwhile
        await db.flush();                           // must be skipped, not overwrite
      });
      assert.deepEqual(saved(), ['first', 'second', 'third']);

      await db.requestScope(async () => {          // a reader with fresh data may save derived state
        await db.init();
        db.load().quotes[0].note = 'seen';
        db.save();
        await db.flush();
      });
      assert.equal(JSON.parse(store.get('quotedesk:db')).quotes[0].note, 'seen');

      await db.requestScope(async () => {          // a writer that lost its lock cannot save
        await db.init({ lock: true });
        store.set('quotedesk:lock', 'someone-else');
        db.load().quotes.length = 0;
        db.save();
        await assert.rejects(db.flush(), e => e.code === 503);
        store.delete('quotedesk:lock');
      });
      assert.equal(saved().length, 3);

      await db.requestScope(async () => {          // a lock holder that was handed an older copy cannot save either
        await db.init({ lock: true });
        bump('quotedesk:rev');                      // as if a replica answered the read late
        db.load().quotes.length = 0;
        db.save();
        await assert.rejects(db.flush(), e => e.code === 503);
        await db.release();
      });
      assert.equal(saved().length, 3);
      assert.equal(store.has('quotedesk:lock'), false);

      calls.length = 0;                             // a change costs two round trips: lock + read, then save + unlock
      await db.requestScope(async () => {
        await db.init({ lock: true });
        db.load().quotes.push({ id: 'fourth', status: 'sent' });
        db.save();
        await db.settle();
        assert.equal(store.has('quotedesk:lock'), false);   // already free before the response would be sent
        await db.release();                                  // nothing left to do
      });
      assert.deepEqual(calls.map(c => [c.name, c.sync]), [['EVAL', null], ['EVAL', 'sync-1']]);
      assert.deepEqual(saved(), ['first', 'fourth', 'second', 'third']);

      calls.length = 0;                             // a locked request that changes nothing still frees the lock before answering
      await db.requestScope(async () => { await db.init({ lock: true }); await db.settle(); });
      assert.equal(calls.length, 2);
      assert.equal(store.has('quotedesk:lock'), false);

      calls.length = 0;                             // a refused save frees the lock as well
      await db.requestScope(async () => {
        await db.init({ lock: true });
        bump('quotedesk:rev');
        db.load().quotes.length = 0;
        db.save();
        await assert.rejects(db.settle(), e => e.code === 503);
      });
      assert.equal(store.has('quotedesk:lock'), false);
      assert.equal(saved().length, 4);

      calls.length = 0;                             // a new request starts without another request's token
      await db.requestScope(() => db.init());
      assert.deepEqual(calls.map(c => [c.name, c.sync]), [['MGET', null]]);

      const allow = source => db.allow('fixture-mail', source.repeat(64), 1, 2, 60);
      assert.equal(await allow('a'), true);
      assert.equal(await allow('a'), false);
      assert.equal(await allow('b'), true);
      assert.equal(await allow('c'), false);

      store.set('quotedesk:lock', 'held');         // waiting for a held lock gives a retryable error
      await assert.rejects(db.requestScope(() => db.init({ lock: true })), e => e.code === 503);
      assert.equal(store.get('quotedesk:lock'), 'held');
      process.exit(0);
    })().catch(e => { console.error(e); process.exit(1); });`);
  assert.equal(child.status, 0, child.stderr);
});
test('three simultaneous public enquiries on Redis all persist with distinct quote numbers', () => {
  const child = redisChild(`
    const http = require('node:http');
    require('node:dns').promises.resolveMx = async () => [{ exchange: 'mx.desk.invalid', priority: 1 }];
    const realFetch = global.fetch;
    global.fetch = (url, opts) => String(url).startsWith('https://redis.invalid') ? mockRedis(opts) : realFetch(url, opts);
    const server = http.createServer(require('./backend/server'));
    server.listen(0, '127.0.0.1', async () => {
      try {
        const origin = 'http://127.0.0.1:' + server.address().port;
        const send = n => realFetch(origin + '/api/public/enquiry', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Client ' + n, email: 'client' + n + '@desk.invalid', text: 'Need a simple 5 page company website with login' }) })
          .then(async r => ({ status: r.status, body: await r.json() }));
        const results = await Promise.all([send(1), send(2), send(3)]);
        assert.deepEqual(results.map(r => r.status), [201, 201, 201]);
        const saved = JSON.parse(store.get('quotedesk:db'));
        assert.equal(saved.quotes.length, 3);
        assert.equal(saved.counters.quote, 3);
        assert.equal(new Set(saved.quotes.map(q => q.number)).size, 3);
        assert.equal(new Set(results.map(r => r.body.number)).size, 3);
        assert.equal(store.has('quotedesk:lock'), false);
        const read = await realFetch(origin + '/api/team/me');
        assert.equal(read.status, 200);
        process.exit(0);
      } catch (e) { console.error(e); process.exit(1); }
    });`, { DATA_DIR: path.join(scratch, 'redis-child') });
  assert.equal(child.status, 0, child.stderr);
});
test('a client Accept click during a busy save gets a readable retry page, then succeeds on the next try', () => {
  const child = redisChild(`
    const http = require('node:http');
    require('node:dns').promises.resolveMx = async () => [{ exchange: 'mx.desk.invalid', priority: 1 }];
    const realFetch = global.fetch;
    global.fetch = (url, opts) => String(url).startsWith('https://redis.invalid') ? mockRedis(opts) : realFetch(url, opts);
    const server = http.createServer(require('./backend/server'));
    server.listen(0, '127.0.0.1', async () => {
      try {
        const origin = 'http://127.0.0.1:' + server.address().port;
        const made = await realFetch(origin + '/api/public/enquiry', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Accept client', email: 'accept@desk.invalid', text: 'Need a simple 5 page company website with login' }) });
        assert.equal(made.status, 201);
        const first = () => JSON.parse(store.get('quotedesk:db')).quotes[0];
        const token = 'a'.repeat(32);
        const data = JSON.parse(store.get('quotedesk:db'));
        Object.assign(data.quotes[0], { status: 'sent', token });          // a quotation the client has received
        store.set('quotedesk:db', JSON.stringify(data));
        const link = origin + '/api/public/accept/' + first().id + '?t=' + token;

        store.set('quotedesk:lock', 'another-request');                     // someone else is saving right now
        const busy = await realFetch(link, { method: 'POST' });
        assert.equal(busy.status, 503);
        assert.ok(busy.headers.get('content-type').includes('text/html'));
        assert.ok((await busy.text()).includes('Please try again'));
        assert.equal(first().status, 'sent');
        assert.equal(first().invoiceNumber, undefined);
        const api = await realFetch(origin + '/api/team/logout', { method: 'POST', headers: { 'X-Requested-With': 'quotedesk' } });
        assert.equal(api.status, 503);                                       // app requests keep getting JSON
        assert.ok(api.headers.get('content-type').includes('application/json'));
        assert.ok((await api.json()).error.includes('busy'));

        store.delete('quotedesk:lock');
        const done = await realFetch(link, { method: 'POST' });
        assert.equal(done.status, 200);
        assert.equal(first().status, 'accepted');
        assert.ok(first().invoiceNumber);
        assert.equal(store.has('quotedesk:lock'), false);
        process.exit(0);
      } catch (e) { console.error(e); process.exit(1); }
    });`, { DATA_DIR: path.join(scratch, 'redis-accept') });
  assert.equal(child.status, 0, child.stderr);
});
test('a serverless deployment without Redis refuses to serve data instead of losing it', () => {
  const env = { ...process.env, VERCEL: '1' };
  const child = spawnSync(process.execPath, ['-e', `
    const db = require('./backend/src/db');
    db.init().then(() => process.exit(1), e => process.exit(e.code === 503 ? 0 : 1));`], { cwd: root, env, timeout: 20000 });
  assert.equal(child.status, 0);
});
test('trusted deployment origin works without PUBLIC_URL and never uses request host headers', async () => {
  const saved = process.env.PUBLIC_URL;
  delete process.env.PUBLIC_URL;
  // This fixture exercises the canonical production alias from a preview build.
  process.env.VERCEL_ENV = 'preview';
  process.env.VERCEL_PROJECT_PRODUCTION_URL = 'production.desk.invalid';
  process.env.VERCEL = '1';
  try {
    const res = await httpCall('/api/inquiries', 'POST', {
      name: 'Deployment fixture', email: 'host-check@desk.invalid', mode: 'catalog', items: [{ id: 'web_pages', qty: 1 }],
    }, { ...auth(), 'x-forwarded-host': 'untrusted.invalid' });
    assert.equal(res.value.status, 'sent');
    const html = fs.readFileSync(path.join(scratch, 'outbox', res.value.delivery.file), 'utf8');
    assert.ok(html.includes('https://production.desk.invalid/api/public/accept/'));
    assert.ok(!html.includes('untrusted.invalid'));
  } finally {
    delete process.env.VERCEL_ENV;
    delete process.env.VERCEL_PROJECT_PRODUCTION_URL;
    delete process.env.VERCEL;
    process.env.PUBLIC_URL = saved;
  }
});
test('normal public expiry, duplicate bank-entry protection and manual reconciliation controls', async () => {
  const fixture = { id: 'fixture', number: 'fixture', pricing: { total: 1000 }, invoiceNumber: 'fixture', paidAmount: 0, events: [] };
  db.load().quotes.push(fixture);
  const r = { id: 'plain', gateway: 'upi', amount: 400, status: 'open', expiresAt: new Date(Date.now() - 1000).toISOString() };
  fixture.payRequests = [r];
  assert.equal(pay.refresh(fixture), true);
  assert.equal(r.status, 'expired');
  const ref = '100000000001';
  await pay.checkRequest(fixture, r.id, true);
  assert.equal(r.utr, undefined);
  assert.equal(fixture.paidAmount, 0);
  pay.verifyClaim(fixture, { requestId: r.id, approve: true, bankRef: ref });
  assert.equal(fixture.paidAmount, 400);
  assert.throws(() => pay.recordPayment(fixture, { amount: 1, ref }));
  fixture.payRequests.push({ id: 'conflict', amount: 700, status: 'claimed' });
  assert.throws(() => pay.verifyClaim(fixture, { requestId: 'conflict', approve: true }));
  assert.equal(fixture.paidAmount, 400);
});
test('CSV export is framed as an attachment and formula prefixes are quoted as text', async () => {
  const csv = sec.csvCell('=fixture');
  assert.ok(csv.startsWith("'="));
  db.load().quotes.pop(); // remove the previous in-memory payment-only test fixture
  const res = await httpCall('/api/history.csv', 'GET', undefined, auth());
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition'), /^attachment/);
});

test('short quantities cannot reuse a different exact quote price', async () => {
  const brief = 'website build for 2 pages';
  learn(brief, [{ id: 'web_pages', qty: 2 }], 'medium', 'normal');
  const changed = await extract('website build for 12 pages');
  assert.notEqual(changed.source, 'cache-exact');
  assert.equal(changed.items.find(i => i.id === 'web_pages').qty, 12);
});
test('invalid manual payment does not accept a sent quote or email an invoice', async () => {
  const draft = await httpCall('/api/inquiries', 'POST', {
    name: 'Manual fixture', email: 'manual@desk.invalid', mode: 'catalog', items: [{ id: 'web_pages', qty: 1 }],
  }, auth());
  const q = db.load().quotes.find(q => q.id === draft.value.id);
  assert.equal(q.status, 'sent');
  assert.equal((await httpCall(`/api/quotes/${q.id}/pay`, 'POST', { amount: 1, mode: 'unknown' }, auth())).status, 400);
  assert.equal(q.status, 'sent');
  assert.equal(q.invoiceNumber, undefined);
});
test('retired admin verification endpoints do not issue sessions', async () => {
  for (const path of ['/api/auth/verify', '/api/auth/direct/verify']) {
    const response = await httpCall(path, 'POST', { code: 'unused', ticket: random() }, auth());
    assert.equal(response.status, 404);
    assert.equal(response.headers.get('set-cookie'), null);
  }
});

test('bundled auto-send cap still holds an above-limit quote for owner review', async () => {
  const res = await httpCall('/api/inquiries', 'POST', {
    name: 'Review fixture', email: 'review@desk.invalid', mode: 'catalog', items: [{ id: 'web_pages', qty: 12 }],
  }, auth());
  assert.equal(res.status, 201);
  assert.ok(res.value.pricing.total > db.getRateCard().autoSend.maxTotal);
  assert.equal(res.value.status, 'needs_review');
  assert.equal(res.value.delivery, undefined);
});
test('cache-first enquiry: exactly ₹2 lakh sends, client acceptance emails the invoice once; ₹2,00,001 is archived even with a higher saved limit', async () => {
  const original = db.getRateCard();
  const outbox = path.join(scratch, 'outbox');
  const messages = () => fs.readdirSync(outbox).length;
  const brief = 'A distinctive quotation fixture for a single catalog website';
  const client = { name: 'Flow fixture', email: 'flow@desk.invalid', text: brief };
  try {
    const rc = structuredClone(original);
    rc.autoSend.maxTotal = 500000;
    rc.gstPercent = 0;
    for (const k of Object.keys(rc.overheads)) rc.overheads[k] = 0;
    rc.catalog.find(c => c.id === 'web_pages').hours = { dev: 1 };
    rc.rates.dev = 200000;
    rc.complexityMultiplier.low = 1;
    db.saveRateCard(rc);
    learn(brief, [{ id: 'web_pages', qty: 1 }], 'low', 'normal');
    const before = messages();
    const send = await httpCall('/api/public/enquiry', 'POST', client);
    assert.equal(send.status, 201);
    const first = db.load().quotes.find(q => q.number === send.value.number);
    assert.equal(first.extraction.source, 'cache-exact');
    assert.equal(first.pricing.total, 200000);
    assert.equal(first.status, 'sent');
    assert.equal(first.delivery.to, client.email);
    assert.equal(messages(), before + 1);
    const link = `/api/public/accept/${first.id}?t=${first.token}`;
    await httpCall(link);
    assert.equal(first.invoiceNumber, undefined);
    assert.equal((await httpCall(link, 'POST', {})).status, 200);
    assert.equal(first.acceptedBy, 'client');
    assert.ok(first.invoiceNumber);
    assert.equal(first.invoiceDelivery.to, client.email);
    assert.equal(messages(), before + 2);
    await httpCall(link, 'POST', {});
    assert.equal(messages(), before + 2);

    rc.rates.dev = 200001;
    db.saveRateCard(rc);
    const held = await httpCall('/api/public/enquiry', 'POST', client);
    assert.equal(held.status, 201);
    const second = db.load().quotes.find(q => q.number === held.value.number);
    assert.equal(second.extraction.source, 'cache-exact');
    const url = `/api/quotes/${second.id}`;
    const draft = (await httpCall(url, 'GET', undefined, primaryAuth())).value;
    assert.equal(draft.pricing.total, 200001);
    assert.equal(draft.status, 'needs_review');
    assert.equal(draft.reviewBucket, 'archive');
    assert.equal(draft.sentAt, undefined);
    assert.equal(draft.invoiceNumber, undefined);
    assert.equal(messages(), before + 2);
    assert.equal((await httpCall(url + '/approve', 'POST', {}, primaryAuth())).status, 403);
    const approved = await httpCall(url + '/approve', 'POST', {}, auth());
    assert.equal(approved.value.status, 'sent');
    assert.equal(approved.value.reviewBucket, null);
    assert.equal(approved.value.sentBy, 'reviewer');
    assert.equal(approved.value.invoiceNumber, undefined);
    assert.equal(messages(), before + 3);
  } finally { db.saveRateCard(original); }
});
test('visitor address comes from the connection unless a trusted platform proxy reports it', () => {
  const req = { headers: { 'x-forwarded-for': '203.0.113.9, 10.0.0.1', 'x-vercel-forwarded-for': '198.51.100.4' }, socket: { remoteAddress: '127.0.0.1' } };
  const saved = process.env.VERCEL;
  try {
    delete process.env.VERCEL;
    assert.equal(sec.clientIp(req), '127.0.0.1');            // a typed header cannot dodge the limits
    process.env.VERCEL = '1';
    assert.equal(sec.clientIp(req), '198.51.100.4');          // Vercel's edge sets these itself
    delete req.headers['x-vercel-forwarded-for'];
    assert.equal(sec.clientIp(req), '203.0.113.9');
  } finally {
    if (saved === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = saved;
  }
});
test('emails never repeat web or email addresses a stranger typed, and keep ordinary technical words', async () => {
  const outbox = path.join(scratch, 'outbox');
  const before = new Set(fs.existsSync(outbox) ? fs.readdirSync(outbox) : []);
  const made = await httpCall('/api/inquiries', 'POST', {
    name: 'Support www.evil-pay.in', company: 'Visit refund.support', email: 'links@desk.invalid', mode: 'catalog',
    items: [{ id: 'web_pages', qty: 2 }], autoSend: true,
    text: 'Next.js and ASP.NET site. Verify your bank at http://evil.example/kyc or mail help@evil-pay.shop',
  }, auth());
  assert.equal(made.status, 201);
  assert.equal(made.value.status, 'sent');
  const mail = fs.readdirSync(outbox).filter(f => !before.has(f)).map(f => fs.readFileSync(path.join(outbox, f), 'utf8')).join('');
  assert.ok(mail.length > 0);
  assert.doesNotMatch(mail, /evil|refund\.support/i);
  assert.match(mail, /\[link removed\]/);
  assert.match(mail, /Next\.js and ASP\.NET site/);
  assert.match(mail, /links@desk\.invalid/);                    // the client's own address is still shown
});
test('an address with quotes, spaces or angle brackets is never stored as a client email', async () => {
  for (const email of ['<img/src/onerror=alert(1)@evil.example', 'a"b@evil.example', "x'@evil.example>"]) {
    const r = await httpCall('/api/inquiries', 'POST', { name: 'Hostile', email, text: 'Need a 5 page website with login' }, auth());
    assert.equal(r.status, 400, email);
  }
  assert.ok(!db.load().quotes.some(q => /[<>"']/.test(q.client.email)));
});
test('rate card refuses absurd numbers and cleans catalogue text', async () => {
  const original = structuredClone(db.getRateCard());
  try {
    for (const body of [{ rates: { dev: 1e300 } }, { gstPercent: 150 }, { overheads: { contingencyPercent: 1000 } }, { autoSend: { maxTotal: 1e12 } }]) {
      assert.equal((await httpCall('/api/ratecard', 'PUT', body, auth())).status, 400, JSON.stringify(body));
    }
    assert.deepEqual(db.getRateCard().rates, original.rates);
    const catalog = original.catalog.map((c, i) => (i ? c : { ...c, name: '<b>=Website</b> pages', unit: '<i>page</i>', keywords: ['<script>x</script>site'] }));
    const saved = await httpCall('/api/ratecard', 'PUT', { catalog }, auth());
    assert.equal(saved.status, 200);
    assert.equal(saved.value.catalog[0].name, 'Website pages');
    assert.equal(saved.value.catalog[0].unit, 'page');
    assert.doesNotMatch(JSON.stringify(saved.value.catalog[0]), /[<>]/);
  } finally { db.saveRateCard(original); }
});
test('billing terms come from Admin, apply to new quotations only, and must add up to 100%', async () => {
  const original = structuredClone(db.getRateCard());
  const quote = body => httpCall('/api/inquiries', 'POST', { mode: 'catalog', items: [{ id: 'web_pages', qty: 1 }], autoSend: true, ...body }, auth());
  try {
    const before = await quote({ name: 'Old terms', email: 'oldterms@desk.invalid' });
    assert.equal(before.value.status, 'sent');
    for (const terms of [
      { milestones: [{ label: 'Advance', pct: 60 }, { label: 'Rest', pct: 30 }] },
      { milestones: [] },
      { milestones: [{ label: '', pct: 100 }] },
      { milestones: [{ label: 'All', pct: 100 }], kickoffDays: 99 },
      { milestones: [1, 2, 3, 4, 5].map(i => ({ label: `M${i}`, pct: 20 })) },
    ]) assert.equal((await httpCall('/api/ratecard', 'PUT', { terms }, auth())).status, 400, JSON.stringify(terms));
    assert.equal((await httpCall('/api/ratecard', 'PUT', { team: { people: 0 } }, auth())).status, 400);
    const saved = await httpCall('/api/ratecard', 'PUT', {
      terms: { milestones: [{ label: 'Booking', pct: 50, when: 'To reserve the slot' }, { label: 'Handover', pct: 50, when: 'On handover' }], kickoffDays: 3 },
      team: { people: 1, hoursPerDay: 2 },
    }, auth());
    assert.equal(saved.status, 200);
    assert.equal((await httpCall('/api/ratecard', 'PUT', { terms: saved.value.terms }, primaryAuth())).status, 403); // read-only team cannot change them
    const after = await quote({ name: 'New terms', email: 'newterms@desk.invalid' });
    for (const q of [before.value, after.value]) assert.equal((await httpCall(`/api/quotes/${q.id}/accept`, 'POST', {}, auth())).status, 200);
    const oldQ = (await httpCall(`/api/quotes/${before.value.id}`, 'GET', undefined, auth())).value;
    const newQ = (await httpCall(`/api/quotes/${after.value.id}`, 'GET', undefined, auth())).value;
    assert.deepEqual(oldQ.schedule.map(m => m.pct), [40, 40, 20]);                // already sent: keeps its terms
    assert.deepEqual(newQ.schedule.map(m => [m.label, m.pct]), [['Booking', 50], ['Handover', 50]]);
    assert.equal(newQ.schedule.reduce((s, m) => s + m.amount, 0), newQ.pricing.total);
    assert.ok(newQ.pricing.timelineWeeks > oldQ.pricing.timelineWeeks);           // 1 person at 2 h/day is slower
    const doc = (await httpCall(`/api/quotes/${after.value.id}/invoice`, 'GET', undefined, auth())).value;
    assert.match(doc, /Payment terms: 50% booking, 50% handover/);
    const mail = fs.readFileSync(path.join(scratch, 'outbox', newQ.invoiceDelivery.file), 'utf8');
    assert.match(mail, /booking by UPI/);
    assert.doesNotMatch(mail, /40%/);
  } finally { db.saveRateCard(original); }
});
test('AI text for clients is plain courtesy: links, contacts and payment talk are dropped, and nothing client-specific is cached', () => {
  const child = spawnSync(process.execPath, ['-e', `
    const assert = require('node:assert/strict');
    let reply;
    global.fetch = async () => Response.json({ choices: [{ message: { content: JSON.stringify(reply) } }], usage: {} });
    const { aiBudget, extract, learn, askJson } = require('./backend/src/extractor');
    const db = require('./backend/src/db');
    // Earn a credit using ordinary catalogue briefs; the production quota is
    // shared by extraction and writing, and AI drafts are not auto-learned.
    async function earnCredit() {
      const { briefsPerCall } = aiBudget();
      for (let i = 0; !aiBudget().available && i < briefsPerCall; i++) {
        await extract('Need 2 page website');
      }
      assert.equal(aiBudget().available, 1);
    }
    const base = { items: [{ id: 'web_pages', qty: 5 }], complexity: 'medium', urgency: 'normal', confidence: 0.9, summary: 'Bakery website', unmatched: [] };
    (async () => {
      reply = { ...base, intro: 'Thank you for telling us about your bakery website and online orders.', brief: ['Wants 5 pages', '<b>Deadline</b> before Diwali', 'Mentions evil.shop'] };
      const brief = 'We run a bakery and need a five page website please';
      await earnCredit();
      let out = await extract(brief, { allowAi: true });
      assert.equal(out.source, 'ai');
      assert.match(out.intro, /bakery website/);
      assert.deepEqual(out.brief, ['Wants 5 pages', 'Deadline before Diwali', 'Mentions [link removed]']);
      for (const intro of ['Thanks! Please pay the advance to abc@okaxis today.', 'Call 9876543210 to confirm.', 'Visit www.evil.shop for details.', 'Thanks, enjoy a 50% discount.']) {
        reply = { ...base, intro, brief: [] };
        await earnCredit();
        out = await extract('Another enquiry about gardening tools and plants', { allowAi: true });
        assert.equal(out.source, 'ai');
        assert.equal(out.intro, '', intro);
      }
      reply = { ...base, intro: 'Thank you for telling us about your bakery website and online orders.', brief: ['x'] };
      assert.ok(!JSON.stringify(db.load().cache).includes('bakery'));
      learn(brief, base.items, base.complexity, base.urgency);
      assert.ok(!JSON.stringify(db.load().cache).includes('bakery'));
      const again = await extract(brief);
      assert.equal(again.source, 'cache-exact');
      assert.equal(again.intro, '');
      assert.deepEqual(again.brief, []);
      await earnCredit();
      reply = { brief: ['one'] };
      assert.deepEqual(await askJson('system', 'user', '{"brief":[""]}'), { brief: ['one'] });
      process.exit(0);
    })().catch(e => { console.error(e); process.exit(1); });`], {
    cwd: root, encoding: 'utf8', timeout: 30000,
    env: { ...process.env, OPENROUTER_API_KEY: 'fixture-key', DATA_DIR: fs.mkdtempSync(path.join(scratch, 'ai-')) },
  });
  assert.equal(child.status, 0, child.stderr);
  const { safeAiSentence } = require('../backend/src/safetext');
  assert.equal(safeAiSentence('<b>Thank you</b> for your enquiry about a booking app.'), 'Thank you for your enquiry about a booking app.');
  assert.equal(safeAiSentence('x'.repeat(400)), '');
});
test('the admin can edit the email opening line on a draft; AI summary needs a connected model', async () => {
  const outbox = path.join(scratch, 'outbox');
  const draft = (await httpCall('/api/inquiries', 'POST', { name: 'Opener Client', email: 'opener@desk.invalid', mode: 'catalog', items: [{ id: 'web_pages', qty: 1 }], text: 'A one page website for a bakery', autoSend: false }, auth())).value;
  assert.ok(['ready', 'needs_review'].includes(draft.status));
  assert.equal((await httpCall(`/api/quotes/${draft.id}`, 'PUT', { intro: 'Lovely to hear about your bakery.' }, primaryAuth())).status, 403);
  const edited = await httpCall(`/api/quotes/${draft.id}`, 'PUT', { intro: '<i>Lovely</i> to hear about your bakery.' }, auth());
  assert.equal(edited.value.extraction.intro, 'Lovely to hear about your bakery.');
  const before = new Set(fs.readdirSync(outbox));
  assert.equal((await httpCall(`/api/quotes/${draft.id}/approve`, 'POST', {}, auth())).status, 200);
  const mail = fs.readdirSync(outbox).filter(f => !before.has(f)).map(f => fs.readFileSync(path.join(outbox, f), 'utf8')).join('');
  assert.match(mail, /Lovely to hear about your bakery\. Here is our quotation for/);
  const brief = await httpCall(`/api/quotes/${draft.id}/brief`, 'POST', {}, auth());
  assert.equal(brief.status, 400);
  assert.match(brief.value.error, /AI is not connected/);
});
test('payment reminders are drafted for the admin, sent only on approval, and limited per day', async () => {
  const outbox = path.join(scratch, 'outbox');
  const q = (await httpCall('/api/inquiries', 'POST', { name: 'Reminder Client', email: 'reminder@desk.invalid', mode: 'catalog', items: [{ id: 'web_pages', qty: 2 }], autoSend: true }, auth())).value;
  assert.equal((await httpCall(`/api/quotes/${q.id}/reminder-draft`, 'POST', {}, auth())).status, 400); // nothing invoiced yet
  await httpCall(`/api/quotes/${q.id}/accept`, 'POST', {}, auth());
  const before = new Set(fs.readdirSync(outbox));
  const draft = await httpCall(`/api/quotes/${q.id}/reminder-draft`, 'POST', {}, auth());
  assert.equal(draft.status, 200);
  assert.equal(draft.value.ai, false);
  const accepted = (await httpCall(`/api/quotes/${q.id}`, 'GET', undefined, auth())).value;
  const due = accepted.schedule[0];
  assert.match(draft.value.message, new RegExp(`₹${due.due.toLocaleString('en-IN')}`));
  assert.equal(fs.readdirSync(outbox).filter(f => !before.has(f)).length, 0);            // a draft sends nothing
  assert.equal((await httpCall(`/api/quotes/${q.id}/reminder-draft`, 'POST', {}, primaryAuth())).status, 403);
  const sent = await httpCall(`/api/quotes/${q.id}/reminder`, 'POST', { subject: 'Friendly reminder', message: 'Edited by the admin: the advance is now due.\n\nThank you!' }, auth());
  assert.equal(sent.status, 200);
  assert.equal(sent.value.reminders.length, 1);
  const mail = fs.readdirSync(outbox).filter(f => !before.has(f)).map(f => fs.readFileSync(path.join(outbox, f), 'utf8')).join('');
  assert.match(mail, /Edited by the admin: the advance is now due\./);
  assert.match(mail, new RegExp(`Pay ₹${due.due.toLocaleString('en-IN')} by UPI`));
  for (let i = 0; i < 2; i++) assert.equal((await httpCall(`/api/quotes/${q.id}/reminder`, 'POST', { subject: 'Again', message: 'Another gentle reminder about the advance.' }, auth())).status, 200);
  assert.equal((await httpCall(`/api/quotes/${q.id}/reminder`, 'POST', { subject: 'Again', message: 'Another gentle reminder about the advance.' }, auth())).status, 429);
});
test('catalogue suggestions come from unmatched requests and add nothing until the admin saves', async () => {
  const fixture = { id: 'unmatchedfixture', number: 'QT-FIXTURE', status: 'needs_review', createdAt: new Date().toISOString(), client: { name: 'F', email: '' },
    text: 'x', extraction: { items: [], unmatched: ['Tally integration', 'tally integration', 'Barcode scanner'] }, pricing: { total: 0, lines: [] }, events: [] };
  db.load().quotes.push(fixture);
  db.save();
  const catalogBefore = db.getRateCard().catalog.length;
  try {
    assert.equal((await httpCall('/api/admin/ai/catalog-suggestions', 'POST', {}, primaryAuth())).status, 403);
    const out = await httpCall('/api/admin/ai/catalog-suggestions', 'POST', {}, auth());
    assert.equal(out.status, 200);
    assert.equal(out.value.ai, false);
    const tally = out.value.suggestions.find(s => /tally/i.test(s.name));
    assert.equal(tally.requests, 2);
    assert.equal(tally.devHours, 0);                                                     // hours are the admin's call without AI
    assert.equal(db.getRateCard().catalog.length, catalogBefore);
  } finally {
    db.load().quotes = db.load().quotes.filter(x => x.id !== fixture.id);
    db.save();
  }
});
test('plain UPI QR created offline binds expected amount to first milestone', () => {
  const code = `
    const assert = require('node:assert/strict');
    const db = require('./backend/src/db');
    const pay = require('./backend/src/payments');
    (async () => {
      await db.init();
      const q = { id: 'local', invoiceNumber: 'fixture', pricing: { total: 1000 } };
      const request = await pay.createRequest(q, 'client');
      const view = await pay.view(q, request);
      assert.equal(view.amount, 400);
      assert.match(view.qr, /<svg/);
      assert.equal(new URL(view.upi).searchParams.get('am'), '400.00');
      assert.equal(Date.parse(request.expiresAt) - Date.parse(request.createdAt) >= 599990, true);
    })();`;
  const child = spawnSync(process.execPath, ['-e', code], {
    cwd: root, env: { ...process.env, RAZORPAY_KEY_ID: '', RAZORPAY_KEY_SECRET: '', UPI_ID: 'fixture@bank' },
  });
  assert.equal(child.status, 0);
});

test('normal signups cannot become administrators or see another account’s records', async () => {
  const user = await signIn('auth0|client-a', 'a@desk.invalid', true, 'signup');
  const other = await signIn('google-oauth2|client-b', 'b@desk.invalid', true, 'google');
  const headers = { cookie: user, 'x-requested-with': 'quotedesk' };
  assert.equal((await httpCall('/api/account/me', 'GET', undefined, headers)).value.canOpenAdmin, false);
  for (const path of ['/api/admin/settings', '/api/history', '/api/quotes', '/api/stats', '/api/ratecard']) {
    assert.equal((await httpCall(path, 'GET', undefined, headers)).status, 403);
  }
  assert.equal((await httpCall('/api/auth/login', 'POST', {}, headers)).status, 403);
  const created = await httpCall('/api/account/enquiries', 'POST', { name: 'Fixture client', text: 'A landing page please', email: 'ignored@desk.invalid' }, headers);
  assert.equal(created.status, 201);
  const own = await httpCall('/api/account/enquiries', 'GET', undefined, headers);
  assert.equal(own.value.length, 1);
  assert.equal(own.value[0].number, created.value.number);
  assert.equal(db.load().quotes.find(q => q.number === created.value.number).client.email, 'a@desk.invalid');
  assert.deepEqual((await httpCall('/api/account/enquiries', 'GET', undefined, { cookie: other })).value, []);
});
test('unverified email and incomplete callback cannot create a normal account session', async () => {
  await signIn('auth0|unverified', 'fixture@desk.invalid', false);
  const incomplete = await httpCall('/api/account/callback');
  assert.equal(incomplete.headers.get('location'), '/?signin=retry');
  assert.ok(!incomplete.headers.getSetCookie().some(x => x.startsWith('qd_account=')));
});
test('admin session is bound to the specific internal team session', async () => {
  const signedAgain = await teamSignIn();
  const second = { cookie: `${signedAgain}; ${session}`, 'x-requested-with': 'quotedesk' };
  assert.equal((await httpCall('/api/team/me', 'GET', undefined, second)).value.admin, false);
  assert.equal((await httpCall('/api/admin/settings', 'GET', undefined, second)).status, 403);
  for (const path of ['/api/admin/settings', '/api/history', '/api/stats', '/api/quotes', '/api/ratecard']) {
    assert.equal((await httpCall(path, 'GET', undefined, auth())).status, 200);
  }
});
test('administrator email changes only after reconfirming the current password', async () => {
  const change = { next: 'separate-admin@desk.invalid' };
  assert.equal((await httpCall('/api/admin/email', 'POST', change, auth())).status, 400);
  const accepted = await httpCall('/api/admin/email', 'POST', { ...change, current: rotatedPassword }, auth());
  assert.equal(accepted.status, 200);
  assert.equal(db.load().admin.email, change.next);
});

test('team logout revokes both internal sessions', async () => {
  const response = await httpCall('/api/team/logout', 'POST', {}, auth());
  assert.equal(response.status, 200);
  const cleared = response.headers.getSetCookie();
  for (const name of ['qd_session', 'qd_team']) {
    assert.ok(cleared.some(c => c.startsWith(name + '=;') && c.includes('Max-Age=0')));
  }
  assert.equal((await httpCall('/api/quotes', 'GET', undefined, auth())).status, 401);
});

test('retired enrollment and rotation routes cannot change the account', async () => {
  primary = await teamSignIn();
  const login = await httpCall('/api/auth/login', 'POST', { email: db.load().admin.email, password: rotatedPassword }, primaryAuth());
  assert.equal(login.status, 200);
  session = login.headers.get('set-cookie').split(';')[0];
  for (const path of ['/api/admin/2fa/start', '/api/admin/2fa/confirm']) {
    assert.equal((await httpCall(path, 'POST', {}, auth())).status, 404);
  }
  await httpCall('/api/auth/logout', 'POST', {}, auth());
  assert.equal((await httpCall('/api/admin/settings', 'GET', undefined, auth())).status, 403);
});

test('all team records are readable without elevation; administrative mutations and exports are denied', async () => {
  const headers = primaryAuth();
  assert.equal((await httpCall('/api/team/me', 'GET', undefined, headers)).value.admin, false);
  const list = await httpCall('/api/quotes', 'GET', undefined, headers);
  assert.equal(list.status, 200);
  assert.ok(list.value.length >= 2);
  assert.ok(list.value.every(q => !Object.hasOwn(q, 'token')));
  for (const p of ['/api/stats', '/api/history', '/api/ratecard', `/api/quotes/${quote.id}`, `/api/quotes/${quote.id}/invoice`]) {
    assert.equal((await httpCall(p, 'GET', undefined, headers)).status, 200);
  }
  const q = list.value.find(row => row.id === quote.id);
  assert.equal(q.paidAmount, 1100);
  assert.deepEqual(q.schedule.map(part => part.pct), [40, 40, 20]);
  assert.equal(q.balance, q.pricing.total - q.paidAmount);
  for (const [method, p] of [['GET','/api/admin/settings'],['GET','/api/history.csv'],['PUT','/api/admin/payment'],
    ['PUT','/api/ratecard'],['POST','/api/inquiries'],['PUT',`/api/quotes/${q.id}`],['POST',`/api/quotes/${q.id}/pay`],
    ['POST',`/api/quotes/${q.id}/verify-claim`],['POST',`/api/quotes/${q.id}/delete`]]) {
    assert.equal((await httpCall(p, method, method === 'GET' ? undefined : {}, headers)).status, 403);
  }
});
// Separate user journeys should not spend each other's one-minute quota.
// Use the test clock, not looser runtime limits. Every start/verify in one
// test still shares the same production-style budget and one loopback IP.
const journeyClock = Date.now;
let journeyOffset = 0;
function nextGoogleJourney(t) {
  journeyOffset += 61000;
  t.mock.method(Date, 'now', () => journeyClock() + journeyOffset);
}
test('Google verifies every login; only approved authoritative identities get the shared workspace', async t => {
  nextGoogleJourney(t);
  assert.equal((await googleAttempt({ email_verified: false })).status, 401);
  assert.equal((await googleAttempt({ nonce: 'different' })).status, 401);
  assert.equal((await googleAttempt({}, false)).status, 401);
  assert.equal((await googleAttempt({ email: 'another@gmail.com', sub: 'another' })).value.workspace, 'personal');
  assert.equal((await googleAttempt({ sub: 'reassigned-mailbox' })).value.workspace, 'personal');
  const owner = process.env.GOOGLE_OWNER_EMAIL;
  try {
    process.env.GOOGLE_OWNER_EMAIL = 'owner@external.invalid';
    assert.equal((await googleAttempt({ email: 'owner@external.invalid' })).value.workspace, 'personal');
    assert.equal((await httpCall('/api/quotes', 'GET', undefined, primaryAuth())).status, 401);
  } finally { process.env.GOOGLE_OWNER_EMAIL = owner; }
});
test('Google rejects a different application, issuer, or expired credential without creating an admin session', async t => {
  nextGoogleJourney(t);
  for (const tokenOptions of [{ audience: 'different-fixture-app' }, { issuer: 'https://other-issuer.invalid' }, { expires: '-1h' }]) {
    const response = await googleAttempt({}, true, tokenOptions);
    assert.equal(response.status, 401);
    assert.equal(response.headers.get('set-cookie'), null);
  }
});
test('workspace cannot be opened if Google client ID is missing, without fallback to team passwords', async t => {
  nextGoogleJourney(t);
  const original = process.env.GOOGLE_CLIENT_ID;
  try {
    delete process.env.GOOGLE_CLIENT_ID;
    const start = await httpCall('/api/team/google/start', 'POST', {}, appHeaders);
    assert.equal(start.value.configured, false);
    assert.equal(start.headers.get('set-cookie'), null);
    assert.equal((await httpCall('/api/quotes', 'GET', undefined, primaryAuth())).status, 401);
    process.env.GOOGLE_CLIENT_ID = ` "${original}" `;                       // pasted with quotes and spaces
    const pasted = await httpCall('/api/team/google/start', 'POST', {}, appHeaders);
    assert.equal(pasted.value.configured, true);
    assert.equal(pasted.value.clientId, original);
    process.env.GOOGLE_CLIENT_ID = 'not-a-client-id';
    assert.equal((await httpCall('/api/team/google/start', 'POST', {}, appHeaders)).value.configured, false);
  } finally { process.env.GOOGLE_CLIENT_ID = original; }
});
test('the welcome screen uses the Google button, does not unlock on click alone, and Admin uses one email/password submission', async () => {
  const { login, adminLogin } = await import('../frontend/js/views/login.js');
  const originalFetch = global.fetch, originalWindow = global.window, originalLocation = global.location;
  let googleOptions, googleRendered = false, navigated = false;
  global.window = { google: { accounts: { id: {
    initialize(options) { googleOptions = options; },
    renderButton(element, options) { googleRendered = !!element && options.text === 'signin_with'; },
  } } } };
  global.location = { search: '?access=account', replace(path) { navigated = path === '/'; } };
  const controls = new Map();
  const host = { innerHTML: '', replaceChildren() { this.innerHTML = ''; }, querySelector(k) {
    if (!controls.has(k)) controls.set(k, {});
    return controls.get(k);
  } };
  function field(value) { return { value, focus() {}, select() {} }; }
  const form = { email: field('fixture'), password: field('fixture'), querySelector() { return {}; } };
  controls.set('[data-f1]', form);
  controls.set('[data-f2]', { code: field('fixture'), querySelector() { return {}; } });
  global.fetch = async url => {
    if (url === '/api/team/me') return Response.json({ email: null, admin: false });
    if (url === '/api/team/google/start') return Response.json({ configured: true, clientId: 'fixture', nonce: 'fixture-nonce' });
    if (url === '/api/team/google/verify') return Response.json({ email: 'fixture', admin: false });
    if (url === '/api/auth/login') return Response.json({ ok: true, email: 'fixture' });
    throw new Error('Unexpected route');
  };
  try {
    await login(host, () => assert.fail('No session before provider verification'));
    assert.ok(googleRendered);
    assert.notEqual(controls.get('[data-signin-fallback]')?.hidden, false); // only Google's button when configured
    assert.equal(controls.get('[data-google-area]').hidden, false);
    assert.equal(googleOptions.nonce, 'fixture-nonce');
    assert.equal(navigated, false);
    await googleOptions.callback({ credential: 'fixture' });
    assert.equal(navigated, true);
    let elevated = false;
    adminLogin(host, () => { elevated = true; });
    assert.match(host.innerHTML, /Admin email/); assert.match(host.innerHTML, /Admin password/);
    await form.onsubmit({ preventDefault() {} });
    assert.doesNotMatch(host.innerHTML, /6-digit code/);
    assert.equal(elevated, true);
  } finally { global.fetch = originalFetch; global.window = originalWindow; global.location = originalLocation; }
});

test('owner can use the existing admin email with verified Workspace, without an extra owner or team setting', async t => {
  nextGoogleJourney(t);
  const previous = process.env.GOOGLE_OWNER_EMAIL;
  try {
    delete process.env.GOOGLE_OWNER_EMAIL;
    const response = await googleAttempt({ email: process.env.ADMIN_EMAIL, hd: 'desk.invalid', sub: 'workspace-owner' });
    assert.equal(response.status, 200);
    assert.equal(response.value.admin, false);
  } finally { process.env.GOOGLE_OWNER_EMAIL = previous; }
});

test('any verified Google account can use its personal portal; records belong to the subject and logout revokes access', async t => {
  nextGoogleJourney(t);
  const person = { email: 'new-person@desk.invalid', sub: 'personal-fixture-a' };
  const connected = await googleAttempt(person);
  assert.equal(connected.status, 200);
  assert.equal(connected.value.workspace, 'personal');
  assert.equal(connected.value.admin, false);
  const personalHeaders = response => ({ ...appHeaders, cookie: response.headers.getSetCookie().find(c => /^qd_google_user=[a-f0-9]{64};/.test(c)).split(';')[0] });
  const first = personalHeaders(connected);
  const mine = await httpCall('/api/team/me', 'GET', undefined, first);
  assert.equal(mine.value.email, person.email);
  assert.equal(mine.value.workspace, 'personal');
  assert.deepEqual((await httpCall('/api/account/enquiries', 'GET', undefined, first)).value, []);
  const added = await httpCall('/api/account/enquiries', 'POST', { name: 'Portal fixture', text: 'A landing page with a contact form' }, first);
  assert.equal(added.status, 201);
  assert.equal((await httpCall('/api/account/enquiries', 'GET', undefined, first)).value[0].number, added.value.number);
  const different = personalHeaders(await googleAttempt({ ...person, sub: 'personal-fixture-b' }));
  assert.deepEqual((await httpCall('/api/account/enquiries', 'GET', undefined, different)).value, []);
  for (const endpoint of ['/api/quotes', '/api/stats', '/api/history', '/api/admin/settings']) {
    assert.equal((await httpCall(endpoint, 'GET', undefined, first)).status, 403);
  }
  assert.equal((await httpCall('/api/auth/login', 'POST', {}, first)).status, 403);
  assert.equal((await httpCall('/api/team/logout', 'POST', {}, first)).status, 200);
  assert.equal((await httpCall('/api/account/enquiries', 'GET', undefined, first)).status, 401);
  assert.equal((await httpCall('/api/team/me', 'GET', undefined, first)).value.email, null);
});

test('personal Google session renders the customer portal rather than the internal dashboard', async () => {
  const { login, personalPortal } = await import('../frontend/js/views/login.js');
  const original = global.fetch;
  const controls = new Map();
  const host = { innerHTML: '', replaceChildren() { this.innerHTML = ''; }, querySelector(k) {
    if (!controls.has(k)) controls.set(k, {});
    return controls.get(k);
  } };
  global.fetch = async url => {
    if (url === '/api/team/me') return Response.json({ email: 'client@desk.invalid', workspace: 'personal', admin: false });
    if (url === '/api/account/enquiries') return Response.json([]);
    throw new Error('Unexpected endpoint');
  };
  try {
    let scope;
    await login(host, me => { scope = me; });
    assert.equal(scope.workspace, 'personal');
    assert.equal(scope.admin, false);
    await personalPortal(host, scope, 'overview');
    assert.match(host.innerHTML, /<h1>Overview<\/h1>/);
    await personalPortal(host, scope, 'quotes');
    assert.match(host.innerHTML, /My enquiries/);
    assert.match(host.innerHTML, /Request a quotation/);
    assert.doesNotMatch(host.innerHTML, /Open admin dashboard/);
  } finally { global.fetch = original; }
});

test('welcome screen has a single Sign in, no other options, and grants no session', async () => {
  const { login } = await import('../frontend/js/views/login.js');
  const priorFetch = global.fetch;
  const root = { innerHTML: '' };
  const calls = [];
  try {
    global.fetch = async url => {
      calls.push(url);
      return Response.json({ email: null, workspace: null, admin: false });
    };
    await login(root, () => assert.fail('The welcome screen cannot unlock a workspace'));
    assert.match(root.innerHTML, /data-signin-fallback href="\/\?view=dashboard#admin" hidden>Sign in<\/a>/);
    assert.match(root.innerHTML, /data-google aria-label="Sign in with Google"/);
    assert.doesNotMatch(root.innerHTML, /admin email|Request a quotation|View pricing|entry-foot/);
    assert.doesNotMatch(root.innerHTML, /not configured|guest workspace/i);
    assert.deepEqual(calls, ['/api/team/me', '/api/team/google/start']);
    const landing = await httpCall('/enquiry.html');
    assert.equal(landing.status, 200);
    assert.equal(landing.headers.get('set-cookie'), null);
    assert.equal((await httpCall('/api/admin/settings')).status, 401);
  } finally { global.fetch = priorFetch; }
});
test('welcome screen stays usable when Google cannot be reached', async () => {
  const { login } = await import('../frontend/js/views/login.js');
  const priorFetch = global.fetch;
  const area = { hidden: false }, fallback = { hidden: true }, note = { textContent: '' };
  const parts = { '[data-google-area]': area, '[data-signin-fallback]': fallback, '[data-signin-note]': note };
  const root = { innerHTML: '', querySelector: selector => parts[selector] || {} };
  try {
    global.fetch = async url => {
      if (url === '/api/team/me') return Response.json({ email: null, workspace: null, admin: false });
      throw new Error('network down');
    };
    await login(root, () => assert.fail('No session without verification'));
    assert.equal(area.hidden, true);
    assert.equal(fallback.hidden, false);               // Sign in still opens the administrator sign-in
    assert.match(note.textContent, /quotations/);
  } finally { global.fetch = priorFetch; }
});

test('guest landing restores the Overview shell without fetching any private workspace records', async () => {
  const { login } = await import('../frontend/js/views/login.js');
  const shell = await httpCall('/?view=dashboard');
  assert.equal(shell.status, 200);
  for (const tab of ['overview', 'review', 'quotes', 'history', 'settings', 'admin']) {
    assert.ok(shell.value.includes(`data-nav="${tab}"`));
  }
  const priorLocation = global.location, priorFetch = global.fetch;
  const calls = [];
  try {
    global.location = new URL('http://localhost/?view=dashboard#overview');
    global.fetch = async url => {
      calls.push(url);
      return Response.json({ email: null, workspace: null, admin: false });
    };
    let scope;
    await login({ innerHTML: '', replaceChildren() {} }, me => { scope = me; });
    assert.deepEqual(scope, { workspace: 'guest', admin: false });
    assert.deepEqual(calls, ['/api/team/me']);
  } finally {
    global.location = priorLocation;
    global.fetch = priorFetch;
  }
});

test('guest Admin tab shows credential fields immediately, exclusively in Admin, with no Google request', async () => {
  const prev = { fetch: global.fetch, document: global.document, location: global.location, window: global.window, setInterval: global.setInterval };
  const handlers = new Map(), calls = [], selectors = new Map();
  function node() {
    return { innerHTML: '', textContent: '', hidden: false, children: [], dataset: {},
      classList: { toggle() {}, contains() { return false; } }, addEventListener() {}, focus() {},
      replaceChildren(...items) { this.innerHTML = ''; this.children = items; },
      querySelector(selector) { this.controls ||= new Map(); if (!this.controls.has(selector)) this.controls.set(selector, node()); const el = this.controls.get(selector); if (selector === '[data-f1]') el.email = { focus() {} }; return el; },
    };
  }
  global.document = {
    createElement: node, addEventListener() {}, querySelectorAll() { return []; },
    querySelector(selector) { if (!selectors.has(selector)) selectors.set(selector, node()); return selectors.get(selector); },
  };
  global.location = new URL('http://localhost/?view=dashboard#overview');
  global.window = { scrollY: 0, scrollTo() {}, addEventListener(name, fn) { handlers.set(name, fn); } };
  global.setInterval = () => 0;
  global.fetch = async url => {
    calls.push(url);
    if (url === '/api/team/me') return Response.json({ email: null, workspace: null, admin: false });
    if (url === '/api/team/google/start') return Response.json({ configured: false });
    if (url === '/api/public/ratecard') return Response.json({ currency: 'INR', gstPercent: 18,
      hourly: [{ label: 'Developer', amount: 1234 }], services: [{ name: 'Fixture design', unit: 'page', basePrice: 3456 }] });
    throw new Error('Unexpected private API request');
  };
  try {
    await import('../frontend/js/main.js');
    await new Promise(resolve => setImmediate(resolve));
    const view = global.document.querySelector('#view');
    for (const tab of ['overview', 'review', 'quotes', 'history', 'settings', 'settings-catalog', 'new']) {
      global.location.hash = tab;
      handlers.get('hashchange')();
      await new Promise(resolve => setImmediate(resolve));
      if (tab === 'overview' || tab === 'settings') {
        assert.match(view.children[0].innerHTML, /₹1,234/);
        assert.doesNotMatch(view.children[0].innerHTML, />Private</);
      }
      if (tab === 'settings-catalog') {
        assert.match(view.children[0].innerHTML, /href="#settings-templates">Dynamic templates/);
        assert.match(view.children[0].innerHTML, /Fixture design/);
        assert.match(view.children[0].innerHTML, /₹3,456/);
      }
      assert.doesNotMatch(view.innerHTML, /admin-access|Verify account|Request a quotation|data-f1|data-google/);
    }
    assert.deepEqual(calls.filter(url => url !== '/api/public/ratecard'), ['/api/team/me']);
    global.location.hash = 'admin';
    handlers.get('hashchange')();
    await new Promise(resolve => setImmediate(resolve));
    const card = view.children[0];
    assert.match(card.innerHTML, /admin-access/);
    assert.match(card.innerHTML, /Admin email<\/span><input[^>]*type="email"/);
    assert.match(card.innerHTML, /Admin password<\/span><input[^>]*type="password"/);
    assert.doesNotMatch(card.innerHTML, /data-google|Google sign-in|Team sign-in is not set up/);
    assert.doesNotMatch(card.innerHTML, /Request a quotation/);
    global.location.hash = 'history';
    handlers.get('hashchange')();
    assert.match(view.innerHTML, /<h1>History/);
    assert.doesNotMatch(view.innerHTML, /admin-access|Verify account|data-f1/);
    assert.deepEqual(calls.filter(url => url !== '/api/public/ratecard'), ['/api/team/me']);
  } finally { Object.assign(global, prev); }
});

test('published catalogue follows the saved card, exposes only customer pricing, and is read-only', async () => {
  const saved = db.getRateCard();
  try {
    const changed = structuredClone(saved);
    changed.rates.dev = 1731;
    changed.catalog[0].name = 'Updated published service';
    db.saveRateCard(changed);
    const res = await httpCall('/api/public/ratecard');
    assert.equal(res.status, 200);
    assert.deepEqual(Object.keys(res.value).sort(), ['currency', 'gstPercent', 'hourly', 'services']);
    assert.equal(res.value.hourly.find(r => r.label === 'Developer').amount, 1731);
    const first = changed.catalog[0], published = res.value.services[0];
    assert.deepEqual(Object.keys(published).sort(), ['basePrice','name','unit']);
    assert.equal(published.name, first.name);
    assert.equal(published.basePrice, Math.round((first.hours.dev || 0) * 1731 + (first.hours.design || 0) * changed.rates.design));
    assert.notEqual((await httpCall('/api/public/ratecard', 'PUT', { rates: { dev: 0 } }, appHeaders)).status, 200);
    assert.equal(db.getRateCard().rates.dev, 1731);
    assert.equal((await httpCall('/api/ratecard')).status, 401);
  } finally { db.saveRateCard(saved); }
});
test('verified team Overview retains saved invoice and payment totals while guest cannot read those records', async t => {
  nextGoogleJourney(t);
  const teamCookie = await teamSignIn();
  const headers = { cookie: teamCookie };
  const stats = await httpCall('/api/stats', 'GET', undefined, headers);
  const list = await httpCall('/api/quotes', 'GET', undefined, headers);
  assert.equal(stats.status, 200); assert.equal(list.status, 200);
  assert.ok(list.value.some(row => row.invoiceNumber && row.paidAmount > 0));
  assert.equal(stats.value.value.paid, list.value.reduce((sum, row) => sum + (row.paidAmount || 0), 0));
  assert.equal(stats.value.value.pending, list.value.reduce((sum, row) => sum + (row.invoiceNumber ? row.balance : 0), 0));
  assert.equal((await httpCall('/api/stats')).status, 401);
});

test('rate-card template picker renders catalogue rows and updates the visible estimate after a quantity change', async () => {
  const { templateView } = await import('../frontend/js/views/templates.js');
  const previous = global.fetch;
  const input = (defaultValue = '') => ({ value: defaultValue, defaultValue });
  const controls = new Map(['[data-template]', '[data-complexity]', '[data-urgency]', '[data-estimate]', '[data-error]'].map(k => [k, input()]));
  const rows = db.getRateCard().catalog.map(c => {
    const checkbox = input(), qty = input(String(c.defaultQty));
    return { dataset: { service: c.id }, classList: { toggle() {} }, querySelector(selector) { return selector.includes('checkbox') ? checkbox : qty; } };
  });
  const host = { innerHTML: '', querySelector: selector => controls.get(selector), querySelectorAll: selector => selector === '[data-service]' ? rows : [] };
  const prices = [];
  global.fetch = async (url, options) => {
    if (!['/api/public/templates', '/api/public/templates/estimate'].includes(url)) throw new Error('Unexpected route');
    const response = await httpCall(url, options.method || 'GET', options.body ? JSON.parse(options.body) : undefined, appHeaders);
    if (url.endsWith('/estimate')) prices.push(response.value.total);
    return Response.json(response.value, { status: response.status });
  };
  async function waitForEstimate(count) {
    for (let n = 0; n < 60 && prices.length < count; n++) await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(prices.length, count);
    await new Promise(resolve => setImmediate(resolve));
  }
  try {
    await templateView(host);
    assert.match(host.innerHTML, /Simple website/);
    assert.match(host.innerHTML, /Mobile app/);
    assert.doesNotMatch(host.innerHTML, /Save team template/);
    await waitForEstimate(1);
    const pages = rows.find(r => r.dataset.service === 'web_pages').querySelector('input[type=number]');
    pages.value = 8;
    pages.oninput();
    await waitForEstimate(2);
    assert.ok(prices[1] > prices[0]);
    assert.ok(controls.get('[data-estimate]').innerHTML.includes('₹' + prices[1].toLocaleString('en-IN')));
  } finally { global.fetch = previous; }
});

test('standalone password login works without Google, binds the session to the browser, and logout revokes access', async () => {
  const previous = process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_ID;
  try {
    const credentials = { email: db.load().admin.email, password: rotatedPassword };
    const wrong = await httpCall('/api/auth/direct/login', 'POST', { ...credentials, password: 'not-the-admin-password' }, appHeaders);
    assert.equal(wrong.status, 401);
    assert.equal(wrong.headers.get('set-cookie'), null);
    const correct = await httpCall('/api/auth/direct/login', 'POST', credentials, appHeaders);
    assert.equal(correct.status, 200);
    const cookies = correct.headers.getSetCookie().map(c => c.split(';')[0]);
    assert.equal(cookies.length, 2);
    for (const fragment of cookies) {
      assert.equal((await httpCall('/api/admin/settings', 'GET', undefined, { cookie: fragment })).status, 401);
    }
    const headers = { ...appHeaders, cookie: cookies.join('; ') };
    assert.equal((await httpCall('/api/team/me', 'GET', undefined, headers)).value.admin, true);
    assert.equal((await httpCall('/api/team/logout', 'POST', {}, headers)).status, 200);
    assert.equal((await httpCall('/api/admin/settings', 'GET', undefined, headers)).status, 401);
  } finally {
    if (previous !== undefined) process.env.GOOGLE_CLIENT_ID = previous;
  }
});

test('Admin tab in explicit password-only test mode waits for a successful server response', async () => {
  const { adminLogin } = await import('../frontend/js/views/login.js');
  const previous = global.fetch;
  const controls = new Map();
  const field = value => ({ value, focus() {} });
  const button = {};
  const form = { email: field('test'), password: field('test'), querySelector: () => button };
  controls.set('[data-f1]', form);
  const root = { innerHTML: '', querySelector(key) { if (!controls.has(key)) controls.set(key, {}); return controls.get(key); } };
  let done = false;
  const paths = [];
  try {
    global.fetch = async url => { paths.push(url); return Response.json({ error: 'Incorrect password' }, { status: 401 }); };
    adminLogin(root, () => { done = true; }, { direct: true });
    assert.doesNotMatch(root.innerHTML, /authenticator|QR|one-time-code/i);
    await form.onsubmit({ preventDefault() {} });
    assert.equal(done, false);
    global.fetch = async url => { paths.push(url); return Response.json({ ok: true }); };
    await form.onsubmit({ preventDefault() {} });
    assert.equal(done, true);
    assert.deepEqual(paths, ['/api/auth/direct/login', '/api/auth/direct/login']);
  } finally { global.fetch = previous; }
});

// Capture only synthetic deliveries in process. No live email provider or inbox is used.
test('admin email OTP: guarded delivery, same-browser verification, atomic one-time use and fail-closed errors', async () => {
  const savedFetch = global.fetch, realNow = Date.now;
  const envKeys = ['ADMIN_EMAIL_OTP_ENABLED', 'RESEND_API_KEY', 'EMAIL_FROM'];
  const savedEnv = Object.fromEntries(envKeys.map(k => [k, process.env[k]]));
  let clock = realNow() + 16 * 60000;
  const mail = [];
  let providerOK = true;
  const credentials = { email: db.load().admin.email, password: rotatedPassword };
  const key = random();
  const codeFrom = msg => msg.text.match(/code is (\d{6})\./)[1];
  const startDirect = body => httpCall('/api/auth/direct/login', 'POST', body || credentials, appHeaders);
  const deviceFrom = res => res.headers.getSetCookie().map(item => item.split(';')[0]).join('; ');
  const verifyDirect = (code, device) => httpCall('/api/auth/direct/email-otp', 'POST', { code }, { ...appHeaders, cookie: device || '' });
  try {
    Date.now = () => clock;
    global.fetch = async (url, opts) => {
      assert.equal(String(url), 'https://api.resend.com/emails');
      assert.equal(opts.headers.Authorization, 'Bearer ' + key);
      mail.push(JSON.parse(opts.body));
      return Response.json(providerOK ? { id: 'mock-delivery' } : { message: 'mock error' }, { status: providerOK ? 200 : 403 });
    };
    // Password-only sessions created before enabling the feature cannot silently count as 2FA sessions.
    process.env.ADMIN_EMAIL_OTP_ENABLED = 'false';
    const googleId = process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_ID; // password-only fallback exists only without Google sign-in
    let old;
    try { old = await startDirect(); } finally { process.env.GOOGLE_CLIENT_ID = googleId; }
    assert.equal(old.status, 200);
    const oldCookies = old.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
    process.env.ADMIN_EMAIL_OTP_ENABLED = 'true';
    assert.equal((await httpCall('/api/admin/settings', 'GET', undefined, { cookie: oldCookies })).status, 401);
    delete process.env.RESEND_API_KEY;
    assert.equal((await startDirect()).status, 502);
    process.env.RESEND_API_KEY = key;
    process.env.EMAIL_FROM = 'desk@sender.invalid';
    assert.equal((await startDirect({ ...credentials, password: 'incorrect' })).status, 401);
    assert.equal(mail.length, 0);
    const first = await startDirect({ ...credentials, to: 'client@unrelated.invalid' });
    assert.equal(first.status, 200);
    assert.equal(first.value.step, 'email-otp');
    assert.deepEqual(first.value, { step: 'email-otp', expiresInSeconds: 300 });
    assert.ok(!first.headers.getSetCookie().some(c => c.startsWith('qd_session=')));
    assert.equal(mail.length, 1);
    assert.deepEqual(mail[0].to, [credentials.email]);
    assert.equal(mail[0].from, process.env.EMAIL_FROM);
    const firstDevice = deviceFrom(first), firstCode = codeFrom(mail[0]);
    assert.equal((await httpCall('/api/admin/settings', 'GET', undefined, { cookie: firstDevice })).status, 401);
    assert.equal((await startDirect()).status, 429);
    assert.equal(mail.length, 1);
    assert.equal((await verifyDirect(firstCode)).status, 401);
    clock += 61000;
    const second = await startDirect();
    assert.equal(second.status, 200);
    assert.equal((await verifyDirect(firstCode, firstDevice)).status, 401);
    const device = deviceFrom(second), code = codeFrom(mail.at(-1));
    const attempts = await Promise.all([verifyDirect(code, device), verifyDirect(code, device)]);
    assert.deepEqual(attempts.map(r => r.status).sort(), [200, 401]);
    const success = attempts.find(r => r.status === 200);
    const signed = { cookie: success.headers.getSetCookie().map(c => c.split(';')[0]).join('; ') };
    assert.equal((await httpCall('/api/admin/settings', 'GET', undefined, signed)).status, 200);
    clock += 61000;
    const third = await startDirect();
    const thirdCode = codeFrom(mail.at(-1)), thirdDevice = deviceFrom(third);
    const wrong = thirdCode === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) assert.equal((await verifyDirect(wrong, thirdDevice)).status, 401);
    assert.equal((await verifyDirect(thirdCode, thirdDevice)).status, 401);
    clock += 61000;
    const fourth = await startDirect();
    assert.equal(fourth.status, 200);
    clock += 301000;
    assert.equal((await verifyDirect(codeFrom(mail.at(-1)), deviceFrom(fourth))).status, 401);
    providerOK = false;
    const failed = await startDirect();
    assert.equal(failed.status, 502);
    assert.equal(failed.headers.get('set-cookie'), null);
    assert.ok(!Object.hasOwn(failed.value, 'ticket'));
  } finally {
    global.fetch = savedFetch; Date.now = realNow;
    for (const k of envKeys) { if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k]; }
  }
});

test('team-bound admin OTP cannot be redeemed by a different team session', async t => {
  nextGoogleJourney(t);
  const teamA = await teamSignIn();
  const teamB = await teamSignIn();
  const previous = global.fetch;
  const realNow = Date.now;
  const names = ['ADMIN_EMAIL_OTP_ENABLED', 'RESEND_API_KEY', 'EMAIL_FROM'];
  const original = Object.fromEntries(names.map(k => [k, process.env[k]]));
  let otp;
  try {
    Date.now = () => realNow() + 45 * 60000;
    Object.assign(process.env, { ADMIN_EMAIL_OTP_ENABLED: 'true', RESEND_API_KEY: random(), EMAIL_FROM: 'testing@desk.invalid' });
    global.fetch = async (url, opts) => {
      assert.equal(String(url), 'https://api.resend.com/emails');
      otp = JSON.parse(opts.body).text.match(/code is (\d{6})\./)[1];
      return Response.json({ id: 'mock-team-mail' });
    };
    const headers = { ...appHeaders, cookie: teamA };
    const challenge = await httpCall('/api/auth/login', 'POST', { email: db.load().admin.email, password: rotatedPassword }, headers);
    assert.equal(challenge.value.step, 'email-otp');
    assert.deepEqual(challenge.value, { step: 'email-otp', expiresInSeconds: 300 });
    const cookies = challenge.headers.getSetCookie();
    assert.equal(cookies.length, 1);
    assert.ok(cookies[0].startsWith('qd_mfa_login=') && cookies[0].includes('HttpOnly'));
    const verify = team => httpCall('/api/auth/email-otp', 'POST', { code: otp }, {
      ...appHeaders, cookie: [team, cookies[0].split(';')[0]].join('; '),
    });
    assert.equal((await verify(teamB)).status, 401);
    assert.equal((await verify(teamA)).status, 200);
  } finally {
    global.fetch = previous; Date.now = realNow;
    for (const k of names) { if (original[k] === undefined) delete process.env[k]; else process.env[k] = original[k]; }
  }
});
