import { api, $, esc, inr, setWorkspaceContext } from '../ui.js';
import { personalOverview } from './overview.js';

function renderForm(root, inner) {
  root.innerHTML = `<main class="login"><div class="login-card">
    ${inner}<p class="ferr" role="alert" data-err hidden></p></div></main>`;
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
    const portal = { keepSession: true, portalView: account.portalView };
    try { records = await api('/api/account/enquiries', portal); }
    catch (ex) {
      if (ex.status === 401) { location.replace('/'); return; }
      if (page === 'overview') throw ex;
      renderForm(root, '<h1>Could not load your account</h1><a class="btn" href="/">Try again</a>');
      error(root, ex.message);
      return;
    }
    if (page === 'overview') return personalOverview(root, account, records);
    const visibleStatus = q => q.confirmed ? 'Scope confirmed' : q.estimate ? 'Review estimate' : q.status.replaceAll('_', ' ');
    if (page === 'history') {
      const rows = records.slice().sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).map(q =>
        `<div class="qrow"><span>${esc(q.invoice || q.number)} · ${esc(visibleStatus(q))}</span><span class="muted">${esc(new Date(q.at).toLocaleDateString('en-IN'))}</span></div>`).join('');
      root.innerHTML = `<div class="head"><div><h1>History</h1><p>Your workspace · ${esc(account.email)}</p></div><a class="btn" href="#quotes">My quotes</a></div>
        <section class="card"><h2>My documents</h2>${rows || '<p class="muted">No documents linked to this account yet.</p>'}</section>`;
      return;
    }
    const link = (href, page, label) => {
      try {
        const url = new URL(href, location.origin);
        const match = /^\/api\/public\/(doc|accept|pay)\/\w+$/.exec(url.pathname);
        if (url.origin !== location.origin || url.username || url.password || url.hash ||
            match?.[1] !== page || !/^\?t=[a-f0-9]{32}$/.test(url.search)) return '';
        return `<a class="btn sm" href="${esc(url.pathname + url.search)}">${esc(label)}</a>`;
      } catch { return ''; }
    };
    const actions = q => q.links ? `<div class="actions">
      ${link(q.links.view, 'doc', q.invoice ? 'View invoice' : q.estimate ? 'View estimate' : 'View quote')}
      ${q.status === 'sent' && !q.confirmed ? link(q.links.accept, 'accept', q.estimate ? 'Review scope' : 'Review and accept') : ''}
      ${q.invoice && q.paid < q.total ? link(q.links.pay, 'pay', 'Pay by UPI') : ''}</div>` : '';
    root.innerHTML = `<div class="head"><div><h1>Quotes</h1><p>Your workspace · ${esc(account.email)}</p></div></div><section class="card">
      <h2>My documents</h2>${records.length ? records.map(q => `<section class="card"><b>${esc(q.invoice || q.number)}</b> · ${esc(visibleStatus(q))}
      <p>${q.invoice ? `Total ${inr(q.total)} · Paid ${inr(q.paid)} · Pending ${inr(q.total - q.paid)}` : q.estimate ? `Working estimate ${inr(q.total)} · No payment due${q.dueAt ? ' · Target for final invoice: ' + esc(new Date(q.dueAt).toLocaleString('en-IN')) : ''}` : q.links ? `Quotation ${inr(q.total)}` : 'Waiting for review'}</p>${actions(q)}</section>`).join('')
      : '<p class="muted">No documents linked to this account yet. Earlier documents still open from their email links.</p>'}
    </section>`;
}

// The entry page has a single action. Keep account details, workspace choices
// and verification fields out of both the signed-out and returning views.
function renderEntry(root, note, action) {
  root.innerHTML = `<main class="login">
    <div class="login-layout">
      <aside class="entry-story" aria-label="About QuoteDesk">
        <span class="brand"><img class="mark mark-lg" src="/logo.svg" alt="" width="30" height="30">QuoteDesk</span>
        <div class="entry-message">
          <p class="eyebrow">Quotations &amp; billing</p>
          <h2>From enquiry<br>to final payment.</h2>
          <p>Keep your scope, pricing and payment milestones together.</p>
        </div>
        <ol class="entry-steps"><li>Quotation</li><li>Invoice</li><li>Payment</li></ol>
      </aside>
      <section class="login-entry" aria-labelledby="login-title">
        <p class="eyebrow">Your workspace</p>
        <h1 id="login-title">Sign in to QuoteDesk</h1>
        <p class="muted">${esc(note)}</p>
        ${action}
        <p class="ferr" role="alert" data-err hidden></p>
      </section>
    </div>
  </main>`;
}

