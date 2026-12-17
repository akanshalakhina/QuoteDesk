// Offline product journeys. All recipients, credentials, confirmations and charges are fixtures.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { once } = require('node:events');
const root = path.resolve(__dirname, '..');
const scratch = fs.mkdtempSync(path.join(root, '.audit-test-workflow-'));
for (const name of Object.keys(process.env)) {
  if (/^(ADMIN_|TEAM_|VERCEL|KV_REST_|QD_STORAGE|RAILWAY_|SUPABASE_|UPSTASH_|REDIS_|RESEND_|EMAIL_|UPI_|RAZORPAY_|OPENROUTER_|GOOGLE_|AUTH0_|PUBLIC_URL|ANTHROPIC_|COMPANY_|INTAKE_|TRUST_PROXY)/.test(name)) delete process.env[name];
}
const random = () => crypto.randomBytes(32).toString('hex');
const email = 'operator@fixture.invalid';
const password = random() + 'A1';
Object.assign(process.env, {
  NODE_ENV: 'test', DATA_DIR: scratch, ADMIN_EMAIL: email, ADMIN_PASSWORD: password,
  UPI_ID: 'merchant@fixture', OPENROUTER_API_KEY: random(),
  ADMIN_EMAIL_OTP_ENABLED: 'true', RESEND_API_KEY: random(), EMAIL_FROM: 'business@fixture.invalid',
});
const transport = global.fetch;
const mail = [];
let modelCalls = 0;
require('node:dns').promises.resolveMx = async () => [{ exchange: 'mx.fixture.invalid', priority: 1 }];
global.fetch = async (url, opts) => {
  const body = JSON.parse(opts.body);
  if (String(url) === 'https://api.resend.com/emails') {
    mail.push(body);
    return Response.json({ id: `mock-${mail.length}` });
  }
  if (String(url) === 'https://openrouter.ai/api/v1/chat/completions') {
    modelCalls++;
    const result = { items: [{ id: 'auth', qty: 1 }], confidence: 1, brief: ['Confirm accounts'], unmatched: [] };
    return Response.json({ choices: [{ message: { content: JSON.stringify(result) } }] });
  }
  throw new Error('External services are disabled in this suite');
};
const db = require('../backend/src/db');
const reader = require('../backend/src/extractor');
const pay = require('../backend/src/payments');
const { price } = require('../backend/src/pricing');
const server = http.createServer(require('../backend/server'));
let origin;
const jar = new Map();
async function request(route, method = 'GET', body, guest = false) {
  const headers = { 'Content-Type': 'application/json', 'X-Requested-With': 'quotedesk' };
  if (!guest) headers.cookie = [...jar.values()].join('; ');
  const answer = await transport(origin + route, { method, headers, body: body ? JSON.stringify(body) : undefined });
  if (!guest) for (const cookie of answer.headers.getSetCookie()) jar.set(cookie.split('=')[0], cookie.split(';')[0]);
  const data = answer.headers.get('content-type')?.includes('application/json') ? await answer.json() : await answer.text();
  if (!answer.ok) throw Object.assign(new Error(data.error || 'Not available'), { status: answer.status });
  return data;
}
const latestCode = () => mail.at(-1).text.match(/\b\d{6}\b/)[0];
const post = (route, body) => request(route, 'POST', body);
const customer = { name: 'Fixture Studio', email: 'hello@fixture.invalid' };
const web = { ...customer, mode: 'catalog', items: [{ id: 'web_pages', qty: 1 }] };
before(async () => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = `http://127.0.0.1:${server.address().port}`;
  process.env.PUBLIC_URL = origin;
  const pending = await post('/api/auth/direct/login', { email, password });
  assert.equal(pending.step, 'email-otp');
  assert.equal((await post('/api/auth/direct/email-otp', { code: latestCode() })).ok, true);
});
after(async () => {
  server.closeAllConnections();
  await new Promise(done => server.close(done));
  fs.rmSync(scratch, { recursive: true, force: true });
});

test('onboarding and a service-only request create a priced quote; the customer accepts once', async () => {
  const { services } = await request('/api/public/onboarding');
  assert.equal(services.length, 60);
  assert.equal(new Set(services.map(s => s.category)).size, 12);
  const pick = services.find(x => x.id === 'web_pages');
  const submitted = await request('/api/public/enquiry', 'POST', {
    ...customer, goal: 'New project', city: 'Pune', category: pick.category, serviceId: pick.id, units: '2', timeline: 'Flexible',
  }, true);
  assert.equal(submitted.status, 'sent');
  const saved = db.load().quotes.find(q => q.number === submitted.number);
  assert.equal(saved.client.onboarding.city, 'Pune');
  assert.equal(saved.extraction.items[0].qty, 2);
  assert.equal(saved.extraction.source, 'catalog');
  assert.equal(modelCalls, 0);
  const accept = `/api/public/accept/${saved.id}?t=${saved.token}`;
  await request(accept, 'POST', {}, true);
  const count = mail.length;
  await request(accept, 'POST', {}, true);
  assert.equal(mail.length, count);
  assert.ok(saved.invoiceNumber);
});

