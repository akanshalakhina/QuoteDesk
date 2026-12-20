// Input handling, verified Google identities, owner verification, sessions and audit events.
// Validate request structure here. Renderers still encode for their own output contexts.
const crypto = require('crypto');
const db = require('./db');
const spaces = require('./workspaces');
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
function csvCell(value, quoteAll = false) {
  let text = String(value ?? '').replace(CONTROL, '');
  const prefix = text.normalize('NFKC');
  if (/^[\s\p{Cf}]*[=+@\-\t\r\n]/u.test(prefix)) text = "'" + text;
  return quoteAll === true || /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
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
  const sensitive = /^(UPI receiving account changed|UPI payee name changed|Payment QR method changed|Password changed|Password reset verified|Admin sign-in email changed|Google workspace access list updated|Duplicate payment policy changed)/;
  return (db.load().audit || []).filter(row => sensitive.test(row.text)).slice(0, 20)
    .map(({ at, text, device }) => ({ at, text, device: device || '' }));
}
// Only a platform proxy can be trusted to report the visitor's address: Vercel's edge overwrites these
// headers. Anywhere else a visitor could type them to dodge the sign-in limits, so the
// connection's own address is used (set TRUST_PROXY=1 only behind a proxy that overwrites them).
const trustProxy = () => !!process.env.VERCEL || process.env.TRUST_PROXY === '1';
const clientIp = (req) => String((trustProxy() && (req.headers['x-vercel-forwarded-for'] || req.headers['x-forwarded-for'] || req.headers['x-real-ip']))
  || req.socket?.remoteAddress || '').split(',')[0].trim().slice(0, 64);

// ---------- Owner identity ----------
const MAX_FAILS = 5, LOCK_MIN = 15;
const COOKIE = 'qd_session';

// The deployment address only reserves the original business. Each other
// business has its own Google-bound owner, including self-service sign-ups.
function ownerMail() {
  const space = db.directory().find(row => row.id === db.workspaceId());
  return mfa.validAddress(space.owner.email) ? space.owner.email : '';
}
const configured = () => Boolean(ownerMail() && googleClientId() && authenticator.ready());

function lockedOut(s) {
  const l = s.loginFails;
  return l && l.count >= MAX_FAILS && Date.now() - l.at < LOCK_MIN * 60000;
}
function fail(s, req, why) {
  const l = s.loginFails && Date.now() - s.loginFails.at < LOCK_MIN * 60000 ? s.loginFails : { count: 0 };
  s.loginFails = { count: l.count + 1, at: Date.now() };
  audit('login_failed', why, req);
  return bad(s.loginFails.count >= MAX_FAILS ? `Too many wrong attempts. Try again in ${LOCK_MIN} minutes.` : 'The administrator credentials did not match.', 401);
}

