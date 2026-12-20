import { remember, recall } from '../session.js';
// Admin panel: payment (UPI) settings, business details and security.
// Sensitive changes require the current administrator password.
import { bindOwner, ownerCard, bindServiceSetup, serviceSetup } from '../business.js';
import { quickAdd } from './newquote.js';
import { pack, verifyArchive } from '../backup.js';
import { api, esc, I, inr, bankAmount, toast, openDialog, KEEP_DIALOG_OPEN, fmtDateTime, fmtDate, status, $ } from '../ui.js';

const AUDIT = { finance: 'Financial activity', mail: 'Email delivery', export: 'History export', backup: 'Business export', recovery: 'Password recovery', login: 'Signed in', login_failed: 'Failed sign-in', logout: 'Signed out', upi: 'Payment settings', settings: 'Business details', password: 'Password', delete: 'Deleted', '2fa_enrolled': 'Two-factor on', admin_created: 'Admin created' };

function downloadFile(file) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(file);
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 3000);
}
async function shareBackup(file) {
  // Sharing needs a new, explicit user gesture after encryption has finished.
  if (navigator.canShare?.({ files: [file] })) {
    await navigator.share({ title: 'Encrypted QuoteDesk backup', files: [file] });
    return;
  }
  if (window.showSaveFilePicker) {
    const handle = await window.showSaveFilePicker({ suggestedName: file.name });
    const writer = await handle.createWritable();
    await writer.write(file);
    await writer.close();
    return;
  }
  downloadFile(file);
  toast('File downloaded. Move it to your private Drive or Files folder.');
}
async function encodeBackup(file) {
  if (file.size > 2100000) throw new Error('Database copies are limited to 2.1 MB. Choose a device download instead.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  let data = '';
  for (let i = 0; i < bytes.length; i += 16384) {
    data += String.fromCharCode(...bytes.subarray(i, i + 16384));
  }
  return btoa(data);
}

function integerOptions(from, to, selected) {
  return Array.from({ length: to - from + 1 }, (_, i) => i + from)
    .map(n => `<option value="${n}" ${n === selected ? 'selected' : ''}>${n}</option>`).join('');
}

// The raw recovery credential is generated and displayed in this browser only.
// The server receives a digest to register, never the clear code in a response.
export async function generateRecovery() {
  if (!globalThis.crypto?.subtle) throw new Error('Use a secure browser connection to create a recovery code.');
  const hex = bytes => Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('');
  const raw = hex(crypto.getRandomValues(new Uint8Array(20)));
  const input = new TextEncoder().encode(`qd-recovery:${raw}`);
  const verifier = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', input)));
  return { display: raw.match(/.{5}/g).join('-'), verifier };
}

// Check the password once before requesting verification. The server binds
// each one-use code to these exact changes and the active administrator.
function confirmAdmin({ title, path, appRequired = false, fields = '', method = 'POST', values = {}, onDone, onClose }) {
  openDialog({
    title, confirm: 'Continue',
    body: `<div class="fields" data-pending>${fields}
      <label class="f">Current admin password<input class="in" type="password" name="current" autocomplete="current-password" required></label>
      ${appRequired ? '<label class="f">Fresh authenticator code<input class="in" name="appCode" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required></label>' : ''}
    </div><div class="fields" data-verification hidden></div>`,
    onSubmit: async (fd, form) => {
      if (!form.reportValidity()) return KEEP_DIALOG_OPEN;
      const data = Object.fromEntries(fd);
      if ('repeat' in data && data.next !== data.repeat) throw new Error('The new passwords must match.');
      delete data.repeat;
      const result = await api(path, { method, body: { ...values, ...data } });
      const dialog = form.closest('dialog');
      if (!form.isConnected || !dialog?.open) return KEEP_DIALOG_OPEN;
      if (result.step === 'email-otp') {
        const section = $('[data-verification]', form);
        const password = form.elements.namedItem('current');
        password.value = '';
        password.disabled = true;
        const app = form.elements.namedItem('appCode');
        if (app) { app.value = ''; app.disabled = true; }
        $('[data-pending]', form).hidden = true;
        section.hidden = false;
        section.innerHTML = `<p>Enter the code sent to your registered inbox. It expires in five minutes.</p>
          <label class="f">Email code<input class="in mono" type="text" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required></label>
          <p class="help">To change the details or request a new code, cancel and start again after a minute.</p>`;
        $('[data-ok]', form).textContent = 'Verify';
        $('input', section).focus();
        return KEEP_DIALOG_OPEN;
      }
      if (!result.ok && !result.security) throw new Error('Could not confirm this change. Refresh before trying again.');
      form.reset();
      if (result.notified === false) toast('Change saved. We could not send a security notice.', 'err');
      await onDone(result);
    },
  });
  const dialog = $('#dlg');
  const form = $('form', dialog);
  dialog.addEventListener('close', () => {
    form.reset();
    form.onsubmit = null;
    if (form.isConnected) form.remove();
    onClose?.();
  }, { once: true });
}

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
  return `<form class="u-mt-16px card" data-terms novalidate>
    <div class="setsec"><div><h3>Payment schedule</h3><p>How each invoice is split. Up to four milestones that add up to 100%. Leave a row empty to drop it. Changes apply to quotations sent from now on; ones already sent keep their terms.</p></div><div>
      <div class="ms-row ms-head" aria-hidden="true"><span>Milestone</span><span>Share</span><span>When it is due</span></div>
      ${rows.map((m, i) => `<div class="ms-row" data-ms="${i}" data-key="${esc(m.key || '')}">
        <input class="in" name="label" value="${esc(m.label)}" maxlength="30" placeholder="${i ? `Milestone ${i + 1}` : 'Advance'}" aria-label="Milestone ${i + 1} name">
        <div class="affix"><input class="in" name="pct" inputmode="numeric" value="${esc(m.pct)}" aria-label="Milestone ${i + 1} share in percent"><span>%</span></div>
        <input class="in" name="when" value="${esc(m.when)}" maxlength="80" placeholder="For example: on go-live" aria-label="When milestone ${i + 1} is due"></div>`).join('')}
      <p class="ms-sum" data-sum></p>
      <p class="help">Reminders use these terms automatically. “Net 14” means 14 days from the invoice date. For milestones such as “on go-live”, admins get a follow-up date, not a payment deadline.</p></div></div>
    <div class="setsec"><div><h3>Kick-off</h3><p>Shown to the client after they accept: when the kick-off call happens.</p></div><div class="formgrid">
      <label class="f"><span class="lbl">Kick-off call within</span><div class="affix"><select class="in" name="kickoffDays">${integerOptions(0, 30, terms.kickoffDays ?? 1)}</select><span>working days</span></div><span class="help">Counted from the first payment. 0 means the same day.</span></label>
    </div></div>
    <div class="setsec"><div><h3>Delivery estimate</h3><p>Weeks quoted to clients = total project hours ÷ (people × hours per day) ÷ 5 working days, rounded up, at least one week.</p></div><div class="formgrid">
      <label class="f"><span class="lbl">People working on a project</span><select class="in" name="people">${integerOptions(1, 200, team.people)}</select></label>
      <label class="f"><span class="lbl">Working hours per person per day</span><input class="in" name="hoursPerDay" inputmode="decimal" value="${esc(team.hoursPerDay)}"></label>
      <p class="u-gc-full_m-0 help" data-capacity></p>
    </div></div>
    <div class="savebar"><span class="muted"></span><button class="primary" type="submit">Save billing terms</button></div></form>`;
}

