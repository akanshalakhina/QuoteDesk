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

// Each request gets its own snapshot and dirty flags. Requests that change data also take
// one write lock per workspace, so two saves can never overwrite each other (see init/flush).
const scope = new AsyncLocalStorage();
const newState = () => ({ db: null, rateCard: null, dirtyDb: false, dirtyRc: false, lock: null, rev: '0', sync: '' });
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
  // Upstash may answer reads from a replica. Passing back the token of this request's last
  // answer keeps every later read in the request at least as fresh as that point.
  const st = scope.getStore();
  const headers = { Authorization: `Bearer ${REDIS_TOKEN}`, 'Content-Type': 'application/json' };
  if (st?.sync) headers['upstash-sync-token'] = st.sync;
  const r = await fetch(REDIS_URL, { redirect: 'error', signal: AbortSignal.timeout(10000), method: 'POST', headers, body: JSON.stringify(cmd) });
  const sync = r.headers?.get?.('upstash-sync-token');
  if (st && sync && /^[\x21-\x7e]{1,512}$/.test(sync)) st.sync = sync;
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

// A serverless deployment without Redis would keep every record in a per-instance temp
// folder and lose it. Refuse to serve private data that way instead of failing silently.
const MISCONFIGURED = !!process.env.VERCEL && !useRedis;
const busy = (message) => Object.assign(new Error(message), { code: 503 });
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const DB_KEY = `${PREFIX}:db`, RC_KEY = `${PREFIX}:ratecard`, LOCK_KEY = `${PREFIX}:lock`, REV_KEY = `${PREFIX}:rev`;
const LOCK_MS = 40000; // longer than the 30 s the platform gives one request
const LOCK_WAIT_MS = Number(process.env.QD_LOCK_WAIT_MS) || 10000; // leaves time to finish the work inside those 30 s

// The whole workspace is one saved snapshot, so changes are made one at a time:
//  1. a request that will change data takes the write lock and reads the snapshot in one step;
//  2. its save is accepted only from the lock holder and only on top of the revision it read;
//  3. the lock is freed together with the final save, before the response is sent.
// Requests that only read take no lock; if they save derived state at all, it is accepted
// only when nothing else changed in between. KEYS everywhere: lock, db, ratecard, revision.
// A db or ratecard argument of '' means "unchanged".
const LOCK_AND_READ = `-- qd:lock-read
if redis.call('EXISTS', KEYS[1]) == 1 then return 0 end
redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2])
return { redis.call('GET', KEYS[2]) or '', redis.call('GET', KEYS[3]) or '', redis.call('GET', KEYS[4]) or '0' }`;
// ARGV: lock token, db JSON, ratecard JSON, revision that was read, '1' to free the lock too.
const WRITE_LOCKED = `-- qd:write-locked
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
if (redis.call('GET', KEYS[4]) or '0') ~= ARGV[4] then return 0 end
if ARGV[2] ~= '' then redis.call('SET', KEYS[2], ARGV[2]) end
if ARGV[3] ~= '' then redis.call('SET', KEYS[3], ARGV[3]) end
if ARGV[5] == '1' then redis.call('DEL', KEYS[1]) end
return redis.call('INCR', KEYS[4])`;
// ARGV: revision that was read, db JSON, ratecard JSON.
const WRITE_IF_UNCHANGED = `-- qd:write-if-unchanged
if redis.call('EXISTS', KEYS[1]) == 1 then return 0 end
if (redis.call('GET', KEYS[4]) or '0') ~= ARGV[1] then return 0 end
if ARGV[2] ~= '' then redis.call('SET', KEYS[2], ARGV[2]) end
if ARGV[3] ~= '' then redis.call('SET', KEYS[3], ARGV[3]) end
return redis.call('INCR', KEYS[4])`;
const RELEASE = `-- qd:release
if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end
return 0`;
const KEYS = [LOCK_KEY, DB_KEY, RC_KEY, REV_KEY];

// Waits for the write lock. Answers with the snapshot as it was the moment the lock was taken.
async function lockAndRead() {
  const token = randomUUID();
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    const got = await redis(['EVAL', LOCK_AND_READ, 4, ...KEYS, token, LOCK_MS]);
    if (Array.isArray(got)) return { token, snapshot: got };
    if (Date.now() >= deadline) throw busy('The workspace is busy saving another change. Please try again in a moment.');
    await sleep(100 + Math.random() * 150);
  }
}

