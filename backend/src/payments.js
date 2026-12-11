// Payments against a tax invoice: the 40/40/20 schedule, a fresh UPI QR per payment that expires after
// 10 minutes, the client's UPI transaction ID (UTR) for matching, manual entries, and Razorpay when keys are set.
//
// Matching rule: every payment is stored on exactly one invoice, with its UTR / Razorpay payment id, and a
// UTR can be used only once across all invoices. That is what keeps one client's payment from landing on another.
const crypto = require('crypto');
const QR = require('qrcode');
const db = require('./db');

const bad = (msg, code = 400) => Object.assign(new Error(msg), { code });
const now = () => new Date().toISOString();
const inr = (n) => '₹' + Math.round(n).toLocaleString('en-IN');

const RZP_ID = (process.env.RAZORPAY_KEY_ID || '').trim();
const RZP_SECRET = (process.env.RAZORPAY_KEY_SECRET || '').trim();
const RZP_WEBHOOK = (process.env.RAZORPAY_WEBHOOK_SECRET || '').trim();
const gateway = () => (RZP_ID && RZP_SECRET ? 'razorpay' : 'upi');

const MODES = ['UPI', 'Bank transfer', 'Cash', 'Cheque', 'Card', 'Razorpay'];

// Payment settings live in storage, so the admin can change them from the Admin panel without a developer
function settings() {
  const p = db.load().settings?.payment || {};
  return { upiId: p.upiId || (process.env.UPI_ID || '').trim(), payeeName: p.payeeName || (process.env.UPI_PAYEE_NAME || '').trim(), qrMinutes: p.qrMinutes || 10 };
}
const UPI_ID = /^[a-z0-9._-]{2,64}@[a-z][a-z0-9.-]{1,40}$/i;

// Billing terms: the payment milestones and the kick-off promise. The admin sets them in
// Admin → Payments (stored with the rate card). Each quote keeps a copy from when it was
// sent, so changing the terms never changes a quotation or invoice the client already has.
const DEFAULT_TERMS = Object.freeze({
  milestones: [
    { key: 'advance', label: 'Advance', pct: 40, when: 'To start work' },
    { key: 'beta', label: 'Beta', pct: 40, when: 'When the beta is ready for review' },
    { key: 'golive', label: 'Go-live', pct: 20, when: 'On go-live' },
  ],
  kickoffDays: 1,
});
const termsOf = (q) => (q?.terms?.milestones?.length ? q.terms : DEFAULT_TERMS);
const currentTerms = (rc) => structuredClone(rc?.terms?.milestones?.length ? rc.terms : DEFAULT_TERMS);
const oneLine = (s, max) => String(s ?? '').replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().replace(/^[=+\-@|%]+/, '').trim().slice(0, max);
function validateTerms(input) {
  const rows = Array.isArray(input?.milestones) ? input.milestones : [];
  if (rows.length < 1 || rows.length > 4) throw bad('Use between 1 and 4 payment milestones');
  const used = new Set();
  const milestones = rows.map((m, i) => {
    const label = oneLine(m?.label, 30);
    const pct = Number(m?.pct);
    if (!label) throw bad(`Milestone ${i + 1} needs a name`);
    if (!Number.isInteger(pct) || pct < 1 || pct > 100) throw bad(`${label}: use a whole percentage between 1 and 100`);
    let key = /^[a-z]{2,12}$/.test(m?.key) ? m.key : `m${i + 1}`;
    if (used.has(key)) key = `m${i + 1}`;
    used.add(key);
    return { key, label, pct, when: oneLine(m?.when, 80) };
  });
  const total = milestones.reduce((s, m) => s + m.pct, 0);
  if (total !== 100) throw bad(`Milestones must add up to 100% (now ${total}%)`);
  const kickoffDays = Number(input?.kickoffDays ?? DEFAULT_TERMS.kickoffDays);
  if (!Number.isInteger(kickoffDays) || kickoffDays < 0 || kickoffDays > 30) throw bad('Kick-off must be between 0 and 30 working days');
  return { milestones, kickoffDays };
}

