import { api, esc, inr, I, toast, setErr, $, $$ } from '../ui.js';
import { lineRows, totalBlock } from '../sheet.js';

const SAMPLES = [
  ['Online store', 'Need an online store for our clothing brand: around 12 pages, product catalog with cart, Razorpay payment, admin dashboard to manage orders, WhatsApp and email notifications, and Shiprocket integration. Also hosting and 3 months maintenance.'],
  ['Hinglish app', 'Hume ek mobile app chahiye android aur ios dono pe, login with OTP, payment UPI se, aur ek admin panel. Reports bhi chahiye monthly sales ke. Thoda urgent hai, next week se start karna hai.'],
  ['Simple website', 'Need a simple 5 page company website with login, hosting and deployment setup.'],
  ['Vague request', 'We are a logistics startup, want something custom to manage our operations, maybe automate stuff with AI, not sure exactly what, can you figure out what we need and share pricing.'],
];

// Draft survives navigation within the session
const draft = { mode: 'message', client: {}, text: '', picks: {}, complexity: 'medium', urgency: 'normal' };

export function startFromTemplate(scope) {
  // A new client must be chosen deliberately; never carry an old draft recipient into a template.
  Object.assign(draft, { mode: 'catalog', client: {}, text: '',
    picks: Object.fromEntries(scope.items.map(i => [i.id, i.qty])), complexity: scope.complexity, urgency: scope.urgency });
  location.hash = 'new';
}

