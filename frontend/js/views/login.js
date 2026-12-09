import { api, $, esc, inr } from '../ui.js';

function renderForm(root, inner) {
  root.innerHTML = `<div class="login"><div class="login-card"><div class="brand" style="margin-bottom:20px">Quote Desk</div>
    ${inner}<p class="ferr" role="alert" data-err hidden></p></div></div>`;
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

function guestEntry(root, note = 'Open the Quote Desk dashboard.') {
  renderForm(root, `<h1>Quote Desk</h1><p class="muted">${esc(note)}</p>
    <a class="primary block lg" href="/?view=dashboard#overview">Sign in</a>`);
}

export async function login(root, onDone) {
  // Public entry is a link, not a credential. Only a server-verified session opens private views.
  const params = new URLSearchParams(globalThis.location?.search || '');
  const privateEntry = params.get('access') === 'account';
  const guestDashboard = !privateEntry && params.get('view') === 'dashboard';
  if (privateEntry) {
    renderForm(root, `<h1>Account sign in</h1><p class="muted">Verify your Google account to open your workspace.</p>
      <div data-google aria-label="Google sign-in"></div>`);
  } else {
    guestEntry(root);
  }
  try {
    const me = await api('/api/team/me', { keepSession: true });
    if (me.email && ['team', 'personal'].includes(me.workspace)) { root.replaceChildren(); onDone(me); return; }
    if (guestDashboard) { root.replaceChildren(); onDone({ workspace: 'guest', admin: false }); return; }
    if (!privateEntry) return;
    const configured = await showGoogleButton(root, '/');
    if (!configured) guestEntry(root, 'Private account access is unavailable. You can still open the dashboard.');
  } catch (ex) {
    if (privateEntry) error(root, ex.message);
    else if (guestDashboard) { root.replaceChildren(); onDone({ workspace: 'guest', admin: false }); }
  }
}

// The same verified Google flow can return to a specific application tab. The
// destinations are fixed by the app, never taken from a URL parameter.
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
  const target = $('[data-google]', root);
  if (target) sdk.renderButton(target, { type: 'standard', theme: 'outline', size: 'large', text: 'continue_with' });
  return true;
}

function adminCard(root, content) {
  root.innerHTML = `<header class="head"><div><h1>Admin</h1></div></header>
    <section class="card admin-access" aria-label="Administrator access">
      ${content}<p class="ferr" role="alert" data-err hidden></p>
    </section>`;
}

