// Structured client preferences are never prices or automatic billable line items.
import { api, esc, $, $$ } from './ui.js';

const option = (value, label = value) => `<option value="${esc(value)}">${esc(label)}</option>`;
const maximum = 12;
const labels = {
  clientType: 'Client type', goal: 'Project goal', budget: 'Budget', timeline: 'Target timeline',
  platform: 'Target platform', scale: 'Audience', readiness: 'Content and design', contact: 'Preferred follow-up',
  hosting: 'Hosting', database: 'Database', storage: 'File storage', deliveryNetwork: 'Content delivery', retention: 'Backup & retention',
};

export function briefPayload(form) {
  const data = Object.fromEntries(new FormData(form));
  data.selections = $$('[data-scope-row]', form).flatMap(row => {
    const id = $('[data-service]', row).value;
    const preset = $('[data-quantity]', row).value;
    const qty = Number(preset === 'more' ? $('[data-custom-qty]', row).value : preset);
    return id ? [{ id, qty }] : [];
  });
  return data;
}

export async function mountOnboarding(form, { includeService = true, defaults = {} } = {}) {
  const host = form.querySelector?.('[data-onboarding]');
  if (!host) return;
  let data;
  try {
    data = await api('/api/public/onboarding', { keepSession: true });
  } catch {
    host.textContent = 'Use the message box to describe your project.';
    return;
  }
  const { choices, services } = data;
  const categories = [...new Set(services.map(s => s.category))].sort();
  const choose = field => `<label class="f"><span class="lbl">${esc(labels[field])}</span>
    <select class="in" name="${field}">${option('', field === 'contact' ? 'By email' : 'Not decided')}${(choices[field] || []).map(s => option(s)).join('')}</select></label>`;
  const pair = (left, right) => `<div class="row2">${choose(left)}${right ? choose(right) : ''}</div>`;
  host.innerHTML = `${includeService ? `<div class="scope-builder">
    <div data-scope-rows></div><div class="scope-tools">
      <button type="button" class="btn sm" data-add-service>+ Add another service</button>
      <span class="help" role="status" data-count></span>
    </div></div>` : ''}
    <details class="client-more"><summary>Project &amp; contact details · optional</summary>
      ${pair('clientType', 'goal')}${pair('budget', 'timeline')}${pair('platform', 'scale')}${pair('readiness', 'contact')}
      <div class="row2">
        <label class="f"><span class="lbl">Phone</span><input class="in" name="phone" autocomplete="tel" type="tel" maxlength="24" placeholder="For a call or WhatsApp"></label>
        <label class="f"><span class="lbl">City</span><input class="in" name="city" autocomplete="address-level2" maxlength="70"></label>
      </div>
      <p class="help">Quotes and invoices go by email. Add a phone number if you prefer a call or WhatsApp.</p>
    </details>
    <details class="client-more"><summary>Hosting, files &amp; backups · optional</summary>
      ${pair('hosting', 'database')}${pair('storage', 'deliveryNetwork')}${pair('retention')}
      <p class="help">Preferences for this project only. Choices do not start a subscription, add fees or delete records.</p>
    </details>`;
  for (const input of $$('[name]', host)) {
    if (defaults[input.name]) input.value = defaults[input.name];
  }
  if (!includeService) return;

  const text = form.elements.namedItem('text');
  const list = $('[data-scope-rows]', host);
  const add = $('[data-add-service]', host);
  const rows = () => $$('[data-scope-row]', list);
  const selected = () => $$('[data-service]', list).map(input => input.value).filter(Boolean);
  function update() {
    const ids = selected();
    const entries = rows();
    text.required = ids.length === 0;
    add.disabled = entries.length >= Math.min(maximum, services.length) || ids.length !== entries.length;
    $('[data-count]', host).textContent = ids.length ? `${ids.length} of ${maximum} services selected` : 'Or describe the work below';
    entries.forEach((row, index) => {
      $('[data-index]', row).textContent = `Service ${index + 1}`;
      $('[data-remove]', row).hidden = entries.length === 1 && !ids.length;
      const pick = $('[data-service]', row);
      for (const item of pick.options) item.disabled = !!item.value && item.value !== pick.value && ids.includes(item.value);
    });
  }
  function rowFor(preset = null, quantity = null) {
    if (rows().length >= maximum) return;
    const row = document.createElement('section');
    row.className = 'scope-entry';
    row.dataset.scopeRow = '';
    row.innerHTML = `<div class="scope-tools"><strong data-index></strong>
      <button class="ghostbtn sm" type="button" data-remove>Remove</button></div>
      <div class="row2"><label class="f"><span class="lbl">Category</span>
        <select class="in" data-group>${option('', 'All categories')}${categories.map(c => option(c)).join('')}</select></label>
        <label class="f"><span class="lbl">Service</span><select class="in" data-service></select></label></div>
      <div class="service-scope" data-scope hidden>
        <label class="f"><span class="lbl" data-unit>Quantity</span>
          <select class="in" data-quantity>${Array.from({ length: 20 }, (_, i) => option(String(i + 1))).join('')}${option('more', 'Other quantity')}</select>
          <input class="in" data-custom-qty type="number" min="1" max="1000" inputmode="numeric" aria-label="Other quantity" hidden disabled></label>
        <span class="help" data-note></span></div>`;
    list.append(row);
    const group = $('[data-group]', row);
    const service = $('[data-service]', row);
    const units = $('[data-quantity]', row);
    const custom = $('[data-custom-qty]', row);
    function syncQuantity() {
      custom.hidden = custom.disabled = !service.value || units.value !== 'more';
      custom.required = !custom.disabled;
    }
    function syncService(qty) {
      const pick = services.find(s => s.id === service.value);
      $('[data-scope]', row).hidden = !pick;
      units.disabled = !pick;
      const count = qty || pick?.defaultQty || 1;
      units.value = count > 20 ? 'more' : String(count);
      custom.value = count > 20 ? count : '';
      $('[data-unit]', row).textContent = `Quantity · ${pick?.unit || 'unit'}`;
      $('[data-note]', row).textContent = pick?.scopeNote || 'Describe the details below.';
      syncQuantity();
      update();
    }
    function filter(id = '') {
      const matches = services.filter(s => !group.value || s.category === group.value);
      service.innerHTML = option('', 'Choose a service') + matches.map(s => option(s.id, s.name)).join('');
      service.value = id;
      syncService(id ? quantity : null);
    }
    group.onchange = () => filter();
    service.onchange = () => syncService();
    units.onchange = syncQuantity;
    $('[data-remove]', row).onclick = () => {
      row.remove();
      if (!rows().length) rowFor();
      update();
    };
    group.value = preset?.category || '';
    filter(preset?.id);
    return row;
  }
  add.onclick = () => rowFor()?.querySelector('[data-group]').focus();
  rowFor();

  const helper = document.createElement('section');
  helper.className = 'scope-assist';
  helper.innerHTML = `<div class="scope-tools"><button type="button" class="btn sm" data-suggest>Suggest services from my brief</button>
    <span class="help">Keyword match · no AI</span></div><div role="status" data-ideas></div>`;
  (text.closest('label') || text).after(helper);
  const button = $('[data-suggest]', helper);
  const ideas = $('[data-ideas]', helper);
  text.addEventListener('input', () => ideas.replaceChildren());
  button.onclick = async () => {
    const brief = text.value.trim();
    if (brief.length < 3) {
      ideas.textContent = 'First describe the work in the box above.';
      text.focus();
      return;
    }
    button.disabled = true;
    try {
      const preview = await api('/api/public/scope', { method: 'POST', keepSession: true, body: { text: brief } });
      if (text.value.trim() !== brief || !helper.isConnected) return;
      ideas.innerHTML = `<p class="help">${preview.items.length ? 'Review before adding. Suggestions are not selected automatically.' : 'We need a little more detail.'}</p>
        <div class="scope-tools" data-suggested-items></div>
        ${preview.questions.length ? `<ul>${preview.questions.map(q => `<li>${esc(q)}</li>`).join('')}</ul>` : ''}`;
      for (const { id, qty } of preview.items) {
        const pick = services.find(s => s.id === id);
        if (!pick || selected().includes(id)) continue;
        const action = document.createElement('button');
        action.type = 'button';
        action.className = 'btn sm';
        action.textContent = `+ ${pick.name} · ${qty}`;
        action.onclick = () => {
          if (selected().includes(id)) return action.remove();
          if (selected().length >= maximum) {
            ideas.textContent = 'Limit of 12 selections reached. Put any remaining services in the brief.';
            return;
          }
          rows().find(entry => !$('[data-service]', entry).value)?.remove();
          rowFor(pick, qty);
          action.remove();
        };
        $('[data-suggested-items]', ideas).append(action);
      }
    } catch (error) {
      ideas.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  };
}
