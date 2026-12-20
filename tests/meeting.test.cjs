// Offline meeting acceptance scenarios. All recipients, credentials, confirmations and charges are fixtures.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const crypto = require('node:crypto');
const { once } = require('node:events');
const root = path.resolve(__dirname, '..');
const scratch = fs.mkdtempSync(path.join(root, '.audit-test-meeting-'));
for (const name of Object.keys(process.env)) {
  if (/^(ADMIN_|TEAM_|VERCEL|KV_REST_|QD_|RAILWAY_|SUPABASE_|UPSTASH_|REDIS_|RESEND_|EMAIL_|UPI_|RAZORPAY_|OPENROUTER_|GOOGLE_|AUTH0_|PUBLIC_URL|ANTHROPIC_|COMPANY_|INTAKE_|TRUST_PROXY)/.test(name)) delete process.env[name];
}
const random = () => crypto.randomBytes(32).toString('hex');
const email = 'operator@fixture.invalid';
const password = random() + 'A1';
Object.assign(process.env, {
  NODE_ENV: 'test', DATA_DIR: scratch,
  UPI_ID: 'merchant@fixture', QD_BANK_FEED_KEY: random(), OPENROUTER_API_KEY: random(),
  ADMIN_EMAIL_OTP_ENABLED: 'true', RESEND_API_KEY: random(), EMAIL_FROM: 'business@fixture.invalid',
});
const transport = global.fetch;
const mail = [];
const searches = [];
let evidence = [];
require('node:dns').promises.resolveMx = async () => [{ exchange: 'mx.fixture.invalid', priority: 1 }];
global.fetch = async (url, opts) => {
  const body = JSON.parse(opts.body);
  if (String(url) === 'https://api.resend.com/emails') {
    mail.push(body);
    return Response.json({ id: `mock-${mail.length}` });
  }
  if (String(url) === 'https://openrouter.ai/api/v1/chat/completions' && body.tools?.[0]?.type === 'openrouter:web_search') {
    searches.push(body);
    const message = { content: 'Unattributed model answer: ₹999', annotations: evidence };
    return Response.json({ choices: [{ message }] });
  }
  throw new Error('External services are disabled in this suite');
};
const fixture = require('./owner-fixture.cjs');
const provider = fixture.install(email);
const db = require('../backend/src/db');
const { price } = require('../backend/src/pricing');
const server = http.createServer(require('../backend/server'));
let origin;
const jar = new Map();
const realTime = Date.now;
let clock = realTime();
const advance = () => { clock += 65000; };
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
  Date.now = () => clock;
  assert.equal((await provider.google(post)).workspace, 'owner');
  const pending = await fixture.enroll(post, password);
  assert.equal(pending.step, 'email-otp');
  assert.equal((await post('/api/auth/email-otp', { code: latestCode() })).ok, true);
});
after(async () => {
  Date.now = realTime;
  global.fetch = transport;
  server.closeAllConnections();
  await new Promise(done => server.close(done));
  fs.rmSync(scratch, { recursive: true, force: true });
});

const put = (route, body) => request(route, 'PUT', body);
const live = id => db.load().quotes.find(q => q.id === id);
const quote = async fields => post('/api/inquiries', { ...web, autoSend: false, ...fields });
async function confirmSetting(path, values, method = 'POST') {
  advance();
  const start = await request(path, method, { current: password, appCode: fixture.appCode(), ...values });
  assert.equal(start.step, 'email-otp');
  return request(path, method, { ...values, code: latestCode() });
}
async function issued() {
  const q = await quote();
  await post(`/api/quotes/${q.id}/approve`, {});
  await post(`/api/quotes/${q.id}/accept`, {});
  return live(q.id);
}
const action = (q, name, body = {}) => post(`/api/quotes/${q.id}/${name}`, body);
const client = (q, path, body) => request(`/api/public/pay/${q.id}/${path}?t=${q.token}`, 'POST', body, true);
async function bank(qr, rows) {
  const bytes = JSON.stringify({ reference: qr.ref, destination: qr.upiId, currency: 'INR', credits: rows });
  const stamp = String(Math.floor(Date.now() / 1000));
  const proof = crypto.createHmac('sha256', process.env.QD_BANK_FEED_KEY).update(`${stamp}.${bytes}`).digest('hex');
  const result = await transport(origin + '/api/payments/bank', {
    method: 'POST', body: bytes, headers: { 'Content-Type': 'application/json', 'x-qd-time': stamp, 'x-qd-signature': proof },
  });
  const data = await result.json();
  assert.equal(result.status, 200, data.error || 'Expected a bank confirmation.');
  return data;
}
const credit = (qr, ref, time) => ({ state: 'settled', bankRef: ref, paise: qr.amount * 100, at: new Date(time).toISOString() });

