import { remember, recall } from '../session.js';
import { selectRows } from '../selection.js';
// Sales history: every enquiry, quotation, tax invoice and payment with date and time, plus totals and a CSV export.
import { api, esc, inr, I, fmtDate, fmtTime, $, $$ } from '../ui.js';

const TYPES = [
  ['all', 'All'],
  ['quote', 'Quotations sent'],
  ['invoice', 'Invoices'],
  ['payment', 'Payments'],
  ['enquiry', 'Enquiries'],
];
const RANGES = [['30', 'Last 30 days'], ['90', 'Last 90 days'], ['month', 'This month'], ['all', 'All time']];
const LABEL = { enquiry: 'Enquiry', quote: 'Quotation', invoice: 'Tax invoice', payment: 'Payment', discarded: 'Discarded' };


export async function history(view, { canManage }) {
  const state = recall('history') || { type: 'all', range: 'all', q: '' };
  const [rows, quotes] = await Promise.all([api('/api/history'), api('/api/quotes')]);

  const inRange = (iso) => {
    const t = Date.parse(iso);
    if (state.range === 'all') return true;
    if (state.range === 'month') { const n = new Date(); return t >= new Date(n.getFullYear(), n.getMonth(), 1).getTime(); }
    return t >= Date.now() - Number(state.range) * 864e5;
  };

  function draw() {
    remember('history', state);
    const t = state.q.trim().toLowerCase();
    const list = rows.filter((r) => (state.type === 'all' || r.type === state.type) && inRange(r.at) && (!t || [r.number, r.invoice, r.client, r.company, r.ref].join(' ').toLowerCase().includes(t)));
    const inPeriod = rows.filter((r) => inRange(r.at));
    const sales = inPeriod.filter((r) => r.type === 'invoice').reduce((a, r) => a + r.amount, 0);
    const received = inPeriod.filter((r) => r.type === 'payment').reduce((a, r) => a + r.amount, 0);
    const quoted = inPeriod.filter((r) => r.type === 'quote').reduce((a, r) => a + r.amount, 0);
    const pending = quotes.filter((q) => q.invoiceNumber).reduce((a, q) => a + Math.max(0, q.pricing.total - (q.paidAmount || 0)), 0);

    view.innerHTML = `
      <div class="head"><div><h1>History</h1><p>Every quotation sent, tax invoice raised and payment received, with date and time.</p></div>
        ${canManage ? `<a class="btn" href="/api/history.csv" download>${I.download}Export CSV</a>` : ''}</div>
      <section class="stats" aria-label="Totals">
        <div class="stat"><span class="k">Quoted</span><span class="v">${inr(quoted)}</span><span class="d">${inPeriod.filter((r) => r.type === 'quote').length} quotations sent</span></div>
        <div class="stat"><span class="k">Sales (invoiced)</span><span class="v">${inr(sales)}</span><span class="d">${inPeriod.filter((r) => r.type === 'invoice').length} tax invoices</span></div>
        <div class="stat"><span class="k">Received</span><span class="v">${inr(received)}</span><span class="d">${inPeriod.filter((r) => r.type === 'payment').length} payments</span></div>
        <div class="stat"><span class="k">Pending payments</span><span class="v">${inr(pending)}</span><span class="d">All open invoices</span></div>
      </section>
      <div class="toolbar">
        <select class="in mobile-filter" aria-label="Record type" data-filter-type>${TYPES.map(([k, l]) => `<option value="${k}" ${state.type === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
        <div class="seg desktop-filter" role="group" aria-label="Type">${TYPES.map(([k, l]) => `<button type="button" data-t="${k}" aria-pressed="${state.type === k}">${l}</button>`).join('')}</div>
        <div class="u-d-flex_gap-8px_fw-wrap">
          <select class="u-w-auto in" data-range aria-label="Period">${RANGES.map(([k, l]) => `<option value="${k}" ${state.range === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
          <div class="search">${I.search}<input class="in" type="search" placeholder="Client, number or transaction ID" aria-label="Search history" value="${esc(state.q)}" data-q></div>
        </div>
      </div>
      <div class="card tablecard">${list.length ? `<div class="scroll"><table class="list" aria-label="History">
        <thead><tr><th>Date and time</th><th>What</th><th>Client</th><th>Number</th><th>Transaction ID</th><th class="n">Amount</th></tr></thead>
        <tbody>${list.map((r) => `<tr tabindex="0" data-href="#quote-${esc(r.quoteId)}">
          <td class="u-ws-nowrap c-time"><span class="mono">${esc(fmtDate(r.at))}</span><br><span class="u-fs-12px muted mono">${esc(fmtTime(r.at))}</span></td>
          <td class="c-st"><span class="tag ${esc(r.type)}">${esc(LABEL[r.type] || r.type)}</span><br><span class="u-fs-12px muted">${esc(r.text)}</span></td>
          <td class="c-client">${esc(r.client)}${r.company ? `<span class="muted"> · ${esc(r.company)}</span>` : ''}</td>
          <td class="u-ws-nowrap c-num"><span class="mono">${esc(r.type === 'invoice' || r.type === 'payment' ? r.invoice || r.number : r.number)}</span></td>
          <td class="c-hide mono muted">${esc(r.ref || '—')}</td>
          <td class="n c-total">${r.type === 'payment' ? `<span class="u-c-pos">+${inr(r.amount)}</span>` : inr(r.amount)}</td></tr>`).join('')}</tbody></table></div>`
        : `<div class="empty">${I.clock}<b>Nothing in this period</b><span>Try another filter or a longer period.</span></div>`}</div>`;

    selectRows(view, list, canManage, 'history');
    $('[data-filter-type]', view).onchange = e => { state.type = e.target.value; draw(); };
    $$('[data-t]', view).forEach((b) => b.addEventListener('click', () => { state.type = b.dataset.t; draw(); }));
    $('[data-range]', view).addEventListener('change', (e) => { state.range = e.target.value; draw(); });
    const qi = $('[data-q]', view);
    qi.addEventListener('input', (e) => { state.q = e.target.value; const pos = qi.selectionStart; draw(); const n = $('[data-q]', view); n.focus(); n.setSelectionRange(pos, pos); });
  }
  draw();
}
