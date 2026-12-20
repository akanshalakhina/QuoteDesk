// Small workspace store with a common revision and lease contract:
//  - Supabase Postgres, only when QD_STORAGE=supabase and the project RPC is provisioned.
//  - Redis (Upstash REST) when KV_REST_API_URL / UPSTASH_REDIS_REST_URL is set. Use this on Vercel,
//    where every request can land on a different serverless instance and /tmp is not shared.
//  - JSON files for single-process local development.
// The rest of the code reads and writes the in-memory copy synchronously; the server calls
// init() before each request and flush() before answering.
const fs = require('fs');
const path = require('path');
const { AsyncLocalStorage } = require('node:async_hooks');
const { randomUUID } = require('node:crypto');
const sessions = require('./sessions');
const spaces = require('./workspaces');
const { providerFetch, storageConfig } = require('./urls');
const ops = require('./operations');
const ledger = require('./ledger');

const BUNDLED = path.join(__dirname, '..', 'data');
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : process.env.VERCEL ? '/tmp/invoice-data' : BUNDLED;
const DB_FILE = path.join(DATA_DIR, 'db.json');
// The shipped starter card is immutable. Local edits must not turn one company's
// prices into the starter card for businesses created after a restart.
const RATECARD_FILE = path.join(DATA_DIR, DATA_DIR === BUNDLED ? 'local-ratecard.json' : 'ratecard.json');

const config = storageConfig();
const { origin: REDIS_URL, token: REDIS_TOKEN, prefix: PREFIX } = config;
const useRedis = config.backend === 'redis';
const usePostgres = config.backend === 'supabase';
const remote = useRedis || usePostgres;

if (config.valid && !remote) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(RATECARD_FILE)) fs.copyFileSync(path.join(BUNDLED, 'ratecard.json'), RATECARD_FILE);
}

const empty = () => ({ quotes: [], cache: [], counters: { quote: 0, invoice: 0 }, aiUsage: { calls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, usd: 0 } });
const starters = JSON.parse(fs.readFileSync(path.join(BUNDLED, 'ratecard.json'), 'utf8'));
const bundledRateCard = () => structuredClone(starters);
// Upgrade metadata on existing cards without adding deleted services, changing
// customer hours or making a private price list publicly available by accident.
function catalogDefaults(rc) {
  rc.autoSend.maxServices ??= 6;
  rc.autoSend.maxCategories ??= 3;
  rc.autoSend.maxBriefWords ??= 100;
  rc.aiAssist ??= true;
  for (const service of rc.catalog) {
    const starter = starters.catalog.find(s => s.id === service.id);
    service.category ||= starter?.category || 'Other';
    service.maxAutoQty ??= starter?.maxAutoQty || Math.max(1, service.defaultQty || 1);
    service.scopeNote ??= service.name === starter?.name ? starter.scopeNote : '';
  }
  return rc;
}
function missingServices(rc) {
  return bundledRateCard().catalog.filter(s => !rc.catalog.some(c => c.id === s.id || c.name.toLowerCase() === s.name.toLowerCase()));
}

// Each request gets its own snapshot and dirty flags. Requests that change data also take
// one write lock per workspace, so two saves can never overwrite each other (see init/flush).
const scope = new AsyncLocalStorage();
const newState = () => ({
  db: null, rateCard: null, dirtyDb: false, dirtyRc: false, lock: null, rev: '0', sync: '',
  business: false, afterCommit: [],
  selected: spaces.PRIMARY, businesses: [], principals: [], actor: null,
});
const local = newState();
const state = () => scope.getStore() || local;
const requestScope = fn => scope.run(newState(), fn);