test('two devices share the QR and a changed UPI destination applies to the next milestone only', async () => {
  const invoice = await issued();
  const make = () => client(invoice, 'qr', { expectedPaid: 0 });
  const [first, second] = await Promise.all([make(), make()]);
  assert.equal(first.id, second.id);
  assert.equal(first.upiId, 'merchant@fixture');
  assert.equal(new URL(first.upi).searchParams.get('tr'), first.ref);
  const settings = await confirmSetting('/api/admin/payment', { upiId:'updated@fixture', qrSeconds: 120 }, 'PUT');
  assert.equal(settings.payment.pendingDirect, 1);
  const previous = await make();
  assert.equal(previous.upi, first.upi);
  const t = Date.parse(invoice.payRequests[0].createdAt);
  const rows = [credit(first, 'SYNTHETIC-2', t+3), credit(first, 'SYNTHETIC-1', t+1)];
  const deliveries = await Promise.all([bank(first, rows), bank(first, rows)]);
  assert.equal(deliveries.reduce((total,x) => total + x.booked, 0), 1);
  assert.equal(deliveries.reduce((total,x) => total + x.review, 0), 1);
  assert.equal(invoice.payments.length, 1);
  assert.equal(invoice.payments[0].ref, 'SYNTHETIC-1');
  assert.equal(invoice.paidAmount, first.amount);
  const status = await request(`/api/public/pay/${invoice.id}/status?t=${invoice.token}&r=${first.id}`, 'GET', undefined, true);
  assert.equal(status.request.status, 'paid');
  const extra = invoice.duplicateCharges[0];
  assert.equal(extra.status,'review');
  const entry = { paymentId: extra.paymentId, confirmed: true, refundId: 'RETURN-2' };
  await action(invoice, 'bank-return', entry);
  await action(invoice, 'bank-return', entry);
  assert.equal(invoice.duplicateCharges[0].status, 'processed');
  assert.equal(db.load().journal.filter(r => r.event === 'credit-returned').length, 1);
  const next = await client(invoice, 'qr', { expectedPaid: first.amount });
  assert.notEqual(next.id, first.id);
  assert.equal(next.upiId, 'updated@fixture');
});

test('manual direct UPI reconciliation holds distinct extra deposits and records one completed return', async () => {
  const q = await issued();
  const qr = await client(q, 'qr', { expectedPaid: 0 });
  const confirmed = { requestId: qr.id, bankRef: 'MANUAL-01', approve: true };
  const extra = { requestId: qr.id, bankRef: 'MANUAL-02', amount: '20.50', confirmed: true };
  await assert.rejects(action(q, 'bank-extra', extra), /original QR/);
  await action(q, 'verify-claim', confirmed);
  await assert.rejects(action(q, 'bank-extra', { ...extra, bankRef:confirmed.bankRef }), /already recorded/);
  await assert.rejects(action(q, 'bank-extra', { ...extra, amount:'20.507' }), /amount/);
  await action(q, 'bank-extra', extra);
  await action(q, 'bank-extra', extra);
  assert.equal(q.duplicateCharges.length, 1);
  assert.equal(q.duplicateCharges[0].amount, 20.5);
  assert.equal(q.duplicateCharges[0].status, 'review');
  const credit = q.duplicateCharges[0];
  assert.ok(!credit.paymentId.includes(extra.bankRef));
  const complete = { paymentId: credit.paymentId, refundId: 'RETURN-MANUAL-2', confirmed: true };
  await assert.rejects(action(q, 'bank-return', { ...complete, confirmed:false }), /Confirm/);
  await assert.rejects(action(q, 'bank-return', { ...complete, refundId:extra.bankRef }), /existing bank return/);
  await action(q, 'bank-return', complete);
  await action(q, 'bank-return', complete);
  await assert.rejects(action(q, 'bank-return', { ...complete, refundId:'DIFFERENT-2' }), /existing bank return/);
  await action(q, 'bank-extra', extra);
  assert.equal(q.duplicateCharges[0].status, 'processed');
  assert.equal(q.duplicateCharges.length, 1);
  assert.equal(q.payments.length, 1);
  assert.equal(q.paidAmount, qr.amount);
  assert.deepEqual(db.load().journal.filter(row => row.paymentId === credit.paymentId).map(row => row.event),
    ['credit-review', 'credit-returned']);
});

test('equal-time credits await bank ordering, then only the verified one is counted', async () => {
  const q = await issued();
  const qr = await client(q, 'qr', { expectedPaid: 0 });
  const time = Date.parse(q.payRequests[0].createdAt);
  const batch = ['TIED-1','TIED-2'].map(ref => credit(qr, ref, time));
  assert.equal((await bank(qr, batch)).review, 2);
  assert.equal(q.paidAmount || 0, 0);
  assert.equal(q.payRequests[0].status, 'claimed');
  await action(q, 'verify-claim', { requestId: qr.id, approve: true, bankRef:'TIED-2' });
  assert.equal(q.paidAmount, qr.amount);
  assert.equal(q.payments.length, 1);
  assert.equal(q.duplicateCharges.length, 1);
  assert.equal(q.duplicateCharges[0].bankRef, 'TIED-1');
  assert.equal((await bank(qr, batch)).repeated, 2);
});

