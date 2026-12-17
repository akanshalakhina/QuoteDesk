import { remember, recall } from '../session.js';
import { api, esc, inr, I, toast, setErr, openDialog, $, $$ } from '../ui.js';
import { discountFields, chosenDiscount, syncDiscount } from '../sheet.js';
import { mountOnboarding } from '../onboarding.js';

const SAMPLES = [
  ['Online store', 'Need an online store for our clothing brand: around 12 pages, product catalog with cart, Razorpay payment, admin dashboard to manage orders, WhatsApp and email notifications, and Shiprocket integration. Also hosting and 3 months maintenance.'],
  ['Hinglish app', 'Hume ek mobile app chahiye android aur ios dono pe, login with OTP, payment UPI se, aur ek admin panel. Reports bhi chahiye monthly sales ke. Thoda urgent hai, next week se start karna hai.'],
  ['Simple website', 'Need a simple 5 page company website with login, hosting and deployment setup.'],
  ['Vague request', 'We are a logistics startup, want something custom to manage our operations, maybe automate stuff with AI, not sure exactly what, can you figure out what we need and share pricing.'],
];

// Draft survives navigation within the session
const emptyDraft = () => ({
  mode: 'catalog', client: {}, text: '', picks: {}, custom: {}, prices: {}, complexity: 'medium', urgency: 'normal',
});
const draft = emptyDraft();
export function restoreDraft() {
  const saved = recall('draft');
  Object.assign(draft, emptyDraft(), saved || {});
  // Restoring a draft is not approval to send anything or use an assistant.
  if (saved) Object.assign(draft.client, { sendMode: 'review', assistant: 'manual' });
}
function keepDraft() {
  const hasWork = Object.keys(draft.picks).length || draft.text || Object.keys(draft.client).length;
  return remember('draft', hasWork ? draft : undefined);
}

export function quickAdd(id) {
  if (!id) return;
  const picks = new Map(Object.entries(draft.picks));
  if (picks.size >= 100 && !picks.has(id)) return toast('Review your open quote before adding more services.', 'err');
  if (picks.get(id) >= 1000) return toast('Maximum quantity reached.', 'err');
  picks.set(id, (picks.get(id) || 0) + 1);
  draft.picks = Object.fromEntries(picks);
  draft.mode = 'catalog';
  keepDraft();
  location.hash = 'new';
}

export function startFromTemplate(scope) {
  // A new client must be chosen deliberately; never carry an old draft recipient into a template.
  Object.assign(draft, emptyDraft(), {
    picks: Object.fromEntries(scope.items.map(i => [i.id, i.qty])), complexity: scope.complexity, urgency: scope.urgency });
  keepDraft();
  location.hash = 'new';
}

// Only aggregate catalogue IDs. Never reuse client fields, custom lines,
// quoted quantities, discounts or historic amounts from the old documents.
export function serviceHistory(quotes, catalog, now = Date.now()) {
  const current = new Set(catalog.map(c => c.id));
  const counts = new Map();
  const since = now - 30 * 86400000;
  for (const q of quotes) {
    if (q.status === 'discarded') continue;
    const created = Date.parse(q.createdAt);
    const sold = q.invoiceNumber && ['accepted', 'paid'].includes(q.status) ? Date.parse(q.acceptedAt) : NaN;
    const rows = q.pricing?.lines?.length ? q.pricing.lines : q.extraction?.items || [];
    const seen = new Set();
    for (const item of rows) {
      const id = item.id;
      if (item.custom || item.overhead || !(item.qty > 0) || !current.has(id) || seen.has(id)) continue;
      seen.add(id);
      const hit = counts.get(id) || { id, count: 0, quoted: 0, sold: 0 };
      if (created > 0 && created <= now) {
        hit.quoted = Math.max(hit.quoted, created);
        if (created >= since) hit.count++;
      }
      if (sold > 0 && sold <= now) hit.sold = Math.max(hit.sold, sold);
      counts.set(id, hit);
    }
  }
  const all = [...counts.values()];
  const latest = key => all.filter(item => item[key]).sort((a, b) => b[key] - a[key]);
  return {
    frequent: all.filter(item => item.count).sort((a, b) => b.count - a.count || b.quoted - a.quoted).slice(0, 6),
    quoted: latest('quoted').slice(0, 8),
    sold: latest('sold').slice(0, 8),
  };
}

const unitCount = n => `${n} service${n === 1 ? '' : 's'}`;
const normalize = s => s.toLowerCase().replace(/[_-]+/g, ' ').trim();

