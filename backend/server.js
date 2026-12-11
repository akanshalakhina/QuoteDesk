// Zero-dependency HTTP server (Node 18+). AI reader: OPENROUTER_API_KEY (free models), or `npm i @anthropic-ai/sdk` + ANTHROPIC_API_KEY.
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const db = require('./src/db');
const { extract, learn, forget, aiAvailable, MODEL, askJson, briefNotes } = require('./src/extractor');
const { adminText } = require('./src/safetext');
const { price } = require('./src/pricing');
const templates = require('./src/templates');
const invoice = require('./src/invoice');
const intake = require('./src/intake');
const sec = require('./src/security');
const accounts = require('./src/accounts');
const pay = require('./src/payments');
const { checkEmail, suppress } = require('./src/emailcheck');

const PORT = process.env.PORT || 4000;
const FRONTEND = path.join(__dirname, '..', 'frontend');
const SLA_MIN = 60;
const ALERT_MIN = 40;    // ping the owner
const ESCALATE_MIN = 55; // escalate to team lead

// Every response first saves pending changes and frees the write lock (db.settle): a serverless
// host may pause the process once the response is sent, so nothing is left for afterwards.
const SECURE = { 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'Permissions-Policy': 'camera=(), microphone=(), geolocation=()' };
const json = async (res, code, body) => { await db.settle(); res.writeHead(code, { ...SECURE, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
// Server-made pages: only our own inline scripts run (each gets this response's nonce); all client data is escaped
const html = async (res, code, body) => {
  await db.settle();
  const nonce = crypto.randomBytes(12).toString('base64');
  res.writeHead(code, { ...SECURE, 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
    'Content-Security-Policy': `default-src 'self'; script-src 'nonce-${nonce}'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: https:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'` });
  res.end(body.replace(/<script>/g, `<script nonce="${nonce}">`));
};
// Public address of this app, used in the links inside client emails
// Request headers describe a caller, not a trusted destination for bearer links.
function baseUrl() {
  const deployment = process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL;
  const configured = process.env.PUBLIC_URL || (deployment ? `https://${deployment}` : '');
  if (!configured && process.env.VERCEL) throw new Error('No trusted deployment origin');
  const u = new URL(configured || `http://localhost:${PORT}`);
  const local = !process.env.VERCEL && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if ((u.protocol !== 'https:' && !(local && u.protocol === 'http:')) || u.username || u.password || u.pathname !== '/' || u.search || u.hash) {
    throw new Error('Invalid canonical origin');
  }
  return u.origin;
}
const tokenOf = (q) => (q.token ||= crypto.randomBytes(16).toString('hex'));
const clientLinks = (q, base) => ({
  accept: `${base}/api/public/accept/${q.id}?t=${tokenOf(q)}`,
  view: `${base}/api/public/doc/${q.id}?t=${tokenOf(q)}`,
  pay: `${base}/api/public/pay/${q.id}?t=${tokenOf(q)}`,
});
// Count bytes before decoding so split UTF-8 characters remain intact for signatures.
function readBytes(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    req.on('error', () => reject(Object.assign(new Error('Request interrupted'), { code: 400 })));
    req.on('aborted', () => reject(Object.assign(new Error('Request interrupted'), { code: 400 })));
    req.on('data', chunk => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += buf.length;
      if (bytes > limit) {
        chunks.length = 0;
        reject(Object.assign(new Error('Request too large'), { code: 413 }));
      } else chunks.push(buf);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}
const bad = (msg) => Object.assign(new Error(msg), { code: 400 });
// The least an address must look like before it is stored, even when the full check fails:
// one @, a dot in the domain, and no spaces, quotes or angle brackets.
const PLAIN_EMAIL = /^[^\s@<>"'`(),;:\\[\]]{1,64}@[^\s@<>"'`(),;:\\[\]]{1,253}\.[^\s@<>"'`(),;:\\[\]]{2,}$/;
async function readBody(req) {
  const raw = await readBytes(req, 1000000);
  let body;
  try { body = JSON.parse(raw || '{}'); } catch { throw bad('Invalid JSON body'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad('Expected a JSON object');
  return sec.sanitize(body);
}
const readRaw = req => readBytes(req, 2000000);
// Our own sender address, so a bounce or auto-reply to our emails is never quoted
const OWN_FROM = (String(process.env.EMAIL_FROM || '').match(/<([^>]+)>/)?.[1] || process.env.EMAIL_FROM || 'onboarding@resend.dev').toLowerCase();
const findQuote = (id) => db.load().quotes.find((q) => q.id === id);
const now = () => new Date().toISOString();
const log = (q, type, text) => { (q.events ||= []).push({ at: now(), type, text }); };
const reprice = (q) => { q.pricing = price({ items: q.extraction.items, custom: q.extraction.custom || [], complexity: q.extraction.complexity, urgency: q.extraction.urgency, returning: q.client.returning }, db.getRateCard()); };
const LANE = { 'cache-exact': 'exact cache', 'cache-similar': 'similar past quote', rules: 'keyword rules', 'rules-lowconf': 'keyword rules (low confidence)', ai: 'AI', catalog: 'catalog selection' };

// Standard = registered catalog picks or a repeat of a past quote. Dynamic = scope read from a free-text message.
const kindOf = (src) => (src === 'catalog' || src === 'cache-exact' || src === 'cache-similar' ? 'standard' : 'dynamic');

// A high-value enquiry stays editable and reviewable; archiving is not deletion.
// This ceiling also protects deployments with an older, higher saved rate-card limit.
const HIGH_VALUE_CEILING = 200000;
const aboveCeiling = q => q.pricing.total > HIGH_VALUE_CEILING;
const archiveReason = 'Above ₹2,00,000: held in Archive for manual approval';
const reviewBucket = q => ['needs_review', 'ready'].includes(q.status)
  ? (aboveCeiling(q) ? 'archive' : 'review') : null;

function decide(q, rc) {
  if (aboveCeiling(q)) return { status: 'needs_review', reason: archiveReason };
  const lowConf = q.extraction.confidence < rc.autoSend.minConfidence || q.extraction.source === 'rules-lowconf';
  const big = q.pricing.total > rc.autoSend.maxTotal;
  const empty = !q.pricing.lines.some((l) => !l.overhead);
  if (empty) return { status: 'needs_review', reason: 'No catalog items found in the message' };
  if (lowConf) return { status: 'needs_review', reason: `Confidence ${Math.round(q.extraction.confidence * 100)}% is below the ${Math.round(rc.autoSend.minConfidence * 100)}% auto-send bar` };
  const missing = (q.extraction.unmatched || []).filter(Boolean);
  if (missing.length) return { status: 'needs_review', reason: `Not in the rate card yet, price it by hand: ${missing.slice(0, 3).join(', ')}` };
  if (big) return { status: 'needs_review', reason: `Total is above the ₹${rc.autoSend.maxTotal.toLocaleString('en-IN')} auto-send limit` };
  if (!q.client.email) return { status: 'needs_review', reason: 'Client email is missing' };
  return { status: 'ready', reason: 'Confident match within limits' };
}

async function sendQuote(q, by, base) {
  if (by === 'auto' && aboveCeiling(q)) throw bad(archiveReason);
  const chk = await checkEmail(q.client.email);
  if (!chk.ok) throw bad(chk.reason);
  if (!q.sentAt) q.terms = pay.currentTerms(db.getRateCard()); // the terms the client is shown are the terms that apply
  q.sendCount = (q.sendCount || 0) + 1;
  q.delivery = await invoice.sendQuoteEmail(q, clientLinks(q, base));
  q.status = 'sent';
  q.sentAt = now();
  q.sentBy = by;
  q.minutesToSend = +((new Date(q.sentAt) - new Date(q.createdAt)) / 60000).toFixed(2);
  log(q, 'sent', by === 'auto' ? `Sent automatically to ${q.client.email}` : `Approved and sent to ${q.client.email}`);
}

function validItems(items, rc) {
  if (!Array.isArray(items)) return [];
  const ids = new Set(rc.catalog.map((c) => c.id));
  return items.filter((i) => ids.has(i.id)).map((i) => ({ id: i.id, qty: Math.max(0, Math.round(Number(i.qty) || 0)) })).filter((i) => i.qty > 0);
}

async function createQuote(body, base, accountKey = null) {
  const t0 = Date.now();
  const rc = db.getRateCard();
  const name = sec.cleanLine(body.name, 80);
  const email = String(body.email || '').trim().toLowerCase().slice(0, 254);
  if (!name) throw bad('Client name is required');
  const mailCheck = email ? await checkEmail(email) : null;
  // The client typed it on our public form: tell them now, so they can fix a typo before we try to send
  if (mailCheck && !mailCheck.ok && (body.strictEmail || !PLAIN_EMAIL.test(email))) throw bad(mailCheck.reason);

  let extraction;
  let text = sec.cleanText(body.text);
  if (body.mode === 'catalog') {
    const items = validItems(body.items, rc);
    if (!items.length) throw bad('Pick at least one catalog item');
    extraction = { items, complexity: ['low', 'medium', 'high'].includes(body.complexity) ? body.complexity : 'medium', urgency: body.urgency === 'rush' ? 'rush' : 'normal', confidence: 1, summary: '', unmatched: [], source: 'catalog' };
    if (!text) text = items.map((i) => `${i.qty} × ${rc.catalog.find((c) => c.id === i.id).name}`).join(', ');
  } else {
    if (text.length < 10) throw bad('Describe the requirement in at least one sentence');
    extraction = await extract(text);
  }

  const q = {
    id: crypto.randomBytes(6).toString('hex'),
    number: db.nextQuoteNumber(),
    ...(accountKey ? { accountKey } : {}),
    createdAt: now(),
    client: { name, email, company: sec.cleanLine(body.company, 120), returning: !!body.returning },
    source: ['form', 'call', 'email', 'whatsapp', 'manual'].includes(body.source) ? body.source : 'form',
    mode: body.mode === 'catalog' ? 'catalog' : 'message',
    kind: kindOf(extraction.source),
    text,
    extraction,
    terms: pay.currentTerms(rc),
    events: [],
    processingMs: 0,
  };
  reprice(q);
  log(q, 'received', `Inquiry received from ${q.client.name} via ${({ form: 'website form', call: 'call notes', email: 'email', whatsapp: 'WhatsApp', manual: 'manual entry' })[q.source] || q.source}`);
  log(q, 'priced', `Scope read by ${LANE[extraction.source] || extraction.source}, priced at ₹${q.pricing.total.toLocaleString('en-IN')}`);
  const d = mailCheck && !mailCheck.ok ? { status: 'needs_review', reason: `Email check failed: ${mailCheck.reason}` } : decide(q, rc);
  q.status = d.status; q.reason = d.reason;
  if (d.status === 'ready' && body.autoSend !== false) {
    try {
      await sendQuote(q, 'auto', base);
      learn(q.text, q.extraction.items, q.extraction.complexity, q.extraction.urgency);
    } catch (e) {
      q.status = 'needs_review'; q.reason = e.message;
      log(q, 'held', `Held for review: ${e.message}`);
    }
  } else if (d.status === 'needs_review') {
    log(q, 'held', `Held for review: ${d.reason}`);
  }
  q.processingMs = Date.now() - t0;
  db.load().quotes.unshift(q);
  db.save();
  return q;
}

// SLA stage for quotes that have not been sent yet
function slaOf(q) {
  if (q.sentAt) return { stage: q.minutesToSend <= SLA_MIN ? 'met' : 'missed', minutes: q.minutesToSend };
  if (!['needs_review', 'ready'].includes(q.status)) return { stage: 'closed' };
  const mins = (Date.now() - new Date(q.createdAt).getTime()) / 60000;
  const stage = mins >= SLA_MIN ? 'overdue' : mins >= ESCALATE_MIN ? 'escalated' : mins >= ALERT_MIN ? 'alert' : 'on_track';
  return { stage, minutes: +mins.toFixed(1), left: +(SLA_MIN - mins).toFixed(1) };
}
const withSla = (q) => {
  pay.refresh(q);
  const out = { ...q, reviewBucket: reviewBucket(q), kind: q.kind || kindOf(q.extraction.source), sla: slaOf(q) };
  delete out.token; // the client link token stays on the server
  if (q.invoiceNumber) { out.schedule = pay.schedule(q); out.balance = pay.balanceOf(q); out.toVerify = (q.payRequests || []).filter((r) => r.status === 'claimed'); }
  return out;
};

function stats() {
  const s = db.load();
  const qs = s.quotes;
  const live = qs.filter((q) => q.status !== 'discarded');
  const by = (src) => live.filter((q) => q.extraction.source === src).length;
  const sent = qs.filter((q) => q.sentAt);
  const open = qs.filter((q) => ['needs_review', 'ready'].includes(q.status));
  const sum = (list) => list.reduce((a, q) => a + q.pricing.total, 0);
  const accepted = qs.filter((q) => q.acceptedAt);
  return {
    total: qs.length,
    sent: sent.length,
    pending: open.length,
    atRisk: open.filter((q) => ['alert', 'escalated', 'overdue'].includes(slaOf(q).stage)).length,
    avgMinutesToSend: sent.length ? +(sent.reduce((a, q) => a + q.minutesToSend, 0) / sent.length).toFixed(2) : null,
    withinSla: sent.filter((q) => q.minutesToSend <= SLA_MIN).length,
    byStatus: Object.fromEntries(['needs_review', 'ready', 'sent', 'accepted', 'paid', 'discarded'].map((k) => [k, qs.filter((q) => q.status === k).length])),
    byKind: { standard: qs.filter((q) => (q.kind || kindOf(q.extraction.source)) === 'standard').length, dynamic: qs.filter((q) => (q.kind || kindOf(q.extraction.source)) === 'dynamic').length },
    value: { quoted: sum(qs.filter((q) => q.status !== 'discarded')), accepted: sum(accepted), paid: qs.reduce((a, q) => a + (q.paidAmount || 0), 0), pending: accepted.reduce((a, q) => a + Math.max(0, q.pricing.total - (q.paidAmount || 0)), 0) },
    payments: { pendingInvoices: accepted.filter((q) => q.pricing.total > (q.paidAmount || 0)).length, toVerify: qs.reduce((a, q) => a + (q.payRequests || []).filter((r) => r.status === 'claimed').length, 0), gateway: pay.gateway(), upiSet: !!pay.settings().upiId },
    sources: { catalog: by('catalog'), cacheExact: by('cache-exact'), cacheSimilar: by('cache-similar'), rules: by('rules') + by('rules-lowconf'), ai: by('ai') },
    aiUsage: s.aiUsage,
    cacheEntries: s.cache.length,
    aiEnabled: aiAvailable(),
    email: invoice.emailMode,
    inbound: !!process.env.RESEND_WEBHOOK_SECRET,
    storage: db.storage,
    model: MODEL,
    slaMinutes: SLA_MIN, alertMinutes: ALERT_MIN, escalateMinutes: ESCALATE_MIN,
  };
}

function updateRateCard(body) {
  const rc = db.getRateCard();
  // Every number has a sensible ceiling, so a typo cannot turn into a crore-rupee quotation.
  const num = (v, name, max = 1e7) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) throw bad(`${name} must be a positive number`);
    if (n > max) throw bad(`${name} must be at most ${max.toLocaleString('en-IN')}`);
    return n;
  };
  if (body.rates) for (const [k, v] of Object.entries(body.rates)) if (k in rc.rates) rc.rates[k] = num(v, `Rate for ${k}`, 100000);
  if (body.overheads) for (const [k, v] of Object.entries(body.overheads)) if (k in rc.overheads) rc.overheads[k] = num(v, k, 100);
  if (body.gstPercent != null) rc.gstPercent = num(body.gstPercent, 'GST', 100);
  if (body.autoSend) {
    if (body.autoSend.minConfidence != null) { const c = num(body.autoSend.minConfidence, 'Confidence'); if (c > 1) throw bad('Confidence must be between 0 and 1'); rc.autoSend.minConfidence = c; }
    if (body.autoSend.maxTotal != null) rc.autoSend.maxTotal = num(body.autoSend.maxTotal, 'Auto-send limit', 1e9);
  }
  if (body.terms) rc.terms = pay.validateTerms(body.terms);
  if (body.team) {
    const people = num(body.team.people ?? rc.team.people, 'Team size', 200);
    const hoursPerDay = num(body.team.hoursPerDay ?? rc.team.hoursPerDay, 'Working hours per day', 16);
    if (!Number.isInteger(people) || people < 1) throw bad('Team size must be a whole number of people');
    if (hoursPerDay < 1) throw bad('Working hours per day must be at least 1');
    rc.team = { ...rc.team, people, hoursPerDay };
  }
  if (body.catalog) {
    if (!Array.isArray(body.catalog) || !body.catalog.length) throw bad('The catalog needs at least one item');
    if (body.catalog.length > 200) throw bad('The catalog can hold up to 200 items');
    const seen = new Set();
    rc.catalog = body.catalog.map((c) => {
      const name = sec.cleanLine(c.name, 80);
      if (!name) throw bad('Every catalog item needs a name');
      let id = String(c.id || name).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || 'item';
      while (seen.has(id)) id += '_2';
      seen.add(id);
      const hours = {};
      for (const role of ['dev', 'design']) { const h = num(c.hours?.[role] ?? 0, `${name} ${role} hours`, 10000); if (h > 0) hours[role] = h; }
      if (!Object.keys(hours).length) throw bad(`${name} needs some dev or design hours`);
      const keywords = (Array.isArray(c.keywords) ? c.keywords : String(c.keywords || '').split(',')).map((k) => sec.cleanLine(k, 40).toLowerCase()).filter(Boolean).slice(0, 40);
      return { id, name, unit: sec.cleanLine(c.unit, 30) || 'unit', defaultQty: Math.max(1, Math.round(num(c.defaultQty ?? 1, 'Default quantity', 1000))), hours, keywords };
    });
  }
  db.saveRateCard(rc);
  return rc;
}

// Client accepted (from the email link, or the team marked it): raise the tax invoice and email it
async function acceptQuote(q, by, base) {
  q.status = 'accepted';
  q.acceptedAt = now();
  q.acceptedBy = by;
  q.invoiceNumber = db.nextInvoiceNumber();
  log(q, 'accepted', by === 'client' ? `Client accepted from the email. Tax invoice ${q.invoiceNumber} created` : `Marked accepted. Tax invoice ${q.invoiceNumber} created`);
  await emailInvoice(q, base);
  db.save();
}
async function emailInvoice(q, base) {
  try {
    const check = await checkEmail(q.client.email);
    if (!check.ok) throw bad(check.reason);
    q.invoiceDelivery = await invoice.sendInvoiceEmail(q, clientLinks(q, base));
    log(q, 'sent', `Tax invoice ${q.invoiceNumber} emailed to ${q.client.email}`);
  } catch (e) {
    q.invoiceDelivery = { error: e.message, at: now() };
    log(q, 'held', `Tax invoice not emailed: ${e.message}`);
  }
}

async function quoteAction(q, action, req, base) {
  if (action === 'approve') {
    if (!['needs_review', 'ready'].includes(q.status)) throw bad('Only drafts can be sent');
    if (!q.client.email) throw bad('Add the client email before sending');
    if (!q.pricing.lines.some((l) => !l.overhead)) throw bad('Add at least one item before sending');
    await sendQuote(q, 'reviewer', base);
    if (!q.extraction.custom?.length && !q.extraction.unmatched?.length) {
      learn(q.text, q.extraction.items, q.extraction.complexity, q.extraction.urgency);
    } // A catalogue-only cache entry must never represent a manually priced exception.
  } else if (action === 'accept') {
    if (q.status !== 'sent') throw bad('Only a sent quotation can be accepted');
    await acceptQuote(q, 'team', base);
  } else if (action === 'resend-invoice') {
    if (!q.invoiceNumber) throw bad('This quote has no tax invoice yet');
    await emailInvoice(q, base);
  } else if (action === 'pay') { // manual entry: UPI, bank transfer, cash, cheque, card
    if (!['accepted', 'sent'].includes(q.status)) throw bad('Record payment on a sent or accepted quote');
    const b = await readBody(req);
    const amount = Math.round(Number(b.amount));
    if (!Number.isFinite(amount) || amount <= 0) throw bad('Enter the amount received');
    if (amount > pay.balanceOf(q)) throw bad(`That is more than the balance due of ₹${pay.balanceOf(q).toLocaleString('en-IN')}`);
    const ref = sec.cleanLine(b.ref, 40);
    if (!pay.MODES.includes(b.mode || 'UPI')) throw bad('Choose how the money was paid');
    if (ref && pay.utrTaken(ref)) throw bad('Transaction ID is already recorded or awaiting verification');
    if (q.status === 'sent') await acceptQuote(q, 'payment', base);
    pay.recordPayment(q, { amount, mode: b.mode || 'UPI', ref, date: b.date, by: 'team' });
  } else if (action === 'qr') { // dashboard: show the client a payment QR (on a call, or in the office)
    if (!q.invoiceNumber) throw bad('Raise the tax invoice first');
    const r = await pay.createRequest(q, 'team');
    db.save();
    return { qr: await pay.view(q, r) };
  } else if (action === 'verify-claim') {
    const b = await readBody(req);
    pay.verifyClaim(q, b);
  } else if (action === 'delete') { // permanent: needs the current admin password
    const b = await readBody(req);
    sec.requirePassword(b.current, req, `delete ${q.number}`);
    const s = db.load();
    s.quotes = s.quotes.filter((x) => x.id !== q.id);
    forget(q.text);
    sec.audit('delete', `Deleted ${q.number}${q.invoiceNumber ? ` / ${q.invoiceNumber}` : ''} for ${q.client.name} permanently`, req);
    db.save();
    return { deleted: true };
  } else if (action === 'brief') { // AI notes on the client's message, for the team only
    if (!q.text) throw bad('This quote has no client message to summarise');
    if (!aiAvailable()) throw bad('AI is not connected. Add OPENROUTER_API_KEY in the hosting settings.');
    const out = await askJson('You summarise a client enquiry for a software agency team in up to 5 short notes: what they want, any deadline or budget mentioned, and questions worth clarifying.', q.text, '{"brief":["<note>"]}', 500);
    const brief = briefNotes(out?.brief);
    if (!brief.length) throw Object.assign(new Error('The AI could not summarise this message. Try again in a moment.'), { code: 502 });
    q.extraction.brief = brief;
  } else if (action === 'reminder-draft') { // nothing is saved or sent: the admin reads and edits the draft first
    return reminderDraft(q);
  } else if (action === 'reminder') {
    await sendReminder(q, await readBody(req), base);
  } else if (action === 'discard') {
    if (!['needs_review', 'ready'].includes(q.status)) throw bad('Only drafts can be discarded');
    q.status = 'discarded';
    forget(q.text); // a discarded brief should not be reused for later quotes
    log(q, 'discarded', 'Draft discarded');
  } else if (action === 'reopen') {
    if (q.status !== 'discarded') throw bad('Only discarded drafts can be reopened');
    q.status = 'needs_review';
    log(q, 'held', 'Draft reopened for review');
  } else {
    return false;
  }
  db.save();
  return true;
}

// ---------- AI helpers: they draft, a person decides. Prices and sending stay with people. ----------
const nextDue = (q) => (q.invoiceNumber ? pay.schedule(q).find((m) => m.due > 0) : null);

async function reminderDraft(q) {
  const due = nextDue(q);
  if (!due) throw bad('Nothing is due on this invoice');
  const amount = invoice.inr(due.due);
  const subject = `Payment reminder: ${due.label} for ${q.invoiceNumber}`;
  const standard = `I hope you are doing well. This is a gentle reminder that the ${due.label.toLowerCase()} payment of ${amount} for invoice ${q.invoiceNumber} is now due.\n\nYou can pay by UPI with the button below. If you have already paid, please reply with the transaction ID so we can update our records.\n\nThank you for working with us.`;
  if (!aiAvailable()) return { subject, message: standard, ai: false };
  const days = Math.max(0, Math.round((Date.now() - Date.parse(q.acceptedAt || q.createdAt)) / 864e5));
  const out = await askJson(
    'You write short, polite payment reminder emails from a software agency to its client. Write the body only: 2 to 4 short paragraphs, no greeting line and no sign-off. Mention the milestone, amount and invoice number exactly as given. Do not add links, bank or UPI details, discounts, penalties or threats.',
    JSON.stringify({ clientFirstName: q.client.name.split(' ')[0], project: q.extraction.summary || '', invoice: q.invoiceNumber, milestone: due.label, amountDue: amount, daysSinceInvoice: days, alreadyPaid: invoice.inr(q.paidAmount || 0) }),
    '{"subject":"<email subject>","message":"<body text>"}', 600);
  const message = adminText(out?.message, 1500);
  return message.length >= 20 ? { subject: sec.cleanLine(out.subject, 120) || subject, message, ai: true } : { subject, message: standard, ai: false };
}

async function sendReminder(q, b, base) {
  const due = nextDue(q);
  if (!due) throw bad('Nothing is due on this invoice');
  const subject = sec.cleanLine(b.subject, 120);
  const message = adminText(b.message, 2000);
  if (!subject || message.length < 20) throw bad('Write a subject and a short message');
  if ((q.reminders || []).filter((r) => Date.now() - Date.parse(r.at) < 864e5).length >= 3) {
    throw Object.assign(new Error('Three reminders were already sent for this invoice today'), { code: 429 });
  }
  const check = await checkEmail(q.client.email);
  if (!check.ok) throw bad(check.reason);
  const delivery = await invoice.sendReminderEmail(q, clientLinks(q, base), { subject, message, due, count: (q.reminders || []).length + 1 });
  q.reminders = [...(q.reminders || []), { at: now(), milestone: due.label, amount: due.due, to: delivery.to }].slice(-20);
  log(q, 'sent', `Payment reminder for the ${due.label.toLowerCase()} (${invoice.inr(due.due)}) emailed to ${q.client.email}`);
}

// Requests that matched no catalogue service, grouped into suggested new services. The admin
// reviews each one (name, hours, keywords) before anything is added to the catalogue.
async function catalogSuggestions() {
  const rc = db.getRateCard();
  const existing = new Set(rc.catalog.map((c) => c.name.toLowerCase()));
  const asks = new Map();
  for (const q of db.load().quotes) {
    for (const u of q.extraction?.unmatched || []) {
      const text = sec.cleanLine(u, 80);
      if (!text) continue;
      const entry = asks.get(text.toLowerCase()) || { text, count: 0 };
      entry.count += 1;
      asks.set(text.toLowerCase(), entry);
    }
  }
  const top = [...asks.values()].sort((a, b) => b.count - a.count).slice(0, 40);
  if (!top.length) return { ai: aiAvailable(), suggestions: [] };
  const hours = (v) => Math.min(500, Math.max(0, Math.round((Number(v) || 0) * 2) / 2));
  let suggestions = [];
  if (aiAvailable()) {
    const out = await askJson(
      `You help a software agency grow its service catalogue. Group client requests that matched no existing service into at most 6 new services. For each give a short name, a unit (page, module, screen, integration, month...), realistic developer and designer hours per unit, up to 8 lowercase keywords in English or Hinglish that clients use for it, and the requests it covers. Never give prices. Existing services: ${rc.catalog.map((c) => c.name).join('; ')}.`,
      JSON.stringify(top.map((a) => ({ request: a.text, times: a.count }))),
      '{"suggestions":[{"name":"<service>","unit":"<unit>","devHours":0,"designHours":0,"keywords":["<word>"],"covers":["<request>"]}]}', 1200);
    suggestions = (Array.isArray(out?.suggestions) ? out.suggestions : []).map((s) => {
      const covers = (Array.isArray(s.covers) ? s.covers : []).map((c) => sec.cleanLine(c, 80)).filter(Boolean).slice(0, 5);
      return {
        name: sec.cleanLine(s.name, 80), unit: sec.cleanLine(s.unit, 30) || 'module', devHours: hours(s.devHours), designHours: hours(s.designHours),
        keywords: (Array.isArray(s.keywords) ? s.keywords : []).map((k) => sec.cleanLine(k, 40).toLowerCase()).filter(Boolean).slice(0, 8),
        covers, requests: Math.max(1, covers.reduce((n, c) => n + (asks.get(c.toLowerCase())?.count || 0), 0)),
      };
    }).filter((s) => s.name && !existing.has(s.name.toLowerCase()) && (s.devHours > 0 || s.designHours > 0)).slice(0, 6);
  }
  if (suggestions.length) return { ai: true, suggestions };
  // Without AI: the most frequent requests, for the admin to estimate by hand.
  return { ai: false, suggestions: top.slice(0, 6).map((a) => ({
    name: a.text.replace(/^./, (m) => m.toUpperCase()), unit: 'module', devHours: 0, designHours: 0,
    keywords: a.text.toLowerCase().split(/\s+/).filter((w) => w.length > 2).slice(0, 6), covers: [a.text], requests: a.count,
  })) };
}

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

// ---------- Automatic intake: client enquiry form and inbound email ----------
async function intakeRoute(req, res, p, url, base) {
  // Public enquiry form (frontend/enquiry.html): the client types their own details and requirement
  if (p === '/api/public/enquiry' && req.method === 'POST') {
    const b = await readBody(req);
    if (b.website) { await json(res, 200, { ok: true }); return true; } // honeypot field, filled only by bots
    if (!String(b.email || '').trim()) throw bad('Please add your email so we can send the quotation');
    await rateLimit(req);
    const q = await createQuote({ name: b.name, email: b.email, company: b.company, source: 'form', text: b.text, strictEmail: true }, base);
    await json(res, 201, { ok: true, number: q.number, status: q.status === 'sent' ? 'sent' : 'review', email: q.client.email });
    return true;
  }
  // Resend inbound email webhook (event email.received)
  if (p === '/api/intake/resend' && req.method === 'POST') {
    const raw = await readRaw(req);
    intake.verifySvix(raw, req.headers);
    const evt = JSON.parse(raw);
    if (evt.type === 'email.bounced' || evt.type === 'email.complained') { // never send to this address again
      const why = evt.type === 'email.bounced' ? 'bounce' : 'complaint';
      for (const to of [].concat(evt.data?.to || [])) {
        suppress(to, why);
        for (const q of db.load().quotes.filter((x) => x.client.email === String(to).toLowerCase())) log(q, 'held', `Email to ${to} ${why === 'bounce' ? 'bounced' : 'was marked as spam'}. Fix the address before sending again.`);
      }
      db.save();
      await json(res, 200, { ok: true }); return true;
    }
    if (evt.type !== 'email.received') { await json(res, 200, { ignored: evt.type }); return true; }
    const d = evt.data || {};
    const store = db.load();
    store.inbound ||= [];
    if (store.inbound.includes(d.email_id)) { await json(res, 200, { duplicate: true }); return true; } // Resend retries
    const mail = await intake.fetchReceived(d.email_id);
    const from = mail.headers?.from || mail.from || d.from;
    const result = await quoteFromEmail({ from, subject: mail.subject || d.subject, text: mail.text, html: mail.html }, base);
    store.inbound = [d.email_id, ...store.inbound].slice(0, 300);
    db.save();
    await json(res, 200, result);
    return true;
  }
  // Generic forwarder: POST {from, subject, text|html} with header x-intake-secret
  // Razorpay payment webhook: confirms QR payments automatically by transaction
  if (p === '/api/payments/razorpay' && req.method === 'POST') {
    await json(res, 200, await pay.razorpayWebhook(await readRaw(req), req.headers));
    return true;
  }
  if (p === '/api/intake/email' && req.method === 'POST') {
    intake.checkSecret(req.headers, url);
    const b = await readBody(req);
    await json(res, 200, await quoteFromEmail({ from: b.name ? `${b.name} <${b.from}>` : b.from, subject: b.subject, text: b.text, html: b.html }, base));
    return true;
  }
  return false;
}

async function quoteFromEmail(mail, base) {
  const body = intake.inquiryFromEmail(mail);
  if (body.email && !PLAIN_EMAIL.test(body.email)) return { ignored: 'sender address is not a valid email' };
  if (!body.email || body.email === OWN_FROM || /mailer-daemon|no-?reply|postmaster/i.test(body.email)) return { ignored: 'automated sender' };
  if (body.text.length < 10) return { ignored: 'empty message' };
  const q = await createQuote(body, base);
  return { number: q.number, status: q.status, reason: q.reason };
}

// ---------- Client-facing pages (links in the emails) ----------
// GET shows the quote with an Accept button; only the POST accepts, so mail scanners that open links cannot accept by mistake.
async function publicRoute(req, res, p, url, base) {
  const m = p.match(/^\/api\/public\/(accept|doc|pay)\/(\w+)(?:\/(qr|status|claim))?$/);
  if (!m) return false;
  const q = findQuote(m[2]);
  const t = url.searchParams.get('t') || '';
  const ok = q && q.token && /^[a-f0-9]{32}$/.test(t) && /^[a-f0-9]{32}$/.test(q.token) && crypto.timingSafeEqual(Buffer.from(t), Buffer.from(q.token));
  const { esc, inr, clientPage } = invoice;
  if (!ok) { await html(res, 404, clientPage('Link not valid', '<div class=card><h1>This link is not valid</h1><p class=muted>Please use the latest email we sent you, or reply to it and we will help.</p></div>')); return true; }
  if (m[1] === 'doc') { await html(res, 200, invoice.render(q, clientLinks(q, base))); return true; }
  if (m[1] === 'pay') return payRoute(req, res, q, m[3], url, base);
  const view = clientLinks(q, base).view;
  if (req.method === 'POST' && q.status === 'sent') await acceptQuote(q, 'client', base);
  if (['accepted', 'paid'].includes(q.status)) await html(res, 200, invoice.acceptedPage(q, view, clientLinks(q, base).pay));
  else if (q.status === 'sent') await html(res, 200, invoice.confirmPage(q, view));
  else await html(res, 200, clientPage(`Quotation ${q.number}`, `<div class=card><h1>Quotation ${esc(q.number)}</h1><p class=muted>This quotation can no longer be accepted online. Please reply to our email and we will help.</p></div>`));
  return true;
}

// Client payment page and its small API (token-protected like the other client links)
async function payRoute(req, res, q, sub, url, base) {
  const { clientPage, esc } = invoice;
  if (!q.invoiceNumber && sub) { await json(res, 400, { error: 'Payment opens once the quotation is accepted' }); return true; }
  if (!q.invoiceNumber) { await html(res, 200, clientPage('Payment', `<div class=card><h1>Nothing to pay yet</h1><p class=muted>Payment opens once quotation ${esc(q.number)} is accepted.</p></div>`)); return true; }
  if (pay.refresh(q)) db.save();
  if (!sub && req.method === 'GET') { await html(res, 200, invoice.payPage(q, pay.schedule(q), base)); return true; }
  if (sub === 'qr' && req.method === 'POST') {
    const r = await pay.createRequest(q, 'client');
    db.save();
    await json(res, 200, await pay.view(q, r));
    return true;
  }
  if (sub === 'status' && req.method === 'GET') {
    const r = (q.payRequests || []).find((x) => x.id === url.searchParams.get('r'));
    await json(res, 200, { request: r ? { status: r.status, expiresAt: r.expiresAt } : null, paidText: invoice.inr(q.paidAmount || 0), balance: pay.balanceOf(q) });
    return true;
  }
  if (sub === 'claim' && req.method === 'POST') {
    pay.claim(q, await readBody(req));
    db.save();
    await json(res, 200, { ok: true });
    return true;
  }
  await json(res, 404, { error: 'Not found' });
  return true;
}

// ---------- Admin: password sign-in, settings, history ----------
const COMPANY_FIELDS = { name: 80, gstin: 15, email: 120, phone: 20, address: 200 };
function adminView() {
  const s = db.load();
  const a = s.admin || {};
  return {
    company: invoice.company(),
    payment: pay.settings(),
    google: sec.googleMembers(),
    security: { email: a.email, emailOtp: sec.emailOtpEnabled(), passwordChangedAt: a.passChangedAt || a.createdAt || null, activeSessions: (s.sessions || []).filter((x) => x.until > Date.now()).length },
    integrations: {
      email: invoice.emailMode === 'resend' ? `Resend, sending from ${process.env.EMAIL_FROM ? 'your domain' : 'onboarding@resend.dev (test mode, only to the Resend account owner)'}` : 'Not connected (RESEND_API_KEY missing)',
      inbound: process.env.RESEND_WEBHOOK_SECRET ? 'On' : 'Off (RESEND_WEBHOOK_SECRET missing)',
      ai: aiAvailable() ? MODEL : 'Off (keyword rules only)',
      storage: db.storage === 'redis' ? 'Upstash Redis' : 'Local files',
      payments: pay.gateway() === 'razorpay' ? `Razorpay${process.env.RAZORPAY_WEBHOOK_SECRET ? ', auto-confirm on' : ', webhook secret missing'}` : 'UPI QR with manual verification (Razorpay keys not set)',
    },
    audit: (s.audit || []).slice(0, 50),
  };
}

async function adminRoute(req, res, p) {
  if (p === '/api/admin/settings' && req.method === 'GET') { await json(res, 200, adminView()); return true; }
  if (p === '/api/admin/google-members' && req.method === 'PUT') { sec.setGoogleMembers(await readBody(req), req); await json(res, 200, adminView()); return true; }
  if (p === '/api/admin/company' && req.method === 'PUT') {
    const b = await readBody(req);
    sec.requirePassword(b.current, req, 'change business details');
    const c = {};
    for (const [k, max] of Object.entries(COMPANY_FIELDS)) c[k] = sec.cleanLine(b[k], max);
    if (!c.name) throw bad('Business name is required');
    if (c.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.email)) throw bad('Business email does not look right');
    if (c.gstin && !/^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/i.test(c.gstin)) throw bad('GSTIN should be 15 characters, like 27ABCDE1234F1Z5');
    c.gstin = c.gstin.toUpperCase();
    db.load().settings.company = c;
    invoice.applySettings(c);
    sec.audit('settings', 'Business details changed', req);
    db.save();
    await json(res, 200, adminView()); return true;
  }
  if (p === '/api/admin/payment' && req.method === 'PUT') {
    const b = await readBody(req);
    const upiId = String(b.upiId || '').trim().toLowerCase();
    if (upiId && !pay.UPI_ID.test(upiId)) throw bad('UPI ID should look like yourname@okhdfcbank');
    const qrMinutes = Math.round(Number(b.qrMinutes) || 10);
    if (qrMinutes < 2 || qrMinutes > 60) throw bad('QR validity should be between 2 and 60 minutes');
    sec.requirePassword(b.current, req, 'change the UPI ID');
    const before = pay.settings().upiId;
    db.load().settings.payment = { upiId, payeeName: sec.cleanLine(b.payeeName, 60), qrMinutes };
    sec.audit('upi', before !== upiId ? `UPI ID changed from ${before || 'none'} to ${upiId || 'none'}` : 'Payment settings changed', req);
    db.save();
    await json(res, 200, adminView()); return true;
  }
  if (p === '/api/admin/email' && req.method === 'POST') { sec.changeEmail(await readBody(req), req); await json(res, 200, { ok: true }); return true; }
  if (p === '/api/admin/password' && req.method === 'POST') { sec.changePassword(await readBody(req), req); await json(res, 200, { ok: true }); return true; }
  if (p === '/api/admin/logout-all' && req.method === 'POST') { sec.logout(req, res, true); await json(res, 200, { ok: true }); return true; }
  return false;
}

// Sales history: every quote sent, invoice raised and payment received, newest first
function history() {
  const rows = [];
  for (const q of db.load().quotes) {
    const base = { quoteId: q.id, number: q.number, invoice: q.invoiceNumber || '', client: q.client.name, company: q.client.company || '' };
    rows.push({ ...base, at: q.createdAt, type: 'enquiry', text: `Enquiry via ${q.source}`, amount: q.pricing.total });
    if (q.sentAt) rows.push({ ...base, at: q.sentAt, type: 'quote', text: q.sentBy === 'auto' ? 'Quotation sent automatically' : 'Quotation sent after review', amount: q.pricing.total });
    if (q.acceptedAt) rows.push({ ...base, at: q.acceptedAt, type: 'invoice', text: `Tax invoice ${q.invoiceNumber} raised${q.acceptedBy === 'client' ? ', client accepted online' : ''}`, amount: q.pricing.total });
    for (const x of q.payments || []) rows.push({ ...base, at: x.at, type: 'payment', text: `Payment by ${x.mode || 'UPI'}${x.milestone ? ` · ${x.milestone}` : ''}`, amount: x.amount, ref: x.ref || '' });
    if (q.status === 'discarded') rows.push({ ...base, at: (q.events || []).filter((e) => e.type === 'discarded').pop()?.at || q.createdAt, type: 'discarded', text: 'Draft discarded', amount: q.pricing.total });
  }
  rows.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return rows;
}
function historyCsv() {
  const head = ['Date', 'Time', 'Type', 'Quote', 'Invoice', 'Client', 'Company', 'Details', 'Transaction ID', 'Amount (INR)'];
  const lines = history().map((r) => { const d = new Date(r.at); return [d.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' }), d.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' }), r.type, r.number, r.invoice, r.client, r.company, r.text, r.ref || '', r.amount]; });
  return [head, ...lines].map((l) => l.map(sec.csvCell).join(',')).join('\r\n');
}

// Public enquiries: 5 per visitor and 200 overall per hour, counted across every server
// instance, so bots cannot burn the AI quota or flood clients with email.
async function rateLimit(req) {
  const visitor = crypto.createHash('sha256').update(sec.clientIp(req)).digest('hex');
  if (!await db.allow('enquiry', visitor, 5, 200, 3600)) {
    throw Object.assign(new Error('Too many enquiries from this connection. Please try again in an hour or email us.'), { code: 429 });
  }
}

// Requests that can change saved data take the workspace write lock, so two saves never
// overwrite each other. These two POSTs only read.
const READ_ONLY_POSTS = new Set(['/api/price', '/api/team/google/start', '/api/admin/ai/catalog-suggestions']);
const changesData = (req, p) => !['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !READ_ONLY_POSTS.has(p) && !/^\/api\/quotes\/\w+\/reminder-draft$/.test(p);
// Pages a client opens from an email (quotation, Accept, Pay). Their errors are shown as a page too.
const CLIENT_PAGE = /^\/api\/public\/(?:accept|doc|pay)\/\w+$/;

async function handler(req, res) {
  try {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    const base = baseUrl();
    if (p === '/api/public/templates' && req.method === 'GET') {
      return await json(res, 200, templates.list(await db.readCatalogCard()));
    }
    if (p === '/api/public/templates/estimate' && req.method === 'POST') {
      if (!sec.fromApp(req)) return await json(res, 403, { error: 'Request blocked' });
      return await json(res, 200, templates.estimate(await readBody(req), await db.readCatalogCard()));
    }
    if (p === '/api/public/ratecard' && req.method === 'GET') {
      const rc = await db.readCatalogCard();
      // Explicit customer-facing fields only. Never serialize the entire settings object.
      const labels = [['dev', 'Developer'], ['design', 'Designer'], ['pm', 'Project manager'], ['qa', 'QA tester']];
      return await json(res, 200, {
        currency: rc.currency, gstPercent: rc.gstPercent,
        hourly: labels.map(([role, label]) => ({ label, amount: rc.rates[role] })),
        services: rc.catalog.map(c => ({ name: c.name, unit: c.unit,
          basePrice: Math.round((c.hours.dev || 0) * rc.rates.dev + (c.hours.design || 0) * rc.rates.design) })),
      });
    }
    if (p.startsWith('/api/')) { await db.init({ lock: changesData(req, p) }); invoice.applySettings(db.load().settings.company); }
    if (await publicRoute(req, res, p, url, base)) return;
    if (await intakeRoute(req, res, p, url, base)) return;
    // Normal accounts and elevated administration are independent trust boundaries.
    if (p === '/api/account/start' && req.method === 'GET') {
      const method = url.searchParams.get('method');
      if (!['google', 'email', 'signup'].includes(method)) throw bad('Choose a sign-in method');
      return await accounts.start(res, base, method);
    }
    if (p === '/api/account/callback' && req.method === 'GET') return await accounts.callback(req, res, url, base, () => sec.teamLogout(req, res));
    if (p.startsWith('/api/')) {
      req.googleUser = await sec.googleCustomerOf(req);
      req.account = req.googleUser || await accounts.current(req);
    }
    if (p === '/api/account/me' && req.method === 'GET') {
      return await json(res, 200, { configured: accounts.configured(), signedIn: !!req.account,
        email: req.account?.email || null, canOpenAdmin: false,
        adminOpen: false });
    }
    if (p === '/api/account/logout' && req.method === 'POST' && sec.fromApp(req)) {
      await sec.teamLogout(req, res);
      accounts.clear(res, base);
      return await json(res, 200, { ok: true });
    }
    if (p === '/api/account/enquiries' && ['GET', 'POST'].includes(req.method)) {
      if (!req.account) return await json(res, 401, { error: 'Please sign in' });
      const key = accounts.accountKey(req.account);
      if (req.method === 'GET') {
        const rows = db.load().quotes.filter(q => q.accountKey === key).map(q => ({
          number: q.number, invoice: q.invoiceNumber || null, status: q.status, at: q.createdAt,
          total: ['sent', 'accepted', 'paid'].includes(q.status) ? q.pricing.total : null,
          paid: q.invoiceNumber ? q.paidAmount || 0 : null,
          links: q.token && ['sent', 'accepted', 'paid'].includes(q.status) ? clientLinks(q, base) : null,
        }));
        return await json(res, 200, rows);
      }
      if (!sec.fromApp(req)) return await json(res, 403, { error: 'Request blocked' });
      const b = await readBody(req);
      await rateLimit(req);
      const q = await createQuote({ name: b.name, company: b.company, text: b.text, email: req.account.email,
        source: 'form', strictEmail: true }, base, key);
      return await json(res, 201, { number: q.number });
    }
    if (p.startsWith('/api/')) {
      req.team = sec.teamOf(req);
      if (!sec.fromApp(req)) return await json(res, 403, { error: 'Request blocked' });
      if (p === '/api/team/google/start' && req.method === 'POST') return await json(res, 200, sec.googleChallenge(req, res));
      if (p === '/api/team/google/verify' && req.method === 'POST') {
        const identity = await sec.teamGoogle(await readBody(req), req, res);
        accounts.clear(res, base);
        return await json(res, 200, identity);
      }
      const administrator = sec.sessionOf(req);
      if (p === '/api/team/me' && req.method === 'GET') return await json(res, 200, {
        email: administrator || req.team?.email || req.googleUser?.email || null,
        workspace: administrator || req.team ? 'team' : req.googleUser ? 'personal' : null,
        admin: !!administrator,
      });
      if (p === '/api/team/logout' && req.method === 'POST') {
        await sec.teamLogout(req, res);
        accounts.clear(res, base);
        return await json(res, 200, { ok: true });
      }
      if (p === '/api/auth/direct/email-otp' && req.method === 'POST') {
        if (req.team) return await json(res, 400, { error: 'Use team administrator sign-in' });
        return await json(res, 200, await sec.verifyEmailOtp(await readBody(req), req, res));
      }
      if (req.method === 'POST' && p === '/api/auth/direct/login') {
        if (req.team) return await json(res, 400, { error: 'Use the team administrator sign-in form' });
        await sec.directBudget(req);
        const body = await readBody(req);
        const result = await sec.loginPassword(body, req, res);
        return await json(res, 200, result);
      }
      if (!req.team && !administrator) return await json(res, req.account ? 403 : 401, { error: 'Internal sign-in required' });
      if (p === '/api/auth/me') return await json(res, 200, { email: sec.sessionOf(req), configured: sec.configured() });
      if (req.team && p === '/api/auth/email-otp' && req.method === 'POST') return await json(res, 200, await sec.verifyEmailOtp(await readBody(req), req, res));
      if (req.team && p === '/api/auth/login' && req.method === 'POST') return await json(res, 200, await sec.loginPassword(await readBody(req), req, res));
      if (p === '/api/auth/logout' && req.method === 'POST') {
        sec.endBrowserSession(req, res);
        return await json(res, 200, { ok: true });
      }
      const canRead = req.method === 'GET' && (['/api/stats', '/api/quotes', '/api/history', '/api/ratecard', '/api/templates'].includes(p) ||
        /^\/api\/quotes\/\w+(?:\/invoice)?$/.test(p));
      if (!canRead && !administrator) return await json(res, 403, { error: 'Unlock the Admin tab to perform this action.' });
    }
    if (p === '/api/templates' && req.method === 'GET') return await json(res, 200, templates.list(db.getRateCard(), true));
    if (p === '/api/admin/templates' && req.method === 'POST') {
      const body = await readBody(req);
      const rc = db.getRateCard();
      const saved = templates.save(body, rc);
      db.saveRateCard(rc);
      return await json(res, 201, { id: saved.id, name: saved.name });
    }
    if (p === '/api/admin/ai/catalog-suggestions' && req.method === 'POST') return await json(res, 200, await catalogSuggestions());
    if (await adminRoute(req, res, p)) return;
    if (p === '/api/history' && req.method === 'GET') return await json(res, 200, history());
    if (p === '/api/history.csv' && req.method === 'GET') {
      await db.settle();
      res.writeHead(200, { ...SECURE, 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="sales-history-${new Date().toISOString().slice(0, 10)}.csv"`, 'Cache-Control': 'no-store' });
      return res.end('\uFEFF' + historyCsv());
    }
    if (p === '/api/inquiries' && req.method === 'POST') return await json(res, 201, withSla(await createQuote(await readBody(req), base)));
    if (p === '/api/quotes' && req.method === 'GET') return await json(res, 200, db.load().quotes.map(withSla));
    if (p === '/api/stats') return await json(res, 200, stats());
    if (p === '/api/price' && req.method === 'POST') { // live estimate, nothing saved
      const b = await readBody(req); const rc = db.getRateCard();
      return await json(res, 200, price({ items: validItems(b.items, rc), complexity: ['low', 'medium', 'high'].includes(b.complexity) ? b.complexity : 'medium', urgency: b.urgency === 'rush' ? 'rush' : 'normal', returning: !!b.returning }, rc));
    }
    if (p === '/api/ratecard' && req.method === 'GET') return await json(res, 200, db.getRateCard());
    if (p === '/api/ratecard' && req.method === 'PUT') return await json(res, 200, updateRateCard(await readBody(req)));
    const m = p.match(/^\/api\/quotes\/(\w+)(?:\/([\w-]+))?$/);
    if (m) {
      const q = findQuote(m[1]);
      if (!q) return await json(res, 404, { error: 'Quote not found' });
      const action = m[2];
      if (!action && req.method === 'GET') return await json(res, 200, withSla(q));
      if (!action && req.method === 'PUT') { // reviewer edits client, items, complexity or urgency -> reprice
        if (!['needs_review', 'ready'].includes(q.status)) throw bad('A sent quotation can no longer be edited');
        const b = await readBody(req);
        const rc = db.getRateCard();
        if (b.items) q.extraction.items = validItems(b.items, rc);
        if (Array.isArray(b.custom)) {
          q.extraction.custom = b.custom.slice(0, 20).map((c, i) => ({ id: String(c.id || '').match(/^custom_\w{1,20}$/) ? c.id : `custom_${Date.now().toString(36)}${i}`, description: sec.cleanLine(c.description, 120), amount: Math.round(Number(c.amount)) }))
            .filter((c) => c.description && Number.isFinite(c.amount) && c.amount > 0 && c.amount <= 1e8);
        }
        if (['low', 'medium', 'high'].includes(b.complexity)) q.extraction.complexity = b.complexity;
        if (['normal', 'rush'].includes(b.urgency)) q.extraction.urgency = b.urgency;
        if (b.client) {
          const e = String(b.client.email ?? q.client.email).trim().toLowerCase();
          if (e) { const chk = await checkEmail(e); if (!chk.ok) throw bad(chk.reason); }
          q.client = { ...q.client, name: sec.cleanLine(b.client.name ?? q.client.name, 80) || q.client.name, company: sec.cleanLine(b.client.company ?? q.client.company, 120), returning: !!(b.client.returning ?? q.client.returning), email: e };
        }
        if (typeof b.intro === 'string') q.extraction.intro = sec.cleanLine(b.intro, 400); // the admin's own words for the email opener
        const previousBucket = reviewBucket(q);
        reprice(q);
        if (aboveCeiling(q)) {
          q.status = 'needs_review'; q.reason = archiveReason;
          if (previousBucket !== 'archive') log(q, 'held', archiveReason);
        } else if (previousBucket === 'archive') {
          const decision = decide(q, rc);
          q.status = 'needs_review';
          q.reason = decision.status === 'ready' ? 'Repriced below the archive ceiling; waiting for manual approval' : decision.reason;
          log(q, 'held', 'Repriced and moved from Archive to Review desk; no email sent');
        }
        q.edited = true;
        const last = q.events?.[q.events.length - 1];
        if (!last || last.type !== 'edited') log(q, 'edited', 'Edited by reviewer');
        else last.at = now();
        db.save(); return await json(res, 200, withSla(q));
      }
      if (action === 'invoice') return await html(res, 200, invoice.render(q));
      if (req.method === 'POST') {
        const r = await quoteAction(q, action, req, base);
        if (r && typeof r === 'object') return await json(res, 200, r);
        if (r) return await json(res, 200, withSla(q));
      }
    }
    if (p.startsWith('/api/')) return await json(res, 404, { error: 'Not found' });
    // static frontend
    const file = path.join(FRONTEND, p === '/' ? 'index.html' : path.normalize(p).replace(/^([\\/])+/, ''));
    if (!file.startsWith(FRONTEND) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { ...SECURE, 'Content-Type': (MIME[path.extname(file)] || 'text/plain') + '; charset=utf-8', 'Cache-Control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    const known = [400, 401, 403, 413, 429, 502, 503].includes(e.code);
    if (!known) console.error('Request failed:', e.name || 'Error');
    if (!res.destroyed && !res.headersSent) {
      const code = known ? e.code : 500;
      const message = known ? e.message : 'Something went wrong on the server';
      // Error handling must finish even if storage cannot flush.
      try {
        if (CLIENT_PAGE.test(String(req.url).split('?')[0])) {
          await html(res, code, invoice.clientPage('Please try again', `<div class=card><h1>Please try again</h1><p class=muted>${invoice.esc(message)}</p><p class=muted>Go back and try once more. If this keeps happening, reply to our email and we will help.</p></div>`));
        } else {
          await json(res, code, { error: message });
        }
      } catch {
        res.writeHead(503, { ...SECURE, 'Cache-Control': 'no-store', 'Content-Type': 'application/json' });
        res.end('{"error":"Storage unavailable"}');
      }
    }
  }
}

const scopedHandler = (req, res) => db.requestScope(async () => {
  try { await handler(req, res); } finally { await db.release(); }
});
module.exports = scopedHandler; // used by api/index.js on Vercel

if (require.main === module) {
  http.createServer(scopedHandler).listen(PORT, () => console.log(`Invoice automation running on http://localhost:${PORT}  (AI tier: ${aiAvailable() ? MODEL : 'off - rules + cache only'}, email: ${invoice.emailMode}, storage: ${db.storage})`));
}
