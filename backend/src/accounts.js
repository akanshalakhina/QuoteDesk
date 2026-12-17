// Normal account authentication (Auth0 Universal Login). No passwords or provider tokens
// are stored in QuoteDesk. Admin authorization is a separate, server-checked gate.
const crypto = require('node:crypto');
const db = require('./db');
const sessions = require('./sessions');
const { authOrigin, providerFetch, signInDestination } = require('./urls');
const jose = () => import('jose');
const opaque = () => crypto.randomBytes(32).toString('base64url');
const callbackPath = '/api/account/callback';
const transaction = 'qd_login_tx';
const session = 'qd_account';
let jwks, jwksIssuer;

function config() {
  const origin = authOrigin();
  const id = (process.env.AUTH0_CLIENT_ID || '').trim();
  const secret = process.env.AUTH0_CLIENT_SECRET || '';
  if (!origin || !id || secret.length < 32) return null;
  return { issuer: `${origin}/`, id, secret };
}
const owner = account => !!(account && process.env.ADMIN_ACCOUNT_SUB && account.sub === process.env.ADMIN_ACCOUNT_SUB.trim());
const { cookie, setCookie } = sessions;
const auth0Key = sid => crypto.createHash('sha256').update(`auth0:${sid}`).digest('hex');
function key(c, purpose) {
  return new Uint8Array(crypto.hkdfSync('sha256', c.secret, c.id, 'quotedesk:' + purpose, 32));
}
async function seal(c, purpose, claims, ttl) {
  const { EncryptJWT } = await jose();
  return new EncryptJWT(claims).setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
    .setIssuer(c.issuer).setAudience(c.id + ':' + purpose).setIssuedAt().setExpirationTime(`${ttl}s`)
    .encrypt(key(c, purpose));
}
async function open(req, c, name) {
  const value = cookie(req, name);
  if (!c || !value || value.length > 4096) return null;
  try {
    const { jwtDecrypt } = await jose();
    const { payload } = await jwtDecrypt(value, key(c, name), {
      issuer: c.issuer, audience: c.id + ':' + name, requiredClaims: ['exp', 'iat'],
      keyManagementAlgorithms: ['dir'], contentEncryptionAlgorithms: ['A256GCM'],
    });
    return payload;
  } catch { return null; }
}
async function current(req) {
  const a = await open(req, config(), session);
  if (!a || typeof a.sub !== 'string' || typeof a.sid !== 'string' || typeof a.email !== 'string') return null;
  const portalKey = auth0Key(a.sid);
  const timing = await db.getCustomer(portalKey, 'auth0');
  return timing ? { ...a, portalKey, timing } : null;
}
async function dropPrevious(req) {
  const old = await open(req, config(), session);
  if (old && typeof old.sid === 'string') await db.dropCustomer(auth0Key(old.sid));
}
function redirect(res, url, base) {
  res.writeHead(303, { Location: signInDestination(url, base), 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  res.end();
}
async function start(res, base, method) {
  const c = config();
  if (!c) return redirect(res, '/?signin=unavailable');
  const state = opaque(), nonce = opaque(), verifier = opaque();
  setCookie(res, transaction, await seal(c, transaction, { state, nonce, verifier }, 600), 600, base);
  const u = new URL('authorize', c.issuer);
  u.search = new URLSearchParams({
    client_id: c.id, redirect_uri: base + callbackPath, response_type: 'code', scope: 'openid email',
    state, nonce, prompt: 'login', code_challenge_method: 'S256',
    code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'),
    connection: method === 'google' ? 'google-oauth2' : (process.env.AUTH0_DB_CONNECTION || 'Username-Password-Authentication'),
    ...(method === 'signup' ? { screen_hint: 'signup' } : {}),
  }).toString();
  redirect(res, u.toString(), base);
}
async function callback(req, res, url, base, endAdminSession) {
  const c = config();
  const tx = await open(req, c, transaction);
  setCookie(res, transaction, '', 0, base);
  const code = url.searchParams.get('code');
  if (!tx || !code || code.length > 2048 || url.searchParams.getAll('code').length !== 1 ||
      url.searchParams.getAll('state').length !== 1 || url.searchParams.get('state') !== tx.state) {
    return redirect(res, '/?signin=retry');
  }
  try {
    const response = await providerFetch('auth0', new URL('oauth/token', c.issuer), {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', client_id: c.id, client_secret: c.secret,
        code, code_verifier: tx.verifier, redirect_uri: base + callbackPath }),
    });
    if (!response.ok) return redirect(res, '/?signin=retry');
    const { id_token } = await response.json();
    const lib = await jose();
    if (jwksIssuer !== c.issuer) {
      jwks = lib.createRemoteJWKSet(new URL('.well-known/jwks.json', c.issuer), {
        timeoutDuration: 5000, [lib.customFetch]: (...args) => providerFetch('auth0', ...args),
      });
      jwksIssuer = c.issuer;
    }
    const { payload: id } = await lib.jwtVerify(id_token, jwks, {
      algorithms: ['RS256'], issuer: c.issuer, audience: c.id,
      requiredClaims: ['iat', 'exp', 'nonce', 'sub'], maxTokenAge: '10m', clockTolerance: 5,
    });
    if (id.nonce !== tx.nonce || typeof id.sub !== 'string' || !id.sub || id.sub.length > 255 ||
        (id.azp !== undefined && id.azp !== c.id) || (Array.isArray(id.aud) && id.aud.length > 1 && id.azp !== c.id)) {
      return redirect(res, '/?signin=retry');
    }
    if (id.email_verified !== true || typeof id.email !== 'string' || id.email.length > 254 || !id.email.includes('@')) return redirect(res, '/?signin=verify');
    await endAdminSession();
    await dropPrevious(req);
    const sid = opaque();
    // Encrypted claims remain in the cookie; store only a revocable time marker.
    const timing = await db.putCustomer(auth0Key(sid), null, 'auth0');
    const ttl = sessions.remainingSeconds(timing);
    const envelope = await seal(c, session, { sub: id.sub, email: id.email.toLowerCase(), sid }, ttl);
    await db.settle();
    setCookie(res, session, envelope, ttl, base);
    redirect(res, '/');
  } catch { redirect(res, '/?signin=retry'); }
}
async function clear(req, res, base) {
  await dropPrevious(req);
  setCookie(res, session, '', 0, base);
  setCookie(res, transaction, '', 0, base);
}
// Ownership is always the issuer/subject pair of the verified session. Keep
// the existing key format so previously submitted enquiries still match.
function accountKey(account) {
  if (typeof account?.iss !== 'string' || !account.iss || typeof account.sub !== 'string' || !account.sub) {
    throw Object.assign(new Error('Please sign in again.'), { code: 401 });
  }
  return crypto.createHash('sha256').update(JSON.stringify([account.iss, account.sub])).digest('hex');
}