// The quote's own milestones; what is paid fills them in order. Each amount is rounded and the
// last milestone takes the remainder, so the parts always add up to the invoice total.
function schedule(q) {
  const t = q.pricing.total, ms = termsOf(q).milestones;
  let assigned = 0;
  const parts = ms.map((m, i) => {
    const amount = i === ms.length - 1 ? t - assigned : Math.round(t * m.pct / 100);
    assigned += amount;
    return [m.key, m.label, m.pct, m.when, amount];
  });
  let left = q.paidAmount || 0, foundDue = false;
  return parts.map(([key, label, pct, when, amount]) => {
    const paid = Math.min(amount, Math.max(0, left));
    left -= paid;
    let status = 'paid';
    if (paid < amount) { status = foundDue ? 'upcoming' : 'due'; foundDue = true; }
    return { key, label, pct, when, amount, paid, due: amount - paid, status };
  });
}
const nextDue = (q) => schedule(q).find((m) => m.due > 0) || null;
const balanceOf = (q) => q.pricing.total - (q.paidAmount || 0);

// Mark old open QR requests as expired
function refresh(q) {
  let changed = false;
  for (const r of q.payRequests || []) if (r.status === 'open' && Date.now() > Date.parse(r.expiresAt)) { r.status = 'expired'; changed = true; }
  return changed;
}

const normUtr = (s) => String(s || '').replace(/\s/g, '').toUpperCase();
// A UTR / transaction id can belong to one payment on one invoice only
function utrTaken(ref, except) {
  const r = normUtr(ref);
  if (!r) return null;
  for (const q of db.load().quotes) {
    if ((q.payments || []).some((p) => normUtr(p.ref) === r)) return q;
    if ((q.payRequests || []).some((x) => x.id !== except && x.status === 'claimed' && normUtr(x.utr) === r)) return q;
  }
  return null;
}

function recordPayment(q, { amount, mode = 'UPI', ref = '', date, by = 'team', requestId = null, gatewayId = null }) {
  amount = Math.round(Number(amount));
  if (!Number.isFinite(amount) || amount <= 0) throw bad('Enter the amount received');
  const balance = balanceOf(q);
  if (amount > balance) throw bad(`That is more than the balance due of ${inr(balance)}`);
  if (!MODES.includes(mode)) throw bad('Choose how the money was paid');
  if (ref) { const other = utrTaken(ref, requestId); if (other) throw bad(`Transaction ID ${normUtr(ref)} is already recorded on ${other.invoiceNumber || other.number}`); }
  const at = date && !Number.isNaN(Date.parse(date)) && Date.parse(date) <= Date.now() + 864e5 ? new Date(date).toISOString() : now();
  const before = nextDue(q);
  q.paidAmount = (q.paidAmount || 0) + amount;
  const pay = { id: crypto.randomBytes(5).toString('hex'), at, recordedAt: now(), amount, mode, ref: normUtr(ref).slice(0, 40), by, requestId, gatewayId, milestone: before?.label || '' };
  q.payments = [...(q.payments || []), pay];
  (q.events ||= []).push({ at: now(), type: 'paid', text: `Payment of ${inr(amount)} received by ${mode}${pay.ref ? ` (Txn ${pay.ref})` : ''}${by === 'razorpay' ? ', confirmed by Razorpay' : by === 'client' ? ', reported by client and verified' : ''}` });
  if (q.paidAmount >= q.pricing.total) { q.status = 'paid'; q.paidAt = now(); q.events.push({ at: now(), type: 'paid', text: 'Fully paid' }); }
  for (const r of q.payRequests || []) if (r.status === 'open' && !requestId) r.status = 'cancelled'; // money came another way
  return pay;
}