// Google authenticates an identity; only the owner or explicitly approved staff
// can open the shared workspace. The token audience is the operator's web client ID.
function googleClientId() {
  // A value pasted with quotes or spaces still works; anything that is not a client ID is ignored.
  const id = (process.env.GOOGLE_CLIENT_ID || '').trim().replace(/^['"]|['"]$/g, '').trim();
  return /^[a-zA-Z0-9-]+\.apps\.googleusercontent\.com$/.test(id) ? id : null;
}
const approved = email => email === ownerMail() || (db.load().settings.googleMembers || []).includes(email);
const cookieToken = sessions.token;
const teamToken = req => cookieToken(req, 'qd_team');
function teamOf(req) {
  const token = teamToken(req);
  if (!token || !googleClientId()) return null;
  const sid = sha(token);
  const found = (db.identityStore().teamSessions || []).find(row => row.hash === sid &&
    sessions.bounds('team', row) && row.googleSub && row.aud === googleClientId());
  if (!found) return null;
  const person = { email: found.email, sub: found.googleSub, authoritative: found.authoritative !== false };
  const space = db.directory().find(row => row.id === (found.workspaceId || spaces.PRIMARY));
  const role = space && spaces.roleOf(space, person);
  if (!role || !space.store.googleBindings?.some(pin => spaces.samePerson(pin, person))) return null;
  if (!found.workspaceId && (found.ownerLogin === true) !== (role === 'owner')) return null;
  db.selectWorkspace(space.id, person);
  return { email: person.email, person, sid, timing: found, owner: role === 'owner',
    privileged: role === 'owner' || role === 'admin', role, workspaceId: space.id };
}
function activeContext(team) {
  const rights = team.role === 'staff' ? staffRights(team.email) : null;
  return ops.digest('active business', team.sid, team.workspaceId, team.timing.selection, team.role, rights).slice(0, 32);
}
function workspaceView(team) {
  const directory = db.directory();
  const space = directory.find(row => row.id === team.workspaceId);
  const workspaces = spaces.available(directory, team.person);
  return {
    workspaceId: spaces.workspaceKey(space, team.email, team.role), workspaceRole: team.role, workspaces,
    workspaceContext: activeContext(team),
  };
}
function checkWorkspace(req) {
  // This marker is a precondition, not a credential. Never submit a stale tab's
  // edits against a different business, role or newly signed-in account.
  const expected = req.headers['x-quotedesk-context'];
  const required = req.team?.timing.requireContext && req.method !== 'GET';
  if ((expected !== undefined || required) && (!req.team || expected !== activeContext(req.team))) {
    throw bad('The workspace changed. Reopen QuoteDesk before continuing.', 401);
  }
}
function activate(timing, space, person, role) {
  spaces.pin(space, person);
  db.selectWorkspace(space.id, person);
  delete timing.setup;
  timing.ownerLogin = role === 'owner';
  timing.workspaceId = space.id;
  timing.selection = crypto.randomBytes(12).toString('hex');
  timing.viewSeed = crypto.randomBytes(32).toString('base64');
  db.save();
}
function enterWorkspace(req, body, create) {
  const { timing, person } = req.team;
  if (req.headers['x-quotedesk-context'] !== activeContext(req.team)) {
    throw bad('Refresh your workspace list before switching.', 409);
  }
  if (create && !sessionOf(req)) throw bad('Only a verified admin can create a business.', 403);
  const fields = create ? ['name'] : ['id'];
  if (Object.keys(body).some(field => !fields.includes(field))) throw bad('Choose only a workspace.');
  const target = create ? { space: db.addWorkspace(person, body.name), role: 'owner' } :
    spaces.choose(db.directory(), person, body.id);
  const { space, role } = target;
  // Even a switch through a Staff workspace clears any previous deletion grace window.
  for (const session of db.principal().sessions) {
    if (session.accountSid === req.team.sid) delete session.deleteUntil;
  }
  timing.requireContext = true;
  activate(timing, space, person, role);
  audit('workspace', create ? 'Workspace created' : 'Workspace opened');
  return { ok: true, id: spaces.workspaceKey(space, person.email, role), role };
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
  return { configured: true, clientId, nonce: sha(secret), ownerConfigured: !!ownerMail() };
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
  const authoritative = email.endsWith('@gmail.com') || (typeof claims.hd === 'string' && claims.hd.length > 0);
  const person = { email, sub: claims.sub, authoritative };
  // Client documents are an explicit destination, never the fallback for a
  // new email. Only signed claims supply the identity used for provisioning.
  const target = body.access === 'client' ? null : db.googleWorkspace(person, body.access === 'staff');
  // Changing identity also invalidates the old browser's workspace and admin access.
  await teamLogout(req, res, target ? 'team' : 'personal');
  const personal = crypto.randomBytes(32).toString('hex');
  const portal = await db.putCustomer(sha(personal), { iss: 'https://accounts.google.com', sub: claims.sub, email, aud });
  setCookie(req, res, personal, sessions.remainingSeconds(portal), 'qd_google_user');
  if (target) {
    const { space, role } = target;
    const token = crypto.randomBytes(32).toString('hex');
    const timing = { hash: sha(token), email, googleSub: claims.sub, aud, authoritative,
      label: crypto.randomBytes(3).toString('hex'), ...sessions.create('team', portal.until) };
    const identities = db.identityStore();
    const active = (identities.teamSessions || []).filter(row => sessions.bounds('team', row) && row.googleSub);
    identities.teamSessions = [...active, timing].slice(-500);
    activate(timing, space, person, role);
    if (target.created) audit('workspace', 'Owner workspace created on first Google sign-in', req);
    audit('login', role === 'staff' ? 'Approved Google account signed in to team workspace' :
      'Google identity verified; Admin is locked', req);
    setCookie(req, res, token, sessions.remainingSeconds(timing), 'qd_team');
  }
  return { email, workspace: !target ? 'personal' : target.role === 'staff' ? 'team' : 'owner', admin: false };
}
// Access is read from the current workspace on every request, never from the browser.
function staffRights(email) {
  const space = db.directory().find(row => row.id === db.workspaceId());
  const profile = space.store.settings.staff?.find(row => row.email === email);
  const role = profile?.role === 'admin' ? 'admin' : 'staff';
  return {
    role, scope: role === 'admin' ? 'workspace' : 'own',
    canDraft: profile?.canDraft === true, canSeeInvoices: profile?.canSeeInvoices === true,
    id: spaces.staffId(space, email), workspaceId: spaces.workspaceKey(space, email, role),
  };
}
function googleMembers() {
  const members = db.load().settings.googleMembers || [];
  const profiles = members.map(email => ({ email, ...staffRights(email) }));
  return { configured: !!googleClientId(), owner: ownerMail(), members, profiles,
    version: ops.digest(db.workspaceId(), profiles) };
}
function canRead(staff, quote) {
  if (!staff) return true;
  // Enforce ownership even on legacy profiles previously marked 'workspace'.
  if (!staff.id || quote?.staffId !== staff.id) return false;
  return staff.canSeeInvoices || !(quote?.invoiceNumber || quote?.acceptedAt || quote?.payments?.length);
}
async function setGoogleMembers(body, req, res) {
  if (!req.team?.privileged) throw bad('Only an administrator can change workspace access.', 403);
  requireSecondFactor();
  const before = googleMembers();
  if (body.expectedVersion !== undefined && body.expectedVersion !== before.version) {
    throw bad('Team access changed elsewhere. Refresh before saving.', 409);
  }
  if (!Array.isArray(body.members) || body.members.length > 50) throw bad('Up to 50 team emails are allowed');
  const members = [...new Set(body.members.map(v => String(v).trim().toLowerCase()).filter(v => v && v !== ownerMail()))];
  if (members.some(v => !mfa.validAddress(v))) throw bad('Enter valid team email addresses');
  const supplied = new Map();
  for (const row of body.profiles || []) {
    const email = typeof row.email === 'string' && row.email.trim().toLowerCase();
    if (!members.includes(email) || supplied.has(email) ||
        (row.role !== undefined && !['staff', 'admin'].includes(row.role)) ||
        (row.scope !== undefined && !['own', 'workspace'].includes(row.scope))) {
      throw bad('Choose one valid role and access rule per member.');
    }
    supplied.set(email, row);
  }
  const profiles = members.map(email => {
    const row = supplied.get(email);
    const current = staffRights(email);
    const role = row?.role ?? current.role;
    if (role === 'staff' && row?.scope === 'workspace') {
      throw bad('Staff can only access their own workspace.');
    }
    // Demotion cannot carry admin privileges into a staff workspace.
    const prior = current.role === 'staff' && approved(email) ? current : {};
    return { email, role,
      scope: role === 'admin' ? 'workspace' : 'own',
      canDraft: role === 'admin' || (row ? row.canDraft === true : prior.canDraft === true),
      canSeeInvoices: role === 'admin' || (row && Object.hasOwn(row, 'canSeeInvoices') ? row.canSeeInvoices === true : prior.canSeeInvoices === true) };
  });
  if (!req.team.owner) {
    const administrators = rows => rows.filter(row => row.role === 'admin').map(row => row.email).sort();
    if (ops.digest(administrators(profiles)) !== ops.digest(administrators(before.profiles))) {
      throw bad('Only the workspace owner can add or remove administrators.', 403);
    }
  }
  const pending = await authorizeChange('change Google workspace access', [before.version, profiles], body, req, res);
  if (pending) return pending;
  const store = db.load();
  // Ignore browser-supplied identifiers. Existing members keep their partition;
  // removing and re-adding an address starts a new, empty one.
  store.settings.staff = profiles.map(row => ({ ...row,
    id: before.profiles.find(old => old.email === row.email)?.id || crypto.randomBytes(12).toString('hex') }));
  store.settings.googleMembers = members;
  store.googleBindings = (store.googleBindings || []).filter(x => approved(x.email));
  const workspaceId = db.workspaceId();
  const identities = db.identityStore();
  identities.teamSessions = (identities.teamSessions || []).filter(row => {
    if ((row.workspaceId || spaces.PRIMARY) !== workspaceId) return true;
    if (!approved(row.email)) return false;
    const old = before.profiles.find(profile => profile.email === row.email);
    if (old && ops.digest(old) !== ops.digest({ email: row.email, ...staffRights(row.email) })) {
      row.selection = crypto.randomBytes(12).toString('hex');
      row.viewSeed = crypto.randomBytes(32).toString('base64');
      delete row.setup;
    }
    return true;
  });
  audit('settings', 'Google workspace access list updated', req);
}
async function teamLogout(req, res, nextWorkspace = null) {
  const personal = customerToken(req);
  if (personal) await db.dropCustomer(sha(personal));
  if (!nextWorkspace) setCookie(req, res, '', 0, 'qd_google_user');
  const token = teamToken(req), store = db.identityStore();
  endBrowserSession(req, res);
  if (token) {
    store.teamSessions = (store.teamSessions || []).filter(x => x.hash !== sha(token));
    db.save();
  }
  if (nextWorkspace !== 'team') setCookie(req, res, '', 0, 'qd_team');
  setCookie(req, res, '', 0, 'qd_google_challenge');
}
// The account proof unlocks admin operations only after resolving an explicit
// owner/admin grant for this particular workspace. Staff cannot enter this gate.
function requirePrivileged(req) {
  const team = req.team;
  if (!team?.privileged || !team.sid || team.workspaceId !== db.workspaceId() ||
      !sessions.bounds('team', team.timing) || team.timing.aud !== googleClientId()) {
    throw bad('Sign in with an authorized administrator’s Google account.', 403);
  }
  return team;
}
function binding(req) {
  const team = requirePrivileged(req);
  return { accountSid: team.sid, ownerSub: team.timing.googleSub };
}
function matchesBinding(record, req) {
  return !!req.team?.privileged && req.team.workspaceId === db.workspaceId() &&
    record.accountSid === req.team.sid && record.ownerSub === req.team.timing.googleSub &&
    record.ownerSub === db.principal().admin?.googleSub;
}

// Legacy owners keep their existing verification policy while linking. After
// linking, TOTP is mandatory. Email can be explicitly enabled as an extra check.
function emailOtpEnabled() {
  const admin = db.principal().admin;
  return admin && !admin.googleSub ? mfa.policy().enabled :
    String(process.env.ADMIN_EMAIL_OTP_ENABLED || '').trim().toLowerCase() === 'true';
}
const stateOf = a => [a.email, a.googleSub || '', a.passHash, a.authEpoch || '', a.recoveryHash || ''];
const loginContext = (a, req) => [stateOf(a), binding(req), activeContext(req.team), !!a.authenticator];
const recoveryContext = (a, req) => [stateOf(a), a.recoveryExpiresAt || '', binding(req), activeContext(req.team)];
const promptCookie = purpose => `qd_mfa_${purpose}`;

async function challenge(purpose, context, address, req, res) {
  const nonce = await mfa.issue(purpose, context, address);
  setCookie(req, res, nonce, mfa.ttl, promptCookie(purpose));
  return { step: 'email-otp', expiresInSeconds: mfa.ttl };
}

async function confirm(purpose, context, req, res, submitted, errorStatus = 400) {
  const name = promptCookie(purpose);
  const ok = await mfa.verify(purpose, context, cookieToken(req, name), submitted);
  if (!ok) throw bad('Code invalid or expired. Use the latest email in this browser or start again.', errorStatus);
  setCookie(req, res, '', 0, name);
}

async function verifyEmailOtp(body, req, res) {
  const a = db.principal().admin;
  if (!emailOtpEnabled() || !a) throw bad('Code invalid or expired. Sign in again.', 401);
  const context = loginContext(a, req);
  await confirm('login', context, req, res, body.code, 401);
  if (!sameText(JSON.stringify(context), JSON.stringify(loginContext(a, req)))) throw bad('Sign in again.', 401);
  return completeLogin(a, req, res, 'email');
}

// Only a current-password check can start the challenge. Verification uses
// the single-use, session/action/value-bound proof without resending that password.
function confirmAdministrator(req) {
  if (!sessionOf(req)) throw bad('Please sign in', 401);
  if (lockedOut(db.principal())) throw bad(`Too many wrong attempts. Try again in ${LOCK_MIN} minutes.`);
}
function confirmApp(a, body, req) {
  if (!a.authenticator) return;
  if (!authenticator.verify(a.authenticator, body.appCode)) {
    fail(db.principal(), req, 'Authenticator confirmation incomplete');
    throw bad('Enter a fresh code from your authenticator app.', sessionOf(req) ? 400 : 401);
  }
  db.save();
}

// Sensitive changes always require the current password and a fresh app
// code. Optional email challenges are also bound to this exact proposed edit.
function requireSecondFactor() {
  if (!db.principal().admin?.authenticator || !authenticator.ready()) throw bad('Set up two-factor authentication first.', 403);
  if (emailOtpEnabled() && !mfa.policy().mailReady) throw bad('Set up email delivery for the extra verification step.', 403);
}
async function authorizeChange(action, details, body, req, res) {
  requireSecondFactor();
  const proceeding = emailOtpEnabled() && Object.hasOwn(body, 'code');
  if (!proceeding || Object.hasOwn(body, 'current')) requirePassword(body.current, req, action);
  else confirmAdministrator(req);
  if (!proceeding) confirmApp(db.principal().admin, body, req);
  if (!emailOtpEnabled()) return null;
  const a = db.principal().admin;
  const context = [stateOf(a), sha(cookieOf(req)), activeContext(req.team), action, details];
  if (!proceeding) return challenge('change', context, a.email, req, res);
  await confirm('change', context, req, res, body.code);
  return null;
}

async function testDelivery(body, req, res) {
  if (Object.hasOwn(body, 'code') && !Object.hasOwn(body, 'current')) confirmAdministrator(req);
  else requirePassword(body.current, req, 'check email delivery');
  const a = db.principal().admin;
  const context = [stateOf(a), sha(cookieOf(req)), activeContext(req.team)];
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
  const issued = db.principal().audit.find(row => row.type === 'recovery' && row.text?.startsWith('New single-use recovery code'));
  const stamp = Date.parse(issued?.at || a.createdAt);
  return Number.isFinite(stamp) ? stamp + recoveryLifetime : 0;
}

function adminSecurity(a) {
  const { mailReady } = mfa.policy();
  const expiry = recoveryExpiry(a);
  return {
    emailOtp: emailOtpEnabled(), mandatory: true, mailReady,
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
  if (!mfa.policy().mailReady) throw bad('Enable email delivery before setting up recovery.');
  if (typeof body.verifier !== 'string' || !/^[a-f0-9]{64}$/.test(body.verifier)) {
    throw bad('Use Admin → Security to generate a new recovery code.');
  }
  const pending = await authorizeChange('set up password recovery', body.verifier, body, req, res);
  if (pending) return pending;
  const a = db.principal().admin;
  retireRecovery(a);
  a.recoveryHash = hashPassword(`recovery:v2:${body.verifier}`);
  a.recoveryExpiresAt = new Date(Date.now() + recoveryLifetime).toISOString();
  audit('recovery', 'New single-use recovery code created; prior code retired', req);
  const notified = await mfa.notify(a.email, 'created');
  return { ok: true, expiresAt: a.recoveryExpiresAt, notified };
}

async function requestRecovery(body, req, res) {
  const a = db.principal().admin;
  requirePrivileged(req);
  if (!a || !matchesRecovery(a, body.backup)) {
    throw bad('Check your saved recovery details or contact the workspace owner.');
  }
  return challenge('recovery', recoveryContext(a, req), a.email, req, res);
}

function newPassword(pw) {
  if (typeof pw !== 'string' || pw.length < 12 || pw.length > 256 || !/[A-Za-z]/.test(pw) || !/\d/.test(pw)) {
    throw bad('Use 12–256 characters with letters and numbers.');
  }
  return pw;
}

async function finishRecovery(body, req, res) {
  const store = db.principal();
  const a = store.admin;
  const next = newPassword(body.next);
  requirePrivileged(req);
  if (!a || recoveryExpiry(a) <= Date.now()) throw bad('Start recovery again.');
  const context = recoveryContext(a, req);
  await confirm('recovery', context, req, res, body.code);
  if (recoveryExpiry(a) <= Date.now() || !sameText(JSON.stringify(context), JSON.stringify(recoveryContext(a, req)))) {
    throw bad('Start recovery again.');
  }
  a.passHash = hashPassword(next);
  a.passChangedAt = new Date().toISOString();
  retireRecovery(a);
  delete a.authenticator;
  clearSetups(req);
  a.authEpoch = crypto.randomBytes(16).toString('hex');
  store.sessions = [];
  store.loginFails = null;
  store.loginTicket = store.directAdminTicket = store.rotation = null;
  clearAdminCookies(req, res);
  audit('recovery', 'Password reset verified; recovery code consumed and admin devices signed out', req);
  return { ok: true, notified: await mfa.notify(a.email, 'reset') };
}

// Enrollment stays on the Google session that started it, never in a URL or local storage.
// An existing workspace must prove its current credentials before binding a new factor.
const setupLife = 5 * 60000;
function setupContext(req) {
  const a = db.principal().admin;
  return ops.digest('owner setup', binding(req), activeContext(req.team), a ? stateOf(a) : null, !!a?.authenticator, emailOtpEnabled());
}
function currentSetup(req) {
  const draft = requirePrivileged(req).timing.setup;
  if (draft?.until > Date.now() && draft.context === setupContext(req)) return draft;
  return null;
}
function ownerAccess(req) {
  const owner = requirePrivileged(req);
  const a = db.principal().admin;
  if (!configured()) return { step: 'unavailable' };
  const draft = currentSetup(req);
  if (!a && !draft && Date.now() - owner.timing.issuedAt >= 600000) return { step: 'expired' };
  const recovery = !!a && recoveryExpiry(a) > Date.now();
  return {
    step: a ? 'login' : draft?.verified ? 'password' : 'enroll',
    appRequired: !!a?.authenticator, emailOtp: emailOtpEnabled(),
    recovery: recovery && mfa.policy().mailReady, backup: recovery && emailOtpEnabled(),
    expiresInSeconds: draft ? Math.ceil((draft.until - Date.now()) / 1000) : null,
  };
}
function clearSetups(req) {
  for (const row of db.identityStore().teamSessions || []) {
    if (row.googleSub === req.team.timing.googleSub && row.email === req.team.email) delete row.setup;
  }
}
async function startSetup(req, verifiedBy = null) {
  const owner = requirePrivileged(req);
  const a = db.principal().admin;
  if (a?.authenticator || (!!a !== !!verifiedBy)) throw bad('Sign in with your existing credentials first.', 403);
  if (!a && Date.now() - owner.timing.issuedAt >= 600000) throw bad('Sign in with Google again to start setup.', 401);
  if (emailOtpEnabled() && !mfa.policy().mailReady) throw bad('Set up email delivery for the extra verification step.', 503);
  const { image, encrypted } = await authenticator.enroll(owner.email);
  owner.timing.setup = { encrypted, until: Date.now() + setupLife, context: setupContext(req), verifiedBy };
  db.save();
  return { step: 'verify', image, expiresInSeconds: setupLife / 1000 };
}
function linkOwner(a, req, record) {
  const owner = requirePrivileged(req);
  const store = db.principal();
  if (a.email !== owner.email) {
    retireRecovery(a);
    delete a.deliveryCheckedAt;
  }
  a.email = owner.email;
  a.googleSub = owner.timing.googleSub;
  a.authEpoch = crypto.randomBytes(16).toString('hex');
  a.authenticator = record;
  store.admin = a;
  store.sessions = [];
  store.loginFails = null;
  clearSetups(req);
  audit('settings', 'Owner Google account linked and authenticator verified', req);
}
async function ownerSetup(body, req, res) {
  const store = db.principal();
  requirePrivileged(req);
  if (lockedOut(store)) throw bad('Too many attempts. Try again in 15 minutes.', 429);
  if (!configured()) throw bad('The owner authenticator service is not configured.', 503);
  if (body.action === 'start') return startSetup(req);
  const draft = currentSetup(req);
  const a = store.admin;
  if (!draft || a?.authenticator || (!!a !== !!draft.verifiedBy)) throw bad('Setup expired. Start again.', 409);
  if (body.action === 'verify' && !draft.verified) {
    if (!authenticator.verify(draft, body.appCode)) {
      fail(store, req, 'Owner authenticator setup incomplete');
      throw bad('Enter a fresh six-digit code from the app you just linked.');
    }
    draft.verified = true;
    db.save();
    if (!a) return { step: 'password', expiresInSeconds: Math.ceil((draft.until - Date.now()) / 1000) };
    // Migration or verified recovery: preserve the existing password and records.
    linkOwner(a, req, { encrypted: draft.encrypted, used: draft.used });
    return issueAdminSession(a, req, res, draft.verifiedBy);
  }
  if (body.action !== 'finish' || a || !draft.verified) throw bad('Verify your authenticator before creating a password.', 403);
  const created = { email: req.team.email, passHash: hashPassword(newPassword(body.next)), createdAt: new Date().toISOString() };
  linkOwner(created, req, { encrypted: draft.encrypted, used: draft.used });
  if (emailOtpEnabled()) return challenge('login', loginContext(created, req), created.email, req, res);
  return issueAdminSession(created, req, res, 'authenticator');
}
async function completeLogin(a, req, res, method) {
  if (!a.authenticator) return startSetup(req, method);
  if (!a.googleSub) linkOwner(a, req, a.authenticator);
  return issueAdminSession(a, req, res, method);
}
async function loginPassword(body, req, res) {
  requirePrivileged(req);
  const s = db.principal(), a = s.admin;
  if (lockedOut(s)) throw bad(`Too many wrong attempts. Try again in ${LOCK_MIN} minutes.`, 401);
  if (!configured() || !a) throw bad('Finish owner setup first.', 403);
  if (typeof body.password !== 'string' || body.password.length > 256 || !checkPassword(body.password, a.passHash)) {
    throw fail(s, req, 'Incorrect administrator credentials');
  }
  confirmApp(a, body, req);
  if (!emailOtpEnabled()) return completeLogin(a, req, res, 'authenticator');
  if (Object.hasOwn(body, 'backup')) {
    if (!matchesRecovery(a, body.backup)) throw fail(s, req, 'Administrator recovery sign-in did not complete');
    retireRecovery(a);
    audit('recovery', 'Offline email fallback used; create a new recovery code', req);
    const result = await completeLogin(a, req, res, 'recovery');
    const notified = await mfa.notify(a.email, 'used');
    return { ...result, replaceRecovery: true, notified };
  }
  return challenge('login', loginContext(a, req), a.email, req, res);
}
function issueAdminSession(a, req, res, method) {
  const s = db.principal();
  s.loginFails = null;
  // Old, uncompleted enrollment/recovery challenges cannot be resumed.
  s.loginTicket = null;
  s.directAdminTicket = null;
  s.rotation = null;
  const token = crypto.randomBytes(32).toString('hex');
  requireSecondFactor();
  const parentDeadline = sessions.bounds('team', requirePrivileged(req).timing)?.hard;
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
  const admin = db.principal().admin;
  return !!admin?.authenticator && authenticator.ready() && !!admin.googleSub &&
    row.ownerSub === admin.googleSub && !!row.accountSid && sessions.bounds('admin', row) && (!emailOtpEnabled() || row.emailOtp === true || row.factor === 'recovery');
}

function activeDevices() {
  const s = db.principal();
  const staff = new Set((db.identityStore().teamSessions || []).filter(row => sessions.bounds('team', row) &&
    row.email === s.admin?.email && row.aud === googleClientId() && row.googleSub === s.admin?.googleSub).map(row => row.hash));
  return s.sessions.filter(row => activeAdmin(row) && staff.has(row.accountSid));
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
  const viewTag = ops.digest('tab navigation', row.label, row.issuedAt, activeContext(req.team)).slice(0, 24);
  return { viewTag, viewSeed: req.team.timing.viewSeed || row.viewSeed };
}

function adminRecordFor(req) {
  if (!req.team?.privileged || req.team.workspaceId !== db.workspaceId()) return null;
  const token = cookieOf(req);
  if (!token) return null;
  const s = db.principal();
  if (!s.admin) return null;
  const hash = sha(token);
  return s.sessions.find(row => row.hash === hash && activeAdmin(row) && matchesBinding(row, req)) || null;
}

function sessionOf(req) {
  return adminRecordFor(req) ? db.principal().admin.email : null;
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
  return { role: elevated ? 'admin' : req.team?.privileged ? 'owner' : req.team ? 'team' : 'personal', ...clock };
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
  if (req.team?.timing.setup) {
    delete req.team.timing.setup;
    db.save();
  }
  const token = cookieOf(req);
  if (token && req.team && db.principal().sessions.some(s => s.hash === sha(token))) logout(req, res);
  else clearAdminCookies(req, res);
}

function logout(req, res, all = false) {
  const s = db.principal();
  const h = sha(cookieOf(req) || '');
  if (all && s.admin) s.admin.authEpoch = crypto.randomBytes(16).toString('hex');
  s.sessions = all ? [] : (s.sessions || []).filter((x) => x.hash !== h);
  audit('logout', all ? 'Signed out on every device' : 'Signed out', req);
  db.save();
  clearAdminCookies(req, res);
}

// Prevent a stale or unattended browser session from changing payment or account details.
function requirePassword(password, req, what) {
  const s = db.principal();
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
  requireSecondFactor();
  const s = db.principal();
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

module.exports = {
  activityActor(req, role) {
    const session = role === 'admin' ? adminRecordFor(req) : req.team?.timing;
    const device = session?.label ? ' · ' + session.label : '';
    if (role === 'admin') return (req.team.owner ? 'Admin' : 'Admin · ' + staffRights(req.team.email).id.slice(0, 8)) + device;
    if (req.team?.owner) return 'Owner sign-in' + device;
    if (req.team) return 'Staff · ' + staffRights(req.team.email).id.slice(0, 8) + device;
    return req.account ? 'Client portal' : 'Sign-in';
  },
  sessionStatus, noteActivity, activeAdminCount, staffRights, canRead,
  workspaceView, enterWorkspace, checkWorkspace,
  tabIdentity, requireSecondFactor, adminDevices, accountNotices,
  deletionExpiry, confirmDeletion, adminSecurity, ownerAccess, ownerSetup, testDelivery, authorizeChange, createRecoveryCode, requestRecovery, finishRecovery,
  sanitize, cleanLine, cleanText, csvCell, bad,
  googleCustomerOf, googleChallenge, teamGoogle, googleMembers, setGoogleMembers, teamOf, teamLogout, configured, emailOtpEnabled, loginPassword, verifyEmailOtp, sessionOf, endBrowserSession, logout, requirePassword, changePassword, audit, clientIp,
};