// A one-way, per-sign-in view marker lets an open tab notice an account
// switch, even for identical display emails. It is never an access grant.
function portalView(account) {
  if (!account?.portalKey) return null;
  return crypto.createHash('sha256').update(`view:${account.portalKey}`).digest('base64url');
}

const published = quote => ['sent', 'accepted', 'paid'].includes(quote.status);
function enquiries(account, links) {
  const key = accountKey(account);
  return db.load().quotes.filter(q => q.accountKey === key).map(q => {
    const issued = published(q);
    const invoice = issued && q.invoiceNumber || null;
    // An explicit projection keeps drafts, staff notes, raw payment records,
    // other recipients and internal identifiers out of the portal response.
    return {
      number: q.number, invoice, status: q.status, at: q.createdAt,
      ...(issued && !invoice && q.provisional ? { estimate: true, confirmed: !!q.provisional.confirmedAt,
        dueAt: q.provisional.dueAt || null } : {}),
      total: issued ? q.pricing.total : null, paid: invoice ? q.paidAmount || 0 : null,
      links: issued && /^[a-f0-9]{32}$/.test(q.token) ? links(q) : null,
    };
  });
}

module.exports = {
  current, owner, start, callback, clear, accountKey, portalView, enquiries, published, configured: () => !!config(),
};
