// Accounting invariants run on the complete locked snapshot, not just one
// HTTP handler. Keep permanent ledger identities independent of webhook TTLs.
const { digest, audit } = require('./operations');
const normalizeRef = value => String(value || '').replace(/\s/g, '').toUpperCase();
const conflict = message => Object.assign(new Error(message), { code: 409 });

function uniqueIndex(label) {
  const values = new Set();
  return value => {
    if (!value) return; // old data may have no provider ID or reference
    if (values.has(value)) throw conflict(`Duplicate ${label}. Check the ledger before continuing.`);
    values.add(value);
  };
}

function validate(store) {
  const quoteId = uniqueIndex('quote ID');
  const quoteNumber = uniqueIndex('quotation number');
  const invoiceNumber = uniqueIndex('invoice number');
  const paymentId = uniqueIndex('payment ID');
  const operation = uniqueIndex('payment confirmation');
  const gatewayId = uniqueIndex('provider payment');
  const qrId = uniqueIndex('provider QR');
  const reference = uniqueIndex('bank reference');
  const settledRequest = uniqueIndex('settled request');
  for (const q of store.quotes) {
    quoteId(q.id);
    quoteNumber(q.number);
    invoiceNumber(q.invoiceNumber);
    let sum = 0;
    for (const payment of q.payments || []) {
      paymentId(payment.id);
      operation(payment.operation);
      gatewayId(payment.gatewayId);
      reference(normalizeRef(payment.ref));
      settledRequest(payment.requestId);
      if (!Number.isSafeInteger(payment.amount) || payment.amount <= 0) throw conflict('Invalid payment amount.');
      sum += payment.amount;
    }
    for (const row of q.duplicateCharges || []) {
      gatewayId(row.paymentId);
      if (row.gateway === 'upi') {
        reference(normalizeRef(row.bankRef));
        reference(normalizeRef(row.refundId));
      }
    }
    for (const request of q.payRequests || []) {
      qrId(request.gatewayId);
      if (request.status === 'claimed') reference(normalizeRef(request.utr));
    }
    if (q.invoiceNumber && (!Number.isSafeInteger(q.pricing?.total) || q.pricing.total < 0)) {
      throw conflict('Invalid invoice total.');
    }
    if (!Number.isSafeInteger(sum) || sum !== (q.paidAmount ?? 0) || (sum && (!q.invoiceNumber || sum > q.pricing.total))) {
      throw conflict('Invoice receipts do not reconcile. Review the ledger.');
    }
    if (q.status === 'paid' && (!q.invoiceNumber || q.paidAmount !== q.pricing?.total)) {
      throw conflict('Paid status does not match the invoice total.');
    }
  }
  verifyJournal(store.journal || []);
}

function nextNumber(store, type) {
  const invoice = type === 'invoice';
  const prefix = invoice ? 'INV' : 'QT';
  const pattern = invoice ? /^INV-\d{4}-(\d+)$/ : /^QT-\d{4}-(\d+)$/;
  let last = store.counters[type] ?? 0;
  if (!Number.isSafeInteger(last) || last < 0) throw conflict('Invalid document counter.');
  for (const q of store.quotes) {
    const match = pattern.exec(invoice ? q.invoiceNumber : q.number);
    if (match) last = Math.max(last, Number(match[1]));
  }
  if (!Number.isSafeInteger(last + 1)) throw conflict('Document counter is out of range.');
  store.counters[type] = last + 1;
  return `${prefix}-${new Date().getFullYear()}-${String(last + 1).padStart(4, '0')}`;
}

// This is a consistency chain, not an externally signed or immutable log.
// No customer name, bank reference, account token or address goes into it.
const fingerprint = row => digest('financial-event-v1', row.previous, row.sequence, row.at,
  row.event, row.quoteId, row.invoice, row.amount, row.actor, row.paymentId);
function record(store, q, event, amount, actor, paymentId = null) {
  const journal = store.journal ||= [];
  const row = {
    sequence: journal.length + 1, at: new Date().toISOString(), event,
    quoteId: q.id, invoice: q.invoiceNumber, amount, actor, paymentId,
    previous: journal.at(-1)?.hash || null,
  };
  row.hash = fingerprint(row);
  journal.push(row);
  audit(store, 'finance', `${row.invoice} · ${event} · INR ${amount} · ${actor}`);
}
function verifyJournal(journal) {
  let previous = null;
  for (const [index, row] of journal.entries()) {
    if (row.sequence !== index + 1 || row.previous !== previous || row.hash !== fingerprint(row)) {
      throw conflict('Financial history verification failed.');
    }
    previous = row.hash;
  }
}

// Independent totals for the encrypted business archive. Publication of
// an invoice and collection of money are separate events, not both income.
function manifest(quotes, card, journal) {
  const invoices = quotes.filter(row => row.invoiceNumber);
  return {
    quotes: quotes.length, invoices: invoices.length, services: card.catalog.length,
    payments: invoices.reduce((total, row) => total + (row.payments?.length || 0), 0),
    billed: invoices.reduce((total, row) => total + row.pricing.total, 0),
    paid: invoices.reduce((total, row) => total + (row.paidAmount || 0), 0),
    events: journal.length, head: journal.at(-1)?.hash || null,
  };
}

// Read-only projection. Include any receipts from before journaling without
// appending to, reordering or 'repairing' a business record on page load.
function transactionPage(store, params) {
  const filter = String(params.get('filter') || '').trim().toLowerCase().slice(0, 64);
  const events = store.journal || [];
  const issued = new Set();
  const receipts = new Set();
  const quotes = new Map(store.quotes.map(q => [q.id, q]));
  const rows = [];
  function add(q, event, at, amount, actor, sequence) {
    const invoice = q.invoice || q.invoiceNumber;
    const quoteId = q.quoteId || q.id;
    const number = quotes.get(quoteId)?.number || '';
    if (filter && ![number, invoice, event, event.replaceAll('-', ' '), actor].join(' ').toLowerCase().includes(filter)) return;
    rows.push({ quoteId, number, invoice, event, at, amount, actor, sequence });
  }
  for (const row of events) {
    if (row.event === 'invoice-issued') issued.add(row.quoteId);
    if (row.event === 'payment-recorded') receipts.add(row.quoteId + ':' + row.paymentId);
    add(row, row.event, row.at, row.amount, row.actor, row.sequence);
  }
  for (const q of store.quotes) {
    if (!q.invoiceNumber) continue;
    if (!issued.has(q.id)) add(q, 'invoice-issued', q.invoicedAt || q.acceptedAt || q.createdAt, q.pricing.total, 'earlier record', 0);
    for (const item of q.payments || []) {
      if (!receipts.has(q.id + ':' + item.id)) add(q, 'payment-recorded', item.recordedAt || item.at, item.amount, 'earlier record', 0);
    }
  }
  rows.sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || b.sequence - a.sequence);
  const page = Math.max(1, Math.min(Math.ceil(rows.length / 40), parseInt(params.get('page'), 10) || 1));
  return { rows: rows.slice((page - 1) * 40, page * 40), total: rows.length, page };
}

module.exports = { transactionPage, manifest, normalizeRef, validate, nextNumber, record, verifyJournal };
