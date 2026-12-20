// Offline session and cookie policy regressions. The only HTTP server in this
// suite listens on a random loopback port, with an isolated store and test clock.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const sessions = require('../backend/src/sessions');

for (const name of Object.keys(process.env)) {
  if (/^(ADMIN_|AUTH0_|TEAM_|VERCEL|KV_REST_|QD_STORAGE|RAILWAY_|SUPABASE_|UPSTASH_|REDIS_|RESEND_|EMAIL_|UPI_|RAZORPAY_|OPENROUTER_|GOOGLE_|PUBLIC_URL|ANTHROPIC_|COMPANY_|INTAKE_|TRUST_PROXY)/i.test(name)) {
    delete process.env[name];
  }
}
const scratch = fs.mkdtempSync(path.join(__dirname, '..', '.audit-test-sessions-'));
const localFetch = global.fetch;
global.fetch = async () => { throw new Error('External services are not used by the session suite'); };
Object.assign(process.env, {
  DATA_DIR: scratch, ADMIN_EMAIL: 'owner@fixture.invalid', ADMIN_PASSWORD: crypto.randomBytes(32).toString('hex'),
  NODE_ENV: 'test', ADMIN_EMAIL_OTP_ENABLED: 'false',
});
const fixture = require('./owner-fixture.cjs');
const identity = fixture.install(process.env.ADMIN_EMAIL);
const db = require('../backend/src/db');
const handler = require('../backend/server');
const server = http.createServer(handler);
const minute = 60000;
const hour = 60 * minute;
const actualNow = Date.now;
let now = actualNow();
let origin;
let browser;

before(async () => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = `http://127.0.0.1:${server.address().port}`;
  process.env.PUBLIC_URL = origin;
  Date.now = () => now;
});
beforeEach(() => {
  now += 13 * hour;
  browser = new Map();
});
after(async () => {
  Date.now = actualNow;
  global.fetch = localFetch;
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  fs.rmSync(scratch, { recursive: true, force: true });
});

