// Exercise the real API and session checks on loopback. The store, identities,
// signing keys and mail outbox are disposable; no provider requests leave this process.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const dns = require('node:dns').promises;
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

for (const key of Object.keys(process.env)) {
  if (/^(ADMIN_|AUTH0_|TEAM_|VERCEL|KV_REST_|QD_STORAGE|RAILWAY_|SUPABASE_|UPSTASH_|REDIS_|RESEND_|EMAIL_|UPI_|RAZORPAY_|OPENROUTER_|GOOGLE_|PUBLIC_URL|ANTHROPIC_|COMPANY_|INTAKE_|TRUST_PROXY)/i.test(key)) {
    delete process.env[key];
  }
}
const scratch = fs.mkdtempSync(path.join(__dirname, '..', '.audit-test-authorization-'));
const credentials = { email: 'owner@fixture.invalid', password: crypto.randomBytes(32).toString('hex') + 'A1' };
Object.assign(process.env, {
  DATA_DIR: scratch, NODE_ENV: 'test', ADMIN_EMAIL_OTP_ENABLED: 'false',
  GOOGLE_CLIENT_ID: 'fixture.apps.googleusercontent.com', GOOGLE_OWNER_EMAIL: credentials.email,
});
const transport = global.fetch;
const resolveMx = dns.resolveMx;
const keys = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
global.fetch = async url => {
  if (String(url) !== 'https://www.googleapis.com/oauth2/v3/certs') throw new Error('External request disabled');
  return Response.json({ keys: [{ ...keys.publicKey.export({ format: 'jwk' }), kid: 'test', alg: 'RS256' }] });
};
dns.resolveMx = async () => [{ exchange: 'mx.fixture.invalid', priority: 1 }];
const fixture = require('./owner-fixture.cjs');
fixture.testDevice();
const accounts = require('../backend/src/accounts');
const db = require('../backend/src/db');
const { match } = require('../backend/src/authorization');
const server = http.createServer(require('../backend/server'));
const guest = new Map();
let admin;
const realNow = Date.now;
let clock = realNow();
const nextApp = () => {
  clock += 31000;
  return fixture.appCode(clock);
};
let origin, customer, staff, quote;

async function request(browser, method, route, expected = 200, body = {}, headers = {}) {
  const result = await transport(origin + route, {
    method, redirect: 'error',
    headers: {
      'Content-Type': 'application/json', 'X-Requested-With': 'quotedesk',
      Cookie: [...browser.values()].join('; '), ...headers,
    },
    body: method === 'GET' ? undefined : JSON.stringify(body),
  });
  const data = result.headers.get('content-type')?.includes('application/json') ? await result.json() : await result.text();
  assert.equal(result.status, expected, `${method} ${route.split('?')[0]}`);
  assert.equal(result.headers.get('cache-control'), 'no-store');
  for (const header of result.headers.getSetCookie()) {
    const pair = header.split(';')[0];
    const name = pair.split('=')[0];
    if (pair.endsWith('=')) browser.delete(name);
    else browser.set(name, pair);
  }
  return data;
}

async function google(email, subject = 'fixture-' + email, access) {
  const browser = new Map();
  const challenge = await request(browser, 'POST', '/api/team/google/start');
  const { SignJWT } = await import('jose');
  const token = await new SignJWT({ email, hd: 'fixture.invalid', email_verified: true, nonce: challenge.nonce })
    .setProtectedHeader({ alg: 'RS256', kid: 'test' }).setIssuedAt().setExpirationTime('5m')
    .setSubject(subject).setIssuer('https://accounts.google.com')
    .setAudience(challenge.clientId).sign(keys.privateKey);
  await request(browser, 'POST', '/api/team/google/verify', 200, { credential: token, access });
  return browser;
}

const staffLogin = email => google(email, undefined, 'staff');
const clientLogin = (email, subject) => google(email, subject, 'client');

// Historical links predate removal of customer submissions. Only test data
// receives this immutable association; new owner entries have no portal key.
async function historical(email, fields, subject = 'fixture-' + email) {
  const saved = await request(admin, 'POST', '/api/inquiries', 201, { ...fields, email });
  const record = db.load().quotes.find(row => row.number === saved.number);
  record.accountKey = accounts.accountKey({ iss: 'https://accounts.google.com', sub: subject });
  db.save();
  return record;
}

