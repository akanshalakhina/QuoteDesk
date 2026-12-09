// Security helpers: input sanitization, admin login with 2FA (authenticator app), sessions and an audit log.
// No SQL database is used (data is JSON in Redis), so SQL injection cannot reach storage, but every input is
// still cleaned here so scripts, control characters, spreadsheet formulas and oversized values never get stored.
const crypto = require('crypto');
const db = require('./db');

const bad = (msg, code = 400) => Object.assign(new Error(msg), { code });

// ---------- Sanitization ----------
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F​‪-‮⁦-⁩]/g;
const TAGS = /<\/?[a-z!][^>]*>/gi;
const BLOCKED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

// Applied to every JSON body: strips control/bidi characters, caps sizes, drops prototype-pollution keys
function sanitize(v, depth = 0) {
  if (depth > 6) return undefined;
  if (typeof v === 'string') return v.normalize('NFC').replace(CONTROL, '').slice(0, 10000);
  if (Array.isArray(v)) return v.slice(0, 200).map((x) => sanitize(x, depth + 1));
  if (v && typeof v === 'object') {
    const out = {};
    for (const [k, x] of Object.entries(v).slice(0, 100)) if (!BLOCKED_KEYS.has(k)) out[k] = sanitize(x, depth + 1);
    return out;
  }
  return typeof v === 'number' || typeof v === 'boolean' || v == null ? v : undefined;
}

// One-line fields (names, company, references): no tags, no angle brackets, no leading formula characters
function cleanLine(s, max = 120) {
  return String(s ?? '').replace(CONTROL, '').replace(TAGS, '').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim()
    .replace(/^[=+\-@|%]+/, '').trim().slice(0, max);
}

// Free text (client requirement): keeps line breaks, removes markup
function cleanText(s, max = 6000) {
  return String(s ?? '').replace(CONTROL, '').replace(/<(script|style|iframe)[\s\S]*?<\/\1>/gi, '').replace(TAGS, '')
    .replace(/\r\n?/g, '\n').replace(/\n{4,}/g, '\n\n\n').trim().slice(0, max);
}

