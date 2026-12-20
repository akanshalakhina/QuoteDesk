import { remember, recall } from '../session.js';
import { quickAdd } from './newquote.js';
import { copyForClient } from '../selection.js';
import { api, esc, inr, bankAmount, pct, I, fmtDate, fmtTime, fmtMin, ago, isDraft, stageOf, STATUS } from '../ui.js';

const plural = (n, label) => `${n} ${label}${n === 1 ? '' : 's'}`;
const sum = (rows, key) => rows.reduce((total, row) => total + Number(row[key] || 0), 0);
const quoteHref = q => `#quote-${encodeURIComponent(q.id)}`;
const link = (href, label, icon = I.next) => `<a class="ov-link" href="${esc(href)}">${esc(label)}${icon}</a>`;
const empty = (text, icon = I.file) => `<div class="ov-empty">${icon}<span>${esc(text)}</span></div>`;

function displayName(account) {
  if (account.name?.trim()) return account.name.trim();
  const alias = (account.email || '').split(/[@+]/)[0];
  if (!/^[a-z]{2,18}([._-][a-z]{2,18})?$/i.test(alias)) return '';
  return alias.split(/[._-]/).map(part => part[0].toUpperCase() + part.slice(1)).join(' ');
}

export function profileMarkup(account) {
  const guest = account.workspace === 'guest';
  const role = guest ? 'Guest' : account.admin ? 'Administrator' : account.workspace === 'team' ? 'Staff' : 'Client';
  return `<div class="ov-avatar${guest ? '' : ' ov-online'}" aria-hidden="true">
      <svg viewBox="0 0 48 48" fill="currentColor"><circle cx="17" cy="21" r="2.6"/><circle cx="31" cy="21" r="2.6"/>
        <path d="M17 29q7 6 14 0" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" fill="none"/></svg>
    </div>
    <strong>${esc(guest ? 'QuoteDesk' : displayName(account) || 'My account')}</strong>
    <span>${esc(guest ? 'Public workspace' : account.email)}</span><b>${role}</b>`;
}

function dashboard({ account, title = 'Overview', subtitle, action, metrics, insights, records, aside, shortcuts = '', count = 0, asideTitle = 'Needs attention' }) {
  const guest = account.workspace === 'guest';
  const now = new Date();
  const [href, label, icon] = action;
  const refresh = `<span class="ov-time" role="status">Updated ${esc(fmtTime(now))}</span>
    <button class="ov-sync" type="button" data-ov-sync data-ov-focus="sync" title="Refresh overview">${I.refresh}Sync</button>`;
  return `<div class="ov-page">
    <header class="ov-top">
      <div class="ov-intro"><h1>${esc(title)}</h1><span>${esc(subtitle)}</span></div>
      <div class="ov-tools">
        <div class="ov-heading">${refresh}</div>
        ${account.admin ? `<a class="ov-staff-link" href="#invite" aria-label="Staff workspaces">${I.member}<span>Staff</span></a>` : ''}
        <div class="ov-mode" role="group" aria-label="Overview theme">
          ${['light', 'dark'].map(mode => `<button type="button" data-ov-mode="${mode}" data-ov-focus="${mode}"
            aria-label="${mode === 'light' ? 'Light' : 'Dark'} overview">${mode === 'light' ? I.sun : I.moon}</button>`).join('')}
        </div>
        <button class="ov-bell${count ? ' ov-unread' : ''}" type="button" data-ov-bell data-ov-focus="bell"
          title="${esc(asideTitle)}" aria-label="${esc(asideTitle)}${guest ? '' : `: ${plural(count, 'item')}`}">${I.bell}</button>
        <a class="ov-cta" href="${esc(href)}">${icon}${esc(label)}</a>
      </div>
    </header>
    <section class="ov-metrics" aria-label="${guest ? 'Published hourly rates' : 'Summary'}">
      ${metrics.map(([icon, value, label]) => `<div class="ov-metric">
        <span class="ov-symbol">${icon}</span><div><strong${String(value).length > 10 ? ' class="ov-long"' : ''}>${esc(value)}</strong>
          <span>${esc(label)}</span></div></div>`).join('')}
    </section>
    <div class="ov-panels">${insights}</div>
    ${shortcuts}
    <div class="ov-lower">
      <section class="ov-records">${records}</section>
      <section class="ov-attention" tabindex="-1" data-ov-focus="alerts" aria-labelledby="ov-aside-title">
        <div class="ov-section-head"><h2 id="ov-aside-title">${esc(asideTitle)}</h2>
          ${guest ? '' : `<span class="ov-count${count ? ' ov-hot' : ''}">${plural(count, 'item')}</span>`}</div>
        ${aside}
      </section>
    </div>
  </div>`;
}