// A deployment is one atomic persistence boundary. Keep the original store in
// place for single-business installations. An envelope is private to the adapter:
// load(), backups, reports and business logic only ever see one business.
function unpack(st, saved) {
  if (saved?.format !== 'qd-workspaces-v1') {
    st.db = normalize(saved);
    st.businesses = [];
    st.principals = [];
    return;
  }
  const ids = new Set([spaces.PRIMARY]);
  st.db = normalize(saved.primary);
  st.businesses = saved.businesses;
  st.principals = saved.principals;
  for (const space of st.businesses) {
    if (ids.has(space.id) || !spaces.validId(space.id) || !space.owner?.sub || !space.owner.email) {
      throw busy('The workspace directory needs review.');
    }
    ids.add(space.id);
    normalize(space.store);
  }
}
function pack(st) {
  if (!st.businesses.length && !st.principals.length) return st.db;
  return { format: 'qd-workspaces-v1', primary: st.db, businesses: st.businesses, principals: st.principals };
}
function identityStore() {
  return state().db || load();
}
function workspaceId() { return state().selected; }
function companySettings() {
  return state().db ? load().settings.company : null;
}
function isPrimary() { return workspaceId() === spaces.PRIMARY; }
function selectedBusiness() {
  const st = state();
  const current = st.businesses.find(row => row.id === st.selected);
  if (!current) throw busy('Workspace unavailable. Reopen QuoteDesk.');
  return current;
}
function directory() {
  const st = state();
  if (!st.db) load();
  const designated = (process.env.GOOGLE_OWNER_EMAIL || '').trim().toLowerCase();
  const owner = spaces.primaryOwner(st.db, designated);
  return [{ id: spaces.PRIMARY, owner, store: st.db }, ...st.businesses];
}
function selectWorkspace(id, person = null) {
  const st = scope.getStore();
  if (!st || !st.db || !directory().some(space => space.id === id)) {
    throw Object.assign(new Error('Workspace unavailable.'), { code: 403 });
  }
  st.selected = id;
  st.actor = person && { email: person.email, sub: person.sub };
}
// Lookup and creation share the verification request's write lock. Concurrent
// first logins on different devices must not allocate duplicate businesses.
function googleWorkspace(person, invitation) {
  const st = scope.getStore();
  if (!st?.lock) throw busy('A locked workspace is required.');
  const result = spaces.forGoogle(directory(), person, invitation, () => normalize(empty()));
  if (result.created) {
    st.businesses.push(result.space);
    save();
  }
  return result;
}
function addWorkspace(person, name) {
  const st = scope.getStore();
  if (!st?.lock) throw busy('A locked workspace is required.');
  const entry = spaces.create(directory(), person, name, () => normalize(empty()));
  st.businesses.push(entry);
  save();
  return entry;
}
// Passwords, app factors, recovery and login throttling belong to the person,
// not to every business they enter. Never copy an owner's authenticator.
function principal(person = state().actor) {
  const st = state();
  if (!person) {
    if (!isPrimary()) throw busy('Confirm the account first.');
    return st.db || load();
  }
  const primary = directory()[0].owner;
  // Selection pins the primary identity before any administrator setup.
  // Never share the primary credentials with an email-only match.
  if (spaces.samePerson(primary, person)) return st.db;
  let profile = st.principals.find(row => spaces.samePerson(row, person));
  if (!profile) {
    profile = { email: person.email, sub: person.sub, sessions: [], audit: [] };
    st.principals.push(profile);
  }
  return profile;
}
// A scheduler must not create a principal or inherit the operator's account.
function verifiedAdministrator(person) {
  if (!person?.email || !person.sub) return false;
  const profile = spaces.samePerson(directory()[0].owner, person) ? state().db :
    state().principals.find(row => spaces.samePerson(row, person));
  const a = profile?.admin;
  return a?.email === person.email && a.googleSub === person.sub && !!a.authenticator;
}
function otpScope() {
  const person = state().actor;
  const account = person && principal(person) !== state().db ? person.sub : '';
  return spaces.namespace(PREFIX, workspaceId(), account);
}
function storageScope(action) {
  if (action.startsWith('archive-')) return spaces.namespace(PREFIX, workspaceId());
  if (action.startsWith('code-')) return otpScope();
  return PREFIX;
}

