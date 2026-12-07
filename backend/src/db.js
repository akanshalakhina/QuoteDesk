// Small store with two backends:
//  - Redis (Upstash REST) when KV_REST_API_URL / UPSTASH_REDIS_REST_URL is set. Use this on Vercel,
//    where every request can land on a different serverless instance and /tmp is not shared.
//  - JSON files otherwise (local `npm start`).
// The rest of the code reads and writes the in-memory copy synchronously; the server calls
// init() before each request and flush() before answering.
const fs = require('fs');
const path = require('path');

const BUNDLED = path.join(__dirname, '..', 'data');
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : process.env.VERCEL ? '/tmp/invoice-data' : BUNDLED;
const DB_FILE = path.join(DATA_DIR, 'db.json');
const RATECARD_FILE = path.join(DATA_DIR, 'ratecard.json');

const REDIS_URL = (process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '').replace(/\/$/, '');
const REDIS_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '';
const useRedis = !!(REDIS_URL && REDIS_TOKEN);
const PREFIX = process.env.REDIS_PREFIX || 'quotedesk';

fs.mkdirSync(DATA_DIR, { recursive: true });
if (!useRedis && !fs.existsSync(RATECARD_FILE)) fs.copyFileSync(path.join(BUNDLED, 'ratecard.json'), RATECARD_FILE);

const empty = () => ({ quotes: [], cache: [], counters: { quote: 0, invoice: 0 }, aiUsage: { calls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, usd: 0 } });
const bundledRateCard = () => JSON.parse(fs.readFileSync(path.join(BUNDLED, 'ratecard.json'), 'utf8'));

let db = null;
let rateCard = null;
let dirtyDb = false;
let dirtyRc = false;

async function redis(cmd) {
  const r = await fetch(REDIS_URL, { method: 'POST', headers: { Authorization: `Bearer ${REDIS_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify(cmd) });
  const out = await r.json().catch(() => ({}));
  if (!r.ok || out.error) throw new Error(`Storage error: ${out.error || r.status}`);
  return out.result;
}

function normalize(d) {
  d.counters ||= { quote: 0 };
  d.counters.invoice ??= 0;
  d.cache ||= [];
  d.aiUsage ||= empty().aiUsage;
  d.settings ||= {};
  d.sessions ||= [];
  d.audit ||= [];
  d.suppressed ||= [];
  for (const q of d.quotes) if (q.status === 'auto_approved') q.status = 'ready'; // older data
  return d;
}

// Load fresh data for this request. With Redis this always re-reads, since another instance may have written.
async function init() {
  dirtyDb = false; dirtyRc = false;
  if (useRedis) {
    const [d, rc] = await Promise.all([redis(['GET', `${PREFIX}:db`]), redis(['GET', `${PREFIX}:ratecard`])]);
    db = normalize(d ? JSON.parse(d) : empty());
    rateCard = rc ? JSON.parse(rc) : bundledRateCard();
  } else {
    load();
  }
}

async function flush() {
  if (!useRedis) return;
  const jobs = [];
  if (dirtyDb) jobs.push(redis(['SET', `${PREFIX}:db`, JSON.stringify(db)]));
  if (dirtyRc) jobs.push(redis(['SET', `${PREFIX}:ratecard`, JSON.stringify(rateCard)]));
  dirtyDb = false; dirtyRc = false;
  await Promise.all(jobs);
}

function load() {
  if (db) return db;
  try { db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); }
  catch { db = empty(); }
  return normalize(db);
}
function save() {
  if (useRedis) { dirtyDb = true; return; }
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
}

function getRateCard() {
  if (useRedis) return JSON.parse(JSON.stringify(rateCard || bundledRateCard()));
  return JSON.parse(fs.readFileSync(RATECARD_FILE, 'utf8'));
}
function saveRateCard(rc) {
  if (useRedis) { rateCard = rc; dirtyRc = true; return; }
  fs.writeFileSync(RATECARD_FILE, JSON.stringify(rc, null, 2));
}

function nextQuoteNumber() {
  load();
  db.counters.quote += 1;
  dirtyDb = true;
  return `QT-${new Date().getFullYear()}-${String(db.counters.quote).padStart(4, '0')}`;
}

// Tax invoices get their own unbroken series, as GST requires
function nextInvoiceNumber() {
  load();
  db.counters.invoice += 1;
  dirtyDb = true;
  return `INV-${new Date().getFullYear()}-${String(db.counters.invoice).padStart(4, '0')}`;
}

module.exports = { init, flush, load, save, getRateCard, saveRateCard, nextQuoteNumber, nextInvoiceNumber, DATA_DIR, storage: useRedis ? 'redis' : 'file' };