test('manual UPI reuses the active code, reports without UTR, waits for the bank and advances only once', async () => {
  const q = db.load().quotes[0];
  const url = sub => `/api/public/pay/${q.id}${sub}?t=${q.token}`;
  const html = await request(url(''), 'GET', undefined, true);
  assert.doesNotMatch(html, /UTR|transaction ID|id=claim/i);
  assert.match(html, /I’ve paid/);
  const script = html.match(/<script[^>]*>([\s\S]+?)<\/script>/)[1];
  new (require('node:vm').Script)(script);
  const clientQR = () => request(url('/qr'), 'POST', { expectedPaid: 0 }, true);
  const [a, b] = await Promise.all([clientQR(), clientQR()]);
  assert.equal(a.id, b.id);
  assert.equal(q.payRequests.length, 1);
  const check = await request(url('/check'), 'POST', { requestId: a.id, report: true }, true);
  assert.equal(check.request.status, 'claimed');
  assert.equal(q.paidAmount || 0, 0);
  await assert.rejects(clientQR, /awaiting confirmation/);
  const result = await post(`/api/quotes/${q.id}/verify-claim`, { requestId: a.id, approve: true, bankRef: 'BANK-001' });
  assert.equal(result.paidAmount, a.amount);
  assert.equal(result.schedule[1].status, 'due');
  await assert.rejects(clientQR, /balance changed/);
  const next = await request(url('/qr'), 'POST', { expectedPaid: a.amount }, true);
  assert.notEqual(next.id, a.id);
  assert.equal(next.milestone, 'Beta');
  q.payRequests.at(-1).expiresAt = new Date(Date.now() - 1).toISOString();
  await assert.rejects(request(url('/qr'), 'POST', { expectedPaid: a.amount }, true), /awaiting confirmation/);
  await post(`/api/quotes/${q.id}/verify-claim`, { requestId: next.id, approve: false });
  const settled = await post(`/api/quotes/${q.id}/pay`, { mode: 'Bank transfer', ref: 'BANK-002', amount: result.balance });
  assert.equal(settled.status, 'paid');
  assert.equal(settled.balance, 0);
  assert.equal((await request('/api/history')).filter(r => r.type === 'payment').length, 2);
});

test('admin discounts override loyalty once before tax across preview, draft, mail and invoice', async () => {
  const adjustment = { kind: 'percent', value: 12.5 };
  const form = { ...web, adjustment, returning: true, autoSend: false };
  const preview = await post('/api/price', form);
  assert.equal(preview.discount, Math.round((preview.base + preview.contingency) * 0.125));
  assert.equal(preview.gst, Math.round(preview.subtotal * 0.18));
  const draft = await post('/api/inquiries', form);
  assert.equal(preview.total, draft.pricing.total);
  const url = `/api/quotes/${draft.id}`;
  const updated = await request(url, 'PUT', { adjustment: { kind: 'fixed', value: 1250 } });
  assert.equal(updated.pricing.discount, 1250);
  await assert.rejects(request(url, 'PUT', { adjustment: { kind: 'fixed', value: 999999 } }), /positive pre-tax/);
  assert.equal((await request(url)).pricing.discount, 1250);
  await post(url + '/approve', {});
  assert.match(mail.at(-1).html, /Fixed discount/);
  await post(url + '/accept', {});
  assert.match(mail.at(-1).html, /Fixed discount/);
  assert.match(await request(url + '/invoice'), /Fixed discount/);
  assert.throws(() => price({ items: [], adjustment: { kind: 'percent', value: 100 } }, db.getRateCard()), /below 100/);
});

test('existing rate cards keep custom hours, absent starters and editable review limits', async () => {
  const rc = await request('/api/ratecard');
  try {
    const old = [{ ...rc.catalog[0], hours: { dev: 2 }, category: 'My category', maxAutoQty: 1 }];
    const saved = await request('/api/ratecard', 'PUT', { catalog: old, autoSend: { maxBriefWords: 30 } });
    assert.equal(saved.catalog.length, 1);
    assert.equal(db.getRateCard().catalog[0].category, 'My category');
    assert.equal(db.getRateCard().catalog[0].hours.dev, 2);
    assert.equal((await request('/api/admin/starters')).length, 59);
    const draft = await post('/api/inquiries', { ...web, items: [{ id: 'web_pages', qty: 2 }] });
    assert.equal(draft.status, 'needs_review');
    assert.match(draft.reason, /quantity limit/);
  } finally {
    db.saveRateCard(rc);
  }
});

