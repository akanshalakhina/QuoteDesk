// Server addresses come from the deployment or a provider-specific policy,
// never from a request's Host, return target, or customer message.
const dnsName = /^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z]{2,63}$/i;
const localSuffix = /\.(?:localhost|internal|local|lan|home|arpa)$/i;
const loopback = new Set(['localhost', '127.0.0.1', '[::1]']);

function serviceOrigin(value) {
  if (typeof value !== 'string' || !/^https:\/\/[a-z\d.-]+\/?$/i.test(value)) return null;
  const host = value.slice(8).replace(/\/$/, '').toLowerCase();
  if (host.length > 253 || !dnsName.test(host) || localSuffix.test(host)) return null;
  return `https://${host}`;
}

function publicBase(port) {
  const deployment = process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL;
  const configured = process.env.PUBLIC_URL || (deployment ? `https://${deployment}` : '');
  const hosted = process.env.RAILWAY_ENVIRONMENT_ID || process.env.VERCEL || process.env.VERCEL_ENV || process.env.VERCEL_TARGET_ENV ||
    ['production', 'staging'].includes(process.env.NODE_ENV?.trim().toLowerCase());
  const value = configured || (!hosted && `http://localhost:${port}`);
  const secure = serviceOrigin(value);
  if (secure) return secure;
  if (!hosted && /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?\/?$/i.test(value)) {
    return new URL(value).origin;
  }
  throw new Error('Invalid or missing public origin');
}

// Same-origin is evaluated against the configured site, not forwarded headers.
// An explicit local port can be reached as either localhost or loopback IP.
function sameSiteOrigin(origin, base) {
  if (origin === base) return true;
  const site = new URL(base);
  if (!loopback.has(site.hostname)) return false;
  const source = new URL(origin);
  return source.origin === origin && loopback.has(source.hostname) &&
    source.protocol === site.protocol && source.port === site.port;
}

function browserWrite(req, requireHeader) {
  if (req.method === 'GET') return true;
  const headers = req.headers;
  if (requireHeader && headers['x-requested-with'] !== 'quotedesk') return false;
  const site = headers['sec-fetch-site'];
  if (site !== undefined && site !== 'same-origin') return false;
  try {
    if (headers.origin !== undefined) return sameSiteOrigin(headers.origin, req.canonicalBase);
    if (headers.referer !== undefined) {
      const source = new URL(headers.referer);
      return !source.username && !source.password && sameSiteOrigin(source.origin, req.canonicalBase);
    }
    // Non-browser clients may omit both. Dashboard requests still need the
    // custom header; public payment/acceptance requests need a quote token.
    return true;
  } catch { return false; }
}