function scopePicker(rc, canManage) {
  const groups = [...new Set(rc.catalog.map(c => c.category))].sort();
  return `<section class="nq-lookup" data-pane="catalog" aria-label="Choose services">
    <button type="button" class="nq-jump" data-view-quote>
      ${I.file}<span data-mobile-count></span><b>View quote <span data-mobile-total></span></b>${I.next}
    </button>
    <div class="card nq-search">
      <label class="f"><span class="lbl">Service lookup</span><span class="search">${I.search}
        <input type="search" class="in" data-filter autocomplete="off" enterkeyhint="search"
          placeholder="Search by service, code or keyword" aria-label="Search the catalog"></span></label>
      <label class="f"><span class="lbl">Category</span><select class="in" data-category>
        <option value="">All categories</option>${groups.map(g => `<option>${esc(g)}</option>`).join('')}
      </select></label>
      ${canManage ? `<button type="button" class="primary nq-add" data-new-item>${I.plus}Add item</button>` : ''}
    </div>
    <span class="ferr" role="alert" data-pickerr hidden></span>
    ${canManage ? `<section data-owner-shortcuts hidden>
      <div class="nq-section-title"><h2>My services</h2><a href="#admin-business">Manage prices</a></div>
      <div class="nq-recent" data-owner-items></div>
    </section>` : ''}
    <div data-shortcuts>
      <p class="nq-hint" role="status" data-history-status>Loading previous services…</p>
      <section data-frequent hidden>
        <div class="nq-section-title"><h2>Frequent services <small>Last 30 days</small></h2><span>Tap to add 1 unit</span></div>
        <div class="nq-frequent" data-frequent-items></div>
      </section>
      <section data-recent hidden>
        <div class="nq-section-title"><label class="nq-recent-mode">
          <select data-recent-source aria-label="Recent service history">
            <option value="sold">Recently sold</option><option value="quoted">Recently quoted</option>
          </select>${I.down}</label></div>
        <div class="nq-recent" data-recent-items></div>
      </section>
    </div>
    <section class="nq-library">
      <div class="nq-section-title"><h2 data-list-title>Service catalog</h2>
        <button type="button" class="nq-text" data-reset-search hidden>Clear filters</button></div>
      <div class="card nq-results" data-results></div>
    </section>
    <p class="nq-hint">Hourly prices reflect complexity. Fixed bases include PM and QA. The active quote includes overheads, discounts and GST.</p>
  </section>`;
}

function quotePanel(rc, canManage) {
  const limit = inr(Math.min(200000, rc.autoSend.maxTotal));
  const complexities = [['low', 'Low'], ['medium', 'Medium'], ['high', 'High']];
  return `<section class="card nq-active" data-side tabindex="-1" aria-label="Active quote">
    <div class="nq-title">
      <h2>${I.file} Active quote</h2>
      <span class="nq-count" data-cart-count data-catalog-only></span>
      <button type="button" class="nq-text" data-clear data-catalog-only>Clear items</button>
    </div>
    <div class="nq-client">
      ${canManage ? `<label class="f nq-existing" hidden data-reuse-contact><span class="lbl">Recent client</span>
        <select class="in" data-select-contact aria-label="Choose a recent client"></select></label>` : ''}
      <div class="row2">
        <label class="f"><span class="lbl">Client name</span><input class="in" name="name" autocomplete="off" placeholder="Name" required></label>
        <label class="f"><span class="lbl">Email <span class="opt">to send</span></span><input class="in" name="email" type="email" autocomplete="off" placeholder="client@example.com"></label>
      </div>
      <details class="nq-more">
        <summary>More client details</summary>
        <div class="row2">
          <label class="f"><span class="lbl">Company</span><input class="in" name="company" autocomplete="off" placeholder="Optional"></label>
          <label class="f"><span class="lbl">Came in through</span><select class="in" name="source">
            <option value="form">Website form</option><option value="call">Call or meeting notes</option><option value="email">Email</option>
            <option value="whatsapp">WhatsApp</option><option value="manual">Entered by team</option></select></label>
        </div>
        ${canManage ? `<div class="row2 nq-billing">
          <label class="f"><span class="lbl">Client GSTIN</span><input class="in" name="buyerGstin" maxlength="15" placeholder="If registered"></label>
          <label class="f"><span class="lbl">Billing address</span><input class="in" name="billingAddress" maxlength="220" placeholder="Address and PIN"></label>
        </div>` : ''}
        <div data-onboarding></div>
      </details>
    </div>
    <div class="nq-scope" data-catalog-only>
      <div class="nq-cart" data-cart aria-label="Selected services"></div>
      <button type="button" class="nq-text nq-back" data-back-search>${I.plus} Add services</button>
      <div class="row2">
        <label class="f"><span class="lbl">Complexity</span><select class="in" name="complexity">
          ${complexities.map(([value, label]) => `<option value="${value}">${label} ×${esc(rc.complexityMultiplier[value])}</option>`).join('')}
        </select></label>
        <label class="f"><span class="lbl">Delivery</span><select class="in" name="urgency">
          <option value="normal">Normal</option><option value="rush">Rush, +${rc.overheads.rushPercent}%</option>
        </select></label>
      </div>
    </div>
    <div class="nq-pricing">
      ${discountFields()}
      <label class="check"><input type="checkbox" name="returning">Returning client · ${rc.overheads.returningClientDiscountPercent}% loyalty discount</label>
      <label class="f nq-after"><span class="lbl">Document</span><select class="in" name="documentMode">
        <option value="standard">Standard quotation</option><option value="provisional">Working estimate · 48h</option>
      </select></label><span class="help" data-provisional-info hidden>Scope confirmation starts a 48-hour deadline. The owner issues the final invoice separately.</span>
      <label class="f nq-after"><span class="lbl">After creating</span><select class="in" name="sendMode">
        <option value="auto">Auto-send if checks pass</option><option value="review">Save for approval</option>
      </select></label>
    </div>
    <div class="nq-calculation" data-catalog-only>
      <details data-breakdown hidden><summary>Cost breakdown</summary><div data-costs></div></details>
      <div data-totals></div>
      <div class="nq-net"><span>Total incl. GST</span><strong data-net role="status"></strong></div>
      <span class="ferr" data-price-error role="alert" hidden></span>
      <span class="help" data-manual hidden></span>
    </div>
    <button class="primary lg block" type="submit" data-go>${I.send}<span>Create quote</span></button>
    <details class="nq-rules"><summary>When will this quote be sent?</summary>
      <p>Auto-send needs a clear scope, at least ${Math.round(rc.autoSend.minConfidence * 100)}% confidence, a total up to ${limit} and an email.
      Quotes above ₹2,00,000 go to Archive for manual approval. Other held quotes go to Review desk.</p>
      <p>Accepting a standard quotation creates its tax invoice. For a working estimate, confirmation starts a 48-hour target. The owner issues the final invoice.</p>
    </details>
  </section>`;
}

