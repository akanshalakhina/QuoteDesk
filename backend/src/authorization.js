// Every API operation needs an explicit permission, including reads and admin
// actions. Unknown methods, paths and actions have no handler, even for admins.
const sec = require('./security');
const accounts = require('./accounts');

const endpoints = new Map();
function register(access, method, paths) {
  for (const path of paths) {
    const key = `${method} /api/${path}`;
    if (endpoints.has(key)) throw new Error(`Duplicate API permission: ${key}`);
    endpoints.set(key, access);
  }
}

// These use dedicated handlers, not workspace privileges. In particular, a
// webhook still needs its provider verification and a client link its own token.
register('catalog', 'GET', ['public/onboarding', 'public/templates', 'public/ratecard']);
register('catalog', 'POST', ['public/templates/estimate', 'public/scope']);
register('enquiry', 'POST', ['public/enquiry']);
register('provider', 'POST', ['intake/resend', 'intake/email', 'payments/razorpay', 'payments/bank']);
register('redirect', 'GET', ['account/start', 'account/callback']);
const clientLinks = new Set([
  'GET doc', 'GET accept', 'POST accept', 'GET pay', 'GET pay/status', 'POST pay/qr', 'POST pay/check',
]);

// Sign-in, status and full sign-out must work without an active workspace.
register('entry', 'GET', ['account/me', 'team/me']);
register('entry', 'POST', [
  'account/logout', 'team/logout', 'team/google/start', 'team/google/verify',
  'auth/recovery/start', 'auth/recovery/finish',
]);
register('standalone', 'POST', ['auth/direct/login', 'auth/direct/email-otp']);
register('team-login', 'POST', ['auth/login', 'auth/email-otp']);
register('active', 'POST', ['session/activity']);
register('portal', 'GET', ['account/enquiries']);
register('portal', 'POST', ['account/enquiries']);

register('workspace', 'GET', ['auth/me', 'stats', 'quotes', 'history', 'ratecard', 'templates']);
register('workspace', 'POST', ['auth/logout', 'staff/drafts', 'staff/price']);
register('admin', 'GET', ['admin/activity', 'admin/delete-window', 'admin/settings', 'admin/starters', 'admin/archives', 'history.csv']);
register('admin', 'PUT', ['admin/company', 'admin/google-members', 'admin/payment', 'ratecard']);
register('admin', 'POST', [
  'admin/ai/catalog-suggestions', 'admin/backup', 'admin/archives', 'admin/archives/download', 'admin/mail/retry', 'admin/email', 'admin/logout-all', 'admin/password',
  'admin/retention', 'admin/owner', 'admin/compare', 'admin/authenticator', 'admin/delete-quotes', 'admin/recovery-code', 'admin/templates', 'admin/test-delivery', 'inquiries', 'price',
]);
const adminQuoteActions = new Set([
  'approve', 'accept', 'resend-invoice', 'pay', 'qr', 'check-qr', 'verify-claim',
  'copy', 'finalize', 'revise', 'bank-extra', 'bank-return', 'delete', 'brief', 'reminder-draft', 'reminder', 'discard', 'reopen',
]);

// Parse record paths once. Dispatch uses these same parameters after authorization.
function match(method, path) {
  const exact = endpoints.get(`${method} ${path}`);
  if (exact) return { access: exact };

  const quote = /^\/api\/quotes\/(\w+)(?:\/([\w-]+))?$/.exec(path);
  if (quote) {
    const [, id, action] = quote;
    if (method === 'GET' && (!action || action === 'invoice')) return { access: 'workspace', id, action };
    if ((method === 'PUT' && !action) || (method === 'POST' && adminQuoteActions.has(action))) {
      return { access: 'admin', id, action };
    }
    return null;
  }

  const link = /^\/api\/public\/(doc|accept|pay)\/(\w+)(?:\/(\w+))?$/.exec(path);
  if (link) {
    const [, page, id, sub] = link;
    if (clientLinks.has(`${method} ${page}${sub ? '/' + sub : ''}`)) return { access: 'link', page, id, sub };
  }
  return null;
}

// Run after loading this request's workspace snapshot, before looking up a
// private record, reading an action body or invoking any business operation.
async function authorize(req, access) {
  req.googleUser = await sec.googleCustomerOf(req);
  req.account = req.googleUser || await accounts.current(req);
  req.team = sec.teamOf(req);
  const session = sec.sessionStatus(req);
  const role = session?.role;
  const admin = role === 'admin';
  const workspace = admin || role === 'team';
  const active = workspace || role === 'personal';

  // A portal identity and a staff session are independent grants. An admin
  // session cannot substitute for either when the operation requires it.
  switch (access) {
    case 'entry': return session;
    case 'standalone':
      if (req.team) throw sec.bad('Use the team administrator sign-in form', 400);
      return session;
    case 'active': if (active) return session; break;
    case 'portal': if (active && req.account) return session; break;
    case 'team-login': if (workspace && req.team) return session; break;
    case 'workspace': if (workspace) return session; break;
    case 'admin': if (admin) return session; break;
    default: throw sec.bad('Request blocked', 403);
  }
  if (!active) throw sec.bad('Please sign in', 401);
  if (access === 'admin' && role === 'team') throw sec.bad('Unlock the Admin tab to perform this action.', 403);
  throw sec.bad('Access denied', 403);
}

module.exports = { match, authorize };
