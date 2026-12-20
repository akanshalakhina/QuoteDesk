// Optional contract for a merchant's bank/PSP adapter, not a banking API.
// A payer's browser is never a source of payment confirmation. The adapter
// must attest final credits, in bank order, for the original QR reference.
const crypto = require('node:crypto');
const db = require('./db');
const pay = require('./payments');
const ledger = require('./ledger');
const { bad } = require('./security');
const configured = () => db.isPrimary() && Buffer.byteLength(process.env.QD_BANK_FEED_KEY || '') >= 32;
const validRef = s => typeof s === 'string' && /^[a-z\d._-]{4,40}$/i.test(s);
const date = () => new Date().toISOString();

function readSigned(raw, headers) {
  if (!configured()) throw bad('Bank feed not connected', 404);
  const stamp = headers['x-qd-time'];
  const signature = headers['x-qd-signature'];
  if (!/^\d{10}$/.test(stamp || '') || Math.abs(Date.now() / 1000 - Number(stamp)) > 300 ||
      !/^[a-f\d]{64}$/.test(signature || '')) throw bad('Invalid bank delivery', 403);
  const digest = crypto.createHmac('sha256', process.env.QD_BANK_FEED_KEY).update(`${stamp}.${raw}`).digest();
  if (!crypto.timingSafeEqual(digest, Buffer.from(signature, 'hex'))) throw bad('Invalid bank delivery', 403);
  let report;
  try { report = JSON.parse(raw); } catch { throw bad('Invalid bank report'); }
  if (!report || report.currency !== 'INR' || !validRef(report.reference) || typeof report.destination !== 'string' || !pay.UPI_ID.test(report.destination) ||
      !Array.isArray(report.credits) || !report.credits.length || report.credits.length > 50) throw bad('Invalid bank report');
  return report;
}

function recordExtra(q, r, credit, reason, actor = 'bank') {
  const amount = credit.paise / 100;
  // Link the exception to the journal without putting the statement reference
  // in the journal ID. Repeated deliveries are identified by bankRef, not this ID.
  const row = { requestId: r.id, gateway: 'upi', bankRef: credit.bankRef,
    paymentId: `bank:${crypto.randomUUID()}`, amount, at: credit.at, reason, status: 'review' };
  (q.duplicateCharges ||= []).push(row);
  ledger.record(db.load(), q, 'credit-review', amount, actor, row.paymentId);
  (q.events ||= []).push({ at: date(), type: 'held', text: `Additional credit on ${r.ref}. ${reason}. Check the bank before refunding.` });
}

function receive(raw, headers) {
  const report = readSigned(raw, headers);
  const store = db.load();
  const q = store.quotes.find(row => row.payRequests?.some(x => x.ref === report.reference && x.gateway === 'upi'));
  const r = q?.payRequests.find(x => x.ref === report.reference && x.gateway === 'upi');
  if (!q?.invoiceNumber || !r || pay.destination(r) !== report.destination.toLowerCase()) throw bad('Unmatched bank report', 409);
  const credits = report.credits.map(item => {
    const time = Date.parse(item?.at);
    if (!validRef(item?.bankRef) || !Number.isSafeInteger(item.paise) || item.paise < 1 || item.paise > 1e12 ||
        item.state !== 'settled' || !Number.isFinite(time) || time > Date.now() + 60000 || time < Date.parse(r.createdAt) - 60000) {
      throw bad('Only time-stamped, settled bank credits are accepted');
    }
    return { at: new Date(time).toISOString(), bankRef: pay.normUtr(item.bankRef), paise: item.paise };
  }).sort((a, b) => a.at.localeCompare(b.at));
  let booked = 0;
  let review = 0;
  for (const credit of credits) {
    const old = q.payments?.find(p => p.requestId === r.id && pay.normUtr(p.ref) === credit.bankRef) ||
      q.duplicateCharges?.find(p => p.requestId === r.id && p.bankRef === credit.bankRef);
    if (old && Math.round(old.amount * 100) === credit.paise) continue;
    if (old || pay.utrTaken(credit.bankRef)) throw bad('Conflicting bank reference; reconcile before posting.', 409);
    const previous = pay.bankCheck(q);
    const exact = credit.paise === r.amount * 100;
    const tied = credits.some(c => c.at === credit.at && c.bankRef !== credit.bankRef && c.paise === credit.paise);
    const held = q.duplicateCharges?.some(x => x.requestId === r.id && x.awaitingChoice && x.status === 'review');
    const choose = exact && previous === r && (tied || held);
    const reason = !exact ? 'Amount does not match' : choose ? 'Bank order needs confirmation' :
      previous !== r || r.paidBefore !== (q.paidAmount || 0) || pay.nextDue(q)?.due !== r.amount ? 'Already settled or retired' : '';
    if (reason) {
      recordExtra(q, r, credit, reason);
      if (choose) q.duplicateCharges.at(-1).awaitingChoice = true;
      if (previous === r && r.status === 'open') {
        r.status = 'claimed';
        r.claimedAt = date();
      }
      review++;
    } else {
      pay.recordPayment(q, { amount: r.amount, mode: 'UPI', ref: credit.bankRef, date: credit.at, by: 'bank', requestId: r.id });
      r.status = 'paid';
      r.paidAt = credit.at;
      r.closedAt = credit.at;
      booked++;
    }
  }
  if (booked || review) db.save();
  return { booked, review, repeated: credits.length - booked - review };
}

