// Vercel serverless entry: vercel.json rewrites every /api/* request here (?path=...)
// and the same server code used by `npm start` handles it.
const handler = require('../backend/server.js');

module.exports = (req, res) => {
  const url = new URL(req.url, 'http://x');
  const sub = url.searchParams.get('path');
  if (sub !== null && !url.pathname.startsWith('/api/')) {
    url.searchParams.delete('path');
    req.url = '/api/' + sub + (url.search || '');
  }
  return handler(req, res);
};
