import { remember, recall } from '../session.js';
import { selectRows, copyForClient } from '../selection.js';
import { quickAdd } from './newquote.js';
import { api, esc, inr, I, clock, status, fmtDate, KIND, SOURCE, $, $$ } from '../ui.js';

const FILTERS = [
  ['all', 'All', q => q.status !== 'discarded'],
  ['drafts', 'Drafts', (q) => q.status === 'needs_review' || q.status === 'ready'],
  ['sent', 'Sent', (q) => q.status === 'sent'],
  ['accepted', 'Accepted', (q) => q.status === 'accepted'],
  ['paid', 'Paid', (q) => q.status === 'paid'],
  ['discarded', 'Discarded', (q) => q.status === 'discarded'],
];
function invoiceLink(q) {
  return q.invoiceNumber ? `<a class="quote-invoice mono" href="/api/quotes/${encodeURIComponent(q.id)}/invoice" target="_blank" rel="noopener">${esc(q.invoiceNumber)} ↗</a>` : '';
}

function shortcuts(view, records, sellers, staticSite, { rateCard, canDraft, canManage }) {
  const target = $('[data-quote-shortcuts]', view);
  const priced = new Map(rateCard.catalog.map(s => [s.id, s]));
  const activity = q => Date.parse(q.events?.at(-1)?.at || q.acceptedAt || q.createdAt);
  const recent = records.filter(q => q.status !== 'discarded').sort((a,b) => activity(b) - activity(a)).slice(0, 5);
  const button = (item, count) => `<button type="button" class="seller" data-seller="${esc(item.id)}"><span><strong>${esc(item.name)}</strong>
    <small>${count ? `${count} invoice${count === 1 ? '' : 's'}` : 'Saved rate'}${item.fixedPrice ? ` · ${inr(item.fixedPrice)} / ${esc(item.unit)}` : ''}</small></span>${I.plus}</button>`;
  const pinned = staticSite && !sellers.some(s => s.id === staticSite.id) ? button(staticSite) : '';
  const setup = canManage && !staticSite ? '<a href="#admin-business-static">Set a static website rate →</a>' : '';
  target.innerHTML = `${canDraft ? `<div class="seller-heading"><h2>Top sellers <span>· 30 days</span></h2>${setup || '<span>Tap to add at current rates</span>'}</div>
      <div class="seller-grid">${sellers.filter(s => priced.has(s.id)).map(s => button(priced.get(s.id), s.count)).join('')}${pinned || ''}
        ${!sellers.length ? '<small class="muted">Your five most invoiced services will appear here after a sale.</small>' : ''}</div>` : ''}
    ${recent.length ? `<details class="quote-recent" data-quote-recent ${recall('recentOpen') ? 'open' : ''}><summary>Recent activity · ${recent.length}</summary>
      ${recent.map((q, i) => `<div class="recent-sale"><a href="#quote-${encodeURIComponent(q.id)}">${esc(q.number)} · ${esc(q.client.name)}</a>
        ${invoiceLink(q)}<span>${status(q.status)} · ${inr(q.pricing.total)}</span>
        ${canManage ? `<button type="button" class="btn sm" data-reuse="${i}">Copy for new client</button>` : ''}</div>`).join('')}</details>` : ''}`;
  const details = $('[data-quote-recent]', target);
  if (details) details.ontoggle = () => { if (details.isConnected) remember('recentOpen', details.open); };
  target.onclick = e => {
    const item = e.target.closest('[data-seller]');
    const reuse = e.target.closest('[data-reuse]');
    if (item && canDraft) quickAdd(item.dataset.seller);
    if (reuse && canManage) copyForClient(recent[Number(reuse.dataset.reuse)]);
  };
}