before(async () => {
  Date.now = () => clock;
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = `http://127.0.0.1:${server.address().port}`;
  process.env.PUBLIC_URL = origin;
  admin = await google(credentials.email);
  const post = (url, body) => request(admin, 'POST', url, 200, body);
  assert.equal((await fixture.enroll(post, credentials.password)).ok, true);
  const member = 'staff-fixture@gmail.com';
  await request(admin, 'PUT', '/api/admin/google-members', 200, {
    current: credentials.password, appCode: nextApp(), members: [member],
    profiles: [{ email: member, scope: 'own', canSeeInvoices: true, canDraft: true }],
  });
  staff = await staffLogin(member);
  customer = await clientLogin('customer@fixture.invalid');
  quote = await historical('customer@fixture.invalid', { name: 'Portal customer', serviceId: 'web_pages', units: 1 });
  assert.ok(quote?.accountKey);
});

after(async () => {
  Date.now = realNow;
  server.closeAllConnections();
  await new Promise(done => server.close(done));
  global.fetch = transport;
  dns.resolveMx = resolveMx;
  fs.rmSync(scratch, { recursive: true, force: true });
});

test('unregistered API operations have no default grant, even for administrators', async () => {
  for (const [method, route] of [
    ['GET', '/api/admin/unregistered'], ['POST', '/api/stats'], ['POST', '/api/auth/me'],
    ['POST', `/api/quotes/${quote.id}/invoice`], ['GET', `/api/quotes/${quote.id}/approve`],
    ['POST', `/api/quotes/${quote.id}/unregistered`], ['PUT', '/api/public/ratecard'],
  ]) {
    assert.equal(match(method, route), null);
    await request(admin, method, route, 404);
  }
});

test('guest access includes the catalogue and sign-in status, not private workspaces', async () => {
  await request(guest, 'GET', '/api/public/ratecard');
  assert.equal((await request(guest, 'GET', '/api/team/me')).session, null);
  for (const path of ['account/enquiries', 'quotes', 'templates', 'admin/settings', 'history.csv']) {
    await request(guest, 'GET', '/api/' + path, 401);
  }
  await request(guest, 'POST', '/api/session/activity', 401);
  await request(guest, 'POST', '/api/inquiries', 401);
});

test('customer enquiries and client links do not grant workspace access', async () => {
  const [own] = await request(customer, 'GET', '/api/account/enquiries');
  assert.equal(own.number, quote.number);
  const doc = new URL(own.links.view);
  await request(guest, 'GET', doc.pathname + doc.search);
  await request(admin, 'GET', doc.pathname, 404);
  for (const path of ['stats', 'history', 'quotes', `quotes/${quote.id}`, `quotes/${quote.id}/invoice`, 'ratecard', 'templates']) {
    await request(customer, 'GET', '/api/' + path, 403);
  }
});

test('a portal tab detects a new sign-in even when the display email is unchanged', async () => {
  const first = await request(customer, 'GET', '/api/team/me');
  const next = await clientLogin(first.email);
  const current = await request(next, 'GET', '/api/team/me');
  assert.ok(first.portalView && current.portalView);
  assert.notEqual(first.portalView, current.portalView);
  const oldView = { 'X-QuoteDesk-View': first.portalView };
  await request(next, 'GET', '/api/account/enquiries', 401, {}, oldView);
  const count = db.load().quotes.length;
  await request(next, 'POST', '/api/account/enquiries', 404, { name: 'Unsent draft' }, oldView);
  assert.equal(db.load().quotes.length, count);
  const rows = await request(next, 'GET', '/api/account/enquiries', 200, {}, {
    'X-QuoteDesk-View': current.portalView,
  });
  assert.equal(rows[0].number, quote.number);
});

test('a customer draft keeps its verified recipient and hides unpublished amounts', async () => {
  const { number } = await historical('customer@fixture.invalid', {
    name: 'Review customer', text: 'A custom bespoke service for an unusual workflow',
  });
  const draft = db.load().quotes.find(row => row.number === number);
  assert.equal(draft.status, 'needs_review');
  const [record] = await request(customer, 'GET', '/api/account/enquiries');
  assert.equal(record.total, null);
  assert.equal(record.links, null);
  await request(admin, 'PUT', `/api/quotes/${draft.id}`, 400, { client: { email: 'different@fixture.invalid' } });
  assert.equal(draft.client.email, 'customer@fixture.invalid');
});