function paymentStatus(payment, demo) {
  const direct = payment.gateway === 'upi';
  const ready = direct ? !!payment.upiId : payment.razorpayReady;
  const name = direct ? (payment.bankFeed ? 'Direct UPI' : 'Manual UPI QR') : 'Razorpay QR';
  const label = demo ? 'Test only' : !ready ? 'Setup needed' : 'Configured';
  const info = demo ? 'Sample payee only. Do not send money.' : direct ?
    (ready ? `New codes use ${payment.upiId}.` : 'Save a receiving UPI ID below before showing a QR.') :
    ready ? 'Check merchant activation and webhook delivery before accepting live payments.' :
      'Razorpay setup is incomplete. You can select direct UPI for new requests.';
  return `<div class="payment-mode" data-qr-mode>
      <span class="member-icon">${I.qr}</span>
      <div><b>${name}</b><p>${esc(info)}${direct ? ' A payment report is not a receipt. Verify the deposit in your bank.' : ''}</p></div>
      <span class="member-state ${ready && !demo ? 'is-linked' : ''}">${label}</span>
    </div>`;
}

function connections({ demo, google, security, integrations, payment, isOwner }) {
  const state = (ready, missing = 'Setup needed') => demo ? 'Demo only' : ready ? 'Configured' : missing;
  const panel = (icon, title, badge, steps, link, label) => `
    <section class="card connection-card">
      <header><h2>${icon}${title}</h2><span class="member-state ${badge === 'Configured' ? 'is-linked' : ''}">${badge}</span></header>
      <ol>${steps.map(step => `<li>${step}</li>`).join('')}</ol>
      <a class="btn sm" href="${link}">${label} ${I.next}</a>
    </section>`;
  const reminderState = integrations.reminderStatus;
  const reminderLabel = {
    mail: 'Connect Resend', scheduler: 'Schedule needed', setup: 'Verify admins', suppressed: 'Delivery paused',
  }[reminderState];
  const email = panel(I.send, 'Resend email', state(security.mailReady), [
    'Verify your sending domain in <a href="https://resend.com/domains" target="_blank" rel="noopener noreferrer">Resend</a> and create a sending key for that domain.',
    'Set <code>RESEND_API_KEY</code> and <code>EMAIL_FROM</code> on the server. Use a sender on the verified domain, such as billing@yourcompany.com.',
    'Redeploy or restart the live server. In Security, choose <b>Check email delivery</b> and confirm the code in your inbox.',
  ], '#admin-security', 'Open Security');
  const reminders = panel(I.bell, 'Daily payment reminders', state(reminderState === 'configured', reminderLabel), [
    'On Vercel, set <code>CRON_SECRET</code> to a separate random value of at least 16 characters. Redeploy and check the daily job under Schedules. A running standalone Node server uses its own timer.',
    'The owner can grant the Admin role in Staff workspaces. Each admin signs in with Google and completes verification. No manual recipient list is needed.',
    'At 9:00 am IST, each verified owner and admin gets a private summary if invoices are unpaid. A preview never sends email.',
  ], '#reminders', 'Review reminders');
  const signIn = panel(I.shield, 'Google & workspace access', state(google.configured), [
    'In Google Cloud, use a Web application client. Add the exact HTTPS origin of your site under Authorized JavaScript origins.',
    'Set <code>GOOGLE_CLIENT_ID</code>, <code>GOOGLE_OWNER_EMAIL</code> and <code>PUBLIC_URL</code>. For initial setup, provision a private <code>QD_TOTP_KEY</code> (64 random hex characters). Keep the existing key on upgrades.',
    'After Google sign-in, admins verify their password and authenticator. Save each approved staff email to create a private workspace.',
  ], '#invite', 'Staff workspaces');
  const merchant = integrations.primary;
  const paymentSteps = [
    'For manual UPI, the owner saves the receiving UPI ID in Payments. Match the actual bank deposit before confirming a receipt.',
    ...(merchant ? [
      'For Razorpay, enable UPI QR Codes on the merchant account. Set <code>RAZORPAY_KEY_ID</code>, <code>RAZORPAY_KEY_SECRET</code> and <code>RAZORPAY_WEBHOOK_SECRET</code> on the server.',
      'Subscribe to <code>qr_code.credited</code> at your HTTPS site’s <code>/api/payments/razorpay</code> endpoint. Redeploy, select Razorpay for new codes and verify a test payment before going live.',
    ] : ['This business uses its own UPI destination. The installation’s Razorpay merchant is reserved for the original business.']),
  ];
  const payments = panel(I.qr, merchant ? 'Razorpay & manual UPI' : 'Manual UPI',
    state(merchant ? payment.razorpayReady : payment.upiId, merchant ? 'Razorpay not connected' : 'Add UPI ID'),
    paymentSteps, '#admin', isOwner ? 'Payment settings' : 'Payment terms');
  return `<section class="connections" data-connections>
    <div class="notice info"><strong>${demo ? 'Local preview. No live email, Google login or money transfer.' : 'Server configuration'}</strong>
      <p>Enter these settings only on the live server. On Vercel, use Project → Environment Variables → Production. Never paste keys into QuoteDesk. Configuration alone does not confirm delivery or settlement.</p>
    </div>
    ${email}${reminders}${signIn}${payments}
  </section>`;
}

function bindPaymentMode(form, payment) {
  const mode = form?.elements.namedItem('qrMode');
  if (!mode) return;
  const refresh = () => {
    const direct = mode.value === 'upi';
    const duration = form.elements.namedItem('qrSeconds');
    const short = duration.querySelector('[value="30"]');
    if (!direct && duration.value === '30') duration.value = '120';
    short.hidden = short.disabled = !direct;
    $('[data-upi-settings]', form).hidden = !direct;
    $('[data-payee-settings]', form).hidden = !direct;
    const refund = form.elements.namedItem('refundPolicy');
    if (refund) refund.closest('label').hidden = direct;
    const changed = mode.value !== payment.gateway;
    $('[data-mode-help]', form).textContent = changed ?
      'Applies after you save. Active requests keep their original method and destination.' :
      direct ? 'No Razorpay keys required. Match each deposit on your bank statement.' :
        'Uses the connected Razorpay merchant, not a direct UPI ID.';
  };
  mode.onchange = refresh;
  refresh();
}

