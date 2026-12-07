// Admin panel: payment (UPI) settings, business details, security and connected services.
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
  const tab = ['payments', 'business', 'security', 'services'].includes(sub) ? sub : 'payments';

  function draw() {
    const tabs = [['payments', 'Payments'], ['business', 'Business details'], ['security', 'Security'], ['services', 'Connected services']];
    let inner = '';
    if (tab === 'payments') {
      const p = a.payment;
      inner = `<form class="card" data-form novalidate>
        <div class="setsec"><div><h3>UPI for payment QR codes</h3><p>Every invoice gets its own QR for the exact amount due. Payments land in this UPI ID.</p></div><div class="formgrid">
          <label class="f"><span class="lbl">UPI ID</span><input class="in mono" name="upiId" value="${esc(p.upiId)}" placeholder="business@okhdfcbank" autocomplete="off"><span class="help">${p.upiId ? 'Changing it needs your authenticator code' : 'Not set yet: clients cannot pay by QR until you add it'}</span></label>
          <label class="f"><span class="lbl">Name shown to the payer</span><input class="in" name="payeeName" value="${esc(p.payeeName)}" placeholder="Your business name"></label>
          <label class="f"><span class="lbl">QR works for</span><div class="affix"><input class="in" name="qrMinutes" inputmode="numeric" value="${esc(p.qrMinutes)}"><span>minutes</span></div><span class="help">After this the QR cancels itself and the client makes a new one</span></label>
        </div></div>
        <div class="setsec"><div><h3>How a payment is matched</h3><p>So a payment never lands on the wrong invoice.</p></div><div class="gate" style="font-size:13px">
          <ul style="margin:0;padding-left:18px;display:grid;gap:6px">
            <li>Each QR carries the invoice number and a unique reference in the UPI note.</li>
            <li>After paying, the client enters the 12-digit UPI transaction ID (UTR). You check it in your bank app and press <b>Verify</b> on the quote.</li>
            <li>A transaction ID can be recorded on one invoice only, ever.</li>
            <li>With Razorpay keys added, payments are confirmed automatically by the Razorpay webhook. Now: <b>${esc(a.integrations.payments)}</b>.</li>
          </ul></div></div>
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
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:16px"><button class="btn" data-pw>Change password</button><button class="btn" data-all>${I.logout}Sign out everywhere</button></div></div></div>
        <div class="setsec"><div><h3>Data protection</h3><p>What is locked.</p></div><div class="gate" style="font-size:13px"><ul style="margin:0;padding-left:18px;display:grid;gap:6px">
          <li>All quotes, invoices and payments open only after sign-in.</li>
          <li>Deleting a quote, changing the UPI ID or business details, and changing the password each need a fresh authenticator code.</li>
          <li>Five wrong attempts lock sign-in for 15 minutes.</li>
          <li>Every form input is cleaned before it is saved: no scripts, hidden characters or spreadsheet formulas.</li></ul></div></div></section>
        <section class="card" style="margin-top:16px"><h2>Security log</h2>${a.audit.length ? `<div class="scroll"><table class="list"><thead><tr><th>When</th><th>Event</th><th>Details</th><th>IP</th></tr></thead><tbody>
          ${a.audit.map((x) => `<tr><td class="mono" style="white-space:nowrap">${esc(fmtDateTime(x.at))}</td><td>${x.type === 'login_failed' ? `<span style="color:var(--neg)">${esc(AUDIT[x.type])}</span>` : esc(AUDIT[x.type] || x.type)}</td><td class="muted">${esc(x.text)}</td><td class="mono muted">${esc(x.ip)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">Nothing yet.</p>'}</section>`;
    } else {
      const i = a.integrations;
      const row = (k, v, key) => `<tr><td>${k}</td><td>${esc(v)}</td><td class="mono muted" style="font-size:12px">${key}</td></tr>`;
      inner = `<section class="card tablecard"><div class="scroll"><table class="list"><thead><tr><th>Service</th><th>Status</th><th>Set in Vercel</th></tr></thead><tbody>
        ${row('Email (Resend)', i.email, 'RESEND_API_KEY, EMAIL_FROM')}${row('Email enquiries', i.inbound, 'RESEND_WEBHOOK_SECRET')}
        ${row('AI reader', i.ai, 'OPENROUTER_API_KEY')}${row('Database', i.storage, 'UPSTASH_REDIS_REST_URL, _TOKEN')}
        ${row('Payments', i.payments, 'RAZORPAY_KEY_ID, _KEY_SECRET, _WEBHOOK_SECRET')}${row('Admin sign in', 'On, with two-factor', 'ADMIN_EMAIL, ADMIN_PASSWORD')}
        </tbody></table></div></section><p class="muted" style="font-size:12px;margin-top:12px">Keys are kept in Vercel, never in this dashboard, so nobody can read them from here.</p>`;
    }
    view.innerHTML = `<div class="head"><div><h1>Admin</h1><p>Settings your team controls without a developer.</p></div></div>
      <nav class="tabs" aria-label="Admin sections">${tabs.map(([k, l]) => `<a href="#admin${k === 'payments' ? '' : '-' + k}" class="${tab === k ? 'on' : ''}">${l}</a>`).join('')}</nav>${inner}`;
    bind();
  }

  function bind() {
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
