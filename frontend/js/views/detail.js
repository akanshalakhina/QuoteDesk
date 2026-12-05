import { api, esc, inr, I, clock, status, fmtDate, fmtTime, toast, openDialog, isDraft, LANE, KIND, SOURCE, STAGE, stageOf, setErr, $, $$ } from '../ui.js';
import { sheet } from '../sheet.js';

export async function detail(view, { id, rateCard, refreshNav }) {
  let q;
  try { q = await api(`/api/quotes/${encodeURIComponent(id)}`); }
  catch (e) {
    view.innerHTML = `<a class="crumb" href="#quotes">${I.back}Quotes</a><div class="card"><div class="empty"><b>${e.status === 404 ? 'This quote does not exist' : 'Could not load this quote'}</b><span>${esc(e.message)}</span><a class="btn" href="#quotes" style="margin-top:8px">Back to quotes</a></div></div>`;
    return;
  }
  let editingClient = false;
  let first = true;

  const act = async (path, body, msg) => {
    q = await api(`/api/quotes/${q.id}/${path}`, { method: 'POST', body });
    if (msg) toast(typeof msg === 'function' ? msg(q) : msg);
    render(); refreshNav();
  };
  const save = async (patch) => {
    try { q = await api(`/api/quotes/${q.id}`, { method: 'PUT', body: patch }); render(); }
    catch (e) { toast(e.message, 'err'); render(); }
  };

  function invoiceMail() {
    const d = q.invoiceDelivery;
    if (!d) return '';
    return d.error ? `<div class="notice" style="margin-top:8px">Invoice email failed: ${esc(d.error)}</div>`
      : `<p class="muted" style="margin:8px 0 0;font-size:13px">Invoice emailed to ${esc(d.to)} on ${esc(fmtDate(d.at))}, ${esc(fmtTime(d.at))}</p>`;
  }

  function actionCard() {
    const e = q.extraction;
    const balance = q.pricing.total - (q.paidAmount || 0);
    let body = '';
    if (isDraft(q)) {
      const blocked = !q.client.email ? 'Add the client email to send this quote.' : !q.pricing.lines.some((l) => !l.overhead) ? 'Add at least one item to send this quote.' : '';
      body = `<div style="display:flex;justify-content:space-between;align-items:center;gap:12px">${clock(q, true)}<span class="stage ${stageOf(q)}">${STAGE[stageOf(q)]}</span></div>
        <div class="notice">${q.reason ? `<b style="font-weight:500">Held because</b> ${esc(q.reason.charAt(0).toLowerCase() + q.reason.slice(1))}. Check the scope, then send.` : 'Waiting for review'}</div>
        <div class="actions">
          <button class="primary block lg" data-act="approve" ${blocked ? 'disabled' : ''}>${I.send}Approve and send</button>
          ${blocked ? `<span class="help" style="text-align:center">${blocked}</span>` : ''}
          <button class="ghostbtn block" data-act="discard">${I.trash}Discard draft</button>
        </div>`;
    } else if (q.status === 'sent') {
      body = `${clock(q)}<p class="muted" style="margin:8px 0 0;font-size:13px">Emailed to ${esc(q.client.email)}. When ${esc(q.client.name)} clicks <b style="font-weight:500">Accept quotation</b> in the email, the tax invoice is raised and emailed to them automatically. If they confirm by phone instead, mark it here.</p>
        <div class="actions">
          <button class="primary block lg" data-act="accept">${I.stamp}Client accepted, raise tax invoice</button>
          <button class="btn block" data-act="pay">${I.rupee}Record advance payment</button>
        </div>`;
    } else if (q.status === 'accepted') {
      body = `<div class="notice info">Tax invoice <span class="mono">${esc(q.invoiceNumber)}</span> raised on ${esc(fmtDate(q.acceptedAt))}${q.acceptedBy === 'client' ? ', accepted by the client from the email' : ''}</div>${invoiceMail()}
        <div class="actions"><button class="primary block lg" data-act="pay">${I.rupee}Record payment</button><button class="btn block" data-act="resend-invoice">${I.send}Email invoice again</button></div>`;
    } else if (q.status === 'paid') {
      body = `<div class="notice ok">Fully paid. Nothing left to do on this one.</div>${invoiceMail()}`;
    } else if (q.status === 'discarded') {
      body = `<p class="muted" style="margin:8px 0 0;font-size:13px">This draft was discarded and will not be sent.</p><div class="actions"><button class="btn block" data-act="reopen">${I.undo}Reopen draft</button></div>`;
    }
    const pay = (q.status === 'accepted' || q.status === 'paid' || q.paidAmount) ? `
      <div style="margin-top:16px;padding-top:16px;border-top:1px solid var(--line)">
        <div style="display:flex;justify-content:space-between;font-size:13px"><span class="ink2">Received</span><span class="mono">${inr(q.paidAmount || 0)} of ${inr(q.pricing.total)}</span></div>
        <div class="bar"><i style="width:${Math.min(100, ((q.paidAmount || 0) / q.pricing.total) * 100)}%"></i></div>
        ${balance > 0 ? `<span class="muted" style="font-size:12px">Balance due ${inr(balance)}</span>` : ''}
        ${(q.payments || []).length ? `<dl class="kv">${q.payments.map((p) => `<dt>${esc(fmtDate(p.at))}${p.ref ? ` · ${esc(p.ref)}` : ''}</dt><dd class="mono">${inr(p.amount)}</dd>`).join('')}</dl>` : ''}
      </div>` : '';
    return `<section class="card"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px"><h2>Status</h2>${status(q.status)}</div>${body}${pay}
      <dl class="kv" style="margin-top:16px;padding-top:16px;border-top:1px solid var(--line)">
        <dt>Type</dt><dd>${KIND[q.kind] || '—'}</dd>
        <dt>Scope read by</dt><dd>${esc(LANE[e.source] || e.source)}${e.similarity && e.similarity < 1 ? `, ${Math.round(e.similarity * 100)}% match` : ''}</dd>
        <dt>Confidence</dt><dd class="mono">${Math.round(e.confidence * 100)}%</dd>
        <dt>Came in through</dt><dd>${esc(SOURCE[q.source] || q.source)}</dd>
      </dl></section>`;
  }

  function clientCard() {
    const c = q.client;
    if (editingClient) return `<section class="card"><h2>Client</h2><form class="clientform" data-clientform novalidate>
      <label class="f"><span class="lbl">Name</span><input class="in" name="name" value="${esc(c.name)}" required></label>
      <label class="f"><span class="lbl">Email</span><input class="in" name="email" type="email" value="${esc(c.email)}"></label>
      <label class="f"><span class="lbl">Company <span class="opt">optional</span></span><input class="in" name="company" value="${esc(c.company)}"></label>
      <div style="display:flex;gap:8px;justify-content:flex-end"><button type="button" class="btn sm" data-cancelclient>Cancel</button><button class="primary sm" type="submit">Save client</button></div></form></section>`;
    return `<section class="card"><div style="display:flex;justify-content:space-between;align-items:center"><h2>Client</h2>${isDraft(q) ? `<button class="edit-link" data-editclient>Edit</button>` : ''}</div>
      <dl class="kv"><dt>Name</dt><dd>${esc(c.name)}</dd><dt>Email</dt><dd>${c.email ? esc(c.email) : `<span style="color:var(--warn)">Missing</span>`}</dd>${c.company ? `<dt>Company</dt><dd>${esc(c.company)}</dd>` : ''}<dt>Returning</dt><dd>${c.returning ? 'Yes, loyalty discount applied' : 'No'}</dd></dl></section>`;
  }

  function docsCard() {
    return `<section class="card"><h2>Documents</h2><div class="links">
      <a href="/api/quotes/${esc(q.id)}/invoice" target="_blank" rel="noopener">${I.file}${q.invoiceNumber ? 'Tax invoice' : 'Quotation'}, print or save as PDF<span class="ext">${I.ext}</span></a>
      ${q.delivery ? `<span class="muted" style="font-size:12px;padding:0 8px">Last sent to ${esc(q.delivery.to)} via ${esc(q.delivery.channel)}</span>` : ''}
    </div></section>`;
  }

  function messageCard() {
    if (!q.text) return '';
    return `<section class="card"><details ${q.mode === 'catalog' ? '' : 'open'}><summary style="cursor:pointer"><h2 style="display:inline">${q.mode === 'catalog' ? 'Items picked' : 'Client message'}</h2></summary><div class="msg">${esc(q.text)}</div></details></section>`;
  }

  function timelineCard() {
    const ev = q.events?.length ? q.events : [{ at: q.createdAt, type: 'received', text: 'Inquiry received' }, ...(q.sentAt ? [{ at: q.sentAt, type: 'sent', text: `Sent to ${q.client.email}` }] : [])];
    return `<section class="card"><h2>Timeline</h2><ol class="tl">${ev.map((e) => `<li><i class="${esc(e.type)}"></i><span>${esc(e.text)}<time datetime="${esc(e.at)}">${esc(fmtDate(e.at))}, ${esc(fmtTime(e.at))}</time></span></li>`).join('')}</ol></section>`;
  }

  function render() {
    view.innerHTML = `
      <a class="crumb" href="#quotes">${I.back}Quotes</a>
      <div class="head" style="margin-bottom:20px"><div><h1>${esc(q.client.name)}</h1><p><span class="mono">${esc(q.number)}</span>${q.invoiceNumber ? ` · tax invoice <span class="mono">${esc(q.invoiceNumber)}</span>` : ''} · created ${esc(fmtDate(q.createdAt))}, ${esc(fmtTime(q.createdAt))}</p></div>
        <a class="btn" href="#new">${I.plus}New quote</a></div>
      <div class="grid cols-main">
        <div data-sheet>${sheet(q, rateCard, { animate: first })}</div>
        <div class="aside">${actionCard()}${clientCard()}${docsCard()}${messageCard()}${timelineCard()}</div>
      </div>`;
    first = false;
    bind();
  }

  function bind() {
    const sh = $('[data-sheet]', view);
    const items = () => q.extraction.items.map((i) => ({ ...i }));
    sh.addEventListener('click', (e) => {
      const rm = e.target.closest('[data-rm]');
      if (rm) return save({ items: items().filter((i) => i.id !== rm.dataset.rm) });
      const inc = e.target.closest('[data-inc]'), dec = e.target.closest('[data-dec]');
      if (inc || dec) {
        const id = (inc || dec).dataset[inc ? 'inc' : 'dec'];
        save({ items: items().map((i) => (i.id === id ? { ...i, qty: Math.max(0, i.qty + (inc ? 1 : -1)) } : i)) });
      }
    });
    sh.addEventListener('change', (e) => {
      const t = e.target;
      if (t.dataset.qty) save({ items: items().map((i) => (i.id === t.dataset.qty ? { ...i, qty: Math.max(0, parseInt(t.value, 10) || 0) } : i)) });
      else if (t.dataset.field === 'complexity') save({ complexity: t.value });
      else if (t.dataset.field === 'urgency') save({ urgency: t.value });
      else if (t.dataset.field === 'add' && t.value) {
        const c = rateCard.catalog.find((x) => x.id === t.value);
        save({ items: [...items(), { id: c.id, qty: c.defaultQty }] });
      }
    });

    $$('[data-act]', view).forEach((b) => b.addEventListener('click', () => {
      const a = b.dataset.act;
      if (a === 'approve') {
        b.disabled = true;
        act('approve', null, (r) => `${r.number} sent to ${r.client.email}`).catch((e) => { toast(e.message, 'err'); b.disabled = false; });
      } else if (a === 'discard') {
        openDialog({ title: 'Discard this draft?', body: `<p>${esc(q.number)} for ${esc(q.client.name)} will not be sent. You can reopen it later from Quotes.</p>`, confirm: 'Discard draft', danger: true, onSubmit: () => act('discard', null, 'Draft discarded') });
      } else if (a === 'reopen') {
        act('reopen', null, 'Draft reopened').catch((e) => toast(e.message, 'err'));
      } else if (a === 'accept') {
        openDialog({ title: 'Raise the tax invoice?', body: `<p>This marks ${esc(q.number)} as accepted by ${esc(q.client.name)}, creates the next number in the GST invoice series and emails the invoice to ${esc(q.client.email)}. Invoice numbers cannot be reused, so only do this once the client has confirmed.</p>`, confirm: 'Raise and email invoice', onSubmit: () => act('accept', null, (r) => `Tax invoice ${r.invoiceNumber} raised`) });
      } else if (a === 'resend-invoice') {
        b.disabled = true;
        act('resend-invoice', null, (r) => (r.invoiceDelivery?.error ? r.invoiceDelivery.error : `Invoice emailed to ${r.client.email}`)).catch((e) => { toast(e.message, 'err'); b.disabled = false; });
      } else if (a === 'pay') {
        const balance = q.pricing.total - (q.paidAmount || 0);
        const suggest = q.paidAmount ? balance : Math.min(balance, Math.round(q.pricing.total * 0.4));
        openDialog({
          title: q.paidAmount ? 'Record a payment' : 'Record the advance',
          body: `<p>Balance due ${inr(balance)}.${q.status === 'sent' ? ' Recording the advance also raises the tax invoice.' : ''}</p>
            <label class="f"><span class="lbl">Amount received</span><div class="affix"><input class="in" name="amount" inputmode="numeric" value="${suggest}" required><span>₹</span></div><span class="help">${q.paidAmount ? 'Prefilled with the remaining balance' : 'Prefilled with the 40% advance'}</span></label>
            <label class="f"><span class="lbl">Reference <span class="opt">optional</span></span><input class="in" name="ref" placeholder="UTR or cheque number" autocomplete="off"></label>`,
          confirm: 'Record payment',
          onSubmit: (fd) => {
            const amount = Number(String(fd.get('amount')).replace(/[,₹\s]/g, ''));
            if (!amount || amount <= 0) throw new Error('Enter the amount received');
            return act('pay', { amount, ref: fd.get('ref') }, (r) => (r.status === 'paid' ? 'Fully paid' : `${inr(amount)} recorded`));
          },
        });
      }
    }));

    $('[data-editclient]', view)?.addEventListener('click', () => { editingClient = true; render(); $('[data-clientform] input', view).focus(); });
    $('[data-cancelclient]', view)?.addEventListener('click', () => { editingClient = false; render(); });
    $('[data-clientform]', view)?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = e.target;
      if (!f.name.value.trim()) return setErr(f.name, 'Add the client name');
      const em = f.email.value.trim();
      if (em && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) return setErr(f.email, 'Check this email address');
      try {
        q = await api(`/api/quotes/${q.id}`, { method: 'PUT', body: { client: { name: f.name.value.trim(), email: em, company: f.company.value.trim() } } });
        editingClient = false; toast('Client saved'); render();
      } catch (ex) { toast(ex.message, 'err'); }
    });
  }

  render();
  return { tick: () => { if (isDraft(q)) { const c = $('.aside .clock', view); if (c) c.outerHTML = clock(q, true); } } };
}
