'use strict';
// Private app transport only. It does not publish the website, share cookie jars,
// issue logins, send bank notifications or write the QuoteDesk database.
const https = require('node:https');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { createPrivateKey, X509Certificate } = require('node:crypto');
const { promisify } = require('node:util');
const run = promisify(execFile);
const stop = path.join(__dirname, '.link-state', 'stop');
const pairing = path.join(__dirname, 'android/src/main/assets/link.json');
const ttl = 8 * 60 * 60 * 1000;
const limit = 64 * 1024;
const port = 8443;
const route = {
  GET: /^\/api\/(?:ratecard|quotes\?view=overview|quotes\/[a-f0-9]{12}|admin\/activity\?view=transactions)$/,
  POST: /^\/api\/(?:auth\/direct\/(?:login|email-otp)|auth\/logout|session\/activity|price|inquiries|quotes\/[a-f0-9]{12}\/(?:approve|accept|finalize|qr|check-qr))$/
};
function json(res, code, data) {
  if (res.headersSent || res.destroyed) return;
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
    'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'"
  });
  res.end(JSON.stringify(data));
}
const local = { host: '127.0.0.1', port: 4000, agent: false };
async function online() {
  return new Promise((resolve, reject) => {
    const req = http.get({ ...local, path: '/api/public/ratecard', timeout: 4000 }, response => {
      let body = '';
      response.on('data', chunk => { if (body.length < 1048576) body += chunk; });
      response.on('error', reject);
      response.on('end', () => {
        try {
          const card = JSON.parse(body);
          if (response.statusCode === 200 && Array.isArray(card.services) && Array.isArray(card.hourly)) resolve();
          else reject(new Error('Not a QuoteDesk server'));
        } catch (error) { reject(error); }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('Offline')));
  });
}
function forward(req, res, data) {
  const headers = {
    'x-requested-with': 'quotedesk', 'accept': 'application/json',
    'user-agent': 'QuoteDesk owner app', 'content-length': data.length
  };
  if (data.length) headers['content-type'] = 'application/json';
  if (req.headers.cookie) headers.cookie = req.headers.cookie;
  const remote = http.request({ ...local, method: req.method, path: req.url, headers, timeout: 25000 }, response => {
    if (!/^application\/json\b/i.test(response.headers['content-type'] || '') || res.destroyed) {
      response.resume();
      return json(res, 502, { error: 'The workspace did not return a record.' });
    }
    const out = {
      'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
      'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'"
    };
    const cookies = response.headers['set-cookie'];
    if (cookies) out['set-cookie'] = cookies.map(c => /;\s*Secure(?:;|$)/i.test(c) ? c : `${c}; Secure`);
    if (response.headers['retry-after']) out['retry-after'] = response.headers['retry-after'];
    res.writeHead(response.statusCode, out);
    response.on('error', () => res.destroy());
    response.pipe(res);
  });
  remote.on('timeout', () => remote.destroy(new Error('Timed out')));
  remote.on('error', () => json(res, 502, { error: 'Connection interrupted. Check records before retrying.' }));
  remote.end(data);
}
async function sameOwner(tailscale, address, uid) {
  if (!/^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+$/.test(address)) return false;
  const { stdout } = await run(tailscale, ['whois', '--json', address], {
    windowsHide: true, timeout: 4500, maxBuffer: 256 * 1024
  });
  const identity = JSON.parse(stdout);
  return String(identity.UserProfile?.ID) === uid && String(identity.Node?.User) === uid && !identity.Node?.Tags?.length;
}
async function start(config) {
  const { tls, ip, tailscale, backend } = config;
  const url = new URL(tls.origin);
  if (url.protocol !== 'https:' || url.port !== String(port) || !url.hostname.endsWith('.ts.net') ||
      !Number.isInteger(backend) || !await sameOwner(tailscale, ip, tls.owner)) throw new Error('Pairing unavailable');
  const cert = new X509Certificate(Buffer.from(tls.leaf, 'base64'));
  const ca = new X509Certificate(Buffer.from(tls.root, 'base64'));
  const key = createPrivateKey({ key: Buffer.from(tls.key, 'base64'), type: 'pkcs8', format: 'der' });
  delete tls.key;
  if (!cert.verify(ca.publicKey) || !cert.checkHost(url.hostname) || !cert.checkIP(ip) || !cert.checkPrivateKey(key)) {
    throw new Error('Unknown desktop');
  }
  await online();
  const endsAt = Date.now() + ttl;
  const server = https.createServer({
    cert: cert.toString(), key: key.export({ format: 'pem', type: 'pkcs8' }),
    minVersion: 'TLSv1.2', requestTimeout: 25000, headersTimeout: 10000, maxHeaderSize: 16384
  }, async (req, res) => {
    try {
      if (req.headers.host?.toLowerCase() !== url.host || req.headers.origin || req.headers.referer ||
          req.headers['sec-fetch-site'] || req.headers['transfer-encoding'] || Date.now() >= endsAt ||
          !await sameOwner(tailscale, req.socket.remoteAddress, tls.owner)) {
        return json(res, 403, { error: 'Use the paired owner app.' });
      }
      if (req.headers['x-requested-with'] !== 'quotedesk') return json(res, 403, { error: 'Use the paired owner app.' });
      if (req.method === 'GET' && req.url === '/api/mobile/health') {
        await online();
        return json(res, 200, { ready: true, until: new Date(endsAt).toISOString() });
      }
      if (!Object.hasOwn(route, req.method) || !route[req.method].test(req.url)) {
        return json(res, 404, { error: 'This action is only available on the desktop.' });
      }
      const size = Number(req.headers['content-length'] || 0);
      if ((req.method === 'POST' && (!/^application\/json\b/i.test(req.headers['content-type'] || '') || size < 2)) ||
          (req.method === 'GET' && size) || size > limit) return json(res, 400, { error: 'Check your entry.' });
      const chunks = [];
      let length = 0;
      for await (const block of req) {
        length += block.length;
        if (length > limit) return json(res, 413, { error: 'Reduce the size of the quote.' });
        chunks.push(block);
      }
      if (length !== size) return json(res, 400, { error: 'Incomplete request.' });
      process.kill(backend, 0); // Only forward while the original loopback worker is alive.
      forward(req, res, Buffer.concat(chunks));
    } catch {
      json(res, 503, { error: 'Private link unavailable. Check the desktop and Tailscale.' });
    }
  });
  server.maxConnections = 16;
  server.on('error', () => process.exit(1));
  server.listen(port, ip);
  const timer = setInterval(() => {
    try {
      process.kill(backend, 0);
      if (!fs.existsSync(stop) && Date.now() < endsAt) return;
    } catch { /* The original local server closed. */ }
    clearInterval(timer);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  }, 1000);
}
async function main() {
  if (process.argv[2] === 'run') {
    const chunks = [];
    for await (const bytes of process.stdin) chunks.push(bytes);
    return start(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  }
  const { origin, root } = JSON.parse(fs.readFileSync(pairing, 'utf8'));
  const ca = new X509Certificate(Buffer.from(root, 'base64')).toString();
  const req = https.get(origin + '/api/mobile/health', {
    ca, family: 4, timeout: 11000, headers: { 'x-requested-with': 'quotedesk' }
  }, response => {
    let data = '';
    response.on('data', chunk => { data += chunk; });
    response.on('end', () => {
      try {
        const body = JSON.parse(data);
        if (!body.ready || response.statusCode !== 200) throw new Error();
        console.log(`Owner app online: ${origin} - until ${body.until}`);
      } catch { console.error('Workspace unavailable'); process.exitCode = 1; }
    });
  });
  req.on('timeout', () => req.destroy(new Error('Unavailable')));
  req.on('error', e => { console.error('Private link: ' + (e.code || 'unavailable')); process.exitCode = 1; });
}
if (require.main === module) main().catch(() => { console.error('Private link unavailable.'); process.exitCode = 1; });
