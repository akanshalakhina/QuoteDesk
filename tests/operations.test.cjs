// Modules 10–20: disposable business operations and recovery. The only
// network transport used by this process targets its own loopback server.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const dns = require('node:dns').promises;
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

for (const key of Object.keys(process.env)) {
  if (/^(ADMIN_|AUTH0_|TEAM_|VERCEL|KV_REST_|QD_STORAGE|RAILWAY_|SUPABASE_|UPSTASH_|REDIS_|RESEND_|EMAIL_|UPI_|RAZORPAY_|OPENROUTER_|GOOGLE_|PUBLIC_URL|ANTHROPIC_|COMPANY_|INTAKE_|TRUST_PROXY|DATA_DIR)/i.test(key)) {
    delete process.env[key];
  }
}
const root = path.resolve(__dirname, '..');
const scratch = fs.mkdtempSync(path.join(root, '.audit-test-operations-'));
const random = () => crypto.randomBytes(32).toString('hex');
const ownerEmail = 'owner@fixture.invalid';
const hookKey = crypto.randomBytes(32);
Object.assign(process.env, {
  DATA_DIR: scratch, NODE_ENV: 'test', ADMIN_EMAIL: ownerEmail,
  ADMIN_EMAIL_OTP_ENABLED: 'false', RESEND_API_KEY: random(), EMAIL_FROM: 'studio@fixture.invalid',
  RESEND_WEBHOOK_SECRET: 'whsec_' + hookKey.toString('base64'), INTAKE_SECRET: random(),
});
const transport = global.fetch;
const mx = dns.resolveMx;
const attempts = [];
const acknowledged = new Map();
let failures = 0, lookups = 0;
const disk = () => JSON.parse(fs.readFileSync(path.join(scratch, 'db.json'), 'utf8'));
dns.resolveMx = async () => [{ exchange: 'mx.fixture.invalid', priority: 1 }];
global.fetch = async (url, init) => {
  if (String(url) === 'https://api.resend.com/emails/receiving/fixture-mail') {
    lookups++;
    return Response.json({ from: 'mail@fixture.invalid', subject: 'Design', text: 'Please arrange a simple 2 page website' });
  }
  if (String(url) !== 'https://api.resend.com/emails') throw new Error('External requests disabled');
  const snapshot = disk();
  const key = init.headers['Idempotency-Key'];
  const job = snapshot.mailQueue?.find(item => item.key === key);
  const quote = snapshot.quotes.find(row => row.id === job?.quoteId);
  attempts.push({
    key, payload: init.body, committed: job?.payload === init.body, invoice: quote?.invoiceNumber,
    number: quote?.number, paid: quote?.paidAmount, events: snapshot.journal?.length,
  });
  if (failures > 0) {
    failures--;
    return Response.json({ message: 'Private provider details: provider-fixture-only' }, { status: 503 });
  }
  if (!acknowledged.has(key)) acknowledged.set(key, 'receipt-' + acknowledged.size);
  return Response.json({ id: acknowledged.get(key) });
};
const fixture = require('./owner-fixture.cjs');
const identity = fixture.install(ownerEmail);
const db = require('../backend/src/db');
const ops = require('../backend/src/operations');
const ledger = require('../backend/src/ledger');
const { redisConfig } = require('../backend/src/urls');
const { suppression } = require('../backend/src/emailcheck');
const server = http.createServer(require('../backend/server'));
const browser = new Map();
let origin, clock = Date.now();
const realClock = Date.now;