test('three viewers, ₹20 remaining: book one ₹20 receipt, hold ₹40, then reconcile the two returns', async () => {
  advance();
  const q = await issued();
  const prior = q.pricing.total - 20;
  await action(q, 'pay', { amount:prior, mode:'Bank transfer', ref:'BEFORE-THREE' });
  const before = (await request('/api/stats')).value;
  const viewers = await Promise.all(Array.from({length:3}, () => client(q, 'qr', {expectedPaid:prior})));
  const [qr] = viewers;
  assert.equal(qr.amount, 20);
  assert.ok(viewers.every(x => x.id === qr.id && x.ref === qr.ref));
  const start = Date.parse(q.payRequests.at(-1).createdAt);
  const batch = [3,1,2].map(n => credit(qr, `THREE-${n}`, start + n));
  assert.deepEqual(await bank(qr, batch), {booked:1, review:2, repeated:0});
  assert.equal(q.status, 'paid');
  const matched = q.payments.filter(p => p.requestId === qr.id);
  assert.deepEqual(matched.map(p => [p.ref,p.amount]), [['THREE-1',20]]);
  assert.equal(q.duplicateCharges.reduce((sum,c) => sum + c.amount, 0), 40);
  for (const c of q.duplicateCharges) {
    assert.equal(c.status, 'review');
    await action(q, 'bank-return', {paymentId:c.paymentId, confirmed:true, refundId:`RETURN-${c.bankRef}`});
  }
  assert.equal((await bank(qr, batch)).repeated, 3);
  assert.equal(q.duplicateCharges.filter(c => c.status === 'processed').length, 2);
  const after = (await request('/api/stats')).value;
  assert.deepEqual(after, {...before, paid:before.paid+20, pending:before.pending-20});
});

test('provisional approval starts a 48-hour target, revision requires new approval, then owner issues once', async () => {
  const q = await quote({ documentMode:'provisional', autoSend: true });
  assert.ok(!q.sentAt);
  await action(q, 'approve');
  const latest = () => `/api/public/accept/${q.id}?t=${live(q.id).token}`;
  const url = latest();
  const form = await request(url, 'GET', undefined, true);
  assert.match(form, /Confirm your scope/);
  assert.match(form, /48 hours/);
  const reply = await request(url, 'POST', {}, true);
  assert.match(reply, /No payment is due/);
  const state = live(q.id).provisional;
  assert.equal(Date.parse(state.dueAt)-Date.parse(state.confirmedAt), 48*3600000);
  assert.equal(live(q.id).invoiceNumber, undefined);
  await action(q, 'revise', { revision:1, total:q.pricing.total });
  const revised = await put(`/api/quotes/${q.id}`, { items: [{ id:'web_pages',qty:2 }] });
  assert.equal(revised.versions.length,1);
  assert.ok(!revised.provisional.confirmedAt && revised.pricing.total > q.pricing.total);
  const proof = { revision: 2, total: revised.pricing.total };
  await action(q, 'approve');
  assert.ok(latest() !== url);
  await assert.rejects(action(q, 'finalize', proof), /Confirm the current scope/);
  await request(latest(), 'POST', {}, true);
  await action(q, 'finalize', proof);
  assert.ok(live(q.id).invoiceNumber);
  await request(latest(), 'POST', {}, true);
  assert.equal(db.load().journal.filter(r => r.quoteId === q.id && r.event === 'invoice-issued').length, 1);
});

test('top five count invoices once; copy resets customer, approvals, delivery and financial state', async () => {
  const q = await issued();
  const next = await action(q, 'copy', { name:'New buyer' });
  assert.equal(next.client.name,'New buyer');
  assert.equal(next.client.email,'');
  assert.ok(!next.invoiceNumber && !next.payments && !next.payRequests && !next.sentAt && !next.adjustment);
  assert.deepEqual(next.extraction.items.map(row => row.qty), [1]);
  const { topServices } = await request('/api/stats');
  const expected = db.load().quotes.filter(row => row.invoiceNumber).length;
  assert.equal(topServices[0].count, expected);
  const synthetic = db.getRateCard().catalog.slice(0,8);
  const sample = { invoiceNumber:'A',acceptedAt:new Date().toISOString(),pricing:{lines: [...synthetic,...synthetic].map(x => ({id:x.id,qty:4}))} };
  const top = require('../backend/src/quote-tools').topServices([sample], synthetic);
  assert.equal(top.length,5);
  assert.ok(top.every(r => r.count === 1));
});

test('bulk delete is all-or-nothing and a remembered approval is limited to ten minutes', async () => {
  const drafts = await Promise.all([quote(),quote(),quote()]);
  const invoice = await issued();
  const selection = list => list.map(q => ({ id:q.id, number:q.number, total:q.pricing.total, status:q.status }));
  const remove = (list, options) => post('/api/admin/delete-quotes', { records:selection(list), ...options });
  await assert.rejects(remove([drafts[0],invoice], {current:password}), /Keep sent/);
  assert.ok(live(drafts[0].id));
  const result = await remove(drafts.slice(0,2), {current:password, remember:true});
  assert.equal(result.deleted, 2);
  assert.equal(result.until, Date.now()+600000);
  assert.equal((await remove(drafts.slice(2), { useWindow:true })).deleted,1);
  assert.ok(live(invoice.id));
  clock += 601000;
  assert.equal((await request('/api/admin/delete-window')).until, 0);
});

