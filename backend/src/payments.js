// A checkout belongs to one invoice and the exact balance shown when it was opened.
// Razorpay confirms captures; plain UPI needs an independent bank check by the team.
const crypto = require('crypto');
const QR = require('qrcode');
const db = require('./db');
const ops = require('./operations');
const ledger = require('./ledger');
const { providerFetch, qrImage } = require('./urls');

const bad = (msg, code = 400) => Object.assign(new Error(msg), { code });
const now = () => new Date().toISOString();
const inr = (n) => '₹' + Math.round(n).toLocaleString('en-IN');

const RZP_ID = (process.env.RAZORPAY_KEY_ID || '').trim();
const RZP_SECRET = (process.env.RAZORPAY_KEY_SECRET || '').trim();
const RZP_WEBHOOK = (process.env.RAZORPAY_WEBHOOK_SECRET || '').trim();
// The deployment merchant belongs to the original business only. New
// businesses must set their own receiving address before accepting payments.
const merchantConfigured = () => !!(db.isPrimary() && RZP_ID && RZP_SECRET);
const razorpayReady = () => merchantConfigured() && !!RZP_WEBHOOK;
function gateway() {
  if (!db.isPrimary()) return 'upi';
  const mode = db.load().settings?.payment?.qrMode;
  if (mode === 'upi' || mode === 'razorpay') return mode;
  return merchantConfigured() ? 'razorpay' : 'upi';
}

const QR_MINUTES = Array.from({ length: 9 }, (_, i) => i + 2);
const refundsConfigured = () => process.env.RAZORPAY_AUTO_REFUND_DUPLICATES === 'true' && razorpayReady();
const autoRefund = () => refundsConfigured() && db.load().settings?.payment?.refundPolicy !== 'review';
function duration(input, mode = gateway()) {
  const seconds = input.qrSeconds == null ? null : Number(input.qrSeconds);
  const minutes = Number(input.qrMinutes ?? 10);
  if (seconds === null && QR_MINUTES.includes(minutes)) return minutes * 60;
  if (seconds !== null && input.qrMinutes == null) {
    if (seconds === 30 && mode === 'upi') return 30;
    if (QR_MINUTES.includes(seconds / 60)) return seconds;
  }
  throw bad('Choose a QR duration from 2 to 10 minutes, or 30 seconds for direct UPI.');
}
const MODES = ['UPI', 'Bank transfer', 'Cash', 'Cheque', 'Card', 'Razorpay'];

// Payment settings live in storage, so the admin can change them from the Admin panel without a developer
function settings() {
  const p = db.load().settings?.payment || {};
  const qrMinutes = QR_MINUTES.includes(p.qrMinutes) ? p.qrMinutes : 10;
  const qrSeconds = p.qrSeconds === 30 && gateway() === 'upi' ? 30 : qrMinutes * 60;
  return {
    version: p.version || 'initial',
    upiId: p.upiId ?? (db.isPrimary() ? (process.env.UPI_ID || '').trim().toLowerCase() : ''),
    payeeName: p.payeeName ?? (db.isPrimary() ? (process.env.UPI_PAYEE_NAME || '').trim() : ''),
    qrMinutes: qrSeconds / 60, qrSeconds, refundsConfigured: refundsConfigured(),
    refundPolicy: autoRefund() ? 'verified' : 'review',
  };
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
    const amount = i === ms.length - 1 ? t - assigned : Math.min(t - assigned, Math.round(t * m.pct / 100));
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
  for (const r of q.payRequests || []) if (r.status === 'open' && Date.now() >= Date.parse(r.expiresAt)) { r.status = 'expired'; changed = true; }
  return changed;
}

// Rendering an invoice must never mutate an open request, queue mail or
// advance a financial record. Only explicit write operations commit transitions.
function displaySnapshot(q) {
  const expired = r => r.status === 'open' && Date.now() >= Date.parse(r.expiresAt);
  if (!q.payRequests?.some(expired)) return q;
  return { ...q, payRequests: q.payRequests.map(r => expired(r) ? { ...r, status: 'expired' } : r) };
}

