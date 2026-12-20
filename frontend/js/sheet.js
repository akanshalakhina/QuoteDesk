// The quotation sheet: the one rich element on the screen.
import { esc, inr, fmtDate, I, isDraft, fmtMin } from './ui.js';

export function gstField(mode = 'intra') {
  return `<label class="f"><span class="lbl">GST treatment</span>
    <select class="in" name="gstMode">
      <option value="intra" ${mode === 'intra' ? 'selected' : ''}>Intra-state · CGST + SGST</option>
      <option value="inter" ${mode === 'inter' ? 'selected' : ''}>Inter-state · IGST</option>
    </select><span class="help">Check the place of supply before sending.</span></label>`;
}

export function taxRows(p) {
  return p.gstLines?.length ? p.gstLines : [{ label: `GST ${p.gstPercent}%`, amount: p.gst }];
}

// Splitting an odd rupee of GST produces two exact half-rupee amounts.
export const lineAmount = value => Number.isInteger(value) ? inr(value) :
  '₹' + value.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function discountFields(adjustment = null) {
  const options = [['none', 'Select discount (% or ₹)'], ['p5', '5%'], ['p10', '10%'], ['p15', '15%'], ['p20', '20%'],
    ['percent', 'Custom percentage (%)'], ['fixed', 'Fixed amount (₹)']];
  return `<div class="row2 discount-fields">
    <label class="f"><span class="lbl">Admin discount</span><select class="in" name="discountKind">${options.map(([k, label]) => `<option value="${k}" ${k === adjustment?.kind ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
    <label class="f" data-discount-amount ${adjustment ? '' : 'hidden'}><span class="lbl">Value before GST</span><input class="in" name="discountValue" inputmode="decimal" type="number" step="0.01" min="0.01" value="${esc(adjustment?.value || '')}"></label>
  </div><span class="help">Choose a percentage or fixed amount before GST. Replaces the loyalty discount.</span>`;
}
export function chosenDiscount(form) {
  const kind = form.elements.namedItem('discountKind').value;
  if (kind === 'none') return null;
  if (/^p(5|10|15|20)$/.test(kind)) return { kind: 'percent', value: Number(kind.slice(1)) };
  const value = Number(form.elements.namedItem('discountValue').value);
  if (!(value > 0) || (kind === 'fixed' && !Number.isSafeInteger(value)) || (kind === 'percent' && value >= 100)) {
    throw new Error('Choose a positive discount below 100% or a whole rupee amount.');
  }
  return { kind, value };
}
export function syncDiscount(form) {
  const kind = form.elements.namedItem('discountKind').value;
  const input = form.elements.namedItem('discountValue');
  const custom = ['percent', 'fixed'].includes(kind);
  form.querySelector('[data-discount-amount]').hidden = !custom;
  const label = form.querySelector('[data-discount-amount] .lbl');
  label.textContent = kind === 'fixed' ? 'Amount off (₹)' : 'Discount (%)';
  input.disabled = !custom;
  input.required = custom;
  input.step = kind === 'percent' ? '0.01' : '1';
  input.min = input.step;
  input.max = kind === 'percent' ? '99.99' : '100000000';
}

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
    <tr><td class="item">${esc(l.description)}${l.fixed ? ' <span class="tag">fixed base</span>' : ''}${l.scopeNote ? `<span class="help scope-note">${esc(l.scopeNote)}</span>` : ''}${l.custom ? ' <span class="tag">custom price</span>' : ''}</td><td>${stepper(l, editable)}</td><td class="n">${l.hours}</td><td class="n">${inr(l.amount)}</td>
    ${editable ? `<td><button type="button" class="rm" data-rm="${esc(l.id)}" aria-label="Remove ${esc(l.description)}">${I.x}</button></td>` : ''}</tr>`).join('');
  const pad = editable ? '<td></td>' : '';
  const ov = p.lines.filter((l) => l.overhead).map((l) => `<tr class="ov"><td>${esc(l.description)}</td><td></td><td class="n">${l.hours}</td><td class="n">${inr(l.amount)}</td>${pad}</tr>`).join('');
  const sum = [['Contingency buffer', p.contingency], p.rush && ['Rush delivery', p.rush],
    p.discount && [p.discountLabel || 'Loyalty discount', -p.discount], ['Subtotal', p.subtotal],
    ...taxRows(p).map(tax => [tax.label, tax.amount])]
    .filter(Boolean).map(([k, v]) => `<tr class="sum"><td colspan="3">${esc(k)}</td><td class="n">${v < 0 ? '−' : ''}${lineAmount(Math.abs(v))}</td>${pad}</tr>`).join('');
  const empty = `<tr><td colspan="${editable ? 5 : 4}" class="u-h-64px muted">No items yet. ${editable ? 'Add one from the catalog above.' : ''}</td></tr>`;
  return `<div class="scroll"><table class="items">
    <thead><tr><th>Item</th><th class="n">Qty</th><th class="n">Hours</th><th class="n">Amount</th>${editable ? '<th><span hidden>Remove</span></th>' : ''}</tr></thead>
    <tbody>${items || empty}${ov}${sum}</tbody></table></div>`;
}

