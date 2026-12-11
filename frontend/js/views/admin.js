// Admin panel: payment (UPI) settings, business details and security.
// Sensitive changes require the current administrator password.
import { api, esc, I, toast, openDialog, fmtDateTime, $ } from '../ui.js';

const AUDIT = { login: 'Signed in', login_failed: 'Failed sign-in', logout: 'Signed out', upi: 'Payment settings', settings: 'Business details', password: 'Password', delete: 'Deleted', '2fa_enrolled': 'Two-factor on', admin_created: 'Admin created' };

const withPassword = (title, fn) => openDialog({
  title, confirm: 'Confirm change',
  body: `<label class="f"><span class="lbl">Confirm admin password</span><input class="in" type="password" name="current" autocomplete="current-password" required></label>`,
  onSubmit: fd => fn(String(fd.get('current') || '')),
});

// Used until the admin saves their own billing terms.
const DEFAULT_TERMS = { milestones: [
  { key: 'advance', label: 'Advance', pct: 40, when: 'To start work' },
  { key: 'beta', label: 'Beta', pct: 40, when: 'When the beta is ready for review' },
  { key: 'golive', label: 'Go-live', pct: 20, when: 'On go-live' },
], kickoffDays: 1 };

function termsForm(rc) {
  const terms = rc.terms?.milestones?.length ? rc.terms : DEFAULT_TERMS;
  const rows = terms.milestones.map(m => ({ ...m }));
  while (rows.length < 4) rows.push({ key: '', label: '', pct: '', when: '' });
  const team = rc.team || { people: 3, hoursPerDay: 6 };
  return `<form class="card" data-terms novalidate style="margin-top:16px">
    <div class="setsec"><div><h3>Payment schedule</h3><p>How each invoice is split. Up to four milestones that add up to 100%. Leave a row empty to drop it. Changes apply to quotations sent from now on; ones already sent keep their terms.</p></div><div>
      <div class="ms-row ms-head" aria-hidden="true"><span>Milestone</span><span>Share</span><span>When it is due</span></div>
      ${rows.map((m, i) => `<div class="ms-row" data-ms="${i}" data-key="${esc(m.key || '')}">
        <input class="in" name="label" value="${esc(m.label)}" maxlength="30" placeholder="${i ? `Milestone ${i + 1}` : 'Advance'}" aria-label="Milestone ${i + 1} name">
        <div class="affix"><input class="in" name="pct" inputmode="numeric" value="${esc(m.pct)}" aria-label="Milestone ${i + 1} share in percent"><span>%</span></div>
        <input class="in" name="when" value="${esc(m.when)}" maxlength="80" placeholder="For example: on go-live" aria-label="When milestone ${i + 1} is due"></div>`).join('')}
      <p class="ms-sum" data-sum></p></div></div>
    <div class="setsec"><div><h3>Kick-off</h3><p>Shown to the client after they accept: when the kick-off call happens.</p></div><div class="formgrid">
      <label class="f"><span class="lbl">Kick-off call within</span><div class="affix"><input class="in" name="kickoffDays" inputmode="numeric" value="${esc(terms.kickoffDays ?? 1)}"><span>working days</span></div><span class="help">Counted from the first payment. 0 means the same day.</span></label>
    </div></div>
    <div class="setsec"><div><h3>Delivery estimate</h3><p>Weeks quoted to clients = total project hours ÷ (people × hours per day) ÷ 5 working days, rounded up, at least one week.</p></div><div class="formgrid">
      <label class="f"><span class="lbl">People working on a project</span><input class="in" name="people" inputmode="numeric" value="${esc(team.people)}"></label>
      <label class="f"><span class="lbl">Working hours per person per day</span><input class="in" name="hoursPerDay" inputmode="decimal" value="${esc(team.hoursPerDay)}"></label>
      <p class="help" data-capacity style="grid-column:1/-1;margin:0"></p>
    </div></div>
    <div class="savebar"><span class="muted"></span><button class="primary" type="submit">Save billing terms</button></div></form>`;
}