const normUtr = ledger.normalizeRef;
// A UTR / transaction id can belong to one payment on one invoice only
function utrTaken(ref, except) {
  const r = normUtr(ref);
  if (!r) return null;
  for (const q of db.load().quotes) {
    if ((q.payments || []).some((p) => normUtr(p.ref) === r)) return q;
    if (q.duplicateCharges?.some(x => x.gateway === 'upi' && (x.bankRef === r || x.refundId === r))) return q;
    if ((q.payRequests || []).some((x) => x.id !== except && x.status === 'claimed' && normUtr(x.utr) === r)) return q;
  }
  return null;
}

function recordPayment(q, { amount, mode = 'UPI', ref = '', date, by = 'team', requestId = null, gatewayId = null, operation }) {
  amount = Number(amount);
  if (!Number.isSafeInteger(amount) || amount <= 0) throw bad('Enter the amount received in whole rupees.');
  const balance = balanceOf(q);
  if (amount > balance) throw bad(`That is more than the balance due of ${inr(balance)}`);
  if (!MODES.includes(mode)) throw bad('Choose how the money was paid');
  if (ref && (normUtr(ref).length > 40 || utrTaken(ref, requestId))) throw bad('Check the transaction reference. It must be unique.');
  if (gatewayId && db.load().quotes.some(row => row.payments?.some(p => p.gatewayId === gatewayId))) {
    throw bad('This provider payment has already been recorded.');
  }
  if (requestId && q.payments?.some(p => p.requestId === requestId)) throw bad('This request was already settled.');
  const at = date && !Number.isNaN(Date.parse(date)) && Date.parse(date) <= Date.now() + 864e5 ? new Date(date).toISOString() : now();
  const before = nextDue(q);
  const pending = unresolved(q);
  if (by !== 'razorpay' && pending && pending.id !== requestId) {
    throw bad('Check the previous QR in Payments before recording another payment.');
  }
  q.paidAmount = (q.paidAmount || 0) + amount;
  const pay = { id: crypto.randomBytes(5).toString('hex'), at, recordedAt: now(), amount, mode, ref: normUtr(ref).slice(0, 40), by, requestId, gatewayId, milestone: before?.label || '' };
  if (operation) pay.operation = operation;
  q.payments = [...(q.payments || []), pay];
  ledger.record(db.load(), q, 'payment-recorded', amount, by === 'bank' ? 'bank' : by === 'razorpay' ? 'provider' : 'admin', pay.id);
  (q.events ||= []).push({ at: now(), type: 'paid', text: `Payment of ${inr(amount)} received by ${mode}${by === 'razorpay' ? ', confirmed by Razorpay' : by === 'bank' ? ', bank confirmed' : by === 'client' ? ', reported by client and verified' : ''}` });
  if (q.paidAmount >= q.pricing.total) { q.status = 'paid'; q.paidAt = now(); q.events.push({ at: now(), type: 'paid', text: 'Fully paid' }); }
  for (const r of q.payRequests || []) if (r.status === 'open' && !requestId) r.status = 'cancelled'; // money came another way
  return pay;
}

// A timeout is not proof that no one paid. Keep a pending request until the
// provider (or, for direct transfers, the bank statement) gives a final answer.
function unresolved(q) {
  const rows = q.payRequests || [];
  const claim = rows.find(r => r.status === 'claimed');
  if (claim) return claim;
  const last = rows.findLast(r => ['open', 'creating', 'unknown', 'expired', 'checking'].includes(r.status) && !r.closedAt && (r.status !== 'expired' || r.requireCheck || r.gateway === 'razorpay'));
  return last || null;
}

function destination(request) {
  if (!request?.upi || request.gateway !== 'upi') return '';
  try {
    const address = new URL(request.upi).searchParams.get('pa');
    return UPI_ID.test(address) && (!request.destination || request.destination === address.toLowerCase()) ? address.toLowerCase() : '';
  } catch { return ''; }
}

function bankCheck(q) {
  const pending = unresolved(q);
  return pending && pending.gateway === 'upi' ? pending : null;
}

function confirmSnapshot(q, expectedPaid) {
  if (!Number.isSafeInteger(expectedPaid) || expectedPaid !== (q.paidAmount || 0)) {
    throw bad('The invoice balance changed. Refresh this page before continuing.');
  }
}