test('keyword scope and near match re-read quantities; custom scope and exclusions require a reviewer', async () => {
  const text = 'Need a simple 3 page company website with login';
  const first = await post('/api/inquiries', { ...customer, text });
  assert.equal(first.extraction.source, 'rules');
  assert.equal(first.status, 'sent');
  const again = await post('/api/inquiries', { ...customer, text });
  assert.equal(again.extraction.source, 'cache-exact');
  const different = await post('/api/inquiries', { ...customer, text: text.replace('3 page', '4 page') });
  assert.equal(different.extraction.source, 'cache-similar');
  assert.equal(different.extraction.items.find(i => i.id === 'web_pages').qty, 4);
  for (const message of [text.replace('with', 'without'), 'Want a custom website for quantum maps']) {
    const draft = await post('/api/inquiries', { ...customer, text: message });
    assert.equal(draft.status, 'needs_review');
    assert.ok(draft.scopeChecks.length);
  }
  assert.equal(modelCalls, 0);
  const archive = await post('/api/inquiries', { ...web, items: [{ id: 'web_pages', qty: 12 }] });
  assert.equal(archive.reviewBucket, 'archive');
});

test('last-resort AI shares its hard quota with optional helpers and never auto-sends', async () => {
  while (reader.aiBudget().briefs < 20) await reader.extract('Need 2 page website');
  assert.equal(await reader.askJson('summary', 'no budget', '{}'), null);
  const draft = await post('/api/inquiries', { ...customer, text: 'Need an unusual bespoke modular product', useAssistant: true });
  assert.equal(draft.extraction.source, 'ai');
  assert.equal(draft.status, 'needs_review');
  assert.equal(modelCalls, 1);
  for (let i = 0; i < 20; i++) await reader.extract('Complex bespoke logistics portal', { allowAi: true });
  assert.equal(modelCalls, 1);
  const stats = await request('/api/stats');
  assert.equal(stats.aiBudget.attempts, 1);
  assert.ok(stats.aiBudget.attempts * 20 < stats.aiBudget.briefs);
  await request('/api/ratecard', 'PUT', { aiAssist: false });
  await reader.extract('Want a custom prototype');
  assert.equal(modelCalls, 1);
});

test('QR display choice is an integer from two through ten and rounding never makes the last stage negative', async () => {
  const settings = { current: password, upiId: 'merchant@fixture' };
  for (const minutes of [2, 10]) {
    const saved = await request('/api/admin/payment', 'PUT', { ...settings, qrMinutes: minutes });
    assert.equal(saved.payment.qrMinutes, minutes);
  }
  for (const minutes of [0.5, 2.5, 11]) {
    await assert.rejects(request('/api/admin/payment', 'PUT', { ...settings, qrMinutes: minutes }), /2 to 10/);
  }
  const terms = pay.validateTerms({ milestones: [25, 25, 25, 25].map((pct, i) => ({ label: `Stage ${i}`, pct })) });
  for (const total of [1, 2, 3, 10, 1001]) {
    const stages = pay.schedule({ terms, pricing: { total } });
    assert.equal(stages.reduce((sum, m) => sum + m.amount, 0), total);
    assert.ok(stages.every(m => m.amount >= 0));
  }
});

test('a complex service preview uses catalogue rules only and returns clarifying questions without saving', async () => {
  const before = JSON.stringify(db.load());
  const attempts = modelCalls;
  const preview = await request('/api/public/scope', 'POST', {
    text: 'Custom portal with Google Drive, Supabase, Railway and a CDN, without a marketplace.',
  }, true);
  assert.equal(preview.clarify, true);
  assert.ok(preview.questions.some(line => line.includes('retention')));
  for (const id of ['drive_files', 'supabase', 'railway_host', 'cdn']) {
    assert.ok(preview.items.some(item => item.id === id));
  }
  assert.ok(preview.items.every(item => Object.keys(item).sort().join(',') === 'id,qty'));
  assert.equal(modelCalls, attempts);
  assert.equal(JSON.stringify(db.load()), before);
});

