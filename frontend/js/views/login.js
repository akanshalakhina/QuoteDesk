// Sign-in: email + password, then the 6-digit code from an authenticator app (Microsoft or Google Authenticator).
// The first sign-in shows a QR code to add the account to the app.
import { api, esc, inr, $ } from '../ui.js';

export function login(root, onDone) {
  let ticket = null;

  const shell = (inner) => {
    root.innerHTML = `<div class="login"><div class="login-card">
      <div class="brand" style="padding:0;margin-bottom:20px"><svg class="mark" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="8.25" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M10 10V4.5A5.5 5.5 0 0 1 15.5 10Z" fill="currentColor"/></svg><span>Quote Desk</span></div>
      ${inner}<div class="ferr" data-err hidden></div></div></div>`;
  };
  const err = (m) => { const e = $('[data-err]', root); e.textContent = m; e.hidden = !m; };

  let account;
  async function status() {
    return api('/api/account/me', { keepSession: true });
  }
  function welcome(configured) {
    const messages = {
      retry: 'Sign-in could not be completed. Please try again.',
      verify: 'Verify your email using the message in your inbox, then sign in again.',
      unavailable: 'Account sign-in is not configured yet.',
    };
    const note = messages[new URLSearchParams(location.search).get('signin')];
    const option = (method, label, cls) => `<a class="${cls} block lg" href="/api/account/start?method=${method}">${label}</a>`;
    const demo = `<a class="${configured ? 'btn' : 'primary'} block lg" href="/demo.html">Open prototype without signing in</a>`;
    shell(`<h1>${configured ? 'Sign in to Quote Desk' : 'Try Quote Desk'}</h1>
      <p class="muted">${configured ? 'Request a quote and follow your invoices.' : 'Explore sample quotes and payments without an account.'}</p>
      ${configured && note ? `<p class="notice">${esc(note)}</p>` : ''}
      <div class="fields">${configured ? `${option('google', 'Continue with Google', 'primary')}
      ${option('email', 'Sign in with email and password', 'btn')}
      ${option('signup', 'Create an account', 'ghostbtn')}` : ''}${demo}</div>
      <div class="fields" style="margin-top:16px"><a class="btn block" href="/enquiry.html">Request a quote as a guest</a>
      <button type="button" class="ghostbtn block" data-direct-admin>Admin sign in</button></div>`);
    $('[data-direct-admin]', root).onclick = () => step1();
  }
  async function portal() {
    let records;
    try { records = await api('/api/account/enquiries', { keepSession: true }); }
    catch (ex) {
      if (ex.status === 401) return welcome(true);
      shell('<h1>Could not load your account</h1><a class="btn" href="/">Try again</a>');
      err(ex.message);
      return;
    }
    const actions = q => q.links ? `<div class="actions">
      <a class="btn sm" href="${esc(q.links.view)}">View ${q.invoice ? 'invoice' : 'quote'}</a>
      ${q.status === 'sent' ? `<a class="btn sm" href="${esc(q.links.accept)}">Review and accept</a>` : ''}
      ${q.invoice && q.paid < q.total ? `<a class="btn sm" href="${esc(q.links.pay)}">Pay by UPI</a>` : ''}</div>` : '';
    shell(`<h1>Your account</h1><p class="muted">Signed in as ${esc(account.email)}</p>
      <div class="actions">${account.canOpenAdmin ? '<button class="primary" data-admin>Open admin dashboard</button>' : ''}
      <button class="btn" data-out>Sign out</button></div>
      <h2>My enquiries</h2>${records.length ? records.map(q => `<section class="card"><b>${esc(q.invoice || q.number)}</b> · ${esc(q.status.replaceAll('_', ' '))}
      <p>${q.invoice ? `Total ${inr(q.total)} · Paid ${inr(q.paid)} · Pending ${inr(q.total - q.paid)}` : q.links ? `Quotation ${inr(q.total)}` : 'Waiting for review'}</p>${actions(q)}</section>`).join('')
      : '<p class="muted">No enquiries from this account yet. Earlier documents still open from their email links.</p>'}
      <h2>Request a quotation</h2><form class="fields" data-enquiry>
      <label class="f">Your name<input class="in" name="name" maxlength="80" autocomplete="name" required></label>
      <label class="f">Company (optional)<input class="in" name="company" maxlength="120" autocomplete="organization"></label>
      <label class="f">What do you need?<textarea class="in" name="text" minlength="10" maxlength="6000" required></textarea></label>
      <button class="primary block" type="submit">Send enquiry</button></form>`);
    $('[data-admin]', root)?.addEventListener('click', () => step1());
    $('[data-out]', root).onclick = async () => {
      try { await api('/api/account/logout', { method: 'POST' }); location.replace('/'); } catch (ex) { err(ex.message); }
    };
    const form = $('[data-enquiry]', root);
    form.onsubmit = async e => {
      e.preventDefault();
      const btn = form.querySelector('button'); btn.disabled = true;
      try {
        await api('/api/account/enquiries', { method: 'POST', keepSession: true, body: Object.fromEntries(new FormData(form)) });
        await portal();
      } catch (ex) { err(ex.message); btn.disabled = false; }
    };
  }

  function step1(configured = true) {
    shell(`<h1>Admin sign in</h1><p class="muted">Only the admin can open the dashboard, change payment details or delete data.</p>
      ${configured ? '' : '<div class="notice" style="margin-bottom:12px">Admin login is not set up yet. Add <b>ADMIN_EMAIL</b> and <b>ADMIN_PASSWORD</b> in Vercel → Settings → Environment Variables, then redeploy.</div>'}
      <form data-f1 novalidate class="fields">
        <label class="f"><span class="lbl">Admin email</span><input class="in" name="email" type="email" autocomplete="username" required></label>
        <label class="f"><span class="lbl">Admin password</span><input class="in" name="password" type="password" autocomplete="current-password" required></label>
        <button class="primary block lg" type="submit">Continue to admin verification</button>
        <button class="ghostbtn block" type="button" data-account>${account?.signedIn ? 'Back to my account' : 'Back'}</button>
      </form>`);
    const f = $('[data-f1]', root);
    $('[data-account]', root).onclick = () => account?.signedIn ? portal() : welcome(account?.configured);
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

  return status().then(me => {
    account = me;
    if (me.adminOpen) { root.innerHTML = ''; onDone(); return; }
    if (!me.signedIn) return welcome(me.configured);
    return portal();
  }).catch(() => {
    shell('<h1>Unable to connect</h1><p class="muted">Account status could not be checked.</p><a class="btn" href="/">Try again</a> <a class="btn" href="/demo.html">Open prototype</a>');
  });
}
