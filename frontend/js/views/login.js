import { api, $, esc, inr } from '../ui.js';

function renderForm(root, inner) {
  root.innerHTML = `<div class="login"><div class="login-layout"><aside class="entry-story" aria-label="About QuoteDesk"><span class="brand"><img class="mark mark-lg" src="/logo.svg" alt="" width="32" height="32">QuoteDesk</span>
      <div><p class="eyebrow">Quotations &amp; billing</p><h2>From enquiry<br>to final payment.</h2><p>Keep your scope, pricing and payment milestones together.</p></div>
      <ol class="entry-steps"><li>Quotation</li><li>Invoice</li><li>Payment</li></ol></aside>
      <div class="login-card"><p class="eyebrow">Your workspace</p>
    ${inner}<p class="ferr" role="alert" data-err hidden></p></div></div></div>`;
}
function error(root, message) {
  const el = $('[data-err]', root);
  if (el) { el.textContent = message; el.hidden = !message; }
}

async function googleButtonSdk() {
  if (window.google?.accounts?.id) return window.google.accounts.id;
  await new Promise((ok, fail) => {
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.onload = ok;
    script.onerror = () => fail(new Error('Google sign-in could not load. Please refresh.'));
    document.head.appendChild(script);
  });
  return window.google.accounts.id;
}

export async function personalPortal(root, account, page = 'quotes') {
    let records;
    try { records = await api('/api/account/enquiries', { keepSession: true }); }
    catch (ex) {
      if (ex.status === 401) { location.replace('/'); return; }
      renderForm(root, '<h1>Could not load your account</h1><a class="btn" href="/">Try again</a>');
      error(root, ex.message);
      return;
    }
    if (page === 'overview' || page === 'history') {
      const invoices = records.filter(q => q.invoice);
      const total = invoices.reduce((sum, q) => sum + q.total, 0);
      const paid = invoices.reduce((sum, q) => sum + q.paid, 0);
      const metrics = [['My enquiries', records.length], ['My invoices', invoices.length], ['Received', inr(paid)], ['Pending', inr(total - paid)]];
      const rows = records.slice().sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).map(q =>
        `<div class="qrow"><span>${esc(q.invoice || q.number)} · ${esc(q.status.replaceAll('_', ' '))}</span><span class="muted">${esc(new Date(q.at).toLocaleDateString('en-IN'))}</span></div>`).join('');
      root.innerHTML = `<div class="head"><div><h1>${page === 'overview' ? 'Overview' : 'History'}</h1><p>Your workspace · ${esc(account.email)}</p></div><a class="btn" href="#quotes">My quotes</a></div>
        ${page === 'overview' ? `<section class="stats">${metrics.map(([k, v]) => `<div class="stat"><span class="k">${esc(k)}</span><span class="v">${esc(v)}</span></div>`).join('')}</section>` : ''}
        <section class="card"><h2>My enquiries</h2>${rows || '<p class="muted">No enquiries yet. Open My quotes to request a quotation.</p>'}</section>`;
      return;
    }
    const actions = q => q.links ? `<div class="actions">
      <a class="btn sm" href="${esc(q.links.view)}">View ${q.invoice ? 'invoice' : 'quote'}</a>
      ${q.status === 'sent' ? `<a class="btn sm" href="${esc(q.links.accept)}">Review and accept</a>` : ''}
      ${q.invoice && q.paid < q.total ? `<a class="btn sm" href="${esc(q.links.pay)}">Pay by UPI</a>` : ''}</div>` : '';
    root.innerHTML = `<div class="head"><div><h1>Quotes</h1><p>Your workspace · ${esc(account.email)}</p></div></div><section class="card">
      <h2>My enquiries</h2>${records.length ? records.map(q => `<section class="card"><b>${esc(q.invoice || q.number)}</b> · ${esc(q.status.replaceAll('_', ' '))}
      <p>${q.invoice ? `Total ${inr(q.total)} · Paid ${inr(q.paid)} · Pending ${inr(q.total - q.paid)}` : q.links ? `Quotation ${inr(q.total)}` : 'Waiting for review'}</p>${actions(q)}</section>`).join('')
      : '<p class="muted">No enquiries from this account yet. Earlier documents still open from their email links.</p>'}
      <h2>Request a quotation</h2><form class="fields" data-enquiry>
      <label class="f">Your name<input class="in" name="name" maxlength="80" autocomplete="name" required></label>
      <label class="f">Company (optional)<input class="in" name="company" maxlength="120" autocomplete="organization"></label>
      <label class="f">What do you need?<textarea class="in" name="text" minlength="10" maxlength="6000" required></textarea></label>
      <button class="primary block" type="submit">Send enquiry</button></form><p class="ferr" role="alert" data-err hidden></p></section>`;
    const form = $('[data-enquiry]', root);
    form.onsubmit = async e => {
      e.preventDefault();
      const btn = form.querySelector('button'); btn.disabled = true;
      try {
        await api('/api/account/enquiries', { method: 'POST', keepSession: true, body: Object.fromEntries(new FormData(form)) });
        await personalPortal(root, account);
      } catch (ex) { error(root, ex.message); btn.disabled = false; }
    };
  }

// Welcome: one Sign in button. With Google configured it is Google's own button: a first sign-in
// creates the account, later ones log straight in. Without Google (not configured or unreachable)
// the same Sign in opens the administrator sign-in, so the owner is never locked out.
// Nothing here grants access by itself: the server issues every session after verifying it.
function welcome(root) {
  renderForm(root, `<h1>Sign in to QuoteDesk</h1><p class="muted" data-signin-note>New here? Your account is created the first time you sign in.</p>
    <div class="google-slot" data-google-area><div data-google aria-label="Sign in with Google"></div></div>
    <a class="primary block lg" data-signin-fallback href="/?view=dashboard#admin" hidden>Sign in</a>`);
}

