// Security helpers: input sanitization, admin email/password login, sessions and an audit log.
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
// Only a platform proxy can be trusted to report the visitor's address: Vercel's edge overwrites these
// headers. Anywhere else a visitor could type them to dodge the sign-in and enquiry limits, so the
// connection's own address is used (set TRUST_PROXY=1 only behind a proxy that overwrites them).
const trustProxy = () => !!process.env.VERCEL || process.env.TRUST_PROXY === '1';
const clientIp = (req) => String((trustProxy() && (req.headers['x-vercel-forwarded-for'] || req.headers['x-forwarded-for'] || req.headers['x-real-ip']))
  || req.socket?.remoteAddress || '').split(',')[0].trim().slice(0, 64);

// ---------- Administrator password login ----------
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
  return bad(s.loginFails.count >= MAX_FAILS ? `Too many wrong attempts. Try again in ${LOCK_MIN} minutes.` : 'Email or password is not correct', 401);
}

// Google authenticates an identity; only the owner or explicitly approved staff
// can open the shared workspace. The token audience is the operator's web client ID.
function googleClientId() {
  // A value pasted with quotes or spaces still works; anything that is not a client ID is ignored.
  const id = (process.env.GOOGLE_CLIENT_ID || '').trim().replace(/^['"]|['"]$/g, '').trim();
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
  requirePassword(body.current, req, 'change Google workspace access');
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
async function directBudget(req) {
  if (!await db.allowDirectAdmin(sha(clientIp(req)))) throw bad('Too many sign-in attempts. Try again in 15 minutes.', 429);
}

// Explicit opt-in; any non-empty non-false value enforces the challenge rather than
// silently falling back to password-only. Never write login codes to the dev outbox.
const emailOtpEnabled = () => !['', '0', 'false', 'off', 'no'].includes((process.env.ADMIN_EMAIL_OTP_ENABLED || '').trim().toLowerCase());
const otpContext = (a, req) => sha(JSON.stringify([binding(req), a.email, a.passHash, a.authEpoch || '']));
const otpProof = (ticket, code) => crypto.createHmac('sha256', ticket).update(`quotedesk:admin-email-otp:${code}`).digest('hex');
async function challengeAdmin(a, req, res) {
  const apiKey = (process.env.RESEND_API_KEY || '').trim().replace(/^['"]|['"]$/g, '').replace(/^Bearer\s+/i, '');
  const from = (process.env.EMAIL_FROM || '').trim();
  if (!apiKey || !from) throw bad('Admin email verification is unavailable. Contact the owner.', 502);
  const ticket = crypto.randomBytes(32).toString('hex');
  const id = sha(ticket);
  const code = crypto.randomInt(1000000).toString().padStart(6, '0');
  if (!await db.reserveOtp(id, otpContext(a, req), otpProof(ticket, code))) {
    throw bad('A code was requested recently. Use the latest email or try again later.', 429);
  }
  try {
    const sent = await fetch('https://api.resend.com/emails', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12000),
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': `admin-otp-${id}` },
      body: JSON.stringify({ from, to: [a.email], subject: 'QuoteDesk admin sign-in code',
        text: `Your QuoteDesk admin sign-in code is ${code}. It expires in 5 minutes. Do not share it. If you did not request this code, contact the owner.` }),
    });
    if (!sent.ok || !(await sent.json()).id) throw new Error('Delivery not accepted');
  } catch {
    await db.cancelOtp(id);
    throw bad('Could not send the admin sign-in code. Check the sender configuration and try again later.', 502);
  }
  if (!req.team) setCookie(req, res, deviceToken(req), 300, 'qd_admin_device');
  return { step: 'email-otp', ticket, expiresInSeconds: 300 };
}
async function verifyEmailOtp(body, req, res) {
  const a = db.load().admin;
  if (!emailOtpEnabled() || !a || !binding(req) || typeof body.ticket !== 'string' || !/^[a-f0-9]{64}$/.test(body.ticket)) throw bad('Code invalid or expired. Sign in again.', 401);
  const code = typeof body.code === 'string' && /^\d{6}$/.test(body.code) ? body.code : 'invalid';
  if (!await db.consumeOtp(sha(body.ticket), otpContext(a, req), otpProof(body.ticket, code))) {
    throw bad('Code invalid or expired. Use the latest code or sign in again.', 401);
  }
  return issueAdminSession(a, req, res, true);
}

// Always verify the password first, regardless of whether email verification is enabled.
async function loginPassword(body, req, res) {
  const s = db.load();
  if (lockedOut(s)) throw bad(`Too many wrong attempts. Try again in ${LOCK_MIN} minutes.`, 401);
  let a = adminRecord();
  if (!a) throw bad('Admin sign-in is not configured. Contact the owner.', 401);
  const email = String(body.email || '').trim().toLowerCase();
  const pw = String(body.password || '');
  const ok = sameText(email, a.email) && (a.bootstrap ? sameText(pw, process.env.ADMIN_PASSWORD || '') : checkPassword(pw, a.passHash));
  if (!ok) {
    if (req.team) throw fail(s, req, 'Incorrect administrator credentials');
    audit('login_failed', 'Incorrect standalone administrator credentials', req);
    throw bad('Email or password is not correct', 401);
  }
  if (a.bootstrap) {
    a = { email: a.email, passHash: hashPassword(pw), createdAt: new Date().toISOString() };
    s.admin = a;
    audit('admin_created', 'Administrator account initialized', req);
  }
  if (!req.team) req.newAdminDevice = crypto.randomBytes(32).toString('hex');
  if (emailOtpEnabled()) return await challengeAdmin(a, req, res);
  return issueAdminSession(a, req, res, false);
}
function issueAdminSession(a, req, res, emailOtp) {
  const s = db.load();
  s.loginFails = null;
  // Old, uncompleted enrollment/recovery challenges cannot be resumed.
  s.loginTicket = null;
  s.directAdminTicket = null;
  s.rotation = null;
  const token = crypto.randomBytes(32).toString('hex');
  s.sessions = [...(s.sessions || []).filter(x => x.until > Date.now() && x.hash !== sha(cookieOf(req) || '')),
    { ...binding(req), emailOtp, hash: sha(token), until: Date.now() + SESSION_HOURS * 3600000, at: new Date().toISOString(), ip: clientIp(req) }].slice(-20);
  audit('login', 'Administrator signed in', req);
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
  const hit = (s.sessions || []).find((x) => matchesBinding(x, req) && x.hash === h && x.until > Date.now() && (!emailOtpEnabled() || x.emailOtp === true));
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
  if (all && s.admin) s.admin.authEpoch = crypto.randomBytes(16).toString('hex');
  s.sessions = all ? [] : (s.sessions || []).filter((x) => x.hash !== h);
  audit('logout', all ? 'Signed out on every device' : 'Signed out', req);
  db.save();
  setCookie(req, res, '', 0);
  setCookie(req, res, '', 0, 'qd_admin_device');
}

// Prevent a stale or unattended browser session from changing payment or account details.
function requirePassword(password, req, what) {
  const s = db.load();
  if (!sessionOf(req)) throw bad('Please sign in', 401);
  if (lockedOut(s)) throw bad(`Too many wrong attempts. Try again in ${LOCK_MIN} minutes.`);
  if (typeof password !== 'string' || !password) throw bad('Enter your current admin password');
  if (!checkPassword(password, s.admin.passHash)) {
    fail(s, req, `Incorrect password while trying to ${what}`);
    throw bad('Current admin password is not correct');
  }
}

function changePassword(body, req) {
  const a = db.load().admin;
  requirePassword(body.current, req, 'change the password');
  const pw = String(body.next || '');
  if (pw.length < 10 || !/[A-Za-z]/.test(pw) || !/\d/.test(pw)) throw bad('Use at least 10 characters with letters and numbers');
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

function changeEmail(body, req) {
  const s = db.load(), a = s.admin;
  requirePassword(body.current, req, 'change the admin email');
  const next = String(body.next || '').trim().toLowerCase();
  if (next.length > 254 || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(next)) throw bad('Enter a valid admin email');
  if (next === req.team?.email) throw bad('Choose a different email from your normal account');
  a.email = next;
  a.authEpoch = crypto.randomBytes(16).toString('hex');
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
  googleCustomerOf, googleChallenge, teamGoogle, googleMembers, setGoogleMembers, directBudget, teamOf, teamLogout, changeEmail, configured, emailOtpEnabled, loginPassword, verifyEmailOtp, sessionOf, endBrowserSession, logout, requirePassword, changePassword, audit, fromApp, clientIp,
};
