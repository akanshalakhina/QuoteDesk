import { api, esc, inr, toast, $, $$ } from './ui.js';

const options = (values, pick) => values.map(value => `<option ${value === pick ? 'selected' : ''}>${esc(value)}</option>`).join('');
const amounts = [['prior', 'Prior billings'], ['spent', 'Prior operating costs'], ['losses', 'Prior write-offs not in costs'], ['cost', 'Expected costs · current 30 days']];
const units = ['setup', 'project', 'hour', 'day', 'month', 'module', 'page', 'unit'];
function row(data = {}) {
  const field = (key, label, type='text', attrs='') => `<label class="f">${label}<input class="in" type="${type}" data-prop="${key}" value="${esc(data[key] ?? '')}" ${attrs}></label>`;
  return `<div data-reference class="reference-row formgrid">
    ${field('name', 'Service', 'text', 'required maxlength="80"')}
    <label class="f">Per<select class="in" data-prop="unit">${options(units, data.unit)}</select></label>
    ${field('amount', 'Price before GST (₹)', 'number', 'required min="1" max="100000000" inputmode="numeric"')}
    ${field('provider', 'Provider / source name', 'text', 'required maxlength="80"')}
    ${field('observed', 'Checked on', 'date', 'required')}
    ${field('source', 'Public HTTPS source · optional', 'url', 'maxlength="280"')}
    <button type="button" class="btn sm" data-remove-ref>Remove reference</button></div>`;
}

// The buyer of QuoteDesk is the service provider. These scope prompts are
// starting points, not catalogue entries or vendor-provided prices.
const serviceStarters = [
  ['Other service', 'Other', 'project', '', '', ''],
  ['Static website', 'Web & mobile', 'project', 'web_pages', 'static website, static site', 'Pages, revisions and handover. Specify whether hosting and domain are extra.'],
  ['Dynamic website', 'Web & mobile', 'project', 'web_pages', 'dynamic website, dynamic site', 'List the screens, admin features and what the database includes.'],
  ['Online store', 'Web & mobile', 'project', 'web_pages', 'ecommerce website, online shop', 'State the product limit, payment setup and external provider fees.'],
  ['Static dashboard', 'Business software', 'project', 'admin_dashboard', 'static dashboard', 'List reports, data sources and update frequency.'],
  ['PostgreSQL setup', 'Cloud & data', 'setup', '', 'postgresql setup, postgres setup', 'Describe migration and configuration. Specify whether hosting is extra.'],
  ['WhatsApp API setup', 'Integrations', 'setup', 'integration', 'whatsapp business api, whatsapp api', 'Specify setup work. Exclude provider fees unless agreed.'],
  ['Monthly support', 'Maintenance', 'month', '', 'monthly support', 'List included hours and response time.'],
];
function myRateRows(card) {
  const items = card.catalog.filter(row => row.quickPick);
  if (!items.length) return '';
  return `<div class="owner-rate-list">${items.map(item => `
    <button type="button" data-start-rate="${esc(item.id)}"><span><b>${esc(item.name)}</b>
    <small>${item.fixedPrice ? `${inr(item.fixedPrice)} / ${esc(item.unit)}` : 'Current hourly rate'}</small></span>
    <span>+ Quote</span></button>`).join('')}</div>`;
}
export function serviceSetup(card) {
  return `<section class="card owner-card owner-services">
    <div class="owner-steps"><span>Owner setup</span><a href="#settings-catalog">Edit rate card →</a></div>
    <h2>What do you sell?</h2>
    <p class="muted">Save your regular services and prices once. Start a new quote here or find them under My services in New quote.</p>
    <div data-owner-rates>${myRateRows(card)}</div>
    <form data-owner-service class="owner-service-form">
      <div class="formgrid">
        <label class="f">Start with<select class="in" name="starter">${serviceStarters.map(([name], i) => `<option value="${i}">${esc(name)}</option>`).join('')}</select></label>
        <label class="f">Service name<input class="in" name="serviceName" maxlength="80" placeholder="e.g. 5-page website" required></label>
        <label class="f">Your base price (₹)<input class="in" name="fee" type="number" inputmode="numeric" min="1" max="10000000" required placeholder="Before GST"></label>
        <label class="f">Per<select class="in" name="unit">${options(units, 'project')}</select></label>
        <label class="f">Work hours per unit<input class="in" type="number" inputmode="decimal" name="effort" min="0.01" max="10000" step="0.01" placeholder="For scheduling" required></label>
        <label class="f">Matching words<input class="in" name="aliases" maxlength="240" placeholder="booking site, reservation website"></label>
      </div>
      <label class="f">Included work and exclusions<textarea class="in" rows="2" maxlength="220" name="scopeNote" placeholder="Describe what this price covers. Visible to clients."></textarea></label>
      <p class="help">Your price and scope become part of the published catalog. Fixed rates ignore complexity. Buffer, rush charges, discounts and GST still apply. New services require review.</p>
      <div class="savebar"><span class="ferr" data-service-error role="alert" hidden></span><button class="primary" type="submit">Save service</button></div>
    </form>
  </section>`;
}
export function bindServiceSetup(view, onSave, start) {
  const form = $('[data-owner-service]', view);
  if (!form) return;
  const fields = form.elements;
  const rows = $('[data-owner-rates]', view);
  const error = $('[data-service-error]', form);
  rows.onclick = event => {
    const button = event.target.closest('[data-start-rate]');
    if (button) start(button.dataset.startRate);
  };
  fields.starter.onchange = () => {
    const [name, , unit, , words, hint] = serviceStarters[fields.starter.value];
    fields.serviceName.value = fields.starter.value === '0' ? '' : name;
    fields.unit.value = unit;
    fields.aliases.value = words;
    fields.scopeNote.placeholder = hint || 'Describe your service and exclusions.';
    error.hidden = true;
  };
  form.onsubmit = async event => {
    event.preventDefault();
    const submit = $('[type=submit]', form);
    if (submit.disabled) return;
    const [, category, , replaces] = serviceStarters[fields.starter.value];
    const addItem = { name: fields.serviceName.value.trim(), unit: fields.unit.value,
      fixedPrice: Number(fields.fee.value), category, replaces, scopeNote: fields.scopeNote.value,
      keywords: fields.aliases.value.split(',').map(s => s.trim()).filter(Boolean),
      hours: { dev: Number(fields.effort.value) } };
    submit.disabled = true;
    error.hidden = true;
    try {
      const card = await api('/api/ratecard', { method: 'PUT', body: { addItem } });
      if (!form.isConnected) return;
      onSave(card);
      rows.innerHTML = myRateRows(card);
      form.reset();
      fields.starter.onchange();
      toast('Service saved. Choose + Quote to use it.');
    } catch (ex) {
      error.textContent = ex.message;
      error.hidden = false;
    } finally {
      submit.disabled = false;
    }
  };
}