async function provider(path, { body, key, timeout = 4500 } = {}) {
  // The mode controls new QRs only. Confirm earlier Razorpay captures on their original merchant.
  if (!merchantConfigured()) throw bad('Online payment checks are unavailable. Contact the team.', 503);
  const headers = { Authorization: 'Basic ' + Buffer.from(`${RZP_ID}:${RZP_SECRET}`).toString('base64') };
  if (key) headers['X-Refund-Idempotency'] = key;
  if (body) headers['Content-Type'] = 'application/json';
  let response;
  try {
    response = await providerFetch('razorpay', `https://api.razorpay.com/v1/payments/${path}`, {
      method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined,
      redirect: 'error', signal: AbortSignal.timeout(timeout),
    });
    if (response.ok) return await response.json();
  } catch { /* No network response is not a decline. */ }
  const error = bad('Could not confirm the payment provider response. Please check status before trying again.', 502);
  if (response && [400, 401, 403, 404, 422].includes(response.status)) error.declined = true;
  throw error;
}

const qrPath = r => `qr_codes/${encodeURIComponent(r.gatewayId)}`;
async function associatedPayments(r) {
  const list = await provider(`${qrPath(r)}/payments`);
  if (!Array.isArray(list?.items)) throw bad('Payment status is not available yet.', 502);
  return list.items;
}

// A signed notification can arrive before a notification for an earlier capture.
// Prefer the provider's chronology. Only the earliest eligible payment books revenue.
const chronology = (a, b) => (a.created_at || 0) - (b.created_at || 0) || String(a.id).localeCompare(String(b.id));
function matchesCharge(payment, r) {
  return /^pay_[A-Za-z0-9_]+$/.test(payment?.id || '') && payment.status === 'captured' &&
    payment.captured !== false && payment.amount === r.amount * 100 && payment.currency === 'INR' &&
    !payment.refund_status && !payment.amount_refunded;
}

// A deliberate administrator recheck handles delayed notifications after a QR was paid.
async function checkSettled(q, requestId) {
  const r = q.payRequests?.find(item => item.id === requestId && item.status === 'paid' && item.gateway === 'razorpay');
  if (!r?.gatewayId) throw bad('Choose a completed Razorpay code.');
  const items = await associatedPayments(r);
  const original = q.payments?.find(x => x.requestId === r.id && x.by === 'razorpay');
  if (!original || !items.some(item => item.id === original.gatewayId && matchesCharge(item, r))) {
    throw bad('Confirm the original charge with Razorpay before continuing.');
  }
  const extras = items.filter(item => matchesCharge(item, r) && item.id !== original.gatewayId).sort(chronology);
  for (const extra of extras) await applyCapture(q, r, extra, {}, items);
  ops.audit(db.load(), 'finance', `${q.invoiceNumber} · completed QR checked · ${extras.length} other captures`);
  db.save();
}

// Provider timestamps can be coarser than two simultaneous scans. Never
// guess from a payment ID or refund a tied entry without bank evidence.
function candidates(items, r) {
  const confirmed = new Map(items.filter(p => matchesCharge(p, r)).map(p => [p.id, p]));
  const sorted = [...confirmed.values()].sort(chronology);
  const unknown = sorted.some(p => !Number.isSafeInteger(p.created_at) || p.created_at <= 0);
  const tied = sorted.length > 1 && (unknown || sorted[0].created_at === sorted[1].created_at);
  const choices = tied ? sorted.filter(p => unknown || p.created_at === sorted[0].created_at).map(p => p.id) : [];
  return { sorted, choices };
}

function holdOrder(q, r, choices) {
  if (r.status !== 'checking' || JSON.stringify(r.captureReview) !== JSON.stringify(choices)) {
    r.status = 'checking';
    r.captureReview = choices;
    ledger.record(db.load(), q, 'capture-order-review', r.amount, 'provider');
    db.save();
  }
  return reconcile(q, choices[0], 'check the first capture on the merchant statement');
}