// A fresh QR for the next amount due. Only one is live at a time and it expires after qrMinutes.
async function createRequest(q, by) {
  if (!q.invoiceNumber) throw bad('The tax invoice is not raised yet');
  const due = nextDue(q);
  if (!due) throw bad('This invoice is fully paid');
  refresh(q);
  const today = (q.payRequests || []).filter((r) => Date.now() - Date.parse(r.createdAt) < 864e5).length;
  if (today >= 30) throw bad('Too many payment codes today. Please contact us.', 429);
  for (const r of q.payRequests || []) if (r.status === 'open') r.status = 'cancelled';
  const set = settings();
  const id = crypto.randomBytes(6).toString('hex');
  const ref = `${q.invoiceNumber.replace(/\W/g, '')}${id.slice(0, 4).toUpperCase()}`;
  const minutes = set.qrMinutes;
  const req = { id, ref, amount: due.due, milestone: due.label, createdAt: now(), expiresAt: new Date(Date.now() + minutes * 60000).toISOString(), status: 'open', by, gateway: gateway() };
  const note = `${q.invoiceNumber} ${due.label}`;

  if (gateway() === 'razorpay') {
    // Razorpay single-use UPI QR: closes itself at close_by, and the qr_code.credited webhook confirms payment
    const r = await fetch('https://api.razorpay.com/v1/payments/qr_codes', {
      method: 'POST',
      headers: { Authorization: 'Basic ' + Buffer.from(`${RZP_ID}:${RZP_SECRET}`).toString('base64'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'upi_qr', name: note.slice(0, 40), usage: 'single_use', fixed_amount: true, payment_amount: req.amount * 100,
        description: `${note} for ${q.client.name}`.slice(0, 120), close_by: Math.floor(Date.parse(req.expiresAt) / 1000),
        notes: { quote_id: q.id, request_id: id, invoice: q.invoiceNumber } }),
      signal: AbortSignal.timeout(15000),
    });
    const out = await r.json().catch(() => ({}));
    if (!r.ok) throw bad(`Razorpay could not create the QR: ${out.error?.description || r.status}`, 502);
    req.gatewayId = out.id;
    req.image = out.image_url;
  } else {
    if (!set.upiId) throw bad('UPI ID is not set yet. The admin can add it in Admin → Payments.');
    req.upi = `upi://pay?pa=${encodeURIComponent(set.upiId)}&pn=${encodeURIComponent(set.payeeName || 'Payee')}&am=${req.amount.toFixed(2)}&cu=INR&tn=${encodeURIComponent(`${note} ${ref}`.slice(0, 50))}`;
  }
  q.payRequests = [...(q.payRequests || []), req].slice(-40);
  (q.events ||= []).push({ at: now(), type: 'info', text: `Payment QR for ${inr(req.amount)} (${due.label}) created${by === 'client' ? ' by the client' : ''}, valid ${minutes} min` });
  return req;
}

// What the client page / dashboard needs to draw a request
async function view(q, r) {
  if (!r) return null;
  const qr = r.upi ? await QR.toString(r.upi, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }) : null;
  return { id: r.id, ref: r.ref, amount: r.amount, milestone: r.milestone, status: r.status, expiresAt: r.expiresAt, upi: r.upi || null, image: r.image || null, qr, gateway: r.gateway, utr: r.utr || null, upiId: r.upi ? settings().upiId : null };
}

// Client says "I have paid" and gives the UTR. The team verifies it against the bank / UPI app.
function claim(q, body) {
  const r = (q.payRequests || []).find((x) => x.id === String(body.requestId || ''));
  if (!r) throw bad('Payment request not found');
  if (!['open', 'expired'].includes(r.status)) throw bad(r.status === 'paid' ? 'This payment is already confirmed' : 'This payment code is no longer active');
  const utr = normUtr(body.utr);
  if (!/^\d{12}$/.test(utr)) throw bad('Enter the 12-digit UPI transaction ID (UTR / UPI Ref No.) from your payment app');
  const other = utrTaken(utr, r.id);
  if (other) throw bad('This transaction ID is already recorded. Please contact us if this is a mistake.');
  r.status = 'claimed'; r.utr = utr; r.claimedAt = now();
  (q.events ||= []).push({ at: now(), type: 'info', text: `Client reported a payment of ${inr(r.amount)}, UPI Txn ${utr}. Verify it in your bank or UPI app.` });
  return r;
}

function verifyClaim(q, body) {
  const r = (q.payRequests || []).find((x) => x.id === String(body.requestId || ''));
  if (!r || r.status !== 'claimed') throw bad('Nothing to verify for this payment');
  if (body.approve) {
    if (r.amount > balanceOf(q)) throw bad('Balance changed. Reconcile this payment with your bank before recording it.');
    const amount = r.amount;
    recordPayment(q, { amount, mode: 'UPI', ref: r.utr, by: 'client', requestId: r.id });
    r.status = 'paid'; r.paidAt = now();
  } else {
    r.status = 'rejected'; r.rejectedAt = now();
    (q.events ||= []).push({ at: now(), type: 'held', text: `Reported payment with Txn ${r.utr} was not found and was rejected` });
  }
  return r;
}