// The file adapter is for one Node process. Give each HTTP request its own
// working copy; a reader never sees an in-progress invoice or payment.
async function initLocal(st, lock) {
  if (st === local) { load(); return; }
  if (lock && !st.lock) {
    const deadline = performance.now() + LOCK_WAIT_MS;
    while (local.lock) {
      if (performance.now() >= deadline) throw busy('The workspace is busy. Try again in a moment.');
      await sleep(10);
    }
    st.lock = local.lock = randomUUID();
  }
  if (!local.db) unpack(local, readLocal());
  st.db = structuredClone(local.db);
  st.businesses = structuredClone(local.businesses);
  st.principals = structuredClone(local.principals);
  st.rev = local.rev;
}

function publishLocal(data) {
  // Keep stable references for local observers, but never share a mutable
  // object between the committed store and a request still in progress.
  const copy = structuredClone(data);
  const previous = new Map(local.db.quotes.map(q => [q.id, q]));
  copy.quotes = copy.quotes.map(q => {
    const target = previous.get(q.id);
    if (!target) return q;
    for (const field of Object.keys(target)) if (!Object.hasOwn(q, field)) delete target[field];
    return Object.assign(target, q);
  });
  for (const field of Object.keys(local.db)) if (!Object.hasOwn(copy, field)) delete local.db[field];
  Object.assign(local.db, copy);
}

function flushLocal(st) {
  if (st.lock && (local.lock !== st.lock || local.rev !== st.rev)) throw busy('The workspace has changed. Refresh and retry.');
  if (!st.lock && (local.lock || local.rev !== st.rev)) return;
  if (st.dirtyDb) {
    atomicJson(DB_FILE, pack(st));
    publishLocal(st.db);
    local.businesses = structuredClone(st.businesses);
    local.principals = structuredClone(st.principals);
  }
  if (st.dirtyRc) atomicJson(RATECARD_FILE, st.rateCard);
  st.rev = local.rev = String(Number(local.rev) + 1);
}

function atomicJson(file, obj) {
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, file);
  } finally { fs.rmSync(tmp, { force: true }); }
}

// One tightly scoped Data API request per atomic database operation. Never
// forward database error text or configuration values into an application log.
async function postgres(action, data = {}) {
  requireStorage();
  if (!usePostgres) throw busy('The private database is not configured.');
  try {
    const response = await providerFetch('supabase', `${config.origin}/rest/v1/rpc/quotedesk_store`, {
      method: 'POST', signal: AbortSignal.timeout(6500),
      headers: { apikey: config.token, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ p_scope: storageScope(action), p_action: action, p_data: data }),
    });
    if (response.ok) return await response.json();
  } catch { /* Never fall back to a different workspace. */ }
  throw busy('The private database is temporarily unavailable. Check the record before retrying.');
}

async function saveArchive(ciphertext) {
  if (typeof ciphertext !== 'string' || ciphertext.length > 2800000 || ciphertext.length < 72 ||
      !/^[a-zA-Z0-9+/]+={0,2}$/.test(ciphertext)) throw Object.assign(new Error('Invalid encrypted backup.'), { code: 400 });
  const bytes = Buffer.from(ciphertext, 'base64');
  if (bytes.toString('base64') !== ciphertext || bytes.toString('utf8', 0, 7) !== 'QDESK01') {
    throw Object.assign(new Error('Choose an encrypted QuoteDesk backup.'), { code: 400 });
  }
  const id = randomUUID();
  if (await postgres('archive-save', { id, ciphertext }) !== true) throw busy('Backup was not confirmed.');
  return id;
}
async function listArchives() {
  const items = await postgres('archive-list');
  if (!Array.isArray(items)) throw busy('Backup list is unavailable.');
  return items.map(({ id, at }) => ({ id, at }));
}
async function readArchive(id) {
  if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)) throw Object.assign(new Error('Choose a backup.'), { code: 400 });
  const data = await postgres('archive-read', { id });
  if (typeof data !== 'string') throw Object.assign(new Error('This backup is not available.'), { code: 400 });
  return data;
}

