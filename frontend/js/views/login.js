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

async function personalPortal(root, account) {
    let records;
    try { records = await api('/api/account/enquiries', { keepSession: true }); }
    catch (ex) {
      if (ex.status === 401) { location.replace('/'); return; }
      renderForm(root, '<h1>Could not load your account</h1><a class="btn" href="/">Try again</a>');
      error(root, ex.message);
      return;
    }
    const actions = q => q.links ? `<div class="actions">
      <a class="btn sm" href="${esc(q.links.view)}">View ${q.invoice ? 'invoice' : 'quote'}</a>
      ${q.status === 'sent' ? `<a class="btn sm" href="${esc(q.links.accept)}">Review and accept</a>` : ''}
      ${q.invoice && q.paid < q.total ? `<a class="btn sm" href="${esc(q.links.pay)}">Pay by UPI</a>` : ''}</div>` : '';
    renderForm(root, `<h1>Your account</h1><p class="muted">Signed in as ${esc(account.email)}</p>
      <div class="actions">
      <button class="btn" data-out>Sign out</button></div>
      <h2>My enquiries</h2>${records.length ? records.map(q => `<section class="card"><b>${esc(q.invoice || q.number)}</b> · ${esc(q.status.replaceAll('_', ' '))}
      <p>${q.invoice ? `Total ${inr(q.total)} · Paid ${inr(q.paid)} · Pending ${inr(q.total - q.paid)}` : q.links ? `Quotation ${inr(q.total)}` : 'Waiting for review'}</p>${actions(q)}</section>`).join('')
      : '<p class="muted">No enquiries from this account yet. Earlier documents still open from their email links.</p>'}
      <h2>Request a quotation</h2><form class="fields" data-enquiry>
      <label class="f">Your name<input class="in" name="name" maxlength="80" autocomplete="name" required></label>
      <label class="f">Company (optional)<input class="in" name="company" maxlength="120" autocomplete="organization"></label>
      <label class="f">What do you need?<textarea class="in" name="text" minlength="10" maxlength="6000" required></textarea></label>
      <button class="primary block" type="submit">Send enquiry</button></form>`);
    $('[data-out]', root).onclick = async () => {
      try { await api('/api/team/logout', { method: 'POST' }); location.replace('/'); } catch (ex) { error(root, ex.message); }
    };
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

function guestEntry(root, note = 'Continue as a guest to request a quotation.') {
  renderForm(root, `<h1>Quote Desk</h1><p class="muted">${esc(note)}</p>
    <a class="primary block lg" href="/enquiry.html">Sign in</a>`);
}

export async function login(root, onDone) {
  // Public entry is a link, not a credential. Only a server-verified session opens private views.
  const privateEntry = new URLSearchParams(globalThis.location?.search || '').get('access') === 'account';
  if (privateEntry) {
    renderForm(root, `<h1>Account sign in</h1><p class="muted">Verify your Google account to open your workspace.</p>
      <div data-google aria-label="Google sign-in"></div>`);
  } else {
    guestEntry(root);
  }
  try {
    const me = await api('/api/team/me', { keepSession: true });
    if (me.email && me.workspace === 'personal') return await personalPortal(root, me);
    if (me.email && me.workspace === 'team') { root.replaceChildren(); onDone(me); return; }
    if (!privateEntry) return;
    const config = await api('/api/team/google/start', { method: 'POST', keepSession: true });
    if (!config.configured) {
      guestEntry(root, 'Private account access is unavailable. You can still continue as a guest.');
      return;
    }
    const sdk = await googleButtonSdk();
    sdk.initialize({ client_id: config.clientId, nonce: config.nonce, ux_mode: 'popup', auto_select: false,
      callback: async result => {
        try {
          await api('/api/team/google/verify', { method: 'POST', keepSession: true, body: { credential: result.credential } });
          // Drop the identity-provider SDK before rendering private workspace data.
          location.replace('/');
        } catch (ex) { error(root, ex.message); }
      },
    });
    sdk.renderButton($('[data-google]', root), { type: 'standard', theme: 'outline', size: 'large', text: 'continue_with' });
  } catch (ex) { if (privateEntry) error(root, ex.message); }
}

export function adminLogin(root, onDone) {
  let ticket;
  const shell = inner => renderForm(root, inner);
  const err = msg => error(root, msg);
  function step1() {
    shell(`<h1>Admin sign in</h1><p class="muted">Enter the separate administrator credentials to manage payments and settings.</p>
      <form data-f1 novalidate class="fields">
        <label class="f"><span class="lbl">Admin email</span><input class="in" name="email" type="email" autocomplete="username" required></label>
        <label class="f"><span class="lbl">Admin password</span><input class="in" name="password" type="password" autocomplete="current-password" required></label>
        <button class="primary block lg" type="submit">Continue to admin verification</button>
        <button class="ghostbtn block" type="button" data-account>Back to overview</button>
      </form>`);
    const f = $('[data-f1]', root);
    $('[data-account]', root).onclick = () => { location.hash = 'overview'; };
    f.email.focus();
    f.onsubmit = async (e) => {
      e.preventDefault(); err('');
      const btn = f.querySelector('button'); btn.disabled = true;
      try {
        const r = await api('/api/auth/login', { method: 'POST', body: { email: f.email.value, password: f.password.value } });
        ticket = r.ticket;
        step2(r);
      } catch (ex) { err(ex.message); btn.disabled = false; }
    };
  }

  function step2(r) {
    const enroll = r.step === 'enroll';
    shell(`<h1>${enroll ? 'Turn on two-factor sign in' : 'Enter your code'}</h1>
      ${enroll ? `<p class="muted">Open <b>Microsoft Authenticator</b> or <b>Google Authenticator</b> on your phone, tap <b>+</b> → add account → scan this QR code. You do this only once.</p>
        <div class="login-qr">${r.qr}</div>`
        : '<p class="muted">Open your authenticator app and type the 6-digit code shown for Quote Desk.</p>'}
      <form data-f2 novalidate class="fields">
        <label class="f"><span class="lbl">6-digit code</span><input class="in mono" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" required style="font-size:20px;letter-spacing:.3em"></label>
        <button class="primary block lg" type="submit">${enroll ? 'Confirm and sign in' : 'Sign in'}</button>
        <button class="ghostbtn block" type="button" data-back>Back</button>
      </form>`);
    const f = $('[data-f2]', root);
    f.code.focus();
    $('[data-back]', root).onclick = () => step1();
    f.onsubmit = async (e) => {
      e.preventDefault(); err('');
      const btn = f.querySelector('button[type=submit]'); btn.disabled = true;
      try {
        await api('/api/auth/verify', { method: 'POST', body: { ticket, code: f.code.value.trim() } });
        root.innerHTML = '';
        onDone();
      } catch (ex) {
        err(ex.message); btn.disabled = false; f.code.select();
        if (/timed out/i.test(ex.message)) setTimeout(() => step1(), 1500);
      }
    };
  }

  step1();
}