async function request(route, body, expected = 200, headers = {}) {
  const response = await transport(origin + route, {
    method: body === undefined ? 'GET' : 'POST', redirect: 'error',
    headers: {
      'Content-Type': 'application/json', 'X-Requested-With': 'quotedesk', Origin: origin,
      Cookie: [...browser.values()].join('; '), ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  for (const header of response.headers.getSetCookie()) {
    const pair = header.split(';')[0];
    if (pair.endsWith('=')) browser.delete(pair.split('=')[0]);
    else browser.set(pair.split('=')[0], pair);
  }
  const data = response.headers.get('content-type')?.includes('application/json') ? await response.json() : await response.text();
  assert.equal(response.status, expected, route.split('?')[0]);
  return data;
}
const newQuote = (name, expected = 201) => request('/api/inquiries', {
  name, email: `${name}@fixture.invalid`, mode: 'catalog', items: [{ id: 'web_pages', qty: 2 }],
}, expected);
const submit = (q, body, expected) => request(`/api/quotes/${q.id}/pay`, body, expected);
const retry = () => request('/api/admin/mail/retry', {});
function event(id, payload) {
  const timestamp = String(Math.floor(clock / 1000));
  const signature = crypto.createHmac('sha256', hookKey).update(`${id}.${timestamp}.${JSON.stringify(payload)}`).digest('base64');
  return request('/api/intake/resend', payload, 200, {
    'svix-id': id, 'svix-timestamp': timestamp, 'svix-signature': `v1,${signature}`,
  });
}

before(async () => {
  Date.now = () => clock;
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = `http://127.0.0.1:${server.address().port}`;
  process.env.PUBLIC_URL = origin;
  await identity.google(request);
  await fixture.enroll(request);
});
after(async () => {
  Date.now = realClock;
  global.fetch = transport;
  dns.resolveMx = mx;
  server.closeAllConnections();
  await new Promise(done => server.close(done));
  fs.rmSync(scratch, { recursive: true, force: true });
});

test('10: an exhausted source does not consume the remaining workspace request budget', async () => {
  const allow = visitor => db.allow('fixture-window', ops.digest(visitor), 1, 2, 60);
  assert.equal(await allow('a'), true);
  assert.equal(await allow('a'), false);
  assert.equal(await allow('b'), true);
  assert.equal(await allow('c'), false);
  clock += 61000;
  assert.equal(await allow('a'), true);
});

test('11: storage configuration requires a matching pair and an isolated namespace', () => {
  const values = { KV_REST_API_URL: 'https://redis.fixture.invalid', KV_REST_API_TOKEN: random() };
  assert.equal(redisConfig(values).valid, true);
  assert.equal(redisConfig({ VERCEL_ENV: 'preview' }).valid, false);
  assert.equal(redisConfig({ KV_REST_API_URL: values.KV_REST_API_URL, UPSTASH_REDIS_REST_TOKEN: random() }).valid, false);
  assert.equal(redisConfig({ ...values, UPSTASH_REDIS_REST_URL: values.KV_REST_API_URL, UPSTASH_REDIS_REST_TOKEN: random() }).valid, false);
  assert.equal(redisConfig({ ...values, REDIS_PREFIX: 'workspace with spaces' }).valid, false);
  assert.equal(redisConfig({ ...values, KV_REST_API_URL: 'http://redis.fixture.invalid' }).valid, false);
});

test('12: operational notes and the administrator log avoid sensitive request details', async () => {
  const text = ops.safeText('Contact demo@fixture.invalid at https://desk.fixture.invalid/doc?t=example token=private');
  assert.equal(text, 'Contact [address] at [link] [redacted]');
  const view = await request('/api/admin/settings');
  assert.ok(!JSON.stringify(view).includes(db.load().admin.authEpoch));
  assert.ok(!JSON.stringify(view).includes(db.load().admin.authenticator.encrypted));
  assert.ok(!JSON.stringify(view.audit).includes('127.0.0.1'));
  assert.ok(view.audit.some(row => row.ip === '127.0.0.x'));
});

test('13: a received message redelivered with a new notification ID creates one enquiry', async () => {
  const payload = { type: 'email.received', data: { email_id: 'fixture-mail' } };
  const count = db.load().quotes.length;
  const first = await event('inbound-a', payload);
  assert.ok(first.number);
  assert.equal((await event('inbound-b', payload)).duplicate, true);
  assert.equal(lookups, 1);
  assert.equal(db.load().quotes.length, count + 1);
});

test('13: a forwarder can redeliver one message without creating a second quote', async () => {
  const post = () => request('/api/intake/email', {
    from: 'forward@fixture.invalid', subject: 'Quote', text: 'Please arrange a simple 2 page website',
  }, 200, { 'x-intake-secret': process.env.INTAKE_SECRET, 'Idempotency-Key': 'delivery-fixture' });
  const [first, second] = await Promise.all([post(), post()]);
  assert.equal([first, second].filter(item => item.number).length, 1);
  assert.equal([first, second].filter(item => item.duplicate).length, 1);
});

test('14: document allocation advances past stale counters and rejects duplicate identities', () => {
  const first = {
    id: 'a', number: 'QT-2024-0082', invoiceNumber: 'INV-2024-0091', paidAmount: 50,
    pricing: { total: 100 }, payments: [{ id: 'p1', amount: 50, ref: 'Bank 91', gatewayId: 'g1' }],
  };
  const store = { quotes: [first], counters: { quote: 0, invoice: 0 } };
  assert.match(ledger.nextNumber(store, 'quote'), /-0083$/);
  assert.match(ledger.nextNumber(store, 'invoice'), /-0092$/);
  const second = { ...first, id: 'b', number: 'QT-2024-0083', invoiceNumber: 'INV-2024-0092' };
  for (const receipt of [{ id: 'p1' }, { id: 'p2', ref: 'bank91' }, { id: 'p3', gatewayId: 'g1' }]) {
    second.payments = [{ amount: 50, ...receipt }];
    assert.throws(() => ledger.validate({ quotes: [first, second] }), { code: 409 });
  }
  assert.throws(() => ledger.validate({ quotes: [{ ...first, payments: [] }] }), /reconcile/);
  second.invoiceNumber = first.invoiceNumber;
  assert.throws(() => ledger.validate({ quotes: [first, second] }), /invoice number/);
});

test('14: repeating a cash confirmation books once even when no bank reference exists', async () => {
  const q = await newQuote('cash');
  const receipt = { amount: 100, mode: 'Cash', expectedPaid: 0, paymentAttempt: random() };
  const [one, two] = await Promise.all([submit(q, receipt), submit(q, receipt)]);
  assert.equal(one.invoiceNumber, two.invoiceNumber);
  assert.equal(two.payments.length, 1);
  assert.equal(two.paidAmount, 100);
  await submit(q, { ...receipt, amount: 200 }, 409);
  await submit(q, { ...receipt, paymentAttempt: random() }, 400);
  await request(`/api/quotes/${q.id}/delete`, {}, 400);
  assert.equal(db.load().quotes.find(row => row.id === q.id).payments.length, 1);
});

test('15: simultaneous acceptances share one invoice and submit one invoice email', async () => {
  const q = await newQuote('concurrent');
  const saved = db.load().quotes.find(row => row.id === q.id);
  const accept = () => request(`/api/public/accept/${q.id}?t=${saved.token}`, {});
  const mailCount = attempts.length;
  const prior = db.load().counters.invoice;
  await Promise.all([accept(), accept(), accept()]);
  assert.equal(db.load().counters.invoice, prior + 1);
  assert.equal(attempts.length, mailCount + 1);
  assert.equal(attempts.at(-1).invoice, saved.invoiceNumber);
});

test('15: financial validation rejects a conflicting write without changing memory or disk', async () => {
  const q = await newQuote('rollback');
  const before = disk();
  await db.requestScope(async () => {
    await db.init({ lock: true });
    const copy = structuredClone(db.load().quotes.find(row => row.id === q.id));
    copy.id = 'conflicting-number';
    db.load().quotes.push(copy);
    db.save();
    await assert.rejects(db.settle(), { code: 409 });
  });
  assert.deepEqual(disk(), before);
  assert.ok(!db.load().quotes.some(item => item.id === 'conflicting-number'));
});

test('15–16: invoice and first payment are on disk before their email is submitted', async () => {
  const q = await newQuote('atomic');
  const recorded = await submit(q, { amount: 150, mode: 'Cash', expectedPaid: 0 });
  const attempt = attempts.at(-1);
  assert.equal(attempt.committed, true);
  assert.equal(attempt.invoice, recorded.invoiceNumber);
  assert.equal(attempt.paid, 150);
  assert.equal(disk().mailQueue.length, 0);
});

test('16: an interrupted initial save sends no email and consumes no document number', async t => {
  const before = disk();
  const count = attempts.length;
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === path.join(scratch, 'db.json')) throw new Error('simulated write interruption');
    return rename(from, to);
  });
  const errors = [];
  t.mock.method(console, 'error', line => errors.push(line));
  await newQuote('unsaved', 500);
  assert.equal(attempts.length, count);
  assert.deepEqual(disk(), before);
  assert.equal(db.load().counters.quote, before.counters.quote);
  assert.ok(!errors.join(' ').includes('simulated write interruption'));
});

