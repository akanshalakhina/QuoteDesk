import { notifySessionChange } from './session.js';
// Shared helpers: API, formatting, icons, the countdown clock, dialogs and toasts.

export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const inr = (n) => '₹' + Math.round(Number(n || 0)).toLocaleString('en-IN');
// Statement entries can include paise even when the invoice is in whole rupees.
export const bankAmount = value => value.toLocaleString('en-IN', { style: 'currency', currency: 'INR' });
export const usd = (n) => (n > 0 && n < 0.01 ? '<$0.01' : '$' + Number(n || 0).toFixed(2));
export const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);

// The same six-digit TOTP works with Microsoft Authenticator and other TOTP apps.
export const authenticatorField = `<label class="f">Authenticator code
  <input class="in mono" type="text" name="appCode" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="one-time-code" required></label>`;
export const freshCodeField = `${authenticatorField}<p class="help">Use a fresh six-digit code. If you just used one, wait for the next code.</p>`;

// ---------- API ----------
let offlineCb = () => {};
let authCb = () => {};
let workspaceContext = '';
export function setWorkspaceContext(value) {
  workspaceContext = value || '';
}
export const onOffline = (cb) => { offlineCb = cb; };
export const onSignedOut = (cb) => { authCb = cb; };
export function mailStatus(label, delivery) {
  if (!delivery) return `${label}: no delivery information.`;
  if (delivery.error) return delivery.error;
  if (delivery.channel === 'demo preview') return `${label} preview only. No email sent.`;
  if (delivery.channel === 'local outbox') return `${label} saved to the local outbox. No email sent.`;
  if (delivery.status === 'queued') return `${label} queued for sending.`;
  return `${label} submitted for sending to ${delivery.to}.`;
}

