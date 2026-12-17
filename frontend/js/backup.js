// Browser-only business archive. The passphrase never goes to the server.
// Reading the file is a non-destructive check; the live store is never replaced.
const utf8 = new TextEncoder();
const magic = utf8.encode('QDESK01');
const passwordKey = async (phrase, salt) => {
  if (!globalThis.crypto?.subtle) throw new Error('Open the workspace over HTTPS to use backups.');
  if (typeof phrase !== 'string' || phrase.length < 16) throw new Error('Use a separate passphrase of at least 16 characters.');
  const material = await crypto.subtle.importKey('raw', utf8.encode(phrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 600000, hash: 'SHA-256' }, material,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
};
const maximumBytes = 32000000;
const check = condition => {
  if (!condition) throw new Error('The business records do not reconcile. Check the export before continuing.');
};
function distinct(index = new Map()) {
  return (value, record) => {
    check(typeof value === 'string' && value && !index.has(value));
    index.set(value, record);
  };
}

async function journalHead(rows, invoices, receipts) {
  let previous = null;
  for (const [index, row] of rows.entries()) {
    check(row.sequence === index + 1 && row.previous === previous);
    // Totals alone cannot tell which invoice received a payment. Match each
    // posting once, allowing older business records that predate the journal.
    if (row.event === 'invoice-issued') {
      const quote = invoices.get(row.invoice);
      check(quote && quote.id === row.quoteId && quote.pricing.total === row.amount);
      invoices.delete(row.invoice);
    } else if (row.event === 'payment-recorded') {
      const receipt = receipts.get(row.paymentId);
      check(receipt && receipt.quote.id === row.quoteId && receipt.quote.invoiceNumber === row.invoice &&
        receipt.amount === row.amount);
      receipts.delete(row.paymentId);
    }
    const fields = ['financial-event-v1', previous, row.sequence, row.at, row.event,
      row.quoteId, row.invoice, row.amount, row.actor, row.paymentId];
    const hash = await crypto.subtle.digest('SHA-256', utf8.encode(JSON.stringify(fields)));
    previous = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
    check(row.hash === previous);
  }
  return previous;
}

// A separate UPI credit never affects sales totals. Reconstruct the exception
// list from the journal so an omitted credit or missing return is still caught.
function checkBankCredits(quotes, journal) {
  const held = new Map();
  for (const row of journal) {
    if (row.event === 'credit-review') {
      check(row.paymentId && !held.has(row.paymentId));
      held.set(row.paymentId, { row, status: 'review' });
    } else if (row.event === 'credit-reconciled' || row.event === 'credit-returned') {
      const prior = held.get(row.paymentId);
      check(prior?.status === 'review' && prior.row.quoteId === row.quoteId &&
        prior.row.invoice === row.invoice && prior.row.amount === row.amount);
      if (row.event === 'credit-reconciled') held.delete(row.paymentId);
      else prior.status = 'processed';
    }
  }
  for (const quote of quotes) {
    for (const charge of quote.duplicateCharges || []) {
      if (charge.gateway !== 'upi') continue;
      const prior = held.get(charge.paymentId);
      check(prior && prior.row.quoteId === quote.id && prior.row.invoice === quote.invoiceNumber &&
        prior.row.amount === charge.amount && prior.status === charge.status);
      check(quote.payRequests?.some(r => r.id === charge.requestId && r.gateway === 'upi'));
      if (prior.status === 'processed') check(charge.refundId && Number.isFinite(Date.parse(charge.returnedAt)));
      else check(!charge.refundId && !charge.returnedAt);
      held.delete(charge.paymentId);
    }
  }
  check(held.size === 0);
}

async function inspect(records) {
  const { version, quotes, rateCard, counters, at, journal, manifest } = records;
  check(Array.isArray(quotes) && Array.isArray(rateCard?.catalog) && Number.isFinite(Date.parse(at)));
  const basic = { at, quotes: quotes.length, services: rateCard.catalog.length };
  // Old encrypted archives are still readable but carry no control totals.
  if (version === 1) return { ...basic, reconciled: false };
  check(version === 2 && manifest && Array.isArray(journal));
  check(!records.admin && !records.sessions && !records.mailQueue && !records.teamSessions);
  check(Number.isSafeInteger(counters?.invoice) && Number.isSafeInteger(counters?.quote));
  const invoices = new Map(), receipts = new Map();
  const quoteId = distinct(), number = distinct(), invoice = distinct(invoices), payment = distinct(receipts);
  const gateway = distinct(), reference = distinct(), service = distinct(), settledRequest = distinct(), qr = distinct();
  for (const row of rateCard.catalog) service(row.id);
  const totals = { invoices: 0, payments: 0, billed: 0, paid: 0, events: journal.length };
  for (const q of quotes) {
    quoteId(q.id);
    number(q.number);
    check(!q.token && !q.accountKey && !q.payRequests?.some(r => r.upi || r.image));
    check(Number.isSafeInteger(q.pricing?.total) && q.pricing.total >= 0);
    let sum = 0;
    for (const receipt of q.payments || []) {
      payment(receipt.id, { quote: q, amount: receipt.amount });
      if (receipt.requestId) settledRequest(receipt.requestId);
      if (receipt.gatewayId) gateway(receipt.gatewayId);
      if (receipt.ref) reference(receipt.ref.replace(/\s/g, '').toUpperCase());
      check(Number.isSafeInteger(receipt.amount) && receipt.amount > 0);
      sum += receipt.amount;
      totals.payments++;
    }
    for (const charge of q.duplicateCharges || []) {
      if (charge.paymentId) gateway(charge.paymentId);
      if (charge.gateway === 'upi') {
        reference(charge.bankRef.replace(/\s/g, '').toUpperCase());
        if (charge.refundId) reference(charge.refundId.replace(/\s/g, '').toUpperCase());
      }
    }
    for (const request of q.payRequests || []) if (request.gatewayId) qr(request.gatewayId);
    check(sum === (q.paidAmount ?? 0) && sum <= q.pricing.total);
    if (q.status === 'paid') check(q.invoiceNumber && sum === q.pricing.total);
    if (q.invoiceNumber) {
      invoice(q.invoiceNumber, q);
      totals.invoices++;
      totals.billed += q.pricing.total;
      totals.paid += sum;
    } else check(!sum);
  }
  check(Number.isSafeInteger(totals.billed) && Number.isSafeInteger(totals.paid));
  check(counters.invoice >= totals.invoices && counters.quote >= basic.quotes);
  const head = await journalHead(journal, invoices, receipts);
  checkBankCredits(quotes, journal);
  const computed = { ...totals, quotes: basic.quotes, services: basic.services, head };
  for (const [key, value] of Object.entries(computed)) check(manifest[key] === value);
  return { ...basic, ...totals, reconciled: true };
}

export async function pack(records, phrase) {
  await inspect(records);
  const plain = utf8.encode(JSON.stringify(records));
  // File header, salt, IV and AES-GCM tag must also fit the reader's limit.
  if (plain.length + 51 > maximumBytes) throw new Error('This archive is too large. Use a managed database backup.');
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await passwordKey(phrase, salt);
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: magic }, key, plain);
  return new Blob([magic, salt, iv, data], { type: 'application/octet-stream' });
}

// Used in-memory by the verifier and the isolated recovery drill. This is
// not a live import endpoint and cannot write to any application database.
export async function readArchive(file, phrase) {
  if (!file?.size || file.size < 52 || file.size > maximumBytes) throw new Error('Choose a QuoteDesk business backup of at most 32 MB.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!magic.every((v, i) => bytes[i] === v)) throw new Error('Choose a QuoteDesk backup.');
  const key = await passwordKey(phrase, bytes.slice(7, 23));
  let records;
  try {
    const data = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(23, 35), additionalData: magic }, key, bytes.slice(35));
    records = JSON.parse(new TextDecoder().decode(data));
  } catch {
    throw new Error('Cannot read this backup. Check the passphrase and the file.');
  }
  const summary = await inspect(records);
  return { summary, records };
}
export async function verifyArchive(file, phrase) {
  return (await readArchive(file, phrase)).summary;
}