async function redis(cmd) {
  // Upstash may answer reads from a replica. Passing back the token of this request's last
  // answer keeps every later read in the request at least as fresh as that point.
  const st = scope.getStore();
  const headers = { Authorization: `Bearer ${REDIS_TOKEN}`, 'Content-Type': 'application/json' };
  if (st?.sync) headers['upstash-sync-token'] = st.sync;
  const r = await providerFetch('redis', REDIS_URL, { signal: AbortSignal.timeout(10000), method: 'POST', headers, body: JSON.stringify(cmd) });
  const sync = r.headers?.get?.('upstash-sync-token');
  if (st && sync && /^[\x21-\x7e]{1,512}$/.test(sync)) st.sync = sync;
  const out = await r.json().catch(() => ({}));
  if (!r.ok || out.error || !Object.hasOwn(out, 'result')) throw busy('Storage is temporarily unavailable.');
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
function requireStorage() {
  if (!config.valid) throw busy('Storage configuration is incomplete or conflicting. Contact the owner.');
}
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
    const got = usePostgres ? await postgres('lock', { lease: token }) :
      await redis(['EVAL', LOCK_AND_READ, 4, ...KEYS, token, LOCK_MS]);
    if (Array.isArray(got)) return { token, snapshot: got };
    if (Date.now() >= deadline) throw busy('The workspace is busy saving another change. Please try again in a moment.');
    await sleep(100 + Math.random() * 150);
  }
}

// Load fresh data for this request. A request that will change data passes { lock: true }.
async function init({ lock = false } = {}) {
  requireStorage();
  const st = state();
  st.dirtyDb = false; st.dirtyRc = false;
  if (!remote) return initLocal(st, lock);
  let snapshot;
  if (lock && !st.lock) {
    const got = await lockAndRead();
    st.lock = got.token;
    snapshot = got.snapshot;
  } else {
    // A reader must not pair an old workspace with a newer revision during a write.
    snapshot = usePostgres ? await postgres('read') : await redis(['MGET', DB_KEY, RC_KEY, REV_KEY]);
  }
  if (!Array.isArray(snapshot) || snapshot.length !== 3) throw busy('Could not read a complete workspace snapshot.');
  const [d, rc, rev] = snapshot;
  unpack(st, d ? JSON.parse(d) : empty());
  st.rateCard = rc ? catalogDefaults(JSON.parse(rc)) : bundledRateCard();
  if (!rc && st.lock) st.dirtyRc = true; // seed only an empty rate card, inside the first durable write
  st.rev = String(rev || '0');
}

// Save pending changes. { release: true } also frees the write lock, in the same step when there is something to save.
async function flush({ release: free = false } = {}) {
  const st = state();
  if (!remote && st === local) return;
  if (!st.dirtyDb && !st.dirtyRc) { if (free) await release(); return; }
  if (st.dirtyDb) {
    prepare(load());
    if (!isPrimary()) pruneSessions(st.db);
    for (const profile of st.principals) {
      profile.sessions = profile.sessions.filter(row => sessions.bounds('admin', row));
    }
  }
  if (!remote) {
    try {
      flushLocal(st);
    } finally {
      st.dirtyDb = false;
      st.dirtyRc = false;
      if (free) await release();
    }
    return;
  }
  const dbJson = st.dirtyDb ? JSON.stringify(pack(st)) : '';
  const rcJson = st.dirtyRc ? JSON.stringify(st.rateCard) : '';
  st.dirtyDb = false; st.dirtyRc = false;
  if (usePostgres) {
    const saved = await postgres('save', {
      lease: st.lock, records: dbJson, card: rcJson, revision: st.rev, release: free,
    });
    if (saved === 0 && !st.lock) return; // stale reader; derived state will be recomputed
    if (!Number.isSafeInteger(saved) || saved <= 0) throw busy('The workspace changed. Refresh before retrying.');
    st.rev = String(saved);
    if (free) st.lock = null;
    return;
  }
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
  const st = scope.getStore();
  if (!st?.lock) return;
  if (!remote) {
    if (local.lock === st.lock) local.lock = null;
    st.lock = null;
    return;
  }
  const token = st.lock;
  st.lock = null;
  try {
    if (usePostgres) await postgres('release', { lease: token });
    else await redis(['EVAL', RELEASE, 1, LOCK_KEY, token]);
  } catch { /* the lock expires on its own */ }
}