// Load fresh data for this request. A request that will change data passes { lock: true }.
async function init({ lock = false } = {}) {
  if (MISCONFIGURED) throw busy('Storage is not configured for this deployment. Contact the owner.');
  const st = state();
  st.dirtyDb = false; st.dirtyRc = false;
  if (!useRedis) { load(); return; }
  let snapshot;
  if (lock && !st.lock) {
    const got = await lockAndRead();
    st.lock = got.token;
    snapshot = got.snapshot;
  } else {
    snapshot = await Promise.all([redis(['GET', DB_KEY]), redis(['GET', RC_KEY]), redis(['GET', REV_KEY])]);
  }
  const [d, rc, rev] = snapshot;
  st.db = normalize(d ? JSON.parse(d) : empty());
  st.rateCard = rc ? JSON.parse(rc) : bundledRateCard();
  st.rev = String(rev || '0');
}

// Save pending changes. { release: true } also frees the write lock, in the same step when there is something to save.
async function flush({ release: free = false } = {}) {
  if (!useRedis) return;
  const st = state();
  if (!st.dirtyDb && !st.dirtyRc) { if (free) await release(); return; }
  const dbJson = st.dirtyDb ? JSON.stringify(st.db) : '';
  const rcJson = st.dirtyRc ? JSON.stringify(st.rateCard) : '';
  st.dirtyDb = false; st.dirtyRc = false;
  if (st.lock) {
    // A request that lost its lock, or was handed an older copy, must not write stale data.
    const saved = Number(await redis(['EVAL', WRITE_LOCKED, 4, ...KEYS, st.lock, dbJson, rcJson, st.rev, free ? '1' : '0']));
    if (!saved) throw busy('The change could not be saved safely. Please try again.');
    st.rev = String(saved);
    if (free) st.lock = null;
    return;
  }
  // Read-only requests only refresh derived state (for example an expired payment QR). If anything
  // else was saved meanwhile, skip this write: the next request recomputes it from fresh data.
  const saved = Number(await redis(['EVAL', WRITE_IF_UNCHANGED, 4, ...KEYS, st.rev, dbJson, rcJson]));
  if (saved) st.rev = String(saved);
}

async function release() {
  const st = useRedis ? scope.getStore() : null;
  if (!st?.lock) return;
  const token = st.lock;
  st.lock = null;
  try { await redis(['EVAL', RELEASE, 1, LOCK_KEY, token]); } catch { /* the lock expires on its own */ }
}

// Called before every response: save, and never keep the lock past the answer. A serverless
// host may pause the process as soon as the response is sent, so nothing can be left for later.
async function settle() {
  try { await flush({ release: true }); } finally { await release(); }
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

// Shared attempt limits: per visitor and overall, counted in Redis so every serverless
// instance sees the same numbers (in memory for local development).
const localWindows = new Map();
async function allow(bucket, source, perSource, overall, seconds) {
  if (!/^[a-z-]{3,24}$/.test(bucket) || !/^[a-f0-9]{64}$/.test(source)) throw new Error('Invalid rate-limit key');
  if (useRedis) {
    const script = "local a=redis.call('INCR',KEYS[1]); if a==1 then redis.call('EXPIRE',KEYS[1],ARGV[1]) end; if a>tonumber(ARGV[2]) then return 0 end; local b=redis.call('INCR',KEYS[2]); if b==1 then redis.call('EXPIRE',KEYS[2],ARGV[1]) end; if b>tonumber(ARGV[3]) then return 0 end; return 1";
    const prefix = `${PREFIX}:{${bucket}}`;
    return Number(await redis(['EVAL', script, 2, `${prefix}:all`, `${prefix}:src:${source}`, seconds, overall, perSource])) === 1;
  }
  const now = Date.now();
  for (const [key, entry] of localWindows) if (entry.until <= now) localWindows.delete(key);
  const count = (key) => {
    const entry = localWindows.get(key) || { hits: 0, until: now + seconds * 1000 };
    entry.hits++;
    localWindows.set(key, entry);
    return entry.hits;
  };
  return count(`${bucket}:all`) <= overall && count(`${bucket}:${source}`) <= perSource;
}
// Standalone administrator sign-in: 10 tries per visitor and 100 overall in 15 minutes.
const allowDirectAdmin = (source) => allow('admin-auth', source, 10, 100, 15 * 60);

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

module.exports = { release, settle, allow, reserveOtp, cancelOtp, consumeOtp, allowDirectAdmin, putCustomer, getCustomer, dropCustomer, requestScope, init, flush, load, save, getRateCard, readCatalogCard, saveRateCard, nextQuoteNumber, nextInvoiceNumber, DATA_DIR, storage: useRedis ? 'redis' : 'file' };