// Each panel has an aligned header, a data view, and a short path to its source.
function summaryCard({ title, href, icon, value, label, facts }) {
  return `<section class="ov-card ov-summary">
    <div class="ov-card-head"><h2>${esc(title)}</h2>
      <a class="ov-jump" href="${esc(href)}" aria-label="Open ${esc(title)}">${I.arrow}</a></div>
    <a class="ov-tally" href="${esc(href)}"><span class="ov-symbol">${icon}</span>
      <span><strong>${esc(value)}</strong>${esc(label)}</span></a>
    <dl class="ov-facts">${facts.map(([key, value]) => `<div><dt>${esc(key)}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl>
  </section>`;
}

// Use actual counts rather than rounded percentages for the ring. The adjacent
// labels carry exactly the same information without relying on colour.
function breakdown(title, caption, parts, footer) {
  const total = sum(parts, 'count');
  // Cumulative segment ends in percent; main.js draws the ring from these numbers.
  let running = 0;
  const ends = total ? parts.map(({ count }) => {
    running += count;
    return (100 * running / total).toFixed(2);
  }) : [];
  const legend = parts.map(({ label, count, href, hint }, i) => {
    const entry = `<i class="ov-slice-${i}"></i><span>${esc(label)}</span><b>${count}</b>`;
    const description = esc(hint || label);
    return href ? `<a href="${esc(href)}" title="${description}">${entry}</a>` : `<div title="${description}">${entry}</div>`;
  }).join('');
  return `<section class="ov-card ov-breakdown">
    <div class="ov-card-head"><h2>${esc(title)}</h2><span>${total ? 'By count' : 'No data yet'}</span></div>
    <div class="ov-chart"><div class="ov-ring" data-ring="${ends.join(',')}">
      <div><strong>${total}</strong>${esc(caption)}</div></div>
      <div class="ov-legend">${legend}</div></div>
    <div class="ov-foot">${footer}</div>
  </section>`;
}

function bars({ title, unit, items, noData, note, href, action }) {
  return `<section class="ov-card ov-bars">
    <div class="ov-card-head"><h2>${esc(title)}</h2><span>${esc(unit)}</span></div>
    <div class="ov-tracks">${items.map(({ label, value, percent, hint }) => `
      <div class="ov-track" title="${esc(hint || `${label}: ${value}`)}"><span>${esc(label)}</span>
        <i aria-hidden="true"><i data-w="${Math.max(0, Math.min(100, Number(percent) || 0))}"></i></i><b>${esc(value)}</b></div>`).join('')
      || empty(noData, I.trend)}</div>
    <div class="ov-foot"><span>${esc(note)}</span>${link(href, action)}</div>
  </section>`;
}

function table(headers, rows, noData) {
  if (!rows.length) return empty(noData);
  return `<table class="ov-table"><thead><tr>${headers.map(h => `<th scope="col">${esc(h)}</th>`).join('')}</tr></thead>
    <tbody>${rows.map(({ cells, href }) => `<tr${href ? ` data-href="${esc(href)}" tabindex="0"` : ''}>
      ${cells.map((cell, i) => `<td data-label="${esc(headers[i])}">${cell}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}

function badge(status, text = STATUS[status]) {
  return `<span class="ov-tag ov-${esc(status)}">${esc(text || status)}</span>`;
}

function message(href, icon, title, detail, tone = 'blue') {
  return `<a class="ov-message" href="${esc(href)}">
    <span class="ov-symbol ov-${tone}">${icon}</span><span><b>${esc(title)}</b><small>${esc(detail)}</small></span>${I.next}</a>`;
}

function messages(rows, noData, href, action) {
  return `<div class="ov-card ov-messages">
    ${rows.length ? `<div class="ov-notices">${rows.join('')}</div>` : `<div class="ov-ok">${I.check}${esc(noData)}</div>`}
    <div class="ov-foot">${link(href, action, I.arrow)}</div></div>`;
}

function setupCard(stats, admin) {
  const company = admin?.company;
  const steps = [
    [company?.name && company.name !== 'Quote Desk', 'Add business details', 'Set the name, GSTIN and address for your documents.', '#admin-business'],
    [admin.priced, 'Set your service prices', 'Save your usual work and prices for one-tap quoting.', '#admin-business'],
    [admin.owner?.profile, 'Set business targets', 'Save private costs and price references.', '#admin-business'],
    [stats.payments.upiSet || stats.payments.gateway === 'razorpay', 'Set up payments', 'Choose where to receive invoice payments.', '#admin'],
    [stats.email === 'resend', 'Connect email sending', 'Add the email service key in your hosting settings.'],
    [stats.total, 'Create your first quote', 'Paste a client message or select services.', '#new'],
  ];
  const done = steps.filter(([complete]) => complete).length;
  if (done === steps.length) return '';
  return `<details class="ov-card ov-setup" data-ov-setup>
    <summary data-ov-focus="setup">Finish setting up <span>${done} of ${steps.length}</span>${I.down}</summary>
    ${steps.map(([complete, title, hint, href]) => complete ? `<div class="ov-done">${I.check}${esc(title)}</div>` :
      href ? message(href, I.next, title, hint) : `<div class="ov-tip"><b>${esc(title)}</b><small>${esc(hint)}</small></div>`).join('')}
  </details>`;
}

// Combine the amounts (not percentages) so small and large invoices carry
// their actual weight, including custom schedules and partial collections.
function collections(quotes, pending) {
  const groups = new Map();
  for (const q of quotes) {
    for (const m of q.schedule || []) {
      if (!m.amount) continue;
      const key = groups.has(m.label) || groups.size < 3 ? m.label : 'Other';
      const group = groups.get(key) || { label: key, amount: 0, paid: 0 };
      group.amount += m.amount;
      group.paid += m.paid;
      groups.set(key, group);
    }
  }
  const items = [...groups.values()].map(({ label, amount, paid }) => ({
    label, value: `${pct(paid, amount)}%`, percent: 100 * paid / amount,
    hint: `${label}: ${inr(paid)} of ${inr(amount)} collected`,
  }));
  return bars({ title: 'Collections by milestone', unit: 'Paid share', items,
    noData: 'Payment milestones will appear when a client accepts a quote.',
    note: `${plural(pending, 'invoice')} outstanding`, href: '#history', action: 'Sales history' });
}

function teamAlerts(quotes, drafts, canManage) {
  const alerts = [];
  for (const q of quotes.filter(q => q.provisional?.dueAt && !q.invoiceNumber)) {
    const late = Date.parse(q.provisional.dueAt) < Date.now();
    alerts.push(message(quoteHref(q), I.clock, late ? 'Final invoice overdue' : 'Final invoice due',
      `${q.number} · ${fmtDate(q.provisional.dueAt)} ${fmtTime(q.provisional.dueAt)}`, late ? 'red' : 'amber'));
  }
  if (canManage) {
    for (const q of quotes) {
      const pending = q.duplicateCharges?.filter(c => c.status !== 'processed');
      if (!pending?.length) continue;
      const bank = pending.filter(c => c.gateway === 'upi');
      const title = bank.some(c => c.awaitingChoice) ? 'Match the first bank credit' : bank.length === 1
        ? `Review ${bankAmount(bank[0].amount)} credit` : `Review ${bank.length} bank credits`;
      if (bank.length) alerts.push(message(quoteHref(q), I.warning, title, `${q.client.name} · ${q.invoiceNumber}`, 'red'));
      if (pending.length > bank.length) {
        alerts.push(message(quoteHref(q), I.warning, 'Check duplicate payment', `${q.client.name} · ${q.invoiceNumber}`, 'red'));
      }
    }
  }
  for (const q of quotes.filter(q => q.toVerify?.length)) {
    const claim = q.toVerify[0];
    alerts.push(message(quoteHref(q), I.receipt, `Verify ${inr(claim.amount)} payment`,
      `${q.client.name} · ${claim.gateway === 'upi' ? 'Bank deposit' : 'Razorpay'}`, 'amber'));
  }
  for (const q of drafts) {
    const stage = q.sla?.stage || stageOf(q);
    if (stage === 'on_track') continue;
    const title = stage === 'overdue' ? 'Review overdue' : stage === 'escalated' ? 'Review escalated' : 'Review soon';
    alerts.push(message(quoteHref(q), I.clock, `${title} · ${q.number}`, `${q.client.name} · ${ago(q.createdAt)}`, stage === 'overdue' ? 'red' : 'amber'));
  }
  return alerts;
}

function reviewTime(q) {
  const left = q.sla?.left;
  if (!Number.isFinite(left)) return ago(q.createdAt);
  return `${Math.ceil(Math.abs(left))} min ${left <= 0 ? 'over' : 'left'}`;
}

function teamRecords(quotes, drafts, canManage, showInvoices = true) {
  const recent = quotes.slice().sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)).slice(0, 8);
  const dues = quotes.filter(q => q.invoiceNumber && q.balance > 0).sort((a, b) =>
    (b.toVerify?.length || 0) - (a.toVerify?.length || 0) || Date.parse(a.acceptedAt) - Date.parse(b.acceptedAt));
  const events = quotes.flatMap(q => (q.events || []).map(e => ({ ...e, q })))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, 8);
  const activityIcons = { received: I.inbox, priced: I.rupee, sent: I.send, accepted: I.stamp, paid: I.check,
    held: I.clock, edited: I.pencil, discarded: I.trash };
  const views = [
    ['recent', 'Recent quotes', '#quotes', 'All quotes',
      table(['Quote #', 'Client', 'Created', 'Status', 'Total'], recent.map(q => ({
        href: quoteHref(q), cells: [esc(q.number), esc(q.client.name), fmtDate(q.createdAt), q.provisional && !q.invoiceNumber && q.sentAt ? badge('sent', q.provisional.confirmedAt ? 'Confirmed' : 'Estimate') : badge(q.status), inr(q.pricing.total) +
          (canManage && q.pricing.lines?.some(l => !l.overhead) ? `<button type="button" class="ov-copy" data-copy-quote="${esc(q.id)}" aria-label="Copy ${esc(q.number)} for a new client">Copy ${I.next}</button>` : '')],
      })), 'Your most recent quotes will appear here.')],
    ['drafts', 'Awaiting review', '#quotes-drafts', 'All drafts',
      table(['Quote #', 'Client', 'Send target', 'Status', 'Total'], drafts.slice(0, 8).map(q => ({
        href: quoteHref(q), cells: [esc(q.number), `${esc(q.client.name)}<small>${esc(q.reason)}</small>`,
          esc(reviewTime(q)), badge(q.status), inr(q.pricing.total)],
      })), 'No quotes waiting for review.')],
    ['dues', 'Outstanding invoices', '#history', 'Sales history',
      table(['Invoice #', 'Client', 'Received', 'Next step', 'Due'], dues.slice(0, 8).map(q => ({
        href: quoteHref(q), cells: [esc(q.invoiceNumber), esc(q.client.name), inr(q.paidAmount),
          q.toVerify?.length ? badge('ready', 'Verify') : esc(q.schedule?.find(m => m.status === 'due')?.label || 'Payment'), inr(q.balance)],
      })), 'No outstanding invoice balances.')],
    ['activity', 'Recent activity', '#quotes', 'All quotes',
      events.map(e => message(quoteHref(e.q), activityIcons[e.type] || I.file,
        `${e.q.client.name} · ${e.q.invoiceNumber || e.q.number}`, `${e.text} · ${ago(e.at)}`)).join('') || empty('Activity will appear as quotes move forward.')],
  ];
  if (!showInvoices) views.splice(views.findIndex(([key]) => key === 'dues'), 1);
  if (canManage) {
    // Unallocated statement entries are not sales. Keep them visible even if
    // their original invoice has no outstanding balance, until the bank returns them.
    const credits = quotes.flatMap(q => (q.duplicateCharges || [])
      .filter(row => row.gateway === 'upi' && row.status === 'review')
      .map(row => ({ q, row }))).sort((a, b) => Date.parse(a.row.at) - Date.parse(b.row.at));
    views.push(['credits', 'Bank credits to review', '#history', 'Sales history',
      table(['Invoice #', 'Client', 'Recorded', 'Next step', 'Held'], credits.map(({ q, row }) => ({
        href: quoteHref(q), cells: [esc(q.invoiceNumber), esc(q.client.name), fmtDate(row.at),
          badge('ready', row.awaitingChoice ? 'Match deposit' : 'Check return'), bankAmount(row.amount)],
      })), 'No separate bank credits awaiting review.')]);
  }
  return `<div class="ov-section-head"><label class="ov-picker">
    <select data-ov-list data-ov-focus="list" aria-label="Records to show">
      ${views.map(([key, title]) => `<option value="${key}">${title}</option>`).join('')}
    </select>${I.down}</label>
    ${views.map(([key, , href, action], i) => `<span data-ov-section="${key}" ${i ? 'hidden' : ''}>${link(href, action, I.arrow)}</span>`).join('')}</div>
    ${views.map(([key, title, , , content], i) => `<div class="ov-card" data-ov-section="${key}" aria-label="${title}" ${i ? 'hidden' : ''}>${content}</div>`).join('')}`;
}