// Failed business requests discard their working copy. Authentication
// failures still persist their attempt counters and security audit entries.
function track(command) { state().command = command; }
function noteActor(actor) {
  const current = state().command;
  if (current) current.actor = actor;
}
function beginBusiness() { state().business = true; }
function cancelBusiness() {
  const st = scope.getStore();
  if (!st) return;
  st.afterCommit.length = 0;
  if (st.business) {
    st.dirtyDb = false;
    st.dirtyRc = false;
  }
}
function afterCommit(dispatch) {
  const st = scope.getStore();
  if (!st?.lock) throw busy('A delivery requires a locked business transaction.');
  st.afterCommit.push(dispatch);
}

// Save the ledger and pending deliveries together first. Only after that
// commit may an external message be sent. Keep the workspace lock until
// the provider result is recorded, then release it before the HTTP response.
async function settle(code = 200, outcome = '') {
  const st = state();
  let committed = false;
  try {
    // A refused operator edit belongs in the timeline, but its working copy
    // must never be saved just to record a failure. Reload the last committed
    // snapshot under this same lock. Keep independent verification counters.
    const failedEdit = code >= 400 && st.command?.operator;
    if (st.lock && failedEdit && (st.business || (!st.dirtyDb && !st.dirtyRc))) {
      st.afterCommit.length = 0;
      await init();
    }
    if (st.lock && st.command && (st.dirtyDb || st.dirtyRc || failedEdit || (code < 400 && st.command.interactive))) {
      const { interactive, operator, ...command } = st.command;
      ops.activity(load(), command, code >= 400 ? 'Not completed' : outcome || (code === 201 ? 'Created' : 'Completed'));
      st.dirtyDb = true;
      st.command = null;
    }
    const pending = st.afterCommit.splice(0);
    if (pending.length) {
      if (!st.lock || !st.dirtyDb) throw busy('Delivery could not be reserved.');
      await flush();
      committed = true;
      for (const dispatch of pending) await dispatch();
    }
    await flush({ release: true });
  } catch (error) {
    st.dirtyDb = false;
    st.dirtyRc = false;
    if (committed) {
      throw Object.assign(busy('The record was saved. Email confirmation is pending. Do not submit it again.'), { committed: true });
    }
    throw error;
  } finally {
    await release();
  }
}

function readLocal() {
  try { return JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); }
  catch (err) {
    if (err.code !== 'ENOENT') throw err;
    return normalize(empty());
  }
}
function load() {
  requireStorage();
  const st = state();
  if (!st.db && remote) throw busy('A fresh workspace snapshot is required.');
  if (!st.db) unpack(st, readLocal());
  return isPrimary() ? st.db : selectedBusiness().store;
}
function prepare(store) {
  ledger.validate(store);
  ops.retain(store);
  pruneSessions(store);
}
function pruneSessions(store) {
  store.sessions = store.sessions.filter(row => sessions.bounds('admin', row));
  for (const row of store.sessions) if (row.enrollment?.until <= Date.now()) delete row.enrollment;
  if (store.teamSessions) {
    store.teamSessions = store.teamSessions.filter(row => sessions.bounds('team', row));
    for (const row of store.teamSessions) {
      if (row.setup && row.setup.until <= Date.now()) delete row.setup;
    }
  }
}
function save() {
  requireStorage();
  if (remote || scope.getStore()) { state().dirtyDb = true; return; }
  prepare(local.db);
  atomicJson(DB_FILE, pack(local));
}