export function welcome(root, note = 'Your first sign-in creates a private business workspace with Admin access.') {
  if (root.ownerDocument) root.ownerDocument.title = 'Sign in · QuoteDesk';
  renderEntry(root, note,
    `<div class="google-slot" data-google-area>
      <div data-google aria-label="Sign in with Google"></div>
    </div>`);
  return $('[data-google]', root);
}

// Only for a disconnected installation or the offline preview. Configured
// deployments render Google's own interactive control through its SDK below.
export function renderGooglePlaceholder(target) {
  target.innerHTML = `<button type="button" class="login-action" data-connect>
    <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18">
      <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.58c2.1-1.94 3.26-4.8 3.26-8.1z"/>
      <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.58-2.77c-.98.66-2.23 1.06-3.7 1.06-2.86 0-5.29-1.93-6.16-4.53H2.17v2.84A11 11 0 0 0 12 23z"/>
      <path fill="#FBBC05" d="M5.84 14.1a6.62 6.62 0 0 1 0-4.2V7.06H2.17a11 11 0 0 0 0 9.88z"/>
      <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.2 1.64l3.15-3.15A10.57 10.57 0 0 0 12 1a11 11 0 0 0-9.83 6.06L5.84 9.9C6.71 7.3 9.14 5.38 12 5.38z"/>
    </svg>
    <span>Sign in with Google</span>
  </button>`;
  return target.firstElementChild;
}

// A previous Google session can still be valid when the separate admin
// session ends. Do not display the previous identity or any business data.
function resumeLogin(root, me) {
  if (root.ownerDocument) root.ownerDocument.title = 'Log in · QuoteDesk';
  renderEntry(root, 'Continue signing in to open your workspace.',
    '<button type="button" class="login-action" data-resume>Log in</button>');
  $('[data-resume]', root).onclick = () => ownerGate(root, me);
}