export async function quotes(view, ctx) {
  const { sub, canManage, refreshNav } = ctx;
  let query = recall('quoteQuery') || '';
  const { quotes: all, top, staticSite } = await api('/api/quotes?view=shortcuts');
  if (!location.hash.startsWith('#quotes')) return;
  const active = FILTERS.find((f) => f[0] === sub) || FILTERS[0];
  const discarded = active[0] === 'discarded';
  const universe = all.filter(q => (q.status === 'discarded') === discarded);

  view.innerHTML = `
    <div class="head"><div><h1>Quotes</h1><p>Every quotation and tax invoice, newest first.</p></div></div>
    <div data-quote-shortcuts></div>
    <div class="toolbar">
      <select class="in mobile-filter" aria-label="Quote status" data-filter-status>${FILTERS.map(([k, label, fn]) => `<option value="${k}" ${k === active[0] ? 'selected' : ''}>${label} (${all.filter(fn).length})</option>`).join('')}</select>
      <div class="seg desktop-filter" role="group" aria-label="Filter by status">${FILTERS.map(([k, label, fn]) => `<button type="button" data-f="${k}" aria-pressed="${k === active[0]}">${label}<span class="n">${all.filter(fn).length}</span></button>`).join('')}</div>
      <div class="search">${I.search}<input class="in" type="search" placeholder="Search client, company or number" aria-label="Search quotes" value="${esc(query)}" data-q></div>
    </div>
    <div class="card tablecard" data-table></div>`;

  if (active[0] !== 'discarded') shortcuts(view, all, top, staticSite, ctx);

  function draw() {
    const t = query.trim().toLowerCase();
    const rows = all.filter(active[2]).filter((q) => !t || [q.number, q.invoiceNumber, q.client.name, q.client.company, q.client.email].join(' ').toLowerCase().includes(t));
    $('[data-table]', view).innerHTML = rows.length ? `<div class="scroll"><table class="list" aria-label="Quotes">
      <thead><tr><th>Number</th><th>Client</th><th>Came in</th><th>Type</th><th>Status</th><th>Time to send</th><th>Created</th><th class="n">Total</th></tr></thead>
      <tbody>${rows.map((q) => `<tr tabindex="0" data-href="#quote-${esc(q.id)}">
        <td class="c-num"><span class="mono">${esc(q.number)}</span>${q.invoiceNumber ? `<br>${invoiceLink(q)}` : ''}</td>
        <td class="c-client">${esc(q.client.name)}${q.client.company ? `<span class="muted"> · ${esc(q.client.company)}</span>` : ''}</td>
        <td class="c-hide muted">${esc(SOURCE[q.source] || q.source || '')}</td>
        <td class="c-hide"><span class="tag">${KIND[q.kind] || ''}</span></td>
        <td class="c-st">${status(q.status)}</td>
        <td class="c-time">${clock(q)}</td>
        <td class="c-hide muted">${esc(fmtDate(q.createdAt))}</td>
        <td class="n c-total">${inr(q.pricing.total)}</td></tr>`).join('')}</tbody></table></div>`
      : `<div class="empty">${I.search}<b>${all.length ? 'No quotes match' : 'No quotes yet'}</b><span>${all.length ? 'Try another filter or search.' : 'Create the first one from a client message.'}</span>${all.length || !canManage ? '' : `<a class="u-mt-8px btn" href="#new">${I.plus}New quote</a>`}</div>`;
    selectRows(view, rows, canManage, 'quotes', {
      universe, label: discarded ? 'discarded' : 'quotes',
      reload: () => {
        if (location.hash.startsWith('#quotes')) quotes(view, ctx);
        refreshNav();
      },
    });
  }
  draw();

  $('[data-filter-status]', view).onchange = e => { location.hash = `quotes-${e.target.value}`; };
  $$('[data-f]', view).forEach((b) => b.addEventListener('click', () => { location.hash = b.dataset.f === 'all' ? 'quotes' : `quotes-${b.dataset.f}`; }));
  $('[data-q]', view).addEventListener('input', (e) => { query = e.target.value; remember('quoteQuery', query); draw(); });
}
