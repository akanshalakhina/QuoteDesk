import { exportMenu } from '../export.js';
import { api, $, esc, fmtDate, fmtDateTime, I, inr, openDialog } from '../ui.js';

function deliveryNote({ recipients = [], status, pending, paused, last, simulated }, preview) {
  const active = status === 'configured';
  const reason = {
    setup: 'Waiting for an owner or admin to finish account verification.',
    mail: 'Email sending is not connected. The server needs a verified sender.',
    suppressed: 'Email delivery is paused. Check the delivery settings.',
    scheduler: 'Ask your site operator to connect the daily schedule. There’s no code or password to enter here.',
    configured: 'Every day at 9:00 am IST while invoices are unpaid.',
  };
  const result = last?.state === 'accepted' ? 'Accepted for sending' :
    last?.state === 'pending' ? 'Preparing emails' : 'Delivery not confirmed';
  const sent = last?.attempted > 1 ? ` · ${last.accepted} of ${last.attempted} inboxes` : '';
  const addresses = recipients.map(esc).join(' · ');
  const state = simulated ? 'Preview only' : !active ? 'Setup needed' : 'Scheduled';
  return `<section class="rem-delivery" aria-label="Automatic email reminders">${I.bell}
    <div class="rem-automatic">
      <div class="rem-title"><strong>Automatic email reminders</strong>
        <small class="rem-tag ${active && !simulated ? '' : 'rem-paused'}">${state}</small></div>
      <span>${simulated ? 'No email was sent. Use Preview email to see what your admins would receive at 9:00 am IST.' : esc(reason[status] || 'Checking email settings…')}</span>
      ${recipients.length > 2 ? `<details><summary>${recipients.length} verified owner and admin inboxes</summary><span>${addresses}</span></details>` :
        addresses ? `<span class="rem-addresses">${simulated ? 'Sample admins' : 'To'}: ${addresses}</span>` : ''}
      <span>${simulated ? 'You don’t need to edit these addresses. Live reminders use verified owner and admin accounts automatically.' : 'Uses verified owner and admin accounts. Staff and customers are excluded.'}</span>
      ${pending ? `<span>${pending} account(s) awaiting verification.</span>` : ''}
      ${paused ? `<span>${paused} inbox(es) paused due to delivery issues.</span>` : ''}
      ${last && !simulated ? `<span>${result}${sent} · ${esc(fmtDateTime(last.at))}</span>` : ''}
    </div>
    <div class="rem-actions">
      ${preview ? '<button type="button" class="btn" data-rem-preview>Preview email</button>' : ''}
      <a href="#admin-connections" data-email-setup>${simulated || !active ? 'How to enable email' : 'Email settings'} ${I.next}</a>
    </div></section>`;
}

function previewEmail({ subject, text }) {
  openDialog({
    title: 'Payment reminder preview', confirm: 'Done',
    body: `<p class="rem-preview-subject"><strong>${esc(subject)}</strong></p>
      <div class="rem-preview-body">${esc(text)}</div>
      <p class="help">Preview based on current balances. Opening it does not send email.</p>`,
  });
  $('#dlg [data-cancel]').hidden = true;
}

function invoice(row) {
  const labels = { collect: 'Next instalment', verify: 'Verify payment first', progress: 'Payment in progress' };
  const ready = row.state === 'collect';
  const due = row.timing === 'overdue' ? 'rem-late' : row.timing === 'today' ? 'rem-today' : '';
  const date = row.dateText || labels[row.state];
  const pct = row.remainingPct < 0.1 ? 'Less than 0.1' : String(row.remainingPct);
  return `<a class="rem-row" href="#quote-${encodeURIComponent(row.id)}" aria-label="Open ${esc(row.invoice)} for ${esc(row.client)}">
    <div class="rem-client"><strong>${esc(row.client)}</strong>
      <span>${esc(row.invoice)} · ${esc(fmtDate(row.issued))}</span>
      ${row.company && row.company !== row.client ? `<span>${esc(row.company)}</span>` : ''}</div>
    <div class="rem-balance"><strong>${inr(row.balance)} left</strong>
      <span>${inr(row.paid)} of ${inr(row.total)} received · ${pct}% left</span>
      <progress aria-label="Amount received" max="${row.total}" value="${row.paid}"></progress></div>
    <div class="rem-state ${ready ? due : 'rem-hold'}"><b>${esc(date)}</b>
      ${ready ? `<strong>${inr(row.amount)} · ${esc(row.milestone)}</strong>
        ${row.when ? `<span>${esc(row.when)}</span>` : ''}
        ${row.timing === 'follow-up' ? '<span>Check the milestone. This is not a fixed due date.</span>' : ''}` :
        '<span>Check the payment before following up. Do not collect again.</span>'}</div>
    ${I.next}</a>`;
}

