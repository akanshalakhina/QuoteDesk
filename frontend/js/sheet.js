// The quotation sheet: the one rich element on the screen.
import { esc, inr, fmtDate, I, isDraft, fmtMin } from './ui.js';

function stepper(l, editable) {
  if (!editable || l.custom) return `<div class="qtycell"><span class="mono">${esc(l.qty)}</span><span class="u">${esc(l.unit)}</span></div>`;
  return `<div class="qtycell"><span class="stepper">
    <button type="button" data-dec="${esc(l.id)}" aria-label="Fewer ${esc(l.unit)}s">${I.minus}</button>
    <input type="number" min="0" value="${esc(l.qty)}" data-qty="${esc(l.id)}" aria-label="Quantity for ${esc(l.description)}">
    <button type="button" data-inc="${esc(l.id)}" aria-label="More ${esc(l.unit)}s">${I.plus}</button>
  </span><span class="u">${esc(l.unit)}</span></div>`;
}

export function lineRows(p, { editable = false } = {}) {
  const items = p.lines.filter((l) => !l.overhead).map((l) => `
    <tr><td class="item">${esc(l.description)}${l.custom ? ' <span class="tag">custom price</span>' : ''}</td><td>${stepper(l, editable)}</td><td class="n">${l.hours}</td><td class="n">${inr(l.amount)}</td>
    ${editable ? `<td><button type="button" class="rm" data-rm="${esc(l.id)}" aria-label="Remove ${esc(l.description)}">${I.x}</button></td>` : ''}</tr>`).join('');
  const pad = editable ? '<td></td>' : '';
  const ov = p.lines.filter((l) => l.overhead).map((l) => `<tr class="ov"><td>${esc(l.description)}</td><td></td><td class="n">${l.hours}</td><td class="n">${inr(l.amount)}</td>${pad}</tr>`).join('');
  const sum = [['Contingency buffer', p.contingency], p.rush && ['Rush delivery', p.rush], p.discount && ['Loyalty discount', -p.discount], ['Subtotal', p.subtotal], [`GST ${p.gstPercent}%`, p.gst]]
    .filter(Boolean).map(([k, v]) => `<tr class="sum"><td colspan="3">${k}</td><td class="n">${v < 0 ? '−' + inr(-v) : inr(v)}</td>${pad}</tr>`).join('');
  const empty = `<tr><td colspan="${editable ? 5 : 4}" class="muted" style="height:64px">No items yet. ${editable ? 'Add one from the catalog above.' : ''}</td></tr>`;
  return `<div class="scroll"><table class="items">
    <thead><tr><th>Item</th><th class="n">Qty</th><th class="n">Hours</th><th class="n">Amount</th>${editable ? '<th><span hidden>Remove</span></th>' : ''}</tr></thead>
    <tbody>${items || empty}${ov}${sum}</tbody></table></div>`;
}

export function totalBlock(p) {
  return `<div class="total"><span class="lbl">Total payable<br>${p.totalHours} hours, about ${p.timelineWeeks} ${p.timelineWeeks === 1 ? 'week' : 'weeks'}</span><span class="fig">${inr(p.total)}</span></div>`;
}

export function sheet(q, rateCard, { animate = false, readOnly = false } = {}) {
  const p = q.pricing;
  const e = q.extraction;
  const editable = !readOnly && isDraft(q);
  const used = new Set(e.items.map((i) => i.id));
  const addOpts = rateCard.catalog.filter((c) => !used.has(c.id)).map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');
  const stamp = q.invoiceNumber
    ? `<div class="stamp inv">Tax invoice<small>${esc(q.invoiceNumber)}</small></div>`
    : q.sentAt ? `<div class="stamp">Sent<small>${esc(fmtMin(q.minutesToSend))} after inquiry</small></div>` : '';
  return `<article class="sheet${animate ? ' rise' : ''}" aria-label="Quotation ${esc(q.number)}">
    <div class="sheet-head">
      <div class="doc"><b>${q.invoiceNumber ? 'Tax invoice' : 'Quotation'}</b><span class="mono">${esc(q.invoiceNumber || q.number)}</span> · ${esc(fmtDate(q.acceptedAt || q.createdAt))}${q.invoiceNumber ? `<br>Against quotation <span class="mono">${esc(q.number)}</span>` : ''}</div>
      ${stamp}
      <div class="billto">Bill to<b>${esc(q.client.name)}</b>${q.client.company ? esc(q.client.company) + '<br>' : ''}${q.client.email ? esc(q.client.email) : '<span class="missing">Email missing</span>'}</div>
    </div>
    ${e.summary ? `<p class="note">${esc(e.summary)}</p>` : ''}
    ${e.unmatched?.length ? `<p class="note warn">Not in the catalog, price by hand: ${e.unmatched.map(esc).join(', ')}</p>` : ''}
    ${editable ? `<div class="controls">
      <label class="f"><span class="lbl">Complexity</span><select class="in" data-field="complexity">${[['low', 'Low ×1.0'], ['medium', 'Medium ×1.25'], ['high', 'High ×1.5']].map(([v, t]) => `<option value="${v}" ${v === p.complexity ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      <label class="f"><span class="lbl">Delivery</span><select class="in" data-field="urgency"><option value="normal" ${p.urgency === 'normal' ? 'selected' : ''}>Normal</option><option value="rush" ${p.urgency === 'rush' ? 'selected' : ''}>Rush, +${rateCard.overheads.rushPercent}%</option></select></label>
      ${addOpts ? `<label class="f wide"><span class="lbl">Add item</span><select class="in" data-field="add"><option value="">Choose a catalog item</option>${addOpts}</select></label>` : ''}
      <button type="button" class="btn" data-custom style="align-self:end">${I.plus}Custom item</button>
    </div>` : ''}
    ${lineRows(p, { editable })}
    ${totalBlock(p)}
    <p class="terms">Complexity ${esc(p.complexity)} at ×${p.multiplier}${p.urgency === 'rush' ? ', rush delivery' : ''}. Payment 40% advance, 40% on beta, 20% on go-live. Valid 15 days.</p>
  </article>`;
}