export function totalBlock(p, label = 'Total payable') {
  return `<div class="total"><span class="lbl">${esc(label)}</span><span class="fig">${inr(p.total)}</span></div>`;
}

export function sheet(q, rateCard, { animate = false, readOnly = false } = {}) {
  const p = q.pricing;
  const e = q.extraction;
  const editable = !readOnly && isDraft(q);
  const used = new Set(e.items.map((i) => i.id));
  const addOpts = rateCard.catalog.filter((c) => !used.has(c.id)).map((c) => `<option value="${esc(c.id)}">${esc(c.category)} · ${esc(c.name)}</option>`).join('');
  const stamp = q.invoiceNumber
    ? `<div class="stamp inv">Tax invoice<small>${esc(q.invoiceNumber)}</small></div>`
    : q.sentAt ? `<div class="stamp">Sent<small>${esc(fmtMin(q.minutesToSend))} after inquiry</small></div>` : '';
  return `<article class="sheet${animate ? ' rise' : ''}" aria-label="Quotation ${esc(q.number)}">
    <div class="sheet-head">
      <div class="doc"><b>${q.invoiceNumber ? 'Tax invoice' : q.provisional ? `Working estimate · v${q.provisional.revision}` : 'Quotation'}</b><span class="mono">${esc(q.invoiceNumber || q.number)}</span> · ${esc(fmtDate(q.acceptedAt || q.createdAt))}${q.invoiceNumber ? `<br>Against quotation <span class="mono">${esc(q.number)}</span>` : ''}</div>
      ${stamp}
      <div class="billto">Bill to<b>${esc(q.client.name)}</b>${q.client.company ? esc(q.client.company) + '<br>' : ''}${q.client.email ? esc(q.client.email) : '<span class="missing">Email missing</span>'}</div>
    </div>
    ${q.provisional && !q.invoiceNumber ? '<p class="note">Scope changes require fresh approval. Final invoice due within 48 hours of confirmation. No payment due yet.</p>' : ''}
    ${editable && q.scopeChecks?.length ? `<section class="scope-panel"><b>Confirm before sending</b><ul>${q.scopeChecks.map(note => `<li>${esc(note)}</li>`).join('')}</ul></section>` : ''}
    ${e.summary ? `<p class="note">${esc(e.summary)}</p>` : ''}
    ${e.unmatched?.length ? `<p class="note warn">Not in the catalog, price by hand: ${e.unmatched.map(esc).join(', ')}</p>` : ''}
    ${editable ? `<div class="controls">
      <label class="f"><span class="lbl">Complexity</span><select class="in" data-field="complexity">${[['low', 'Low ×1.0'], ['medium', 'Medium ×1.25'], ['high', 'High ×1.5']].map(([v, t]) => `<option value="${v}" ${v === p.complexity ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      <label class="f"><span class="lbl">Delivery</span><select class="in" data-field="urgency"><option value="normal" ${p.urgency === 'normal' ? 'selected' : ''}>Normal</option><option value="rush" ${p.urgency === 'rush' ? 'selected' : ''}>Rush, +${rateCard.overheads.rushPercent}%</option></select></label>
      ${addOpts ? `<label class="f wide"><span class="lbl">Add item</span><select class="in" data-field="add"><option value="">Choose a catalog item</option>${addOpts}</select></label>` : ''}
      <button type="button" class="u-as-end btn" data-discount>${q.adjustment ? 'Edit discount' : 'Add discount'}</button>
      <button type="button" class="u-as-end btn" data-custom>${I.plus}Custom item</button>
    </div>` : ''}
    ${lineRows(p, { editable })}
    ${totalBlock(p, q.invoiceNumber ? 'Invoice total' : q.provisional ? 'Estimated total' : 'Quotation total')}
  </article>`;
}
