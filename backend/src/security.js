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

// Google authenticates an identity; only the owner or explicitly approved staff
// can open the shared workspace. The token audience is the operator's web client ID.
function googleClientId() {
  const id = (process.env.GOOGLE_CLIENT_ID || '').trim();
  return /^[a-zA-Z0-9-]+\.apps\.googleusercontent\.com$/.test(id) ? id : null;
}
const ownerMail = () => String(process.env.GOOGLE_OWNER_EMAIL || process.env.ADMIN_EMAIL || '').trim().toLowerCase();
const approved = email => email === ownerMail() || (db.load().settings.googleMembers || []).includes(email);
const cookieToken = (req, name) => (String(req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${name}=([a-f0-9]{64})(?:;|$)`)) || [])[1];
const teamToken = req => cookieToken(req, 'qd_team');
function teamOf(req) {
  const token = teamToken(req);
  if (!token || !googleClientId()) return null;
  const digest = sha(token);
  const found = (db.load().teamSessions || []).find(x => x.hash === digest && x.until > Date.now() && x.googleSub && x.aud === googleClientId());
  return found && approved(found.email) ? { email: found.email, sid: digest } : null;
}
const customerToken = req => cookieToken(req, 'qd_google_user');
async function googleCustomerOf(req) {
  const token = customerToken(req);
  if (!token || !googleClientId()) return null;
  const user = await db.getCustomer(sha(token));
  return user && user.aud === googleClientId() && user.iss === 'https://accounts.google.com' ? user : null;
}
function googleChallenge(req, res) {
  const clientId = googleClientId();
  if (!clientId) return { configured: false };
  const secret = crypto.randomBytes(32).toString('hex');
  setCookie(req, res, secret, 600, 'qd_google_challenge');
  return { configured: true, clientId, nonce: sha(secret) };
}
let googleKeys;
async function teamGoogle(body, req, res) {
  const aud = googleClientId(), challenge = cookieToken(req, 'qd_google_challenge');
  if (!aud || !challenge || typeof body.credential !== 'string' || body.credential.length > 10000) {
    throw bad('Start Google sign-in again.', 401);
  }
  const lib = await import('jose');
  googleKeys ||= lib.createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'), {
    timeoutDuration: 5000, [lib.customFetch]: (...args) => fetch(...args),
  });
  let claims;
  try {
    const verified = await lib.jwtVerify(body.credential, googleKeys, {
      algorithms: ['RS256'], issuer: ['accounts.google.com', 'https://accounts.google.com'], audience: aud,
      requiredClaims: ['exp', 'iat', 'sub', 'nonce', 'email'], maxTokenAge: '10m', clockTolerance: 5,
    });
    claims = verified.payload;
  } catch { throw bad('Google sign-in could not be verified. Please try again.', 401); }
  if (claims.aud !== aud || (claims.azp && claims.azp !== aud) || claims.nonce !== sha(challenge) ||
      typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 255 || typeof claims.email !== 'string' ||
      claims.email_verified !== true) throw bad('Google sign-in could not be verified.', 401);
  const email = claims.email.toLowerCase();
  if (email.length > 254 || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email)) throw bad('Invalid Google account email', 401);
  const store = db.load();
  const pins = store.googleBindings || [];
  const pin = pins.find(entry => entry.email === email);
  const authoritative = email.endsWith('@gmail.com') || (typeof claims.hd === 'string' && claims.hd.length > 0);
  const isStaff = approved(email) && authoritative && (!pin || pin.sub === claims.sub);

  // Every verified Google subject can sign in. Email alone never grants ownership of an invoice.
  // Changing accounts must discard any old elevated, staff and customer sessions in this browser.
  await teamLogout(req, res, isStaff ? 'team' : 'personal');
  const personal = crypto.randomBytes(32).toString('hex');
  await db.putCustomer(sha(personal), { iss: 'https://accounts.google.com', sub: claims.sub, email, aud });
  setCookie(req, res, personal, 8 * 3600, 'qd_google_user');
  if (isStaff) {
    if (!pin) (store.googleBindings ||= []).push({ email, sub: claims.sub });
    const token = crypto.randomBytes(32).toString('hex'), now = Date.now();
    store.teamSessions = [...(store.teamSessions || []).filter(x => x.until > now && x.googleSub),
      { hash: sha(token), email, googleSub: claims.sub, aud, until: now + 8 * 3600000 }].slice(-50);
    audit('login', 'Approved Google account signed in to team workspace', req);
    setCookie(req, res, token, 8 * 3600, 'qd_team');
  }
  return { email, workspace: isStaff ? 'team' : 'personal', admin: false };
}
function googleMembers() { return { owner: ownerMail(), members: db.load().settings.googleMembers || [] }; }
function setGoogleMembers(body, req) {
  if (!Array.isArray(body.members) || body.members.length > 50) throw bad('Up to 50 team emails are allowed');
  const members = [...new Set(body.members.map(v => String(v).trim().toLowerCase()).filter(v => v && v !== ownerMail()))];
  if (members.some(v => v.length > 254 || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(v))) throw bad('Enter valid team email addresses');
  requireCode(body.code, req, 'change Google workspace access');
  const store = db.load();
  store.settings.googleMembers = members;
  store.googleBindings = (store.googleBindings || []).filter(x => approved(x.email));
  store.teamSessions = (store.teamSessions || []).filter(x => approved(x.email));
  audit('settings', 'Google workspace access list updated', req);
}
async function teamLogout(req, res, nextWorkspace = null) {
  const personal = customerToken(req);
  if (personal) await db.dropCustomer(sha(personal));
  if (!nextWorkspace) setCookie(req, res, '', 0, 'qd_google_user');
  const token = teamToken(req), store = db.load();
  endBrowserSession(req, res);
  if (token) {
    store.teamSessions = (store.teamSessions || []).filter(x => x.hash !== sha(token));
    db.save();
  }
  if (nextWorkspace !== 'team') setCookie(req, res, '', 0, 'qd_team');
  setCookie(req, res, '', 0, 'qd_google_challenge');
}
const deviceToken = req => req.newAdminDevice || cookieToken(req, 'qd_admin_device');
function binding(req) {
  if (req.team?.sid) return { accountSid: req.team.sid };
  const device = deviceToken(req);
  if (!device) return null;
  // Bound to a fresh HttpOnly browser secret AND the current identity context.
  const context = req.googleUser ? `google:${customerToken(req)}` : req.account?.sid ? `account:${req.account.sid}` : 'guest';
  return { standaloneBinding: sha(`direct-admin:${device}:${context}`) };
}
function matchesBinding(record, req) {
  const expected = binding(req);
  if (!expected) return false;
  return expected.accountSid ? !record.standaloneBinding && record.accountSid === expected.accountSid
    : !record.accountSid && record.standaloneBinding === expected.standaloneBinding;
}
const ticketKey = req => req.team ? 'loginTicket' : 'directAdminTicket';
async function directBudget(req) {
  if (!await db.allowDirectAdmin(sha(clientIp(req)))) throw bad('Too many sign-in attempts. Try again in 15 minutes.', 429);
}

// Step 1: email + password. Returns a short-lived ticket for step 2.
async function loginPassword(body, req, res) {
  const s = db.load();
  if (lockedOut(s)) throw bad(`Too many wrong attempts. Try again in ${LOCK_MIN} minutes.`, 401);
  const a = adminRecord();
  if (!a) throw bad('Admin login is not set up yet. Add ADMIN_EMAIL and ADMIN_PASSWORD in Vercel and redeploy.', 401);
  const email = String(body.email || '').trim().toLowerCase();
  const pw = String(body.password || '');
  const ok = sameText(email, a.email) && (a.bootstrap ? sameText(pw, process.env.ADMIN_PASSWORD || '') : checkPassword(pw, a.passHash));
  if (!ok) {
    if (req.team) throw fail(s, req, `Wrong email or password for ${email.slice(0, 60)}`);
    audit('login_failed', 'Incorrect standalone administrator credentials', req);
    throw bad('Email, password or code is not correct', 401);
  }
  if (!req.team) {
    req.newAdminDevice = crypto.randomBytes(32).toString('hex');
    setCookie(req, res, req.newAdminDevice, 5 * 60, 'qd_admin_device');
  }
  const reset = /^(1|true|yes)$/i.test(process.env.ADMIN_RESET_2FA || '');
  // Temporary operator-controlled recovery still requires team and administrator credentials.
  const enroll = !a.totpSecret || (reset && req.team?.email === ownerMail());
  const ticket = crypto.randomBytes(24).toString('hex');
  const key = ticketKey(req);
  s[key] = { ...binding(req), attempts: 0, hash: sha(ticket), until: Date.now() + 5 * 60000, enroll, secret: enroll ? newSecret() : null };
  db.save();
  if (!enroll) return { step: 'code', ticket };
  const label = encodeURIComponent(`Quote Desk:${a.email}`);
  const otpauth = `otpauth://totp/${label}?secret=${s[key].secret}&issuer=${encodeURIComponent('Quote Desk')}&algorithm=SHA1&digits=6&period=30`;
  const QR = require('qrcode');
  return { step: 'enroll', ticket, qr: await QR.toString(otpauth, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }) };
}