test('16: temporary delivery errors retain one payload, respect the wait and reuse the provider key', async () => {
  failures = 1;
  const q = await newQuote('temporary');
  const first = attempts.at(-1);
  assert.equal(q.delivery.status, 'queued');
  assert.equal(first.committed, true);
  assert.ok(!JSON.stringify([q, disk()]).includes('provider-fixture-only'));
  assert.equal((await retry()).status, 'none');
  clock += 61000;
  assert.equal((await retry()).status, 'accepted');
  assert.equal(attempts.at(-1).key, first.key);
  assert.equal(attempts.at(-1).payload, first.payload);
  assert.equal(disk().mailQueue.length, 0);
});

test('16: after an interrupted acknowledgement the same job can finish without a duplicate submission', async t => {
  const rename = fs.renameSync;
  let commits = 0;
  const before = acknowledged.size;
  const stub = t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === path.join(scratch, 'db.json') && ++commits === 2) throw new Error('simulated receipt interruption');
    return rename(from, to);
  });
  t.mock.method(console, 'error', () => {});
  const outcome = await newQuote('acknowledgement', 503);
  assert.match(outcome.error, /record was saved/);
  stub.mock.restore();
  const key = disk().mailQueue[0].key;
  assert.ok(acknowledged.has(key));
  clock += 61000;
  assert.equal((await retry()).status, 'accepted');
  assert.equal(attempts.at(-1).key, key);
  assert.equal(acknowledged.size, before + 1);
  assert.equal(disk().mailQueue.length, 0);
});

