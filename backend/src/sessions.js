// Session clocks are server-owned. Reads, page refresh and polling never renew them.
const MINUTE = 60000;
const rules = Object.freeze({
  admin: { idle: 30 * MINUTE, maximum: 12 * 60 * MINUTE },
  team: { idle: 60 * MINUTE, maximum: 8 * 60 * MINUTE },
  google: { idle: 60 * MINUTE, maximum: 8 * 60 * MINUTE },
  auth0: { idle: 60 * MINUTE, maximum: 2 * 60 * MINUTE },
});

function create(kind, parentUntil = Infinity) {
  const now = Date.now();
  const until = Math.min(now + rules[kind].maximum, parentUntil);
  if (!Number.isSafeInteger(until) || until <= now) {
    throw Object.assign(new Error('Please sign in again.'), { code: 401 });
  }
  return { issuedAt: now, lastActive: now, until };
}

function bounds(kind, record, now = Date.now()) {
  if (!record || !Number.isSafeInteger(record.until)) return null;
  const policy = rules[kind];
  // Pre-upgrade staff and admin records have fixed expiry but no activity
  // marker. Count from their original issue time, never from the first read.
  const legacyIssued = kind === 'admin' ? Date.parse(record.at) :
    kind === 'team' ? record.until - policy.maximum : NaN;
  const start = record.issuedAt ?? legacyIssued;
  const last = record.lastActive ?? start;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(last) || last < start) return null;
  const hard = Math.min(record.until, start + policy.maximum);
  if (hard <= start || last >= hard) return null;
  const end = Math.min(hard, last + policy.idle);
  return now < end ? { hard, end } : null;
}

function remainingSeconds(record) {
  const seconds = Math.ceil((record.until - Date.now()) / 1000);
  if (seconds < 1) throw Object.assign(new Error('Please sign in again.'), { code: 401 });
  return seconds;
}

function summary(kind, record, parent = null) {
  const now = Date.now();
  const limits = bounds(kind, record, now);
  if (!limits) return null;
  const expiresInMs = Math.min(limits.end, parent?.end ?? Infinity) - now;
  const maximumInMs = Math.min(limits.hard, parent?.hard ?? Infinity) - now;
  return expiresInMs > 0 ? { expiresInMs, maximumInMs } : null;
}

// Coalesce rapid UI activity from several tabs. Call only on an explicit
// activity request; never allow a touch to re-open an expired record.
function touch(kind, record, now = Date.now()) {
  if (!bounds(kind, record, now) || now - record.lastActive < 30000) return false;
  record.lastActive = now;
  return true;
}

// Host-only cookies. A Vercel deployment or secure origin always gets Secure.
// The only HTTP exception is explicitly local development on the loopback host.
function secureTransport(base, encrypted, socket) {
  if (encrypted || process.env.RAILWAY_ENVIRONMENT_ID || process.env.VERCEL || process.env.VERCEL_ENV || process.env.VERCEL_TARGET_ENV ||
      ['production', 'staging'].includes(process.env.NODE_ENV?.trim().toLowerCase())) return true;
  const peer = socket?.remoteAddress;
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(peer)) return true;
  return !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(base || '');
}

function setCookie(res, name, value, seconds, base, encrypted = false, scope = '/') {
  if (scope !== '/' && scope !== '/api/public/') throw new Error('Invalid cookie scope');
  if (!/^qd_[a-z0-9_]+$/.test(name) || !/^[A-Za-z0-9._-]{0,4096}$/.test(value) ||
      !Number.isSafeInteger(seconds) || seconds < 0 || (value === '') !== (seconds === 0)) {
    throw new Error('Invalid session cookie policy');
  }
  // Only the temporary Auth0 transaction crosses an external top-level redirect.
  const sameSite = name === 'qd_login_tx' ? 'Lax' : 'Strict';
  const fields = [`${name}=${value}`, `Path=${scope}`, 'HttpOnly', `SameSite=${sameSite}`, `Max-Age=${seconds}`];
  if (secureTransport(base, encrypted || res.socket?.encrypted, res.socket)) fields.push('Secure');
  if (!seconds) fields.push('Expires=Thu, 01 Jan 1970 00:00:00 GMT');
  res.appendHeader('Set-Cookie', fields.join('; '));
}

function cookie(req, name) {
  const prefix = name + '=';
  const entries = String(req.headers.cookie || '').split(';').map(part => part.trim())
    .filter(part => part.startsWith(prefix));
  if (entries.length !== 1) return null;
  const value = entries[0].slice(prefix.length);
  return /^[A-Za-z0-9._-]{1,4096}$/.test(value) ? value : null;
}

function token(req, name) {
  const value = cookie(req, name);
  return value && /^[a-f0-9]{64}$/.test(value) ? value : null;
}

module.exports = { create, bounds, summary, touch, remainingSeconds, setCookie, cookie, token };