// Step 2: the 6-digit code. On success creates the session cookie.
function loginCode(body, req, res) {
  const s = db.load();
  if (lockedOut(s)) throw bad(`Too many wrong attempts. Try again in ${LOCK_MIN} minutes.`, 401);
  const key = ticketKey(req);
  const t = s[key];
  const given = Buffer.from(sha(String(body.ticket || '')));
  if (!t || !matchesBinding(t, req) || Date.now() > t.until || !crypto.timingSafeEqual(given, Buffer.from(t.hash))) throw bad('Login timed out. Enter your password again.', 401);
  let a = adminRecord();
  const secret = t.enroll ? t.secret : a.totpSecret;
  const step = checkTotp(secret, body.code, t.enroll ? -1 : a.lastStep ?? -1);
  if (step == null) {
    if (req.team) throw fail(s, req, 'Wrong authenticator code');
    t.attempts = (t.attempts || 0) + 1;
    if (t.attempts >= MAX_FAILS) s[key] = null;
    audit('login_failed', 'Incorrect standalone administrator authenticator code', req);
    throw bad('Email, password or code is not correct', 401);
  }
  if (a.bootstrap) { a = { email: a.email, passHash: hashPassword(process.env.ADMIN_PASSWORD), createdAt: new Date().toISOString() }; audit('admin_created', `Admin account created for ${a.email}`, req); }
  if (t.enroll) { s.sessions = []; a.totpSecret = secret; a.totpSince = new Date().toISOString(); audit('2fa_enrolled', 'Two-factor authentication turned on', req); }
  a.lastStep = step;
  s.admin = a;
  s.loginTicket = null;
  s.directAdminTicket = null;
  s.loginFails = null;
  const token = crypto.randomBytes(32).toString('hex');
  s.sessions = [...(s.sessions || []).filter((x) => x.until > Date.now()), { ...binding(req), hash: sha(token), until: Date.now() + SESSION_HOURS * 3600000, at: new Date().toISOString(), ip: clientIp(req) }].slice(-20);
  audit('login', 'Signed in', req);
  db.save();
  setCookie(req, res, token, SESSION_HOURS * 3600);
  if (!req.team) setCookie(req, res, deviceToken(req), SESSION_HOURS * 3600, 'qd_admin_device');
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
  const store = db.load();
  if (store.directAdminTicket && matchesBinding(store.directAdminTicket, req)) {
    store.directAdminTicket = null;
    db.save();
  }
  const token = cookieOf(req);
  if (token && db.load().sessions.some(s => s.hash === sha(token))) logout(req, res);
  else {
    setCookie(req, res, '', 0);
    setCookie(req, res, '', 0, 'qd_admin_device');
  }
}

