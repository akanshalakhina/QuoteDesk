import { api, esc, inr, I, toast, openDialog, $, $$ } from '../ui.js';

import { guestOverview } from './overview.js';

// Shared by guest and client accounts. Always display saved public prices, not
// fictitious totals or a static duplicate of the pricing configuration.
export async function publicPricing(view, { sub = '', overview = false } = {}) {
  const catalog = sub === 'catalog';
  try {
    const data = await api('/api/public/ratecard', { keepSession: true, headers: { 'X-Catalog-View': 'scope' } });
    if (overview) return guestOverview(view, data);
    const serviceRows = data.services.map(s => `<tr data-group="${esc(s.category || '')}"><td><b>${esc(s.name)}</b><span class="help scope-note">${esc(s.category || '')}${s.scopeNote ? ' · ' + esc(s.scopeNote) : ''}</span></td><td>${esc(s.unit)}</td><td class="n mono">${inr(s.basePrice)}</td></tr>`).join('');
    const cards = data.hourly.map(r => `<div class="stat"><span class="k">${esc(r.label)}</span><span class="v">${inr(r.amount)}</span><span class="d">per hour</span></div>`).join('');
    const tabs = `<nav class="tabs" aria-label="Rate card sections"><a href="#settings" class="${catalog ? '' : 'on'}">Hourly rates</a>
      <a href="#settings-catalog" class="${catalog ? 'on' : ''}">Service catalog <span class="muted mono">${data.services.length}</span></a><a href="#settings-templates">Dynamic templates</a></nav>`;
    const catalogTable = `${categoryPicker(data.services)}<section class="card tablecard"><div class="scroll"><table class="list" aria-label="Service prices">
      <thead><tr><th>Service</th><th>Unit</th><th class="n">Base price per unit</th></tr></thead>
      <tbody>${serviceRows || '<tr><td colspan="3">No services are listed yet.</td></tr>'}</tbody></table></div></section>
      <p class="u-fs-13px muted">Base prices exclude complexity adjustments, overheads and GST.</p>`;
    view.innerHTML = `<header class="head"><div><h1>Rate card</h1><p>Current hourly rates and service prices.</p></div></header>
      ${tabs}
      ${!catalog ? `<section class="stats" aria-label="Hourly rates">${cards}</section><section class="card"><h2>Pricing details</h2>
      <dl class="kv"><dt>Services in the catalog</dt><dd>${data.services.length}</dd><dt>GST on quotes</dt><dd>${esc(data.gstPercent)}%</dd></dl></section>` : catalogTable}`;
    if (catalog) listenCategory(view);
  } catch (ex) {
    if (overview) throw ex;
    view.innerHTML = `<section class="card"><h2>Could not load the current rates</h2><p class="muted">${esc(ex.message)}</p><button class="btn" type="button" data-price-retry>Try again</button></section>`;
    $('[data-price-retry]', view)?.addEventListener('click', () => publicPricing(view, { sub, overview }));
  }
}

// Optional starter scope, never installed or priced without owner review.
const variants = [
  ['Static website', 'Web & mobile', 'site', 'web_pages', 16, 4, 'One brochure site, up to five supplied pages. No CMS, user accounts, hosting or copywriting.'],
  ['Dynamic website', 'Web & mobile', 'site', 'web_pages', 40, 12, 'One editable website with one content type. Define number of templates, integrations and hosting separately.'],
  ['Static dashboard', 'Business software', 'dashboard', 'admin_dashboard', 12, 4, 'One read-only dashboard from a supplied snapshot. No refresh, database setup or sign-in.'],
  ['Dynamic dashboard', 'Business software', 'dashboard', 'admin_dashboard', 30, 8, 'One filterable dashboard from an existing source. Confirm refresh frequency and data access.'],
  ['PostgreSQL setup', 'Cloud & storage', 'database', '', 12, 0, 'One PostgreSQL instance and schema. Excludes migration, hosting, maintenance and backup storage.'],
  ['On-premise database', 'Cloud & storage', 'database', '', 24, 0, 'Install on a customer-managed server. Hardware, licences and support are separate.'],
  ['WhatsApp Business API setup', 'Automation & integrations', 'setup', 'integration', 8, 0, 'One sender and initial template configuration. Excludes messaging fees, approvals, CRM and automation.'],
];