test('customers sharing an email keep separate quotes, invoices and payment summaries', async () => {
  const email = 'billing@fixture.invalid';
  const first = await clientLogin(email, 'billing-first');
  const second = await clientLogin(email, 'billing-second');
  const portal = '/api/account/enquiries';
  const list = browser => request(browser, 'GET', portal);
  const submit = (browser, name, units) => historical(email, { name, serviceId: 'web_pages', units },
    browser === first ? 'billing-first' : 'billing-second');
  const a = await submit(first, 'First customer', 1);
  const b = await submit(second, 'Second customer', 2);
  // A separately entered quote for the same mailbox belongs to neither portal.
  await request(admin, 'POST', '/api/inquiries', 201, {
    name: 'Office entry', email, mode: 'catalog', items: [{ id: 'web_pages', qty: 3 }], autoSend: false,
  });
  const [mine, theirs] = await Promise.all([list(first), list(second)]);
  assert.deepEqual(mine.map(row => row.number), [a.number]);
  assert.deepEqual(theirs.map(row => row.number), [b.number]);
  assert.notEqual(mine[0].links.view, theirs[0].links.view);

  const accept = new URL(mine[0].links.accept);
  await request(first, 'POST', accept.pathname + accept.search);
  const issued = db.load().quotes.find(row => row.number === a.number);
  assert.ok(issued.invoiceNumber);
  await request(admin, 'POST', `/api/quotes/${issued.id}/pay`, 200, {
    mode: 'Bank transfer', ref: 'FIXTURE-BILLING-001', amount: 100, expectedPaid: 0,
  });
  assert.deepEqual(await list(first), [{
    number: a.number, invoice: issued.invoiceNumber, status: 'accepted', at: issued.createdAt,
    total: issued.pricing.total, paid: 100, links: mine[0].links,
  }]);
  assert.deepEqual(await list(second), theirs);
});

test('each printable document gives only the print script a fresh CSP nonce', async () => {
  const records = await request(customer, 'GET', '/api/account/enquiries');
  const link = records.find(row => row.number === quote.number).links.view;
  assert.equal(new URL(link).origin, origin);
  const nonces = new Set();
  for (let i = 0; i < 2; i++) {
    const result = await transport(link, { redirect: 'error' });
    assert.equal(result.status, 200);
    const nonce = result.headers.get('content-security-policy').match(/script-src 'nonce-([^']+)'/)[1];
    const html = await result.text();
    assert.ok(html.includes(`<script nonce="${nonce}">document.getElementById('print')`));
    assert.equal(html.match(/<script\b/g).length, 1);
    nonces.add(nonce);
  }
  assert.equal(nonces.size, 2);
});

test('public document, acceptance and payment operations have separate method rules', () => {
  const root = '/api/public/';
  const id = quote.id;
  for (const [method, path] of [
    ['GET', `doc/${id}`], ['GET', `accept/${id}`], ['POST', `accept/${id}`], ['GET', `pay/${id}`],
    ['GET', `pay/${id}/status`], ['POST', `pay/${id}/qr`], ['POST', `pay/${id}/check`],
  ]) assert.equal(match(method, root + path).access, 'link');
  assert.equal(match('POST', root + `doc/${id}`), null);
  assert.equal(match('POST', root + `accept/${id}/qr`), null);
  assert.equal(match('GET', root + `pay/${id}/check`), null);
});

test('staff can read their own submissions without client link tokens or ownership keys', async () => {
  const own = await request(staff, 'POST', '/api/staff/drafts', 201, {
    name: 'Member submission', mode: 'catalog', items: [{ id: 'web_pages', qty: 1 }],
  });
  await request(staff, 'GET', `/api/quotes/${quote.id}`, 404);
  await request(staff, 'GET', `/api/quotes/${quote.id}/invoice`, 404);
  for (const path of ['stats', 'history', 'ratecard', 'templates', 'auth/me', `quotes/${own.id}/invoice`]) {
    await request(staff, 'GET', '/api/' + path);
  }
  const rows = await request(staff, 'GET', '/api/quotes');
  const detail = await request(staff, 'GET', `/api/quotes/${own.id}`);
  assert.equal(detail.number, own.number);
  assert.deepEqual(rows.map(row => row.id), [own.id]);
  for (const record of [...rows, detail]) {
    assert.ok(!Object.hasOwn(record, 'token'));
    assert.ok(!Object.hasOwn(record, 'accountKey'));
  }
});