// Team members see one role-scoped Overview inside the usual billing workspace.
export async function overview(view, { account, canManage }) {
  const { stats, quotes, setup: admin } = await api('/api/quotes?view=overview');
  const drafts = quotes.filter(isDraft).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  view.innerHTML = canManage ? teamCharts(stats, quotes, admin, drafts, account, true) : staffOverview(account, quotes, drafts);
  view.querySelectorAll?.('[data-quick-service]').forEach(btn => btn.onclick = () => quickAdd(btn.dataset.quickService));
  view.querySelectorAll?.('[data-copy-quote]').forEach(btn => btn.onclick = () => {
    const q = quotes.find(q => q.id === btn.dataset.copyQuote);
    if (q) copyForClient(q);
  });
  return quotes;
}

function staffOverview(account, quotes, drafts) {
  const business = account.workspaces?.find(row => row.id === account.workspaceId)?.name;
  const active = quotes.filter(q => q.status !== 'discarded');
  const statuses = [
    ['Drafts', 'drafts', isDraft], ['Sent', 'sent', q => q.status === 'sent'],
    ...(account.canSeeInvoices ? [['Accepted', 'accepted', q => q.status === 'accepted'], ['Paid', 'paid', q => q.status === 'paid']] : []),
  ];
  const parts = statuses.map(([label, filter, matches]) => ({
    label, count: active.filter(matches).length, href: '#quotes-' + filter,
  }));
  const clients = new Set(active.map(q => q.client.email || q.client.company || q.client.name));
  const desk = summaryCard({ title: 'Awaiting review', href: '#review', icon: I.inbox, value: drafts.length,
    label: 'With your admin', facts: [['Draft creation', account.canDraft ? 'Allowed' : 'Read only'],
      ['Invoices', account.canSeeInvoices ? 'Visible' : 'Hidden']] });
  const stages = breakdown('Quote pipeline', 'Quotes', parts, link('#quotes', 'My quotes'));
  const attention = drafts.slice(0, 5).map(q => message(quoteHref(q), I.file, q.client.name, `${q.number} · ${ago(q.createdAt)}`));
  const work = summaryCard({ title: 'Workspace access', href: '#history', icon: I.shield,
    value: 'My records', label: account.canDraft ? 'Drafts go to your admin' : 'View only',
    facts: [['Approval', 'Admin only'], ['Payments', 'Admin only']] });
  return dashboard({
    account, title: 'My workspace', subtitle: `${business || 'Staff'} · ${account.email}`,
    action: account.canDraft ? ['#new', 'New draft', I.plus] : ['#quotes', 'View quotes', I.file],
    metrics: [[I.file, active.length, 'Active quotes'], [I.inbox, drafts.length, 'Awaiting review'],
      [I.send, parts[1].count, 'Sent'], [I.receipt, clients.size, 'Clients']],
    insights: desk + stages + work, records: teamRecords(quotes, drafts, false, account.canSeeInvoices),
    count: drafts.length, asideTitle: 'With your admin',
    aside: messages(attention, 'No drafts waiting for review.', '#review', 'View submissions'),
  });
}

