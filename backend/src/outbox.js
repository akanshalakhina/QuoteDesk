// Business mail only. Administrator codes and security notices are never
// persisted here. A queued job contains the exact payload and idempotency
// key needed to finish an interrupted submission, but no provider key.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const db = require('./db');
const ops = require('./operations');
const { suppression } = require('./emailcheck');
const { providerFetch } = require('./urls');

const apiKey = (process.env.RESEND_API_KEY || '').trim().replace(/^['"]|['"]$/g, '').replace(/^Bearer\s+/i, '');
const mode = apiKey ? 'resend' : 'outbox';
const hosted = Boolean(process.env.RAILWAY_ENVIRONMENT_ID || process.env.VERCEL || process.env.VERCEL_ENV || process.env.VERCEL_TARGET_ENV) ||
  ['production', 'staging'].includes(process.env.NODE_ENV?.trim().toLowerCase());
const retryDelays = [60000, 5 * 60000, 30 * 60000];
const lifetime = 23 * 3600000; // shorter than the provider's 24-hour idempotency window
const issue = (message, code = 400) => Object.assign(new Error(message), { code });
const at = () => new Date().toISOString();

function summary(store) {
  const now = Date.now();
  const queue = store.mailQueue || [];
  return {
    pending: queue.filter(job => job.expires > now).length,
    due: queue.filter(job => job.due <= now && job.expires > now).length,
    expired: queue.filter(job => job.expires <= now).length,
  };
}

function enqueue(quote, kind, message) {
  const store = db.load();
  ops.expireMail(store, Date.now());
  const queue = store.mailQueue ||= [];
  if (hosted && (!apiKey || !process.env.EMAIL_FROM?.trim())) throw issue('Business email is not configured.', 503);
  const [to] = message.to;
  if ([to, message.subject, message.from, message.reply_to].some(field => /[\r\n\u0000]/.test(field || ''))) {
    throw issue('Check the message address or subject.');
  }
  if (suppression(to)) throw issue('Email delivery to this recipient is on hold.');
  if (queue.some(row => row.quoteId === quote.id && row.kind === kind)) {
    throw issue('This email is already queued. Check delivery in Admin.');
  }
  const payload = JSON.stringify(message);
  const bytes = queue.reduce((size, row) => size + Buffer.byteLength(row.payload), Buffer.byteLength(payload));
  if (queue.length >= 100 || bytes > 2 * 1024 * 1024) throw issue('The mail queue is full. Contact the administrator.', 503);
  const job = {
    key: `qd-${kind}-${randomUUID()}`, quoteId: quote.id, kind, mode, payload,
    paid: quote.paidAmount || 0, expires: Date.now() + lifetime, attempts: 0,
  };
  const delivery = { job: job.key, status: 'queued', at: at(), to, error: 'Awaiting email confirmation.' };
  queue.push(job);
  reserve(job, delivery);
  return delivery;
}

function reserve(job, delivery) {
  job.attempts++;
  job.due = Date.now() + (retryDelays[job.attempts - 1] || lifetime);
  delivery.attempts = job.attempts;
  db.save();
  db.afterCommit(() => dispatch(job));
}

// At most one job per explicit administrator retry. No unbounded worker or
// serverless background loop, and no new key on a retry after a timeout.
function retryNext() {
  const store = db.load();
  const now = Date.now();
  ops.expireMail(store, now);
  const job = store.mailQueue?.find(row => row.due <= now && row.attempts <= retryDelays.length);
  if (!job) {
    db.save();
    return null;
  }
  const quote = store.quotes.find(row => row.id === job.quoteId);
  const delivery = ops.mailStatus(quote, job);
  if (!delivery) throw issue('Review the queued message before retrying.', 409);
  ops.audit(store, 'mail', 'Administrator requested a due email retry');
  reserve(job, delivery);
  return delivery;
}

function stop(store, job, reason) {
  const quote = store.quotes.find(row => row.id === job.quoteId);
  const delivery = ops.mailStatus(quote, job);
  if (delivery) Object.assign(delivery, { status: 'held', error: reason, at: at() });
  store.mailQueue = store.mailQueue.filter(row => row.key !== job.key);
  if (quote) (quote.events ||= []).push({ at: at(), type: 'held', text: reason });
  ops.audit(store, 'mail', reason);
  db.save();
}
function cancelRecipient(to) {
  const store = db.load();
  for (const job of store.mailQueue || []) {
    if (JSON.parse(job.payload).to[0].toLowerCase() === to) stop(store, job, 'Pending delivery stopped by suppression.');
  }
}

async function submit(job, message) {
  if (mode === 'outbox') {
    const dir = path.join(db.DATA_DIR, 'outbox', db.isPrimary() ? '' : db.workspaceId());
    fs.mkdirSync(dir, { recursive: true });
    const file = `${job.key}.html`;
    const target = path.join(dir, file);
    try {
      fs.writeFileSync(target, message.html, { flag: 'wx', mode: 0o600 });
    } catch (error) {
      // A restart after writing the file must not produce a second message.
      if (error.code !== 'EEXIST' || fs.readFileSync(target, 'utf8') !== message.html) throw error;
    }
    return { channel: 'local outbox', file };
  }
  const response = await providerFetch('resend', 'https://api.resend.com/emails', {
    method: 'POST', signal: AbortSignal.timeout(8000), body: job.payload,
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': job.key },
  });
  if (!response.ok) {
    const transient = response.status === 408 || response.status === 429 || response.status >= 500;
    if (!transient) return null;
    throw issue('Email service is temporarily unavailable.', 502);
  }
  const result = await response.json();
  if (typeof result?.id !== 'string' || !result.id.trim()) throw issue('No delivery receipt.', 502);
  const preview = process.env.NODE_ENV === 'test' && process.env.QD_DEMO_MAIL === 'preview';
  return { channel: preview ? 'demo preview' : 'email (Resend)', id: result.id };
}

async function dispatch(job) {
  const store = db.load();
  const quote = store.quotes.find(row => row.id === job.quoteId);
  const delivery = ops.mailStatus(quote, job);
  const message = JSON.parse(job.payload);
  if (!delivery || job.expires <= Date.now() || job.mode !== mode || (mode === 'outbox' && hosted) ||
      !/^qd-(quote|invoice|reminder)-[a-f0-9-]{36}$/.test(job.key) ||
      quote.client.email !== message.to[0] || suppression(message.to[0]) ||
      (job.kind === 'quote' && quote.status !== 'sent') || (quote.paidAmount || 0) !== job.paid) {
    return stop(store, job, 'Message no longer current. Check the record before sending again.');
  }
  let result;
  try {
    result = await submit(job, message);
  } catch {
    if (job.attempts > retryDelays.length) return stop(store, job, 'Delivery unconfirmed. Check with the provider before resending.');
    delivery.error = 'Email queued for retry in Admin.';
    ops.audit(store, 'mail', 'Business email awaiting confirmation');
    db.save();
    return;
  }
  if (!result) return stop(store, job, 'Email declined. Check sender and recipient settings.');
  delete delivery.error;
  Object.assign(delivery, result, { status: 'accepted', at: at() });
  const label = { quote: 'Quotation', invoice: 'Tax invoice', reminder: 'Payment reminder' }[job.kind];
  (quote.events ||= []).push({ at: at(), type: 'sent', text: `${label} submitted to ${result.channel}` });
  store.mailQueue = store.mailQueue.filter(row => row.key !== job.key);
  db.save();
}

module.exports = { mode, enqueue, summary, retryNext, cancelRecipient };