test('structured onboarding keeps explicit quantities, separates preferences and never adds unchosen billable matches', async () => {
  const attempts = modelCalls;
  const submitted = await request('/api/public/enquiry', 'POST', {
    ...customer, name: 'Structured brief', email: 'project@fixture.invalid', clientType: 'Startup',
    hosting: 'Railway', database: 'Supabase', storage: 'Google Drive', deliveryNetwork: 'Public assets via CDN',
    retention: 'Daily backups', platform: 'Web and mobile', scale: '101–1,000 users',
    selections: [{ id: 'web_pages', qty: 3 }, { id: 'identity', qty: 1 }],
    text: 'Custom 12 page website without payment gateway or hosting',
    adjustment: { kind: 'fixed', value: 150 }, useAssistant: true,
  }, true);
  assert.equal(submitted.status, 'review');
  const q = db.load().quotes.find(row => row.number === submitted.number);
  assert.deepEqual(q.extraction.items, [{ id: 'web_pages', qty: 3 }, { id: 'identity', qty: 1 }]);
  assert.equal(q.client.onboarding.storage, 'Google Drive');
  assert.equal(q.client.onboarding.selections[1].category, 'Design & branding');
  assert.equal(q.pricing.discount, 0);
  assert.ok(q.scopeChecks.some(line => line.includes('infrastructure')));
  assert.equal(modelCalls, attempts);
});

test('selection, category and quantity limits prevent ambiguous quotes from being sent', async () => {
  const picks = [{ id: 'web_pages', qty: 1 }, { id: 'identity', qty: 1 }];
  const prior = db.getRateCard();
  try {
    await request('/api/ratecard', 'PUT', { autoSend: { maxCategories: 1 } });
    const result = await post('/api/inquiries', { ...customer, selections: picks });
    assert.equal(result.status, 'needs_review');
    assert.ok(result.scopeChecks.some(line => line.includes('categories')));
    const submit = selections => post('/api/inquiries', { ...customer, selections });
    await assert.rejects(submit([picks[0], picks[0]]), /only once/);
    await assert.rejects(submit([{ id: 'web_pages', qty: 0 }]), /positive quantity/);
    await assert.rejects(submit(prior.catalog.slice(0, 13).map(({ id }) => ({ id, qty: 1 }))), /up to 12/);
    await assert.rejects(post('/api/inquiries', { ...customer, selections: picks, database: 'Not listed' }), /listed database/);
  } finally {
    db.saveRateCard(prior);
  }
});

test('a model credit never delays an ordinary customer brief; a separate preview limit applies', async () => {
  await request('/api/ratecard', 'PUT', { aiAssist: true });
  while (!reader.aiBudget().available) await reader.extract('Need a simple 2 page website');
  const attempts = modelCalls;
  const result = await request('/api/public/enquiry', 'POST', {
    ...customer, email: 'scope@fixture.invalid', text: 'Complex gardening equipment proposal', useAssistant: true,
  }, true);
  assert.equal(result.status, 'review');
  assert.equal(modelCalls, attempts);
  assert.equal(reader.aiBudget().available, 1);
  const invoice = db.load().quotes.find(row => row.status === 'accepted' && row.invoiceNumber);
  if (invoice) assert.equal((await post(`/api/quotes/${invoice.id}/reminder-draft`, {})).ai, false);
  assert.equal((await post('/api/admin/ai/catalog-suggestions', {})).ai, false);
  assert.equal(reader.aiBudget().available, 1);
  const preview = () => request('/api/public/scope', 'POST', { text: 'Simple 4 page website' }, true);
  let blocked = false;
  for (let i = 0; i < 13; i++) {
    try {
      await preview();
    } catch (err) {
      assert.equal(err.status, 429);
      blocked = true;
      break;
    }
  }
  assert.equal(blocked, true);
  assert.ok((await request('/api/public/onboarding')).services.length);
  assert.equal(modelCalls, attempts);
});

test('30-second direct UPI display still requires a final bank check and does not ask the client for a reference', async () => {
  const config = { current: password, upiId: 'merchant@fixture' };
  const saved = await request('/api/admin/payment', 'PUT', { ...config, qrSeconds: 30 });
  assert.equal(saved.payment.qrSeconds, 30);
  await assert.rejects(request('/api/admin/payment', 'PUT', { ...config, qrSeconds: 90 }), /2 to 10/);
  const q = await post('/api/inquiries', web);
  await post(`/api/quotes/${q.id}/accept`, {});
  const invoice = db.load().quotes.find(row => row.id === q.id);
  const path = `/api/public/pay/${q.id}`;
  const url = route => `${path}/${route}?t=${invoice.token}`;
  const make = () => request(url('qr'), 'POST', { expectedPaid: 0 }, true);
  const first = await make();
  assert.equal((await make()).id, first.id);
  const r = invoice.payRequests[0];
  assert.ok(Math.abs(Date.parse(r.expiresAt) - Date.parse(r.createdAt) - 30000) < 200);
  r.expiresAt = new Date(Date.now() - 5).toISOString();
  await assert.rejects(make(), /awaiting confirmation/);
  const report = await request(url('check'), 'POST', { requestId: r.id, report: true }, true);
  assert.equal(report.request.status, 'claimed');
  assert.equal(invoice.paidAmount || 0, 0);
  assert.equal(invoice.payRequests.length, 1);
  await post(`/api/quotes/${q.id}/verify-claim`, { requestId: first.id, approve: true, bankRef: 'STATEMENT-789' });
  assert.equal(invoice.payments.length, 1);
  await request('/api/admin/payment', 'PUT', { ...config, qrSeconds: 600 });
});