function teamCharts(stats, quotes, admin, drafts, account, canManage) {
  const alerts = teamAlerts(quotes, drafts, canManage);
  if (stats.payments.pendingInvoices) alerts.push(message('#reminders', I.bell,
    `${plural(stats.payments.pendingInvoices, 'outstanding invoice')}`, `${inr(stats.value.pending)} remaining · View reminders`));
  if (canManage) for (const notice of admin?.notices || []) {
    alerts.push(message('#admin-security', I.shield, notice.text,
      `${ago(notice.at)} · ${notice.device ? 'Session ' + notice.device : 'Account activity'}`, 'amber'));
  }
  if (canManage && admin?.backupDue) alerts.push(message('#admin-security', I.clock,
    'Scheduled backup due', 'Check the last verified copy and worker.', 'amber'));
  const parts = [
    ['Drafts', 'drafts', isDraft], ['Sent', 'sent', q => q.status === 'sent'],
    ['Accepted', 'accepted', q => q.status === 'accepted'], ['Paid', 'paid', q => q.status === 'paid'],
  ].map(([label, filter, matches]) => {
    const rows = quotes.filter(matches);
    const amount = rows.reduce((total, q) => total + q.pricing.total, 0);
    return { label, count: rows.length, href: `#quotes-${filter}`, hint: `${label} · ${inr(amount)}` };
  });
  const desk = summaryCard({ title: 'Review desk', href: '#quotes-drafts', icon: I.inbox,
    value: stats.pending, label: 'Awaiting review',
    facts: [[`Sent in ${stats.slaMinutes} min`, stats.sent ? `${pct(stats.withinSla, stats.sent)}%` : '—'],
      ['Avg. time to send', fmtMin(stats.avgMinutesToSend)]] });
  const pipeline = breakdown('Quote pipeline', 'Quotes', parts, link('#quotes', 'View all quotes'));
  const top = stats.topServices || [];
  const site = stats.staticWebsite;
  const flatRate = site && !top.some(row => row.id === site.id) ?
    `<button type="button" data-quick-service="${esc(site.id)}"><span>${esc(site.name)}
      <small>Saved rate · ${inr(site.fixedPrice)} / ${esc(site.unit)}</small></span>${I.plus}</button>` : '';
  return dashboard({
    account, subtitle: `${admin?.company?.name || 'Billing workspace'} · ${fmtDate(new Date())}`,
    action: canManage || account.canDraft ? ['#new', 'New quote', I.plus] : ['#quotes', 'View quotes', I.file],
    metrics: [
      [I.file, inr(stats.value.quoted), 'Total quoted'], [I.receipt, inr(stats.value.accepted), 'Invoiced'],
      [I.trend, inr(stats.value.paid), 'Received'], [I.clock, inr(stats.value.pending), 'Outstanding'],
    ],
    insights: desk + pipeline + collections(quotes, stats.payments.pendingInvoices),
    shortcuts: canManage && !admin?.priced && !stats.total && !flatRate ? `<section class="ov-start-rates">
      <div><b>Set your prices once</b><span>Save your regular work, like a website package, and start a quote in one tap.</span></div>
      ${link('#admin-business', 'Set up my business', I.arrow)}</section>` : (canManage || account.canDraft) && (top.length || flatRate) ? `<section class="ov-fast">
      <div class="ov-section-head"><h2>${top.length ? 'Top services · 30 days' : 'Saved service'}</h2><span>${top.length ? 'By invoices · ' : ''}Tap to add one</span></div>
      <div>${top.map(({id, name, count}) => `<button type="button" data-quick-service="${esc(id)}">
        <span>${esc(name)}<small>${plural(count, 'invoice')}</small></span>${I.plus}</button>`).join('')}${flatRate}</div></section>` : '',
    records: teamRecords(quotes, drafts, canManage), count: alerts.length,
    aside: messages(alerts, 'No payment checks or overdue reviews.', '#review', 'Open review desk') +
      (canManage && admin?.owner ? setupCard(stats, admin) : ''),
  });
}