export async function login(root, onDone) {
  const params = new URLSearchParams(globalThis.location?.search || '');
  const hash = globalThis.location?.hash || '';
  const privatePage = /^#(?:admin|reminders|invite)(?:-|$)/.test(hash);
  const access = params.get('access');
  const guestDashboard = !privatePage && !access && params.get('view') === 'dashboard';
  let me;
  try { me = await api('/api/team/me', { keepSession: true }); }
  catch {
    renderForm(root, '<h1>Could not load your workspace</h1><p>Check your connection and try again.</p><a class="btn" href="">Try again</a>');
    return;
  }
  setWorkspaceContext(me?.workspaceContext);
  if (me?.workspace === 'owner' && me.ownerAccess) {
    if (me.ownerAccess.step === 'login') return resumeLogin(root, me);
    return ownerGate(root, me);
  }
  // A browser signed in under the old client-only default needs a fresh
  // Google verification, not an automatic promotion of its portal session.
  const returnToBusiness = me?.googlePortal && access !== 'client';
  if (!returnToBusiness && me?.email && ['team', 'personal'].includes(me.workspace)) {
    root.replaceChildren();
    return onDone(me);
  }
  if (guestDashboard && !returnToBusiness) {
    root.replaceChildren();
    return onDone({ workspace: 'guest', admin: false });
  }
  const note = access === 'client' ? 'Sign in to view your client documents.' :
    access === 'staff' ? 'Use the Google account that received your staff invitation.' :
    returnToBusiness ? 'Sign in again to open your own business workspace with Admin access.' : undefined;
  const target = welcome(root, note);
  const destination = (access === 'client' ? '/?access=client' : '/') + (/^#[\w-]{1,80}$/.test(hash) ? hash : '');
  try {
    const ready = await showGoogleButton(root, destination, access);
    if (!ready) {
      renderGooglePlaceholder(target);
      $('[data-connect]', root).onclick = () => error(root, 'Google sign-in isn’t connected on this server. Contact your admin.');
    }
  } catch (ex) { error(root, ex.message || 'Google sign-in is unavailable. Refresh to try again.'); }
}

// Renders the official Google button when this deployment has Google sign-in configured.
// The destination is fixed by the app, never taken from a URL parameter.
export async function showGoogleButton(root, destination, access) {
  const config = await api('/api/team/google/start', { method: 'POST', keepSession: true });
  if (!config.configured) return false;
  const sdk = await googleButtonSdk();
  if (root.isConnected === false) return true;
  sdk.initialize({ client_id: config.clientId, nonce: config.nonce, ux_mode: 'popup', auto_select: false,
    callback: async result => {
      try {
        const body = { credential: result.credential };
        if (access === 'client' || access === 'staff') body.access = access;
        const identity = await api('/api/team/google/verify', {
          method: 'POST', keepSession: true, body,
        });
        if (identity.workspace === 'owner' && root.isConnected !== false) {
          const verified = await api('/api/team/me', { keepSession: true });
          if (verified.workspace === 'owner' && verified.ownerAccess) {
            setWorkspaceContext(verified.workspaceContext);
            return ownerGate(root, verified);
          }
        }
        if (root.isConnected === false || location.pathname + location.search + location.hash === destination) location.reload();
        else location.replace(destination);
      } catch (ex) { error(root, ex.message); }
    },
  });
  const area = $('[data-google-area]', root);
  if (area) area.hidden = false; // visible before rendering, so Google can size the button
  const target = $('[data-google]', root);
  if (target) {
    // Google's frame takes a pixel width, not a percentage. Fit it again when
    // the two panels stack or the device rotates, without restarting sign-in.
    let renderedWidth;
    const fitButton = () => {
      const width = Math.min(400, Math.max(200, target.clientWidth || 320));
      if (width === renderedWidth) return;
      renderedWidth = width;
      target.innerHTML = '';
      sdk.renderButton(target, {
        type: 'standard', theme: 'outline', size: 'large', text: 'signin_with',
        shape: 'rectangular', logo_alignment: 'center', width,
      });
    };
    fitButton();
    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(() => {
        if (!target.isConnected) observer.disconnect();
        else fitButton();
      });
      observer.observe(target);
    }
  }
  return true;
}