const authOrigin = () => serviceOrigin(`https://${(process.env.AUTH0_DOMAIN || '').trim()}`);
// Never combine a URL from one integration with a token from another.
// If both aliases exist they must describe exactly the same database.
function redisConfig(env = process.env) {
  const pairs = [
    [env.KV_REST_API_URL, env.KV_REST_API_TOKEN],
    [env.UPSTASH_REDIS_REST_URL, env.UPSTASH_REDIS_REST_TOKEN],
  ].filter(([url, token]) => url || token);
  const prefix = env.REDIS_PREFIX || 'quotedesk';
  const invalid = { valid: false };
  if (!/^[a-zA-Z0-9:_-]{1,80}$/.test(prefix)) return invalid;
  if (!pairs.length) {
    if (env.RAILWAY_ENVIRONMENT_ID || env.VERCEL || env.VERCEL_ENV || env.VERCEL_TARGET_ENV) return invalid;
    return { valid: true, prefix };
  }
  const origin = serviceOrigin(pairs[0][0]);
  const token = pairs[0][1];
  if (!origin || !token || /\s/.test(token)) return invalid;
  if (pairs.some(([url, key]) => serviceOrigin(url) !== origin || key !== token)) return invalid;
  return { valid: true, origin, token, prefix };
}
// Switching stores must be explicit. Only a server secret for the exact project
// origin is accepted, and there is no fallback from a configured remote store.
function storageConfig(env = process.env) {
  const mode = env.QD_STORAGE || 'auto';
  if (mode === 'supabase') {
    const origin = serviceOrigin(env.SUPABASE_URL);
    const prefix = env.REDIS_PREFIX || 'quotedesk';
    if (!origin || !/^https:\/\/[a-z0-9-]{6,63}\.supabase\.co$/.test(origin) ||
        !/^sb_secret_[A-Za-z0-9_-]{16,512}$/.test(env.SUPABASE_SECRET_KEY || '') ||
        !/^[a-zA-Z0-9:_-]{1,80}$/.test(prefix)) return { valid: false };
    return { valid: true, backend: 'supabase', origin, prefix, token: env.SUPABASE_SECRET_KEY };
  }
  if (mode !== 'auto' && mode !== 'redis') return { valid: false };
  const redis = redisConfig(env);
  if (!redis.valid || (mode === 'redis' && !redis.origin)) return { valid: false };
  return { ...redis, backend: redis.origin ? 'redis' : 'file' };
}
const supabaseOrigin = () => {
  const config = storageConfig();
  return config.backend === 'supabase' ? config.origin : null;
};
const redisOrigin = () => redisConfig().origin;
const providers = new Map([
  ['supabase', [supabaseOrigin, /^POST \/rest\/v1\/rpc\/quotedesk_store$/]],
  ['google', ['https://www.googleapis.com', /^GET \/oauth2\/v3\/certs$/]],
  ['auth0', [authOrigin, /^(?:GET \/\.well-known\/jwks\.json|POST \/oauth\/token)$/]],
  ['redis', [redisOrigin, /^POST \/$/]],
  ['resend', ['https://api.resend.com', /^(?:POST \/emails|GET \/emails\/receiving\/[a-zA-Z\d_-]{1,128})$/]],
  ['openrouter', ['https://openrouter.ai', /^POST \/api\/v1\/chat\/completions$/]],
  ['anthropic', ['https://api.anthropic.com', /^POST \/v1\/messages$/]],
  ['razorpay', ['https://api.razorpay.com', /^(?:GET \/v1\/payments\/qr_codes\/qr_[\w-]+(?:\/payments)?|POST \/v1\/payments\/(?:qr_codes|pay_[\w-]+\/refund))$/]],
]);

// Validate the final destination even for SDK requests. Never follow a
// redirect with business data or provider authorization headers.
async function providerFetch(service, input, init = {}) {
  const [configured, operation] = providers.get(service) || [];
  const expected = typeof configured === 'function' ? configured() : configured;
  const url = new URL(input?.url || input);
  const method = (init.method || input?.method || 'GET').toUpperCase();
  if (!expected || url.origin !== expected || url.username || url.password || url.hash || url.search ||
      !operation.test(`${method} ${url.pathname}`)) throw new Error('Unsupported provider operation');
  const response = await fetch(input, {
    ...init, redirect: 'error', signal: init.signal || AbortSignal.timeout(10000),
  });
  if (response.redirected || (response.status >= 300 && response.status < 400)) {
    throw new Error('Provider redirect refused');
  }
  return response;
}

const outcomes = new Set(['/', '/?signin=retry', '/?signin=unavailable', '/?signin=verify']);
function signInDestination(value, base) {
  if (outcomes.has(value)) return value;
  const url = new URL(value);
  const callbacks = url.searchParams.getAll('redirect_uri');
  if (url.origin !== authOrigin() || url.username || url.password || url.hash || url.pathname !== '/authorize' ||
      !base || callbacks.length !== 1 || callbacks[0] !== `${base}/api/account/callback`) {
    throw new Error('Unsupported sign-in destination');
  }
  return url.href;
}

// Only the provider's HTTPS QR images can be shown. They are never fetched
// by the server. Unknown image hosts require an explicit policy update.
function qrImage(value) {
  if (typeof value !== 'string' || value.length > 2048 || !value.startsWith('https://')) return null;
  try {
    const url = new URL(value);
    if (url.username || url.password || url.port || url.hash) return null;
    return /^(?:[a-z\d-]+\.)*(?:rzp\.io|razorpay\.com|razorpaycdn\.com)$/.test(url.hostname) ? url.href : null;
  } catch { return null; }
}

module.exports = { storageConfig, redisConfig, publicBase, browserWrite, authOrigin, providerFetch, signInDestination, qrImage };