async function checkRequest(q, requestId, report = false, options = {}) {
  const expired = refresh(q);
  if (expired) db.save();
  const r = unresolved(q);
  if (!r || r.id !== requestId) return;
  const status = r.status;
  if (r.gateway === 'upi') {
    if (report && ['open', 'expired'].includes(r.status)) {
      r.status = 'claimed';
      r.claimedAt = now();
      (q.events ||= []).push({ at: now(), type: 'info', text: `Client reported ${inr(r.amount)}. Check the receiving bank account for ${r.ref}.` });
      db.save();
    }
    return;
  }
  if (!r.gatewayId) throw bad('QR creation is being checked. Please contact the team before paying.');
  if (options.automatic && !await db.allow('qr-auto-status', ops.digest('qr-check', r.id), 1, 120, 25)) return;
  const [qr, items] = await Promise.all([provider(qrPath(r)), associatedPayments(r)]);
  if (qr?.id !== r.gatewayId) throw bad('Could not confirm this QR. Do not pay again.', 502);
  const { sorted, choices } = candidates(items, r);
  if (choices.length || r.captureReview?.length) {
    const selected = options.winner;
    if (!selected || !choices.includes(selected) || !r.captureReview?.includes(selected)) {
      if (selected) throw bad('Recheck the merchant statement and choose the first verified credit.', 409);
      if (choices.length) return holdOrder(q, r, choices);
      return reconcile(q, r.id, 'first capture needs a consistent provider report');
    }
    const chosen = sorted.find(payment => payment.id === selected);
    const outcome = await applyCapture(q, r, chosen, qr.notes, items);
    if (!outcome.ok) throw bad('Could not reconcile this capture. Check the provider before retrying.');
    delete r.captureReview;
    ledger.record(db.load(), q, 'capture-order-confirmed', r.amount, 'admin');
  }
  for (const payment of sorted) {
    const outcome = await applyCapture(q, r, payment, qr.notes, items);
    if (r.status !== 'paid' && !outcome.ok) break;
  }
  for (const item of items) {
    if (item.status === 'captured' && !matchesCharge(item, r)) reconcile(q, item.id, 'check capture details against the invoice');
  }
  if (r.status === 'paid') return;
  const unsettled = items.some(p => p.status !== 'failed') || qr.close_reason === 'paid' ||
    Number(qr.payments_count_received) > 0 || Number(qr.payments_amount_received) > 0;
  if (unsettled) r.status = 'checking';
  else if (qr.status === 'closed' && Number(qr.payments_count_received) === 0 && Number(qr.payments_amount_received) === 0) {
    r.status = 'closed';
    r.closedAt = now();
  } else if (qr.status !== 'active') {
    throw bad('Waiting for the previous payment status. Do not pay again.', 503);
  }
  if (r.status !== status) db.save();
}

// A lost create response can be matched by an admin from the merchant dashboard.
// This does not accept a payment or reveal an unverified replacement QR.
async function resolveUnknown(q, requestId, gatewayId) {
  const r = unresolved(q);
  if (!r || r.id !== requestId || r.gateway !== 'razorpay' || r.gatewayId || !['creating', 'unknown'].includes(r.status)) {
    throw bad('Refresh this invoice to see its latest status.');
  }
  if (gatewayId) {
    if (!/^qr_[a-zA-Z0-9_]+$/.test(gatewayId)) throw bad('Enter the QR ID from Razorpay.');
    const qr = await provider(`qr_codes/${gatewayId}`);
    if (qr.id !== gatewayId || qr.notes?.quote_id !== q.id || qr.notes?.request_id !== r.id ||
        qr.notes?.invoice !== q.invoiceNumber || qr.payment_amount !== r.amount * 100 ||
        qr.usage !== 'single_use' || qr.fixed_amount !== true) throw bad('This QR does not match the invoice.');
    r.gatewayId = gatewayId;
    r.status = 'checking';
    db.save();
    await checkRequest(q, r.id);
  } else {
    if (!Number.isFinite(Date.parse(r.expiresAt)) || Date.now() < Date.parse(r.expiresAt) + 60000) {
      throw bad('Wait until one minute past expiry, then check Razorpay before retiring this attempt.');
    }
    r.status = 'cancelled';
    r.closedAt = now();
    (q.events ||= []).push({ at: now(), type: 'info', text: `Team checked Razorpay: QR ${r.ref} was not issued. Attempt retired.` });
    db.save();
  }
}

function paymentUri(r) {
  const note = `${r.ref} ${r.milestone}`.slice(0, 50);
  return `upi://pay?pa=${encodeURIComponent(r.destination)}&pn=${encodeURIComponent(r.payeeName)}` +
    `&am=${r.amount.toFixed(2)}&cu=INR&tr=${encodeURIComponent(r.ref)}&tn=${encodeURIComponent(note)}`;
}