// No editable owner identity or local credentials. The server authorizes each transition.
function ownerGate(root, me) {
  const access = me.ownerAccess;
  const post = (path, body) => api('/api/auth/' + path, { method: 'POST', keepSession: true, body });
  const appCode = `<label class="f">Authenticator code<input class="in mono" type="text" name="appCode" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="one-time-code" required></label>`;
  const backup = `<label class="f">Saved recovery code<input class="in" name="backup" maxlength="100" autocomplete="off" required></label>`;
  const passwords = `<label class="f">New admin password<input class="in" type="password" name="next" minlength="12" maxlength="256" autocomplete="new-password" required>
    <span class="help">Use 12 or more characters, including letters and numbers.</span></label>
    <label class="f">Confirm password<input class="in" type="password" name="repeat" minlength="12" maxlength="256" autocomplete="new-password" required></label>`;
  const emailCode = `<label class="f">Email code<input class="in mono" type="text" name="code" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="one-time-code" required></label>`;
  let expires;
  function draw(title, detail, fields = '', label = '', submit, links = [], switchLabel = 'Back to sign-in') {
    clearTimeout(expires);
    if (root.ownerDocument) root.ownerDocument.title = title + ' · QuoteDesk';
    renderForm(root, `<h1>${esc(title)}</h1>
      ${detail ? `<p class="muted">${esc(detail)}</p>` : ''}
      ${label ? `<form class="fields" data-owner>${fields}<button class="primary block" type="submit">${esc(label)}</button></form>` : ''}
      <div class="owner-actions">${links.map(([text], i) => `<button class="ghostbtn sm" type="button" data-link="${i}">${esc(text)}</button>`).join('')}
      <button class="ghostbtn sm" type="button" data-switch>${esc(switchLabel)}</button></div>`);
    $('[data-switch]', root).onclick = async () => {
      try {
        await api('/api/team/logout', { method: 'POST', keepSession: true });
        // Return through Google without losing an Admin or Reminders bookmark.
        if (!location.search) location.reload();
        else location.replace('/' + location.hash);
      } catch (ex) { error(root, ex.message); }
    };
    links.forEach(([, action], i) => { $(`[data-link="${i}"]`, root).onclick = action; });
    const form = $('[data-owner]', root);
    if (!form) return;
    form.onsubmit = async event => {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      if (data.next && data.next !== data.repeat) return error(root, 'The two passwords must match.');
      delete data.repeat;
      const button = $('button[type=submit]', form);
      if (button.disabled) return;
      button.disabled = true;
      error(root, '');
      try {
        const result = await submit(data);
        if (!form.isConnected) return;
        form.reset();
        if (result.ok) return location.reload();
        next(result);
      } catch (ex) {
        if (!form.isConnected) return;
        error(root, ex.message);
        button.disabled = false;
        if (ex.status === 401 && data.action === 'start') return next({ step: 'expired' });
        if (ex.status === 409 || ex.status === 403) {
          button.type = 'button';
          button.textContent = 'Start again';
          button.onclick = () => location.reload();
        }
      }
    };
  }
  const restart = ['Start again', () => location.reload()];
  function next(response) {
    const { step, expiresInSeconds } = response;
    if (step === 'unavailable') {
      draw('Owner setup unavailable', 'The server needs an authenticator encryption key. Ask your operator to configure it before continuing.');
    } else if (step === 'expired') {
      draw('Setup expired', 'Sign in with Google again to restart two-factor setup.', '', '', null, [], 'Start again with Google');
    } else if (step === 'enroll') {
      const detail = me.workspaceRole === 'owner'
        ? 'You own this workspace. Link an authenticator, then create your admin password to open all features.'
        : 'Google account verified. Link an authenticator app before creating your admin password.';
      draw('Set up two-factor authentication', detail, '',
        'Set up authenticator', () => post('setup', { action: 'start' }));
    } else if (step === 'verify') {
      draw('Verify your authenticator', 'Scan this private QR in your authenticator app, then enter the six-digit code. Finish setup within five minutes.',
        `<img class="owner-qr" alt="Authenticator setup QR code" width="210" height="210" src="${esc(response.image)}">${appCode}`,
        'Verify code', data => post('setup', { action: 'verify', ...data }), [restart]);
    } else if (step === 'password') {
      draw('Create your admin password', 'Authenticator verified. Choose a unique password for your Google-linked QuoteDesk account.',
        passwords, 'Open workspace', data => post('setup', { action: 'finish', ...data }));
    } else if (step === 'login') {
      const links = [];
      if (access.recovery) links.push(['Forgot password or lost your authenticator?', () => next({ step: 'recovery' })]);
      draw('Admin verification', access.appRequired ? '' :
        'Confirm your current password before linking an authenticator. Your existing records will stay here.',
        `<label class="f">Admin password<input class="in" type="password" name="password" maxlength="256" autocomplete="current-password" required></label>
          ${access.appRequired ? appCode : ''}${access.backup ? '<details><summary>Use a recovery code instead of email</summary>' + backup.replace(' required', '') + '</details>' : ''}`,
        'Log in', data => {
          if (!data.backup) delete data.backup;
          return post('login', data);
        }, links);
    } else if (step === 'email-otp') {
      draw('Verify your sign-in', 'Enter the extra code sent to the registered inbox. It expires in five minutes.',
        emailCode, 'Verify', data => post('email-otp', data), [restart]);
    } else if (step === 'recovery') {
      draw('Recover admin access', 'Enter the one-time recovery code you saved. We will also verify the registered inbox.',
        backup, 'Send email code', async data => ({ ...await post('recovery/start', data), step: 'reset' }), [restart]);
    } else if (step === 'reset') {
      draw('Reset your admin password', 'Verify the code from your inbox. All admin sessions will end. Sign in again to link your authenticator.',
        emailCode + passwords, 'Reset password', data => post('recovery/finish', data), [restart]);
    } else throw new Error('Refresh to continue sign-in.');
    if (expiresInSeconds && ['verify', 'password'].includes(step)) {
      expires = setTimeout(() => next({ step: 'expired' }), expiresInSeconds * 1000);
    }
  }
  next(access);
}