const categories = items => [...new Set(items.map(c => c.category).filter(Boolean))].sort();
const categoryPicker = items => `<div class="toolbar"><label class="f"><span class="lbl">Service category</span>
  <select class="in" data-category><option value="">All categories · ${items.length}</option>
    ${categories(items).map(name => `<option value="${esc(name)}">${esc(name)} · ${items.filter(c => c.category === name).length}</option>`).join('')}
  </select></label></div>`;
function listenCategory(view) {
  $('[data-category]', view)?.addEventListener('change', e => {
    $$('[data-group]', view).forEach(row => { row.hidden = !!e.target.value && row.dataset.group !== e.target.value; });
  });
}

export async function settings(view, { sub, setRateCard, canManage }) {
  let rc = await api('/api/ratecard');
  const tab = sub === 'catalog' ? 'catalog' : 'rates';

  const shell = (inner) => `
    <div class="head"><div><h1>Rate card</h1><p>The pricing engine reads only these numbers. AI never sets a price, so changing a rate here changes every new quote the same way.</p></div></div>
    <nav class="tabs" aria-label="Rate card sections"><a href="#settings" class="${tab === 'rates' ? 'on' : ''}">Rates and rules</a><a href="#settings-catalog" class="${tab === 'catalog' ? 'on' : ''}">Service catalog <span class="u-fs-12px_ml-4px muted mono">${rc.catalog.length}</span></a><a href="#settings-templates">Dynamic templates</a></nav>
    ${inner}`;

  if (tab === 'rates') {
    const field = (key, label, val, unit, help = '') => `<label class="f"><span class="lbl">${label}</span><div class="affix"><input class="in" inputmode="decimal" data-k="${key}" value="${esc(val)}"><span>${unit}</span></div>${help ? `<span class="help">${help}</span>` : ''}</label>`;
    const o = rc.overheads;
    const measured = canManage ? (await api('/api/stats')).aiBudget : null;
    const choice = (field, title, options, value) => `<label class="f"><span class="lbl">${title}</span>
      <select class="in" data-k="${field}">${options.map(([v, label]) => `<option value="${v}" ${value === v ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select></label>`;
    view.innerHTML = shell(`<form class="card" data-rates novalidate>
      <div class="setsec"><div><h3>Hourly rates</h3><p>What one hour of each role costs the client.</p></div><div class="formgrid">
        ${field('rates.dev', 'Developer', rc.rates.dev, '₹ / h')}${field('rates.design', 'Designer', rc.rates.design, '₹ / h')}
        ${field('rates.pm', 'Project manager', rc.rates.pm, '₹ / h')}${field('rates.qa', 'QA tester', rc.rates.qa, '₹ / h')}</div></div>
      <div class="setsec"><div><h3>Overheads</h3><p>Added on top of the feature hours.</p></div><div class="formgrid">
        ${field('overheads.pmPercentOfHours', 'Project management', o.pmPercentOfHours, '%', 'Share of all hours')}
        ${field('overheads.qaPercentOfDevHours', 'Testing', o.qaPercentOfDevHours, '%', 'Share of developer hours')}
        ${field('overheads.contingencyPercent', 'Contingency buffer', o.contingencyPercent, '%')}</div></div>
      <div class="setsec"><div><h3>Adjustments and tax</h3><p>Applied after the buffer.</p></div><div class="formgrid">
        ${field('overheads.rushPercent', 'Rush delivery', o.rushPercent, '%', 'When the client says urgent or jaldi')}
        ${field('overheads.returningClientDiscountPercent', 'Loyalty discount', o.returningClientDiscountPercent, '%', 'For returning clients')}
        ${field('gstPercent', 'GST', rc.gstPercent, '%')}</div></div>
      <div class="setsec"><div><h3>Auto-send rule</h3><p>All checks must pass. Complex work and unclear requirements go to review.</p></div><div class="formgrid">
        ${field('autoSend.minConfidence', 'Minimum confidence', Math.round(rc.autoSend.minConfidence * 100), '%', 'How sure the system must be about the scope')}
        ${field('autoSend.maxTotal', 'Maximum total', rc.autoSend.maxTotal, '₹', 'You may set a stricter limit. Above ₹2,00,000, quotes always go to Archive.')}</div></div>
      <div class="setsec"><div><h3>Scope limits</h3><p>Long or broad requests go to a person. Set per-service limits in Service catalog.</p></div><div class="formgrid">
        ${choice('autoSend.maxServices', 'Maximum distinct services', Array.from({ length: 100 }, (_, i) => [i + 1, String(i + 1)]), rc.autoSend.maxServices)}
        ${choice('autoSend.maxCategories', 'Maximum categories', Array.from({ length: 100 }, (_, i) => [i + 1, String(i + 1)]), rc.autoSend.maxCategories)}
        ${field('autoSend.maxBriefWords', 'Maximum brief length', rc.autoSend.maxBriefWords, 'words')}
      </div></div>
      <div class="setsec"><div><h3>AI as a last resort</h3><p>Public and portal enquiries use local rules only. Administrators may request an optional draft. All AI helpers share one budget.</p></div><div class="formgrid">
        ${choice('aiAssist', 'Assistance', [[0, 'Off · rules only'], [1, 'Last resort · under 5%']], rc.aiAssist ? 1 : 0)}
        ${measured ? `<div class="budget-note"><b>${measured.attempts} AI requests · ${measured.briefs} briefs</b><span class="help">1 request per ${measured.briefsPerCall} briefs. ${measured.available ? 'One available.' : 'None available yet.'}</span></div>` : ''}
      </div></div>
      <div class="savebar"><span class="muted" data-dirty>All changes saved</span><button type="button" class="btn" data-reset disabled>Undo changes</button><button class="primary" type="submit" data-save disabled>Save rate card</button></div>
    </form>`);

    const form = $('[data-rates]', view);
    if (!canManage) {
      $$('[data-k]', form).forEach(input => { input.disabled = true; });
      $('.savebar', form).replaceChildren(document.createTextNode('View only · Unlock Admin to change pricing.'));
      form.onsubmit = e => e.preventDefault();
      return;
    }
    const initial = Object.fromEntries($$('[data-k]', form).map((i) => [i.dataset.k, i.value]));
    const dirty = () => $$('[data-k]', form).some((i) => i.value !== initial[i.dataset.k]);
    const sync = () => { const d = dirty(); $('[data-save]', form).disabled = !d; $('[data-reset]', form).disabled = !d; $('[data-dirty]', form).textContent = d ? 'Unsaved changes' : 'All changes saved'; };
    form.addEventListener('input', sync);
    $('[data-reset]', form).addEventListener('click', () => { $$('[data-k]', form).forEach((i) => { i.value = initial[i.dataset.k]; i.removeAttribute('aria-invalid'); }); sync(); });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = { rates: {}, overheads: {}, autoSend: {} };
      let bad = null;
      for (const i of $$('[data-k]', form)) {
        const n = Number(i.value.replace(/[,₹%\s]/g, ''));
        const ok = i.value.trim() !== '' && Number.isFinite(n) && n >= 0 && !(i.dataset.k === 'autoSend.minConfidence' && n > 100);
        i.setAttribute('aria-invalid', String(!ok));
        if (!ok) { bad ||= i; continue; }
        const [a, b] = i.dataset.k.split('.');
        const v = i.dataset.k === 'autoSend.minConfidence' ? n / 100 : n;
        if (b) body[a][b] = v; else body[a] = a === 'aiAssist' ? !!v : v;
      }
      if (bad) { toast('Check the highlighted fields', 'err'); bad.focus(); return; }
      try {
        rc = await api('/api/ratecard', { method: 'PUT', body });
        setRateCard(rc);
        $$('[data-k]', form).forEach((i) => { initial[i.dataset.k] = i.value; });
        sync(); toast('Rate card saved. New quotes use these numbers.');
      } catch (ex) { toast(ex.message, 'err'); }
    });
    return;
  }

  // ---------- catalog ----------
  let suggestions = null, suggestedByAi = false; // services suggested from enquiries that matched nothing
  const suggestionsCard = () => suggestions === null ? '' : `<section class="card suggest-card">
    <div class="sec-head"><div><h2>Suggested services</h2><p class="u-m-2px-0-0_fs-13px muted">${suggestedByAi ? 'Grouped by AI from enquiries that matched nothing in the catalogue. Check the hours before adding.' : 'The requests clients made most often that matched nothing in the catalogue. Add hours before saving.'}</p></div></div>
    ${suggestions.length ? `<div class="rows">${suggestions.map((s, i) => `<div class="sugg"><span><b>${esc(s.name)}</b><small>${s.requests} enquir${s.requests === 1 ? 'y' : 'ies'} · ${esc(s.covers.slice(0, 3).join(' · '))}</small></span>
      <span class="muted">${s.devHours || s.designHours ? `${s.devHours} dev h + ${s.designHours} design h per ${esc(s.unit)}` : 'Hours needed'}</span><button class="btn sm" data-take="${i}">Review and add</button></div>`).join('')}</div>`
    : '<p class="u-m-0 muted">No unmatched requests yet. Suggestions appear once enquiries ask for things the catalogue does not cover.</p>'}</section>`;

  const draw = () => {
    view.innerHTML = shell(`
      <div class="toolbar"><p class="u-m-0_maxw-70ch muted">Each item is a building block the rules and the AI can pick. Keywords are how a client message gets matched to the item, in English or Hinglish.</p>
        <div class="u-d-flex_gap-8px_fw-wrap"><button class="btn" data-library>Starter library</button>${rc.aiAssist ? `<label class="f"><span class="sr-only">Suggestion method</span>
          <select class="in" data-grouping><option value="local">Local matches · no AI</option><option value="assist">Optional AI grouping</option></select></label>` : ''}
          <button class="btn" data-suggest>${I.list}Suggest from enquiries</button><button class="primary" data-add>${I.plus}Add item</button></div></div>
      ${canManage ? `<label class="u-maxw-360px_mb-14px f">Add a service variant
        <select class="in" data-variant><option value="">Choose a starting scope…</option>
          ${variants.map(([name],i) => `<option value="${i}" ${rc.catalog.some(c => c.name === name) ? 'disabled' : ''}>${esc(name)}</option>`).join('')}
        </select><span class="help">Review the example hours, price and scope before saving.</span></label>` : ''}
      ${suggestionsCard()}
      ${categoryPicker(rc.catalog)}
      <div class="card tablecard"><div class="scroll"><table class="list" aria-label="Service catalog">
        <thead><tr><th>Item</th><th>Unit</th><th class="n">Dev h</th><th class="n">Design h</th><th class="n">Price per unit</th><th>Matched by</th></tr></thead>
        <tbody>${rc.catalog.map((c, i) => {
          const unitPrice = c.fixedPrice ?? ((c.hours.dev || 0) * rc.rates.dev + (c.hours.design || 0) * rc.rates.design);
          return `<tr tabindex="0" data-edit="${i}" data-group="${esc(c.category)}">
            <td class="c-num"><span class="u-fwt-500">${esc(c.name)}</span><span class="help scope-note">${esc(c.category)} · ${c.reviewOnly ? 'Review only' : `Auto up to ${c.maxAutoQty}`}</span></td>
            <td class="c-hide muted">${esc(c.unit)}, default ${c.defaultQty}</td>
            <td class="n c-hide">${c.hours.dev || 0}</td><td class="n c-hide">${c.hours.design || 0}</td>
            <td class="n c-total">${inr(unitPrice)}${c.fixedPrice ? '<br><small>Fixed base</small>' : ''}</td>
            <td class="u-ws-normal_maxw-320px c-client kw">${esc(c.keywords.slice(0, 6).join(', '))}${c.keywords.length > 6 ? ` +${c.keywords.length - 6}` : ''}</td></tr>`;
        }).join('')}</tbody></table></div></div>
      <p class="u-fs-12px_mt-12px muted">Price per unit is before complexity, overheads and GST.</p>`);

    listenCategory(view);
    if (!canManage) {
      $('[data-library]', view).remove();
      $('[data-add]', view).remove();
      $('[data-suggest]', view)?.remove();
      $$('[data-edit]', view).forEach(row => { row.removeAttribute('data-edit'); row.removeAttribute('tabindex'); });
      return;
    }
    $('[data-variant]', view).onchange = e => {
      if (e.target.value === '') return;
      const [name, category, unit, replaces, dev, design, scopeNote] = variants[Number(e.target.value)];
      e.target.value = '';
      edit(-1, { name, category, unit, replaces, scopeNote, hours: { dev, design }, keywords: [name.toLowerCase()], defaultQty: 1 });
    };
    $('[data-add]', view).addEventListener('click', () => edit(-1));
    $('[data-library]', view).addEventListener('click', async () => {
      try {
        const missing = await api('/api/admin/starters');
        if (!missing.length) return toast('All starter services are already in this catalog.');
        openDialog({
          title: 'Add starter services', confirm: 'Add selected for review',
          body: `<p>Example hours only. New services require approval until you review their scope and pricing.</p>
            ${missing.map(s => `<label class="check"><input type="checkbox" name="service" value="${esc(s.id)}">
              <span>${esc(s.name)}<span class="help">${esc(s.category)} · ${s.hours.dev || 0} dev h · ${s.hours.design || 0} design h</span></span></label>`).join('')}`,
          onSubmit: async fd => {
            const ids = new Set(fd.getAll('service'));
            if (!ids.size) throw new Error('Choose at least one service');
            const additions = missing.filter(s => ids.has(s.id)).map(s => ({ ...s, reviewOnly: true }));
            await saveCatalog([...rc.catalog, ...additions], 'Starter services added for review');
          },
        });
      } catch (error) { toast(error.message, 'err'); }
    });
    $('[data-suggest]', view).addEventListener('click', async (e) => {
      const b = e.currentTarget;
      b.disabled = true;
      b.textContent = 'Looking at enquiries…';
      try {
        const useAssistant = $('[data-grouping]', view)?.value === 'assist';
        const out = await api('/api/admin/ai/catalog-suggestions', { method: 'POST', body: { useAssistant } });
        suggestions = out.suggestions;
        suggestedByAi = out.ai;
        draw();
      } catch (ex) { toast(ex.message, 'err'); b.disabled = false; b.textContent = 'Suggest from enquiries'; }
    });
    $$('[data-take]', view).forEach((b) => b.addEventListener('click', () => {
      const s = suggestions[Number(b.dataset.take)];
      edit(-1, { name: s.name, unit: s.unit, defaultQty: 1, hours: { dev: s.devHours, design: s.designHours }, keywords: s.keywords }, () => {
        suggestions = suggestions.filter((x) => x !== s);
        draw();
      });
    }));
    $$('[data-edit]', view).forEach((tr) => {
      tr.addEventListener('click', () => edit(Number(tr.dataset.edit)));
      tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') edit(Number(tr.dataset.edit)); });
    });
  };

  async function saveCatalog(catalog, msg) {
    rc = await api('/api/ratecard', { method: 'PUT', body: { catalog } });
    setRateCard(rc); toast(msg); draw();
  }

  function edit(i, draft = null, onAdded = null) {
    const c = i >= 0 ? rc.catalog[i] : (draft || { name: '', unit: 'module', defaultQty: 1, hours: { dev: 8 }, keywords: [] });
    const groups = categories([...rc.catalog, c, { category: 'Other' }]);
    openDialog({
      title: i >= 0 ? 'Edit catalog item' : 'Add catalog item',
      confirm: i >= 0 ? 'Save item' : 'Add item',
      body: `<label class="f"><span class="lbl">Name</span><input class="in" name="name" value="${esc(c.name)}" placeholder="Booking calendar" required></label>
        <div class="row2"><label class="f"><span class="lbl">Category</span>
          <select class="in" name="category">${groups.map(name => `<option ${name === (c.category || 'Other') ? 'selected' : ''}>${esc(name)}</option>`).join('')}<option value="">New category…</option></select></label>
          <label class="f" data-category-name hidden><span class="lbl">New category</span><input class="in" name="groupName" maxlength="45"></label></div>
        <div class="row2"><label class="f"><span class="lbl">Unit</span><input class="in" name="unit" value="${esc(c.unit)}" placeholder="module"></label>
        <label class="f"><span class="lbl">Default quantity</span><input class="in" name="defaultQty" inputmode="numeric" value="${esc(c.defaultQty)}"></label></div>
        <label class="f">Fixed base per unit · ₹ (optional)<input class="in" name="fixedPrice" type="number" min="1" max="10000000" inputmode="numeric" value="${esc(c.fixedPrice || '')}"><span class="help">Ignores complexity and includes PM and QA. Enter effort for scheduling. Buffer, rush charges, discounts and GST still apply.</span></label>
        <label class="f">Replaces generic keyword match<select class="in" name="replaces"><option value="">None</option>${rc.catalog.filter(s => ['admin_dashboard','web_pages','integration'].includes(s.id) && s.id !== c.id).map(s => `<option value="${s.id}" ${c.replaces === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label>
        <div class="row2"><label class="f"><span class="lbl">Developer hours per unit</span><input class="in" name="dev" inputmode="decimal" value="${esc(c.hours.dev || 0)}"></label>
        <label class="f"><span class="lbl">Designer hours per unit</span><input class="in" name="design" inputmode="decimal" value="${esc(c.hours.design || 0)}"></label></div>
        <label class="f"><span class="lbl">Included work and exclusions</span><textarea class="in" name="scopeNote" maxlength="220" rows="2" placeholder="Define what one unit includes. This is visible to clients.">${esc(c.scopeNote || '')}</textarea></label>
        <div class="row2"><label class="f"><span class="lbl">Approval</span><select class="in" name="reviewOnly"><option value="1">Always review</option><option value="0" ${i >= 0 && !c.reviewOnly ? 'selected' : ''}>Allow auto-send</option></select></label>
          <label class="f"><span class="lbl">Maximum automatic quantity</span><input class="in" name="maxAutoQty" inputmode="numeric" value="${esc(c.maxAutoQty || c.defaultQty)}"></label></div>
        <label class="f"><span class="lbl">Keywords</span><textarea class="in" name="keywords" rows="3" placeholder="booking, appointment, calendar, slot">${esc(c.keywords.join(', '))}</textarea><span class="help">Comma separated. Add Hinglish words your clients use too.</span></label>
        ${i >= 0 ? `<button type="button" class="u-js-start_c-neg ghostbtn" data-del>${I.trash}Remove this item</button>` : ''}`,
      onSubmit: async (fd) => {
        const item = { id: i >= 0 ? c.id : '', name: String(fd.get('name')).trim(), unit: String(fd.get('unit')).trim(), defaultQty: Number(fd.get('defaultQty')), hours: { dev: Number(fd.get('dev')), design: Number(fd.get('design')) }, keywords: String(fd.get('keywords')) };
        item.category = fd.get('category') || fd.get('groupName').trim();
        if (!item.category) throw new Error('Give the category a name');
        if (fd.get('fixedPrice')) item.fixedPrice = Number(fd.get('fixedPrice'));
        item.replaces = fd.get('replaces');
        if (c.quickPick) item.quickPick = true;
        item.reviewOnly = fd.get('reviewOnly') === '1';
        item.maxAutoQty = Number(fd.get('maxAutoQty'));
        item.scopeNote = fd.get('scopeNote');
        if (!item.name) throw new Error('Give the item a name');
        if (!(item.hours.dev > 0 || item.hours.design > 0)) throw new Error('Add developer or designer hours');
        const next = rc.catalog.map((x) => ({ ...x }));
        if (i >= 0) next[i] = item; else next.push(item);
        await saveCatalog(next, i >= 0 ? 'Item saved' : 'Item added to the catalog');
        onAdded?.();
      },
    });
    $('#dlg [name=category]').onchange = e => { $('#dlg [data-category-name]').hidden = !!e.target.value; };
    $('#dlg [data-del]')?.addEventListener('click', () => {
      $('#dlg').close();
      openDialog({ title: `Remove ${c.name}?`, body: '<p>New quotes can no longer include it. Quotes already made keep their lines.</p>', confirm: 'Remove item', danger: true,
        onSubmit: () => saveCatalog(rc.catalog.filter((_, j) => j !== i), 'Item removed') });
    });
  }

  draw();
}