// CSV cell that Excel and Sheets will never run as a formula
function csvCell(v) {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// ---------- TOTP (RFC 6238): works with Microsoft Authenticator, Google Authenticator, Authy ----------
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32(buf) {
  let bits = 0, val = 0, out = '';
  for (const b of buf) { val = (val << 8) | b; bits += 8; while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits) out += B32[(val << (5 - bits)) & 31];
  return out;
}
function unbase32(s) {
  let bits = 0, val = 0; const out = [];
  for (const ch of s.replace(/=+$/, '').toUpperCase()) {
    const i = B32.indexOf(ch); if (i < 0) continue;
    val = (val << 5) | i; bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
function hotp(secret, counter) {
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', unbase32(secret)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0');
}
const newSecret = () => base32(crypto.randomBytes(20));
// Accepts the current 30-second code or one step either side (phone clock drift). Returns the step used.
function checkTotp(secret, code, lastStep = -1) {
  const c = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(c)) return null;
  const now = Math.floor(Date.now() / 30000);
  for (const step of [now, now - 1, now + 1]) {
    if (step <= lastStep) continue; // a code can be used only once
    if (crypto.timingSafeEqual(Buffer.from(hotp(secret, step)), Buffer.from(c))) return step;
  }
  return null;
}

// ---------- Passwords ----------
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const h = crypto.scryptSync(String(pw), salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('base64')}$${h.toString('base64')}`;
}
function checkPassword(pw, stored) {
  const [, s, h] = String(stored || '').split('$');
  if (!s || !h) return false;
  const want = Buffer.from(h, 'base64');
  const got = crypto.scryptSync(String(pw), Buffer.from(s, 'base64'), want.length, { N: 16384, r: 8, p: 1 });
  return crypto.timingSafeEqual(got, want);
}
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const sameText = (a, b) => { const x = Buffer.from(sha(a)), y = Buffer.from(sha(b)); return crypto.timingSafeEqual(x, y); };

// ---------- Audit log ----------
function audit(type, text, req) {
  const s = db.load();
  s.audit = [{ at: new Date().toISOString(), type, text, ip: req ? clientIp(req) : '' }, ...(s.audit || [])].slice(0, 300);
  db.save();
}
const clientIp = (req) => String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim().slice(0, 64);

// ---------- Login: password, then a 6-digit code from the authenticator app ----------
const SESSION_HOURS = 12;
const MAX_FAILS = 5, LOCK_MIN = 15;
const COOKIE = 'qd_session';

// The first admin comes from ADMIN_EMAIL / ADMIN_PASSWORD (set in Vercel). After the first login the password
// is kept only as a hash in storage and can be changed from the Admin panel.
function adminRecord() {
  const s = db.load();
  if (s.admin) return s.admin;
  const email = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const pw = process.env.ADMIN_PASSWORD || '';
  if (!email || !pw) return null;
  return { email, bootstrap: true };
}
const configured = () => !!adminRecord();

function lockedOut(s) {
  const l = s.loginFails;
  return l && l.count >= MAX_FAILS && Date.now() - l.at < LOCK_MIN * 60000;
}
function fail(s, req, why) {
  const l = s.loginFails && Date.now() - s.loginFails.at < LOCK_MIN * 60000 ? s.loginFails : { count: 0 };
  s.loginFails = { count: l.count + 1, at: Date.now() };
  audit('login_failed', why, req);
  return bad(s.loginFails.count >= MAX_FAILS ? `Too many wrong attempts. Try again in ${LOCK_MIN} minutes.` : 'Email, password or code is not correct', 401);
}

// Internal staff is provisioned by the operator, never by public signup. Changing
// either TEAM credential invalidates every existing team and associated admin session.
function teamConfig() {
  const email = (process.env.TEAM_EMAIL || '').trim().toLowerCase();
  const password = process.env.TEAM_PASSWORD || '';
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email) || password.length < 12 ||
      password === process.env.ADMIN_PASSWORD || email === adminRecord()?.email) return null;
  return { email, password };
}
const teamToken = req => String(req.headers.cookie || '').match(/(?:^|;\s*)qd_team=([a-f0-9]{64})(?:;|$)/)?.[1];
const teamDigest = (cfg, token) => crypto.createHmac('sha256', cfg.password).update(`team:${cfg.email}:${token}`).digest('hex');
function teamOf(req) {
  const cfg = teamConfig(), token = teamToken(req);
  if (!cfg || !token) return null;
  const digest = teamDigest(cfg, token);
  const found = (db.load().teamSessions || []).some(x => x.hash === digest && x.until > Date.now());
  return found ? { email: cfg.email, sid: digest } : null;
}
function teamLogin(body, req, res) {
  const cfg = teamConfig();
  if (!cfg) throw bad('Team sign-in has not been configured. Contact the owner.', 400);
  const store = db.load(), now = Date.now();
  const recent = store.teamFailures && now - store.teamFailures.at < 15 * 60000 ? store.teamFailures : { count: 0, at: now };
  if (recent.count >= 10) throw bad('Too many sign-in attempts. Try again later.', 429);
  const emailOk = sameText(String(body.email || '').trim().toLowerCase(), cfg.email);
  const passwordOk = sameText(String(body.password || ''), cfg.password);
  if (!emailOk || !passwordOk) {
    store.teamFailures = { count: recent.count + 1, at: recent.at };
    audit('login_failed', 'Team sign-in failed', req);
    throw bad('Incorrect email or password', 401);
  }
  endBrowserSession(req, res);
  const old = teamToken(req), token = crypto.randomBytes(32).toString('hex');
  store.teamSessions = [...(store.teamSessions || []).filter(x => x.until > now && (!old || x.hash !== teamDigest(cfg, old))),
    { hash: teamDigest(cfg, token), until: now + 8 * 3600000 }].slice(-50);
  store.teamFailures = null;
  audit('login', 'Team signed in', req);
  setCookie(req, res, token, 8 * 3600, 'qd_team');
  return { email: cfg.email, admin: false };
}
function teamLogout(req, res) {
  const cfg = teamConfig(), token = teamToken(req), store = db.load();
  endBrowserSession(req, res);
  if (cfg && token) {
    store.teamSessions = (store.teamSessions || []).filter(x => x.hash !== teamDigest(cfg, token));
    db.save();
  }
  setCookie(req, res, '', 0, 'qd_team');
}
const binding = req => ({ accountSid: req.team.sid });
const matchesBinding = (record, req) => !!req.team?.sid && !record.directAdmin && record.accountSid === req.team.sid;

// Step 1: email + password. Returns a short-lived ticket for step 2.
async function loginPassword(body, req) {
  const s = db.load();
  if (lockedOut(s)) throw bad(`Too many wrong attempts. Try again in ${LOCK_MIN} minutes.`, 401);
  const a = adminRecord();
  if (!a) throw bad('Admin login is not set up yet. Add ADMIN_EMAIL and ADMIN_PASSWORD in Vercel and redeploy.', 401);
  if (a.bootstrap && a.email === req.team?.email) throw bad('Configure a different administrator email from your normal owner account.');
  const email = String(body.email || '').trim().toLowerCase();
  const pw = String(body.password || '');
  const ok = sameText(email, a.email) && (a.bootstrap ? sameText(pw, process.env.ADMIN_PASSWORD || '') : checkPassword(pw, a.passHash));
  if (!ok) throw fail(s, req, `Wrong email or password for ${email.slice(0, 60)}`);
  const reset = /^(1|true|yes)$/i.test(process.env.ADMIN_RESET_2FA || '');
  // Temporary operator-controlled recovery still requires team and administrator credentials.
  const enroll = !a.totpSecret || (reset && !!req.team?.sid);
  const ticket = crypto.randomBytes(24).toString('hex');
  s.loginTicket = { ...binding(req), hash: sha(ticket), until: Date.now() + 5 * 60000, enroll, secret: enroll ? newSecret() : null };
  db.save();
  if (!enroll) return { step: 'code', ticket };
  const label = encodeURIComponent(`Quote Desk:${a.email}`);
  const otpauth = `otpauth://totp/${label}?secret=${s.loginTicket.secret}&issuer=${encodeURIComponent('Quote Desk')}&algorithm=SHA1&digits=6&period=30`;
  const QR = require('qrcode');
  return { step: 'enroll', ticket, qr: await QR.toString(otpauth, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }) };
}