test('owner-only planning respects costs, historical losses and a dated like-unit reference', async () => {
  const values = { sector:'Software & IT', goal:'Improve margins', margin:20, prior:60000, spent:65000, losses:900, cost:40000,
    focus:'On-premise work', benchmarks:[{name:'Signal mapping', unit:'module', observed:new Date().toISOString().slice(0,10), provider:'Vendor A', amount:7700}] };
  const { owner } = await confirmSetting('/api/admin/owner', values);
  assert.equal(owner.historicalResult,-5900);
  assert.equal(owner.goal,50000);
  assert.equal(owner.projectedResult, owner.billed - 40000);
  assert.ok(!JSON.stringify(await request('/api/public/ratecard')).includes('Signal mapping'));
  const compare = (name, unit) => post('/api/admin/compare', { name, unit });
  assert.equal((await compare('Signal mapping','module')).low,7700);
  assert.ok((await compare('Signal mapping','hour')).reason);
  assert.ok((await compare('Meta API','setup')).reason);
  const api = require('../backend/src/business');
  const data = {name:'WhatsApp API', unit:'setup'};
  const sample = await api.compare(db.load(), db.getRateCard(), data, Date.parse('2026-12-18'));
  assert.equal(sample.low,10000);
  assert.equal(sample.high,15000);
  assert.ok((await api.compare(db.load(), db.getRateCard(), data, Date.parse('2027-05-01'))).reason.includes('90 days'));
});

test('specific service variant wins over a generic keyword, retains effort and uses a fixed base', async () => {
  const original = db.getRateCard();
  const service = { id:'sample_static',name:'Static dashboard', hours:{dev:4},category:'Business software', defaultQty:1,
    keywords:['static dashboard'], fixedPrice:9500, replaces:'admin_dashboard',reviewOnly:true };
  const changed = await put('/api/ratecard', { catalog:[...original.catalog,service] });
  const result = await post('/api/inquiries',{ ...customer, text:'I need a static dashboard' });
  assert.deepEqual(result.extraction.items.map(x=>x.id),['sample_static']);
  assert.equal(result.status,'needs_review');
  const amount = price({items:[{id:service.id,qty:2}],complexity:'high'},changed);
  assert.equal(amount.base,19000);
  assert.equal(amount.totalHours,8);
  const brief = await post('/api/inquiries',{ ...customer, text:'Static dashboard with Supabase and a Meta WhatsApp API setup', useAssistant:true });
  assert.equal(brief.status,'needs_review');
  assert.deepEqual(brief.extraction.items.map(x=>x.id).sort(),['sample_static','supabase']);
  assert.ok(brief.scopeChecks.some(message=>message.includes('missing API')));
  db.saveRateCard(original);
});

test('activity and eligible discard window use event dates, without erasing financial history', async () => {
  const { retain, activityPage } = require('../backend/src/operations');
  const { discarded } = require('../backend/src/archives');
  const old = new Date(Date.now()-31*86400000).toISOString();
  const copy = structuredClone(db.load());
  const size = copy.journal.length;
  copy.activity.push({ at:old,action:'old' });
  copy.quotes.push({ id:'discarded',status:'discarded',events:[{type:'discarded',at:old}] });
  assert.deepEqual(discarded(copy,Date.now()).map(q=>q.id),['discarded']);
  retain(copy);
  assert.ok(!copy.activity.some(r=>r.action==='old'));
  assert.equal(copy.journal.length,size);
  const activity = activityPage(copy,new URLSearchParams({ filter:'admin payment' }));
  assert.ok(activity.total && activity.rows.every(r=>r.at && r.started && r.outcome));
  assert.ok(!JSON.stringify(activity).includes(email));
});

test('scheduled encrypted folder archive is verified and not repeated before its due date', async () => {
  const policy = await confirmSetting('/api/admin/retention', { policy:'backup' });
  assert.equal(policy.archiveStatus.policy,'backup');
  const { execute } = require('../scripts/archive.cjs');
  const { readArchive } = await import('../frontend/js/backup.js');
  const phrase = random();
  Object.assign(process.env,{ QD_OFFLINE_FILE_STORE:'1', QD_ARCHIVE_PASSPHRASE:phrase, QD_ARCHIVE_TARGET:'folder', QD_ARCHIVE_DIR:scratch });
  const before = db.load().quotes.length;
  assert.equal((await execute()).applied,false);
  assert.equal((await execute({apply:true})).applied,true);
  assert.equal((await execute({apply:true})).applied,false);
  const files = fs.readdirSync(scratch).filter(file=>file.endsWith('.qdb'));
  assert.equal(files.length,1);
  const { records, summary } = await readArchive(new Blob([fs.readFileSync(path.join(scratch,files[0]))]),phrase);
  assert.equal(summary.quotes,before);
  assert.ok(summary.reconciled && summary.payments > 0);
  assert.ok(records.ownerProfile && !records.admin && !records.activity);
  assert.equal(db.load().quotes.length,before);
});

test('a late statement credit on a retired QR stays out of sales and cannot be posted on another invoice', async () => {
  advance();
  const q = await issued();
  const qr = await client(q, 'qr', { expectedPaid: 0 });
  clock = Math.max(clock, Date.parse(qr.expiresAt) + 1000);
  await action(q, 'verify-claim', { requestId:qr.id, approve:false });
  const before = (await request('/api/stats')).value;
  const entry = { requestId:qr.id, bankRef:'LATE-452', amount:'0.29', confirmed:true };
  await Promise.all([action(q, 'bank-extra', entry), action(q, 'bank-extra', entry)]);
  const held = q.duplicateCharges[0];
  assert.equal(held.amount, 0.29);
  assert.equal(q.duplicateCharges.length, 1);
  await assert.rejects(action(q, 'bank-extra', { ...entry, amount:'0.30' }), /already recorded/);
  await action(q, 'bank-return', { paymentId:held.paymentId, refundId:'LATE-RETURN', confirmed:true });
  assert.deepEqual((await request('/api/stats')).value, before);
  assert.ok(!q.paidAmount && !q.payments?.length);
  const other = await issued();
  for (const ref of ['late-452', 'LATE-RETURN']) {
    await assert.rejects(action(other, 'pay', { amount:1, mode:'UPI', ref }), /already recorded/);
  }
});

