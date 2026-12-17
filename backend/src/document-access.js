// Exchange a valid emailed link for a short-lived, document-specific grant.
// No account sign-in or workspace access is implied. A new revision rotates
// the document secret, invalidating earlier links AND earlier grants.
const crypto = require('node:crypto');
const sessions = require('./sessions');
const lifetime = 1800;
const matches = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
function grant(q, req, res, url, pageRequest) {
  if (!/^[a-f0-9]{32}$/.test(q.token || '')) return false;
  const key = 'qd_doc_' + crypto.createHash('sha256').update(q.id).digest('hex').slice(0, 16);
  const sign = expires => crypto.createHmac('sha256', q.token).update(`${key}:${expires}`).digest('hex');
  const supplied = url.searchParams.getAll('t');
  const now = Math.floor(Date.now() / 1000);
  if (supplied.length) {
    if (supplied.length !== 1 || !/^[a-f0-9]{32}$/.test(supplied[0]) || !matches(supplied[0], q.token)) return false;
    if (pageRequest) {
      const until = now + lifetime;
      sessions.setCookie(res, key, `${until}.${sign(until)}`, lifetime, req.canonicalBase, req.socket?.encrypted, '/api/public/');
    }
    return true;
  }
  const proof = sessions.cookie(req, key);
  if (!/^\d{10}\.[a-f0-9]{64}$/.test(proof || '')) return false;
  const [until, signature] = proof.split('.');
  return Number(until) > now && matches(sign(until), signature);
}
function links(q) {
  return { view: `/api/public/doc/${q.id}`, pay: `/api/public/pay/${q.id}` };
}
module.exports = { grant, links };
