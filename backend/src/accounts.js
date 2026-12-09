// Normal account authentication (Auth0 Universal Login). No passwords or provider tokens
// are stored in QuoteDesk. Admin authorization is a separate, server-checked gate.
const crypto = require('node:crypto');
const jose = () => import('jose');
const opaque = () => crypto.randomBytes(32).toString('base64url');
const callbackPath = '/api/account/callback';
const transaction = 'qd_login_tx';
const session = 'qd_account';
let jwks, jwksIssuer;

function config() {
  const domain = (process.env.AUTH0_DOMAIN || '').trim().toLowerCase();
  const id = (process.env.AUTH0_CLIENT_ID || '').trim();
  const secret = process.env.AUTH0_CLIENT_SECRET || '';
  if (!/^[a-z0-9][a-z0-9.-]+\.[a-z]{2,}$/.test(domain) || !id || secret.length < 32) return null;
  return { issuer: `https://${domain}/`, id, secret };
}
const owner = account => !!(account && process.env.ADMIN_ACCOUNT_SUB && account.sub === process.env.ADMIN_ACCOUNT_SUB.trim());
const cookie = (req, name) => String(req.headers.cookie || '').split(';').map(x => x.trim()).find(x => x.startsWith(name + '='))?.slice(name.length + 1);
function setCookie(res, name, value, ttl, base) {
  const sameSite = name === transaction ? 'Lax' : 'Strict';
  const secure = base.startsWith('https:') ? '; Secure' : '';
  res.appendHeader('Set-Cookie', `${name}=${value}; Path=/; HttpOnly; SameSite=${sameSite}; Max-Age=${ttl}${secure}`);
}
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
  return a && typeof a.sub === 'string' && typeof a.sid === 'string' && typeof a.email === 'string' ? a : null;
}
function redirect(res, url) {
  res.writeHead(303, { Location: url, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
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
  redirect(res, u.toString());
}
async function callback(req, res, url, base, endAdminSession) {
  const c = config();
  const tx = await open(req, c, transaction);
  setCookie(res, transaction, '', 0, base);
  const code = url.searchParams.get('code');
  if (!tx || !code || code.length > 2048 || url.searchParams.get('state') !== tx.state) return redirect(res, '/?signin=retry');
  try {
    const response = await fetch(new URL('oauth/token', c.issuer), {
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
        timeoutDuration: 5000, [lib.customFetch]: (...args) => fetch(...args),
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
    const ttl = 7200;
    setCookie(res, session, await seal(c, session, { sub: id.sub, email: id.email.toLowerCase(), sid: opaque() }, ttl), ttl, base);
    redirect(res, '/');
  } catch { redirect(res, '/?signin=retry'); }
}
const clear = (res, base) => { setCookie(res, session, '', 0, base); setCookie(res, transaction, '', 0, base); };
// Never associate a public enquiry or an existing invoice to a new signup just by email.
const accountKey = a => crypto.createHash('sha256').update(JSON.stringify([a.iss, a.sub])).digest('hex');
module.exports = { current, owner, start, callback, clear, accountKey, configured: () => !!config() };