// Step 2: the 6-digit code. On success creates the session cookie.
function loginCode(body, req, res) {
  const s = db.load();
  if (lockedOut(s)) throw bad(`Too many wrong attempts. Try again in ${LOCK_MIN} minutes.`, 401);
  const t = s.loginTicket;
  const given = Buffer.from(sha(String(body.ticket || '')));
  if (!t || !matchesBinding(t, req) || Date.now() > t.until || !crypto.timingSafeEqual(given, Buffer.from(t.hash))) throw bad('Login timed out. Enter your password again.', 401);
  let a = adminRecord();
  const secret = t.enroll ? t.secret : a.totpSecret;
  const step = checkTotp(secret, body.code, t.enroll ? -1 : a.lastStep ?? -1);
  if (step == null) throw fail(s, req, 'Wrong authenticator code');
  if (a.bootstrap) { a = { email: a.email, passHash: hashPassword(process.env.ADMIN_PASSWORD), createdAt: new Date().toISOString() }; audit('admin_created', `Admin account created for ${a.email}`, req); }
  if (t.enroll) { s.sessions = []; a.totpSecret = secret; a.totpSince = new Date().toISOString(); audit('2fa_enrolled', 'Two-factor authentication turned on', req); }
  a.lastStep = step;
  s.admin = a;
  s.loginTicket = null;
  s.loginFails = null;
  const token = crypto.randomBytes(32).toString('hex');
  s.sessions = [...(s.sessions || []).filter((x) => x.until > Date.now()), { ...binding(req), hash: sha(token), until: Date.now() + SESSION_HOURS * 3600000, at: new Date().toISOString(), ip: clientIp(req) }].slice(-20);
  audit('login', 'Signed in', req);
  db.save();
  setCookie(req, res, token, SESSION_HOURS * 3600);
  return { ok: true, email: a.email };
}