// If settled bank timestamps tie, keep the QR hidden until the merchant
// identifies the first statement entry. Convert that review row into a receipt
// atomically; the bank reference cannot exist in both sets at commit time.
function reconcile(q, body) {
  const r = pay.bankCheck(q);
  const choices = (q.duplicateCharges || []).filter(row => row.requestId === r?.id && row.status === 'review');
  if (!choices.length) return pay.verifyClaim(q, body);
  if (!body.approve) throw bad('Reconcile the reported bank credits before closing this code.');
  const winner = choices.find(row => row.awaitingChoice && row.bankRef === pay.normUtr(body.bankRef));
  if (!winner || body.requestId !== r.id || winner.amount !== r.amount || r.amount !== pay.nextDue(q)?.due) {
    throw bad('Identify the first full bank credit or resolve the outstanding returns first.');
  }
  q.duplicateCharges = q.duplicateCharges.filter(row => row !== winner);
  // A failed check discards the entire business transaction.
  const settled = pay.verifyClaim(q, body);
  for (const row of choices) delete row.awaitingChoice;
  ledger.record(db.load(), q, 'credit-reconciled', winner.amount, 'admin', winner.paymentId);
  return settled;
}

// A plain UPI QR cannot notify the app of a second debit. Finance can
// identify a distinct statement credit after checking the original request.
// This is an exception record, never a receipt or an instruction to refund.
function holdExtra(q, body) {
  const r = q.payRequests?.find(row => row.id === body.requestId && row.gateway === 'upi');
  if (!q.invoiceNumber || !r || !['paid', 'rejected'].includes(r.status)) {
    throw bad('Verify the original QR against the bank statement first.');
  }
  if (body.confirmed !== true || !validRef(body.bankRef) || typeof body.amount !== 'string' ||
      !/^\d{1,11}(?:\.\d{1,2})?$/.test(body.amount)) {
    throw bad('Confirm the separate credit, its amount and the bank statement reference.');
  }
  const [whole, part = ''] = body.amount.split('.');
  const paise = Number(whole) * 100 + Number(part.padEnd(2, '0'));
  if (paise < 1 || paise > 1e12) throw bad('Check the amount credited.');
  const bankRef = pay.normUtr(body.bankRef);
  const existing = q.duplicateCharges?.find(row => row.gateway === 'upi' && row.bankRef === bankRef);
  if (existing?.requestId === r.id && Math.round(existing.amount * 100) === paise) return;
  if (pay.utrTaken(bankRef)) throw bad('This bank entry is already recorded. Reconcile it before continuing.', 409);
  recordExtra(q, r, { bankRef, paise, at: date() }, 'Separate credit confirmed by the administrator', 'admin');
}

// This records a completed return. It never initiates a transfer.
function recordReturn(q, body) {
  const extra = q.duplicateCharges?.find(row => row.gateway === 'upi' && row.paymentId === body.paymentId);
  if (!extra || !validRef(body.refundId) || body.confirmed !== true) throw bad('Confirm the bank return and its statement reference.');
  if (extra.awaitingChoice) throw bad('Confirm which bank credit was first before recording returns.');
  const ref = pay.normUtr(body.refundId);
  if (extra.status === 'processed' && extra.refundId === ref) return;
  if (extra.status !== 'review' || pay.utrTaken(ref)) throw bad('Review the existing bank return first.', 409);
  Object.assign(extra, { status: 'processed', refundId: ref, returnedAt: date() });
  ledger.record(db.load(), q, 'credit-returned', extra.amount, 'admin', extra.paymentId);
  (q.events ||= []).push({ at: date(), type: 'info', text: 'A separate bank return was confirmed for an extra credit.' });
  db.save();
}
module.exports = { configured, receive, reconcile, holdExtra, recordReturn };