function teamOptions(view, settings, confirmChange) {
  const { google, isOwner, security, demo } = settings;
  const input = $('[data-members]', view);
  const host = $('[data-staff-options]', view);
  const editor = $('[data-staff-add]', view);
  const person = editor.elements.namedItem('staff');
  const saved = new Map(google.profiles.map(profile => [profile.email, profile]));
  const choices = new Map(saved);
  const emails = () => [...new Set(input.value.toLowerCase().split(/[\n,]/).map(value => value.trim())
    .filter(value => value && value !== google.owner))];
  const memberFor = email => choices.get(email) || {
    email, role: 'staff', canDraft: true, canSeeInvoices: false,
  };
  const access = email => {
    const { role, canDraft, canSeeInvoices } = memberFor(email);
    return { email, role, scope: 'own', canDraft, canSeeInvoices };
  };
  const selected = () => {
    const members = emails();
    return { members, profiles: members.map(access) };
  };
  function render() {
    const members = emails();
    $('[data-member-count]', view).textContent = `${members.length} of 50`;
    host.innerHTML = members.slice(0, 50).map(email => {
      const grant = memberFor(email);
      const admin = grant.role === 'admin';
      const previous = saved.get(email);
      const ready = previous?.role === 'staff' && !admin;
      const state = !previous ? 'Save to create' : previous.role !== grant.role ? 'Role change pending' :
        previous.linked ? 'Signed in' : 'Awaiting sign-in';
      const role = isOwner ? `<label class="f member-role">Role
        <select class="in" data-member-role aria-label="Role for ${esc(email)}">
          <option value="staff">Staff</option><option value="admin" ${admin ? 'selected' : ''}>Admin</option>
        </select></label>` : `<span class="member-badge">${admin ? 'Admin' : 'Staff'}</span>`;
      const tools = ready ? `<div class="member-tools">
        <a class="btn sm" href="#invite-${esc(previous.workspaceId)}" data-review-space>View workspace ${I.next}</a>
        ${security.mailReady ? `<button type="button" class="ghostbtn sm" data-invite-staff>${I.send}Email invitation</button>` : ''}
      </div>` : '';
      return `<section class="staff-rule" data-member-email="${esc(email)}">
        <div class="member-top">
          <span class="member-icon" aria-hidden="true">${admin ? I.shield : esc(email[0]?.toUpperCase())}</span>
          <div class="member-id"><strong>${esc(email)}</strong>
            <small>${admin ? 'Business admin' : 'Private workspace'}${ready ? ` · ${previous.records} record${previous.records === 1 ? '' : 's'}` : ''}
              ${previous ? ` · Activity ID ${esc(previous.id.slice(0, 8))}` : ''}</small></div>
          <span class="member-state ${previous?.linked && previous.role === grant.role ? 'is-linked' : ''}">${state}</span>
          ${!admin || isOwner ? `<button class="iconbtn" type="button" data-remove-staff aria-label="Remove ${esc(email)}" title="Remove access">${I.trash}</button>` : ''}
        </div>
        <div class="member-controls">${role}
          ${admin ? '<div class="member-grant">Manages staff, billing and all business records. No ownership rights.</div>' :
            `<label class="f">Draft access<select class="in" data-staff-email="${esc(email)}" aria-label="Draft access for ${esc(email)}">
              <option value="own:1" ${grant.canDraft ? 'selected' : ''}>Create drafts for review</option>
              <option value="own:0" ${grant.canDraft ? '' : 'selected'}>Read only</option></select></label>
            <label class="check"><input type="checkbox" data-invoices ${grant.canSeeInvoices ? 'checked' : ''}> View own invoices</label>`}
          ${tools}
        </div>
      </section>`;
    }).join('') || `<div class="staff-empty">${I.member}<div><b>No members yet</b><p>Add a Google email above to create the first staff workspace.</p></div></div>`;
  }
  input.oninput = render;
  editor.onsubmit = event => {
    event.preventDefault();
    const email = person.value.trim().toLowerCase();
    const list = emails();
    if (!email || email === google.owner || list.includes(email)) return toast('Enter a new member email, not the owner address.', 'err');
    if (list.length >= 50) return toast('Up to 50 members are supported.', 'err');
    const role = editor.elements.namedItem('newRole')?.value || 'staff';
    choices.set(email, { ...memberFor(email), role });
    input.value = [...list, email].join('\n');
    editor.reset();
    render();
    host.querySelector('.staff-rule:last-child select')?.focus();
  };
  host.onchange = event => {
    const row = event.target.closest('.staff-rule');
    const email = row.dataset.memberEmail;
    const previous = memberFor(email);
    const role = $('[data-member-role]', row)?.value || previous.role;
    const canDraft = $('[data-staff-email]', row)?.value === 'own:1';
    const canSeeInvoices = $('[data-invoices]', row)?.checked === true;
    choices.set(email, { email, role, canDraft, canSeeInvoices });
    if (role !== previous.role) {
      render();
      host.querySelectorAll('[data-member-role]')[emails().indexOf(email)]?.focus();
    }
  };
  host.onclick = event => {
    const row = event.target.closest('.staff-rule');
    if (!row) return;
    const email = row.dataset.memberEmail;
    if (event.target.closest('[data-remove-staff]')) {
      choices.delete(email);
      input.value = emails().filter(item => item !== email).join('\n');
      render();
      return;
    }
    if (!event.target.closest('[data-invite-staff]')) return;
    const member = saved.get(email);
    if (member?.role !== 'staff') return;
    confirmChange({
      title: 'Email sign-in instructions?', path: '/api/admin/staff-invite',
      fields: `<p>To: <strong>${esc(email)}</strong></p><p>Includes the site link and Google sign-in instructions. No passwords or business records are shared. This does not save access changes.</p>
        ${demo ? '<p class="notice info">Demo only. No real email will be sent.</p>' : ''}`,
      values: { workspaceId: member.workspaceId },
      onDone: result => {
        if (!result.accepted) return toast('Invitation not confirmed. You can share the sign-in link instead.', 'err');
        toast(result.simulated ? 'Demo invitation simulated. No email sent.' : 'Invitation accepted for sending.');
      },
    });
  };
  const copy = $('[data-copy-signin]', view);
  if (copy) copy.onclick = async () => {
    const link = new URL('/?access=account#overview', location.origin).href;
    try {
      await navigator.clipboard.writeText(link);
      toast('Google sign-in link copied');
    } catch {
      openDialog({ title: 'Share this sign-in link', confirm: 'Done',
        body: `<input class="in" readonly aria-label="Sign-in link" value="${esc(link)}">` });
      $('#dlg input').select();
    }
  };
  render();
  return selected;
}

