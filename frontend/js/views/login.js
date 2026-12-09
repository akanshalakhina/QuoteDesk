import { api, $ } from '../ui.js';

function renderForm(root, inner) {
  root.innerHTML = `<div class="login"><div class="login-card"><div class="brand" style="margin-bottom:20px">Quote Desk</div>
    ${inner}<p class="ferr" role="alert" data-err hidden></p></div></div>`;
}
function error(root, message) {
  const el = $('[data-err]', root);
  if (el) { el.textContent = message; el.hidden = !message; }
}

export async function login(root, onDone) {
  const finish = status => { root.replaceChildren(); onDone(status); };
  try {
    const me = await api('/api/team/me', { keepSession: true });
    if (me.email) { finish(me); return; }
  } catch { /* display the form; report connection errors on submit */ }
  renderForm(root, `<h1>Sign in to Quote Desk</h1><p class="muted">Sign in to your team's workspace.</p>
    <form class="fields" data-team>
      <label class="f"><span class="lbl">Email</span><input class="in" name="email" type="email" autocomplete="username" required></label>
      <label class="f"><span class="lbl">Password</span><input class="in" name="password" type="password" autocomplete="current-password" required></label>
      <button class="primary block lg" type="submit">Sign in</button>
    </form>`);
  const form = $('[data-team]', root);
  form.email.focus();
  form.onsubmit = async e => {
    e.preventDefault();
    error(root, '');
    const btn = form.querySelector('button'); btn.disabled = true;
    try { finish(await api('/api/team/login', { method: 'POST', keepSession: true, body: { email: form.email.value, password: form.password.value } })); }
    catch (ex) { error(root, ex.message); btn.disabled = false; }
  };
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