function estimateRows(p) {
  const row = (label, value) => `<div class="nq-cost"><span>${esc(label)}</span><b>${value < 0 ? '−' : ''}${inr(Math.abs(value))}</b></div>`;
  const services = p.lines.filter(line => !line.overhead).reduce((n, line) => n + line.amount, 0);
  return {
    costs: row('Services', services) + p.lines.filter(line => line.overhead).map(line => row(line.description, line.amount)).join('') +
      row('Contingency buffer', p.contingency) + (p.rush ? row('Rush delivery', p.rush) : ''),
    totals: (p.discount ? row(p.discountLabel || 'Discount', -p.discount) : '') + row('Subtotal', p.subtotal) + row(`GST ${p.gstPercent}%`, p.gst),
  };
}

export function newQuote(view, { rateCard: rc, history, canManage = true, setRateCard }) {
  view.innerHTML = `<form id="nq" class="nq-workspace" novalidate>
    <div class="head nq-head">
      <div><h1>New quote</h1><a class="nq-enquiry" href="/enquiry.html" target="_blank" rel="noopener">Client enquiry form ${I.ext}</a></div>
      <div class="seg" role="group" aria-label="How to build the scope">
        <button type="button" data-mode="catalog">${I.list}Service catalog</button>
        <button type="button" data-mode="message">${I.message}Client message</button>
      </div>
    </div>
    <div class="nq-grid">
      ${scopePicker(rc, canManage)}
        <section class="card nq-brief" data-pane="message" hidden>
          <label class="f"><span class="lbl">What the client asked for</span>
            <textarea class="in" name="text" rows="8" placeholder="Paste the email, WhatsApp chat or your call notes. English and Hinglish both work."></textarea>
            <span class="help">Mention counts where you can, like 12 pages, android aur ios dono, 3 months support, urgent.</span></label>
          ${canManage && rc.aiAssist ? `<label class="f"><span class="lbl">Unclear message</span>
            <select class="in" name="assistant"><option value="manual">Instant keyword checklist · no AI</option>
            <option value="last">Optional AI draft if unmatched and budget allows</option></select>
            <span class="help">Rules and past scopes come first. AI can suggest work for review, never prices. All AI tools share a limit of one attempt per 21 briefs.</span></label>` : ''}
          <div class="u-mt-12px samples"><span>Try a sample</span>${SAMPLES.map(([t], i) => `<button type="button" class="chipbtn" data-sample="${i}">${t}</button>`).join('')}</div>
        </section>
      ${quotePanel(rc, canManage)}
    </div>
  </form>`;

  const form = $('#nq', view);
  const find = selector => $(selector, form);
  const search = find('[data-filter]');
  const category = find('[data-category]');
  const cart = find('[data-cart]');
  const go = find('[data-go]');
  const recentSource = find('[data-recent-source]');
  const lookup = recall('lookup') || {};
  search.value = lookup.term || '';
  if (Array.from(category.options).some(option => option.value === lookup.category)) category.value = lookup.category;
  const saveLookup = () => remember('lookup', { term: search.value, category: category.value, recent: lookup.recent });
  const catalog = new Map(rc.catalog.map(c => [c.id, c]));
  const custom = new Map(canManage ? Object.entries(draft.custom) : []);
  const prices = new Map(canManage ? Object.entries(draft.prices) : []);
  const selected = new Map(Object.entries(draft.picks).filter(([id]) => catalog.has(id) || custom.has(id)));
  const service = id => custom.get(id) || catalog.get(id);
  const manual = () => draft.mode === 'catalog' && (custom.size > 0 || prices.size > 0);

  // Preview and submission use exactly the same inputs. Never post a client-calculated total.
  function quoteLines() {
    const items = [];
    const extras = [];
    for (const [id, qty] of selected) {
      const item = custom.get(id);
      if (item) extras.push({ id, qty, description: item.name, unit: item.unit, unitPrice: item.fixedPrice });
      else items.push({ id, qty, ...(prices.has(id) ? { unitPrice: prices.get(id) } : {}) });
    }
    return { items, custom: extras };
  }
  const field = name => form.elements.namedItem(name);
  for (const [name, value] of Object.entries(draft.client)) {
    const input = field(name);
    if (input?.type === 'checkbox') input.checked = value;
    else if (input) input.value = value;
  }
  const detailsReady = mountOnboarding(form, { includeService: false, defaults: draft.client });
  const details = find('.nq-more');
  details.open = !!recall('clientOpen');
  details.ontoggle = () => { if (details.isConnected) remember('clientOpen', details.open); };
  form.text.value = draft.text;
  form.complexity.value = draft.complexity;
  form.urgency.value = draft.urgency;
  function syncReview() {
    const provisional = form.documentMode.value === 'provisional';
    find('[data-provisional-info]').hidden = !provisional;
    form.sendMode.disabled = provisional || manual() || !canManage;
    if (form.sendMode.disabled) form.sendMode.value = 'review';
  }
  if (!canManage) {
    form.returning.checked = false;
    form.returning.closest('label').hidden = true;
    form.discountKind.value = 'none';
    const discounts = find('.discount-fields');
    discounts.hidden = discounts.nextElementSibling.hidden = true;
    find('.nq-after').insertAdjacentHTML('afterend', '<p class="help">An administrator reviews pricing, discounts and delivery.</p>');
  }
  syncReview();
  syncDiscount(form);

  // Unit hints use the current rate card. Only /api/price supplies the
  // actual line amounts, overheads, tax and total used for the live estimate.
  function basePrice(c) {
    if (c.fixedPrice) return c.fixedPrice;
    const base = Object.entries(c.hours).reduce((total, [role, hours]) => total + rc.rates[role] * hours, 0);
    return Math.round(base * rc.complexityMultiplier[form.complexity.value]);
  }
  function choice(c, variant, count) {
    const detail = variant === 'catalog' ? `<small>${esc(c.category)}${c.reviewOnly ? ' · Review required' : ''}</small>` : '';
    const frequency = count ? `<small>${count} quote${count === 1 ? '' : 's'}</small>` : '';
    const qty = selected.get(c.id);
    return `<button type="button" class="nq-choice nq-${variant}${qty ? ' picked' : ''}" data-add-item="${esc(c.id)}"
      title="${esc(c.scopeNote || c.name)}" aria-label="Add one ${esc(c.unit)} of ${esc(c.name)}">
      <span class="nq-service"><b>${esc(c.name)}</b>${detail}</span>
      <span class="nq-rate"><b>${inr(basePrice(c))}</b><span> / ${esc(c.unit)}</span></span>
      ${frequency}<span class="nq-plus">${I.plus}<b>${qty || ''}</b></span>
    </button>`;
  }
  function renderResults() {
    const needle = normalize(search.value);
    const group = category.value;
    const filtered = !!(needle || group);
    const words = needle.split(/\s+/);
    const results = rc.catalog.filter(c => {
      if (group && group !== c.category) return false;
      const text = normalize([c.name, c.id, c.category, ...(c.keywords || [])].join(' '));
      return words.every(word => text.includes(word));
    });
    find('[data-shortcuts]').hidden = filtered;
    if (canManage) {
      const owned = rc.catalog.filter(c => c.quickPick).slice(-8).reverse();
      find('[data-owner-shortcuts]').hidden = filtered || !owned.length;
      find('[data-owner-items]').innerHTML = owned.map(c => choice(c, 'chip')).join('');
    }
    find('[data-reset-search]').hidden = !filtered;
    find('[data-list-title]').textContent = `${filtered ? 'Matches' : 'Service catalog'} · ${results.length}`;
    find('[data-results]').innerHTML = results.map(c => choice(c, 'catalog')).join('') ||
      `<div class="nq-no-items">${canManage ? 'No matches. Use Add item to enter your own price.' : 'No matching services. Try another keyword or category.'}</div>`;
    find('[data-results]').scrollTop = 0;
  }
  let suggestions;
  function showShortcuts() {
    if (!suggestions) return;
    const { frequent, quoted, sold } = suggestions;
    find('[data-frequent]').hidden = !frequent.length;
    find('[data-frequent-items]').innerHTML = frequent.map(({ id, count }) => choice(catalog.get(id), 'tile', count)).join('');
    find('[data-recent]').hidden = !quoted.length && !sold.length;
    find('[data-recent-items]').innerHTML = suggestions[recentSource.value].map(({id}) => choice(catalog.get(id), 'chip')).join('') ||
      '<p class="nq-hint">No invoiced services yet. Choose Recently quoted to see previous selections.</p>';
  }
  function offerRecentClients(records) {
    if (!canManage || !form.isConnected) return;
    const contacts = new Map();
    // Only an explicit owner selection can reuse contact fields, never the old sale.
    for (const record of records.slice().sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))) {
      const client = record.client;
      if (!client?.name || record.status === 'discarded' || !(client.email || client.onboarding?.phone || client.buyerGstin)) continue;
      const key = JSON.stringify([client.name, client.email, client.company, client.buyerGstin, client.onboarding?.phone]);
      if (!contacts.has(key)) contacts.set(key, client);
      if (contacts.size === 40) break;
    }
    if (!contacts.size) return;
    const list = [...contacts.values()];
    const select = find('[data-select-contact]');
    select.add(new Option('New client · enter details', ''));
    list.forEach((c, index) => select.add(new Option([c.name, c.company, c.email || c.onboarding?.phone || c.buyerGstin].filter(Boolean).join(' · '), String(index))));
    find('[data-reuse-contact]').hidden = false;
    select.onchange = () => {
      const contact = list[select.value] || {};
      const saved = contact.onboarding || {};
      const values = { name: contact.name, email: contact.email, company: contact.company,
        buyerGstin: contact.buyerGstin, billingAddress: contact.billingAddress, phone: saved.phone, city: saved.city };
      for (const [key, value] of Object.entries(values)) {
        const control = field(key);
        if (!control) continue;
        control.value = value || '';
        draft.client[key] = control.value;
        setErr(control, '');
      }
      form.returning.checked = draft.client.returning = false;
      form.sendMode.value = draft.client.sendMode = 'review';
      queueEstimate();
    };
  }
  Promise.resolve(history).then(records => {
    if (!form.isConnected) return;
    const hint = find('[data-history-status]');
    if (!Array.isArray(records)) {
      hint.textContent = 'Previous services unavailable. You can still use the catalog.';
      return;
    }
    detailsReady.then(() => offerRecentClients(records));
    suggestions = serviceHistory(records, rc.catalog);
    recentSource.value = lookup.recent || (suggestions.sold.length ? 'sold' : 'quoted');
    hint.hidden = !!(suggestions.quoted.length || suggestions.sold.length);
    if (canManage && !rc.catalog.some(c => c.quickPick)) {
      hint.innerHTML = 'Use your own rates. <a href="#admin-business">Set up my services →</a>';
    } else {
      hint.textContent = 'Services from your saved quotes will appear here for quick reuse.';
    }
    showShortcuts();
  });
  recentSource.addEventListener('change', () => { lookup.recent = recentSource.value; saveLookup(); showShortcuts(); });
  category.addEventListener('change', saveLookup);
  search.addEventListener('input', saveLookup);
  category.addEventListener('change', renderResults);
  search.addEventListener('input', renderResults);
  search.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    if (search.value.trim()) find('[data-results] [data-add-item]')?.click();
  });
  find('[data-reset-search]').addEventListener('click', () => {
    search.value = category.value = '';
    saveLookup();
    renderResults();
    search.focus();
  });
  find('[data-view-quote]').addEventListener('click', () => {
    find('[data-side]').focus({preventScroll: true});
    find('[data-side]').scrollIntoView({block: 'start'});
  });
  find('[data-back-search]').addEventListener('click', () => {
    search.focus({preventScroll: true});
    find('.nq-lookup').scrollIntoView({block: 'start'});
  });

  // Prices are fixed bases for this quotation. Only an explicit opt-in creates a rate-card entry.
  function editItem(id = '') {
    if (!canManage || saving) return;
    const current = service(id);
    const fromCard = catalog.has(id);
    const existing = selected.get(id) || 1;
    const unit = current?.unit || 'item';
    const initial = current ? prices.get(id) ?? basePrice(current) : '';
    const name = current?.name ?? search.value.trim().slice(0, 120);
    const groups = [...new Set(['Other', ...rc.catalog.map(item => item.category)])];
    openDialog({
      title: fromCard ? 'Edit price' : current ? 'Edit item' : 'Add item',
      confirm: current ? 'Update item' : 'Add to quote',
      body: `<div class="nq-item-editor">
        ${fromCard ? `<div><b>${esc(name)}</b><span class="help">Rate card: ${inr(basePrice(current))} / ${esc(unit)}. Changes apply only to this quote.</span></div>` :
          `<label class="f">Item name<input class="in" name="description" placeholder="e.g. Product photography" value="${esc(name)}" maxlength="120" required></label>`}
        <div class="nq-item-fields">
          <label class="f">Unit price (₹)<input class="in" name="unitPrice" value="${initial}" inputmode="numeric" placeholder="0" required></label>
          <label class="f">Quantity<input class="in" type="number" name="qty" min="1" max="1000" inputmode="numeric" value="${existing}" required></label>
          ${fromCard ? '' : `<label class="f">Unit<input class="in" name="unit" maxlength="30" value="${esc(unit)}" required></label>`}
        </div>
        <div class="nq-item-base"><span>Base amount</span><strong data-line-base aria-live="polite"></strong></div>
        <span class="help">Before buffer, rush charges, discounts and GST. Complexity does not multiply this price.</span>
        ${fromCard ? `<button type="button" class="btn sm" data-use-rate>Use rate card price</button>` :
          `<label class="check"><input type="checkbox" name="saveItem">Also save to rate card</label>
          <span class="help" data-once>Only on this quote unless you save it to your service catalog.</span>
          <div data-card-fields hidden>
            <div class="row2">
              <label class="f">Category<select class="in" name="group">${groups.map(g => `<option${category.value === g ? ' selected' : ''}>${esc(g)}</option>`).join('')}</select></label>
              <label class="f">Hours per unit<input class="in" name="hours" type="number" inputmode="decimal" min="0.01" step="0.01" max="10000" placeholder="For scheduling"></label>
            </div>
            <span class="help">Saves a fixed-price service now, even if you leave the quote. Review is required before sending. You can refine hours and keywords in Rate card.</span>
          </div>`}
      </div>`,
      onSubmit: async (data, editor) => {
        const qty = Number(data.get('qty'));
        const fixedPrice = readAmount(data.get('unitPrice'));
        if (!Number.isSafeInteger(qty) || qty < 1 || qty > 1000) throw new Error('Use a whole quantity from 1 to 1,000.');
        if (!Number.isSafeInteger(fixedPrice) || fixedPrice < 1) throw new Error('Enter a positive whole-rupee unit price.');
        if (fixedPrice * qty > 1e8) throw new Error('The line amount cannot exceed ₹10,00,00,000.');
        let nextId = id;
        if (fromCard) {
          prices.set(id, fixedPrice);
        } else {
          const name = data.get('description').trim();
          const unit = data.get('unit').trim();
          if (!name || !unit) throw new Error('Specify an item name and a unit.');
          if (data.has('saveItem')) {
            if (name.length > 80) throw new Error('Catalog names can have up to 80 characters.');
            if (fixedPrice > 1e7) throw new Error('A saved unit price cannot exceed ₹1,00,00,000.');
            const hours = Number(data.get('hours'));
            if (!(hours > 0 && hours <= 10000)) throw new Error('Enter hours per unit to schedule this service.');
            if (selected.size - custom.size >= 100) throw new Error('Choose up to 100 catalog items.');
            const addItem = { name, unit, fixedPrice, category: data.get('group'), hours: { dev: hours } };
            const updated = await api('/api/ratecard', { method: 'PUT', body: { addItem } });
            const added = updated.catalog.at(-1);
            if (!added || catalog.has(added.id) || added.fixedPrice !== fixedPrice) throw new Error('Could not confirm the new rate. Refresh the catalog.');
            setRateCard?.(updated);
            if (!form.isConnected || !editor.isConnected) return;
            rc = updated;
            for (const item of rc.catalog) catalog.set(item.id, item);
            nextId = added.id;
            if (id) {
              selected.delete(id);
              custom.delete(id);
              $(`[data-line="${id}"]`, cart)?.remove();
            }
            search.value = category.value = '';
            saveLookup();
            renderResults();
            showShortcuts();
          } else {
            if (!id && custom.size >= 20) throw new Error('Keep up to 20 custom items per quote.');
            nextId ||= `custom_${crypto.randomUUID().slice(0, 8)}`;
            custom.set(nextId, { id: nextId, name, unit, fixedPrice });
            if (id) $(`[data-line="${id}"]`, cart)?.remove();
          }
        }
        selected.set(nextId, qty);
        syncCart();
        if (data.has('saveItem')) toast('Item saved in the rate card and added to this quote.');
        else if (!current) toast('Item added to this quote.');
      },
    });
    const editor = $('#dlg form');
    function readAmount(value) {
      const digits = String(value).replace(/[,₹\s]/g, '');
      return /^\d+$/.test(digits) ? Number(digits) : NaN;
    }
    function renderBase() {
      const value = readAmount(editor.elements.unitPrice.value) * Number(editor.elements.qty.value);
      $('[data-line-base]', editor).textContent = Number.isSafeInteger(value) && value > 0 ? inr(value) : '—';
    }
    renderBase();
    editor.addEventListener('input', renderBase);
    editor.elements.saveItem?.addEventListener('change', event => {
      const save = event.target.checked;
      $('[data-card-fields]', editor).hidden = !save;
      $('[data-once]', editor).hidden = save;
      $('[data-ok]', editor).textContent = save ? 'Save & add' : current ? 'Update item' : 'Add to quote';
    });
    $('[data-use-rate]', editor)?.addEventListener('click', () => {
      prices.delete(id);
      syncCart();
      $('#dlg').close();
    });
  }
  find('[data-new-item]')?.addEventListener('click', () => editItem());

  // The cart is the sole selection. Searching, switching history lists, and
  // changing the quote settings must not recreate a focused quantity input.
  function cartLine(c, qty) {
    const name = esc(c.name);
    return `<div class="nq-line" data-line="${esc(c.id)}">
      <span class="nq-service"><b data-item-name>${name}</b><small data-unit></small>
        ${canManage ? `<button type="button" class="nq-text nq-edit" data-edit-item>${I.pencil}${custom.has(c.id) ? 'Edit item' : 'Edit price'}</button>` : ''}
      </span>
      <span class="stepper">
        <button type="button" data-step="-1" aria-label="Decrease ${name}">${I.minus}</button>
        <input type="number" min="1" max="1000" step="1" value="${qty ?? ''}" required inputmode="numeric" data-qty aria-label="Quantity of ${name}">
        <button type="button" data-step="1" aria-label="Increase ${name}">${I.plus}</button>
      </span>
      <strong data-amount>—</strong>
      <button type="button" class="iconbtn" data-remove aria-label="Remove ${name}">${I.x}</button>
    </div>`;
  }
  function syncCart() {
    const count = unitCount(selected.size);
    find('[data-cart-count]').textContent = count;
    find('[data-mobile-count]').textContent = count;
    find('[data-clear]').disabled = !selected.size;
    find('[data-pickerr]').hidden = true;
    const existing = new Map();
    for (const row of $$('[data-line]', cart)) {
      if (selected.has(row.dataset.line)) existing.set(row.dataset.line, row);
      else row.remove();
    }
    if (!selected.size) cart.innerHTML = `<div class="nq-no-items">${I.list}Choose a service to start your quote.</div>`;
    else $('.nq-no-items', cart)?.remove();
    for (const [id, qty] of selected) {
      const c = service(id);
      if (!existing.has(id)) {
        cart.insertAdjacentHTML('beforeend', cartLine(c, qty));
        cart.scrollTop = cart.scrollHeight;
      }
      const row = existing.get(id) || cart.lastElementChild;
      const input = $('[data-qty]', row);
      if (qty && input.valueAsNumber !== qty) input.value = qty;
      input.setAttribute('aria-invalid', String(!qty));
      $('[data-step="-1"]', row).disabled = qty === 1;
      $('[data-step="1"]', row).disabled = qty === 1000;
      $('[data-item-name]', row).textContent = c.name;
      const manualRate = custom.has(id) || prices.has(id);
      $('[data-unit]', row).textContent = `${inr(prices.get(id) ?? basePrice(c))} / ${c.unit}${manualRate ? ' · This quote' : ''}`;
    }
    for (const btn of $$('[data-add-item]', form)) {
      const qty = selected.get(btn.dataset.addItem);
      btn.classList.toggle('picked', !!qty);
      $('.nq-plus b', btn).textContent = qty || '';
    }
    draft.picks = Object.fromEntries(selected);
    draft.custom = Object.fromEntries(custom);
    draft.prices = Object.fromEntries(prices);
    syncReview();
    queueEstimate();
  }
  find('.nq-lookup').addEventListener('click', event => {
    const button = event.target.closest('[data-add-item]');
    if (!button) return;
    const id = button.dataset.addItem;
    if (!catalog.has(id)) return;
    if (!selected.has(id) && selected.size - custom.size >= 100) return toast('Choose up to 100 services per quote.', 'err');
    const qty = selected.get(id) || 0;
    if (qty >= 1000) return toast('The maximum quantity is 1,000.', 'err');
    selected.set(id, qty + 1);
    syncCart();
  });
  cart.addEventListener('click', event => {
    const button = event.target.closest('[data-step], [data-remove], [data-edit-item]');
    if (!button) return;
    const id = button.closest('[data-line]').dataset.line;
    if (button.hasAttribute('data-edit-item')) return editItem(id);
    if (button.hasAttribute('data-remove')) {
      selected.delete(id);
      custom.delete(id);
      prices.delete(id);
    } else selected.set(id, Math.max(1, Math.min(1000, (selected.get(id) || 0) + Number(button.dataset.step))));
    syncCart();
  });
  cart.addEventListener('input', event => {
    const input = event.target;
    if (!input.matches('[data-qty]')) return;
    selected.set(input.closest('[data-line]').dataset.line, input.validity.valid ? input.valueAsNumber : null);
    syncCart();
  });
  cart.addEventListener('keydown', event => {
    if (event.key === 'Enter' && event.target.matches('[data-qty]')) {
      event.preventDefault();
      event.target.blur();
    }
  });
  find('[data-clear]').addEventListener('click', () => {
    selected.clear();
    custom.clear();
    prices.clear();
    syncCart();
  });

  let timer;
  let revision = 0;
  let saving = false;
  const submitLabel = $('span', go);
  function queueEstimate() {
    keepDraft();
    // Invalidate the prior response immediately, even if we just cleared the
    // cart or switched to message mode and won't need another price request.
    clearTimeout(timer);
    const version = ++revision;
    const error = find('[data-price-error]');
    const net = find('[data-net]');
    const mobileTotal = find('[data-mobile-total]');
    const breakdown = find('[data-breakdown]');
    const manualNote = find('[data-manual]');
    error.hidden = manualNote.hidden = breakdown.hidden = true;
    find('[data-totals]').replaceChildren();
    find('[data-costs]').replaceChildren();
    $$('[data-amount]', cart).forEach(el => { el.textContent = '—'; });
    submitLabel.textContent = 'Create quote';
    go.disabled = false;
    if (draft.mode !== 'catalog' || !selected.size) {
      net.textContent = inr(0);
      mobileTotal.textContent = '';
      return;
    }
    function unavailable(reason) {
      net.textContent = '—';
      mobileTotal.textContent = '';
      error.textContent = reason;
      error.hidden = false;
      go.disabled = true;
    }
    go.disabled = true;
    if ([...selected.values()].some(qty => !Number.isInteger(qty) || qty < 1 || qty > 1000)) {
      return unavailable('Enter a whole quantity from 1 to 1,000.');
    }
    net.textContent = mobileTotal.textContent = '…';
    timer = setTimeout(async () => {
      if (!form.isConnected) return;
      try {
        const p = await api(canManage ? '/api/price' : '/api/staff/price', { method: 'POST', body: {
          ...quoteLines(), complexity: form.complexity.value, urgency: form.urgency.value,
          returning: form.returning.checked, adjustment: chosenDiscount(form),
        } });
        if (version !== revision || !form.isConnected) return;
        const rows = new Map(p.lines.filter(line => !line.overhead).map(line => [line.id, line]));
        for (const row of $$('[data-line]', cart)) {
          const line = rows.get(row.dataset.line);
          if (!line) return unavailable('The rate card changed. Reopen New quote to refresh the catalog.');
          $('[data-amount]', row).textContent = inr(line.amount);
        }
        const { costs, totals } = estimateRows(p);
        find('[data-costs]').innerHTML = costs;
        find('[data-totals]').innerHTML = totals;
        breakdown.hidden = false;
        net.textContent = mobileTotal.textContent = inr(p.total);
        if (p.total > Math.min(200000, rc.autoSend.maxTotal)) {
          manualNote.hidden = false;
          manualNote.textContent = p.total > 200000 ? 'Above ₹2,00,000: goes to Archive for manual approval.' :
            'Above the automatic sending limit: goes to Review desk for approval.';
        } else if (manual()) {
          manualNote.hidden = false;
          manualNote.textContent = 'Manually priced items are saved for review before sending.';
        }
        submitLabel.textContent = `Create quote · ${inr(p.total)}`;
        go.disabled = false;
      } catch (ex) {
        if (version === revision && form.isConnected) unavailable(ex.message);
      }
    }, 160);
  }

  function setMode(mode) {
    draft.mode = mode;
    syncReview();
    $$('[data-mode]', form).forEach(btn => btn.setAttribute('aria-pressed', String(btn.dataset.mode === mode)));
    $$('[data-pane]', form).forEach(el => { el.hidden = el.dataset.pane !== mode; });
    $$('[data-catalog-only]', form).forEach(el => { el.hidden = mode !== 'catalog'; });
    queueEstimate();
  }
  $$('[data-mode]', form).forEach(btn => btn.addEventListener('click', () => setMode(btn.dataset.mode)));
  $$('[data-sample]', form).forEach(btn => btn.addEventListener('click', () => {
    draft.text = form.text.value = SAMPLES[btn.dataset.sample][1];
    keepDraft();
    setErr(form.text, '');
    form.text.focus();
  }));
  form.addEventListener('input', event => {
    const t = event.target;
    if (!t.name) return;
    if (t.name === 'text') draft.text = t.value;
    else if (t.name === 'complexity' || t.name === 'urgency') draft[t.name] = t.value;
    else draft.client[t.name] = t.type === 'checkbox' ? t.checked : t.value;
    keepDraft();
    if (t.getAttribute('aria-invalid') === 'true') setErr(t, '');
    if (t.name === 'documentMode') syncReview();
    if (t.name === 'discountKind') syncDiscount(form);
    if (t.name === 'complexity') {
      renderResults();
      showShortcuts();
      syncCart();
    } else if (['discountValue', 'discountKind', 'returning', 'urgency'].includes(t.name)) queueEstimate();
  });
  renderResults();
  syncCart();
  setMode(draft.mode);

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (saving || go.disabled) return;
    let firstBad;
    const fail = (input, message) => { setErr(input, message); firstBad ||= input; };
    const name = field('name');
    const email = form.email.value.trim();
    if (!name.value.trim()) fail(name, 'Add the client name');
    else setErr(name, '');
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(form.email, 'Check this email address');
    else setErr(form.email, '');
    if (draft.mode === 'message') {
      if (form.text.value.trim().length < 10) fail(form.text, 'Describe the requirement in at least one sentence');
      else setErr(form.text, '');
    } else if (!selected.size) {
      const error = find('[data-pickerr]');
      error.textContent = canManage ? 'Choose a service or use Add item.' : 'Choose at least one service.';
      error.hidden = false;
      firstBad ||= search;
    }
    if (firstBad) return firstBad.focus();
    const previous = submitLabel.textContent;
    saving = true;
    form.inert = true;
    go.disabled = true;
    submitLabel.textContent = draft.mode === 'message' ? 'Reading the brief…' : 'Creating quote…';
    try {
      const q = await api(canManage ? '/api/inquiries' : '/api/staff/drafts', { method: 'POST', body: {
        ...Object.fromEntries(new FormData(form)), adjustment: chosenDiscount(form), autoSend: form.sendMode.value === 'auto',
        useAssistant: draft.mode === 'message' && field('assistant')?.value === 'last',
        mode: draft.mode, name: name.value, email, company: form.company.value, source: form.source.value, returning: form.returning.checked,
        ...(draft.mode === 'catalog' ? quoteLines() : { text: form.text.value }),
        complexity: form.complexity.value, urgency: form.urgency.value,
      } });
      if (!form.isConnected) return;
      Object.assign(draft, emptyDraft());
      remember('lookup', undefined);
      remember('clientOpen', undefined);
      await remember('draft', undefined);
      toast(q.status === 'sent' ? q.delivery?.error || `${q.number} sent to ${q.client.email}` : `${q.number} drafted and waiting for review`);
      location.hash = `quote-${q.id}`;
    } catch (ex) {
      if (!form.isConnected) return;
      toast(ex.message, 'err');
      saving = false;
      form.inert = false;
      go.disabled = false;
      submitLabel.textContent = previous;
    }
  });
}