export async function api(url, opts = {}) {
  const { keepSession, portalView, download, headers: extraHeaders, ...request } = opts;
  let r;
  try {
    const headers = { ...extraHeaders, 'Content-Type': 'application/json', 'X-Requested-With': 'quotedesk' };
    // A context identifies the view that sent the request. The session, not
    // this header, determines which records and privileges the server grants.
    // A status refresh discovers a changed session; compare its marker in
    // watchSession instead of treating a deliberate switch like an API error.
    if (workspaceContext && url !== '/api/team/me') headers['X-QuoteDesk-Context'] = workspaceContext;
    if (portalView) headers['X-QuoteDesk-View'] = portalView;
    r = await fetch(url, {
      ...request, mode: 'same-origin', credentials: 'same-origin', redirect: 'error', referrerPolicy: 'same-origin', headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
  } catch (error) {
    if (request.signal?.aborted) throw error;
    offlineCb(true);
    throw new Error('Cannot reach the server');
  }
  offlineCb(false);
  if (r.ok && download) return r.blob();
  const data = await r.json().catch(() => ({}));
  if (r.status === 401 && !url.startsWith('/api/auth/') && !keepSession) authCb();
  if (!r.ok) throw Object.assign(new Error(data.error || 'Something went wrong'), { status: r.status });
  if (r.ok && typeof window !== 'undefined' && opts.method === 'POST' && (
    ['/api/team/logout', '/api/auth/logout', '/api/admin/logout-all', '/api/account/logout',
      '/api/team/google/verify', '/api/auth/recovery/finish', '/api/workspaces', '/api/workspaces/switch'].includes(url) ||
    (data.ok && /^\/api\/auth\/(setup|login|email-otp)$/.test(url))
  )) notifySessionChange();
  return data;
}

// ---------- dates ----------
export const fmtDate = (iso) => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
export const fmtTime = (iso) => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
export function ago(iso) {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return d === 1 ? 'yesterday' : `${d} days ago`;
}

// ---------- labels ----------
export const MODES = ['UPI', 'Bank transfer', 'Cash', 'Cheque', 'Card'];
export const fmtDateTime = (iso) => `${fmtDate(iso)}, ${fmtTime(iso)}`;
export const STATUS = { needs_review: 'Needs review', ready: 'Ready to send', sent: 'Sent', accepted: 'Accepted', paid: 'Paid', discarded: 'Discarded' };
export const LANE = { catalog: 'Catalog', 'cache-exact': 'Exact cache', 'cache-similar': 'Similar past quote', rules: 'Keyword rules', 'rules-lowconf': 'Keyword rules, unsure', ai: 'AI' };
export const KIND = { standard: 'Standard', dynamic: 'Dynamic' };
export const STAGE = { on_track: 'On track', alert: 'Owner alerted', escalated: 'Escalated to lead', overdue: 'Past 60 min' };
export const SOURCE = { form: 'Website form', call: 'Call or meeting notes', email: 'Email', whatsapp: 'WhatsApp', manual: 'Entered by team' };
export const status = (s) => `<span class="st ${esc(s)}">${esc(STATUS[s] || s)}</span>`;
export const isDraft = (q) => q.status === 'needs_review' || q.status === 'ready';

// ---------- icons (lucide, 16px, stroke 1.5) ----------
const svg = (p) => `<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
export const I = {
  receipt: svg('<path d="M5 21V3l3 1.5L12 3l4 1.5L19 3v18l-3-1.5-4 1.5-4-1.5L5 21ZM9 9h6m-6 4h6"/>'),
  trend: svg('<path d="M3 17l6-6 4 4 8-9m-7 0h7v7"/>'),
  warning: svg('<path d="M10.3 4.5a2 2 0 0 1 3.4 0L22 18a2 2 0 0 1-1.7 3H3.7A2 2 0 0 1 2 18ZM12 10v4m0 3h.01"/>'),
  calendar: svg('<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4m10-4v4M3 10h18M8 14h.01M12 14h.01M8 17h.01"/>'),
  sun: svg('<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>'),
  moon: svg('<path d="M20.5 14A9 9 0 0 1 10 3.5 9 9 0 1 0 20.5 14Z"/>'),
  bell: svg('<path d="M5 10a7 7 0 0 1 14 0c0 4 2 5 2 7H3c0-2 2-3 2-7ZM10 20a2.3 2.3 0 0 0 4 0"/>'),
  refresh: svg('<path d="M20 5v5h-5M4 19v-5h5M4.2 9a8.4 8.4 0 0 1 15.5 0M4.3 15a8.4 8.4 0 0 0 15.5 0"/>'),
  arrow: svg('<path d="M4 12h16m-6-6 6 6-6 6"/>'),
  next: svg('<path d="m9 6 6 6-6 6"/>'),
  down: svg('<path d="m6 9 6 6 6-6"/>'),
  member: svg('<path d="M15 20v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M19 8v6m-3-3h6"/><circle cx="8.5" cy="6.5" r="3.5"/>'),
  building: svg('<rect x="4" y="3" width="12" height="18" rx="2"/><path d="M16 10h3a2 2 0 0 1 2 2v9h-5M8 7h4M8 11h4M8 15h4M10 21v-2"/>'),
  overview: svg('<rect width="7" height="9" x="3" y="3" rx="1"/><rect width="7" height="5" x="14" y="3" rx="1"/><rect width="7" height="9" x="14" y="12" rx="1"/><rect width="7" height="5" x="3" y="16" rx="1"/>'),
  archive: svg('<rect x="3" y="3" width="18" height="5" rx="1.5"/><path d="M5 8v11a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8M10 12h4"/>'),
  inbox: svg('<polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>'),
  file: svg('<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M8 13h8"/><path d="M8 17h5"/>'),
  sliders: svg('<line x1="4" x2="4" y1="21" y2="14"/><line x1="4" x2="4" y1="10" y2="3"/><line x1="12" x2="12" y1="21" y2="12"/><line x1="12" x2="12" y1="8" y2="3"/><line x1="20" x2="20" y1="21" y2="16"/><line x1="20" x2="20" y1="12" y2="3"/><line x1="2" x2="6" y1="14" y2="14"/><line x1="10" x2="14" y1="8" y2="8"/><line x1="18" x2="22" y1="16" y2="16"/>'),
  plus: svg('<path d="M5 12h14"/><path d="M12 5v14"/>'),
  minus: svg('<path d="M5 12h14"/>'),
  x: svg('<path d="M18 6 6 18"/><path d="m6 6 12 12"/>'),
  search: svg('<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>'),
  menu: svg('<line x1="4" x2="20" y1="12" y2="12"/><line x1="4" x2="20" y1="6" y2="6"/><line x1="4" x2="20" y1="18" y2="18"/>'),
  back: svg('<path d="m15 18-6-6 6-6"/>'),
  ext: svg('<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>'),
  check: svg('<path d="M20 6 9 17l-5-5"/>'),
  pencil: svg('<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/>'),
  trash: svg('<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>'),
  message: svg('<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>'),
  list: svg('<path d="M3 12h.01"/><path d="M3 18h.01"/><path d="M3 6h.01"/><path d="M8 12h13"/><path d="M8 18h13"/><path d="M8 6h13"/>'),
  rupee: svg('<path d="M6 3h12"/><path d="M6 8h12"/><path d="m6 13 8.5 8"/><path d="M6 13h3"/><path d="M9 13c6.667 0 6.667-10 0-10"/>'),
  undo: svg('<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>'),
  send: svg('<path d="M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z"/><path d="m21.854 2.147-10.94 10.939"/>'),
  clock: svg('<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>'),
  shield: svg('<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>'),
  qr: svg('<rect width="5" height="5" x="3" y="3" rx="1"/><rect width="5" height="5" x="16" y="3" rx="1"/><rect width="5" height="5" x="3" y="16" rx="1"/><path d="M21 16h-3a2 2 0 0 0-2 2v3"/><path d="M21 21v.01"/><path d="M12 7v3a2 2 0 0 1-2 2H7"/><path d="M3 12h.01"/><path d="M12 3h.01"/><path d="M12 16v.01"/><path d="M16 12h1"/><path d="M21 12v.01"/><path d="M12 21v-1"/>'),
  logout: svg('<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" x2="9" y1="12" y2="12"/>'),
  download: svg('<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/>'),
  stamp: svg('<path d="M5 22h14"/><path d="M19.27 13.73A2.5 2.5 0 0 0 17.5 13h-11A2.5 2.5 0 0 0 4 15.5V17a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-1.5c0-.66-.26-1.3-.73-1.77Z"/><path d="M14 13V8.5C14 7 15 7 15 5a3 3 0 0 0-6 0c0 2 1 2 1 3.5V13"/>'),
};

// ---------- signature: the 60-minute clock ----------
const SLA_MS = 60 * 60000;
export function clock(q, big = false) {
  if (q.sentAt) return `<span class="clock done">${I.check}Sent in ${esc(fmtMin(q.minutesToSend))}</span>`;
  if (!isDraft(q)) return '<span class="muted">—</span>';
  const left = new Date(q.createdAt).getTime() + SLA_MS - Date.now();
  const used = SLA_MS - left;
  const frac = Math.max(0, Math.min(1, left / SLA_MS));
  const stage = used >= SLA_MS ? 'overdue' : used >= 55 * 60000 ? 'escalated' : used >= 40 * 60000 ? 'alert' : 'on_track';
  const C = 2 * Math.PI * 8;
  const mins = Math.max(0, Math.round(Math.abs(left) / 60000));
  return `<span class="clock ${stage}${big ? ' lg' : ''}" data-clock="${esc(q.createdAt)}" title="${STAGE[stage]}">
    <svg viewBox="0 0 20 20" aria-hidden="true"><circle class="track" cx="10" cy="10" r="8" fill="none" stroke-width="2"/><circle class="fill" cx="10" cy="10" r="8" fill="none" stroke-width="2" stroke-linecap="round" stroke-dasharray="${C.toFixed(2)}" stroke-dashoffset="${(C * (1 - frac)).toFixed(2)}"/></svg>
    ${left < 0 ? `${mins} min over` : `${mins} min left`}</span>`;
}
export const stageOf = (q) => {
  const used = Date.now() - new Date(q.createdAt).getTime();
  return used >= SLA_MS ? 'overdue' : used >= 55 * 60000 ? 'escalated' : used >= 40 * 60000 ? 'alert' : 'on_track';
};
export function fmtMin(m) {
  if (m == null) return '—';
  if (m < 1) return `${Math.max(1, Math.round(m * 60))} sec`;
  if (m < 120) return `${Math.round(m)} min`;
  return `${(m / 60).toFixed(1)} h`;
}

// ---------- toasts ----------
export function toast(msg, kind = '') {
  const t = document.createElement('div');
  t.className = 'toast' + (kind ? ' ' + kind : '');
  t.textContent = msg;
  $('#toasts').append(t);
  setTimeout(() => t.remove(), kind === 'err' ? 5000 : 2800);
}

// ---------- dialog ----------
// openDialog({ title, body, confirm, danger, onSubmit(formData) -> Promise|void })
export const KEEP_DIALOG_OPEN = Symbol('next dialog step');
export function openDialog({ title, body = '', confirm = 'Confirm', cancel = 'Cancel', danger = false, onSubmit }) {
  const d = $('#dlg');
  d.innerHTML = `<form method="dialog" novalidate>
    <div class="dlg-b"><h2>${esc(title)}</h2>${body}<div class="ferr" data-err hidden></div></div>
    <div class="dlg-f"><button type="button" class="btn" data-cancel>${esc(cancel)}</button><button type="submit" class="${danger ? 'btn danger' : 'primary'}" data-ok>${esc(confirm)}</button></div>
  </form>`;
  const form = d.querySelector('form');
  form.querySelector('[data-cancel]').onclick = () => d.close();
  form.onsubmit = async (e) => {
    e.preventDefault();
    const ok = form.querySelector('[data-ok]');
    const err = form.querySelector('[data-err]');
    err.hidden = true;
    // The form is novalidate for custom styling, so check visible fields here
    // instead of sending an empty or malformed value to the server.
    const invalid = [...form.elements].find(el => el.willValidate && el.getClientRects().length && !el.checkValidity());
    form.querySelectorAll('[aria-invalid="true"]').forEach(el => el.setAttribute('aria-invalid', 'false'));
    if (invalid) {
      const label = invalid.closest('label');
      const name = label?.querySelector('.lbl')?.textContent.trim()
        || [...(label?.childNodes || [])].filter(n => n.nodeType === 3).map(n => n.textContent).join(' ').trim();
      const lower = name && /^[A-Z][a-z]/.test(name) ? name[0].toLowerCase() + name.slice(1) : name;
      err.textContent = invalid.validity.valueMissing && name
        ? `${invalid.tagName === 'SELECT' ? 'Choose' : 'Enter'} ${lower}.` : invalid.validationMessage;
      err.hidden = false;
      invalid.setAttribute('aria-invalid', 'true');
      invalid.focus();
      return;
    }
    ok.disabled = true;
    try {
      const result = await onSubmit?.(new FormData(form), form);
      if (result !== KEEP_DIALOG_OPEN && form.isConnected) d.close();
    }
    catch (ex) { err.textContent = ex.message; err.hidden = false; }
    finally { ok.disabled = false; }
  };
  d.showModal();
  (form.querySelector('input,select,textarea') || form.querySelector('[data-ok]')).focus();
}

// field error helpers
export function setErr(input, msg) {
  input.setAttribute('aria-invalid', msg ? 'true' : 'false');
  let el = input.closest('label')?.querySelector('.ferr');
  if (!el && msg) { el = document.createElement('span'); el.className = 'ferr'; input.closest('label').append(el); }
  if (el) { el.textContent = msg || ''; el.hidden = !msg; }
}