test('16: repeated temporary failures stop after the third scheduled retry', async () => {
  const start = attempts.length;
  failures = 4;
  const q = await newQuote('retrylimit');
  assert.equal(q.delivery.status, 'queued');
  for (const minutes of [1, 5, 30]) {
    assert.equal((await retry()).status, 'none');
    clock += minutes * 60000;
    if (minutes === 30) await request('/api/auth/login', { appCode: fixture.appCode() });
    const result = await retry();
    assert.equal(result.status, minutes === 30 ? 'held' : 'queued');
  }
  const batch = attempts.slice(start);
  assert.equal(batch.length, 4);
  assert.ok(batch.every(attempt => attempt.key === batch[0].key && attempt.payload === batch[0].payload));
  assert.equal(disk().mailQueue.length, 0);
  assert.equal((await retry()).status, 'none');
  assert.equal(attempts.length, start + 4);
});

test('16: a later deposit holds an overdue invoice email instead of sending an outdated balance', async () => {
  const q = await newQuote('balancechange');
  failures = 1;
  const first = await submit(q, { amount: 100, mode: 'Cash', expectedPaid: 0 });
  assert.equal(first.invoiceDelivery.status, 'queued');
  const submitted = attempts.length;
  await submit(q, { amount: 200, mode: 'Cash', expectedPaid: 100 });
  clock += 61000;
  assert.equal((await retry()).status, 'held');
  assert.equal(attempts.length, submitted);
  const saved = disk();
  const invoice = saved.quotes.find(row => row.id === q.id);
  assert.equal(invoice.paidAmount, 300);
  assert.equal(invoice.invoiceDelivery.status, 'held');
  assert.ok(!saved.mailQueue.some(job => job.quoteId === q.id));
});