// Razorpay webhook: qr_code.credited (and payment.captured with our notes) confirm the payment automatically
async function razorpayWebhook(raw, headers) {
  if (!RZP_WEBHOOK) throw bad('RAZORPAY_WEBHOOK_SECRET is not set', 401);
  const sig = String(headers['x-razorpay-signature'] || '');
  const want = crypto.createHmac('sha256', RZP_WEBHOOK).update(raw).digest('hex');
  if (!/^[a-f0-9]{64}$/.test(sig) || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) throw bad('Signature does not match', 401);
  const evt = JSON.parse(raw);
  const pay = evt.payload?.payment?.entity;
  const qrc = evt.payload?.qr_code?.entity;
  if (!pay || !['qr_code.credited', 'payment.captured'].includes(evt.event)) return { ignored: evt.event };
  const notes = { ...pay.notes, ...qrc?.notes };
  const quotes = db.load().quotes;
  if (!pay.id || typeof pay.id !== 'string') return { ignored: 'missing payment identity' };
  if (quotes.some(q => q.payments?.some(p => p.gatewayId === pay.id))) return { duplicate: true };
  const q = qrc?.id
    ? quotes.find(q => q.payRequests?.some(r => r.gatewayId === qrc.id))
    : quotes.find(q => q.id === notes.quote_id);
  if (!q?.invoiceNumber) return { ignored: 'no matching invoice' };
  const r = q.payRequests?.find(r => qrc?.id ? r.gatewayId === qrc.id : r.id === notes.request_id);
  function reconcile(reason) {
    // Keep an operator-visible exception rather than silently booking the wrong amount.
    const event = (q.events ||= []).find(e => e.gatewayId === pay.id && e.type === 'held');
    if (!event) {
      q.events.push({ at: now(), type: 'held', gatewayId: pay.id, text: `Payment needs bank reconciliation: ${reason}` });
      db.save();
    }
    return { review: true };
  }
  if (!r?.gatewayId || r.gateway !== 'razorpay' || (notes.quote_id && notes.quote_id !== q.id) ||
      (notes.request_id && notes.request_id !== r.id)) return reconcile('request does not match');
  const validCharge = p => p?.id === pay.id && p.status === 'captured' && p.currency === 'INR' &&
    Number.isSafeInteger(p.amount) && p.amount > 0 && p.amount === r.amount * 100;
  if (!validCharge(pay)) return reconcile('capture, currency or amount does not match');
  if (!qrc?.id) {
    // Notes locate a candidate; the provider, not the notes, proves QR ownership.
    if (!RZP_ID || !RZP_SECRET) return reconcile('QR lookup not configured');
    const response = await fetch(`https://api.razorpay.com/v1/payments/qr_codes/${encodeURIComponent(r.gatewayId)}/payments`, {
      redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { Authorization: 'Basic ' + Buffer.from(`${RZP_ID}:${RZP_SECRET}`).toString('base64') },
    });
    if (!response.ok) throw bad('Payment provider lookup unavailable', 502);
    const list = await response.json();
    if (!Array.isArray(list.items) || !list.items.some(validCharge)) return reconcile('QR association not confirmed');
  }
  if (quotes.some(q => q.payments?.some(p => p.gatewayId === pay.id))) return { duplicate: true };
  if (r.status === 'paid' || r.amount > balanceOf(q)) return reconcile('already credited or balance changed');
  const amount = r.amount;
  recordPayment(q, { amount, mode: 'Razorpay', ref: pay.acquirer_data?.rrn || pay.id, by: 'razorpay', requestId: r.id, gatewayId: pay.id });
  r.status = 'paid'; r.paidAt = now();
  db.save();
  return { ok: true, invoice: q.invoiceNumber, amount };
}

module.exports = { DEFAULT_TERMS, termsOf, currentTerms, validateTerms, settings, schedule, nextDue, balanceOf, refresh, recordPayment, createRequest, view, claim, verifyClaim, razorpayWebhook, gateway, MODES, UPI_ID, normUtr, utrTaken };
