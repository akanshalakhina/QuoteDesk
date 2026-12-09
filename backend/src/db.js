// Small store with two backends:
//  - Redis (Upstash REST) when KV_REST_API_URL / UPSTASH_REDIS_REST_URL is set. Use this on Vercel,
//    where every request can land on a different serverless instance and /tmp is not shared.
//  - JSON files otherwise (local `npm start`).
// The rest of the code reads and writes the in-memory copy synchronously; the server calls
// init() before each request and flush() before answering.
const fs = require('fs');
const path = require('path');
const { AsyncLocalStorage } = require('node:async_hooks');
const { randomUUID } = require('node:crypto');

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

// In a warm serverless instance, concurrent handlers must not share dirty flags or snapshots.
// Cross-instance writes still need a transactional ledger; this isolates memory only.
const scope = new AsyncLocalStorage();
const newState = () => ({ db: null, rateCard: null, dirtyDb: false, dirtyRc: false });
const local = newState();
const state = () => useRedis ? scope.getStore() : local;
const requestScope = fn => useRedis ? scope.run(newState(), fn) : fn();
function atomicJson(file, obj) {
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, file);
  } finally { fs.rmSync(tmp, { force: true }); }
}

async function redis(cmd) {
  if (new URL(REDIS_URL).protocol !== 'https:') throw new Error('Redis requires HTTPS');
  const r = await fetch(REDIS_URL, { redirect: 'error', signal: AbortSignal.timeout(10000), method: 'POST', headers: { Authorization: `Bearer ${REDIS_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify(cmd) });
  const out = await r.json().catch(() => ({}));
  if (!r.ok || out.error || !Object.hasOwn(out, 'result')) throw new Error(`Storage error: ${out.error || r.status}`);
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
  state().dirtyDb = false; state().dirtyRc = false;
  if (useRedis) {
    const [d, rc] = await Promise.all([redis(['GET', `${PREFIX}:db`]), redis(['GET', `${PREFIX}:ratecard`])]);
    state().db = normalize(d ? JSON.parse(d) : empty());
    state().rateCard = rc ? JSON.parse(rc) : bundledRateCard();
  } else {
    load();
  }
}

async function flush() {
  if (!useRedis) return;
  const jobs = [];
  if (state().dirtyDb) jobs.push(redis(['SET', `${PREFIX}:db`, JSON.stringify(state().db)]));
  if (state().dirtyRc) jobs.push(redis(['SET', `${PREFIX}:ratecard`, JSON.stringify(state().rateCard)]));
  state().dirtyDb = false; state().dirtyRc = false;
  await Promise.all(jobs);
}

function load() {
  if (state().db) return state().db;
  try { state().db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); }
  catch (err) { if (err.code !== 'ENOENT') throw err; state().db = empty(); }
  return normalize(state().db);
}
function save() {
  if (useRedis) { state().dirtyDb = true; return; }
  atomicJson(DB_FILE, state().db);
}

function getRateCard() {
  if (useRedis) return JSON.parse(JSON.stringify(state().rateCard || bundledRateCard()));
  return JSON.parse(fs.readFileSync(RATECARD_FILE, 'utf8'));
}
// The public catalogue needs only the pricing key, never the client database.
async function readCatalogCard() {
  if (!useRedis) return getRateCard();
  const value = await redis(['GET', `${PREFIX}:ratecard`]);
  return value ? JSON.parse(value) : bundledRateCard();
}
function saveRateCard(rc) {
  if (useRedis) { state().rateCard = rc; state().dirtyRc = true; return; }
  atomicJson(RATECARD_FILE, rc);
}

function nextQuoteNumber() {
  load();
  state().db.counters.quote += 1;
  state().dirtyDb = true;
  return `QT-${new Date().getFullYear()}-${String(state().db.counters.quote).padStart(4, '0')}`;
}

// Tax invoices get their own unbroken series, as GST requires
function nextInvoiceNumber() {
  load();
  state().db.counters.invoice += 1;
  state().dirtyDb = true;
  return `INV-${new Date().getFullYear()}-${String(state().db.counters.invoice).padStart(4, '0')}`;
}

// Customer sessions expire separately from staff sessions and financial records.
// Local dev uses memory (restart signs customers out); Redis uses isolated TTL keys.
const customerSessions = new Map();
const sessionTTL = 8 * 3600;
let lastCustomerSweep = 0;
function customerKey(hash) {
  if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('Invalid session key');
  return `${PREFIX}:customer-session:${hash}`;
}
async function putCustomer(hash, identity) {
  const key = customerKey(hash);
  if (useRedis) {
    await redis(['SET', key, JSON.stringify(identity), 'EX', sessionTTL]);
    return;
  }
  const now = Date.now();
  if (now - lastCustomerSweep > 60000) {
    for (const [k, row] of customerSessions) if (row.until <= now) customerSessions.delete(k);
    lastCustomerSweep = now;
  }
  if (customerSessions.size >= 10000) throw Object.assign(new Error('Please try signing in later'), { code: 429 });
  customerSessions.set(key, { identity, until: now + sessionTTL * 1000 });
}
async function getCustomer(hash) {
  const key = customerKey(hash);
  if (useRedis) {
    const value = await redis(['GET', key]);
    return value ? JSON.parse(value) : null;
  }
  const entry = customerSessions.get(key);
  return entry && entry.until > Date.now() ? entry.identity : null;
}
async function dropCustomer(hash) {
  const key = customerKey(hash);
  if (useRedis) await redis(['DEL', key]);
  else customerSessions.delete(key);
}

// Throttle standalone administrator sign-in independently from normal accounts.
// Increment and apply expiry in one atomic Redis operation (in memory for local dev).
const localAdminWindows = new Map();
async function allowDirectAdmin(source) {
  if (!/^[a-f0-9]{64}$/.test(source)) throw new Error('Invalid rate-limit key');
  const seconds = 15 * 60;
  if (useRedis) {
    const script = "local a=redis.call('INCR',KEYS[1]); if a==1 then redis.call('EXPIRE',KEYS[1],ARGV[1]) end; if a>100 then return 0 end; local b=redis.call('INCR',KEYS[2]); if b==1 then redis.call('EXPIRE',KEYS[2],ARGV[1]) end; if b>10 then return 0 end; return 1";
    const prefix = `${PREFIX}:{admin-auth}`;
    return Number(await redis(['EVAL', script, 2, `${prefix}:all`, `${prefix}:src:${source}`, seconds])) === 1;
  }
  const now = Date.now();
  for (const [key, bucket] of localAdminWindows) if (bucket.until <= now) localAdminWindows.delete(key);
  const count = key => {
    const bucket = localAdminWindows.get(key) || { hits: 0, until: now + seconds * 1000 };
    bucket.hits++;
    localAdminWindows.set(key, bucket);
    return bucket.hits;
  };
  return count('all') <= 100 && count(source) <= 10;
}

// One administrator per namespace. Reserve before sending; count guesses and consume
// a correct challenge atomically, even across different serverless instances.
const otpKeys = ['challenge', 'cooldown', 'sends'].map(k => `${PREFIX}:{admin-email-otp}:${k}`);
const otpLife = 300, otpPause = 60, otpWindow = 900, otpMaxSends = 5, otpMaxGuesses = 5;
const localOtp = { row: null, pauseUntil: 0, windowUntil: 0, sends: 0 };
async function reserveOtp(id, context, proof) {
  if (useRedis) {
    const script = `
      if redis.call('EXISTS',KEYS[2]) == 1 then return 0 end
      if tonumber(redis.call('GET',KEYS[3]) or '0') >= tonumber(ARGV[7]) then return 0 end
      local n = redis.call('INCR',KEYS[3]); if n == 1 then redis.call('EXPIRE',KEYS[3],ARGV[6]) end
      redis.call('SET',KEYS[2],'1','EX',ARGV[5]); redis.call('HSET',KEYS[1],'id',ARGV[1],'ctx',ARGV[2],'proof',ARGV[3],'left',ARGV[8]); redis.call('EXPIRE',KEYS[1],ARGV[4]); return 1`;
    return Number(await redis(['EVAL', script, 3, ...otpKeys, id, context, proof, otpLife, otpPause, otpWindow, otpMaxSends, otpMaxGuesses])) === 1;
  }
  const now = Date.now();
  if (now >= localOtp.windowUntil) { localOtp.sends = 0; localOtp.windowUntil = now + otpWindow * 1000; }
  if (now < localOtp.pauseUntil || localOtp.sends >= otpMaxSends) return false;
  localOtp.sends++;
  localOtp.pauseUntil = now + otpPause * 1000;
  localOtp.row = { id, context, proof, until: now + otpLife * 1000, left: otpMaxGuesses };
  return true;
}
async function cancelOtp(id) {
  if (useRedis) {
    await redis(['EVAL', "if redis.call('HGET',KEYS[1],'id') == ARGV[1] then return redis.call('DEL',KEYS[1]) end return 0", 1, otpKeys[0], id]);
  } else if (localOtp.row?.id === id) { localOtp.row = null; }
}
async function consumeOtp(id, context, proof) {
  if (useRedis) {
    const script = `
      if redis.call('HGET',KEYS[1],'id') ~= ARGV[1] or redis.call('HGET',KEYS[1],'ctx') ~= ARGV[2] then return 0 end
      if redis.call('HGET',KEYS[1],'proof') == ARGV[3] then redis.call('DEL',KEYS[1]); return 1 end
      if redis.call('HINCRBY',KEYS[1],'left',-1) <= 0 then redis.call('DEL',KEYS[1]) end; return 0`;
    return Number(await redis(['EVAL', script, 1, otpKeys[0], id, context, proof])) === 1;
  }
  const row = localOtp.row;
  if (!row || row.id !== id || row.context !== context || row.until <= Date.now()) return false;
  if (row.proof === proof) { localOtp.row = null; return true; }
  if (--row.left <= 0) localOtp.row = null;
  return false;
}

module.exports = { reserveOtp, cancelOtp, consumeOtp, allowDirectAdmin, putCustomer, getCustomer, dropCustomer, requestScope, init, flush, load, save, getRateCard, readCatalogCard, saveRateCard, nextQuoteNumber, nextInvoiceNumber, DATA_DIR, storage: useRedis ? 'redis' : 'file' };