// An administrator reviews staff submissions without assuming the member's identity.
export async function staffReview(view, id) {
  const back = `<a class="btn sm" href="#invite">${I.back}Staff workspaces</a>`;
  view.innerHTML = '<p class="muted" role="status">Loading staff workspace…</p>';
  try {
    const workspace = await api('/api/admin/staff-workspace?id=' + encodeURIComponent(id));
    if (!view.isConnected) return;
    const { email, rows, canDraft, canSeeInvoices, company } = workspace;
    const drafts = rows.filter(row => ['needs_review', 'ready'].includes(row.status));
    view.innerHTML = `<div class="head staff-review-head"><div><h1>${esc(email)}</h1>
      <p>${esc(company)} · Staff workspace · Admin view</p></div>${back}</div>
      <section class="card staff-review"><div class="team-intro"><div>
        <h2>${rows.length} record${rows.length === 1 ? '' : 's'} · ${drafts.length} awaiting review</h2>
        <p>Staff access: ${canDraft ? 'Create drafts for review' : 'Read only'} · ${canSeeInvoices ? 'Own invoices visible' : 'Invoices hidden'}</p>
        </div><span class="member-state is-linked">${I.shield}Admin review</span></div>
        ${rows.map(row => `<a class="staff-record" href="#quote-${encodeURIComponent(row.id)}">
          <div><strong>${esc(row.client)}</strong><small>${esc(row.invoice || row.number)} · ${esc(fmtDate(row.createdAt))}</small></div>
          ${status(row.status)}<strong>${inr(row.total)}</strong>${I.next}</a>`).join('') ||
          '<p class="muted">No records yet. Submissions from this member will appear here.</p>'}
      </section>`;
  } catch (error) {
    view.innerHTML = `<section class="card"><p>${esc(error.message)}</p>${back}</section>`;
  }
}

function transactions(data) {
  if (!data.total) return '<p class="muted">No matching invoice or payment events.</p>';
  return `<div class="scroll"><table class="list"><thead><tr><th>When</th><th>Document</th><th>Event</th><th>Source</th><th>Amount</th></tr></thead>
    <tbody>${data.rows.map(row => `<tr><td>${esc(fmtDateTime(row.at))}</td>
      <td><a href="/api/quotes/${encodeURIComponent(row.quoteId)}/invoice" target="_blank" rel="noopener">${esc(row.invoice)} ↗</a>
      <br><a href="#quote-${encodeURIComponent(row.quoteId)}">${esc(row.number)}</a></td>
      <td>${esc(row.event.replaceAll('-', ' '))}</td><td>${esc(row.actor)}</td><td>${bankAmount(row.amount)}</td></tr>`).join('')}</tbody></table></div>`;
}

function accountPanel(a) {
  return `<section class="card account-panel"><h2>Admin sessions</h2>
    <p class="muted">Closing a page or signing out here does not cancel a payment on another screen. Changing your password ends other admin sessions.</p>
    ${a.devices.map(d => `<div class="account-event"><strong>${esc(d.label)} ${d.current ? '· This device' : ''}</strong>
      <span>Signed in ${esc(fmtDateTime(d.signedIn))}</span><span>Last active ${esc(fmtDateTime(d.lastActive))}</span></div>`).join('')}
    <h3>Account changes</h3>
    ${a.notices.map(row => `<div class="account-event"><strong>${esc(row.text)}</strong><span>${esc(fmtDateTime(row.at))}</span>
      <span>${row.device ? 'Session ' + esc(row.device) : 'Account recovery'}</span></div>`).join('') || '<p class="muted">No recent changes to sign-in, staff or payment details.</p>'}</section>`;
}

async function loadActivity(view, financial) {
  const result = $('[data-activity-rows]', view);
  const form = $('[data-activity-form]', view);
  const section = financial ? 'transactionFilter' : 'auditFilter';
  const saved = recall(section);
  form.elements.namedItem('filter').value = saved?.query || '';
  let version = 0;
  async function page(n) {
    const id = ++version;
    const params = new URLSearchParams({ filter: form.elements.namedItem('filter').value, page: n });
    try {
      if (financial) params.set('view', 'transactions');
      const data = await api('/api/admin/activity?' + params);
      if (id !== version || !result.isConnected) return;
      remember(section, { query: params.get('filter'), page: data.page });
      result.innerHTML = `<div class="savebar"><span>${data.total} records · page ${data.page}</span><div>
        <button type="button" data-prev class="btn sm" ${data.page <= 1 ? 'disabled' : ''}>Previous</button>
        <button type="button" data-next class="btn sm" ${data.page * 40 >= data.total ? 'disabled' : ''}>Next</button></div></div>
        ${financial ? transactions(data) : `<div class="scroll"><table class="list"><thead><tr><th>Completed</th><th>Action</th><th>Actor · session</th><th>Network</th><th>Outcome</th></tr></thead>
        <tbody>${data.rows.map(row => `<tr><td>${esc(fmtDateTime(row.at))}<br><small>${Math.max(0, Date.parse(row.at) - Date.parse(row.started))} ms</small></td>
        <td>${esc(row.action)}<br><small>${esc(row.record || '')}</small></td><td>${esc(row.actor)}</td><td>${esc(row.ip || '—')}</td><td>${esc(row.outcome)}</td></tr>`).join('')}</tbody></table></div>`}`;
      $('[data-prev]', result).onclick = () => page(data.page - 1);
      $('[data-next]', result).onclick = () => page(data.page + 1);
    } catch (err) { result.textContent = err.message; }
  }
  form.onsubmit = e => { e.preventDefault(); page(1); };
  await page(saved?.page || 1);
}

