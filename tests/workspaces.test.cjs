// Recording 5: an account is not a role. Exercise the real HTTP handler on
// loopback with synthetic Google, authenticator and email fixtures only.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const dns = require('node:dns').promises;
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

for (const key of Object.keys(process.env)) {
  if (/^(ADMIN_|AUTH0_|TEAM_|VERCEL|RAILWAY_|SUPABASE_|KV_REST_|UPSTASH_|REDIS_|RESEND_|EMAIL_|UPI_|RAZORPAY_|OPENROUTER_|GOOGLE_|PUBLIC_URL|ANTHROPIC_|COMPANY_|INTAKE_|TRUST_PROXY|BANK_|CRON_|QD_)/i.test(key)) {
    delete process.env[key];
  }
}
const scratch = fs.mkdtempSync(path.join(__dirname, '..', '.audit-test-workspaces-'));
const secret = () => crypto.randomBytes(32).toString('hex');
const alice = { email: 'alice@fixture.invalid', sub: 'fixture-alice@fixture.invalid' };
const bob = { email: 'bob@fixture.invalid', sub: 'fixture-bob@fixture.invalid' };
const charlie = 'charlie@fixture.invalid';
Object.assign(process.env, {
  DATA_DIR: scratch, NODE_ENV: 'test', ADMIN_EMAIL_OTP_ENABLED: 'false',
  COMPANY_NAME: 'Atlas Studio', COMPANY_PHONE: '+91 1111111111', UPI_ID: 'atlas@fixture',
  CRON_SECRET: secret(), RESEND_API_KEY: secret(), EMAIL_FROM: 'site@fixture.invalid',
});
const transport = global.fetch;
const resolveMx = dns.resolveMx;
const sent = [];
let failReminderTo = '';
global.fetch = async (url, options) => {
  if (String(url) !== 'https://api.resend.com/emails') throw new Error('External request disabled');
  sent.push({ ...JSON.parse(options.body), deliveryKey: options.headers['Idempotency-Key'] });
  const row = sent.at(-1);
  if (failReminderTo && row.to.includes(failReminderTo) && row.deliveryKey?.startsWith('qd-reminder-')) {
    return Response.json({}, { status: 503 });
  }
  return Response.json({ id: 'local-' + sent.length });
};
dns.resolveMx = async () => [{ exchange: 'mx.fixture.invalid', priority: 1 }];
const fixture = require('./owner-fixture.cjs');
const provider = fixture.install(alice.email);
const spaces = require('../backend/src/workspaces');
const server = http.createServer(require('../backend/server'));
const realTime = Date.now;
let clock = realTime();
let origin;
function nextCode() {
  clock += 31000;
  return fixture.appCode();
}
before(async () => {
  Date.now = () => clock;
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = 'http://127.0.0.1:' + server.address().port;
  process.env.PUBLIC_URL = origin;
});
after(async () => {
  Date.now = realTime;
  global.fetch = transport;
  dns.resolveMx = resolveMx;
  server.closeAllConnections();
  await new Promise(done => server.close(done));
  fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
});

const empty = () => ({ settings: {}, quotes: [] });
const main = () => ({ id: spaces.PRIMARY, owner: alice, store: empty() });
test('the directory lists only local grants and never returns the stores or Google identifiers', () => {
  const original = main();
  const other = { id: 'a'.repeat(24), owner: bob, store: empty() };
  const directory = [original, other];
  assert.deepEqual(spaces.available(directory, alice), [{ id: 'main', name: 'Atlas Studio', role: 'owner' }]);
  assert.throws(() => spaces.choose(directory, alice, other.id), { code: 403 });
  other.store.settings.googleMembers = [alice.email];
  assert.equal(spaces.roleOf(other, alice), 'staff');
  const [entry] = spaces.available([other], alice);
  assert.match(entry.id, /^staff_[a-f0-9]{24}$/);
  assert.equal(spaces.choose([other], alice, entry.id).space.id, other.id);
  assert.throws(() => spaces.create([other], alice, 'Not allowed', empty), { code: 403 });
  other.store.settings.staff = [{ email: alice.email, role: 'admin' }];
  assert.equal(spaces.roleOf(other, alice), 'admin');
  assert.equal(spaces.roleOf(original, alice), 'owner');
  other.store.settings.googleMembers = [];
  assert.equal(spaces.roleOf(other, alice), null);
});

