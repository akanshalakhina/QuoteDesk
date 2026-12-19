// Offline acceptance tests. All identities, environment settings, data and
// provider responses belong to this test process. Only loopback HTTP is used.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { Script } = require('node:vm');

for (const name of Object.keys(process.env)) {
  if (/^(ADMIN_|AUTH0_|TEAM_|VERCEL|KV_REST_|QD_STORAGE|RAILWAY_|SUPABASE_|UPSTASH_|REDIS_|RESEND_|EMAIL_|UPI_|RAZORPAY_|OPENROUTER_|GOOGLE_|PUBLIC_URL|ANTHROPIC_|COMPANY_|INTAKE_|TRUST_PROXY)/i.test(name)) {
    delete process.env[name];
  }
}
const scratch = fs.mkdtempSync(path.join(__dirname, '..', '.audit-test-defenses-'));
Object.assign(process.env, { NODE_ENV: 'test', DATA_DIR: scratch, AUTH0_DOMAIN: 'login.fixture.invalid' });
const transport = global.fetch;
global.fetch = async () => { throw new Error('No external network in this suite'); };
const db = require('../backend/src/db');
const accounts = require('../backend/src/accounts');
const invoice = require('../backend/src/invoice');
const security = require('../backend/src/security');
const urls = require('../backend/src/urls');
const extractor = require('../backend/src/extractor');
const server = http.createServer(require('../api/index'));
let origin;

before(async () => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = `http://127.0.0.1:${server.address().port}`;
  process.env.PUBLIC_URL = origin;
});
after(async () => {
  global.fetch = transport;
  server.closeAllConnections();
  await new Promise(done => server.close(done));
  fs.rmSync(scratch, { recursive: true, force: true });
});

async function post(route, fields, status, headers = {}) {
  const response = await transport(origin + route, {
    method: 'POST', redirect: 'error',
    headers: { 'Content-Type': 'application/json', Origin: origin, ...headers },
    body: JSON.stringify(fields),
  });
  assert.equal(response.status, status, route);
  return response.json();
}

test('only the issuer and subject pair selects a personal record; unmatched legacy rows stay unassigned', t => {
  const customer = { iss: 'https://login.fixture.invalid/', sub: 'client', email: 'a@fixture.invalid' };
  const accountKey = accounts.accountKey(customer);
  const store = db.load();
  const previous = store.quotes;
  t.after(() => { store.quotes = previous; });
  const row = { number: 'Q-1', status: 'sent', createdAt: 'today', pricing: { total: 100 }, client: customer, events: [] };
  store.quotes = [{ ...row, accountKey }, { ...row, number: 'Q-2' }];
  const list = account => accounts.enquiries(account, () => assert.fail('No link was issued'));
  assert.deepEqual(list({ ...customer, email: 'new@fixture.invalid' }), [{
    number: 'Q-1', status: 'sent', invoice: null, at: 'today', total: 100, paid: null, links: null,
  }]);
  assert.deepEqual(list({ ...customer, sub: 'different' }), []);
  assert.deepEqual(list({ ...customer, iss: 'https://accounts.google.com' }), []);
  assert.throws(() => list({ email: customer.email }), { code: 401 });
});

test('shared scope cache projects only reusable catalogue fields and upgrades old term counts', async () => {
  const phrase = 'A two page website for SampleStudio';
  extractor.learn(phrase, [{ id: 'web_pages', qty: 2 }], 'medium', 'normal');
  const entry = db.load().cache.at(-1);
  assert.ok(!JSON.stringify(entry).toLowerCase().includes('samplestudio'));
  entry.tf = { samplestudio: 1 };
  delete entry.termFormat;
  entry.extraction.privateNote = 'SampleStudio';
  entry.extraction.items[0].notes = 'SampleStudio';
  const result = await extractor.extract(phrase);
  assert.equal(result.source, 'cache-exact');
  assert.deepEqual(result.items, [{ id: 'web_pages', qty: 2 }]);
  assert.ok(!Object.hasOwn(result, 'privateNote'));
  assert.ok(!Object.hasOwn(entry.tf, 'samplestudio'));
});

test('local dashboard and enquiry pages serve the hosted frontend script policy', async () => {
  for (const page of ['/', '/enquiry.html']) {
    const response = await transport(origin + page);
    assert.equal(response.status, 200);
    const policy = response.headers.get('content-security-policy');
    if (page === '/') assert.match(policy, /script-src 'self' https:\/\/accounts.google.com\/gsi\/client;/);
    else {
      // The public form never loads Google sign-in: no third-party script, no inline styles.
      assert.match(policy, /script-src 'self';/);
      assert.match(policy, /style-src 'self';/);
      assert.doesNotMatch(policy, /unsafe-inline|accounts\.google\.com/);
    }
    assert.match(policy, /script-src-attr 'none'/);
    assert.match(policy, /object-src 'none'/);
    await response.text();
  }
});