function logout(req, res, all = false) {
  const s = db.load();
  const h = sha(cookieOf(req) || '');
  s.sessions = all ? [] : (s.sessions || []).filter((x) => x.hash !== h);
  audit('logout', all ? 'Signed out on every device' : 'Signed out', req);
  db.save();
  setCookie(req, res, '', 0);
  setCookie(req, res, '', 0, 'qd_admin_device');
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
  if (pw.length < 10 || !/[A-Za-z]/.test(pw) || !/\d/.test(pw)) throw bad('Use at least 10 characters with letters and numbers');
  requireCode(body.code, req, 'change the password');
  a.passHash = hashPassword(pw);
  a.passChangedAt = new Date().toISOString();
  const s = db.load();
  const current = sha(cookieOf(req) || '');
  s.sessions = (s.sessions || []).filter(session => session.hash === current);
  s.loginTicket = null;
  s.directAdminTicket = null;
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
  s.directAdminTicket = null;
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
  s.directAdminTicket = null;
  audit('settings', 'Admin sign-in email changed', req);
  db.save();
}

// Browser forms on other sites cannot add this header, so with SameSite=Strict cookies this blocks CSRF
const fromApp = (req) => req.method === 'GET' || req.headers['x-requested-with'] === 'quotedesk';

module.exports = {
  sanitize, cleanLine, cleanText, csvCell, bad,
  googleCustomerOf, googleChallenge, teamGoogle, googleMembers, setGoogleMembers, directBudget, teamOf, teamLogout, beginRotation, completeRotation, changeEmail, configured, loginPassword, loginCode, sessionOf, endBrowserSession, logout, requireCode, changePassword, audit, fromApp, clientIp,
  _totp: { hotp, checkTotp, base32, unbase32 },
};