async function createRequest(q, by) {
  if (!q.invoiceNumber) throw bad('The tax invoice is not raised yet');
  const due = nextDue(q);
  if (!due) throw bad('This invoice is fully paid');
  refresh(q);
  const previous = unresolved(q);
  if (previous) {
    if (previous.status === 'open' && previous.amount === due.due &&
        (previous.paidBefore == null || previous.paidBefore === (q.paidAmount || 0))) return previous;
    if (previous.gateway === 'razorpay' && previous.status === 'expired') {
      await checkRequest(q, previous.id);
      if (previous.status === 'paid') {
        await db.flush(); // persist the confirmation even though no new QR can be issued
        throw bad('Payment received. Refresh your invoice to see the updated balance.');
      }
    }
    if (unresolved(q)) {
      // Persist 'checking' or 'expired' before refusing a second attempt.
      db.save();
      await db.flush();
      throw bad('The previous payment is awaiting confirmation. Do not pay again.');
    }
  }
  const today = (q.payRequests || []).filter(r => Date.now() - Date.parse(r.createdAt) < 864e5).length;
  if (today >= 30) throw bad('Too many payment codes today. Please contact us.', 429);
  const set = settings();
  const id = crypto.randomBytes(6).toString('hex');
  const ref = `${q.invoiceNumber.replace(/\W/g, '')}${id.toUpperCase()}`;
  const seconds = set.qrSeconds;
  const req = {
    id, ref, amount: due.due, paidBefore: q.paidAmount || 0, milestone: due.label, requireCheck: true,
    createdAt: now(), expiresAt: new Date(Date.now() + seconds * 1000).toISOString(),
    by, gateway: gateway(), status: 'open', invoice: q.invoiceNumber,
  };
  const note = `${q.invoiceNumber} ${due.label}`;
  if (req.gateway === 'razorpay') {
    if (!razorpayReady()) throw bad('Online payments are awaiting merchant and webhook setup. Contact the team.', 503);
    // Persist the reservation before crossing the network. If the worker stops, a
    // subsequent click cannot create a second QR while the first may still exist.
    req.status = 'creating';
    (q.payRequests ||= []).push(req);
    db.save();
    await db.flush();
    try {
      const closeBy = Math.floor(Date.parse(req.expiresAt) / 1000);
      // Allow for transit time at the provider's 120-second lower bound. The UI
      // still hides the QR at the chosen time; never renew before provider closure.
      const providerClose = seconds === 120 ? Math.ceil(Date.now() / 1000) + 125 : closeBy;
      const out = await provider('qr_codes', { body: {
        type: 'upi_qr', name: note.slice(0, 40), usage: 'single_use', fixed_amount: true,
        payment_amount: req.amount * 100, description: note.slice(0, 120), close_by: providerClose,
        notes: { quote_id: q.id, request_id: id, invoice: q.invoiceNumber },
      } });
      const image = qrImage(out?.image_url);
      if (!/^qr_[a-z0-9_]+$/i.test(out?.id) || !image ||
          out.status !== 'active' || out.usage !== 'single_use' || out.fixed_amount !== true || out.payment_amount !== req.amount * 100) {
        throw bad('Could not confirm a single-use QR. Contact the team.', 502);
      }
      req.gatewayId = out.id;
      req.image = image;
      req.status = 'open';
    } catch (error) {
      req.status = error.declined ? 'failed' : 'unknown';
      (q.events ||= []).push({ at: now(), type: 'held', text: `QR ${ref}: ${error.declined ? 'creation declined' : 'check creation status in Razorpay before retrying'}` });
      db.save();
      await db.flush(); // keep the uncertain provider outcome for reconciliation
      throw error;
    }
  } else {
    if (!UPI_ID.test(set.upiId)) throw bad('UPI ID is not set yet. The admin can add it in Admin → Payments.');
    req.destination = set.upiId.toLowerCase();
    req.payeeName = set.payeeName || 'Payee';
    req.upi = paymentUri(req);
    (q.payRequests ||= []).push(req);
  }
  (q.events ||= []).push({ at: now(), type: 'info', text: `QR ${ref} for ${inr(req.amount)} (${due.label}) opened for ${seconds === 30 ? '30 seconds' : (seconds / 60) + ' min'}` });
  return req;
}

