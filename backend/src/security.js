// Security helpers: input sanitization, admin email/password login, sessions and an audit log.
// Validate request structure here. Renderers still encode for their own output contexts.
const crypto = require('crypto');
const db = require('./db');
const ops = require('./operations');
const mfa = require('./admin-mfa');
const authenticator = require('./authenticator');
const sessions = require('./sessions');
const { providerFetch } = require('./urls');

const bad = (msg, code = 400) => Object.assign(new Error(msg), { code });

// ---------- Sanitization ----------
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F​‪-‮⁦-⁩]/g;
const TAGS = /<\/?[a-z!][^>]*>/gi;
// Browser forms send scalars except for these structured fields. Reject bad
// shapes before any field reaches numeric conversion, rendering or persistence.
const OBJECT_FIELDS = new Set(['client', 'adjustment', 'addItem', 'rates', 'overheads', 'autoSend', 'terms', 'team', 'hours']);
const ROW_FIELDS = new Set(['items', 'custom', 'catalog', 'milestones', 'selections', 'records', 'profiles', 'benchmarks']);
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function checkField(key, value) {
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(key) || key === 'prototype' || Object.hasOwn(Object.prototype, key)) {
    throw bad('Invalid request field');
  }
  if (value === null) return;
  if (key === 'autoSend' && typeof value === 'boolean') return;
  if (key === 'keywords' && typeof value === 'string') return;
  if (OBJECT_FIELDS.has(key)) {
    if (!isRecord(value)) throw bad('Expected a settings object');
  } else if (ROW_FIELDS.has(key)) {
    if (!Array.isArray(value) || !value.every(isRecord)) throw bad('Expected a list of records');
  } else if (key === 'members' || key === 'keywords') {
    if (!Array.isArray(value) || !value.every(item => typeof item === 'string')) throw bad('Expected a list of names');
  } else if (typeof value === 'object') {
    throw bad('Expected a simple field value');
  }
}