function getRateCard() {
  requireStorage();
  if (!isPrimary()) {
    const saved = selectedBusiness().rateCard;
    return saved ? catalogDefaults(structuredClone(saved)) : bundledRateCard();
  }
  if (remote || state().rateCard) return structuredClone(state().rateCard || bundledRateCard());
  return catalogDefaults(JSON.parse(fs.readFileSync(RATECARD_FILE, 'utf8')));
}
// The public catalogue needs only the pricing key, never the client database.
async function readCatalogCard() {
  requireStorage();
  if (!remote) return getRateCard();
  const value = usePostgres ? await postgres('catalog') : await redis(['GET', RC_KEY]);
  return value ? catalogDefaults(JSON.parse(value)) : bundledRateCard();
}
function saveRateCard(rc) {
  requireStorage();
  if (!isPrimary()) {
    selectedBusiness().rateCard = structuredClone(rc);
    save();
    return;
  }
  if (remote || scope.getStore()) { state().rateCard = rc; state().dirtyRc = true; return; }
  atomicJson(RATECARD_FILE, rc);
}

function allocate(type) {
  const number = ledger.nextNumber(load(), type);
  state().dirtyDb = true;
  return number;
}
const nextQuoteNumber = () => allocate('quote');
const nextInvoiceNumber = () => allocate('invoice');

// Customer sessions expire separately from staff sessions and financial records.
// Local dev uses memory (restart signs customers out); Redis uses isolated TTL keys.
const customerSessions = new Map();
let lastCustomerSweep = 0;
function customerKey(hash) {
  if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('Invalid session key');
  return `${PREFIX}:customer-session:${hash}`;
}
async function putCustomer(hash, identity, kind = 'google') {
  const key = customerKey(hash);
  const now = Date.now();
  const record = { kind, ...sessions.create(kind), identity };
  if (remote) {
    const ttl = sessions.bounds(kind, record, now).end - now;
    if (usePostgres) await postgres('customer-new', { key, record, ttl });
    else await redis(['SET', key, JSON.stringify(record), 'PX', ttl]);
    return record;
  }
  if (now - lastCustomerSweep > 60000) {
    for (const [k, row] of customerSessions) {
      if (!sessions.bounds(row.kind, row, now)) customerSessions.delete(k);
    }
    lastCustomerSweep = now;
  }
  if (customerSessions.size >= 10000) throw Object.assign(new Error('Please try signing in later'), { code: 429 });
  customerSessions.set(key, record);
  return record;
}

async function getCustomer(hash, kind = 'google') {
  const key = customerKey(hash);
  const record = usePostgres ? await postgres('customer-read', { key }) :
    useRedis ? JSON.parse(await redis(['GET', key]) || 'null') : customerSessions.get(key);
  // Legacy markers without trustworthy timing metadata require one fresh login.
  if (record?.kind !== kind || !sessions.bounds(kind, record)) return null;
  return record;
}

// Keep the fixed deadline and never recreate a key removed by logout. A late
// activity sample cannot overwrite a newer one from another serverless worker.
async function touchCustomer(hash, record) {
  const key = customerKey(hash);
  const now = Date.now();
  const { kind } = record;
  const updated = { ...record };
  if (!sessions.touch(kind, updated, now)) return record;
  if (usePostgres) {
    const ttl = sessions.bounds(kind, updated, now).end - now;
    if (!await postgres('customer-touch', { key, previous: record, record: updated, ttl })) return getCustomer(hash, kind);
  } else if (useRedis) {
    const ttl = sessions.bounds(kind, updated, now).end - now;
    const script = `-- qd:portal-activity
      if redis.call('GET',KEYS[1]) ~= ARGV[1] then return 0 end
      redis.call('SET',KEYS[1],ARGV[2],'PX',ARGV[3],'XX')
      return 1`;
    const changed = await redis(['EVAL', script, 1, key, JSON.stringify(record), JSON.stringify(updated), ttl]);
    if (Number(changed) !== 1) return getCustomer(hash, kind);
  } else {
    if (customerSessions.get(key) !== record) return getCustomer(hash, kind);
    customerSessions.set(key, updated);
  }
  return updated;
}
async function dropCustomer(hash) {
  const key = customerKey(hash);
  if (usePostgres) await postgres('customer-drop', { key });
  else if (useRedis) await redis(['DEL', key]);
  else customerSessions.delete(key);
}