// What the client page / dashboard needs to draw a request
async function view(q, r) {
  if (!r) return null;
  if (r !== unresolved(q) || r.status !== 'open' || !(Date.parse(r.expiresAt) > Date.now()) ||
      !q.invoiceNumber || (r.invoice && r.invoice !== q.invoiceNumber) || r.amount !== nextDue(q)?.due ||
      (r.paidBefore != null && r.paidBefore !== (q.paidAmount || 0))) {
    throw bad('This QR is not active. Refresh the invoice to check the current payment.', 409);
  }
  if (r.invoice) {
    const ref = `${q.invoiceNumber.replace(/\W/g, '')}${r.id.toUpperCase()}`;
    const consistent = r.gateway === 'upi'
      ? !r.image && r.destination && r.payeeName && r.upi === paymentUri(r)
      : r.gateway === 'razorpay' && r.gatewayId && !r.upi;
    if (ref !== r.ref || !consistent) throw bad('Recheck the payment details with the issuer before paying.', 409);
  }
  const image = qrImage(r.image);
  const upi = r.upi || null;
  let upiId = null;
  if (upi) {
    const url = new URL(upi);
    upiId = url.searchParams.get('pa');
    const unique = ['pa', 'am', 'cu'].every(key => url.searchParams.getAll(key).length === 1);
    if ((r.destination && (!destination(r) || url.searchParams.getAll('tr').length !== 1 || url.searchParams.get('tr') !== r.ref)) || !upi.startsWith('upi://pay?') || url.hash || !unique || !UPI_ID.test(upiId) ||
        url.searchParams.get('cu') !== 'INR' || url.searchParams.get('am') !== r.amount.toFixed(2)) {
      throw bad('The payment link is unavailable. Please contact the team.', 502);
    }
  }
  if (!upi && !image) throw bad('The payment image is unavailable. Please contact the team.', 502);
  const qr = upi ? await QR.toString(upi, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }) : null;
  return {
    id: r.id, ref: r.ref, amount: r.amount, milestone: r.milestone, status: r.status, expiresAt: r.expiresAt,
    upi, image, qr, gateway: r.gateway, upiId,
  };
}

// Customers report payment with a button. Only the administrator reconciles a bank entry.
function verifyClaim(q, body) {
  const r = (q.payRequests || []).find((x) => x.id === String(body.requestId || ''));
  if (!r || !['claimed', 'open', 'expired'].includes(r.status) || r.gateway === 'razorpay') {
    throw bad('Nothing to verify for this payment');
  }
  if (typeof body.approve !== 'boolean') throw bad('Choose whether the deposit is confirmed');
  if (body.approve) {
    if (r.amount > balanceOf(q)) throw bad('Balance changed. Reconcile this payment with your bank before recording it.');
    const amount = r.amount;
    const ref = String(body.bankRef || '').trim();
    if (!/^[a-zA-Z0-9._-]{4,40}$/.test(ref)) throw bad('Use the bank reference from the verified deposit.');
    if (r.paidBefore != null) confirmSnapshot(q, r.paidBefore);
    recordPayment(q, { amount, mode: 'UPI', ref, by: 'team', requestId: r.id });
    r.status = 'paid'; r.paidAt = now();
  } else {
    if (Date.now() < Date.parse(r.expiresAt)) throw bad('Wait for the QR to expire and check the bank before retiring it.');
    r.status = 'rejected'; r.rejectedAt = now();
    ledger.record(db.load(), q, 'deposit-declined', r.amount, 'admin');
    (q.events ||= []).push({ at: now(), type: 'held', text: `Bank checked: no deposit for ${r.ref || r.id}. Code retired.` });
  }
  return r;
}

// Only a separate, confirmed capture on the same QR can be refunded. A delivery
// retry of the original event never creates a second payment or a refund.
function reconcile(q, paymentId, reason) {
  const events = (q.events ||= []);
  if (!events.some(e => e.gatewayId === paymentId && e.type === 'held')) {
    events.push({ at: now(), type: 'held', gatewayId: paymentId, text: `Payment needs reconciliation: ${reason}` });
    db.save();
  }
  return { review: true };
}

function applyRefundState(q, row, refund) {
  if (!refund?.id || refund.payment_id !== row.paymentId || refund.amount !== row.amount * 100 ||
      refund.currency !== 'INR' || !['processed', 'pending', 'failed'].includes(refund.status)) return false;
  if (row.refundId && row.refundId !== refund.id) return false;
  if (row.status === 'processed' || row.status === refund.status || (row.status === 'failed' && refund.status === 'pending')) return true;
  row.status = refund.status;
  row.refundId = refund.id;
  ledger.record(db.load(), q, `refund-${refund.status}`, row.amount, 'provider');
  row.updatedAt = now();
  q.events.push({ at: now(), type: 'info', text: `Duplicate charge refund ${refund.status}: ${inr(row.amount)} · ${refund.id}` });
  db.save();
  return true;
}