test('bank return history survives export; the archive detects a missing return even if sales totals still match', async () => {
  advance();
  const q = await issued();
  const qr = await client(q, 'qr', { expectedPaid:0 });
  await action(q, 'verify-claim', { requestId:qr.id, approve:true, bankRef:'EXPORT-1' });
  await action(q, 'bank-extra', { requestId:qr.id, amount:'21.41', bankRef:'EXPORT-2', confirmed:true });
  const paymentId = q.duplicateCharges[0].paymentId;
  await action(q, 'bank-return', { paymentId, refundId:'EXP-RETURN', confirmed:true });
  const { pack, readArchive } = await import('../frontend/js/backup.js');
  const snapshot = require('../backend/src/archives').snapshot();
  const phrase = random();
  const { records, summary } = await readArchive(await pack(snapshot, phrase), phrase);
  const item = records.quotes.find(row => row.id === q.id);
  assert.equal(summary.reconciled, true);
  assert.equal(item.payments.length, 1);
  assert.equal(item.duplicateCharges[0].amount, 21.41);
  assert.equal(item.duplicateCharges[0].refundId, 'EXP-RETURN');
  delete item.duplicateCharges[0].refundId;
  await assert.rejects(pack(records, phrase), /reconcile/);
  item.duplicateCharges = [];
  await assert.rejects(pack(records, phrase), /reconcile/);
});

test('a declined administrator edit logs an outcome without committing its proposed business changes', async () => {
  advance();
  const q = await issued();
  const original = structuredClone(q);
  const journal = structuredClone(db.load().journal);
  await assert.rejects(action(q,'pay',{ amount:q.pricing.total + 1, mode:'Cash' }), /more than the balance/);
  const activity = await request('/api/admin/activity?filter=' + q.number);
  const row = activity.rows.find(item => item.action === 'quote pay');
  assert.equal(row.outcome,'Not completed');
  assert.ok(row.at && row.started && row.actor.startsWith('Admin'));
  assert.ok(!JSON.stringify(row).includes(customer.email));
  assert.deepEqual(live(q.id), original);
  assert.deepEqual(db.load().journal, journal);
});

test('only explicit research of an unlisted service may spend one allowance; price range uses comparable citations only', async () => {
  advance();
  const reader = require('../backend/src/extractor');
  const compare = fields => post('/api/admin/compare', { name:'Telemetry mapping', unit:'module', research:true, ...fields });
  const cite = (host, content) => ({ type:'url_citation', url_citation:{ url:`https://${host}.example/pricing`, content } });
  evidence = [
    cite('studio', 'Telemetry mapping per module ₹12,000 + GST'),
    cite('www.studio', 'Telemetry mapping per module ₹6,000 + GST'),
    cite('provider', 'Telemetry mapping per module INR 15000 excluding GST'),
    cite('retainer', 'Telemetry mapping per module ₹200 per month plus GST'),
    cite('agency', 'Unrelated module project ₹5,000 plus GST'),
  ];
  assert.ok((await compare()).reason);
  process.env.QD_PRICE_SEARCH = 'openrouter';
  try {
    while (!reader.aiBudget().available) await reader.extract('Need a simple 2 page website');
    const initial = reader.aiBudget();
    const quotes = structuredClone(db.load().quotes);
    assert.equal((await compare({ research:false })).canResearch, true);
    assert.ok((await compare({ name:'web_pages' })).catalog);
    assert.match((await compare({ name:'Meta API' })).reason, /Which Meta product/);
    assert.equal(searches.length, 0);
    const result = await compare({ notes:'Unrelated customer details', email:customer.email });
    assert.equal(result.researched, true);
    assert.deepEqual([result.low, result.high, result.matches.length], [12000,15000,2]);
    assert.deepEqual(result.matches.map(m => m.provider), ['studio.example','provider.example']);
    const [requestBody] = searches;
    assert.deepEqual(JSON.parse(requestBody.messages[1].content), { service:'Telemetry mapping', unit:'module', market:'India' });
    assert.equal(requestBody.tools[0].parameters.max_uses, 1);
    assert.ok(!JSON.stringify(requestBody).includes(customer.email));
    assert.equal(reader.aiBudget().attempts, initial.attempts + 1);
    assert.match((await compare()).reason, /allowance/);
    assert.equal(searches.length, 1);
    assert.deepEqual(db.load().quotes, quotes);
  } finally {
    delete process.env.QD_PRICE_SEARCH;
  }
});

test('missing, mixed-unit and single-vendor search excerpts cannot generate a market range', async () => {
  advance();
  const reader = require('../backend/src/extractor');
  process.env.QD_PRICE_SEARCH = 'openrouter';
  try {
    while (!reader.aiBudget().available) await reader.extract('Need a simple 2 page website');
    evidence = ['Rate audit per hour ₹2,400 + GST', 'Rate audit per hour ₹2,000–3,000 before GST',
      'Rate audit per day ₹25,000 + GST', '', 'Rate audit per hour ₹300 including tax'].map((content, index) => ({
      type:'url_citation', url_citation:{ url:`https://vendor${index}.example/prices`, content },
    }));
    const result = await post('/api/admin/compare', { name:'Rate audit', unit:'hour', research:true });
    assert.match(result.reason, /Fewer than two/);
    assert.ok(!result.low && !result.high && !result.matches);
  } finally {
    delete process.env.QD_PRICE_SEARCH;
  }
});