export function newQuote(view, { rateCard }) {
  const rc = rateCard;
  const fmtPct = (v) => `${Math.round(v * 100)}%`;

  view.innerHTML = `
    <div class="head"><div><h1>New quote</h1><p>Paste what the client asked for, or build the quote from registered catalog items. Either way the price comes from the rate card.</p></div></div>
    <div class="grid cols-new">
      <form class="card" id="nq" novalidate>
        <div class="step"><b>1</b><h2>Client</h2></div>
        <div class="fields">
          <div class="row2">
            <label class="f"><span class="lbl">Name</span><input class="in" name="name" autocomplete="off" placeholder="Rohit Mehra" required></label>
            <label class="f"><span class="lbl">Email <span class="opt">needed to send</span></span><input class="in" name="email" type="email" autocomplete="off" placeholder="rohit@mehratraders.in"></label>
          </div>
          <div class="row2">
            <label class="f"><span class="lbl">Company <span class="opt">optional</span></span><input class="in" name="company" autocomplete="off" placeholder="Mehra Traders"></label>
            <label class="f"><span class="lbl">Came in through</span><select class="in" name="source">
              <option value="form">Website form</option><option value="call">Call or meeting notes</option><option value="email">Email</option><option value="whatsapp">WhatsApp</option><option value="manual">Entered by team</option></select></label>
          </div>
          <label class="check"><input type="checkbox" name="returning"> Returning client, apply the ${rc.overheads.returningClientDiscountPercent}% loyalty discount</label>
        </div>

        <div class="divider"></div>
        <div class="step" style="justify-content:space-between;flex-wrap:wrap"><span style="display:flex;gap:8px;align-items:center"><b>2</b><h2>Scope</h2></span>
          <div class="seg" role="group" aria-label="How to build the scope">
            <button type="button" data-mode="message">${I.message}Client message</button>
            <button type="button" data-mode="catalog">${I.list}Pick from catalog</button>
          </div>
        </div>

        <div data-pane="message">
          <label class="f"><span class="lbl">What the client asked for</span>
            <textarea class="in" name="text" rows="8" placeholder="Paste the email, WhatsApp chat or your call notes. English and Hinglish both work."></textarea>
            <span class="help">Mention counts where you can, like 12 pages, android aur ios dono, 3 months support, urgent.</span></label>
          <div class="samples" style="margin-top:12px"><span>Try a sample</span>${SAMPLES.map(([t], i) => `<button type="button" class="chipbtn" data-sample="${i}">${t}</button>`).join('')}</div>
        </div>

        <div data-pane="catalog" hidden>
          <div class="search" style="width:100%;margin-bottom:12px">${I.search}<input class="in" type="search" placeholder="Search the catalog" aria-label="Search the catalog" data-filter></div>
          <div class="picker" role="list">${rc.catalog.map((c) => {
            const hrs = (c.hours.dev || 0) + (c.hours.design || 0);
            return `<label class="pick" role="listitem" data-pick="${esc(c.id)}" data-name="${esc((c.name + ' ' + c.keywords.join(' ')).toLowerCase())}">
              <input type="checkbox" aria-label="Include ${esc(c.name)}">
              <span><span class="nm">${esc(c.name)}</span><span class="mt">${hrs} h per ${esc(c.unit)}</span></span>
              <span class="stepper"><button type="button" data-d="-1" aria-label="Fewer">${I.minus}</button><input type="number" min="1" value="${c.defaultQty}" aria-label="Quantity of ${esc(c.name)}"><button type="button" data-d="1" aria-label="More">${I.plus}</button><span class="u">${esc(c.unit)}</span></span>
            </label>`;
          }).join('')}</div>
          <div class="row2" style="margin-top:16px">
            <label class="f"><span class="lbl">Complexity</span><select class="in" name="complexity"><option value="low">Low ×1.0</option><option value="medium">Medium ×1.25</option><option value="high">High ×1.5</option></select></label>
            <label class="f"><span class="lbl">Delivery</span><select class="in" name="urgency"><option value="normal">Normal</option><option value="rush">Rush, +${rc.overheads.rushPercent}%</option></select></label>
          </div>
          <span class="ferr" data-pickerr hidden></span>
        </div>

        <div class="divider"></div>
        <div style="display:flex;align-items:center;gap:16px;flex-wrap:wrap">
          <button class="primary lg" type="submit" data-go>${I.send}<span>Create quote</span></button>
          <span class="muted" style="font-size:13px;flex:1;min-width:200px">Goes out on its own when confidence is ${fmtPct(rc.autoSend.minConfidence)} or more, the total is ${inr(Math.min(200000, rc.autoSend.maxTotal))} or less and an email is given. Above ₹2,00,000 goes to Archive; other held drafts go to Review desk.</span>
        </div>
      </form>

      <aside data-side></aside>
    </div>`;

  const form = $('#nq', view);
  const side = $('[data-side]', view);

  // restore draft
  for (const [k, v] of Object.entries(draft.client)) if (form[k]) form[k].type === 'checkbox' ? (form[k].checked = v) : (form[k].value = v);
  form.text.value = draft.text;
  form.complexity.value = draft.complexity;
  form.urgency.value = draft.urgency;
  for (const [id, qty] of Object.entries(draft.picks)) {
    const row = $(`[data-pick="${id}"]`, view);
    if (row) { row.classList.add('on'); $('input[type=checkbox]', row).checked = true; $('input[type=number]', row).value = qty; }
  }

  const explainer = () => `
    <section class="card">
      <h2>What happens when you press Create</h2>
      <div class="lanes-ex">
        <div class="l"><b>1</b><span>Exact cache<small>Has this exact brief been quoted before</small></span><span class="c">₹0</span></div>
        <div class="l"><b>2</b><span>Similar past quote<small>82% or closer match, quantities re-read from this message</small></span><span class="c">₹0</span></div>
        <div class="l paid"><b>3</b><span>AI on a cache miss<small>Reads the brief against the catalog; never sets prices</small></span><span class="c">If connected</span></div>
        <div class="l"><b>4</b><span>Keyword rules<small>Fallback when AI is unavailable</small></span><span class="c">₹0</span></div>
      </div>
      <div class="gate"><b style="color:var(--ink);font-weight:500">Then the price engine and the safety check</b>
        <ul><li>Hours × role rate × complexity, plus PM, QA, buffer and ${rc.gstPercent}% GST</li>
        <li>Confident, ${inr(Math.min(200000, rc.autoSend.maxTotal))} or less and email given: sent in seconds</li>
        <li>Otherwise: a draft on the Review desk with a 60 minute countdown</li></ul></div>
    </section>`;

  const picks = () => $$('.pick.on', view).map((r) => ({ id: r.dataset.pick, qty: Math.max(1, parseInt($('input[type=number]', r).value, 10) || 1) }));

  let estTimer, estSeq = 0;
  async function estimate() {
    const items = picks();
    if (!items.length) {
      side.innerHTML = `<section class="card est"><h2>Live estimate</h2><div class="empty">${I.list}<b>Pick items on the left</b><span>The total updates as you choose quantities.</span></div></section>`;
      return;
    }
    const seq = ++estSeq;
    try {
      const p = await api('/api/price', { method: 'POST', body: { items, complexity: form.complexity.value, urgency: form.urgency.value, returning: form.returning.checked } });
      if (seq !== estSeq) return;
      side.innerHTML = `<div class="est"><div class="sheet"><div class="sheet-head" style="padding-bottom:16px"><div class="doc"><b>Live estimate</b>Not saved until you press Create quote</div></div>${lineRows(p)}${totalBlock(p)}
        ${p.total > 200000 ? '<div class="notice">Above ₹2,00,000: this quote goes to Archive for manual approval.</div>' : p.total > rc.autoSend.maxTotal ? `<div class="notice">Above ${inr(Math.min(200000, rc.autoSend.maxTotal))}, so this goes to the Review desk instead of sending on its own.</div>` : ''}</div></div>`;
    } catch (e) { side.innerHTML = `<div class="card"><span class="ferr">${esc(e.message)}</span></div>`; }
  }
  const queueEstimate = () => { clearTimeout(estTimer); estTimer = setTimeout(estimate, 150); };

  function setMode(m) {
    draft.mode = m;
    $$('[data-mode]', view).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === m)));
    $('[data-pane=message]', view).hidden = m !== 'message';
    $('[data-pane=catalog]', view).hidden = m !== 'catalog';
    if (m === 'message') side.innerHTML = explainer(); else estimate();
  }
  setMode(draft.mode);

  // events
  $$('[data-mode]', view).forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));
  $$('[data-sample]', view).forEach((b) => b.addEventListener('click', () => { form.text.value = SAMPLES[b.dataset.sample][1]; draft.text = form.text.value; setErr(form.text, ''); form.text.focus(); }));
  $('[data-filter]', view).addEventListener('input', (e) => {
    const t = e.target.value.trim().toLowerCase();
    $$('.pick', view).forEach((r) => { r.hidden = !!t && !r.dataset.name.includes(t); });
  });
  $('.picker', view).addEventListener('click', (e) => {
    const btn = e.target.closest('[data-d]');
    if (!btn) return;
    e.preventDefault();
    const row = btn.closest('.pick');
    const inp = $('input[type=number]', row);
    inp.value = Math.max(1, (parseInt(inp.value, 10) || 1) + Number(btn.dataset.d));
    if (!row.classList.contains('on')) { row.classList.add('on'); $('input[type=checkbox]', row).checked = true; }
    syncPicks();
  });
  $('.picker', view).addEventListener('change', (e) => {
    const row = e.target.closest('.pick');
    if (!row) return;
    if (e.target.type === 'checkbox') row.classList.toggle('on', e.target.checked);
    if (e.target.type === 'number' && !row.classList.contains('on')) { row.classList.add('on'); $('input[type=checkbox]', row).checked = true; }
    syncPicks();
  });
  $('.picker', view).addEventListener('input', (e) => { if (e.target.type === 'number') syncPicks(); });
  function syncPicks() {
    draft.picks = Object.fromEntries(picks().map((i) => [i.id, i.qty]));
    $('[data-pickerr]', view).hidden = true;
    queueEstimate();
  }
  form.addEventListener('input', (e) => {
    const t = e.target;
    if (['name', 'email', 'company'].includes(t.name)) { draft.client[t.name] = t.value; if (t.getAttribute('aria-invalid') === 'true') setErr(t, ''); }
    if (t.name === 'text') { draft.text = t.value; if (t.getAttribute('aria-invalid') === 'true') setErr(t, ''); }
  });
  form.addEventListener('change', (e) => {
    const t = e.target;
    if (t.name === 'source') draft.client.source = t.value;
    if (t.name === 'returning') { draft.client.returning = t.checked; if (draft.mode === 'catalog') queueEstimate(); }
    if (t.name === 'complexity' || t.name === 'urgency') { draft[t.name] = t.value; queueEstimate(); }
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    let firstBad = null;
    const fail = (el, msg) => { setErr(el, msg); firstBad ||= el; };
    if (!form.name.value.trim()) fail(form.name, 'Add the client name');
    else setErr(form.name, '');
    const em = form.email.value.trim();
    if (em && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) fail(form.email, 'Check this email address');
    else setErr(form.email, '');
    if (draft.mode === 'message') {
      if (form.text.value.trim().length < 10) fail(form.text, 'Describe the requirement in at least one sentence');
      else setErr(form.text, '');
    } else if (!picks().length) {
      const el = $('[data-pickerr]', view); el.textContent = 'Pick at least one item'; el.hidden = false; firstBad ||= $('[data-filter]', view);
    }
    if (firstBad) { firstBad.focus(); return; }

    const go = $('[data-go]', form);
    go.disabled = true; $('span', go).textContent = draft.mode === 'message' ? 'Reading the brief' : 'Pricing';
    try {
      const q = await api('/api/inquiries', { method: 'POST', body: {
        mode: draft.mode, name: form.name.value, email: em, company: form.company.value, source: form.source.value, returning: form.returning.checked,
        text: draft.mode === 'message' ? form.text.value : '', items: draft.mode === 'catalog' ? picks() : undefined, complexity: form.complexity.value, urgency: form.urgency.value,
      } });
      Object.assign(draft, { client: {}, text: '', picks: {}, complexity: 'medium', urgency: 'normal' });
      toast(q.status === 'sent' ? `${q.number} sent to ${q.client.email}` : `${q.number} drafted and waiting for review`);
      location.hash = `quote-${q.id}`;
    } catch (ex) {
      toast(ex.message, 'err');
      go.disabled = false; $('span', go).textContent = 'Create quote';
    }
  });
}