async function duplicateCapture(q, r, p, items) {
  const first = q.payments?.find(x => x.requestId === r.id && x.by === 'razorpay' && x.gatewayId && x.amount === r.amount);
  if (!first || first.gatewayId === p.id) return reconcile(q, p.id, 'no distinct original capture');
  const refunds = (q.duplicateCharges ||= []);
  const existing = refunds.find(x => x.paymentId === p.id);
  if (existing) return { duplicate: true, refund: existing.status };
  const row = { paymentId: p.id, originalId: first.gatewayId, at: now(), requestId: r.id, amount: r.amount, status: 'review' };
  refunds.push(row);
  ledger.record(db.load(), q, 'extra-charge-review', row.amount, 'provider');
  reconcile(q, p.id, `extra charge ${p.id} for QR ${r.ref || r.id}; not added to revenue`);
  db.save();
  if (!autoRefund()) return { review: true, refund: row.status };
  // Never refund on notes alone. Check both charges against the provider's own
  // list. Only a full, untouched second charge is eligible, never the original.
  try {
    const captures = items || await associatedPayments(r);
    const eligible = captures.filter(c => matchesCharge(c, r) && c.amount_refunded === 0).sort(chronology);
    const original = eligible.find(c => c.id === first.gatewayId);
    const extra = eligible.find(c => c.id === p.id);
    // Missing or tied timestamps are not sufficient to return a customer's money automatically.
    if (!original || !extra || eligible[0].id !== original.id || !Number.isSafeInteger(original.created_at) ||
        !Number.isSafeInteger(extra.created_at) || original.created_at >= extra.created_at) {
      return { review: true, refund: row.status };
    }
    row.status = 'submitting';
    db.save();
    await db.flush();
    const refund = await provider(`${encodeURIComponent(p.id)}/refund`, {
      body: { amount: r.amount * 100, speed: 'normal', notes: { invoice: q.invoiceNumber, reason: 'Duplicate QR payment' } },
      key: `qd-duplicate-${p.id}`,
    });
    if (!applyRefundState(q, row, refund)) row.status = 'check-provider';
  } catch {
    // An ambiguous refund response is not a failure. Never send a second refund.
    row.status = 'check-provider';
  }
  db.save();
  return { review: row.status !== 'processed', refund: row.status };
}

async function applyCapture(q, r, p, qrNotes = {}, items = null) {
  if (!/^pay_[a-zA-Z0-9_]+$/.test(p?.id || '')) return { ignored: 'missing payment identity' };
  const booked = db.load().quotes.some(x => x.payments?.some(y => y.gatewayId === p.id) || x.duplicateCharges?.some(y => y.paymentId === p.id));
  if (booked) return { duplicate: true };
  if (!r?.gatewayId || r.gateway !== 'razorpay') return reconcile(q, p.id, 'request does not match');
  for (const notes of [p.notes, qrNotes]) {
    if ((notes?.quote_id && notes.quote_id !== q.id) || (notes?.request_id && notes.request_id !== r.id) ||
        (notes?.invoice && notes.invoice !== q.invoiceNumber)) return reconcile(q, p.id, 'request does not match');
  }
  if (p.status !== 'captured' || p.captured === false || p.currency !== 'INR' || !Number.isSafeInteger(p.amount) || p.amount <= 0 ||
      p.amount !== r.amount * 100 || p.amount_refunded > 0 || p.refund_status) {
    return reconcile(q, p.id, 'capture status, currency or amount does not match');
  }
  if (r.status === 'paid') return duplicateCapture(q, r, p, items);
  if (!['open', 'expired', 'checking', 'claimed'].includes(r.status) || r.amount > balanceOf(q) ||
      (r.paidBefore != null && (r.paidBefore !== (q.paidAmount || 0) || r.amount !== nextDue(q)?.due))) {
    return reconcile(q, p.id, 'QR retired or balance changed');
  }
  const ref = p.acquirer_data?.rrn || p.id;
  if (utrTaken(ref, r.id)) return reconcile(q, p.id, 'bank reference already recorded');
  recordPayment(q, { amount: r.amount, mode: 'Razorpay', ref, by: 'razorpay', requestId: r.id, gatewayId: p.id });
  r.status = 'paid';
  r.paidAt = now();
  // The merchant code is single-use and closes on payment. Retire it locally too.
  r.closedAt = r.paidAt;
  delete r.image;
  db.save();
  return { ok: true, invoice: q.invoiceNumber, amount: r.amount };
}

