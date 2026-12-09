// Admin panel: payment (UPI) settings, business details and security.
// Every change here asks for a fresh code from the authenticator app.
import { api, esc, I, toast, openDialog, fmtDateTime, $ } from '../ui.js';

const AUDIT = { login: 'Signed in', login_failed: 'Failed sign-in', logout: 'Signed out', upi: 'Payment settings', settings: 'Business details', password: 'Password', delete: 'Deleted', '2fa_enrolled': 'Two-factor on', admin_created: 'Admin created' };

// Ask for the authenticator code, then run fn(code)
const withCode = (title, fn) => openDialog({
  title,
  confirm: 'Confirm change',
  body: `<p>For your safety, enter the 6-digit code from your authenticator app.</p>
    <label class="f"><span class="lbl">Authenticator code</span><input class="in mono" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" required style="font-size:18px;letter-spacing:.3em"></label>`,
  onSubmit: (fd) => {
    const code = String(fd.get('code')).trim();
    if (!/^\d{6}$/.test(code)) throw new Error('Enter the 6-digit code');
    return fn(code);
  },
});

export async function admin(view, { sub }) {
  let a = await api('/api/admin/settings');
  const tab = ['payments', 'business', 'security'].includes(sub) ? sub : 'payments';

  function draw() {
    const tabs = [['payments', 'Payments'], ['business', 'Business details'], ['security', 'Security']];
    let inner = '';
    if (tab === 'payments') {
      const p = a.payment;
      inner = `<form class="card" data-form novalidate>
        <div class="setsec"><div><h3>UPI for payment QR codes</h3><p>Every invoice gets its own QR for the exact amount due. Payments land in this UPI ID.</p></div><div class="formgrid">
          <label class="f"><span class="lbl">UPI ID</span><input class="in mono" name="upiId" value="${esc(p.upiId)}" placeholder="business@okhdfcbank" autocomplete="off"><span class="help">${p.upiId ? 'Changing it needs your authenticator code' : 'Not set yet: clients cannot pay by QR until you add it'}</span></label>
          <label class="f"><span class="lbl">Name shown to the payer</span><input class="in" name="payeeName" value="${esc(p.payeeName)}" placeholder="Your business name"></label>
          <label class="f"><span class="lbl">QR works for</span><div class="affix"><input class="in" name="qrMinutes" inputmode="numeric" value="${esc(p.qrMinutes)}"><span>minutes</span></div><span class="help">After this the QR cancels itself and the client makes a new one</span></label>
        </div></div>
        <div class="savebar"><span class="muted"></span><button class="primary" type="submit">Save payment settings</button></div></form>`;
    } else if (tab === 'business') {
      const c = a.company;
      const f = (k, label, ph, help = '') => `<label class="f"><span class="lbl">${label}</span><input class="in" name="${k}" value="${esc(c[k])}" placeholder="${ph}">${help ? `<span class="help">${help}</span>` : ''}</label>`;
      inner = `<form class="card" data-form novalidate>
        <div class="setsec"><div><h3>On every quotation, invoice and email</h3><p>Change these here any time. No developer needed.</p></div><div class="formgrid">
          ${f('name', 'Business name', 'Your company name')}${f('gstin', 'GSTIN', '27ABCDE1234F1Z5', '15 characters, printed on tax invoices')}
          ${f('email', 'Contact email', 'accounts@yourcompany.com', 'Client replies go here')}${f('phone', 'Phone', '+91 98765 43210')}
          <label class="f" style="grid-column:1/-1"><span class="lbl">Address</span><input class="in" name="address" value="${esc(c.address)}" placeholder="Office address, city, PIN"></label>
        </div></div>
        <div class="savebar"><span class="muted"></span><button class="primary" type="submit">Save business details</button></div></form>`;
    } else if (tab === 'security') {
      const s = a.security;
      inner = `<section class="card"><div class="setsec"><div><h3>Sign in</h3><p>Password plus a code from your authenticator app.</p></div><div>
          <dl class="kv"><dt>Admin email</dt><dd>${esc(s.email || '')}</dd><dt>Two-factor</dt><dd>${s.twoFactorSince ? `<span style="color:var(--pos)">On</span> since ${esc(fmtDateTime(s.twoFactorSince))}` : 'Off'}</dd>
          <dt>Password changed</dt><dd>${s.passwordChangedAt ? esc(fmtDateTime(s.passwordChangedAt)) : '—'}</dd><dt>Signed-in devices</dt><dd>${s.activeSessions}</dd></dl>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:16px"><button class="btn" data-rotate>Replace authenticator</button><button class="btn" data-email>Change admin email</button><button class="btn" data-pw>Change password</button><button class="btn" data-all>${I.logout}Sign out everywhere</button></div></div></div>
        </section>
        <section class="card" style="margin-top:16px"><h2>Google workspace access</h2>
          <p class="muted">Approved accounts can read all invoices and payments. They cannot make changes without the administrator password and authenticator code.</p>
          <p>Owner: ${esc(a.google.owner)}</p>
          <label class="f">Additional approved emails (one per line)<textarea class="in" data-members rows="3">${esc(a.google.members.join('\n'))}</textarea></label>
          <button class="btn" type="button" data-members-save>Save team access</button></section>
        <section class="card" style="margin-top:16px"><h2>Security log</h2>${a.audit.length ? `<div class="scroll"><table class="list"><thead><tr><th>When</th><th>Event</th><th>Details</th><th>IP</th></tr></thead><tbody>
          ${a.audit.map((x) => `<tr><td class="mono" style="white-space:nowrap">${esc(fmtDateTime(x.at))}</td><td>${x.type === 'login_failed' ? `<span style="color:var(--neg)">${esc(AUDIT[x.type])}</span>` : esc(AUDIT[x.type] || x.type)}</td><td class="muted">${esc(x.text)}</td><td class="mono muted">${esc(x.ip)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">Nothing yet.</p>'}</section>`;
    }
    view.innerHTML = `<div class="head"><div><h1>Admin</h1><p>Settings your team controls without a developer.</p></div></div>
      <nav class="tabs" aria-label="Admin sections">${tabs.map(([k, l]) => `<a href="#admin${k === 'payments' ? '' : '-' + k}" class="${tab === k ? 'on' : ''}">${l}</a>`).join('')}</nav>${inner}`;
    bind();
  }

  function bind() {
    $('[data-members-save]', view)?.addEventListener('click', () => {
      const members = $('[data-members]', view).value.split(/[\n,]/).map(v => v.trim()).filter(Boolean);
      withCode('Change Google workspace access?', async code => {
        a = await api('/api/admin/google-members', { method: 'PUT', body: { members, code } });
        draw(); toast('Team access updated');
      });
    });
    const form = $('[data-form]', view);
    if (form) form.addEventListener('submit', (e) => {
      e.preventDefault();
      const body = Object.fromEntries(new FormData(form));
      if (tab === 'payments') {
        if (body.upiId && !/^[a-z0-9._-]{2,64}@[a-z][a-z0-9.-]{1,40}$/i.test(body.upiId.trim())) return toast('UPI ID should look like name@bank', 'err');
        withCode('Save payment settings?', async (code) => { a = await api('/api/admin/payment', { method: 'PUT', body: { ...body, code } }); toast('Payment settings saved'); draw(); });
      } else {
        withCode('Save business details?', async (code) => { a = await api('/api/admin/company', { method: 'PUT', body: { ...body, code } }); toast('Business details saved. New emails and invoices use them.'); draw(); });
      }
    });
    $('[data-rotate]', view)?.addEventListener('click', () => openDialog({
      title: 'Replace authenticator', confirm: 'Generate replacement QR',
      body: `<p>Your current authenticator stays active until you verify the new QR.</p>
        <label class="f">Admin password<input class="in" type="password" name="current" autocomplete="current-password" required></label>
        <label class="f">Current authenticator code<input class="in mono" name="code" maxlength="6" inputmode="numeric" required></label>`,
      onSubmit: async fd => {
        const next = await api('/api/admin/2fa/start', { method: 'POST', body: Object.fromEntries(fd) });
        setTimeout(() => openDialog({
          title: 'Scan the new QR', confirm: 'Verify and replace',
          body: `<p>Keep the old entry until this succeeds. Scan this QR, then enter its new code. All admin devices will be signed out.</p><div class="login-qr">${next.qr}</div>
            <label class="f">New authenticator code<input class="in mono" name="code" maxlength="6" inputmode="numeric" required></label>`,
          onSubmit: async form => { await api('/api/admin/2fa/confirm', { method: 'POST', body: Object.fromEntries(form) }); location.reload(); },
        }), 0);
      },
    }));
    $('[data-email]', view)?.addEventListener('click', () => openDialog({
      title: 'Change admin sign-in email', confirm: 'Change admin email',
      body: `<p>This changes only the separate administrator login.</p>
        <label class="f">New admin email<input class="in" type="email" name="next" required></label>
        <label class="f">Current admin password<input class="in" type="password" name="current" autocomplete="current-password" required></label>
        <label class="f">Authenticator code<input class="in mono" name="code" maxlength="6" inputmode="numeric" required></label>`,
      onSubmit: async fd => { await api('/api/admin/email', { method: 'POST', body: Object.fromEntries(fd) }); location.reload(); },
    }));
    $('[data-pw]', view)?.addEventListener('click', () => openDialog({
      title: 'Change password',
      confirm: 'Change password',
      body: `<label class="f"><span class="lbl">Current password</span><input class="in" type="password" name="current" autocomplete="current-password" required></label>
        <label class="f"><span class="lbl">New password</span><input class="in" type="password" name="next" autocomplete="new-password" required><span class="help">At least 10 characters, letters and numbers</span></label>
        <label class="f"><span class="lbl">Authenticator code</span><input class="in mono" name="code" inputmode="numeric" maxlength="6" required></label>`,
      onSubmit: async (fd) => { await api('/api/admin/password', { method: 'POST', body: Object.fromEntries(fd) }); toast('Password changed'); a = await api('/api/admin/settings'); draw(); },
    }));
    $('[data-all]', view)?.addEventListener('click', () => openDialog({
      title: 'Sign out on every device?', body: '<p>Everyone signed in, including you, has to sign in again with the password and code.</p>', confirm: 'Sign out everywhere', danger: true,
      onSubmit: async () => { await api('/api/admin/logout-all', { method: 'POST' }); location.reload(); },
    }));
  }
  draw();
}