// These views only receive data from the client projection or public rate card.
export function personalOverview(view, account, records) {
  const ordered = [...records].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const active = ordered.filter(q => q.status !== 'discarded');
  const invoices = active.filter(q => q.invoice && q.total != null);
  const open = invoices.filter(q => q.total > q.paid);
  const sent = active.filter(q => q.status === 'sent' && !q.confirmed);
  const preparing = active.filter(q => isDraft(q) || q.confirmed).length;
  const paid = sum(invoices, 'paid');
  const total = sum(invoices, 'total');
  const alerts = [
    ...open.map(q => message('#quotes', I.receipt, `${inr(q.total - q.paid)} outstanding`, q.invoice, 'amber')),
    ...sent.map(q => message('#quotes', I.file, q.estimate ? 'Review your scope' : 'Review your quote', q.number)),
  ];
  const enquiries = summaryCard({ title: 'My quotes', href: '#quotes', icon: I.inbox,
    value: sent.length, label: 'Quotes to review', facts: [['In preparation', preparing], ['Open invoices', open.length]] });
  const status = breakdown('Quote status', 'Active', [
    { label: 'Preparing', count: preparing }, { label: 'Sent', count: sent.length },
    { label: 'Accepted', count: active.filter(q => q.status === 'accepted').length },
    { label: 'Paid', count: active.filter(q => q.status === 'paid').length },
  ], link('#history', 'View my history'));
  const payments = bars({ title: 'Invoice payments', unit: 'Paid share',
    items: invoices.slice(0, 3).map(q => ({ label: q.invoice, value: inr(q.paid), percent: pct(q.paid, q.total),
      hint: `${q.invoice}: ${inr(q.paid)} of ${inr(q.total)} paid` })),
    noData: 'Payments will appear here once you have an invoice.',
    note: `${plural(invoices.length, 'invoice')} in total`, href: '#quotes', action: 'My invoices' });
  const rows = ordered.slice(0, 8).map(q => ({ href: '#quotes', cells: [esc(q.number), esc(q.invoice || '—'),
    fmtDate(q.at), isDraft(q) ? badge('ready', 'Preparing') : q.confirmed ? badge('accepted', 'Scope confirmed') : badge(q.status), q.total == null ? '—' : inr(q.total)] }));
  view.innerHTML = dashboard({
    account, subtitle: `My quotes & invoices · ${fmtDate(new Date())}`, action: ['#quotes', 'View quotes', I.file],
    metrics: [[I.file, active.length, 'Active quotes'], [I.receipt, inr(total), 'Invoiced'],
      [I.trend, inr(paid), 'Paid'], [I.clock, inr(total - paid), 'Outstanding']],
    insights: enquiries + status + payments,
    records: `<div class="ov-section-head"><h2>Recent quotes</h2>${link('#history', 'My history', I.arrow)}</div>
      <div class="ov-card">${table(['Quote #', 'Invoice #', 'Created', 'Status', 'Total'], rows, 'No quotes are linked to this account. You can still open the document links in your email.')}</div>`,
    count: alerts.length, aside: messages(alerts, 'No quotes or payments need your attention.', '#quotes', 'Open my quotes'),
  });
}

