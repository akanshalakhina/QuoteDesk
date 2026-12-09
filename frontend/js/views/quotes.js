import { api, esc, inr, I, clock, status, fmtDate, KIND, SOURCE, $, $$ } from '../ui.js';

const FILTERS = [
  ['all', 'All', () => true],
  ['drafts', 'Drafts', (q) => q.status === 'needs_review' || q.status === 'ready'],
  ['sent', 'Sent', (q) => q.status === 'sent'],
  ['accepted', 'Accepted', (q) => q.status === 'accepted'],
  ['paid', 'Paid', (q) => q.status === 'paid'],
  ['discarded', 'Discarded', (q) => q.status === 'discarded'],
];
let query = '';

export async function quotes(view, { sub, canManage }) {
  const all = await api('/api/quotes');
  const active = FILTERS.find((f) => f[0] === sub) || FILTERS[0];

  view.innerHTML = `
    <div class="head"><div><h1>Quotes</h1><p>Every quotation and tax invoice, newest first.</p></div>${canManage ? `<a class="primary" href="#new">${I.plus}New quote</a>` : ''}</div>
    <div class="toolbar">
      <div class="seg" role="group" aria-label="Filter by status">${FILTERS.map(([k, label, fn]) => `<button type="button" data-f="${k}" aria-pressed="${k === active[0]}">${label}<span class="n">${all.filter(fn).length}</span></button>`).join('')}</div>
      <div class="search">${I.search}<input class="in" type="search" placeholder="Search client, company or number" aria-label="Search quotes" value="${esc(query)}" data-q></div>
    </div>
    <div class="card tablecard" data-table></div>`;

  function draw() {
    const t = query.trim().toLowerCase();
    const rows = all.filter(active[2]).filter((q) => !t || [q.number, q.invoiceNumber, q.client.name, q.client.company, q.client.email].join(' ').toLowerCase().includes(t));
    $('[data-table]', view).innerHTML = rows.length ? `<div class="scroll"><table class="list" aria-label="Quotes">
      <thead><tr><th>Number</th><th>Client</th><th>Came in</th><th>Type</th><th>Status</th><th>Time to send</th><th>Created</th><th class="n">Total</th></tr></thead>
      <tbody>${rows.map((q) => `<tr tabindex="0" data-href="#quote-${esc(q.id)}">
        <td class="c-num"><span class="mono">${esc(q.number)}</span>${q.invoiceNumber ? `<br><span class="muted mono" style="font-size:12px">${esc(q.invoiceNumber)}</span>` : ''}</td>
        <td class="c-client">${esc(q.client.name)}${q.client.company ? `<span class="muted"> · ${esc(q.client.company)}</span>` : ''}</td>
        <td class="c-hide muted">${esc(SOURCE[q.source] || q.source || '')}</td>
        <td class="c-hide"><span class="tag">${KIND[q.kind] || ''}</span></td>
        <td class="c-st">${status(q.status)}</td>
        <td class="c-time">${clock(q)}</td>
        <td class="c-hide muted">${esc(fmtDate(q.createdAt))}</td>
        <td class="n c-total">${inr(q.pricing.total)}</td></tr>`).join('')}</tbody></table></div>`
      : `<div class="empty">${I.search}<b>${all.length ? 'No quotes match' : 'No quotes yet'}</b><span>${all.length ? 'Try another filter or search.' : 'Create the first one from a client message.'}</span>${all.length || !canManage ? '' : `<a class="btn" href="#new" style="margin-top:8px">${I.plus}New quote</a>`}</div>`;
  }
  draw();

  $$('[data-f]', view).forEach((b) => b.addEventListener('click', () => { location.hash = b.dataset.f === 'all' ? 'quotes' : `quotes-${b.dataset.f}`; }));
  $('[data-q]', view).addEventListener('input', (e) => { query = e.target.value; draw(); });
}