export function ownerCard(summary) {
  if (!summary) return '';
  const p = summary.profile || {};
  const result = (label, amount) => amount == null ? '' : `<dt>${label}</dt><dd>${amount < 0 ? '−' : ''}${inr(Math.abs(amount))}</dd>`;
  return `<form class="card owner-card" data-profile>
    <h2>Business planning <span class="tag">Admin only</span></h2>
    <p class="muted">Not printed on documents or shared with clients. Enter whole rupees before GST. Compare the last 30 days with an earlier 30-day period.</p>
    <div class="formgrid"><label class="f">Business type<select class="in" name="sector">${options(summary.types, p.sector)}</select></label>
      <label class="f">Priority<select class="in" name="goal">${options(summary.goals, p.goal)}</select></label>
      <label class="f">Target margin<select class="in" name="margin">${Array.from({ length: 19 }, (_,i) => i*5).map(m => `<option value="${m}" ${(p.margin ?? 20) === m ? 'selected' : ''}>${m}%</option>`).join('')}</select></label>
      <label class="f">Services and exclusions<input class="in" name="focus" value="${esc(p.focus || '')}" maxlength="200" placeholder="Builds only, hosting separate"></label>
      ${amounts.map(([name,label]) => `<label class="f">${label}<input class="in" type="number" min="0" max="9999999999" inputmode="numeric" name="${name}" placeholder="Optional · ₹" value="${p[name] ?? ''}"></label>`).join('')}
    </div><div class="owner-comparison"><h3>Based on saved details</h3><dl class="kv">
      ${result('Prior result after write-offs', summary.historicalResult)}${result(`Billed · ${summary.count} invoices`, summary.billed)}
      ${result('Billed less estimated costs', summary.projectedResult)}${result('Billings for target margin', summary.goal)}${result('Gap to target', summary.shortfall)}
    </dl><p class="help">Based on issued invoices, not payments. This is a planning estimate, not a statement of profit or cash flow.</p></div>
    <h3>Unlisted services · price references</h3><p class="muted">Save dated Indian prices for comparison. The draft helper considers the same unit for 90 days. Fees, terms and scope can differ. These are not approved catalogue rates.</p>
    <div data-references>${(p.benchmarks || []).map(row).join('')}</div>
    <div class="savebar"><button class="btn" type="button" data-add-ref>Add reference</button><button class="primary" type="submit">Save private details</button></div>
    <p class="help">Set billable rates, variants and service limits in <a href="#settings-catalog">Service catalog</a>.</p>
  </form>`;
}
export function bindOwner(view, submit) {
  const form = $('[data-profile]', view);
  if (!form) return;
  const host = $('[data-references]', form);
  $('[data-add-ref]', form).onclick = () => {
    if (host.children.length >= 40) return toast('Keep up to 40 sources.', 'err');
    host.insertAdjacentHTML('beforeend', row());
    $('input', host.lastElementChild).focus();
  };
  host.onclick = e => e.target.closest('[data-remove-ref]')?.closest('[data-reference]').remove();
  form.onsubmit = e => {
    e.preventDefault();
    const benchmarks = $$('[data-reference]', host).map(el => Object.fromEntries($$('[data-prop]', el).map(input => [input.dataset.prop, input.value])));
    submit({ ...Object.fromEntries(new FormData(form)), benchmarks });
  };
}