function sanitize(value, depth = 0) {
  if (depth > 6) throw bad('Too many nested fields');
  if (typeof value === 'string') {
    if (value.length > 10000) throw bad('Field is too long');
    return value.normalize('NFC').replace(CONTROL, '');
  }
  if (Array.isArray(value)) {
    if (value.length > 200) throw bad('Too many list entries');
    return value.map(item => sanitize(item, depth + 1));
  }
  if (isRecord(value)) {
    const fields = Object.entries(value);
    if (fields.length > 100) throw bad('Too many request fields');
    const out = {};
    for (const [key, item] of fields) {
      checkField(key, item);
      out[key] = sanitize(item, depth + 1);
    }
    return out;
  }
  if (value === null || typeof value === 'boolean' || Number.isFinite(value)) return value;
  throw bad('Invalid field value');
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

// Frame line breaks and quotes as one field. Treat leading spreadsheet
// operators as text even after spaces, control marks or Unicode formatting.
function csvCell(value) {
  let text = String(value ?? '').replace(CONTROL, '');
  const prefix = text.normalize('NFKC');
  if (/^[\s\p{Cf}]*[=+@\-\t\r\n]/u.test(prefix)) text = "'" + text;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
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
  const store = db.load();
  ops.audit(store, type, text, req ? clientIp(req) : '');
  if (['password', 'upi', 'settings', 'recovery', 'finance'].includes(type)) {
    const label = req && adminRecordFor(req)?.label;
    if (label) store.audit[0].device = label;
  }
  db.save();
}

function accountNotices() {
  const sensitive = /^(UPI receiving account changed|UPI payee name changed|Password changed|Password reset verified|Admin sign-in email changed|Google workspace access list updated|Duplicate payment policy changed)/;
  return (db.load().audit || []).filter(row => sensitive.test(row.text)).slice(0, 20)
    .map(({ at, text, device }) => ({ at, text, device: device || '' }));
}
// Only a platform proxy can be trusted to report the visitor's address: Vercel's edge overwrites these
// headers. Anywhere else a visitor could type them to dodge the sign-in and enquiry limits, so the
// connection's own address is used (set TRUST_PROXY=1 only behind a proxy that overwrites them).
const trustProxy = () => !!process.env.VERCEL || process.env.TRUST_PROXY === '1';
const clientIp = (req) => String((trustProxy() && (req.headers['x-vercel-forwarded-for'] || req.headers['x-forwarded-for'] || req.headers['x-real-ip']))
  || req.socket?.remoteAddress || '').split(',')[0].trim().slice(0, 64);

// ---------- Administrator password login ----------
const MAX_FAILS = 5, LOCK_MIN = 15, MAX_DIRECT_FAILS = 10;
const COOKIE = 'qd_session';

// The first admin comes from ADMIN_EMAIL / ADMIN_PASSWORD (set in Vercel). After the first login the password
// is kept only as a hash in storage and can be changed from the Admin panel.
function adminRecord() {
  const s = db.load();
  const email = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const pw = process.env.ADMIN_PASSWORD || '';
  if (s.admin) {
    // One-time owner handover, set only by whoever controls the deployment's
    // environment: ADMIN_RESET_FROM must equal the saved admin email. The next
    // sign-in with the new ADMIN_EMAIL / ADMIN_PASSWORD replaces the account.
    // Once moved, the saved email no longer matches, so it cannot repeat.
    const from = (process.env.ADMIN_RESET_FROM || '').trim().toLowerCase();
    if (from && email && pw && from === String(s.admin.email || '').toLowerCase() && from !== email) {
      return { email, bootstrap: true, resetFrom: s.admin.email };
    }
    return s.admin;
  }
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
const cookieToken = sessions.token;
const teamToken = req => cookieToken(req, 'qd_team');
function teamOf(req) {
  const token = teamToken(req);
  if (!token || !googleClientId()) return null;
  const digest = sha(token);
  const found = (db.load().teamSessions || []).find(x => x.hash === digest && sessions.bounds('team', x) && x.googleSub && x.aud === googleClientId());
  return found && approved(found.email) ? { email: found.email, sid: digest, timing: found } : null;
}
const customerToken = req => cookieToken(req, 'qd_google_user');
async function googleCustomerOf(req) {
  const token = customerToken(req);
  if (!token || !googleClientId()) return null;
  const portalKey = sha(token);
  const timing = await db.getCustomer(portalKey);
  const user = timing?.identity;
  if (!user || user.aud !== googleClientId() || user.iss !== 'https://accounts.google.com') return null;
  return { ...user, portalKey, timing };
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
    timeoutDuration: 5000, [lib.customFetch]: (...args) => providerFetch('google', ...args),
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
  const portal = await db.putCustomer(sha(personal), { iss: 'https://accounts.google.com', sub: claims.sub, email, aud });
  setCookie(req, res, personal, sessions.remainingSeconds(portal), 'qd_google_user');
  if (isStaff) {
    if (!pin) (store.googleBindings ||= []).push({ email, sub: claims.sub });
    const token = crypto.randomBytes(32).toString('hex');
    const timing = sessions.create('team', portal.until);
    store.teamSessions = [
      ...(store.teamSessions || []).filter(x => sessions.bounds('team', x) && x.googleSub),
      { hash: sha(token), email, googleSub: claims.sub, aud, viewSeed: crypto.randomBytes(32).toString('base64'), label: crypto.randomBytes(3).toString('hex'), ...timing },
    ].slice(-50);
    audit('login', 'Approved Google account signed in to team workspace', req);
    setCookie(req, res, token, sessions.remainingSeconds(timing), 'qd_team');
  }
  return { email, workspace: isStaff ? 'team' : 'personal', admin: false };
}
// Access is read from the current workspace on every request, never from the browser.
function staffRights(email) {
  const profile = (db.load().settings.staff || []).find(row => row.email === email);
  return { scope: profile?.scope === 'own' ? 'own' : 'workspace', canDraft: profile?.canDraft === true,
    canSeeInvoices: profile?.canSeeInvoices ?? approved(email),
    id: profile?.id || ops.digest('original staff', email).slice(0, 24) };
}
function googleMembers() {
  const members = db.load().settings.googleMembers || [];
  return { configured: !!googleClientId(), owner: ownerMail(), members, profiles: members.map(email => ({ email, ...staffRights(email) })) };
}
function canRead(staff, quote) {
  if (!staff) return true;
  if (staff.scope !== 'workspace' && quote?.staffId !== staff.id) return false;
  return staff.canSeeInvoices || !(quote?.invoiceNumber || quote?.acceptedAt || quote?.payments?.length);
}
async function setGoogleMembers(body, req, res) {
  requireSecondFactor(req);
  if (!Array.isArray(body.members) || body.members.length > 50) throw bad('Up to 50 team emails are allowed');
  const members = [...new Set(body.members.map(v => String(v).trim().toLowerCase()).filter(v => v && v !== ownerMail()))];
  if (members.some(v => v.length > 254 || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(v))) throw bad('Enter valid team email addresses');
  const profiles = members.map(email => {
    const row = body.profiles?.find(person => person.email === email);
    if (row && !['own', 'workspace'].includes(row.scope)) throw bad('Choose the records this team member can see.');
    const current = staffRights(email);
    return { email, scope: row?.scope || (approved(email) ? current.scope : 'own'),
      canDraft: row ? row.canDraft === true : current.canDraft,
      canSeeInvoices: row && Object.hasOwn(row, 'canSeeInvoices') ? row.canSeeInvoices === true : current.canSeeInvoices };
  });
  const pending = await authorizeChange('change Google workspace access', profiles, body, req, res);
  if (pending) return pending;
  const store = db.load();
  const previous = store.settings.staff || [];
  store.settings.staff = profiles.map(row => ({ ...row,
    id: previous.find(old => old.email === row.email)?.id || crypto.randomBytes(12).toString('hex') }));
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

// Administrator MFA. The policy is enforced here for both login paths, not by the UI.
const emailOtpEnabled = () => mfa.policy().enabled;
const stateOf = a => [a.email, a.passHash, a.authEpoch || '', a.recoveryHash || ''];
const loginContext = (a, req) => [stateOf(a), binding(req)];
const recoveryContext = a => [stateOf(a), a.recoveryExpiresAt || ''];
const promptCookie = purpose => `qd_mfa_${purpose}`;

async function challenge(purpose, context, address, req, res) {
  const nonce = await mfa.issue(purpose, context, address);
  setCookie(req, res, nonce, mfa.ttl, promptCookie(purpose));
  return { step: purpose === 'address' ? 'new-email-otp' : 'email-otp', expiresInSeconds: mfa.ttl };
}

async function confirm(purpose, context, req, res, submitted, errorStatus = 400) {
  const name = promptCookie(purpose);
  const ok = await mfa.verify(purpose, context, cookieToken(req, name), submitted);
  if (!ok) throw bad('Code invalid or expired. Use the latest email in this browser or start again.', errorStatus);
  setCookie(req, res, '', 0, name);
}

async function verifyEmailOtp(body, req, res) {
  const a = db.load().admin;
  if (!emailOtpEnabled() || !a || !binding(req)) throw bad('Code invalid or expired. Sign in again.', 401);
  const context = loginContext(a, req);
  await confirm('login', context, req, res, body.code, 401);
  if (!sameText(JSON.stringify(context), JSON.stringify(loginContext(a, req)))) throw bad('Sign in again.', 401);
  return issueAdminSession(a, req, res, 'email');
}

// Only a current-password check can start the challenge. Verification uses
// the single-use, session/action/value-bound proof without resending that password.
function confirmAdministrator(req) {
  if (!sessionOf(req)) throw bad('Please sign in', 401);
  if (lockedOut(db.load())) throw bad(`Too many wrong attempts. Try again in ${LOCK_MIN} minutes.`);
}
function confirmApp(a, body, req) {
  if (!a.authenticator) return;
  if (!authenticator.verify(a.authenticator, body.appCode)) {
    fail(db.load(), req, 'Authenticator confirmation incomplete');
    throw bad('Enter a fresh code from your authenticator app.', sessionOf(req) ? 400 : 401);
  }
  db.save();
}

async function manageAuthenticator(body, req, res) {
  confirmAdministrator(req);
  const store = db.load();
  const a = store.admin;
  const session = adminRecordFor(req);
  if (!emailOtpEnabled()) throw bad('Enable email verification first.');
  const { operation } = body;
  if (operation === 'activate') {
    const draft = session.enrollment;
    if (!draft || a.authenticator || draft.until <= Date.now() || draft.context !== sha(JSON.stringify(stateOf(a)))) {
      throw bad('Restart authenticator setup.');
    }
    if (!authenticator.verify(draft, body.appCode)) {
      if (++draft.failed >= 5) delete session.enrollment;
      db.save();
      throw bad('That code did not match. Check the time on your device or restart setup.');
    }
    a.authenticator = { encrypted: draft.encrypted, used: draft.used };
  } else {
    if (operation !== (a.authenticator ? 'remove' : 'enroll')) throw bad('Refresh authenticator settings.');
    if (operation === 'enroll' && !adminSecurity(a).recoverySet) throw bad('Save a recovery code first.');
    const pending = await authorizeChange('change authenticator', operation, body, req, res);
    if (pending) return pending;
    if (operation === 'enroll') {
      const { image, encrypted } = await authenticator.enroll(a.email);
      session.enrollment = { encrypted, until: Date.now() + 300000, failed: 0, context: sha(JSON.stringify(stateOf(a))) };
      db.save();
      return { ok: true, image };
    }
    delete a.authenticator;
  }
  a.authEpoch = crypto.randomBytes(16).toString('hex');
  delete session.enrollment;
  delete session.deleteUntil;
  store.sessions = [session];
  audit('settings', a.authenticator ? 'Authenticator enabled; other admin sessions ended' : 'Authenticator removed; other admin sessions ended', req);
  return { ok: true };
}

// Sensitive changes always need the current password. When email codes are on,
// they also need a fresh code, so mail delivery must work. If the deployment owner
// explicitly switched email codes off, an admin session opened through the owner's
// Google account is the second factor (password alone only when Google is not set up).
function requireSecondFactor(req) {
  const { enabled, mailReady } = mfa.policy();
  if (enabled && !mailReady) throw bad('Set up email verification first. A password alone cannot authorise this change.', 403);
  if (googleFactor() && !(googleOwner(req) && adminRecordFor(req)?.factor === 'google')) {
    throw bad("Sign in with the owner's Google account to make this change.", 403);
  }
}
// With email codes off, the owner's verified Google account (pinned subject, owner address)
// replaces the email code: admin access then needs that Google session AND the password.
const googleFactor = () => !emailOtpEnabled() && !!googleClientId();
const googleOwner = req => !!(req?.team && req.team.email === ownerMail());

async function authorizeChange(action, details, body, req, res, newAddress = null) {
  const proceeding = emailOtpEnabled() && (Object.hasOwn(body, 'code') || (newAddress && Object.hasOwn(body, 'addressCode')));
  if (!proceeding || Object.hasOwn(body, 'current')) requirePassword(body.current, req, action);
  else confirmAdministrator(req);
  if (!proceeding) confirmApp(db.load().admin, body, req);
  if (!emailOtpEnabled()) return null;
  const a = db.load().admin;
  const context = [stateOf(a), sha(cookieOf(req)), action, details];
  if (newAddress && Object.hasOwn(body, 'addressCode')) {
    await confirm('address', context, req, res, body.addressCode);
    return null;
  }
  if (!Object.hasOwn(body, 'code')) return challenge('change', context, a.email, req, res);
  await confirm('change', context, req, res, body.code);
  // A change of sign-in mailbox requires proof of access to both mailboxes.
  if (newAddress) return challenge('address', context, newAddress, req, res);
  return null;
}

async function testDelivery(body, req, res) {
  if (Object.hasOwn(body, 'code') && !Object.hasOwn(body, 'current')) confirmAdministrator(req);
  else requirePassword(body.current, req, 'check email delivery');
  const a = db.load().admin;
  const context = [stateOf(a), sha(cookieOf(req))];
  if (!Object.hasOwn(body, 'code')) return challenge('test', context, a.email, req, res);
  await confirm('test', context, req, res, body.code);
  a.deliveryCheckedAt = new Date().toISOString();
  audit('settings', 'Administrator confirmed receipt of a test email', req);
  return { ok: true };
}

const recoveryLifetime = 365 * 24 * 60 * 60 * 1000;
function recoveryExpiry(a) {
  if (!a?.recoveryHash) return 0;
  if (a.recoveryExpiresAt) return Date.parse(a.recoveryExpiresAt) || 0;
  // Previously issued codes were random 160-bit values with a SHA-256 verifier.
  // Preserve their original issue date; never extend a code on each read.
  if (!/^[a-f0-9]{64}$/.test(a.recoveryHash)) return 0;
  const issued = db.load().audit.find(row => row.type === 'recovery' && row.text?.startsWith('New single-use recovery code'));
  const stamp = Date.parse(issued?.at || a.createdAt);
  return Number.isFinite(stamp) ? stamp + recoveryLifetime : 0;
}

function adminSecurity(a) {
  const { mandatory, enabled, mailReady } = mfa.policy();
  const expiry = recoveryExpiry(a);
  return {
    emailOtp: enabled, mandatory, mailReady,
    authenticator: !!a.authenticator, appAvailable: authenticator.ready(),
    recoverySet: expiry > Date.now(),
    recoveryExpiresAt: expiry ? new Date(expiry).toISOString() : null,
    deliveryCheckedAt: a.deliveryCheckedAt || null,
  };
}

function matchesRecovery(a, supplied) {
  if (typeof supplied !== 'string' || supplied.length > 100 || recoveryExpiry(a) <= Date.now()) return false;
  const raw = supplied.replace(/[\s-]/g, '').toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(raw)) return false;
  const digest = sha(`qd-recovery:${raw}`);
  if (a.recoveryHash.startsWith('scrypt$')) return checkPassword(`recovery:v2:${digest}`, a.recoveryHash);
  return sameText(a.recoveryHash, digest);
}

function retireRecovery(a) {
  delete a.recoveryHash;
  delete a.recoveryExpiresAt;
  a.authEpoch = crypto.randomBytes(16).toString('hex');
}

// Enrollment uses a browser-generated code. The clear code never comes from the
// service. Only a verifier is submitted, then salted and stretched before storage.
async function createRecoveryCode(body, req, res) {
  if (!emailOtpEnabled()) throw bad('Enable administrator email verification before setting up recovery.');
  if (typeof body.verifier !== 'string' || !/^[a-f0-9]{64}$/.test(body.verifier)) {
    throw bad('Use Admin → Security to generate a new recovery code.');
  }
  const pending = await authorizeChange('set up password recovery', body.verifier, body, req, res);
  if (pending) return pending;
  const a = db.load().admin;
  retireRecovery(a);
  a.recoveryHash = hashPassword(`recovery:v2:${body.verifier}`);
  a.recoveryExpiresAt = new Date(Date.now() + recoveryLifetime).toISOString();
  audit('recovery', 'New single-use recovery code created; prior code retired', req);
  const notified = await mfa.notify(a.email, 'created');
  return { ok: true, expiresAt: a.recoveryExpiresAt, notified };
}

async function requestRecovery(body, req, res) {
  const a = db.load().admin;
  if (!emailOtpEnabled() || !a || !sameText(a.email, String(body.email || '').trim().toLowerCase()) ||
      !matchesRecovery(a, body.backup)) {
    throw bad('Check your saved recovery details or contact the workspace owner.');
  }
  return challenge('recovery', recoveryContext(a), a.email, req, res);
}

function newPassword(pw) {
  if (typeof pw !== 'string' || pw.length < 12 || pw.length > 256 || !/[A-Za-z]/.test(pw) || !/\d/.test(pw)) {
    throw bad('Use 12–256 characters with letters and numbers.');
  }
  return pw;
}

async function finishRecovery(body, req, res) {
  const store = db.load();
  const a = store.admin;
  const next = newPassword(body.next);
  if (!emailOtpEnabled() || recoveryExpiry(a) <= Date.now()) throw bad('Start recovery again.');
  const context = recoveryContext(a);
  await confirm('recovery', context, req, res, body.code);
  if (recoveryExpiry(a) <= Date.now() || !sameText(JSON.stringify(context), JSON.stringify(recoveryContext(a)))) {
    throw bad('Start recovery again.');
  }
  a.passHash = hashPassword(next);
  a.passChangedAt = new Date().toISOString();
  retireRecovery(a);
  delete a.authenticator;
  a.authEpoch = crypto.randomBytes(16).toString('hex');
  store.sessions = [];
  store.loginFails = null;
  store.loginTicket = store.directAdminTicket = store.rotation = null;
  clearAdminCookies(req, res);
  audit('recovery', 'Password reset verified; recovery code consumed and admin devices signed out', req);
  return { ok: true, notified: await mfa.notify(a.email, 'reset') };
}

// Always verify the password first, regardless of whether email verification is enabled.
async function loginPassword(body, req, res) {
  const s = db.load();
  if (lockedOut(s)) throw bad(`Too many wrong attempts. Try again in ${LOCK_MIN} minutes.`, 401);
  let a = adminRecord();
  if (!a) throw bad('Admin sign-in is not configured. Contact the owner.', 401);
  // Checked before the password, so the password form is not a guessing oracle for anyone else.
  if (googleFactor() && !googleOwner(req)) throw bad("Sign in with the owner's Google account first, then enter the admin password.", 403);
  const email = String(body.email || '').trim().toLowerCase();
  const pw = typeof body.password === 'string' ? body.password : '';
  const ok = sameText(email, a.email) && (a.bootstrap ? sameText(pw, process.env.ADMIN_PASSWORD || '') : checkPassword(pw, a.passHash));
  // Standalone password guesses are capped per account, across every source, without
  // locking the Google/team sign-in path: a stranger can pause only this form.
  const direct = !req.team && s.directFails && Date.now() - s.directFails.at < LOCK_MIN * 60000 ? s.directFails : { count: 0 };
  if (!req.team && direct.count >= MAX_DIRECT_FAILS) throw bad(`Too many wrong attempts. Try again in ${LOCK_MIN} minutes.`, 429);
  if (!ok) {
    if (req.team) throw fail(s, req, 'Incorrect administrator credentials');
    s.directFails = { count: direct.count + 1, at: direct.at || Date.now() };
    audit('login_failed', 'Incorrect standalone administrator credentials', req);
    throw bad('Email or password is not correct', 401);
  }
  if (!req.team) delete s.directFails;
  if (a.bootstrap) {
    const resetFrom = a.resetFrom;
    a = { email: a.email, passHash: hashPassword(pw), createdAt: new Date().toISOString() };
    s.admin = a;
    if (resetFrom) {
      // The previous mailbox, password, recovery code and authenticator no longer apply.
      s.sessions = [];
      audit('admin_reset', `Administrator moved from ${resetFrom} to ${a.email} by the deployment owner`, req);
    } else {
      audit('admin_created', 'Administrator account initialized', req);
    }
  }
  if (!req.team) req.newAdminDevice = crypto.randomBytes(32).toString('hex');
  confirmApp(a, body, req);
  if (!emailOtpEnabled()) return issueAdminSession(a, req, res, googleFactor() ? 'google' : 'password');
  // Explicit alternative second factor for a mail outage. No automatic fallback.
  if (Object.hasOwn(body, 'backup')) {
    if (!matchesRecovery(a, body.backup)) throw fail(s, req, 'Administrator recovery sign-in did not complete');
    retireRecovery(a);
    audit('recovery', 'Offline second factor used; create a new recovery code', req);
    const result = issueAdminSession(a, req, res, 'recovery');
    const notified = await mfa.notify(a.email, 'used');
    return { ...result, replaceRecovery: true, notified };
  }
  const pending = await challenge('login', loginContext(a, req), a.email, req, res);
  if (!req.team) setCookie(req, res, deviceToken(req), mfa.ttl, 'qd_admin_device');
  return pending;
}
function issueAdminSession(a, req, res, method) {
  const s = db.load();
  s.loginFails = null;
  // Old, uncompleted enrollment/recovery challenges cannot be resumed.
  s.loginTicket = null;
  s.directAdminTicket = null;
  s.rotation = null;
  const token = crypto.randomBytes(32).toString('hex');
  const parent = req.team?.timing || req.account?.timing;
  const parentDeadline = parent ? sessions.bounds(req.team ? 'team' : parent.kind, parent)?.hard : Infinity;
  if (!parentDeadline) throw bad('Sign in again before opening Admin.', 401);
  const timing = sessions.create('admin', parentDeadline);
  const seconds = sessions.remainingSeconds(timing);
  const previous = sha(cookieOf(req) || '');
  s.sessions = [
    ...s.sessions.filter(row => row.hash !== previous && sessions.bounds('admin', row)),
    { ...binding(req), viewSeed: crypto.randomBytes(32).toString('base64'), label: crypto.randomBytes(3).toString('hex'), emailOtp: method === 'email', factor: method, hash: sha(token),
      ...timing, at: new Date(timing.issuedAt).toISOString(), ip: ops.networkLabel(clientIp(req)) },
  ].slice(-20);
  db.noteActor('Admin · ' + s.sessions.at(-1).label);
  audit('login', 'Administrator signed in', req);
  setCookie(req, res, token, seconds);
  if (!req.team) setCookie(req, res, deviceToken(req), seconds, 'qd_admin_device');
  return { ok: true, email: a.email };
}

function setCookie(req, res, value, maxAge, name = COOKIE) {
  sessions.setCookie(res, name, value, maxAge, req.canonicalBase, req.socket?.encrypted);
}
const cookieOf = req => cookieToken(req, COOKIE);

function clearAdminCookies(req, res) {
  setCookie(req, res, '', 0);
  setCookie(req, res, '', 0, 'qd_admin_device');
  for (const purpose of ['login', 'recovery', 'change', 'address', 'test']) {
    const name = promptCookie(purpose);
    if (cookieToken(req, name)) setCookie(req, res, '', 0, name);
  }
}

function activeAdmin(row) {
  return sessions.bounds('admin', row) && (!emailOtpEnabled() || row.emailOtp === true || row.factor === 'recovery');
}

function activeDevices() {
  const s = db.load();
  const staff = new Set((s.teamSessions || []).filter(row => sessions.bounds('team', row) &&
    approved(row.email) && row.aud === googleClientId() && row.googleSub).map(row => row.hash));
  return s.sessions.filter(row => activeAdmin(row) && (!row.accountSid || staff.has(row.accountSid)));
}

function activeAdminCount() {
  return activeDevices().length;
}

function adminDevices(req) {
  const current = adminRecordFor(req);
  return activeDevices().map(row => ({
    label: row.label || 'Earlier login', current: row === current,
    signedIn: row.issuedAt || row.at, lastActive: row.lastActive || row.at,
    expires: sessions.bounds('admin', row)?.end,
  })).reverse();
}

// Only used to separate browser UI preferences per login. Not an authentication credential.
function tabIdentity(req) {
  const row = adminRecordFor(req) || req.team?.timing;
  if (!row) return {};
  const viewTag = ops.digest('tab navigation', row.label, row.issuedAt).slice(0, 24);
  return { viewTag, viewSeed: row.viewSeed };
}

function adminRecordFor(req) {
  const token = cookieOf(req);
  if (!token) return null;
  const s = db.load();
  if (!s.admin) return null;
  const hash = sha(token);
  return s.sessions.find(row => row.hash === hash && activeAdmin(row) && matchesBinding(row, req)) || null;
}

function sessionOf(req) {
  return adminRecordFor(req) ? db.load().admin.email : null;
}

// The client receives durations only. A derived admin session ends at the
// earlier of its own deadline and that of the identity it is bound to.
function sessionStatus(req) {
  const elevated = adminRecordFor(req);
  const parent = req.team?.timing || req.account?.timing;
  const kind = req.team ? 'team' : parent?.kind;
  const limits = parent && sessions.bounds(kind, parent);
  if (parent && !limits) return null;
  const clock = elevated ? sessions.summary('admin', elevated, limits) : parent && sessions.summary(kind, parent);
  if (!clock) return null;
  return { role: elevated ? 'admin' : req.team ? 'team' : 'personal', ...clock };
}

// A read, countdown, refresh, or check of the remaining lifetime is not activity.
// Only this authenticated action is allowed to advance lastActive.
async function noteActivity(req, role) {
  const status = sessionStatus(req);
  if (!status || status.role !== role) throw bad('Session ended. Sign in again.', 401);
  const elevated = adminRecordFor(req);
  if (req.account) {
    const account = req.account;
    const fresh = await db.touchCustomer(account.portalKey, account.timing);
    if (!fresh) throw bad('Session ended. Sign in again.', 401);
    account.timing = fresh;
  }
  const current = sessionStatus(req);
  if (!current || current.role !== role) throw bad('Session ended. Sign in again.', 401);
  const now = Date.now();
  const teamChanged = req.team && sessions.touch('team', req.team.timing, now);
  const adminChanged = elevated && sessions.touch('admin', elevated, now);
  if (teamChanged || adminChanged) db.save();
  return sessionStatus(req);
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
  else clearAdminCookies(req, res);
}

function logout(req, res, all = false) {
  const s = db.load();
  const h = sha(cookieOf(req) || '');
  if (all && s.admin) s.admin.authEpoch = crypto.randomBytes(16).toString('hex');
  s.sessions = all ? [] : (s.sessions || []).filter((x) => x.hash !== h);
  audit('logout', all ? 'Signed out on every device' : 'Signed out', req);
  db.save();
  clearAdminCookies(req, res);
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

function deletionExpiry(req) {
  const row = adminRecordFor(req);
  return row && row.deleteUntil > Date.now() ? row.deleteUntil : 0;
}
function confirmDeletion(body, req) {
  confirmAdministrator(req);
  if (body.useWindow === true && deletionExpiry(req)) return deletionExpiry(req);
  requirePassword(body.current, req, 'delete unbilled quotations');
  const row = adminRecordFor(req);
  row.deleteUntil = body.remember === true ? Date.now() + 600000 : 0;
  return row.deleteUntil;
}

async function changePassword(body, req, res) {
  requireSecondFactor(req);
  const s = db.load();
  const a = s.admin;
  const pw = newPassword(body.next);
  const pending = await authorizeChange('change the password', pw, body, req, res);
  if (pending) return pending;
  for (const row of s.sessions) delete row.deleteUntil;
  a.passHash = hashPassword(pw);
  a.passChangedAt = new Date().toISOString();
  a.authEpoch = crypto.randomBytes(16).toString('hex');
  const current = sha(cookieOf(req) || '');
  s.sessions = (s.sessions || []).filter(session => session.hash === current);
  s.loginTicket = null;
  s.directAdminTicket = null;
  audit('password', 'Password changed', req);
  return { ok: true, notified: await mfa.notify(a.email, 'password') };
}

async function changeEmail(body, req, res) {
  requireSecondFactor(req);
  const s = db.load(), a = s.admin;
  const next = typeof body.next === 'string' ? body.next.trim().toLowerCase() : '';
  if (!mfa.validAddress(next)) throw bad('Enter a valid admin email');
  if (next === req.team?.email) throw bad('Choose a different email from your normal account');
  if (next === a.email) throw bad('Enter a different admin email');
  const previous = a.email;
  const pending = await authorizeChange('change the admin email', next, body, req, res, next);
  if (pending) return pending;
  a.email = next;
  for (const row of s.sessions) delete row.deleteUntil;
  retireRecovery(a);
  delete a.deliveryCheckedAt;
  const current = sha(cookieOf(req) || '');
  s.sessions = s.sessions.filter(session => session.hash === current);
  s.loginTicket = null;
  s.directAdminTicket = null;
  audit('settings', 'Admin sign-in email changed', req);
  return { ok: true, notified: await mfa.notify(previous, 'email') };
}

module.exports = {
  activityActor(req, role) {
    const session = role === 'admin' ? adminRecordFor(req) : req.team?.timing;
    const device = session?.label ? ' · ' + session.label : '';
    if (role === 'admin') return 'Admin' + device;
    if (req.team) return 'Staff · ' + staffRights(req.team.email).id.slice(0, 8) + device;
    return req.account ? 'Client portal' : 'Sign-in';
  },
  sessionStatus, noteActivity, activeAdminCount, staffRights, canRead,
  tabIdentity, requireSecondFactor, adminDevices, accountNotices,
  deletionExpiry, confirmDeletion, adminSecurity, manageAuthenticator, testDelivery, authorizeChange, createRecoveryCode, requestRecovery, finishRecovery,
  sanitize, cleanLine, cleanText, csvCell, bad,
  googleCustomerOf, googleChallenge, teamGoogle, googleMembers, setGoogleMembers, directBudget, teamOf, teamLogout, changeEmail, configured, emailOtpEnabled, loginPassword, verifyEmailOtp, sessionOf, endBrowserSession, logout, requirePassword, changePassword, audit, clientIp,
};