export function guestOverview(view, data) {
  const categories = new Map();
  for (const service of data.services) {
    const label = service.category || 'General';
    if (!categories.has(label)) categories.set(label, { label, count: 0, min: service.basePrice });
    const group = categories.get(label);
    group.count++;
    group.min = Math.min(group.min, service.basePrice);
  }
  const groups = [...categories.values()].sort((a, b) => b.count - a.count);
  const parts = groups.length > 4 ? [...groups.slice(0, 3), { label: 'Other', count: sum(groups.slice(3), 'count') }] : groups;
  const catalog = summaryCard({ title: 'Service catalog', icon: I.list, href: '#settings-catalog', value: data.services.length,
    label: 'Listed services', facts: [['Categories', groups.length], ['GST on quotes', `${data.gstPercent}%`]] });
  const mix = breakdown('Service mix', 'Services', parts, link('#settings-catalog', 'All categories'));
  const top = groups.slice(0, 3);
  const highest = Math.max(1, ...top.map(g => g.min));
  const rates = bars({ title: 'Starting prices', unit: 'Per unit',
    items: top.map(g => ({ label: g.label, value: inr(g.min), percent: 100 * g.min / highest })),
    noData: 'Prices will appear as services are published.', note: 'Before GST', href: '#settings', action: 'Rate card' });
  const icons = [I.file, I.pencil, I.inbox, I.check];
  const sample = data.services.slice(0, 8).map(s => ({ cells: [esc(s.name), esc(s.category || 'General'), esc(s.unit), inr(s.basePrice)] }));
  view.innerHTML = dashboard({
    account: { workspace: 'guest' }, subtitle: `QuoteDesk · ${fmtDate(new Date())}`,
    action: ['/?access=account', 'Sign in', I.arrow],
    metrics: data.hourly.map((r, i) => [icons[i] || I.clock, inr(r.amount), `${r.label} / hr`]),
    insights: catalog + mix + rates,
    records: `<div class="ov-section-head"><h2>Service catalog</h2>${link('#settings-catalog', 'All services', I.arrow)}</div>
      <div class="ov-card">${table(['Service', 'Category', 'Unit', 'Base price'], sample, 'No services are published yet.')}</div>`,
    asideTitle: 'Get started', aside: messages([
      message('#settings-catalog', I.list, 'Compare services', 'Browse categories, units and base prices.'),
    ], '', '#settings-templates', 'Explore templates'),
  });
}

