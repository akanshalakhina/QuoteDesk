import { api, esc, inr, I, toast, openDialog, $, $$ } from '../ui.js';

// Shared by guest and client accounts. Always display saved public prices, not
// fictitious totals or a static duplicate of the pricing configuration.
export async function publicPricing(view, { sub = '', overview = false } = {}) {
  const catalog = sub === 'catalog';
  try {
    const data = await api('/api/public/ratecard', { keepSession: true });
    const serviceRows = data.services.map(s => `<tr><td>${esc(s.name)}</td><td>${esc(s.unit)}</td><td class="n mono">${inr(s.basePrice)}</td></tr>`).join('');
    const cards = data.hourly.map(r => `<div class="stat"><span class="k">${esc(r.label)}</span><span class="v">${inr(r.amount)}</span><span class="d">per hour</span></div>`).join('');
    const tabs = `<nav class="tabs" aria-label="Rate card sections"><a href="#settings" class="${catalog ? '' : 'on'}">Hourly rates</a>
      <a href="#settings-catalog" class="${catalog ? 'on' : ''}">Service catalog <span class="muted mono">${data.services.length}</span></a><a href="#settings-templates">Dynamic templates</a></nav>`;
    const catalogTable = `<section class="card tablecard"><div class="scroll"><table class="list" aria-label="Service prices">
      <thead><tr><th>Service</th><th>Unit</th><th class="n">Base price per unit</th></tr></thead>
      <tbody>${serviceRows || '<tr><td colspan="3">No services are listed yet.</td></tr>'}</tbody></table></div></section>
      <p class="muted" style="font-size:13px">Base prices exclude complexity adjustments, overheads and GST.</p>`;
    view.innerHTML = `<header class="head"><div><h1>${overview ? 'Overview' : 'Rate card'}</h1>
      <p>${overview ? 'Published pricing at a glance.' : 'Current hourly rates and service prices.'}</p></div>
      ${overview ? '<a class="btn" href="#settings-catalog">See service catalog</a>' : ''}</header>
      ${overview ? '' : tabs}
      ${overview || !catalog ? `<section class="stats" aria-label="Hourly rates">${cards}</section><section class="card"><h2>Pricing details</h2>
      <dl class="kv"><dt>Services in the catalog</dt><dd>${data.services.length}</dd><dt>GST on quotes</dt><dd>${esc(data.gstPercent)}%</dd></dl></section>` : catalogTable}
      ${overview ? '<p class="muted">Quote activity, payments received and pending balances appear in the verified team Overview.</p>' : ''}`;
  } catch (ex) {
    view.innerHTML = `<section class="card"><h2>Could not load the current rates</h2><p class="muted">${esc(ex.message)}</p><button class="btn" type="button" data-price-retry>Try again</button></section>`;
    $('[data-price-retry]', view)?.addEventListener('click', () => publicPricing(view, { sub, overview }));
  }
}