test('exports, configuration, AI, pricing and workspace changes require an administrator', async () => {
  const settings = structuredClone(db.load().settings);
  const rates = db.getRateCard();
  for (const browser of [staff, customer]) {
    for (const path of ['admin/settings', 'admin/reminders', 'admin/starters', 'admin/archives', 'history.csv']) {
      await request(browser, 'GET', '/api/' + path, 403);
    }
    for (const path of ['admin/company', 'admin/google-members', 'admin/payment', 'ratecard']) {
      await request(browser, 'PUT', '/api/' + path, 403);
    }
    for (const path of [
      'admin/export', 'admin/ai/catalog-suggestions', 'admin/backup', 'admin/archives', 'admin/archives/download', 'admin/mail/retry', 'admin/logout-all', 'admin/password',
      'admin/recovery-code', 'admin/templates', 'admin/test-delivery', 'price', 'inquiries',
    ]) await request(browser, 'POST', '/api/' + path, 403);
  }
  assert.deepEqual(db.load().settings, settings);
  assert.deepEqual(db.getRateCard(), rates);
});

test('all quote and payment changes are checked before business processing', async () => {
  const before = structuredClone(db.load().quotes);
  for (const browser of [staff, customer]) {
    const route = `/api/quotes/${quote.id}`;
    await request(browser, 'PUT', route, 403);
    for (const action of [
      'approve', 'accept', 'resend-invoice', 'pay', 'qr', 'check-qr', 'verify-claim',
      'copy', 'revise', 'finalize', 'bank-extra', 'bank-return',
      'delete', 'brief', 'reminder-draft', 'reminder', 'discard', 'reopen',
    ]) await request(browser, 'POST', `${route}/${action}`, 403);
  }
  assert.deepEqual(db.load().quotes, before);
});

test('verified Google owner administration permits business operations, not a portal or staff identity', async () => {
  await request(admin, 'GET', '/api/admin/settings');
  await request(admin, 'GET', '/api/history.csv');
  const draft = await request(admin, 'POST', '/api/inquiries', 201, {
    name: 'Workspace draft', mode: 'catalog', items: [{ id: 'web_pages', qty: 1 }], autoSend: false,
  });
  await request(admin, 'POST', `/api/quotes/${draft.id}/discard`);
  await request(admin, 'GET', '/api/account/enquiries', 403);
  await request(admin, 'POST', '/api/auth/login', 403);
  await request(customer, 'POST', '/api/auth/login', 403);
  await request(staff, 'POST', '/api/auth/direct/login', 404);
  await request(staff, 'POST', '/api/auth/login', 403);
});

test('reports use current owner records, preserve ordering, and reject a changed selection', async () => {
  const report = (keys, status) => request(admin, 'POST', '/api/admin/export', status, { kind: 'quotes', format: 'json', keys });
  const draft = await request(admin, 'POST', '/api/inquiries', 201, {
    name: 'Selected report row', mode: 'catalog', items: [{ id: 'web_pages', qty: 1 }], autoSend: false,
  });
  const rows = await request(admin, 'GET', '/api/quotes');
  const chosen = rows.find(r => r.id === draft.id);
  const first = rows.find(r => r.id !== draft.id);
  const keys = [first.exportKey, chosen.exportKey];
  const result = await report(keys, 200);
  assert.deepEqual(result.map(r => r.quote), [first.number, chosen.number]);
  assert.equal(result[1].quotedINR, draft.pricing.total);
  assert.equal(result[1].balanceINR, null);
  assert.deepEqual(Object.keys(result[1]), ['quote','invoice','client','company','status','created','quotedINR','receivedINR','balanceINR']);
  await request(admin, 'POST', `/api/quotes/${draft.id}/discard`);
  assert.match((await report(keys, 409)).error, /changed/i);
});