test('business archive encrypts and verifies a copy, without sign-in records or public links', async () => {
  const { pack, verifyArchive } = await import('../frontend/js/backup.js');
  const snapshot = await post('/api/admin/backup', { current: password });
  assert.ok(snapshot.quotes.length > 0);
  assert.equal(snapshot.admin, undefined);
  assert.equal(snapshot.sessions, undefined);
  assert.ok(snapshot.quotes.every(q => !q.token && !q.payRequests?.some(r => r.upi || r.image)));
  const phrase = random();
  const file = await pack(snapshot, phrase);
  const checked = await verifyArchive(file, phrase);
  assert.equal(checked.quotes, snapshot.quotes.length);
  assert.equal(checked.services, snapshot.rateCard.catalog.length);
  assert.equal(checked.at, snapshot.at);
});

test('admin can recover using a saved backup code and a separate email code, then signs in again', async () => {
  const { generateRecovery } = await import('../frontend/js/views/admin.js');
  const { verifier, display } = await generateRecovery();
  const change = { current: password, verifier };
  const pending = await post('/api/admin/recovery-code', change);
  assert.equal(pending.step, 'email-otp');
  const registered = await post('/api/admin/recovery-code', { ...change, code: latestCode() });
  assert.equal(registered.ok, true);
  assert.equal(Object.hasOwn(registered, 'code'), false);
  const start = await post('/api/auth/recovery/start', { email, backup: display });
  assert.equal(start.step, 'email-otp');
  assert.match(mail.at(-1).subject, /password reset/);
  const next = random() + 'Z6';
  assert.equal((await post('/api/auth/recovery/finish', { code: latestCode(), next })).ok, true);
  assert.equal(db.load().sessions.length, 0);
  assert.equal(db.load().admin.recoveryHash, undefined);
  const now = Date.now;
  try {
    Date.now = () => now() + 65000;
    const signIn = await post('/api/auth/direct/login', { email, password: next });
    assert.equal(signIn.step, 'email-otp');
    assert.equal((await post('/api/auth/direct/email-otp', { code: latestCode() })).ok, true);
  } finally {
    Date.now = now;
  }
});

