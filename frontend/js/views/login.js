import { api, $ } from '../ui.js';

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

export async function login(root, onDone) {
  renderForm(root, `<h1>Sign in to Quote Desk</h1><p class="muted">Continue with your approved Google account.</p>
    <div data-google aria-label="Google sign-in"></div>`);
  try {
    const me = await api('/api/team/me', { keepSession: true });
    if (me.email) { root.replaceChildren(); onDone(me); return; }
    const config = await api('/api/team/google/start', { method: 'POST', keepSession: true });
    if (!config.configured) { error(root, 'Google sign-in is not configured yet. Please contact the owner.'); return; }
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
  } catch (ex) { error(root, ex.message); }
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