// Shared attempt limits: atomically counted by the configured database, or in memory locally.
const localWindows = new Map();
async function allow(bucket, source, perSource, overall, seconds) {
  requireStorage();
  if (!/^[a-z-]{3,24}$/.test(bucket) || !/^[a-f0-9]{64}$/.test(source)) throw new Error('Invalid rate-limit key');
  if (usePostgres) return await postgres('limit', { bucket, source, perSource, overall, seconds }) === true;
  if (useRedis) {
    // A refused source must not spend the shared budget. Keep both
    // counters in one script and one Redis hash slot.
    const script = `-- qd:limit
      if tonumber(redis.call('GET', KEYS[1]) or '0') >= tonumber(ARGV[2]) then return 0 end
      local source=redis.call('INCR',KEYS[2])
      if source==1 then redis.call('EXPIRE',KEYS[2],ARGV[1]) end
      if source>tonumber(ARGV[3]) then return 0 end
      local total=redis.call('INCR',KEYS[1])
      if total==1 then redis.call('EXPIRE',KEYS[1],ARGV[1]) end
      return 1`;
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
  const totalKey = `${bucket}:all`;
  if (localWindows.get(totalKey)?.hits >= overall) return false;
  return count(`${bucket}:${source}`) <= perSource && count(totalKey) <= overall;
}
// Standalone administrator sign-in: 10 tries per visitor and 100 overall in 15 minutes.
const allowDirectAdmin = (source) => allow('admin-auth', source, 10, 100, 15 * 60);

// One administrator per namespace. Reserve before sending; count guesses and consume
// a correct challenge atomically, even across different serverless instances.
const otpNames = new Map([
  ['login', 'admin-email-otp'], ['recovery', 'admin-recovery-otp'],
  ['change', 'admin-change-otp'], ['address', 'admin-address-otp'], ['test', 'admin-mail-check'],
]);
const otpStores = new Map();
function otpState(purpose) {
  const name = otpNames.get(purpose);
  if (!name) throw new Error('Unknown verification purpose');
  const slot = `${otpScope()}:{${name}}`;
  if (!otpStores.has(slot)) {
    otpStores.set(slot, {
      keys: ['challenge', 'cooldown', 'sends'].map(k => `${slot}:${k}`),
      local: { row: null, pauseUntil: 0, windowUntil: 0, sends: 0 },
    });
  }
  return otpStores.get(slot);
}
const otpLife = 300, otpPause = 60, otpWindow = 900, otpMaxSends = 5, otpMaxGuesses = 5;
async function reserveOtp(id, context, proof, purpose = 'login') {
  const { keys: otpKeys, local: localOtp } = otpState(purpose);
  if (usePostgres) return await postgres('code-new', { purpose, id, context, proof }) === true;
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
async function cancelOtp(id, purpose = 'login') {
  const { keys: otpKeys, local: localOtp } = otpState(purpose);
  if (usePostgres) return postgres('code-cancel', { purpose, id });
  if (useRedis) {
    await redis(['EVAL', "if redis.call('HGET',KEYS[1],'id') == ARGV[1] then return redis.call('DEL',KEYS[1]) end return 0", 1, otpKeys[0], id]);
  } else if (localOtp.row?.id === id) { localOtp.row = null; }
}
async function consumeOtp(id, context, proof, purpose = 'login') {
  const { keys: otpKeys, local: localOtp } = otpState(purpose);
  if (usePostgres) return await postgres('code-check', { purpose, id, context, proof }) === true;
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

module.exports = {
  workspaceId, isPrimary, directory, selectWorkspace, addWorkspace, googleWorkspace, principal, verifiedAdministrator, identityStore, companySettings,
  track, noteActor, beginBusiness, cancelBusiness, afterCommit, otpLife, missingServices, release, settle, allow, reserveOtp, cancelOtp, consumeOtp, allowDirectAdmin, putCustomer, getCustomer, touchCustomer, dropCustomer, requestScope, init, flush, load, save, getRateCard, readCatalogCard, saveRateCard, nextQuoteNumber, nextInvoiceNumber, DATA_DIR, saveArchive, listArchives, readArchive, storage: config.backend || 'unavailable' };