// Test in a fresh process because the gateway adapter reads configuration at load time.
test('single-use Razorpay QR, provider checks, replayed events, duplicate charges and refund follow-up', () => {
  const fixture = spawnSync(process.execPath, ['-e', `
    const assert = require('node:assert/strict');
    const crypto = require('node:crypto');
    const db = require('./backend/src/db');
    const pay = require('./backend/src/payments');
    let calls = 0, refundCalls = 0, qr, payments = [], timeout = false;
    const invoice = { id: 'fixture', invoiceNumber: 'INV-A', events: [], pricing: { total: 1000 }, status: 'accepted' };
    const full = p => ({ ...p, currency: 'INR', amount: 40000, status: 'captured', amount_refunded: 0, refund_status: null });
    const providerEvent = (event, payload) => {
      const raw = JSON.stringify({ event, payload });
      const signature = crypto.createHmac('sha256', process.env.RAZORPAY_WEBHOOK_SECRET).update(raw).digest('hex');
      return pay.razorpayWebhook(raw, { 'x-razorpay-signature': signature });
    };
    const credit = p => providerEvent('qr_code.credited', { payment: { entity: p }, qr_code: { entity: qr } });
    const refund = { id: 'rfnd_mock', payment_id: 'pay_2', amount: 40000, currency: 'INR', status: 'pending' };
    const requests = [];
    global.fetch = async (url, init) => {
      const path = new URL(url).pathname;
      if (path === '/v1/payments/qr_codes') {
        calls++;
        if (timeout) throw new Error('offline');
        qr = { ...JSON.parse(init.body), id: 'qr_test' + calls, payments_count_received: 0, payments_amount_received: 0,
          status: 'active', image_url: 'https://rzp.io/i/fixture-qr' };
        return Response.json(qr);
      }
      if (path.endsWith('/payments')) return Response.json({ items: payments });
      if (path.endsWith('/refund')) {
        refundCalls++;
        requests.push([path, JSON.parse(init.body).amount, init.headers['X-Refund-Idempotency']]);
        if (timeout) throw new Error('offline');
        return Response.json(refund);
      }
      if (path.endsWith('/' + qr.id)) return Response.json(qr);
      throw new Error('Network disabled');
    };
    (async () => {
      await db.init();
      db.load().quotes.push(invoice);
      db.load().settings.payment = { qrMinutes: 2 };
      const first = await pay.createRequest(invoice, 'client');
      assert.equal(qr.usage, 'single_use');
      assert.equal(qr.fixed_amount, true);
      assert.equal(qr.payment_amount, 40000);
      assert.ok(qr.close_by >= Math.floor(Date.now() / 1000) + 120);
      assert.equal((await pay.createRequest(invoice, 'team')).id, first.id);
      assert.equal(calls, 1);
      first.expiresAt = new Date(Date.now() - 1).toISOString();
      await assert.rejects(pay.createRequest(invoice, 'team'), /awaiting confirmation/);
      assert.equal(calls, 1);
      qr.status = 'closed';
      payments = [{ id: 'pay_waiting', status: 'authorized' }];
      await pay.checkRequest(invoice, first.id);
      assert.equal(first.status, 'checking');
      await assert.rejects(pay.createRequest(invoice, 'team'), /awaiting confirmation/);
      payments = [];
      await pay.checkRequest(invoice, first.id);
      assert.equal(first.status, 'closed');
      const next = await pay.createRequest(invoice, 'team');
      assert.equal(calls, 2);
      const [one, two, three, four] = [1, 2, 3, 4].map(i => full({ id: 'pay_' + i, created_at: i }));
      payments.push(one, two);
      assert.equal((await credit(one)).ok, true);
      assert.equal(next.status, 'paid');
      assert.equal((await credit(one)).duplicate, true);
      assert.equal((await credit(three)).review, true);
      assert.equal(refundCalls, 0);
      process.env.RAZORPAY_AUTO_REFUND_DUPLICATES = 'true';
      assert.equal((await credit(two)).refund, 'pending');
      assert.equal((await credit(two)).duplicate, true);
      assert.deepEqual(requests, [['/v1/payments/pay_2/refund', 40000, 'qd-duplicate-pay_2']]);
      assert.equal(invoice.payments.length, 1);
      assert.equal(invoice.paidAmount, 400);
      assert.equal(pay.nextDue(invoice).label, 'Beta');
      const resolved = { ...refund, status: 'processed' };
      await providerEvent('refund.processed', { refund: { entity: resolved } });
      await providerEvent('refund.created', { refund: { entity: refund } });
      assert.equal(invoice.duplicateCharges.find(r => r.paymentId === two.id).status, 'processed');
      payments.push(four);
      timeout = true;
      assert.equal((await credit(four)).refund, 'check-provider');
      await credit(four);
      assert.equal(refundCalls, 2);
      assert.equal(invoice.paidAmount, 400);
      await assert.rejects(pay.createRequest(invoice, 'client'), /confirm the payment/);
      assert.equal(pay.unresolved(invoice).status, 'unknown');
      await assert.rejects(pay.createRequest(invoice, 'client'), /awaiting confirmation/);
      assert.equal(calls, 3);
    })().catch(error => { console.error(error.message); process.exitCode = 1; });
  `], {
    cwd: root, encoding: 'utf8', timeout: 12000,
    env: { ...process.env, DATA_DIR: path.join(scratch, 'gateway'), RAZORPAY_KEY_ID: random(),
      RAZORPAY_KEY_SECRET: random(), RAZORPAY_WEBHOOK_SECRET: random() },
  });
  assert.equal(fixture.status, 0, fixture.stderr);
});