test('missing static files return a typed, headered 404', async () => {
  const response = await transport(origin + '/robots.txt');
  assert.equal(response.status, 404);
  assert.match(response.headers.get('content-type'), /^text\/plain/);
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  await response.text();
});

test('print view encodes client, service and reference text separately from document markup', () => {
  const document = invoice.render({
    createdAt: '2026-01-01', number: 'Q-1', client: { name: 'A & B <Studio>', email: 'a@fixture.invalid' },
    extraction: { summary: 'Design & publishing' },
    pricing: { lines: [{ description: 'Print <A4>', qty: 2, unit: 'sheets', hours: 1, amount: 100 }], total: 100 },
  });
  assert.match(document, /A &amp; B &lt;Studio&gt;/);
  assert.match(document, /Design &amp; publishing/);
  assert.match(document, /Print &lt;A4&gt;/);
});

test('payment page uses image rendering and an encoded, syntactically valid script literal', () => {
  const quote = {
    id: 'sample', invoiceNumber: 'INV-1', client: { name: 'Sample' }, token: 'a'.repeat(32),
    pricing: { total: 100, lines: [] }, extraction: {},
    payRequests: [{ id: 'A&B<1>', gateway: 'upi', status: 'open', expiresAt: '2026-01-01' }],
  };
  const page = invoice.payPage(quote, [], 'fixture');
  const script = page.match(/<script nonce="fixture">([\s\S]*?)<\/script>/)[1];
  assert.doesNotThrow(() => new Script(script));
  assert.ok(script.includes('A\\u0026B\\u003c1\\u003e'));
  assert.ok(!script.includes('.innerHTML'));
  assert.ok(script.includes('data:image/svg+xml'));
});

test('API accepts supported structured fields and rejects wrong types without partial processing', async () => {
  const form = { catalog: [{ name: 'Plans', hours: { dev: 1 }, keywords: ['plan'] }], autoSend: { maxServices: 5 } };
  assert.deepEqual(security.sanitize(form), form);
  for (const value of [{ name: ['a'] }, { items: [null] }, { catalog: 'none' }, { amount: Infinity }]) {
    assert.throws(() => security.sanitize(value), { code: 400 });
  }
  await post('/api/public/enquiry', { name: { first: 'A' } }, 400);
  await post('/api/public/enquiry', { website: 'fixture' }, 400, { 'Content-Type': 'text/plain' });
  assert.equal(db.load().quotes.length, 0);
});

test('CSV keeps normal text and amounts, and protects spreadsheet prefixes and record boundaries', () => {
  assert.equal(security.csvCell('Studio'), 'Studio');
  assert.equal(security.csvCell(420), '420');
  assert.equal(security.csvCell('   +note'), "'   +note");
  assert.equal(security.csvCell('Studio, "A"'), '"Studio, ""A"""');
  assert.equal(security.csvCell('First\rSecond'), '"First\rSecond"');
});

test('selected and full CSV exports preserve the same client text, including Unicode and multiline fields', async () => {
  const { csvField } = await import('../frontend/js/selection.js');
  for (const [value, expected] of [
    ['Oak & Pine, Studio', '"Oak & Pine, Studio"'],
    ['Design "A"\nPune', '"Design ""A""\nPune"'],
    ['＋91 555 0100', "'＋91 555 0100"],
    ['Café\u200b Studio', 'Café Studio'],
    [420, '420'],
  ]) {
    assert.equal(security.csvCell(value), expected);
    assert.equal(csvField(value), expected.startsWith('"') ? expected : `"${expected}"`);
  }
});

test('dashboard requests keep catalogue scope and account context without following redirects', async t => {
  const { api } = await import('../frontend/js/ui.js');
  const calls = [];
  t.mock.method(global, 'fetch', async (url, options) => {
    calls.push({ url, options });
    return Response.json([]);
  });
  await api('/api/public/ratecard', { headers: { 'X-Catalog-View': 'scope' } });
  await api('/api/account/enquiries', { portalView: 'fixture-view' });
  assert.equal(calls[0].options.headers['X-Catalog-View'], 'scope');
  assert.equal(calls[1].options.headers['X-QuoteDesk-View'], 'fixture-view');
  for (const { options } of calls) {
    assert.equal(options.mode, 'same-origin');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers['X-Requested-With'], 'quotedesk');
  }
});

