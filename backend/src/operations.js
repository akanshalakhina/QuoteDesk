// Shared operational metadata. Never store raw webhook bodies, bearer links,
// client email addresses or provider error strings in a receipt or audit row.
const { createHash } = require('node:crypto');
const { isIP } = require('node:net');
const day = 86400000;
const digest = (...fields) => createHash('sha256').update(JSON.stringify(fields)).digest('hex');

function networkLabel(value) {
  const ip = String(value || '').replace(/^::ffff:/, '');
  if (isIP(ip) === 4) return ip.split('.').slice(0, 3).join('.') + '.x';
  if (isIP(ip) === 6) return 'IPv6';
  return '';
}

function safeText(message) {
  return String(message || '')
    .replace(/https?:\/\/\S+/gi, '[link]')
    .replace(/[^\s@]+@[^\s@]+/g, '[address]')
    .replace(/\b(?:bearer|basic)\s+\S+/gi, '[authorization]')
    .replace(/\b(?:password|token|secret|code|otp|authorization|cookie|api[-_]?key)\s*[:=]\s*\S+/gi, '[redacted]')
    .replace(/[\r\n\t]+/g, ' ').slice(0, 240);
}

// Only matched operation names are logged, never request URLs, bodies or raw
// identifiers. Each completed command has start + end times and one outcome.
function activity(store, row, outcome) {
  const at = new Date().toISOString();
  (store.activity ||= []).unshift({ ...row, at, outcome });
}
function activityPage(store, params) {
  const query = (params.get('filter') || '').trim().toLowerCase().slice(0, 64);
  const until = Date.now() - 30 * day;
  const rows = (store.activity || []).filter(row => Date.parse(row.at) >= until &&
    (!query || [row.actor, row.action, row.outcome, row.record, row.ip].join(' ').toLowerCase().includes(query)));
  const page = Math.max(1, Math.min(Math.ceil(rows.length / 40), parseInt(params.get('page'), 10) || 1));
  return { page, total: rows.length, rows: rows.slice((page - 1) * 40, page * 40) };
}

function audit(store, type, message, ip = '') {
  const row = { at: new Date().toISOString(), type, text: safeText(message), ip: networkLabel(ip) };
  store.audit = [row, ...(store.audit || [])].slice(0, 300);
}

// Delivery receipts live beside the business mutation in the workspace
// snapshot. The ledger's permanent payment identities are independent of TTL.
const maxReceipts = 5000;
const fresh = (row, now) => row.until > now;
function received(store, key) {
  const now = Date.now();
  return (store.receipts || []).some(row => row.key === key && fresh(row, now));
}
function remember(store, key, lifetime = 7 * day) {
  const now = Date.now();
  const live = (store.receipts || []).filter(row => fresh(row, now) && row.key !== key);
  store.receipts = [{ key, until: now + lifetime }, ...live.slice(0, maxReceipts - 1)];
}
function parseEvent(raw) {
  let event;
  try { event = JSON.parse(raw); } catch { /* an invalid envelope is not processable */ }
  if (!event || typeof event !== 'object' || Array.isArray(event)) {
    throw Object.assign(new Error('Invalid event envelope'), { code: 400 });
  }
  return event;
}

// Keep message content only while it is eligible for dispatch. Only a
// short delivery status is copied into business records.
function mailStatus(quote, job) {
  if (!quote) return null;
  if (job.kind === 'reminder') return quote.reminders?.find(item => item.delivery?.job === job.key)?.delivery;
  const delivery = job.kind === 'invoice' ? quote.invoiceDelivery : quote.delivery;
  return delivery?.job === job.key ? delivery : null;
}
function expireMail(store, now) {
  if (!store.mailQueue?.length) return;
  store.mailQueue = store.mailQueue.filter(job => {
    if (job.expires > now) return true;
    const quote = store.quotes.find(row => row.id === job.quoteId);
    const delivery = mailStatus(quote, job);
    if (delivery) {
      delivery.status = 'expired';
      delivery.error = 'Delivery window ended. Check with the provider before resending.';
    }
    audit(store, 'mail', 'Pending business email expired without confirmation');
    return false;
  });
}

// Only transient state ages out. Never silently prune business records,
// settlement identities, suppression entries or financial history.
function retain(store, now = Date.now()) {
  expireMail(store, now);
  store.receipts = (store.receipts || []).filter(row => fresh(row, now)).slice(0, maxReceipts);
  if (store.activity) store.activity = store.activity.filter(row => Date.parse(row.at) >= now - 30 * day);
  store.audit = (store.audit || []).filter(row => Date.parse(row.at) >= now - 90 * day).slice(0, 300);
  store.cache = (store.cache || []).filter(row => Date.parse(row.createdAt) >= now - 90 * day).slice(-500);
}

module.exports = { activity, activityPage, mailStatus, expireMail, digest, safeText, networkLabel, audit, received, remember, parseEvent, retain };