test('the earliest confirmed QR capture wins even when its notification arrives last', () => {
  const child = spawnSync(process.execPath, ['-e', `
    const assert = require('node:assert/strict');
    const crypto = require('node:crypto');
    const db = require('./backend/src/db');
    const pay = require('./backend/src/payments');
    assert.throws(() => pay.duration({ qrSeconds: 30 }), /2 to 10/);
    assert.equal(pay.duration({ qrSeconds: 120 }), 120);
    const qr = { id: 'qr_chronology' };
    const r = { id: 'request', gatewayId: qr.id, gateway: 'razorpay', amount: 400, paidBefore: 0, status: 'open' };
    const q = { id: 'chronology', invoiceNumber: 'INV-C', pricing: { total: 1000 }, status: 'accepted', events: [], payRequests: [r] };
    const charge = (id, created_at) => ({ id, created_at, amount: 40000, currency: 'INR', status: 'captured', amount_refunded: 0 });
    const early = charge('pay_first', 100), late = charge('pay_later', 105);
    const items = [late, early];
    const refunds = [];
    global.fetch = async (url, opts) => {
      const endpoint = new URL(url).pathname;
      if (endpoint.endsWith('/qr_chronology/payments')) return Response.json({ items });
      if (!endpoint.endsWith('/refund')) throw new Error('No external transport');
      const id = endpoint.split('/').at(-2);
      refunds.push({ id, key: opts.headers['X-Refund-Idempotency'] });
      return Response.json({ payment_id: id, id: 'rfnd-' + id, amount: 40000, currency: 'INR', status: 'processed' });
    };
    function credit(payment) {
      const raw = JSON.stringify({ event: 'qr_code.credited', payload: { payment: { entity: payment }, qr_code: { entity: qr } } });
      const signature = crypto.createHmac('sha256', process.env.RAZORPAY_WEBHOOK_SECRET).update(raw).digest('hex');
      return pay.razorpayWebhook(raw, { 'x-razorpay-signature': signature });
    }
    (async () => {
      db.load().quotes.push(q);
      assert.equal((await credit(late)).refund, 'processed');
      assert.equal((await credit(early)).duplicate, true);
      assert.equal((await credit(late)).duplicate, true);
      assert.equal(q.payments.length, 1);
      assert.equal(q.payments[0].gatewayId, early.id);
      assert.equal(q.paidAmount, 400);
      assert.equal(pay.unresolved(q), null);
      assert.equal(r.status, 'paid');
      assert.ok(r.closedAt);
      assert.deepEqual(refunds, [{ id: late.id, key: 'qd-duplicate-pay_later' }]);
      items.push(charge('pay_extra', 108));
      await pay.checkSettled(q, r.id);
      await pay.checkSettled(q, r.id);
      assert.equal(q.paidAmount, 400);
      assert.deepEqual(refunds.map(row => row.id), [late.id, 'pay_extra']);
      items.push(charge('pay_tied', 100));
      await pay.checkSettled(q, r.id);
      assert.equal(q.duplicateCharges.at(-1).status, 'review');
      assert.equal(refunds.length, 2);
    })().catch(err => { console.error(err.message); process.exitCode = 1; });
  `], {
    cwd: root, encoding: 'utf8', timeout: 12000,
    env: { ...process.env, DATA_DIR: path.join(scratch, 'chronology'), RAZORPAY_KEY_ID: random(),
      RAZORPAY_KEY_SECRET: random(), RAZORPAY_WEBHOOK_SECRET: random(), RAZORPAY_AUTO_REFUND_DUPLICATES: 'true' },
  });
  assert.equal(child.status, 0, child.stderr);
});

test('budget limits on a shared window reset after the configured time', async () => {
  const key = random();
  const clock = Date.now;
  try {
    assert.equal(await db.allow('fixture-forms', key, 2, 4, 60), true);
    assert.equal(await db.allow('fixture-forms', key, 2, 4, 60), true);
    assert.equal(await db.allow('fixture-forms', key, 2, 4, 60), false);
    Date.now = () => clock() + 61000;
    assert.equal(await db.allow('fixture-forms', key, 2, 4, 60), true);
  } finally { Date.now = clock; }
});

test('service shortcuts count distinct quotes in a rolling 30-day window, not quantities or discarded quotes', async () => {
  const { serviceHistory } = await import('../frontend/js/views/newquote.js');
  const now = Date.UTC(2026, 11, 16);
  const at = days => new Date(now - days * 86400000).toISOString();
  const catalog = ['web', 'support', 'branding', 'old'].map(id => ({id}));
  const quote = (days, ...ids) => ({ status: 'sent', createdAt: at(days),
    extraction: { items: ids.map(id => ({ id, qty: id === 'support' ? 100 : 1 })) } });
  const history = serviceHistory([
    quote(30, 'web', 'web'), quote(31, 'old'), quote(6, 'web'), quote(3, 'branding'), quote(1, 'support'),
    { ...quote(0, 'old', 'branding'), status: 'discarded' }, quote(-1, 'old'),
  ], catalog, now);
  assert.deepEqual(history.frequent.map(item => [item.id, item.count]), [['web',2], ['support',1], ['branding',1]]);
  assert.deepEqual(history.quoted.map(item => item.id), ['support','branding','web','old']);
  assert.deepEqual(history.sold, []);
});