test('ending elevation locks business data on the same owner sign-in', async () => {
  const browser = await google(process.env.GOOGLE_OWNER_EMAIL);
  await request(browser, 'POST', '/api/auth/login', 200, { password: credentials.password, appCode: nextApp() });
  await request(browser, 'GET', '/api/history.csv');
  await request(browser, 'POST', '/api/auth/logout');
  // A tab still displaying the old role cannot renew that elevation.
  await request(browser, 'POST', '/api/session/activity', 401, { role: 'admin' });
  await request(browser, 'GET', '/api/history', 403);
  await request(browser, 'GET', '/api/history.csv', 403);
  assert.equal((await request(browser, 'GET', '/api/team/me')).session.role, 'owner');
});

test('admin inactivity drops privileges while the Google owner session is active', async t => {
  const browser = await google(process.env.GOOGLE_OWNER_EMAIL);
  await request(browser, 'POST', '/api/auth/login', 200, { password: credentials.password, appCode: nextApp() });
  const later = Date.now() + 31 * 60000;
  t.mock.method(Date, 'now', () => later);
  await request(browser, 'GET', '/api/admin/settings', 403);
  await request(browser, 'GET', '/api/quotes', 403);
  assert.equal((await request(browser, 'GET', '/api/team/me')).admin, false);
});

test('new staff default to own records only, and removal ends access', async () => {
  const member = 'temporary-staff-fixture@gmail.com';
  const update = members => request(admin, 'PUT', '/api/admin/google-members', 200, {
    current: credentials.password, appCode: nextApp(), members,
  });
  await update([member]);
  const browser = await staffLogin(member);
  const info = await request(browser, 'GET', '/api/team/me');
  assert.equal(info.scope, 'own');
  assert.equal(info.canSeeInvoices, false);
  assert.equal(info.canDraft, false);
  assert.deepEqual(await request(browser, 'GET', '/api/quotes'), []);
  await request(browser, 'POST', '/api/auth/login', 403);
  await request(browser, 'GET', '/api/admin/settings', 403);
  await update([]);
  await request(browser, 'GET', '/api/admin/settings', 403);
  await request(browser, 'GET', '/api/history', 403);
  assert.equal((await request(browser, 'GET', '/api/team/me')).session.role, 'personal');
});

test('an owner delegates own-only draft preparation and sees its activity', async () => {
  const email = 'drafter-fixture@gmail.com';
  const update = (scope, canDraft) => request(admin, 'PUT', '/api/admin/google-members', 200, {
    current: credentials.password, appCode: nextApp(), members: [email], profiles: [{ email, scope, canDraft }],
  });
  const settings = await update('own', true);
  const person = await staffLogin(email);
  const me = await request(person, 'GET', '/api/team/me');
  assert.ok(me.canDraft && me.scope === 'own');
  assert.equal((await request(person, 'GET', '/api/quotes')).length, 0);
  const scope = { name: 'Local fixture', mode: 'catalog', items: [{ id: 'web_pages', qty: 2 }] };
  const preview = await request(person, 'POST', '/api/staff/price', 200, scope);
  const draft = await request(person, 'POST', '/api/staff/drafts', 201, scope);
  assert.equal(preview.total, draft.pricing.total);
  assert.ok(!draft.sentAt && !draft.adjustment);
  assert.equal((await request(person, 'GET', '/api/quotes')).length, 1);
  assert.equal((await request(person, 'GET', '/api/stats')).total, 1);
  assert.equal((await request(person, 'GET', '/api/history')).length, 1);
  const log = await request(admin, 'GET', '/api/admin/activity');
  const item = log.rows.find(r => r.record === draft.number);
  assert.ok(item.actor.includes(settings.google.profiles[0].id.slice(0, 8)));
  assert.ok(!JSON.stringify(item).includes(email));
  await update('own', false);
  assert.equal((await request(person, 'GET', '/api/team/me')).canDraft, false);
  assert.equal((await request(person, 'GET', '/api/stats')).total, 1);
  await request(admin, 'PUT', '/api/admin/google-members', 200, { current: credentials.password, appCode: nextApp(), members: [] });
});