test('browser writes require the intended origin and app header, including through the deployment adapter', async () => {
  const route = '/api?path=team/google/start';
  const app = { 'X-Requested-With': 'quotedesk', 'Sec-Fetch-Site': 'same-origin' };
  assert.equal((await post(route, {}, 200, app)).configured, false);
  await post(route, {}, 403);
  await post(route, {}, 403, { ...app, Origin: 'https://other.fixture.invalid' });
  await post(route, {}, 403, { ...app, 'Sec-Fetch-Site': 'cross-site' });
  await post('/api/public/enquiry', { website: 'fixture' }, 200);
  await post('/api/public/enquiry', { website: 'fixture' }, 403, { Origin: 'https://other.fixture.invalid' });
});

test('browser request policy uses a same-origin referrer as fallback and preserves external GET links', () => {
  const req = { canonicalBase: origin, method: 'POST' };
  const check = headers => urls.browserWrite({ ...req, headers }, false);
  assert.equal(check({ referer: origin + '/enquiry.html' }), true);
  assert.equal(check({ referer: 'https://other.fixture.invalid/' }), false);
  assert.equal(check({ origin: 'null' }), false);
  assert.equal(urls.browserWrite({ ...req, method: 'GET', headers: { 'sec-fetch-site': 'cross-site' } }, false), true);
});

test('provider clients use only their configured operations and refuse redirects', async t => {
  const calls = [];
  t.mock.method(global, 'fetch', async (url, options) => {
    calls.push(String(url));
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal);
    return Response.json({ ok: true });
  });
  const operations = [
    ['resend', 'GET', 'https://api.resend.com/emails/receiving/fixture'],
    ['razorpay', 'GET', 'https://api.razorpay.com/v1/payments/qr_codes/qr_test/payments'],
    ['auth0', 'POST', 'https://login.fixture.invalid/oauth/token'],
    ['google', 'GET', 'https://www.googleapis.com/oauth2/v3/certs'],
    ['anthropic', 'POST', 'https://api.anthropic.com/v1/messages'],
    ['openrouter', 'POST', 'https://openrouter.ai/api/v1/chat/completions'],
  ];
  for (const [service, method, url] of operations) await urls.providerFetch(service, url, { method });
  await assert.rejects(urls.providerFetch('auth0', 'https://other.fixture.invalid/oauth/token', { method: 'POST' }));
  await assert.rejects(urls.providerFetch('resend', 'https://api.resend.com/emails', { method: 'GET' }));
  assert.equal(calls.length, operations.length);
});

test('a provider redirect response is not delivered to a business handler', async t => {
  t.mock.method(global, 'fetch', async () => new Response(null, { status: 302 }));
  await assert.rejects(urls.providerFetch('resend', 'https://api.resend.com/emails', { method: 'POST' }), /redirect refused/);
});

test('deployment origins and sign-in destinations are restricted to configured origins and fixed paths', () => {
  const saved = process.env.PUBLIC_URL;
  try {
    process.env.PUBLIC_URL = 'https://desk.fixture.invalid/';
    const base = urls.publicBase(4000);
    assert.equal(base, 'https://desk.fixture.invalid');
    const login = new URL('https://login.fixture.invalid/authorize');
    login.searchParams.set('redirect_uri', base + '/api/account/callback');
    assert.equal(urls.signInDestination(login.href, base), login.href);
    assert.equal(urls.signInDestination('/?signin=retry'), '/?signin=retry');
    login.searchParams.set('redirect_uri', 'https://other.fixture.invalid/');
    assert.throws(() => urls.signInDestination(login.href, base));
    assert.throws(() => urls.signInDestination('https://other.fixture.invalid/'));
    process.env.PUBLIC_URL = 'https://desk.fixture.invalid/path';
    assert.throws(() => urls.publicBase(4000));
    process.env.PUBLIC_URL = 'http://desk.fixture.invalid';
    assert.throws(() => urls.publicBase(4000));
  } finally {
    process.env.PUBLIC_URL = saved;
  }
});

test('QR image references use an approved HTTPS provider host', () => {
  assert.equal(urls.qrImage('https://rzp.io/i/fixture'), 'https://rzp.io/i/fixture');
  assert.equal(urls.qrImage('http://rzp.io/i/fixture'), null);
  assert.equal(urls.qrImage('https://images.fixture.invalid/picture'), null);
  assert.equal(urls.qrImage('relative-file'), null);
});