test('17: bounce and complaint handling stops pending deliveries without repeated notices', async () => {
  failures = 1;
  const q = await newQuote('deliveryhold');
  const to = q.client.email;
  const bounce = { type: 'email.bounced', data: { to: [to.toUpperCase()] } };
  const prior = attempts.length;
  await event('bounce-a', bounce);
  assert.equal((await event('bounce-a', bounce)).duplicate, true);
  assert.equal(suppression(to).why, 'bounce');
  assert.equal(disk().mailQueue.length, 0);
  await event('complaint-b', { type: 'email.complained', data: { to } });
  await event('bounce-c', bounce);
  assert.equal(suppression(to).why, 'complaint');
  assert.equal(suppression(to).email, undefined);
  assert.equal(db.load().quotes.find(row => row.id === q.id).delivery.status, 'held');
  assert.equal(attempts.length, prior);
});

test('18: the financial history includes issuance and collection without bank or customer fields', async () => {
  const q = await newQuote('auditrecord');
  await submit(q, { amount: 230, mode: 'UPI', ref: 'fixture-receipt-230' });
  const settings = await request('/api/admin/settings');
  const entries = settings.financialHistory.filter(row => row.quoteId === q.id);
  assert.deepEqual(entries.map(row => row.event), ['payment-recorded', 'invoice-issued']);
  assert.ok(!JSON.stringify(entries).includes(q.client.email));
  assert.ok(!JSON.stringify(entries).includes('fixture-receipt-230'));
  const journal = structuredClone(db.load().journal);
  ledger.verifyJournal(journal);
  journal.at(-1).amount++;
  assert.throws(() => ledger.verifyJournal(journal), { code: 409 });
});

test('19: retention expires transient payloads, not financial history or suppression', async () => {
  failures = 1;
  const q = await newQuote('retention');
  const copy = disk();
  const future = clock + 100 * 86400000;
  const before = structuredClone([copy.counters, copy.journal, copy.suppressed]);
  ops.remember(copy, ops.digest('fixture'));
  ops.retain(copy, future);
  assert.equal(copy.receipts.length, 0);
  assert.equal(copy.mailQueue.length, 0);
  assert.equal(copy.quotes.find(row => row.id === q.id).delivery.status, 'expired');
  assert.deepEqual([copy.counters, copy.journal, copy.suppressed], before);
});

test('19: archives exclude operational data and reject inconsistent totals and incomplete ciphertext', async () => {
  const { pack, verifyArchive } = await import('../frontend/js/backup.js');
  clock += 31000;
  const snapshot = await request('/api/admin/backup', { appCode: fixture.appCode() });
  assert.equal(snapshot.version, 2);
  for (const key of ['admin', 'sessions', 'teamSessions', 'mailQueue', 'audit', 'receipts']) {
    assert.ok(!Object.hasOwn(snapshot, key));
  }
  assert.ok(snapshot.quotes.every(q => !q.token && !q.accountKey && !q.delivery));
  const phrase = random();
  const file = await pack(snapshot, phrase);
  await assert.rejects(verifyArchive(file.slice(0, file.size - 1), phrase), /Cannot read/);
  snapshot.manifest.paid++;
  await assert.rejects(pack(snapshot, phrase), /reconcile/);
});