test('custom-only quote: unit price and quantity match preview, draft, invoice and approved copy', async () => {
  const original = db.getRateCard().catalog.length;
  const options = {
    mode: 'catalog', items: [],
    custom: [{ id: 'custom_item1', description: 'Colour proof', unit: 'sheet', qty: 3, unitPrice: 450 }],
    adjustment: { kind: 'fixed', value: 100 },
  };
  const preview = await post('/api/price', options);
  assert.equal(preview.base, 1350);
  assert.equal(preview.discount, 100);
  const draft = await quote({ ...options, autoSend: true, complexity: 'medium' });
  assert.equal(draft.status, 'needs_review');
  assert.equal(draft.pricing.total, preview.total);
  assert.equal(draft.pricing.lines[0].rate, 450);
  assert.equal(draft.pricing.lines[0].qty, 3);
  const edited = await put(`/api/quotes/${draft.id}`, { custom: draft.extraction.custom, adjustment: { kind:'percent', value:10 } });
  assert.equal(edited.pricing.base, 1350);
  assert.equal(edited.pricing.discount, Math.round((edited.pricing.base + edited.pricing.contingency) / 10));
  const sent = await action(edited, 'approve');
  const invoice = await action(sent, 'accept');
  assert.ok(invoice.invoiceNumber);
  assert.equal(invoice.pricing.total, edited.pricing.total);
  const copy = await action(invoice, 'copy', { name:'Another customer', confirmCustom:true });
  assert.equal(copy.pricing.lines[0].qty, 3);
  assert.equal(copy.pricing.lines[0].unit, 'sheet');
  assert.equal(copy.pricing.base, 1350);
  assert.equal(copy.pricing.discount, 0);
  assert.equal(db.getRateCard().catalog.length, original);
});

test('one-quote price edits do not change the current rate or the next client’s rate', async () => {
  const items = [{ id: 'web_pages', qty: 2 }];
  const priced = { mode: 'catalog', items: [{ ...items[0], unitPrice:3400 }], complexity:'medium' };
  const original = await post('/api/price', { items });
  const preview = await post('/api/price', priced);
  assert.equal(preview.base, 6800);
  const draft = await quote({ ...priced, autoSend:true });
  assert.equal(draft.status, 'needs_review');
  assert.equal(draft.pricing.base, preview.base);
  const copy = await action(draft, 'copy', { name:'Fresh order' });
  assert.equal(copy.pricing.base, original.base);
  assert.equal((await post('/api/price', { items })).base, original.base);
  await assert.rejects(post('/api/price', { custom:[{description:'Artwork', qty:0, unitPrice:40}] }), /quantity/);
  await assert.rejects(post('/api/price', { custom:[{description:'Artwork', qty:2, unitPrice:-3}] }), /positive/);
});

test('optional save appends an approved fixed fee without replacing other catalog prices', async () => {
  const initial = structuredClone(db.getRateCard());
  try {
    const addItem = { name:'Colour proof', category:'Print', unit:'sheet', fixedPrice:450, hours:{dev:1} };
    const updated = await put('/api/ratecard', { addItem });
    const service = updated.catalog.at(-1);
    assert.deepEqual(updated.catalog.slice(0,-1), initial.catalog);
    assert.equal(service.fixedPrice, 450);
    assert.equal(service.reviewOnly, true);
    const preview = await post('/api/price', { items:[{id:service.id,qty:4}], complexity:'high' });
    assert.equal(preview.base, 1800);
    await assert.rejects(put('/api/ratecard', {addItem}), /in the catalog/);
  } finally {
    db.saveRateCard(initial);
  }
});

test('owner setup: custom website fee, recipient billing fields and a single overview read', async () => {
  const original = structuredClone(db.getRateCard());
  try {
    const addItem = { name:'5-page brochure package', fixedPrice:12345, unit:'project', hours:{dev:5},
      category:'Web & mobile', keywords:['static brochure'], replaces:'web_pages', scopeNote:'No domain included.' };
    const saved = await put('/api/ratecard', {addItem});
    const service = saved.catalog.at(-1);
    assert.equal(service.quickPick, true);
    assert.equal(service.reviewOnly, true);
    const known = await post('/api/inquiries', { ...customer, text:'Need a static brochure website', autoSend:false });
    assert.deepEqual(known.extraction.items.map(item => item.id), [service.id]);
    const both = await post('/api/inquiries', { ...customer, text:'Static brochure website and separate brochure for print', autoSend:false });
    assert.ok(both.extraction.items.some(i => i.id === 'print_layout'));
    const draft = await quote({ items:[{id:service.id,qty:1}], buyerGstin:'27abcde1234f1z5', billingAddress:'Pune, 411001' });
    assert.equal(draft.client.buyerGstin,'27ABCDE1234F1Z5');
    assert.equal(draft.pricing.base,12345);
    const bill = await action(await action(draft,'approve'),'accept');
    const print = require('../backend/src/invoice').render(bill);
    assert.match(print,/27ABCDE1234F1Z5/);
    assert.match(print,/Pune, 411001/);
    const copy = await action(bill,'copy',{name:'Other buyer'});
    assert.ok(!copy.client.buyerGstin && !copy.client.billingAddress);
    const overview = await request('/api/quotes?view=overview');
    assert.equal(overview.stats.total, overview.quotes.length);
    assert.equal(overview.setup.priced,true);
    assert.equal(overview.setup.security, undefined);
    assert.equal(overview.setup.owner.profile, !!db.load().settings.ownerProfile);
  } finally {
    db.saveRateCard(original);
  }
});

