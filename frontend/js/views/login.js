// Sign-in: email + password, then the 6-digit code from an authenticator app (Microsoft or Google Authenticator).
// The first sign-in shows a QR code to add the account to the app.
import { api, esc, $ } from '../ui.js';

export function login(root, onDone) {
  let ticket = null;

  const shell = (inner) => {
    root.innerHTML = `<div class="login"><div class="login-card">
      <div class="brand" style="padding:0;margin-bottom:20px"><svg class="mark" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="8.25" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M10 10V4.5A5.5 5.5 0 0 1 15.5 10Z" fill="currentColor"/></svg><span>Quote Desk</span></div>
      ${inner}<div class="ferr" data-err hidden></div></div></div>`;
  };
  const err = (m) => { const e = $('[data-err]', root); e.textContent = m; e.hidden = !m; };

  async function check() {
    const me = await fetch('/api/auth/me', { credentials: 'same-origin' }).then((r) => r.json()).catch(() => ({}));
    return me;
  }

  function step1(configured = true) {
    shell(`<h1>Admin sign in</h1><p class="muted">Only the admin can open the dashboard, change payment details or delete data.</p>
      ${configured ? '' : '<div class="notice" style="margin-bottom:12px">Admin login is not set up yet. Add <b>ADMIN_EMAIL</b> and <b>ADMIN_PASSWORD</b> in Vercel → Settings → Environment Variables, then redeploy.</div>'}
      <form data-f1 novalidate class="fields">
        <label class="f"><span class="lbl">Email</span><input class="in" name="email" type="email" autocomplete="username" required></label>
        <label class="f"><span class="lbl">Password</span><input class="in" name="password" type="password" autocomplete="current-password" required></label>
        <button class="primary block lg" type="submit">Continue</button>
      </form>`);
    const f = $('[data-f1]', root);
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
        <div class="login-qr">${r.qr}</div>
        <details class="muted" style="font-size:12px;margin-bottom:12px"><summary>Cannot scan? Type this key instead</summary><code class="mono" style="word-break:break-all">${esc(r.secret)}</code></details>`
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

  return check().then((me) => { if (me.email) { root.innerHTML = ''; onDone(); } else step1(me.configured !== false); });
}