// Reference lookups are a deliberate action with a generic name only. Draft
// recipients, text, rates and business planning details are never sent here.
export function referenceCard(q, rc) {
  const whatsapp = /\b(whatsapp|waba)\b/i.test(q.text || '') && /\b(api|waba)\b/i.test(q.text || '');
  const meta = /\bmeta\b/i.test(q.text || '') && /\bapi\b/i.test(q.text || '');
  return `<details class="card owner-card" ${whatsapp || meta ? 'open' : ''}>
    <summary>Check an unlisted service</summary>
    <p class="help">Compare one missing service. Review existing integration lines first to avoid charging twice. This never changes a quote on its own.</p>
    <form data-check-price class="fields"><label class="f">Service<input name="service" class="in" value="${whatsapp ? 'WhatsApp Business API setup' : meta ? 'Meta API' : ''}" placeholder="WhatsApp Business API setup" required maxlength="80"></label>
      <label class="f">Per<select name="unit" class="in">${options(units, 'setup')}</select></label>
      ${rc.aiAssist ? `<label class="f">Match method<select class="in" name="assist"><option value="local">Saved rates &amp; dated examples</option><option value="last">If unmatched, try AI grouping</option></select>
        <span class="help">Optional AI shares service names and unit only. No private details. It cannot set prices.</span></label>` : ''}
      <button class="btn" type="submit">Compare prices</button></form><div data-comparison aria-live="polite"></div>
    <p class="help">Add more sources under <a href="#admin-business">Business details</a>.</p></details>`;
}
export function bindReferences(view, openItem) {
  const form = $('[data-check-price]', view);
  if (!form) return;
  const host = $('[data-comparison]', view);
  let version = 0;
  form.oninput = () => { version++; host.replaceChildren(); };
  form.onsubmit = e => {
    e.preventDefault();
    compare(false);
  };
  async function compare(research) {
    const id = ++version;
    const name = form.service.value.trim();
    const unit = form.unit.value;
    host.textContent = research ? 'Checking published Indian prices…' : 'Checking…';
    try {
      const r = await api('/api/admin/compare', { method: 'POST', body: {
        name, unit, research, useAssistant: !research && form.assist?.value === 'last',
      } });
      if (id !== version || !form.isConnected) return;
      if (r.catalog) { host.textContent = `Already on your rate card: ${r.catalog.name} per ${r.catalog.unit}. Use the catalogue price.`; return; }
      if (r.reason) host.textContent = r.reason;
      else {
        const help = r.researched ? 'Search excerpts, not verified offers. The date is the lookup date. Check availability, inclusions, fees and GST at each source.' :
          `${r.assisted ? 'AI suggested this grouping. Check the scope. ' : ''}Dated references, not a market average. Confirm recurring fees separately.`;
        host.innerHTML = `<p><b>${inr(r.low)}${r.high === r.low ? '' : ' – ' + inr(r.high)} / ${esc(r.unit)}</b> before GST</p>
          <p class="help">${help}</p>
          ${r.matches.map((m, i) => `<div class="comparison-item"><b>${esc(m.name)}</b><br>${esc(m.provider)} · ${esc(m.observed)}
            ${m.source ? `<a href="${esc(m.source)}" target="_blank" rel="noopener noreferrer">Source ↗</a>` : ''}
            ${r.researched ? '<label class="check"><input type="checkbox" data-checked-source> I checked this rate and scope</label>' : ''}
            <button type="button" class="btn sm" data-suggested="${i}" ${r.researched ? 'disabled' : ''}>Review ${inr(m.amount)}</button></div>`).join('')}`;
        $$('[data-suggested]', host).forEach(btn => {
          const verified = $('[data-checked-source]', btn.parentElement);
          if (verified) verified.onchange = () => { btn.disabled = !verified.checked; };
          btn.onclick = () => openItem(name, r.matches[Number(btn.dataset.suggested)].amount);
        });
      }
      if (r.canResearch) {
        host.insertAdjacentHTML('beforeend', `<p class="help">Optional search shares “${esc(name)}” per ${esc(unit)} with OpenRouter and its search provider. Use a generic name only. Uses one shared AI allowance and may cost extra.</p>
          <button type="button" class="btn sm" data-research>Search Indian prices</button>`);
        $('[data-research]', host).onclick = () => compare(true);
      }
    } catch (error) { if (id === version) host.textContent = error.message; }
  }
}