test('Daily and weekly verification dates never shorten the discarded-draft window', () => {
  const {status, discarded} = require('../backend/src/archives');
  const day = 86400000;
  const now = Date.now();
  const testStore = {quotes:[{status:'discarded', events:[{type:'discarded', at:new Date(now - 20*day).toISOString()}]}],
    settings:{},archiveRun:{at:new Date(now).toISOString()}};
  for (const [policy, days] of [['daily',1],['weekly',7],['backup',30],['prune',30]]) {
    testStore.settings.archivePolicy=policy;
    assert.equal(status(testStore,now + days*day - 1).due,false);
    assert.equal(status(testStore,now + days*day).due,true);
    assert.equal(status(testStore,now).days,days);
    assert.equal(discarded(testStore,now).length,0);
  }
  testStore.settings.archivePolicy='manual';
  assert.equal(status(testStore,now + 80*day).due,false);
  assert.equal(status(testStore,now).next,null);
});

test('a known service and standard reminder use no AI allowance even when enabled', async () => {
  const engine = require('../backend/src/extractor');
  while (!engine.aiBudget().available) await engine.extract('Need a simple 2 page website');
  const count = engine.aiBudget().attempts;
  const doc = await issued();
  const reminder = await action(doc,'reminder-draft',{useAssistant:true});
  assert.equal(reminder.ai,false);
  const match = await engine.extract('Need a simple 2 page website', {allowAi:true});
  assert.notEqual(match.source,'ai');
  assert.equal(engine.aiBudget().attempts,count);
});

test('remote archive worker checks the exact encrypted object and does not mark a failed read-back as complete', async t => {
  const { execute } = require('../scripts/archive.cjs');
  const store = db.load();
  store.settings.archivePolicy = 'backup';
  delete store.archiveRun;
  db.save();
  Object.assign(process.env, { QD_ARCHIVE_PASSPHRASE:random(), QD_OFFLINE_FILE_STORE:'1',
    QD_ARCHIVE_TARGET:'remote', QD_ARCHIVE_REMOTE:'fixture', QD_RCLONE_PATH:path.join(scratch, 'rclone') });
  const actions = [];
  let saved, lastObject, corrupt = true;
  t.mock.method(require('node:child_process'), 'spawnSync', (bin, args, options) => {
    const [op, object] = args;
    actions.push(op);
    assert.equal(bin, process.env.QD_RCLONE_PATH);
    assert.equal(options.shell, false);
    assert.ok(!options.env.QD_ARCHIVE_PASSPHRASE && !options.env.ADMIN_PASSWORD);
    assert.match(object, /^fixture:QuoteDesk\/quotedesk-[\da-f-]+\.qdb$/);
    if (op === 'rcat') {
      lastObject = object;
      saved = Buffer.from(options.input);
      assert.equal(saved.subarray(0,7).toString(), 'QDESK01');
      assert.ok(!saved.includes(customer.email));
      return { status:0 };
    }
    assert.equal(op, 'cat');
    assert.equal(object, lastObject);
    return { status:0, stdout:corrupt ? saved.subarray(1) : saved };
  });
  assert.equal((await execute()).applied, false);
  assert.deepEqual(actions, []);
  await assert.rejects(execute({apply:true}), /read-back/);
  assert.ok(!db.load().archiveRun);
  corrupt = false;
  assert.equal((await execute({apply:true})).applied, true);
  assert.equal((await execute({apply:true})).applied, false);
  assert.deepEqual(actions, ['rcat','cat','rcat','cat']);
  assert.equal(db.load().archiveRun.removed, 0);
});


test('four viewers share one QR: refresh is read only, one receipt and three credits under review', async () => {
  advance();
  const invoice = await issued();
  const all = await Promise.all(Array.from({ length: 4 }, () => client(invoice, 'qr', { expectedPaid: 0 })));
  const first = all[0];
  for (const row of all) {
    assert.equal(row.upi, first.upi);
    assert.equal(row.ref, first.ref);
    assert.equal(row.expiresAt, first.expiresAt);
  }
  const target = new URL(first.upi);
  assert.equal(target.searchParams.get('cu'), 'INR');
  assert.equal(target.searchParams.get('am'), first.amount.toFixed(2));
  assert.equal(target.searchParams.get('pa'), first.upiId);
  assert.equal(target.searchParams.get('tr'), first.ref);
  const snapshot = () => {
    const { quotes, journal, counters } = db.load();
    return JSON.stringify({ quotes, journal, counters });
  };
  const before = snapshot();
  const publicPath = `/api/public/pay/${invoice.id}`;
  const link = `${publicPath}?t=${invoice.token}`;
  for (const count of [1,2]) {
    const doc = await request(link, 'GET', undefined, true);
    assert.ok(doc.includes(first.ref));
    const owner = await request(`/api/quotes/${invoice.id}?view=active-qr&request=${first.id}`);
    assert.equal(owner.qr.upi, first.upi);
    const status = await request(`${publicPath}/status?t=${invoice.token}&r=${first.id}`, 'GET', undefined, true);
    assert.equal(status.request.status, 'open');
    await request('/api/quotes?view=overview');
    await request('/api/admin/activity?view=transactions');
    assert.equal(snapshot(), before, 'read ' + count + ' must not modify business records');
  }
  const when = Date.parse(invoice.payRequests[0].createdAt);
  const entries = [4, 2, 3, 1].map(n => credit(first, 'FOUR-' + n, when + n));
  assert.deepEqual(await bank(first, entries), { booked: 1, review: 3, repeated: 0 });
  assert.equal((await bank(first, entries)).repeated, 4);
  assert.equal(invoice.paidAmount, first.amount);
  assert.equal(invoice.payments[0].ref, 'FOUR-1');
  const records = await request('/api/admin/activity?view=transactions&filter=' + invoice.invoiceNumber);
  assert.equal(records.rows.filter(r => r.event === 'payment-recorded').length, 1);
  assert.equal(records.rows.filter(r => r.event === 'credit-review').length, 3);
  assert.equal(records.rows.filter(r => r.event === 'invoice-issued').length, 1);
  assert.ok(records.rows.every(row => row.invoice === invoice.invoiceNumber));
});