async function call(route, body) {
  const result = await localFetch(origin + route, {
    method: body === undefined ? 'GET' : 'POST', redirect: 'error',
    headers: {
      Cookie: [...browser.values()].join('; '),
      'Content-Type': 'application/json', 'X-Requested-With': 'quotedesk',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  assert.equal(result.status, 200, `Unexpected response for ${route}`);
  assert.equal(result.headers.get('cache-control'), 'no-store');
  for (const header of result.headers.getSetCookie()) {
    const pair = header.split(';')[0];
    const name = pair.split('=')[0];
    if (pair.endsWith('=')) browser.delete(name);
    else browser.set(name, pair);
  }
  return result.json();
}
async function signIn() {
  await identity.google(call);
  const password = process.env.ADMIN_PASSWORD;
  const saved = db.load().admin ? await call('/api/auth/login', { password, appCode: fixture.appCode() }) :
    await fixture.enroll(call, password);
  assert.equal(saved.ok, true);
  return call('/api/team/me');
}

for (const [kind, idleMinutes, hours] of [['admin', 30, 12], ['team', 60, 8], ['google', 60, 8], ['auth0', 60, 2]]) {
  test(`${kind} has a fixed lifetime and a shorter idle deadline`, () => {
    const timing = sessions.create(kind);
    const start = now;
    assert.deepEqual(sessions.summary(kind, timing), { expiresInMs: idleMinutes * minute, maximumInMs: hours * hour });
    now += idleMinutes * minute;
    assert.equal(sessions.summary(kind, timing), null);
    assert.equal(sessions.touch(kind, timing), false);
    // A continuously active record still expires at its original deadline.
    const active = { ...timing, lastActive: start + hours * hour - minute };
    now = start + hours * hour - 1;
    assert.equal(sessions.summary(kind, active).expiresInMs, 1);
    assert.equal(sessions.touch(kind, active), true);
    now += 1;
    assert.equal(sessions.summary(kind, active), null);
  });
}

test('an administrator clock cannot outlive the parent sign-in', () => {
  const parent = sessions.create('team');
  now += 7 * hour + 50 * minute;
  parent.lastActive = now;
  const admin = sessions.create('admin', sessions.bounds('team', parent).hard);
  assert.equal(admin.until, parent.until);
  assert.equal(sessions.remainingSeconds(admin), 600);
  assert.equal(sessions.summary('admin', admin).expiresInMs, 10 * minute);
  now += 10 * minute;
  assert.equal(sessions.bounds('admin', admin), null);
});

test('older records keep original deadlines or request one new sign-in', () => {
  const oldAdmin = { at: new Date(now - 15 * minute).toISOString(), until: now + 10 * hour };
  const oldTeam = { until: now + 8 * hour - 45 * minute };
  assert.equal(sessions.summary('admin', oldAdmin).expiresInMs, 15 * minute);
  assert.equal(sessions.summary('team', oldTeam).expiresInMs, 15 * minute);
  assert.equal(sessions.summary('google', {}), null);
  assert.equal(sessions.bounds('admin', { until: now + hour }), null);
  now += 15 * minute;
  assert.equal(sessions.touch('admin', oldAdmin), false);
  assert.equal(sessions.touch('team', oldTeam), false);
});

// Inspect cookie attributes only; no generated credential is logged or included in assertion output.
function flags(name, base, ttl = 60, peer = '127.0.0.1') {
  let attributes;
  const response = {
    socket: { remoteAddress: peer },
    appendHeader(field, header) {
      assert.equal(field, 'Set-Cookie');
      attributes = header.split('; ').slice(1);
    },
  };
  sessions.setCookie(response, name, ttl ? 'fixture' : '', ttl, base);
  return attributes;
}

test('admin, customer, verification and device cookies share host-only HTTPS settings', () => {
  for (const name of ['qd_session', 'qd_team', 'qd_admin_device', 'qd_mfa_login', 'qd_mfa_change',
    'qd_mfa_address', 'qd_mfa_recovery', 'qd_mfa_test', 'qd_google_challenge', 'qd_google_user', 'qd_account']) {
    const attrs = flags(name, 'https://fixture.invalid');
    for (const item of ['Path=/', 'Secure', 'HttpOnly', 'SameSite=Strict', 'Max-Age=60']) {
      assert.ok(attrs.includes(item));
    }
    assert.equal(attrs.some(attr => attr.startsWith('Domain=')), false);
  }
  const tx = flags('qd_login_tx', 'https://fixture.invalid');
  assert.ok(tx.includes('SameSite=Lax') && tx.includes('HttpOnly') && tx.includes('Secure'));
});

test('only local development uses HTTP cookies; production and hosted deployments use Secure', () => {
  const loopback = 'http://127.0.0.1:4000';
  assert.equal(flags('qd_session', loopback).includes('Secure'), false);
  assert.equal(flags('qd_session', loopback, 60, '192.0.2.1').includes('Secure'), true);
  try {
    process.env.NODE_ENV = 'production';
    assert.ok(flags('qd_session', loopback).includes('Secure'));
    process.env.NODE_ENV = 'test';
    process.env.VERCEL_ENV = 'preview';
    assert.ok(flags('qd_team', loopback).includes('Secure'));
  } finally {
    process.env.NODE_ENV = 'test';
    delete process.env.VERCEL_ENV;
  }
  const removed = flags('qd_session', 'https://fixture.invalid', 0);
  assert.ok(removed.includes('Max-Age=0') && removed.includes('Expires=Thu, 01 Jan 1970 00:00:00 GMT'));
});

test('reading the dashboard and checking status do not keep an idle administrator signed in', async () => {
  const me = await signIn();
  assert.deepEqual(me.session, { role: 'admin', expiresInMs: 30 * minute, maximumInMs: 8 * hour });
  now += 29 * minute;
  await call('/api/stats');
  const left = await call('/api/team/me');
  assert.equal(left.session.expiresInMs, minute);
  now += minute;
  const expired = await call('/api/team/me');
  assert.equal(expired.session.role, 'owner');
  assert.equal(expired.admin, false);
});

test('explicit activity refreshes only the idle window; logout clears the admin and device cookies', async () => {
  await signIn();
  now += 24 * minute;
  const update = await call('/api/session/activity', { role: 'admin' });
  assert.equal(update.session.expiresInMs, 30 * minute);
  assert.equal(update.session.maximumInMs, 8 * hour - 24 * minute);
  now += 10 * minute;
  assert.equal((await call('/api/team/me')).session.expiresInMs, 20 * minute);
  const settings = await call('/api/admin/settings');
  assert.equal(settings.security.activeSessions, 1);
  assert.equal((await call('/api/team/logout', {})).ok, true);
  assert.equal(browser.has('qd_session') || browser.has('qd_admin_device'), false);
  assert.equal((await call('/api/team/me')).session, null);
});

test('a portal marker supports activity and explicit removal independently of business records', async () => {
  const before = db.load().quotes.length;
  for (const kind of ['google', 'auth0']) {
    const key = crypto.randomBytes(32).toString('hex');
    const original = await db.putCustomer(key, null, kind);
    now += 15 * minute;
    const saved = await db.getCustomer(key, kind);
    assert.equal(saved.until, original.until);
    const active = await db.touchCustomer(key, saved);
    assert.equal(active.until, original.until);
    assert.equal(active.lastActive, now);
    await db.dropCustomer(key);
    assert.equal(await db.getCustomer(key, kind), null);
  }
  assert.equal(db.load().quotes.length, before);
});

test('an idle customer marker expires without an application restart', async () => {
  const key = crypto.randomBytes(32).toString('hex');
  await db.putCustomer(key, { sub: 'synthetic-client' });
  now += 59 * minute;
  assert.ok(await db.getCustomer(key));
  now += minute;
  assert.equal(await db.getCustomer(key), null);
});

test('Redis adapter requests the shorter of portal inactivity and remaining total lifetime', async () => {
  // Exercise the adapter with an in-memory transport, not an Upstash database.
  const moduleId = require.resolve('../backend/src/db');
  const originalModule = require.cache[moduleId];
  const originalTransport = global.fetch;
  const records = new Map();
  const lifetimes = [];
  try {
    process.env.UPSTASH_REDIS_REST_URL = 'https://redis.fixture.invalid';
    process.env.UPSTASH_REDIS_REST_TOKEN = crypto.randomBytes(16).toString('hex');
    delete require.cache[moduleId];
    const adapter = require(moduleId);
    global.fetch = async (url, options) => {
      assert.equal(url, 'https://redis.fixture.invalid');
      const cmd = JSON.parse(options.body);
      let result;
      if (cmd[0] === 'SET') {
        assert.equal(cmd[3], 'PX');
        records.set(cmd[1], cmd[2]);
        lifetimes.push(cmd[4]);
        result = 'OK';
      } else if (cmd[0] === 'GET') {
        result = records.get(cmd[1]) ?? null;
      } else if (cmd[0] === 'EVAL' && cmd[1].includes('qd:portal-activity')) {
        const [, , count, key, previous, updated, ttl] = cmd;
        assert.equal(count, 1);
        result = records.get(key) === previous ? 1 : 0;
        if (result) {
          records.set(key, updated);
          lifetimes.push(ttl);
        }
      } else if (cmd[0] === 'DEL') {
        result = Number(records.delete(cmd[1]));
      } else {
        throw new Error('Unexpected command for portal fixture');
      }
      return Response.json({ result });
    };
    const marker = crypto.randomBytes(32).toString('hex');
    const first = await adapter.putCustomer(marker, null, 'auth0');
    now += 45 * minute;
    const active = await adapter.touchCustomer(marker, first);
    now += 45 * minute;
    const current = await adapter.touchCustomer(marker, active);
    assert.equal(current.until, first.until);
    assert.deepEqual(lifetimes, [hour, hour, 30 * minute]);
    assert.equal((await adapter.getCustomer(marker, 'auth0')).lastActive, now);
    await adapter.dropCustomer(marker);
    assert.equal(records.size, 0);
  } finally {
    require.cache[moduleId] = originalModule;
    global.fetch = originalTransport;
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
  }
});