// The Admin tab alone presents these fields. A standalone admin uses the same
// administrator password and authenticator, without becoming a Google team member.
export function adminLogin(root, onDone, { direct = false } = {}) {
  const authPath = direct ? '/api/auth/direct' : '/api/auth';
  let ticket;
  const shell = inner => adminCard(root, inner);
  const err = msg => error(root, msg);
  function step1() {
    shell(`<p class="admin-step">Step 1 of 2</p><h2>Administrator sign-in</h2><p class="muted">Enter your admin email and password to manage payments and settings.</p>
      <form data-f1 class="fields">
        <label class="f"><span class="lbl">Admin email</span><input class="in" name="email" type="email" autocomplete="username" required></label>
        <label class="f"><span class="lbl">Admin password</span><input class="in" name="password" type="password" autocomplete="current-password" required></label>
        <div class="admin-form-actions"><button class="primary" type="submit">Continue</button>
          <button class="ghostbtn" type="button" data-account>Cancel</button></div>
      </form>`);
    const f = $('[data-f1]', root);
    $('[data-account]', root).onclick = () => { location.hash = 'overview'; };
    f.email.focus();
    f.onsubmit = async (e) => {
      e.preventDefault(); err('');
      const btn = f.querySelector('button'); btn.disabled = true;
      try {
        const r = await api(`${authPath}/login`, { method: 'POST', body: { email: f.email.value, password: f.password.value } });
        ticket = r.ticket;
        step2(r);
      } catch (ex) { err(ex.message); btn.disabled = false; }
    };
  }

  function step2(r) {
    const enroll = r.step === 'enroll';
    shell(`<p class="admin-step">Step 2 of 2</p><h2>${enroll ? 'Set up your authenticator' : 'Enter your authenticator code'}</h2>
      ${enroll ? `<p class="muted">Open <b>Microsoft Authenticator</b> or <b>Google Authenticator</b> on your phone, tap <b>+</b> → add account → scan this QR code. You do this only once.</p>
        <div class="login-qr">${r.qr}</div>`
        : '<p class="muted">Open your authenticator app and type the 6-digit code shown for Quote Desk.</p>'}
      <form data-f2 class="fields">
        <label class="f"><span class="lbl">6-digit code</span><input class="in mono" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" required style="font-size:20px;letter-spacing:.3em"></label>
        <div class="admin-form-actions"><button class="primary" type="submit">${enroll ? 'Confirm and sign in' : 'Unlock Admin'}</button>
          <button class="ghostbtn" type="button" data-back>Back</button></div>
      </form>
      ${enroll ? '' : `<div class="admin-replacement"><button class="btn" type="button" data-replace>Set up a new authenticator QR</button>
        <p class="help">Changing phones? You will need your current code first.</p></div>`}`);
    const f = $('[data-f2]', root);
    f.code.focus();
    $('[data-back]', root).onclick = () => step1();
    if (!enroll) $('[data-replace]', root).onclick = () => replaceFactor(r);

    f.onsubmit = async (e) => {
      e.preventDefault(); err('');
      const btn = f.querySelector('button[type=submit]'); btn.disabled = true;
      try {
        await api(`${authPath}/verify`, { method: 'POST', body: { ticket, code: f.code.value.trim() } });
        root.innerHTML = '';
        onDone();
      } catch (ex) {
        err(ex.message); btn.disabled = false; f.code.select();
        if (/timed out/i.test(ex.message)) setTimeout(() => step1(), 1500);
      }
    };
  }

  // The replacement QR is fetched only after the existing factor has established an
  // admin session AND the rotation endpoint has checked the password and current code.
  function replaceFactor(originalStep) {
    let verified = false;
    shell(`<h2>Set up a new authenticator</h2><p class="muted">Verify your current authenticator first. Keep its entry until the new QR has been confirmed.</p>
      <form class="fields" data-rotation-auth>
        <label class="f"><span class="lbl">Current authenticator code</span><input class="in mono" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" required></label>
        <label class="f"><span class="lbl">Confirm admin password</span><input class="in" name="current" type="password" autocomplete="current-password" required></label>
        <div class="admin-form-actions"><button class="primary" type="submit">Verify and show new QR</button>
        <button class="ghostbtn" type="button" data-rotation-back>Back</button></div>
      </form>`);
    const form = $('[data-rotation-auth]', root);
    const submit = form.querySelector('button[type=submit]');
    const back = $('[data-rotation-back]', root);
    back.onclick = () => verified ? onDone() : step2(originalStep);
    form.code.focus();
    form.onsubmit = async event => {
      event.preventDefault();
      if (submit.disabled) return;
      err(''); submit.disabled = true; back.disabled = true;
      const code = form.code.value.trim();
      try {
        if (!verified) {
          await api(`${authPath}/verify`, { method: 'POST', body: { ticket, code } });
          verified = true;
          ticket = null;
        }
        const result = await api('/api/admin/2fa/start', { method: 'POST', keepSession: true, body: { current: form.current.value, code } });
        form.current.value = ''; form.code.value = '';
        if (root.isConnected !== false) scanReplacement(result.qr);
      } catch (ex) {
        if (root.isConnected === false) return;
        if (ex.status === 401 && (verified || /timed out/i.test(ex.message))) {
          step1(); err('Sign in again to continue.'); return;
        }
        err(ex.message); submit.disabled = false; back.disabled = false;
      }
    };
  }

  function scanReplacement(qr) {
    shell(`<h2>Scan your new QR</h2><p class="muted">Scan with Google or Microsoft Authenticator. Enter the code from the <b>new entry</b> within five minutes. Your current entry stays active until you confirm.</p>
      <div class="login-qr" aria-label="New authenticator setup QR">${qr}</div>
      <form class="fields" data-rotation-confirm>
        <label class="f"><span class="lbl">Code from new authenticator</span><input class="in mono" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" required></label>
        <div class="admin-form-actions"><button class="primary" type="submit">Confirm replacement</button>
          <button class="ghostbtn" type="button" data-keep-current>Keep current authenticator</button></div>
      </form>`);
    const form = $('[data-rotation-confirm]', root);
    const submit = form.querySelector('button[type=submit]');
    const cancel = $('[data-keep-current]', root);
    cancel.onclick = () => { root.replaceChildren(); onDone(); };
    form.code.focus();
    form.onsubmit = async event => {
      event.preventDefault();
      if (submit.disabled) return;
      err(''); submit.disabled = true; cancel.disabled = true;
      try {
        await api('/api/admin/2fa/confirm', { method: 'POST', keepSession: true, body: { code: form.code.value.trim() } });
        if (root.isConnected === false) return;
        shell(`<h2>New authenticator is active</h2><p class="muted">The old authenticator no longer works. All admin sessions have been signed out. Use the next code from your new authenticator to sign in.</p>
          <button class="primary" type="button" data-sign-in-again>Sign in again</button>`);
        $('[data-sign-in-again]', root).onclick = step1;
      } catch (ex) {
        if (ex.status === 401) { step1(); err('Sign in again to continue.'); return; }
        err(ex.message); submit.disabled = false; cancel.disabled = false;
      }
    };
  }

  step1();
}