test('18–19: journal postings must match individual invoices and receipts even when totals agree', async () => {
  const { pack, verifyArchive } = await import('../frontend/js/backup.js');
  const q = await newQuote('journalmatch');
  await submit(q, { amount: 100, mode: 'Cash', expectedPaid: 0 });
  await submit(q, { amount: 250, mode: 'Cash', expectedPaid: 100 });
  clock += 31000;
  const snapshot = await request('/api/admin/backup', { appCode: fixture.appCode() });
  const phrase = random();
  const valid = await pack(snapshot, phrase);
  assert.equal((await verifyArchive(valid, phrase)).reconciled, true);

  async function checkMismatch(change) {
    const copy = structuredClone(snapshot);
    change(copy.quotes.find(row => row.id === q.id));
    assert.deepEqual(ledger.manifest(copy.quotes, copy.rateCard, copy.journal), snapshot.manifest);
    await assert.rejects(pack(copy, phrase), /reconcile/);
  }
  await checkMismatch(row => { row.invoiceNumber += '-different'; });
  await checkMismatch(row => {
    row.payments[0].amount = 250;
    row.payments[1].amount = 100;
  });
  await checkMismatch(row => { row.status = 'paid'; });
  await checkMismatch(row => {
    for (const receipt of row.payments) receipt.requestId = 'same-request';
  });
});

test('20: isolated recovery drill restores and reconciles a business archive in a fresh file store', async () => {
  const { pack, readArchive } = await import('../frontend/js/backup.js');
  // A customised rate distinguishes a restored card from an automatically seeded one.
  const card = db.getRateCard();
  card.rates.dev += 37;
  db.saveRateCard(card);
  const q = await newQuote('drill');
  const paid = await submit(q, { amount: 350, mode: 'Cash', expectedPaid: 0 });
  clock += 31000;
  const snapshot = await request('/api/admin/backup', { appCode: fixture.appCode() });
  const before = disk();
  const phrase = random();
  const file = await pack(snapshot, phrase);
  const { summary, records } = await readArchive(file, phrase);
  assert.deepEqual(records, snapshot);
  assert.deepEqual(records.rateCard, card);
  assert.equal(summary.reconciled, true);
  assert.equal(summary.paid, snapshot.manifest.paid);
  assert.equal(summary.billed, snapshot.manifest.billed);
  const dest = fs.mkdtempSync(path.join(scratch, 'recovery-'));
  const restored = {
    quotes: records.quotes, counters: records.counters, journal: records.journal,
    settings: { company: records.company },
  };
  const write = (name, data) => fs.writeFileSync(path.join(dest, name), JSON.stringify(data), { flag: 'wx', mode: 0o600 });
  write('db.json', restored);
  write('ratecard.json', records.rateCard);
  const result = spawnSync(process.execPath, ['-e', `
    const assert = require('node:assert/strict');
    const db = require('./backend/src/db');
    const ledger = require('./backend/src/ledger');
    const store = db.load();
    ledger.validate(store);
    assert.equal(db.storage, 'file');
    assert.equal(store.sessions.length, 0);
    assert.equal(store.admin, undefined);
    assert.equal(store.mailQueue, undefined);
    const q = store.quotes.find(row => row.id === process.env.DRILL_ID);
    assert.equal(q.paidAmount, 350);
    assert.equal(q.invoiceNumber, process.env.DRILL_INVOICE);
    assert.equal(db.getRateCard().rates.dev, Number(process.env.DRILL_RATE));
    const totals = ledger.manifest(store.quotes, db.getRateCard(), store.journal);
    assert.deepEqual(totals, JSON.parse(process.env.DRILL_TOTALS));
    const nextQuote = db.nextQuoteNumber();
    const nextInvoice = db.nextInvoiceNumber();
    assert.ok(!store.quotes.some(row => row.number === nextQuote || row.invoiceNumber === nextInvoice));
  `], {
    cwd: root, timeout: 15000, encoding: 'utf8',
    env: {
      SystemRoot: process.env.SystemRoot, NODE_ENV: 'test', DATA_DIR: dest,
      DRILL_ID: q.id, DRILL_INVOICE: paid.invoiceNumber, DRILL_RATE: String(card.rates.dev),
      DRILL_TOTALS: JSON.stringify(records.manifest),
    },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(disk(), before);
  assert.deepEqual(db.getRateCard(), card);
});