export async function settings(view, { sub, setRateCard, canManage }) {
  let rc = await api('/api/ratecard');
  const tab = sub === 'catalog' ? 'catalog' : 'rates';

  const shell = (inner) => `
    <div class="head"><div><h1>Rate card</h1><p>The pricing engine reads only these numbers. AI never sets a price, so changing a rate here changes every new quote the same way.</p></div></div>
    <nav class="tabs" aria-label="Rate card sections"><a href="#settings" class="${tab === 'rates' ? 'on' : ''}">Rates and rules</a><a href="#settings-catalog" class="${tab === 'catalog' ? 'on' : ''}">Service catalog <span class="muted mono" style="font-size:12px;margin-left:4px">${rc.catalog.length}</span></a><a href="#settings-templates">Dynamic templates</a></nav>
    ${inner}`;

  if (tab === 'rates') {
    const field = (key, label, val, unit, help = '') => `<label class="f"><span class="lbl">${label}</span><div class="affix"><input class="in" inputmode="decimal" data-k="${key}" value="${esc(val)}"><span>${unit}</span></div>${help ? `<span class="help">${help}</span>` : ''}</label>`;
    const o = rc.overheads;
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
      <div class="setsec"><div><h3>Auto-send rule</h3><p>Quotes that pass both checks go to the client without a human. Everything else waits on the Review desk.</p></div><div class="formgrid">
        ${field('autoSend.minConfidence', 'Minimum confidence', Math.round(rc.autoSend.minConfidence * 100), '%', 'How sure the system must be about the scope')}
        ${field('autoSend.maxTotal', 'Maximum total', rc.autoSend.maxTotal, '₹', 'You may set a stricter limit. Above ₹2,00,000, quotes always go to Archive.')}</div></div>
      <div class="savebar"><span class="muted" data-dirty>All changes saved</span><button type="button" class="btn" data-reset disabled>Undo changes</button><button class="primary" type="submit" data-save disabled>Save rate card</button></div>
    </form>`);

    const form = $('[data-rates]', view);
    if (!canManage) {
      $$('[data-k]', form).forEach(input => { input.readOnly = true; });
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
        if (b) body[a][b] = v; else body[a] = v;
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
    <div class="sec-head"><div><h2>Suggested services</h2><p class="muted" style="margin:2px 0 0;font-size:13px">${suggestedByAi ? 'Grouped by AI from enquiries that matched nothing in the catalogue. Check the hours before adding.' : 'The requests clients made most often that matched nothing in the catalogue. Add hours before saving.'}</p></div></div>
    ${suggestions.length ? `<div class="rows">${suggestions.map((s, i) => `<div class="sugg"><span><b>${esc(s.name)}</b><small>${s.requests} enquir${s.requests === 1 ? 'y' : 'ies'} · ${esc(s.covers.slice(0, 3).join(' · '))}</small></span>
      <span class="muted">${s.devHours || s.designHours ? `${s.devHours} dev h + ${s.designHours} design h per ${esc(s.unit)}` : 'Hours needed'}</span><button class="btn sm" data-take="${i}">Review and add</button></div>`).join('')}</div>`
    : '<p class="muted" style="margin:0">No unmatched requests yet. Suggestions appear once enquiries ask for things the catalogue does not cover.</p>'}</section>`;

  const draw = () => {
    view.innerHTML = shell(`
      <div class="toolbar"><p class="muted" style="margin:0;max-width:70ch">Each item is a building block the rules and the AI can pick. Keywords are how a client message gets matched to the item, in English or Hinglish.</p>
        <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn" data-suggest>${I.list}Suggest from enquiries</button><button class="primary" data-add>${I.plus}Add item</button></div></div>
      ${suggestionsCard()}
      <div class="card tablecard"><div class="scroll"><table class="list" aria-label="Service catalog">
        <thead><tr><th>Item</th><th>Unit</th><th class="n">Dev h</th><th class="n">Design h</th><th class="n">Price per unit</th><th>Matched by</th></tr></thead>
        <tbody>${rc.catalog.map((c, i) => {
          const unitPrice = (c.hours.dev || 0) * rc.rates.dev + (c.hours.design || 0) * rc.rates.design;
          return `<tr tabindex="0" data-edit="${i}">
            <td class="c-num"><span style="font-weight:500">${esc(c.name)}</span></td>
            <td class="c-hide muted">${esc(c.unit)}, default ${c.defaultQty}</td>
            <td class="n c-hide">${c.hours.dev || 0}</td><td class="n c-hide">${c.hours.design || 0}</td>
            <td class="n c-total">${inr(unitPrice)}</td>
            <td class="c-client kw" style="white-space:normal;max-width:320px">${esc(c.keywords.slice(0, 6).join(', '))}${c.keywords.length > 6 ? ` +${c.keywords.length - 6}` : ''}</td></tr>`;
        }).join('')}</tbody></table></div></div>
      <p class="muted" style="font-size:12px;margin-top:12px">Price per unit is before complexity, overheads and GST.</p>`);

    if (!canManage) {
      $('[data-add]', view).remove();
      $('[data-suggest]', view)?.remove();
      $$('[data-edit]', view).forEach(row => { row.removeAttribute('data-edit'); row.removeAttribute('tabindex'); });
      return;
    }
    $('[data-add]', view).addEventListener('click', () => edit(-1));
    $('[data-suggest]', view).addEventListener('click', async (e) => {
      const b = e.currentTarget;
      b.disabled = true;
      b.textContent = 'Looking at enquiries…';
      try {
        const out = await api('/api/admin/ai/catalog-suggestions', { method: 'POST' });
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
    openDialog({
      title: i >= 0 ? 'Edit catalog item' : 'Add catalog item',
      confirm: i >= 0 ? 'Save item' : 'Add item',
      body: `<label class="f"><span class="lbl">Name</span><input class="in" name="name" value="${esc(c.name)}" placeholder="Booking calendar" required></label>
        <div class="row2"><label class="f"><span class="lbl">Unit</span><input class="in" name="unit" value="${esc(c.unit)}" placeholder="module"></label>
        <label class="f"><span class="lbl">Default quantity</span><input class="in" name="defaultQty" inputmode="numeric" value="${esc(c.defaultQty)}"></label></div>
        <div class="row2"><label class="f"><span class="lbl">Developer hours per unit</span><input class="in" name="dev" inputmode="decimal" value="${esc(c.hours.dev || 0)}"></label>
        <label class="f"><span class="lbl">Designer hours per unit</span><input class="in" name="design" inputmode="decimal" value="${esc(c.hours.design || 0)}"></label></div>
        <label class="f"><span class="lbl">Keywords</span><textarea class="in" name="keywords" rows="3" placeholder="booking, appointment, calendar, slot">${esc(c.keywords.join(', '))}</textarea><span class="help">Comma separated. Add Hinglish words your clients use too.</span></label>
        ${i >= 0 ? `<button type="button" class="ghostbtn" data-del style="justify-self:start;color:var(--neg)">${I.trash}Remove this item</button>` : ''}`,
      onSubmit: async (fd) => {
        const item = { id: i >= 0 ? c.id : '', name: String(fd.get('name')).trim(), unit: String(fd.get('unit')).trim(), defaultQty: Number(fd.get('defaultQty')), hours: { dev: Number(fd.get('dev')), design: Number(fd.get('design')) }, keywords: String(fd.get('keywords')) };
        if (!item.name) throw new Error('Give the item a name');
        if (!(item.hours.dev > 0 || item.hours.design > 0)) throw new Error('Add developer or designer hours');
        const next = rc.catalog.map((x) => ({ ...x }));
        if (i >= 0) next[i] = item; else next.push(item);
        await saveCatalog(next, i >= 0 ? 'Item saved' : 'Item added to the catalog');
        onAdded?.();
      },
    });
    $('#dlg [data-del]')?.addEventListener('click', () => {
      $('#dlg').close();
      openDialog({ title: `Remove ${c.name}?`, body: '<p>New quotes can no longer include it. Quotes already made keep their lines.</p>', confirm: 'Remove item', danger: true,
        onSubmit: () => saveCatalog(rc.catalog.filter((_, j) => j !== i), 'Item removed') });
    });
  }

  draw();
}