test('all recorded finance events remain searchable across pages, including earlier unjournalled receipts', () => {
  const { transactionPage } = require('../backend/src/ledger');
  const q = { id: 'earlier', number: 'QT-OLD', pricing: { total: 100 }, invoiceNumber: 'INV-OLD',
    acceptedAt: '2026-06-01', payments: [{ id: 'legacy-credit', at: '2026-06-02', amount: 75 }] };
  const journal = Array.from({ length: 87 }, (_, index) => ({
    at: '2026-06-04', sequence: index + 1, event: 'payment-recorded', amount: 5, actor: 'bank',
    invoice: 'INV-' + index, quoteId: 'q-' + index, paymentId: 'p-' + index,
  }));
  const store = { quotes: [q], journal };
  const rows = [1,2,3].flatMap(page => transactionPage(store, new URLSearchParams({ page })).rows);
  assert.equal(rows.length, 89);
  assert.equal(rows[0].sequence, 87);
  assert.equal(rows.at(-1).invoice, 'INV-OLD');
  assert.equal(transactionPage(store, new URLSearchParams({ filter: 'QT-OLD' })).total, 2);
  assert.equal(journal.length, 87);
});

test('bulk discard and review restore are reversible with no password prompt and protect financial records', async () => {
  advance();
  const a = await quote({ name: 'Unsent A' });
  const b = await quote({ name: 'Unsent B' });
  const invoice = await issued();
  const update = (mode, items) => post('/api/admin/delete-quotes', {
    mode, records: items.map(({id, number, status, pricing}) => ({ id, number, status, total: pricing.total })),
  });
  await assert.rejects(update('discard', [a, invoice]), /Keep sent/);
  assert.equal(live(a.id).status, a.status);
  assert.equal((await update('discard', [a,b])).changed, 2);
  const moved = [live(a.id), live(b.id)];
  assert.ok(moved.every(q => q.status === 'discarded'));
  assert.equal((await update('restore', moved)).changed, 2);
  assert.ok([a,b].every(q => live(q.id).status === 'needs_review'));
  assert.equal(live(invoice.id).invoiceNumber, invoice.invoiceNumber);
});

test('workspace rules distinguish drafts, own records and invoices for each approved staff member', async () => {
  const sec = require('../backend/src/security');
  const members = ['writer@fixture.invalid', 'finance@fixture.invalid'];
  const profiles = [
    { email: members[0], scope: 'own', canDraft: true, canSeeInvoices: false },
    { email: members[1], scope: 'own', canDraft: false, canSeeInvoices: true },
  ];
  const result = await confirmSetting('/api/admin/google-members', { members, profiles }, 'PUT');
  const [writer, finance] = result.google.profiles;
  assert.equal(writer.canDraft, true);
  assert.equal(finance.canDraft, false);
  assert.equal(sec.canRead(writer, { staffId: writer.id }), true);
  assert.equal(sec.canRead(writer, { staffId: finance.id }), false);
  assert.equal(sec.canRead(writer, { staffId: writer.id, invoiceNumber: 'INV-1' }), false);
  assert.equal(sec.canRead(finance, { staffId: writer.id, invoiceNumber: 'INV-1' }), false);
  assert.equal(sec.canRead(finance, { staffId: finance.id, invoiceNumber: 'INV-2' }), true);
  assert.equal(sec.canRead({ ...finance, scope: 'workspace' }, { staffId: writer.id }), false);
  assert.equal(result.devices.filter(row => row.current).length, 1);
  assert.ok(result.notices.some(row => row.text.includes('workspace access list')));
});

test('owner address follows Google and a verified password change stays in Admin', async () => {
  await assert.rejects(post('/api/admin/email', { next: 'retired@fixture.invalid' }), { status: 404 });
  assert.equal((await request('/api/admin/settings')).security.email, email);
  assert.equal((await confirmSetting('/api/admin/password', { next: random() + 'Z9' })).ok, true);
  const changes = (await request('/api/admin/settings')).notices.map(row => row.text);
  assert.ok(!changes.includes('Admin sign-in email changed'));
  assert.ok(changes.includes('Password changed'));
});
