import { api, esc, inr, $, $$, toast } from '../ui.js';
import { startFromTemplate } from './newquote.js';

export async function templateView(root, { internal = false, canManage = false } = {}) {
  try {
    const data = await api(internal ? '/api/templates' : '/api/public/templates', { keepSession: true });
    const groups = [...new Set(data.templates.map(t => t.group))];
    const options = () => groups.map(g => `<optgroup label="${esc(g)}">${data.templates.filter(t => t.group === g).map(t =>
      `<option value="${esc(t.id)}" ${t.unavailable ? 'disabled' : ''}>${esc(t.name)}${t.unavailable ? ' (service removed)' : ''}</option>`).join('')}</optgroup>`).join('');
    root.innerHTML = `<header class="head"><div><h1>Rate card</h1><p>Choose a catalogue template, adjust its scope and preview the current price.</p></div></header>
      <nav class="tabs" aria-label="Rate card sections"><a href="#settings">${internal ? 'Rates and rules' : 'Hourly rates'}</a><a href="#settings-catalog">Service catalog</a><a class="on" aria-current="page" href="#settings-templates">Dynamic templates</a></nav>
      <div class="grid cols-new"><section class="card"><div class="fields">
        <label class="f"><span class="lbl">Start from a template</span><select class="in" data-template>${options()}</select></label>
        <div class="row2"><label class="f">Complexity<select class="in" data-complexity><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option></select></label>
        <label class="f">Delivery<select class="in" data-urgency><option value="normal">Normal</option><option value="rush">Rush</option></select></label></div>
        <h2>Included services</h2><div class="picker" data-services>${data.services.map(c => `<div class="pick" data-service="${esc(c.id)}">
          <input type="checkbox" aria-label="Include ${esc(c.name)}"><span><span class="nm">${esc(c.name)}</span><span class="mt">Per ${esc(c.unit)}${c.category ? ` · ${esc(c.category)}` : ''}</span></span>
          <input class="u-maxw-6rem in" type="number" min="1" max="1000" step="1" value="${esc(c.defaultQty)}" aria-label="Quantity for ${esc(c.name)}"></div>`).join('')}</div>
        ${canManage ? `<div class="divider"></div><label class="f">Team template name<input class="in" data-name maxlength="80" placeholder="e.g. Starter website with CRM"></label>
        <div class="toolbar"><button class="btn" type="button" data-save disabled>Save team template</button><button class="primary" type="button" data-use disabled>Use in new quote</button></div>` : ''}
        <p class="ferr" data-error role="alert"></p></div></section>
        <aside><section class="card"><h2>Live estimate</h2><div aria-live="polite" data-estimate></div></section></aside></div>`;
    const select = $('[data-template]', root), complexity = $('[data-complexity]', root), urgency = $('[data-urgency]', root);
    const rows = $$('[data-service]', root), output = $('[data-estimate]', root), error = $('[data-error]', root);
    const save = $('[data-save]', root), use = $('[data-use]', root);
    let timer, version = 0, valid = false;
    function ready(on) { valid = on; if (save) save.disabled = !on; if (use) use.disabled = !on; }
    function selection() {
      return { items: rows.filter(row => $('input[type=checkbox]', row).checked)
        .map(row => ({ id: row.dataset.service, qty: Number($('input[type=number]', row).value) })),
        complexity: complexity.value, urgency: urgency.value };
    }
    function refresh() {
      const seq = ++version, scope = selection();
      clearTimeout(timer); ready(false); error.textContent = '';
      if (!scope.items.length) { output.textContent = 'Select a service to see an estimate.'; return; }
      if (scope.items.some(i => !Number.isInteger(i.qty) || i.qty < 1 || i.qty > 1000)) { output.textContent = 'Enter whole quantities from 1 to 1,000.'; return; }
      output.textContent = 'Calculating…';
      timer = setTimeout(async () => {
        if (root.isConnected === false || version !== seq) return;
        try {
          const p = await api('/api/public/templates/estimate', { method: 'POST', body: scope, keepSession: true });
          if (version !== seq || root.isConnected === false) return;
          output.innerHTML = `<dl class="kv">${p.lines.map(l => `<dt>${esc(l.name)} · ${esc(l.qty)} ${esc(l.unit)}</dt><dd>${inr(l.amount)}</dd>`).join('')}
            <dt>Subtotal including overheads</dt><dd>${inr(p.subtotal)}</dd><dt>GST (${esc(p.gstPercent)}%)</dt><dd>${inr(p.gst)}</dd></dl>
            <div class="total"><span class="lbl">Estimated total</span><span class="fig">${inr(p.total)}</span></div><p class="muted">Preview only. No quotation or invoice has been created.</p>`;
          ready(true);
        } catch (ex) { if (seq === version) output.textContent = ex.message; }
      }, 180);
    }
    function apply(t) {
      if (!t) { refresh(); return; }
      select.value = t.id; complexity.value = t.complexity; urgency.value = t.urgency;
      const picks = new Map(t.items.map(i => [i.id, i.qty]));
      for (const row of rows) {
        const check = $('input[type=checkbox]', row), qty = $('input[type=number]', row);
        check.checked = picks.has(row.dataset.service); qty.disabled = !check.checked;
        qty.value = picks.get(row.dataset.service) ?? qty.defaultValue;
        row.classList.toggle('on', check.checked);
      }
      refresh();
    }
    select.onchange = () => apply(data.templates.find(t => t.id === select.value));
    complexity.onchange = refresh; urgency.onchange = refresh;
    for (const row of rows) {
      const check = $('input[type=checkbox]', row), qty = $('input[type=number]', row);
      check.onchange = () => { row.classList.toggle('on', check.checked); qty.disabled = !check.checked; refresh(); };
      qty.oninput = refresh;
    }
    if (use) use.onclick = () => { if (valid) startFromTemplate(selection()); };
    if (save) save.onclick = async () => {
      if (!valid) return;
      const name = $('[data-name]', root).value.trim();
      if (!name) { error.textContent = 'Enter a name before saving.'; return; }
      const scope = selection(); save.disabled = true;
      try {
        const saved = await api('/api/admin/templates', { method: 'POST', body: { ...scope, name } });
        data.templates.unshift({ ...scope, ...saved, group: 'Saved team templates' });
        if (!groups.includes('Saved team templates')) groups.unshift('Saved team templates');
        select.innerHTML = options(); apply(data.templates[0]);
        $('[data-name]', root).value = ''; toast('Team template saved');
      } catch (ex) { error.textContent = ex.message; save.disabled = !valid; }
    };
    apply(data.templates.find(t => !t.unavailable));
  } catch (ex) {
    root.innerHTML = `<section class="card"><h2>Could not load templates</h2><p class="muted">${esc(ex.message)}</p><button class="btn" type="button" data-retry>Try again</button></section>`;
    $('[data-retry]', root)?.addEventListener('click', () => templateView(root, { internal, canManage }));
  }
}