// Known signed captures and provider lookups share the same accounting path.
async function razorpayWebhook(raw, headers) {
  if (!RZP_WEBHOOK) throw bad('RAZORPAY_WEBHOOK_SECRET is not set', 401);
  const sig = String(headers['x-razorpay-signature'] || '');
  const want = crypto.createHmac('sha256', RZP_WEBHOOK).update(raw).digest('hex');
  if (!/^[a-f0-9]{64}$/.test(sig) || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) throw bad('Signature does not match', 401);
  // Key receipts to the signed bytes, never to an unverified transport header.
  const key = ops.digest('razorpay', raw);
  const store = db.load();
  if (ops.received(store, key)) return { duplicate: true };
  const result = await processEvent(ops.parseEvent(raw));
  // Inconclusive lookups must remain retryable. A later verified capture
  // can resolve a review even when the original event body is unchanged.
  if (result.ok || result.duplicate || result.refund) {
    ops.remember(store, key);
    db.save();
  }
  return result;
}

async function processEvent(evt) {
  const quotes = db.load().quotes;
  if (['refund.created', 'refund.processed', 'refund.failed'].includes(evt.event)) {
    const refund = evt.payload?.refund?.entity;
    const q = quotes.find(x => x.duplicateCharges?.some(y => y.paymentId === refund?.payment_id));
    const row = q?.duplicateCharges?.find(x => x.paymentId === refund.payment_id);
    return row && applyRefundState(q, row, refund) ? { ok: true } : { ignored: 'unmatched refund' };
  }
  const p = evt.payload?.payment?.entity;
  const qr = evt.payload?.qr_code?.entity;
  if (!p || !['qr_code.credited', 'payment.captured'].includes(evt.event)) return { ignored: 'unsupported event' };
  const q = qr?.id ? quotes.find(x => x.payRequests?.some(r => r.gatewayId === qr.id))
    : quotes.find(x => x.id === p.notes?.quote_id);
  if (!q?.invoiceNumber) return { ignored: 'no matching invoice' };
  const r = q.payRequests?.find(x => qr?.id ? x.gatewayId === qr.id : x.id === p.notes?.request_id);
  if (!r?.gatewayId) return reconcile(q, p.id, 'request not linked');
  // A replay never needs a new lookup or another refund attempt.
  if (quotes.some(item => item.payments?.some(payment => payment.gatewayId === p.id) ||
      item.duplicateCharges?.some(charge => charge.paymentId === p.id))) return { duplicate: true };
  if (qr?.id && (r.status === 'paid' || !matchesCharge(p, r))) {
    return applyCapture(q, r, p, qr.notes);
  }
  const items = await associatedPayments(r);
  const match = items.find(x => x.id === p.id && x.amount === p.amount && x.currency === p.currency && x.status === p.status);
  if (!match) {
    if (r.status === 'open' || r.status === 'expired') r.status = 'checking';
    db.save();
    return reconcile(q, p.id, 'QR association not confirmed');
  }
  const { sorted, choices } = candidates(items, r);
  if (r.status !== 'paid' && choices.length) return holdOrder(q, r, choices);
  if (r.captureReview?.length) return reconcile(q, r.id, 'confirm capture order with the merchant first');
  const first = sorted[0];
  if (first && r.status !== 'paid' && first.id !== match.id) {
    const result = await applyCapture(q, r, first, qr?.notes, items);
    if (!result.ok) return reconcile(q, p.id, 'verify the first capture before settling another');
  }
  return applyCapture(q, r, { ...match, notes: p.notes || match.notes }, qr?.notes, items);
}

module.exports = { displaySnapshot, destination, QR_MINUTES, duration, autoRefund, refundsConfigured, checkRequest, checkSettled, resolveUnknown, confirmSnapshot, unresolved, bankCheck, DEFAULT_TERMS, termsOf, currentTerms, validateTerms, settings, schedule, nextDue, balanceOf, refresh, recordPayment, createRequest, view, verifyClaim, razorpayWebhook, gateway, razorpayReady, MODES, UPI_ID, normUtr, utrTaken };