export function reminders(root, onCount) {
  root.innerHTML = `<section class="rem-page"><div class="head"><div><h1>Reminders</h1>
    <p>Open invoices by collection date. Owners and admins get automatic payment reminders.</p></div>
    <div data-report-actions><button class="btn" type="button" data-rem-sync>${I.refresh}Sync</button></div></div>
    <div data-rem-stats></div>
    <section class="rem-list"><div class="rem-filters">
      <label class="f">Search invoices<input class="in" type="search" data-rem-search placeholder="Client or invoice number"></label>
      <label class="f">Payment status<select class="in" data-rem-filter><option value="all">All outstanding</option>
        <option value="overdue">Overdue</option><option value="today">Due today</option>
        <option value="upcoming">Upcoming</option><option value="follow-up">Follow up</option>
        <option value="collect">Next instalment</option><option value="hold">Check first</option></select></label>
    </div><div class="rem-feedback" role="status" data-rem-feedback>Loading balances…</div>
    <div data-rem-rows></div></section><div data-rem-delivery></div></section>`;
  const search = $('[data-rem-search]', root), filter = $('[data-rem-filter]', root);
  const sync = $('[data-rem-sync]', root), feedback = $('[data-rem-feedback]', root);
  const controller = new AbortController();
  let rows = null, updated = '', failure = '';
  function draw() {
    if (!rows) return;
    const needle = search.value.trim().toLowerCase();
    const visible = rows.filter(r => `${r.client} ${r.company} ${r.invoice}`.toLowerCase().includes(needle) &&
      (filter.value === 'all' || filter.value === r.timing || (filter.value === 'collect' && r.state === 'collect')));
    exportMenu(root, { kind: 'reminders', visible, all: rows });
    feedback.textContent = failure || `${visible.length} of ${rows.length} invoices · Updated ${updated}`;
    $('[data-rem-rows]', root).innerHTML = visible.map(invoice).join('') ||
      `<div class="empty"><b>${rows.length ? 'No matching invoices' : 'No outstanding invoices'}</b>
        <span>${rows.length ? 'Try a different name or filter.' : 'New unpaid invoices will appear here automatically. No email is sent when the list is empty.'}</span></div>`;
  }
  async function refresh() {
    if (sync.disabled || controller.signal.aborted) return;
    sync.disabled = true;
    try {
      const data = await api('/api/admin/reminders', { signal: controller.signal });
      if (controller.signal.aborted) return;
      rows = data.rows;
      onCount(rows.length);
      updated = new Date().toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
      failure = '';
      $('[data-rem-stats]', root).innerHTML = `<div class="rem-stats">
        <div><span>Outstanding</span><strong>${inr(data.balance)}</strong><small>${rows.length} open invoice${rows.length === 1 ? '' : 's'}</small></div>
        <div><span>Next instalments</span><strong>${inr(data.next)}</strong><small>Excludes payments being checked</small></div>
        <div><span>Check first</span><strong>${data.checking}</strong><small>In progress or unverified</small></div></div>`;
      $('[data-rem-delivery]', root).innerHTML = deliveryNote(data.delivery, data.preview);
      const preview = $('[data-rem-preview]', root);
      if (preview) preview.onclick = () => previewEmail(data.preview);
      draw();
    } catch (ex) {
      if (controller.signal.aborted) return;
      failure = rows ? 'Sync failed. These balances may have changed. Sync before collecting.' : ex.message;
      feedback.textContent = failure;
    } finally { sync.disabled = false; }
  }
  sync.onclick = refresh;
  search.oninput = draw;
  filter.onchange = draw;
  const tick = () => { if (!document.hidden && !$('#dlg').open) refresh(); };
  document.addEventListener('visibilitychange', tick, { signal: controller.signal });
  refresh();
  return { tick, dispose: () => controller.abort() };
}