export async function login(root, onDone) {
  const params = new URLSearchParams(globalThis.location?.search || '');
  const guestDashboard = params.get('access') !== 'account' && params.get('view') === 'dashboard';
  if (!guestDashboard) welcome(root);
  let me = null;
  try { me = await api('/api/team/me', { keepSession: true }); } catch { /* the welcome screen stays usable */ }
  if (me?.email && ['team', 'personal'].includes(me.workspace)) { root.replaceChildren(); onDone(me); return; }
  if (guestDashboard) { root.replaceChildren(); onDone({ workspace: 'guest', admin: false }); return; }
  let google = false;
  try { google = await showGoogleButton(root, '/'); } catch { google = false; } // blocked network, for example
  if (!google) {
    const part = selector => root.querySelector?.(selector);
    const area = part('[data-google-area]'), fallback = part('[data-signin-fallback]'), note = part('[data-signin-note]');
    if (area) area.hidden = true;
    if (fallback) fallback.hidden = false;
    if (note) note.textContent = 'Open your quotations, invoices and payments.';
  }
}

// Renders the official Google button when this deployment has Google sign-in configured.
// The destination is fixed by the app, never taken from a URL parameter.
async function showGoogleButton(root, destination) {
  const config = await api('/api/team/google/start', { method: 'POST', keepSession: true });
  if (!config.configured) return false;
  const sdk = await googleButtonSdk();
  if (root.isConnected === false) return true;
  sdk.initialize({ client_id: config.clientId, nonce: config.nonce, ux_mode: 'popup', auto_select: false,
    callback: async result => {
      try {
        await api('/api/team/google/verify', { method: 'POST', keepSession: true, body: { credential: result.credential } });
        if (root.isConnected === false) location.reload();
        else location.replace(destination);
      } catch (ex) { error(root, ex.message); }
    },
  });
  const area = $('[data-google-area]', root);
  if (area) area.hidden = false; // visible before rendering, so Google can size the button
  const target = $('[data-google]', root);
  if (target) {
    const width = Math.min(400, Math.max(240, Math.floor(target.clientWidth || 320)));
    sdk.renderButton(target, { type: 'standard', theme: 'outline', size: 'large', text: 'signin_with', shape: 'rectangular', logo_alignment: 'center', width });
  }
  return true;
}

function adminCard(root, content) {
  root.innerHTML = `<header class="head"><div><h1>Admin</h1></div></header>
    <section class="card admin-access" aria-label="Administrator access">
      ${content}<p class="ferr" role="alert" data-err hidden></p>
    </section>`;
}

// The server issues a session only after checking the administrator email and password.
export function adminLogin(root, onDone, { direct = false } = {}) {
  const base = direct ? '/api/auth/direct' : '/api/auth';
  const path = `${base}/login`;
  function emailStep(ticket) {
    adminCard(root, `<h2>Check your admin inbox</h2><p class="muted">Enter the six-digit code sent to the registered admin email. It expires in five minutes.</p>
      <form class="fields" data-email-otp>
        <label class="f"><span class="lbl">Email code</span><input class="in mono" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required></label>
        <div class="admin-form-actions"><button class="primary" type="submit">Verify and sign in</button>
          <button class="ghostbtn" type="button" data-restart>Back to sign-in</button></div>
        <p class="help">No email? Check spam. After one minute, sign in again to request a new code. Only the latest code works.</p>
      </form>`);
    const form = $('[data-email-otp]', root);
    const submit = form.querySelector('button[type=submit]');
    const restart = $('[data-restart]', root);
    restart.onclick = () => adminLogin(root, onDone, { direct });
    form.code.focus();
    form.onsubmit = async event => {
      event.preventDefault();
      if (submit.disabled) return;
      submit.disabled = true; restart.disabled = true; error(root, '');
      try {
        const result = await api(`${base}/email-otp`, { method: 'POST', body: { ticket, code: form.code.value.trim() } });
        if (result.ok !== true) throw new Error('Sign-in could not be verified.');
        form.code.value = ''; root.innerHTML = ''; onDone();
      } catch (ex) {
        error(root, ex.message); submit.disabled = false; restart.disabled = false; form.code.select();
      }
    };
  }
  adminCard(root, `<h2>Administrator sign-in</h2><p class="muted">Sign in to manage payments and settings.</p>
    <form data-f1 class="fields">
      <label class="f"><span class="lbl">Admin email</span><input class="in" name="email" type="email" autocomplete="username" required></label>
      <label class="f"><span class="lbl">Admin password</span><input class="in" name="password" type="password" autocomplete="current-password" required></label>
      <div class="admin-form-actions"><button class="primary" type="submit">Sign in</button>
        <button class="ghostbtn" type="button" data-account>Cancel</button></div>
    </form>`);
  const f = $('[data-f1]', root);
  $('[data-account]', root).onclick = () => { location.hash = 'overview'; };
  f.email.focus();
  f.onsubmit = async event => {
    event.preventDefault(); error(root, '');
    const submit = f.querySelector('button');
    if (submit.disabled) return;
    submit.disabled = true;
    try {
      const result = await api(path, { method: 'POST', body: { email: f.email.value, password: f.password.value } });
      if (result.step === 'email-otp' && result.ticket) {
        f.password.value = '';
        if (root.isConnected !== false) emailStep(result.ticket);
        return;
      }
      if (result.ok !== true) throw new Error('Sign-in was not completed. Refresh and try again.');
      f.password.value = ''; root.innerHTML = ''; onDone();
    } catch (ex) { error(root, ex.message); submit.disabled = false; }
  };
}
