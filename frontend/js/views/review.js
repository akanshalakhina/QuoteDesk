import { selectRows } from '../selection.js';
import { api, esc, inr, I, clock, isDraft, STAGE, stageOf, KIND, LANE } from '../ui.js';

export async function review(view, { archive = false, canManage = false } = {}) {
  const quotes = (await api('/api/quotes')).filter(q => isDraft(q) && (q.reviewBucket === 'archive') === archive).sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
  const risk = quotes.filter((q) => stageOf(q) !== 'on_track').length;

  view.innerHTML = `
    <div class="head"><div><h1>${archive ? 'Archive' : 'Review desk'}</h1>
      <p>${archive ? 'Quotes above ₹2,00,000 including GST. Nothing is emailed until an administrator reviews and approves the suggested price.' : 'Drafts needing a human check. Quotes above ₹2,00,000 are in the high-value Archive.'}</p></div></div>
    ${quotes.length ? `
      ${risk ? `<div class="u-m-0-0-16px notice">${risk} ${risk === 1 ? 'draft is' : 'drafts are'} past the 40 minute alert. Oldest first below.</div>` : ''}
      <div class="card tablecard"><div class="scroll"><table class="list" aria-label="Drafts waiting for review">
        <thead><tr><th>Time left</th><th>Client</th><th>Why it was held</th><th>Type</th><th class="n">Suggested total</th><th><span hidden>Open</span></th></tr></thead>
        <tbody>${quotes.map((q) => `
          <tr tabindex="0" data-href="#quote-${esc(q.id)}">
            <td class="c-time">${clock(q)}<br><span class="stage ${stageOf(q)}">${STAGE[stageOf(q)]}</span></td>
            <td class="c-num"><b class="u-fwt-500">${esc(q.client.name)}</b><br><span class="u-fs-12px muted mono">${esc(q.number)}</span></td>
            <td class="u-ws-normal_maxw-360px c-client ink2">${esc(q.reason || '')}</td>
            <td class="c-hide"><span class="tag">${KIND[q.kind] || ''}</span><br><span class="u-fs-12px muted">${esc(LANE[q.extraction.source] || '')}</span></td>
            <td class="n c-total">${inr(q.pricing.total)}</td>
            <td class="u-ta-right c-hide"><a class="btn sm" href="#quote-${esc(q.id)}">Review</a></td>
          </tr>`).join('')}</tbody></table></div></div>`
    : `<div class="card"><div class="empty">${I.check}<b>${archive ? 'No high-value quotes awaiting approval' : 'Nothing waiting in the Review desk'}</b><span>${archive ? 'New enquiries above ₹2,00,000 appear here after pricing.' : 'High-value drafts appear separately in Archive.'}</span>${canManage ? `<a class="u-mt-8px btn" href="#new">${I.plus}New quote</a>` : ''}</div></div>`}`;
  selectRows(view, quotes, canManage, archive ? 'archive' : 'review');
}