test('recently sold services use invoice dates and omit non-catalog items, private text and past prices', async () => {
  const { serviceHistory } = await import('../frontend/js/views/newquote.js');
  const now = Date.UTC(2026, 11, 16);
  const catalog = ['a','b','c','custom','overhead','removed'].map(id => ({id}));
  function invoice(id, day, status) {
    return { invoiceNumber: 'INV-' + day, status, createdAt:'2026-11-01', acceptedAt:`2026-12-${day}`,
      client:{ name:'Fixture client' }, pricing: { lines:[
        { id, description:'Private scope', amount:123456, qty:4 }, { id:'custom', custom:true, qty:1 },
        { id:'overhead', overhead:true, qty:1 }, { id:'removed', qty:0 }, { id:'obsolete', qty:1 },
      ] } };
  }
  const history = serviceHistory([
    invoice('a', 11, 'paid'), invoice('b', 15, 'accepted'), invoice('b', 13, 'accepted'),
    {status:'ready',createdAt:'2026-12-15',extraction:{items:[{id:'c',qty:1}]}},
  ], catalog, now);
  assert.deepEqual(history.sold.map(item => item.id), ['b','a']);
  assert.deepEqual(history.frequent.map(item => item.id), ['c']);
  assert.doesNotMatch(JSON.stringify(history), /Fixture|Private|123456|obsolete|custom|overhead|removed/);
  assert.deepEqual(serviceHistory([], catalog, now), {frequent:[],quoted:[],sold:[]});
});


test('delayed merchant notification: one status check for active viewers; ambiguous captures wait for statement confirmation', () => {
  const run = spawnSync(process.execPath, ['-e', String.raw`
    const assert = require('node:assert/strict');
    const db = require('./backend/src/db');
    const pay = require('./backend/src/payments');
    const charge = (id, created_at) => ({ id, created_at, amount: 40000, currency: 'INR', status: 'captured', amount_refunded: 0 });
    const make = suffix => ({
      id: 'invoice-' + suffix, invoiceNumber: 'INV-TEST-' + suffix, status: 'accepted', events: [], pricing: { total: 1000 },
      payRequests: [{ id: 'request-' + suffix, gatewayId: 'qr_' + suffix, gateway: 'razorpay', amount: 400, paidBefore: 0, status: 'open' }],
    });
    const notes = { delayed: [charge('pay_later', 4), charge('pay_winner', 1)],
      same: [charge('pay_simultaneous1', 7), charge('pay_simultaneous2', 7)], open: [] };
    let reads = 0;
    global.fetch = async url => {
      const route = new URL(url).pathname.match(/qr_codes\/(qr_([a-z]+))(\/payments)?$/);
      assert.ok(route);
      reads++;
      if (route[3]) return Response.json({ items: notes[route[2]] });
      return Response.json({ id: route[1], status: 'active' });
    };
    (async () => {
      await db.init();
      const [delayed, same, open] = ['delayed','same','open'].map(make);
      db.load().quotes.push(delayed, same, open);
      const check = q => pay.checkRequest(q, q.payRequests[0].id, false, { automatic: true });
      await check(open);
      await check(open);
      assert.equal(reads,2);
      assert.equal(open.payRequests[0].status,'open');
      await check(delayed);
      await check(delayed);
      assert.equal(delayed.payments.length,1);
      assert.equal(delayed.payments[0].gatewayId,'pay_winner');
      assert.equal(delayed.duplicateCharges[0].paymentId,'pay_later');
      assert.equal(delayed.paidAmount,400);
      await check(same);
      assert.equal(same.paidAmount || 0, 0);
      assert.equal(same.payRequests[0].status,'checking');
      assert.equal(same.payRequests[0].captureReview.length,2);
      await pay.checkRequest(same,same.payRequests[0].id,false,{winner:'pay_simultaneous2'});
      assert.equal(same.payments[0].gatewayId, 'pay_simultaneous2');
      assert.equal(same.payments.length, 1);
      assert.equal(same.duplicateCharges[0].status,'review');
      assert.equal(same.paidAmount,400);
    })().catch(error => { console.error(error.message); process.exitCode = 1; });
  `], {
    cwd: root, encoding: 'utf8', timeout: 12000,
    env: { ...process.env, DATA_DIR: path.join(scratch, 'status-fixture'), RAZORPAY_KEY_ID: random(),
      RAZORPAY_KEY_SECRET: random(), RAZORPAY_WEBHOOK_SECRET: random() },
  });
  assert.equal(run.status, 0, run.stderr);
});