export function bindOverview(mount, sync, previous) {
  const shell = mount.closest?.('#shell');
  if (!shell) return;
  const modes = mount.querySelectorAll('[data-ov-mode]');
  function applyTheme(dark) {
    shell.classList.toggle('ov-dark', dark);
    modes.forEach(button => button.setAttribute('aria-pressed', String((button.dataset.ovMode === 'dark') === dark)));
  }
  applyTheme(recall('dark') ?? shell.classList.contains('ov-dark'));
  modes.forEach(button => button.addEventListener('click', () => {
    const dark = button.dataset.ovMode === 'dark';
    applyTheme(dark);
    remember('dark', dark);
  }));

  const select = mount.querySelector('[data-ov-list]');
  if (select) {
    if (Array.from(select.options).some(opt => opt.value === previous)) select.value = previous;
    const update = () => {
      mount.querySelectorAll('[data-ov-section]').forEach(panel => { panel.hidden = panel.dataset.ovSection !== select.value; });
    };
    select.addEventListener('change', () => { remember('overviewList', select.value); update(); });
    update();
  }
  mount.querySelector('[data-ov-bell]').addEventListener('click', () => {
    const attention = mount.querySelector('.ov-attention');
    attention.focus({ preventScroll: true });
    attention.scrollIntoView({ block: 'nearest' });
  });
  const button = mount.querySelector('[data-ov-sync]');
  button.addEventListener('click', async () => {
    if (button.getAttribute('aria-busy') === 'true') return;
    button.setAttribute('aria-busy', 'true');
    try { await sync(); }
    finally { button.removeAttribute('aria-busy'); }
  });
}