export async function admin(view, { sub, setRateCard }) {
  let [a, rc] = await Promise.all([api('/api/admin/settings'), api('/api/ratecard')]);
  const tab = ['payments', 'business', 'security'].includes(sub) ? sub : 'payments';

  function draw() {
    const tabs = [['payments', 'Payments'], ['business', 'Business details'], ['security', 'Security']];
    let inner = '';
    if (tab === 'payments') {
      const p = a.payment;
      inner = `<form class="card" data-form novalidate>
        <div class="setsec"><div><h3>UPI for payment QR codes</h3><p>Every invoice gets its own QR for the exact amount due. Payments land in this UPI ID.</p></div><div class="formgrid">
          <label class="f"><span class="lbl">UPI ID</span><input class="in mono" name="upiId" value="${esc(p.upiId)}" placeholder="business@okhdfcbank" autocomplete="off"><span class="help">${p.upiId ? 'Changing it requires your admin password' : 'Not set yet: clients cannot pay by QR until you add it'}</span></label>
          <label class="f"><span class="lbl">Name shown to the payer</span><input class="in" name="payeeName" value="${esc(p.payeeName)}" placeholder="Your business name"></label>
          <label class="f"><span class="lbl">QR works for</span><div class="affix"><input class="in" name="qrMinutes" inputmode="numeric" value="${esc(p.qrMinutes)}"><span>minutes</span></div><span class="help">After this the QR cancels itself and the client makes a new one</span></label>
        </div></div>
        <div class="savebar"><span class="muted"></span><button class="primary" type="submit">Save payment settings</button></div></form>
        ${termsForm(rc)}`;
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
      inner = `<section class="card"><div class="setsec"><div><h3>Sign in</h3><p>${s.emailOtp ? 'Admin email and password, followed by an email code.' : 'Administrator email and password.'}</p></div><div>
          <dl class="kv"><dt>Admin email</dt><dd>${esc(s.email || '')}</dd>
          <dt>Password changed</dt><dd>${s.passwordChangedAt ? esc(fmtDateTime(s.passwordChangedAt)) : '—'}</dd><dt>Signed-in devices</dt><dd>${s.activeSessions}</dd></dl>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:16px"><button class="btn" data-email>Change admin email</button><button class="btn" data-pw>Change password</button><button class="btn" data-all>${I.logout}Sign out everywhere</button></div></div></div>
        </section>
        <section class="card" style="margin-top:16px"><h2>Google workspace access</h2>
          <p class="muted">Approved accounts can read all invoices and payments. They cannot make changes without the administrator password.</p>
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
    const termsEl = $('[data-terms]', view);
    if (termsEl) {
      const rowsOf = () => [...termsEl.querySelectorAll('[data-ms]')].map(r => ({
        key: r.dataset.key, label: r.querySelector('[name=label]').value.trim(),
        pct: r.querySelector('[name=pct]').value.trim(), when: r.querySelector('[name=when]').value.trim(),
      })).filter(m => m.label || m.pct);
      const refresh = () => {
        const total = rowsOf().reduce((s, m) => s + (Number(m.pct) || 0), 0);
        const sum = $('[data-sum]', termsEl);
        sum.textContent = total === 100 ? 'Adds up to 100%.' : `Adds up to ${total}%. It must be 100%.`;
        sum.classList.toggle('bad', total !== 100);
        const perDay = (Number(termsEl.people.value) || 0) * (Number(termsEl.hoursPerDay.value) || 0);
        $('[data-capacity]', termsEl).textContent = perDay > 0 ? `The team delivers about ${perDay} hours a day, ${perDay * 5} hours a week.` : '';
      };
      termsEl.addEventListener('input', refresh);
      refresh();
      termsEl.addEventListener('submit', async (e) => {
        e.preventDefault();
        const milestones = rowsOf().map(m => ({ ...m, pct: Number(m.pct) }));
        try {
          rc = await api('/api/ratecard', { method: 'PUT', body: {
            terms: { milestones, kickoffDays: Number(termsEl.kickoffDays.value) },
            team: { people: Number(termsEl.people.value), hoursPerDay: Number(termsEl.hoursPerDay.value) },
          } });
          setRateCard?.(rc);
          toast('Billing terms saved. New quotations use them.');
          draw();
        } catch (ex) { toast(ex.message, 'err'); }
      });
    }
    $('[data-members-save]', view)?.addEventListener('click', () => {
      const members = $('[data-members]', view).value.split(/[\n,]/).map(v => v.trim()).filter(Boolean);
      withPassword('Change Google workspace access?', async current => {
        a = await api('/api/admin/google-members', { method: 'PUT', body: { members, current } });
        draw(); toast('Team access updated');
      });
    });
    const form = $('[data-form]', view);
    if (form) form.addEventListener('submit', (e) => {
      e.preventDefault();
      const body = Object.fromEntries(new FormData(form));
      if (tab === 'payments') {
        if (body.upiId && !/^[a-z0-9._-]{2,64}@[a-z][a-z0-9.-]{1,40}$/i.test(body.upiId.trim())) return toast('UPI ID should look like name@bank', 'err');
        withPassword('Save payment settings?', async (current) => { a = await api('/api/admin/payment', { method: 'PUT', body: { ...body, current } }); toast('Payment settings saved'); draw(); });
      } else {
        withPassword('Save business details?', async (current) => { a = await api('/api/admin/company', { method: 'PUT', body: { ...body, current } }); toast('Business details saved. New emails and invoices use them.'); draw(); });
      }
    });
    $('[data-email]', view)?.addEventListener('click', () => openDialog({
      title: 'Change admin sign-in email', confirm: 'Change admin email',
      body: `<p>This changes only the separate administrator login.</p>
        <label class="f">New admin email<input class="in" type="email" name="next" required></label>
        <label class="f">Current admin password<input class="in" type="password" name="current" autocomplete="current-password" required></label>`,
      onSubmit: async fd => { await api('/api/admin/email', { method: 'POST', body: Object.fromEntries(fd) }); location.reload(); },
    }));
    $('[data-pw]', view)?.addEventListener('click', () => openDialog({
      title: 'Change password',
      confirm: 'Change password',
      body: `<label class="f"><span class="lbl">Current password</span><input class="in" type="password" name="current" autocomplete="current-password" required></label>
        <label class="f"><span class="lbl">New password</span><input class="in" type="password" name="next" autocomplete="new-password" required><span class="help">At least 10 characters, letters and numbers</span></label>`,
      onSubmit: async (fd) => { await api('/api/admin/password', { method: 'POST', body: Object.fromEntries(fd) }); toast('Password changed'); a = await api('/api/admin/settings'); draw(); },
    }));
    $('[data-all]', view)?.addEventListener('click', () => openDialog({
      title: 'Sign out on every device?', body: '<p>Everyone signed in, including you, has to sign in again with the admin email and password.</p>', confirm: 'Sign out everywhere', danger: true,
      onSubmit: async () => { await api('/api/admin/logout-all', { method: 'POST' }); location.reload(); },
    }));
  }
  draw();
}