export async function admin(view, { sub, setRateCard }) {
  let [a, rc] = await Promise.all([api('/api/admin/settings'), api('/api/ratecard')]);
  const confirmChange = options => confirmAdmin({ ...options, appRequired: a.security.authenticator && options.path !== '/api/admin/test-delivery' });
  const staticSetup = sub === 'business-static';
  const directInvite = sub === 'invite';
  const tabs = [['payments', 'Payments'], ['business', 'Business details'], ['workspace', 'Staff workspaces'],
    ['connections', 'Connections'], ['transactions', 'Transactions'], ['security', 'Security'], ['activity', 'Activity']];
  const tab = directInvite ? 'workspace' : staticSetup ? 'business' : tabs.some(([key]) => key === sub) ? sub : 'payments';

  function draw() {
    // Password and a fresh app code are mandatory. The optional email step needs working mail.
    const verified = !a.security.emailOtp || a.security.mailReady;
    const locked = verified ? '' : '<p class="notice info">Set up email delivery to change the receiving account, staff access or password.</p>';
    let inner = '';
    if (tab === 'connections') {
      inner = connections(a);
    } else if (tab === 'payments') {
      const p = a.payment;
      inner = !a.isOwner ? `<section class="card"><h2>Payment settings</h2>
        <p class="muted">Only the workspace owner can change the receiving account or refund policy. Manage invoice milestones below.</p></section>${termsForm(rc)}` :
        `<form class="card" data-form novalidate>
        ${locked}${paymentStatus(p, a.demo)}
        <div class="setsec"><div><h3>Payment QR codes</h3><p>One active code per invoice. Existing codes keep their original receiving account.</p>
          <a href="#admin-connections">Payment setup guide</a></div><div class="formgrid">
          <label class="f u-gc-full"><span class="lbl">Payment method for new QRs</span>
            <select class="in" name="qrMode" ${verified ? '' : 'disabled'}>
              <option value="upi" ${p.gateway === 'upi' ? 'selected' : ''}>Direct UPI · ${p.bankFeed ? 'Bank matching' : 'Manual bank verification'}</option>
              <option value="razorpay" ${p.gateway === 'razorpay' ? 'selected' : ''} ${p.razorpayReady || p.gateway === 'razorpay' ? '' : 'disabled'}>Razorpay${p.razorpayReady ? '' : ' · Setup required'}</option>
            </select><span class="help" data-mode-help></span>
          </label>
          <label class="f" data-upi-settings><span class="lbl">Receiving UPI ID</span><input class="in mono" name="upiId" ${verified ? '' : 'readonly'} value="${esc(p.upiId)}" placeholder="business@okhdfcbank" autocomplete="off"><span class="help">${p.pendingDirect ? `${p.pendingDirect} unresolved code(s) keep their original receiving account.` : 'Use the ID linked to your business bank account.'}</span></label>
          <label class="f" data-payee-settings><span class="lbl">Name shown to the payer</span><input class="in" name="payeeName" ${verified ? '' : 'readonly'} value="${esc(p.payeeName)}" placeholder="Your business name"></label>
          <label class="f"><span class="lbl">QR display time</span><select class="in" name="qrSeconds">
            <option value="30" ${p.qrSeconds === 30 ? 'selected' : ''}>30 seconds</option>
            ${Array.from({ length: 9 }, (_, i) => `<option value="${(i + 2) * 60}" ${p.qrMinutes === i + 2 ? 'selected' : ''}>${i + 2} minutes</option>`).join('')}
          </select><span class="help">One code at a time. Check the last payment before issuing another.</span></label>
          ${p.razorpayReady || p.gateway === 'razorpay' ? `<label class="f"><span class="lbl">Extra captured payments on the same QR</span>
            <select class="in" name="refundPolicy" ${verified ? '' : 'disabled'}><option value="review">Review in Razorpay</option>
            <option value="verified" ${p.refundsConfigured ? '' : 'disabled'} ${p.autoRefund ? 'selected' : ''}>Refund verified duplicates only</option></select>
            <span class="help">${p.refundsConfigured ? 'Only a later, fully verified charge can be refunded. The first payment stays booked.' : 'Requires merchant approval and server configuration. Extra charges stay in review.'}</span></label>` : ''}
        </div></div>
        <div class="savebar"><span class="muted"></span><button class="primary" type="submit">Save payment settings</button></div></form>
        ${termsForm(rc)}`;
    } else if (tab === 'business') {
      const c = a.company;
      const f = (k, label, ph, help = '') => `<label class="f"><span class="lbl">${label}</span><input class="in" name="${k}" value="${esc(c[k])}" placeholder="${ph}">${help ? `<span class="help">${help}</span>` : ''}</label>`;
      inner = `<form class="card" data-form novalidate>
        <div class="setsec"><div><h3>Your business details</h3><p>Printed on quotations and invoices. Set up your services below, then start billing without waiting for a client form.</p></div><div class="formgrid">
          ${f('name', 'Business name', 'Your company name')}${f('gstin', 'GSTIN', '27ABCDE1234F1Z5', '15 characters, printed on tax invoices')}
          ${f('email', 'Contact email', 'accounts@yourcompany.com', 'Client replies go here')}${f('phone', 'Phone', '+91 98765 43210')}
          <label class="u-gc-full f"><span class="lbl">Address</span><input class="in" name="address" value="${esc(c.address)}" placeholder="Office address, city, PIN"></label>
        </div></div>
        <div class="savebar"><span class="muted"></span><button class="primary" type="submit">Save business details</button></div></form>${serviceSetup(rc)}${ownerCard(a.owner)}`;
    } else if (tab === 'workspace') {
      inner = `<section class="card staff-panel">
        <div class="team-intro"><div><h2>${I.member}Add a member</h2>
          <p>Only admins can grant access to <strong>${esc(a.company.name)}</strong>.</p></div>
          <div class="team-owner"><small>Owner</small><strong>${esc(a.google.owner || 'Not set')}</strong></div></div>
        ${a.google.configured ? '' : '<p class="help">Google sign-in must be connected for team access.</p>'}
        ${locked}
        <form class="staff-add" data-staff-add>
          <label class="f">Google account email<input class="in" name="staff" type="email" placeholder="name@company.com" maxlength="254" required></label>
          ${a.isOwner ? `<label class="f member-role">Role<select class="in" name="newRole">
            <option value="staff">Staff</option><option value="admin">Admin</option></select></label>` : ''}
          <button type="submit" class="btn">${I.plus}Add member</button>
        </form>
        <p class="help">Save to create a private workspace for each staff email. Staff use their own Google sign-in, never your password.
          ${a.isOwner ? 'An Admin can manage all business records and staff.' : 'Only the owner can appoint another admin.'}</p>
        <details ${a.isOwner ? '' : 'hidden'}><summary>Enter multiple email addresses</summary><label class="f">One per line<textarea class="in" data-members rows="3">${esc(a.google.members.join('\n'))}</textarea></label></details>
        <div class="team-list-head"><h3>Members <span data-member-count></span></h3>
          ${a.demo ? '<span>Demo · No live emails</span>' : `<button class="ghostbtn sm" type="button" data-copy-signin>${I.ext}Copy sign-in link</button>`}</div>
        <div data-staff-options></div>
        <div class="savebar"><span class="muted">${a.demo ? 'Use sample emails only. Demo changes stay on this computer.' :
          a.security.mailReady ? 'Save access first. Then use Email invitation or share the sign-in link.' : 'Save access and share the sign-in link. Email delivery is not connected.'}</span>
          <button class="primary" type="button" data-members-save ${verified ? '' : 'disabled'}>${I.check}Save team access</button></div></section>`;
    } else if (tab === 'transactions') {
      inner = `<section class="card"><h2>Transactions</h2>
        <p class="muted">All recorded invoice, payment and return events, newest first. Only recorded payments count as receipts. A return entry does not send money.</p>
        <form class="row2" data-activity-form><input class="in" type="search" name="filter" maxlength="64" aria-label="Search transactions" placeholder="Invoice, quote, source or event"><button class="btn">Search</button></form>
        <div data-activity-rows aria-live="polite">Loading…</div></section>`;
    } else if (tab === 'activity') {
      inner = `<section class="card"><h2>Workspace activity · 30 days</h2>
        <p class="muted">Saved changes, unsuccessful workspace edits and account actions, not page views. Session labels distinguish devices. Staff IDs appear under Workspace. Network addresses are masked.</p>
        <form class="row2" data-activity-form><input class="in" type="search" name="filter" maxlength="64" aria-label="Filter activity" placeholder="Quote number, action or actor"><button type="submit" class="btn">Search</button></form>
        <div data-activity-rows aria-live="polite">Loading…</div></section>`;
    } else if (tab === 'security') {
      const s = a.security;
      const recoveryHint = s.recoverySet
        ? `Your saved recovery code expires ${esc(fmtDateTime(s.recoveryExpiresAt))}.`
        : 'No active recovery code. Save one before you need it.';
      inner = `<section class="card"><div class="setsec"><div><h3>Google sign-in &amp; two-factor authentication</h3>
          <p><strong>Authenticator linked</strong></p>${locked}
          <p>Use your verified Google account, admin password and a fresh app code to sign in. Sensitive changes also require a fresh code.</p>
          <p>${s.emailOtp ? 'Extra email verification is enabled.' : 'Your inbox receives account notices. Automatic payment reminders go to verified owners and admins.'}</p>
          ${a.demo || !s.mailReady ? `<p>${a.demo ? 'The demo cannot send a real verification email.' : 'Connect a verified Resend sender to enable recovery and notifications.'} <a href="#admin-connections">Email setup guide</a></p>` : ''}
          ${s.deliveryCheckedAt ? `<p>Last test confirmed ${esc(fmtDateTime(s.deliveryCheckedAt))}</p>` : ''}
          <button type="button" class="u-mt-12px btn sm" data-test-mail ${s.mailReady && !a.demo ? '' : 'disabled'}>Check email delivery</button>
        </div><div>
          <dl class="kv"><dt>Google account</dt><dd>${esc(s.email || '')}</dd>
          <dt>Password changed</dt><dd>${s.passwordChangedAt ? esc(fmtDateTime(s.passwordChangedAt)) : '—'}</dd><dt>Active admin sessions</dt><dd>${s.activeSessions}</dd></dl>
          <p class="muted">Admin access ends after 30 minutes of inactivity or when the linked Google session ends, whichever comes first.</p>
          <div class="u-d-flex_gap-8px_fw-wrap_mt-16px"><button class="btn" data-pw ${verified ? '' : 'disabled'}>Change password</button><button class="btn" data-all>${I.logout}Sign out all admin sessions</button></div></div></div>
        </section>
        <section class="u-mt-16px card"><h2>Forgot password or lost your authenticator?</h2>
          <p class="muted">${recoveryHint} Keep it separate from your password. Use it once with Google and a code from your inbox to reset the password and re-link your authenticator.</p>
          <button class="btn" data-create-backup ${s.mailReady ? '' : 'disabled'}>${s.recoverySet ? 'Replace' : 'Create'} recovery code</button>
          <div data-recovery-result role="status"></div></section>
        ${accountPanel(a)}
        <section class="u-mt-16px card"><h2>Business email delivery</h2>
          <p class="muted">${esc(a.deliveries.pending)} pending · ${esc(a.deliveries.due)} ready to retry</p>
          <p class="help">Retry one due message using its original delivery reference. After three retries or 23 hours, check the provider before sending a new message. Sign-in codes are never queued.</p>
          <div class="verify-b"><button type="button" class="btn" data-retry-mail ${a.deliveries.due ? '' : 'disabled'}>Retry next due email</button>
          <button type="button" class="btn" data-refresh-mail>Refresh status</button></div>
        </section>
        <section class="u-mt-16px card"><h2>Financial activity</h2><a href="#admin-transactions">Browse all transactions →</a>
          <p class="help">Recent invoice, payment and refund events. Reconciliation events are not additional revenue.</p>
          ${a.financialHistory.length ? `<div class="scroll"><table class="list"><thead><tr><th>When</th><th>Invoice</th><th>Activity</th><th>Source</th><th>Amount</th></tr></thead>
            <tbody>${a.financialHistory.map(row => `<tr><td>${esc(fmtDateTime(row.at))}</td><td>${esc(row.invoice)}</td><td>${esc(row.event.replaceAll('-', ' '))}</td><td>${esc(row.actor)}</td><td class="num">${Number.isInteger(row.amount) ? inr(row.amount) : bankAmount(row.amount)}</td></tr>`).join('')}</tbody></table></div>`
            : '<p class="muted">New financial events will appear here.</p>'}
        </section>
        ${a.isOwner ? `<section class="u-mt-16px card"><h2>Business backup</h2>
          <p class="muted">Save an encrypted copy of client details, rate card, quotations, invoices and payments. No sign-in data or payment links. Use managed database backups for full recovery.</p>
          ${a.archiveStatus ? `<div class="owner-health" data-storage-status>
            <div><span>Database</span><strong>${esc(a.integrations.storage)}</strong></div>
            <div><span>Scheduled copy</span><strong>${!a.archiveStatus.days ? 'Off · manual only' : a.archiveStatus.due ? 'Due · not verified' : 'Last run verified'}</strong></div>
            <div><span>Auto-delete</span><strong>${a.archiveStatus.policy === 'prune' ? 'Eligible drafts only' : 'Off'}</strong></div>
          </div><form class="fields" data-retention>
            <label class="f">Scheduled backup<select class="in" name="policy">
            <option value="manual">Manual copies only</option>
            <option value="daily" ${a.archiveStatus.policy === 'daily' ? 'selected' : ''}>Daily · keep records</option>
            <option value="weekly" ${a.archiveStatus.policy === 'weekly' ? 'selected' : ''}>Every 7 days · keep records</option>
            <option value="backup" ${a.archiveStatus.policy === 'backup' ? 'selected' : ''}>Every 30 days · keep records</option>
            ${a.integrations.databaseArchives ? `<option value="prune" ${a.archiveStatus.policy === 'prune' ? 'selected' : ''}>Every 30 days · clean up discarded drafts</option>` : ''}</select></label>
            <p class="help">Saving a preference does not run a backup. An operator must schedule the worker and configure a private destination. ${a.integrations.storage === 'Local files' ? 'Stop the local server before a file backup. ' : ''}A local sync folder does not confirm cloud delivery. Cleanup needs a verified database copy and separate operator approval. Sent documents, invoices and payments stay protected.</p>
            ${a.archiveStatus.policy !== 'manual' && a.archiveStatus.due ? '<p class="notice">A verified backup is due. Check the worker or make a manual copy now.</p>' : ''}
            <p class="help">${a.archiveStatus.last ? `Last verified: ${esc(fmtDateTime(a.archiveStatus.last.at))} · ${esc(a.archiveStatus.last.target)}.${a.archiveStatus.next ? ` Next due ${esc(fmtDateTime(a.archiveStatus.next))}.` : ''}` : 'No scheduled copy verified yet.'} Eligible drafts: ${a.archiveStatus.eligible}.</p>
            <button class="btn sm" type="submit">Save backup preference</button></form>` : ''}
          <div class="verify-b"><button class="btn" data-export-business>Create backup</button><button class="btn" data-check-business>Check a backup</button>
            ${a.integrations.databaseArchives ? '<button class="btn" data-database-files>Database copies</button>' : ''}</div></section>` : ''}
        <section class="u-mt-16px card"><h2>Security log</h2>${a.audit.length ? `<div class="scroll"><table class="list"><thead><tr><th>When</th><th>Event</th><th>Details</th><th>Network</th></tr></thead><tbody>
          ${a.audit.map((x) => `<tr><td class="u-ws-nowrap mono">${esc(fmtDateTime(x.at))}</td><td>${x.type === 'login_failed' ? `<span class="u-c-neg">${esc(AUDIT[x.type])}</span>` : esc(AUDIT[x.type] || x.type)}</td><td class="muted">${esc(x.text)}</td><td class="mono muted">${esc(x.ip)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">Nothing yet.</p>'}</section>`;
    }
    view.innerHTML = directInvite ? `<div class="head"><div><h1>Staff workspaces</h1><p>Each staff member sees only their work. Admins can review all submissions.</p></div></div>${inner}` :
      `<div class="head"><div><h1>Admin</h1><p>Your business, rates, billing and records.</p></div></div>
      <nav class="tabs admin-tabs" aria-label="Admin sections">${tabs.map(([k, l]) => `<a href="#admin${k === 'payments' ? '' : '-' + k}" class="${tab === k ? 'on' : ''}">${l}</a>`).join('')}</nav>${inner}`;
    bind();
  }

  function bind() {
    if (tab === 'connections') return;
    if (tab === 'activity' || tab === 'transactions') return loadActivity(view, tab === 'transactions');
    bindServiceSetup(view, updated => {
      rc = updated;
      setRateCard(updated);
    }, quickAdd);
    if (staticSetup) {
      const starter = $('[data-owner-service] [name=starter]', view);
      const item = Array.from(starter.options).find(option => option.text === 'Static website');
      if (item) {
        starter.value = item.value;
        starter.dispatchEvent(new Event('change'));
        requestAnimationFrame(() => { if (starter.isConnected) starter.closest('form').scrollIntoView({ block: 'center' }); });
      }
    }
    bindOwner(view, values => confirmChange({
      title: 'Save private business details?', path: '/api/admin/owner', values,
      onDone: result => { a = result; draw(); toast('Private details saved'); },
    }));
    async function refreshMail(retry) {
      const buttons = view.querySelectorAll('[data-retry-mail], [data-refresh-mail]');
      buttons.forEach(button => { button.disabled = true; });
      try {
        if (retry) {
          const result = await api('/api/admin/mail/retry', { method: 'POST' });
          const labels = { none: 'No retry is due.', accepted: 'Email submitted.', queued: 'Waiting to retry.', held: 'Delivery on hold. Check the provider.' };
          toast(labels[result.status] || 'Delivery status updated.');
        }
        a = await api('/api/admin/settings');
        if (view.isConnected) draw();
      } catch (error) {
        toast(error.message, 'err');
        buttons.forEach(button => { button.disabled = false; });
      }
    }
    $('[data-retry-mail]', view)?.addEventListener('click', () => refreshMail(true));
    $('[data-refresh-mail]', view)?.addEventListener('click', () => refreshMail(false));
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
    const archivePhrase = '<label class="f">Backup passphrase<input class="in" type="password" name="phrase" autocomplete="off" minlength="16" required></label>';
    $('[data-export-business]', view)?.addEventListener('click', () => {
      let ready = null;
      openDialog({
        title: 'Create encrypted business backup', confirm: 'Encrypt and save',
        body: `<div data-backup-fields><p>Use a separate passphrase of at least 16 characters. Keep it safe. It cannot be recovered.</p>
          <label class="f">Save to<select class="in" name="destination">
            <option value="device">Download to this device</option>
            <option value="drive">Drive or Files · choose on this device</option>
            ${a.integrations.databaseArchives ? '<option value="database">Private database + download · newest 7 copies</option>' : ''}
          </select></label>
          <label class="f">Admin password<input class="in" name="current" type="password" autocomplete="current-password" required></label>${archivePhrase}
          <label class="f">Confirm passphrase<input class="in" name="repeat" type="password" autocomplete="off" required></label></div>`,
        onSubmit: async (fd, form) => {
          if (ready) {
            try { await shareBackup(ready); }
            catch (error) {
              if (error.name === 'AbortError') return KEEP_DIALOG_OPEN;
              downloadFile(ready);
              toast('Sharing unavailable. Move the download to your private storage.');
            }
            return;
          }
          if (!form.reportValidity()) return KEEP_DIALOG_OPEN;
          const phrase = fd.get('phrase');
          if (phrase.length < 16 || phrase === fd.get('current')) throw new Error('Use a separate passphrase of at least 16 characters.');
          if (phrase !== fd.get('repeat')) throw new Error('The backup passphrases do not match.');
          const records = await api('/api/admin/backup', { method: 'POST', body: { current: fd.get('current') } });
          const archive = await pack(records, phrase);
          if (!form.isConnected || !form.closest('dialog')?.open) return;
          const file = new File([archive], `quotedesk-${records.at.slice(0, 10)}.qdb`, { type: 'application/octet-stream' });
          if (fd.get('destination') === 'drive') {
            form.reset();
            ready = file;
            $('[data-backup-fields]', form).textContent = 'Encrypted and ready. Choose your private Drive or Files destination. If sharing is unavailable, save the download and move it there.';
            $('[data-ok]', form).textContent = 'Choose destination';
            return KEEP_DIALOG_OPEN;
          }
          const database = fd.get('destination') === 'database';
          if (database) {
            const ciphertext = await encodeBackup(file);
            await api('/api/admin/archives', { method: 'POST', body: { ciphertext } });
          }
          form.reset();
          downloadFile(file);
          toast(database ? 'Encrypted copy saved to the database. Verify your download.' : 'Verify the downloaded file before storing it.');
        },
      });
      const dialog = $('#dlg');
      const active = dialog.querySelector('form');
      dialog.addEventListener('close', () => {
        ready = null;
        active.reset();
        active.remove();
      }, { once: true });
    });
    $('[data-database-files]', view)?.addEventListener('click', async () => {
      try {
        const files = await api('/api/admin/archives');
        if (!view.isConnected) return;
        if (!files.length) return toast('No encrypted database copies yet.');
        openDialog({
          title: 'Encrypted database copies', confirm: 'Download',
          body: `<label class="f">Saved backup<select class="in" name="archive">${files.map(row =>
            `<option value="${esc(row.id)}">${esc(fmtDateTime(row.at))} · ${esc(row.id.slice(0, 8))}</option>`).join('')}</select></label>
            <p>Only the seven newest copies are kept. Download and use Check a backup to verify a file. This never overwrites the database.</p>`,
          onSubmit: async fd => {
            const id = fd.get('archive');
            const { ciphertext } = await api('/api/admin/archives/download', { method: 'POST', body: { id } });
            const bytes = Uint8Array.from(atob(ciphertext), value => value.charCodeAt(0));
            downloadFile(new File([bytes], `quotedesk-${id.slice(0, 8)}.qdb`, { type: 'application/octet-stream' }));
          },
        });
      } catch (error) { toast(error.message, 'err'); }
    });
    $('[data-retention]', view)?.addEventListener('submit', e => {
      e.preventDefault();
      const policy = e.target.policy.value;
      confirmChange({ title: 'Update scheduled backup preference?', path: '/api/admin/retention', values: { policy },
        fields: policy === 'prune' ? '<p>Only drafts discarded at least 30 days ago with no delivery, approval, billing or payment history qualify. This requires a verified database archive.</p>' : '',
        onDone: result => { a = result; draw(); toast('Preference saved. Check worker status here after its next run.'); },
      });
    });
    $('[data-check-business]', view)?.addEventListener('click', () => openDialog({
      title: 'Check a backup', confirm: 'Verify locally',
      body: `<p>This browser checks the encrypted file. For current backups it also checks totals and matches journal entries to invoices and payments. Nothing is uploaded or restored.</p>
        <label class="f">Backup file<input class="in" name="file" type="file" accept=".qdb" required></label>${archivePhrase}`,
      onSubmit: async (fd, form) => {
        const result = await verifyArchive(fd.get('file'), fd.get('phrase'));
        form.reset();
        toast(result.reconciled
          ? `Verified ${fmtDateTime(result.at)}: ${result.invoices} invoices, ${result.payments} payments, ${inr(result.paid)} received.`
          : `Legacy file opened: ${result.quotes} quotations. No reconciliation totals in this version.`);
      },
    }));
    $('[data-test-mail]', view)?.addEventListener('click', () => confirmChange({
      title: 'Confirm delivery to your admin inbox', path: '/api/admin/test-delivery',
      onDone: async () => {
        a = await api('/api/admin/settings');
        draw();
        toast('Test email received and confirmed.');
      },
    }));
    $('[data-create-backup]', view)?.addEventListener('click', async () => {
      try {
        const generated = await generateRecovery();
        const hostBefore = $('[data-recovery-result]', view);
        if (!hostBefore) return;
        hostBefore.replaceChildren();
        confirmChange({
          title: 'Create a single-use recovery code', path: '/api/admin/recovery-code',
          fields: '<p>Your previous code will stop working after verification. Have your password manager ready.</p>',
          values: { verifier: generated.verifier },
          onClose: () => { generated.display = ''; },
          onDone: result => {
            a.security.recoverySet = true;
          const linkButton = $('[data-app-change]', view);
          if (linkButton && a.security.appAvailable) linkButton.disabled = false;
            a.security.recoveryExpiresAt = result.expiresAt;
            draw();
            const host = $('[data-recovery-result]', view);
            host.innerHTML = `<div class="notice info"><b>Save in a password manager. Shown once for one minute.</b>
              <p><code class="u-ow-anywhere" data-display></code></p>
              <button type="button" class="btn sm" data-hide-code>Saved · hide code</button></div>`;
            $('[data-display]', host).textContent = generated.display;
            const hide = () => host.replaceChildren();
            $('[data-hide-code]', host).onclick = hide;
            setTimeout(hide, 60000);
          },
        });
      } catch (ex) { toast(ex.message, 'err'); }
    });
    const getTeam = tab === 'workspace' ? teamOptions(view, a, confirmChange) : null;
    if (directInvite) $('[data-staff-add] [name=staff]', view)?.focus({ preventScroll: true });
    $('[data-members-save]', view)?.addEventListener('click', () => {
      const pendingEmail = $('[data-staff-add] [name=staff]', view);
      if (pendingEmail.value.trim()) {
        pendingEmail.form.requestSubmit();
        if (pendingEmail.value.trim()) return;
      }
      const { members, profiles } = getTeam();
      const admins = profiles.filter(row => row.role === 'admin');
      const staff = profiles.filter(row => row.role === 'staff');
      const removed = a.google.members.filter(email => !members.includes(email));
      if (members.length > 50) return toast('Up to 50 members are supported.', 'err');
      confirmChange({
        title: 'Save team access?', path: '/api/admin/google-members', method: 'PUT',
        fields: `<p>Apply to <strong>${esc(a.company.name)}</strong> only. Each staff member will have a private workspace.</p>
          ${staff.length ? `<p>Staff (${staff.length}): ${staff.map(member => esc(member.email)).join(', ')}</p>` : ''}
          ${removed.length ? `<p class="notice">Remove access: ${removed.map(esc).join(', ')}. Business records will be retained.</p>` : ''}
          ${admins.length ? `<p>Admin: ${admins.map(member => esc(member.email)).join(', ')}</p>` : ''}`,
        values: { members, profiles, expectedVersion: a.google.version },
        onDone: result => {
          a = result;
          draw();
          toast('Access saved. Staff workspaces are ready.');
        },
      });
    });
    const form = $('[data-form]', view);
    if (tab === 'payments') bindPaymentMode(form, a.payment);
    if (form) form.addEventListener('submit', e => {
      e.preventDefault();
      const values = Object.fromEntries(new FormData(form));
      const payments = tab === 'payments';
      if (payments) {
        values.expectedVersion = a.payment.version;
        if (values.qrMode !== a.payment.gateway && values.qrMode === 'upi' && !values.upiId.trim()) {
          return toast('Enter the receiving UPI ID before switching to direct UPI.', 'err');
        }
      }
      if (payments && values.upiId && !/^[a-z0-9._-]{2,64}@[a-z][a-z0-9.-]{1,40}$/i.test(values.upiId.trim())) {
        return toast('UPI ID should look like name@bank', 'err');
      }
      confirmChange({
        title: payments ? 'Save payment settings?' : 'Save business details?',
        fields: payments ? `<p>New payment requests: <strong>${values.qrMode === 'razorpay' ? 'Razorpay' : values.upiId.trim() ? 'UPI · ' + esc(values.upiId.trim()) : 'No receiving ID'}</strong>. Existing requests will not change.</p>` : '',
        path: payments ? '/api/admin/payment' : '/api/admin/company', method: 'PUT', values,
        onDone: result => {
          a = result;
          if (!payments) window.dispatchEvent(new Event('quotedesk-workspaces-updated'));
          toast(payments ? 'Payment settings saved' : 'Business details saved. New emails and invoices use them.');
          draw();
        },
      });
    });
    $('[data-pw]', view)?.addEventListener('click', () => confirmChange({
      title: 'Change password', path: '/api/admin/password',
      fields: `<label class="f">New password<input class="in" type="password" name="next" autocomplete="new-password" minlength="12" maxlength="256" required>
        <span class="help">Use 12–256 characters with letters and numbers. Choose a unique password.</span></label>
        <label class="f">Confirm new password<input class="in" type="password" name="repeat" autocomplete="new-password" required></label>`,
      onDone: async () => {
        toast('Password changed');
        a = await api('/api/admin/settings');
        draw();
      },
    }));
    $('[data-all]', view)?.addEventListener('click', () => openDialog({
      title: 'Sign out all admin sessions?',
      body: '<p>This ends admin access on all devices, including this one. Staff and customer sign-ins stay active.</p>',
      confirm: 'Sign out all admin sessions', danger: true,
      onSubmit: async () => { await api('/api/admin/logout-all', { method: 'POST' }); location.reload(); },
    }));
  }
  draw();
}