test('only the designated first owner may enroll; pinned identities survive repeat sign-in', () => {
  const first = main();
  first.owner = spaces.primaryOwner(first.store, alice.email);
  assert.equal(spaces.roleOf(first, bob), null);
  assert.equal(spaces.roleOf(first, alice), 'owner');
  spaces.pin(first, alice);
  spaces.pin(first, alice);
  assert.deepEqual(first.store.googleBindings, [alice]);
  const different = { email: alice.email, sub: 'different-identity' };
  assert.equal(spaces.roleOf(first, different), null);
  assert.throws(() => spaces.pin(first, different), { code: 403 });
  first.store.admin = { email: alice.email, googleSub: alice.sub };
  assert.deepEqual(spaces.primaryOwner(first.store, bob.email), alice);
});

test('new businesses start empty, use distinct ids and normalize names within the account', () => {
  const directory = [main()];
  directory[0].store.quotes.push({ number: 'Q-1' });
  const child = spaces.create(directory, alice, '  Cedar   Works  ', empty);
  directory.push(child);
  assert.match(child.id, /^[a-f0-9]{24}$/);
  assert.deepEqual(child.store.settings, { company: { name: 'Cedar Works' } });
  assert.deepEqual(child.store.quotes, []);
  assert.deepEqual(child.store.googleBindings, [alice]);
  assert.throws(() => spaces.create(directory, alice, 'cedar works', empty), { code: 409 });
  assert.throws(() => spaces.create(directory, bob, 'Unapproved', empty), { code: 403 });
  for (const name of [null, {}, '', '  ', 'a'.repeat(81), '<tag>', 'Line\nbreak', '=value']) {
    assert.throws(() => spaces.create(directory, alice, name, empty), { code: 400 });
  }
  while (directory.length < 10) directory.push(spaces.create(directory, alice, 'Business ' + directory.length, empty));
  assert.throws(() => spaces.create(directory, alice, 'Over limit', empty), { code: 409 });
});

test('legacy document references stay valid; secondary documents and archive scopes are distinct', () => {
  const id = 'b'.repeat(24);
  const primary = spaces.quoteId('main');
  const child = spaces.quoteId(id);
  assert.match(primary, /^[a-f0-9]{12}$/);
  assert.equal(spaces.documentSpace(primary), 'main');
  assert.equal(spaces.documentSpace(child), id);
  assert.equal(spaces.documentSpace('other' + child), 'main');
  assert.equal(spaces.namespace('site', 'main'), 'site');
  assert.notEqual(spaces.namespace('site', id), 'site');
  assert.notEqual(spaces.namespace('site', id, bob.sub), spaces.namespace('site', id, alice.sub));
});

// Each instance models a separate browser. A normal refresh fetches the current
// marker; a background tab must supply the marker it actually rendered with.
function browser() {
  const cookies = new Map();
  let context;
  async function request(method, route, body, expected = 200, marker = context, extra = {}) {
    const res = await transport(origin + route, {
      method, redirect: 'error', headers: {
        'Content-Type': 'application/json', 'X-Requested-With': 'quotedesk',
        Cookie: [...cookies.values()].join('; '),
        ...(marker ? { 'X-QuoteDesk-Context': marker } : {}), ...extra,
      },
      body: method === 'GET' ? undefined : JSON.stringify(body),
    });
    const data = res.headers.get('content-type')?.includes('application/json') ? await res.json() : await res.text();
    assert.equal(res.status, expected, `${method} ${route.split('?')[0]}: ${data?.error || res.status}`);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    for (const header of res.headers.getSetCookie()) {
      const pair = header.split(';')[0];
      const name = pair.split('=')[0];
      if (pair.endsWith('=')) cookies.delete(name);
      else cookies.set(name, pair);
    }
    return data;
  }
  const get = (route, status) => request('GET', route, null, status);
  const post = (route, body, status) => request('POST', route, body, status);
  const put = (route, body, status) => request('PUT', route, body, status);
  async function refresh() {
    const me = await request('GET', '/api/team/me', null, 200, null);
    context = me.workspaceContext;
    return me;
  }
  async function signIn(email, access) {
    context = null; // sign-in starts on a fresh document, not in the previous workspace
    await provider.google(post, email, undefined, access);
    return refresh();
  }
  async function enter(id) {
    const opened = await post('/api/workspaces/switch', { id });
    assert.equal(opened.id, id);
    return refresh();
  }
  async function create(name) {
    const created = await post('/api/workspaces', { name }, 201);
    const me = await refresh();
    assert.equal(me.workspaceId, created.id);
    assert.equal(me.workspaceRole, 'owner');
    return me;
  }
  const members = (password, profiles, expectedVersion, status = 200) => put('/api/admin/google-members', {
    current: password, appCode: nextCode(), members: profiles.map(row => row.email), profiles, expectedVersion,
  }, status);
  return { request, get, post, put, refresh, signIn, enter, create, members };
}
const quote = name => ({ name, email: 'client@fixture.invalid', mode: 'catalog',
  items: [{ id: 'web_pages', qty: 1 }], autoSend: false });