function setCookie(req, res, value, maxAge, name = COOKIE) {
  const secure = (process.env.VERCEL || req.socket?.encrypted || String(req.headers['x-forwarded-proto'] || '') === 'https') ? '; Secure' : '';
  res.appendHeader('Set-Cookie', `${name}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`);
}
const cookieOf = (req) => (String(req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([a-f0-9]{64})`)) || [])[1];

// Returns the admin email when the request carries a live session, else null
function sessionOf(req) {
  const token = cookieOf(req);
  if (!token) return null;
  const s = db.load();
  const h = sha(token);
  const hit = (s.sessions || []).find((x) => matchesBinding(x, req) && x.hash === h && x.until > Date.now());
  return hit && s.admin ? s.admin.email : null;
}

// Expire stale, unrecognized or differently bound admin cookies as well (e.g. shared browser).
function endBrowserSession(req, res) {
  const token = cookieOf(req);
  if (token && db.load().sessions.some(s => s.hash === sha(token))) logout(req, res);
  else setCookie(req, res, '', 0);
}

function logout(req, res, all = false) {
  const s = db.load();
  const h = sha(cookieOf(req) || '');
  s.sessions = all ? [] : (s.sessions || []).filter((x) => x.hash !== h);
  audit('logout', all ? 'Signed out on every device' : 'Signed out', req);
  db.save();
  setCookie(req, res, '', 0);
}

// Sensitive changes (UPI ID, business details, password, permanent delete) need a fresh authenticator code
function requireCode(code, req, what) {
  const s = db.load();
  const a = s.admin;
  // 400, not 401: a wrong code here must not sign the admin out of the app
  if (!a?.totpSecret) throw bad('Two-factor authentication is not set up');
  if (lockedOut(s)) throw bad(`Too many wrong attempts. Try again in ${LOCK_MIN} minutes.`);
  // Inside a signed-in session the code just used to sign in may be reused, so the admin need not wait 30 seconds
  const step = checkTotp(a.totpSecret, code, (a.lastStep ?? 0) - 1);
  if (step == null) { const e = fail(s, req, `Wrong code while trying to ${what}`); db.save(); e.message = 'That authenticator code is not correct'; e.code = 400; throw e; }
  a.lastStep = step;
  db.save();
}

function changePassword(body, req) {
  const a = db.load().admin;
  if (!checkPassword(body.current, a.passHash)) throw bad('Current password is not correct');
  const pw = String(body.next || '');
  if (pw === process.env.TEAM_PASSWORD) throw bad('Use a different password for the administrator.');
  if (pw.length < 10 || !/[A-Za-z]/.test(pw) || !/\d/.test(pw)) throw bad('Use at least 10 characters with letters and numbers');
  requireCode(body.code, req, 'change the password');
  a.passHash = hashPassword(pw);
  a.passChangedAt = new Date().toISOString();
  const s = db.load();
  const current = sha(cookieOf(req) || '');
  s.sessions = (s.sessions || []).filter(session => session.hash === current);
  s.loginTicket = null;
  audit('password', 'Password changed', req);
  db.save();
}

// Keep the existing factor active until the owner proves possession of the replacement.
async function beginRotation(body, req) {
  const s = db.load();
  if (!checkPassword(body.current, s.admin.passHash)) throw bad('Current admin password is not correct');
  requireCode(body.code, req, 'replace the authenticator');
  const secret = newSecret();
  s.rotation = { secret, session: sha(cookieOf(req)), ...binding(req), until: Date.now() + 300000 };
  db.save();
  const label = encodeURIComponent(`Quote Desk:${s.admin.email}`);
  const uri = `otpauth://totp/${label}?secret=${secret}&issuer=Quote%20Desk&algorithm=SHA1&digits=6&period=30`;
  return { qr: await require('qrcode').toString(uri, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }) };
}
function completeRotation(body, req, res) {
  const s = db.load(), pending = s.rotation;
  if (!pending || pending.session !== sha(cookieOf(req)) || !matchesBinding(pending, req) || pending.until < Date.now()) {
    throw bad('Replacement timed out. Start again.');
  }
  if (lockedOut(s)) throw bad('Too many attempts. Try again later.');
  const step = checkTotp(pending.secret, body.code);
  if (step == null) {
    fail(s, req, 'Incorrect verification for replacement authenticator');
    throw bad('Enter the code from the new authenticator entry');
  }
  s.admin.totpSecret = pending.secret;
  s.admin.totpSince = new Date().toISOString();
  s.admin.lastStep = step;
  s.rotation = null;
  s.loginTicket = null;
  s.loginFails = null;
  audit('2fa_enrolled', 'Authenticator replaced; previous admin sessions revoked', req);
  logout(req, res, true);
}

function changeEmail(body, req) {
  const s = db.load(), a = s.admin;
  if (!checkPassword(body.current, a.passHash)) throw bad('Current admin password is not correct');
  const next = String(body.next || '').trim().toLowerCase();
  if (next.length > 254 || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(next)) throw bad('Enter a valid admin email');
  if (next === req.team?.email) throw bad('Choose a different email from your normal account');
  requireCode(body.code, req, 'change the admin email');
  a.email = next;
  const current = sha(cookieOf(req) || '');
  s.sessions = s.sessions.filter(session => session.hash === current);
  s.loginTicket = null;
  audit('settings', 'Admin sign-in email changed', req);
  db.save();
}

// Browser forms on other sites cannot add this header, so with SameSite=Strict cookies this blocks CSRF
const fromApp = (req) => req.method === 'GET' || req.headers['x-requested-with'] === 'quotedesk';

module.exports = {
  sanitize, cleanLine, cleanText, csvCell, bad,
  teamLogin, teamOf, teamLogout, beginRotation, completeRotation, changeEmail, configured, loginPassword, loginCode, sessionOf, endBrowserSession, logout, requireCode, changePassword, audit, fromApp, clientIp,
  _totp: { hotp, checkTotp, base32, unbase32 },
};