async function issue(client, name) {
  const q = await client.post('/api/inquiries', quote(name), 201);
  await client.post(`/api/quotes/${q.id}/approve`, {});
  await client.post(`/api/quotes/${q.id}/accept`, {});
  const invoice = await client.get(`/api/quotes/${q.id}`);
  assert.ok(invoice.invoiceNumber);
  return invoice;
}

test('personal and signed-out visitors cannot create or enumerate businesses', async () => {
  const visitor = browser();
  await visitor.get('/api/workspaces', 401);
  await visitor.post('/api/workspaces', { name: 'Visitor' }, 401);
  const me = await visitor.signIn('customer@fixture.invalid', 'client');
  assert.equal(me.workspace, 'personal');
  assert.equal(me.workspaces, undefined);
  await visitor.get('/api/workspaces', 403);
  await visitor.post('/api/workspaces', { name: 'Visitor' }, 403);
});

test('two independent owners share access, without sharing data, roles or admin factors', async t => {
  const a = browser(), b = browser();
  const passA = secret() + 'A1', passB = secret() + 'B2';
  assert.equal((await a.signIn(alice.email)).ownerAccess.step, 'enroll');
  await fixture.enroll(a.post, passA);
  const original = await a.refresh();
  assert.equal(original.workspaceId, 'main');
  assert.equal(original.admin, true);
  const atlas = await issue(a, 'Atlas Client');
  const mainRow = (await a.get('/api/quotes'))[0];
  const primaryRate = await a.get('/api/ratecard');
  await a.put('/api/ratecard', { gstPercent: 11 });
  const staffGrant = email => ({ email, role: 'staff', canDraft: true });
  const grants = [staffGrant(bob.email), staffGrant(charlie)];
  const initial = await a.members(passA, grants);
  const [bobSpace, charlieSpace] = initial.google.profiles.map(row => row.workspaceId);
  const review = id => '/api/admin/staff-workspace?id=' + id;
  const invite = '/api/admin/staff-invite';
  const c = browser();
  await t.test('administrator creates two private staff workspaces by email before their first sign-in', async () => {
    assert.match(bobSpace, /^staff_[a-f0-9]{24}$/);
    assert.notEqual(bobSpace, charlieSpace);
    assert.deepEqual(initial.google.profiles.map(member => member.linked), [false, false]);
    assert.deepEqual((await a.get(review(bobSpace))).rows, []);
    assert.deepEqual((await a.get(review(charlieSpace))).rows, []);
    const previous = sent.length;
    await a.post(invite, { workspaceId: charlieSpace }, 400);
    assert.equal(sent.length, previous);
    const result = await a.post(invite, { workspaceId: charlieSpace, current: passA, appCode: nextCode() });
    assert.equal(result.accepted, true);
    assert.deepEqual(sent.at(-1).to, [charlie]);
    assert.ok(sent.at(-1).text.includes(origin + '/?access=staff#overview'));
    assert.ok(!sent.at(-1).text.includes(passA));
    assert.doesNotMatch(sent.at(-1).text, /Atlas Client|@fixture|staff_|\?t=/);
  });
  await t.test('staff sign in directly to their workspace, with independent records and no member controls', async () => {
    const staff = await b.signIn(bob.email, 'staff');
    const other = await c.signIn(charlie, 'staff');
    assert.equal(staff.workspaceRole, 'staff');
    assert.equal(staff.ownerAccess, undefined);
    assert.equal(staff.admin, false);
    assert.equal(staff.workspaceId, bobSpace);
    assert.equal(other.workspaceId, charlieSpace);
    assert.deepEqual(staff.workspaces.map(row => row.id), [bobSpace]);
    assert.deepEqual(other.workspaces.map(row => row.id), [charlieSpace]);
    await b.post('/api/workspaces', { name: 'Not a business owner' }, 403);
    await b.post('/api/workspaces/switch', { id: charlieSpace }, 403);
    await b.post('/api/workspaces/switch', { id: 'main' }, 403);
    await c.get(review(bobSpace), 403);
    await c.post(invite, { workspaceId: charlieSpace }, 403);
    await b.put('/api/admin/google-members', { members: [] }, 403);
    assert.deepEqual(await b.get('/api/quotes'), []);
    const one = await b.post('/api/staff/drafts', quote('First member submission'), 201);
    const two = await c.post('/api/staff/drafts', quote('Second member submission'), 201);
    await b.get('/api/quotes/' + two.id, 404);
    await c.get('/api/quotes/' + one.id, 404);
    await b.get('/api/quotes/' + atlas.id, 404);
    assert.deepEqual((await b.get('/api/quotes')).map(q => q.id), [one.id]);
    assert.deepEqual((await c.get('/api/quotes?view=overview')).quotes.map(q => q.id), [two.id]);
    assert.equal((await c.get('/api/stats')).total, 1);
    assert.deepEqual((await b.get('/api/history')).map(row => row.quoteId), [one.id]);
    const byBob = await a.get(review(bobSpace));
    assert.deepEqual(byBob.rows.map(row => row.id), [one.id]);
    assert.equal(byBob.email, bob.email);
    assert.deepEqual((await a.get(review(charlieSpace))).rows.map(row => row.id), [two.id]);
    const after = (await a.get('/api/admin/settings')).google;
    assert.deepEqual(after.profiles.map(row => row.records), [1, 1]);
    assert.deepEqual(after.profiles.map(row => row.linked), [true, true]);
    assert.equal(after.version, initial.google.version, 'first sign-in and activity are not permission edits');
    await a.members(passA, [{ ...grants[0], scope: 'workspace' }, grants[1]], after.version, 400);
    const restricted = await a.members(passA, [{ ...grants[0], canDraft: false }], after.version);
    assert.equal(restricted.google.profiles[0].workspaceId, bobSpace);
    assert.equal((await b.refresh()).canDraft, false);
    await b.post('/api/staff/drafts', quote('Read only'), 403);
    await c.get('/api/quotes', 401);
    await a.get(review(charlieSpace), 404);
    await a.post(invite, { workspaceId: charlieSpace }, 404);
    const restored = await a.members(passA, grants);
    assert.notEqual(restored.google.profiles[1].workspaceId, charlieSpace);
    await c.signIn(charlie, 'staff');
    assert.deepEqual(await c.get('/api/quotes'), [], 're-approval does not inherit a previous workspace');
    assert.equal((await a.get('/api/quotes')).length, 3, 'administrators retain the original records');
  });
  await a.members(passA, [{ email: bob.email, role: 'admin' }]);
  const promotedBob = await b.refresh();
  assert.equal(promotedBob.ownerAccess.step, 'enroll');
  assert.equal(promotedBob.admin, false);
  await b.get('/api/admin/settings', 403);
  await b.post('/api/workspaces', { name: 'Not yet verified' }, 403);
  await fixture.enroll(b.post, passB);
  assert.equal((await b.refresh()).admin, true);
  const birch = await b.create('Birch Design');
  assert.equal(birch.admin, true);
  await a.members(passA, [staffGrant(bob.email)]);
  const birchInvoice = await issue(b, 'Birch Client');

  await t.test('no implicit membership or visibility into another owner’s records, links or reports', async () => {
    assert.deepEqual((await a.get('/api/workspaces')).workspaces.map(row => row.id), ['main']);
    await a.post('/api/workspaces/switch', { id: birch.workspaceId }, 403);
    assert.equal(atlas.number, birchInvoice.number);
    assert.equal(atlas.invoiceNumber, birchInvoice.invoiceNumber);
    assert.notEqual(atlas.id, birchInvoice.id);
    assert.equal(spaces.documentSpace(birchInvoice.id), birch.workspaceId);
    await a.get(`/api/quotes/${birchInvoice.id}`, 404);
    await b.get(`/api/quotes/${atlas.id}/invoice`, 404);
    assert.doesNotMatch(JSON.stringify(await b.get('/api/history')), /Atlas Client/);
    await b.post('/api/admin/export', { kind: 'quotes', format: 'csv', keys: [mainRow.exportKey] }, 409);
    const backup = await b.post('/api/admin/backup', { current: passB });
    assert.deepEqual(backup.quotes.map(q => q.id), [birchInvoice.id]);
    assert.doesNotMatch(JSON.stringify(backup), /Atlas Client|atlas@fixture/);
  });

  await t.test('owned second business starts clean; stale tabs cannot save changes into the new business', async () => {
    const before = await a.refresh();
    await a.request('POST', '/api/workspaces', { name: 'Cedar' }, 409, null);
    const cedar = await a.create('Cedar Works');
    assert.equal(cedar.admin, true);
    assert.deepEqual(cedar.workspaces.map(row => row.role), ['owner', 'owner']);
    assert.notEqual(before.workspaceContext, cedar.workspaceContext);
    await a.request('POST', '/api/inquiries', quote('Stale'), 401, before.workspaceContext);
    await a.request('POST', '/api/inquiries', quote('Missing'), 401, null);
    assert.deepEqual(await a.get('/api/quotes'), []);
    const settings = await a.get('/api/admin/settings');
    assert.equal(settings.company.name, 'Cedar Works');
    assert.equal(settings.company.phone, '');
    assert.equal(settings.payment.upiId, '');
    assert.deepEqual(settings.google.members, []);
    assert.equal((await a.get('/api/ratecard')).gstPercent, primaryRate.gstPercent);
    await a.put('/api/ratecard', { gstPercent: 7 });
    await issue(a, 'Cedar Client');
    const concurrent = await Promise.all([a.get('/api/quotes'), b.get('/api/quotes'), a.get('/api/admin/settings'), b.get('/api/admin/settings')]);
    assert.deepEqual(concurrent.slice(0, 2).map(rows => rows.map(q => q.client.name)), [['Cedar Client'], ['Birch Client']]);
    assert.deepEqual(concurrent.slice(2).map(row => row.company.name), ['Cedar Works', 'Birch Design']);
    const back = await a.enter('main');
    assert.notEqual(back.workspaceContext, before.workspaceContext);
    assert.equal((await a.get('/api/ratecard')).gstPercent, 11);
    assert.equal((await a.get('/api/admin/settings')).payment.upiId, 'atlas@fixture');
    assert.deepEqual((await a.get('/api/quotes')).filter(q => q.invoiceNumber).map(q => q.id), [atlas.id]);
    assert.equal((await a.enter(cedar.workspaceId)).admin, true);
    assert.equal((await a.get('/api/ratecard')).gstPercent, 7);
    await a.enter('main');
  });

  await t.test('a valid customer link opens only its document, without switching an operator session', async () => {
    const base = `/api/public/doc/${birchInvoice.id}`;
    const invalid = await a.get(base, 404);
    assert.doesNotMatch(invalid, /Birch|Atlas|Cedar/);
    const link = sent.map(row => row.html || '').join('\n').match(new RegExp(`${base}\\?t=[a-f0-9]{32}`));
    assert.ok(link, 'fixture customer email contained the document link');
    const page = await a.get(link[0]);
    assert.match(page, /Birch Client/);
    assert.match(page, /Birch Design/);
    assert.doesNotMatch(page, /Atlas/);
    assert.match(await a.get(base), /Birch Design/);
    assert.equal((await a.refresh()).workspaceId, 'main');
    await a.get(`/api/quotes/${birchInvoice.id}`, 404);
  });

  await t.test('owner A is only Staff in B; another browser belonging to A keeps its own selection', async () => {
    const version = (await b.get('/api/admin/settings')).google.version;
    const grant = { email: alice.email, role: 'staff', scope: 'own', canDraft: true };
    const invited = await b.members(passB, [grant], version);
    const staffKey = invited.google.profiles[0].workspaceId;
    await b.members(passB, [], version, 409);
    const session = await a.enter(staffKey);
    assert.equal(session.workspaceRole, 'staff');
    assert.equal(session.admin, false);
    assert.equal(session.session.role, 'team');
    assert.equal(session.canDraft, true);
    assert.equal(session.canSeeInvoices, false);
    await a.get('/api/admin/settings', 403);
    await a.put('/api/ratecard', { gstPercent: 1 }, 403);
    await a.post('/api/inquiries', quote('Admin only'), 403);
    await a.get(`/api/quotes/${birchInvoice.id}`, 404);
    assert.deepEqual(await a.get('/api/quotes'), []);
    const draft = await a.post('/api/staff/drafts', quote('Shared Draft'), 201);
    assert.deepEqual((await a.get('/api/quotes')).map(q => q.id), [draft.id]);
    assert.equal((await b.get('/api/quotes')).length, 2);
    const otherDevice = browser();
    const other = await otherDevice.signIn(alice.email);
    assert.equal(other.workspaceId, 'main');
    assert.equal(other.ownerAccess.step, 'login');
    assert.equal(other.admin, false);
    assert.equal((await a.refresh()).workspaceRole, 'staff');
    assert.equal((await a.enter('main')).admin, true);
    await a.get(`/api/quotes/${draft.id}`, 404);
    assert.equal((await a.enter(staffKey)).admin, false);
    await a.post('/api/workspaces', { name: 'Cannot create from Staff' }, 403);
  });

  await t.test('only an explicit owner grant unlocks Admin; delegated Admin may grant Staff, not ownership', async () => {
    const promoted = { email: alice.email, role: 'admin' };
    await b.members(passB, [promoted]);
    await a.get('/api/quotes', 401);
    const session = await a.refresh();
    assert.equal(session.workspaceRole, 'admin');
    assert.equal(session.admin, true);
    const admin = await a.get('/api/admin/settings');
    assert.equal(admin.security.email, alice.email);
    assert.equal(admin.google.owner, bob.email);
    assert.equal(admin.isOwner, false);
    assert.equal(admin.owner, null);
    assert.equal(admin.archiveStatus, null);
    await a.get('/api/admin/archives', 403);
    await a.put('/api/admin/payment', {}, 403);
    await a.post('/api/admin/owner', {}, 403);
    await a.post('/api/admin/backup', { current: passA }, 403);
    assert.equal((await a.get('/api/quotes')).length, 2);
    await a.members(passA, [promoted, { email: charlie, role: 'admin' }], undefined, 403);
    await a.members(passA, [], undefined, 403);
    await a.members(passA, [promoted, { email: charlie, role: 'staff' }]);
    assert.deepEqual((await b.get('/api/admin/settings')).google.members, [alice.email, charlie]);
    assert.equal((await b.get('/api/admin/settings')).security.email, bob.email);
  });

  await t.test('demotion takes effect on an active session, with no inherited access to invoices or drafts', async () => {
    await b.members(passB, [{ email: alice.email, role: 'staff' }]);
    await a.get('/api/admin/settings', 401);
    const demoted = await a.refresh();
    assert.equal(demoted.admin, false);
    assert.equal(demoted.scope, 'own');
    assert.equal(demoted.canSeeInvoices, false);
    assert.equal(demoted.canDraft, false);
    await a.get('/api/admin/settings', 403);
    await a.post('/api/staff/drafts', quote('No drafting'), 403);
    await a.get(`/api/quotes/${birchInvoice.id}`, 404);
    assert.deepEqual((await a.get('/api/quotes')).map(q => q.client.name), ['Shared Draft']);
  });

  await t.test('removing one membership leaves the other businesses, members and permissions intact', async () => {
    assert.equal((await a.enter('main')).admin, true);
    await b.members(passB, []);
    assert.equal((await a.refresh()).workspaces.some(row => row.name === 'Birch Design'), false);
    await a.post('/api/workspaces/switch', { id: birch.workspaceId }, 403);
    assert.deepEqual((await a.get('/api/admin/settings')).google.members, [bob.email]);
    assert.equal((await b.enter(bobSpace)).workspaceRole, 'staff');
    await b.get('/api/admin/settings', 403);
    await a.members(passA, []);
    await b.get('/api/quotes', 401);
    const rejoined = await b.signIn(bob.email);
    assert.equal(rejoined.workspaceId, birch.workspaceId);
    assert.deepEqual(rejoined.workspaces.map(row => row.role), ['owner']);
    assert.equal(rejoined.ownerAccess.step, 'login');
  });

  const scheduler = (expected = 200) => browser().request('GET', '/api/cron/reminders', null, expected, null, {
    Authorization: 'Bearer ' + process.env.CRON_SECRET,
  });
  await t.test('scheduler sends one private digest per business, even for a shared owner, with no repeats', async () => {
    const count = sent.length;
    assert.equal((await scheduler()).status, 'accepted');
    const digests = sent.slice(count);
    assert.equal(digests.length, 3);
    assert.equal(new Set(digests.map(row => row.deliveryKey)).size, 3);
    for (const [name, email] of [['Atlas', alice.email], ['Cedar', alice.email], ['Birch', bob.email]]) {
      const digest = digests.find(row => row.subject.includes(name));
      assert.ok(digest);
      assert.deepEqual([digest.to].flat(), [email]);
      assert.deepEqual(digest.text.match(/(?:Atlas|Birch|Cedar) Client/g), [name + ' Client']);
    }
    assert.equal((await scheduler()).status, 'already-sent');
    assert.equal(sent.length, count + 3);
  });

  await t.test('verified admins join automatically; retry only their failed inbox and stop on demotion', async () => {
    const reminders = () => a.get('/api/admin/reminders');
    await a.members(passA, [{ email: bob.email, role: 'admin' }, { email: charlie, role: 'admin' }]);
    const invited = await reminders();
    assert.deepEqual(invited.delivery.recipients, [alice.email]);
    assert.equal(invited.delivery.pending, 2, 'inviting someone does not disclose invoice details');
    assert.equal((await b.enter('main')).workspaceRole, 'admin');
    const verified = await reminders();
    assert.deepEqual(verified.delivery.recipients, [alice.email, bob.email]);
    assert.equal(verified.delivery.pending, 1);
    const before = sent.length;
    failReminderTo = bob.email;
    assert.equal((await scheduler(503)).status, 'unconfirmed');
    failReminderTo = '';
    assert.equal(sent.length, before + 1, 'the owner already received today’s email');
    const attempted = sent.at(-1);
    assert.deepEqual(attempted.to, [bob.email]);
    assert.equal(attempted.text, verified.preview.text);
    assert.match(attempted.text, /Atlas Client/);
    assert.match(attempted.text, /\/#reminders-main/);
    assert.doesNotMatch(attempted.text, /Birch|Cedar|@fixture/);
    const partial = (await reminders()).delivery.last;
    assert.equal(partial.accepted, 1);
    assert.equal(partial.attempted, 2);
    assert.equal((await scheduler()).status, 'accepted');
    assert.deepEqual(sent.at(-1), attempted, 'same private message and retry key');
    assert.equal((await reminders()).delivery.last.accepted, 2);
    assert.equal((await scheduler()).status, 'already-sent');
    assert.equal(sent.length, before + 2);
    await a.members(passA, [{ email: bob.email, role: 'staff' }]);
    const current = await reminders();
    assert.deepEqual(current.delivery.recipients, [alice.email]);
    assert.equal(current.delivery.pending, 0);
  });
});

test('ordinary Google sign-in provisions one private business, independent of the primary address', async () => {
  clock += 16 * 60000;
  const users = [browser(), browser()];
  const email = 'new-owner@fixture.invalid';
  const pass = secret() + 'R8';
  const [first, second] = await Promise.all(users.map(user => user.signIn(email)));
  assert.equal(first.workspace, 'owner');
  assert.equal(first.ownerAccess.step, 'enroll');
  assert.equal(first.admin, false);
  assert.match(first.workspaceId, /^[a-f0-9]{24}$/);
  assert.equal(first.workspaceId, second.workspaceId);
  assert.deepEqual(first.workspaces, [{ id: first.workspaceId, name: 'My business', role: 'owner' }]);
  assert.deepEqual(first.workspaces, second.workspaces);
  const [visitor, otherDevice] = users;
  await visitor.get('/api/admin/settings', 403);
  await visitor.post('/api/workspaces/switch', { id: 'main' }, 403);
  await fixture.enroll(visitor.post, pass);
  const unlocked = await visitor.refresh();
  assert.equal(unlocked.admin, true);
  assert.equal(unlocked.workspaceRole, 'owner');
  const settings = await visitor.get('/api/admin/settings');
  assert.equal(settings.isOwner, true);
  assert.equal(settings.security.email, email);
  assert.equal(settings.google.owner, email);
  assert.equal(settings.payment.upiId, '');
  assert.deepEqual(settings.google.members, []);
  assert.deepEqual(await visitor.get('/api/quotes'), []);
  assert.deepEqual(await visitor.get('/api/history'), []);
  await visitor.get('/api/admin/reminders');
  await visitor.post('/api/workspaces/switch', { id: 'main' }, 403);
  const draft = await visitor.post('/api/inquiries', quote('Private business client'), 201);
  assert.equal(spaces.documentSpace(draft.id), first.workspaceId);
  assert.equal((await otherDevice.refresh()).ownerAccess.step, 'login');
  await otherDevice.get('/api/quotes', 403);
  await visitor.post('/api/team/logout', {});
  const returning = await visitor.signIn(email);
  assert.equal(returning.workspaceId, first.workspaceId);
  assert.equal(returning.ownerAccess.step, 'login');
  await visitor.post('/api/auth/login', { password: pass, appCode: nextCode() });
  assert.deepEqual((await visitor.get('/api/quotes')).map(row => row.id), [draft.id]);
  const another = await visitor.signIn('another-owner@fixture.invalid');
  assert.notEqual(another.workspaceId, first.workspaceId);
  assert.equal(another.ownerAccess.step, 'enroll');
  assert.equal(another.admin, false);
  await visitor.get('/api/admin/settings', 403);
  await visitor.post('/api/workspaces/switch', { id: first.workspaceId }, 403);
  await visitor.request('GET', '/api/quotes', null, 401, returning.workspaceContext);
});

test('a default sign-in and a staff invitation grant separate roles to the same Google identity', async () => {
  clock += 16 * 60000;
  const grant = browser();
  const ownerSpace = await grant.signIn(bob.email);
  assert.equal(ownerSpace.workspaceRole, 'owner');
  assert.notEqual(ownerSpace.workspaceId, 'main');
  const staff = await grant.signIn(bob.email, 'staff');
  assert.equal(staff.workspaceRole, 'staff');
  assert.equal(staff.admin, false);
  assert.equal(staff.workspaces.some(row => row.id === ownerSpace.workspaceId && row.role === 'owner'), true);
  await grant.get('/api/admin/settings', 403);
  const back = await grant.signIn(bob.email);
  assert.equal(back.workspaceId, ownerSpace.workspaceId);
  assert.equal(back.ownerAccess.step, 'login');
});

test('no deployment owner configured: new business is not the original unclaimed store', async () => {
  const original = { id: spaces.PRIMARY, owner: { email: '' }, store: empty() };
  const directory = [original];
  const result = spaces.forGoogle(directory, alice, false, empty);
  assert.equal(result.created, true);
  assert.equal(result.role, 'owner');
  assert.notEqual(result.space.id, spaces.PRIMARY);
  assert.deepEqual(result.space.store.googleBindings, [alice]);
  assert.deepEqual(original.store, empty());
  directory.push(result.space);
  assert.equal(spaces.forGoogle(directory, alice, false, empty).space.id, result.space.id);
});

test('third-party Google email verification opens only the pinned business, not email grants', () => {
  const original = main();
  original.owner = { email: bob.email };
  const external = { ...bob, authoritative: false };
  const directory = [original];
  const single = spaces.forGoogle(directory, external, true, empty);
  assert.notEqual(single.space.id, 'main');
  assert.equal(single.role, 'owner');
  directory.push(single.space);
  original.owner = alice;
  original.store.settings.googleMembers = [bob.email];
  original.store.settings.staff = [{ email: bob.email, role: 'admin' }];
  assert.deepEqual(spaces.available(directory, external).map(row => row.id), [single.space.id]);
  assert.throws(() => spaces.choose(directory, external, 'main'), { code: 403 });
  assert.equal(spaces.forGoogle(directory, external, false, empty).space.id, single.space.id);
});
