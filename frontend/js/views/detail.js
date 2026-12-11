import { api, esc, inr, I, clock, status, fmtDate, fmtTime, fmtDateTime, toast, openDialog, isDraft, LANE, KIND, SOURCE, STAGE, MODES, stageOf, setErr, $, $$ } from '../ui.js';
import { sheet } from '../sheet.js';

export async function detail(view, { id, rateCard, refreshNav, canManage }) {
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
    if (!canManage) {
      body = isDraft(q) ? `<p class="muted">${esc(q.reason || 'Waiting for review')}</p>` : '';
    } else if (isDraft(q)) {
      const blocked = !q.client.email ? 'Add the client email to send this quote.' : !q.pricing.lines.some((l) => !l.overhead) ? 'Add at least one item to send this quote.' : '';
      body = `<div style="display:flex;justify-content:space-between;align-items:center;gap:12px">${clock(q, true)}<span class="stage ${stageOf(q)}">${STAGE[stageOf(q)]}</span></div>
        <div class="notice">${q.reason ? `<b style="font-weight:500">Held because</b> ${esc(q.reason.charAt(0).toLowerCase() + q.reason.slice(1))}. Check the scope, then send.` : 'Waiting for review'}</div>
        <label class="f intro-f"><span class="lbl">Opening line of the email</span><textarea class="in" data-intro rows="3" maxlength="400" placeholder="Thank you for reaching out. Based on your requirement, here is our quotation…">${esc(q.extraction.intro || '')}</textarea>
          <span class="help">${q.extraction.intro ? 'Written by AI from the client’s message. Edit it freely.' : 'Leave empty for the standard greeting.'}</span></label>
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
        <div class="actions"><button class="primary block lg" data-act="pay">${I.rupee}Record payment</button><button class="btn block" data-act="qr">${I.qr}Show payment QR</button><button class="ghostbtn block sm" data-act="resend-invoice">${I.send}Email invoice again</button>${balance > 0 ? `<button class="ghostbtn block sm" data-reminder>${I.message}Send payment reminder</button>` : ''}</div>
        ${q.reminders?.length ? `<p class="muted" style="margin:8px 0 0;font-size:12px">Last reminder ${esc(fmtDateTime(q.reminders[q.reminders.length - 1].at))} · ${q.reminders.length} sent</p>` : ''}`;
    } else if (q.status === 'paid') {
      body = `<div class="notice ok">Fully paid. Nothing left to do on this one.</div>${invoiceMail()}`;
    } else if (q.status === 'discarded') {
      body = `<p class="muted" style="margin:8px 0 0;font-size:13px">This draft was discarded and will not be sent.</p><div class="actions"><button class="btn block" data-act="reopen">${I.undo}Reopen draft</button></div>`;
    }
    const verify = (q.toVerify || []).map((r) => `<div class="verify">
        <div><b>Client says they paid ${inr(r.amount)}</b><span class="muted">UPI Txn <span class="mono">${esc(r.utr)}</span> · ${esc(fmtDateTime(r.claimedAt))}. Check this ID in your bank or UPI app.</span></div>
        ${canManage ? `<div class="verify-b"><button class="primary sm" data-verify="${esc(r.id)}" data-ok="1">${I.check}Found it, record</button><button class="btn sm" data-verify="${esc(r.id)}">Not found</button></div>` : ''}</div>`).join('');
    const pay = (q.status === 'accepted' || q.status === 'paid' || q.paidAmount) ? `
      <div style="margin-top:16px;padding-top:16px;border-top:1px solid var(--line)">
        <div style="display:flex;justify-content:space-between;font-size:13px"><span class="ink2">Received</span><span class="num">${inr(q.paidAmount || 0)} of ${inr(q.pricing.total)}</span></div>
        <div class="bar"><i style="width:${Math.min(100, ((q.paidAmount || 0) / q.pricing.total) * 100)}%"></i></div>
        ${balance > 0 ? `<span class="muted" style="font-size:12px">Pending ${inr(balance)}</span>` : ''}
        ${verify}
        ${(q.payments || []).length ? `<h3 style="margin:16px 0 4px;font-size:13px">Payments received</h3><dl class="kv">${q.payments.map((p) => `<dt>${esc(fmtDate(p.at))} · ${esc(p.mode || 'UPI')}${p.ref ? ` · <span class="mono">${esc(p.ref)}</span>` : ''}</dt><dd class="num">${inr(p.amount)}</dd>`).join('')}</dl>` : ''}
      </div>` : '';
    return `<section class="card"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px"><h2>Status</h2>${status(q.status)}</div>${q.reviewBucket === 'archive' ? `<div class="notice"><b>High-value Archive</b> · Suggested total ${inr(q.pricing.total)}. Automatic email is on hold.</div>` : ''}${body}${pay}
      <dl class="kv" style="margin-top:16px;padding-top:16px;border-top:1px solid var(--line)">
        <dt>Type</dt><dd>${KIND[q.kind] || '—'}</dd>
        <dt>Scope read by</dt><dd>${esc(LANE[e.source] || e.source)}${e.similarity && e.similarity < 1 ? `, ${Math.round(e.similarity * 100)}% match` : ''}</dd>
        <dt>Confidence</dt><dd class="num">${Math.round(e.confidence * 100)}%</dd>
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
    return `<section class="card"><div style="display:flex;justify-content:space-between;align-items:center"><h2>Client</h2>${canManage && isDraft(q) ? `<button class="edit-link" data-editclient>Edit</button>` : ''}</div>
      <dl class="kv client-kv"><dt>Name</dt><dd>${esc(c.name)}</dd><dt>Email</dt><dd class="trunc" title="${esc(c.email)}">${c.email ? esc(c.email) : `<span style="color:var(--warn)">Missing</span>`}</dd>${c.company ? `<dt>Company</dt><dd>${esc(c.company)}</dd>` : ''}<dt>Returning</dt><dd>${c.returning ? 'Yes, loyalty discount applied' : 'No'}</dd></dl></section>`;
  }

  function docsCard() {
    return `<section class="card"><h2>Documents</h2><div class="links">
      <a href="/api/quotes/${esc(q.id)}/invoice" target="_blank" rel="noopener">${I.file}${q.invoiceNumber ? 'Tax invoice' : 'Quotation'}, print or save as PDF<span class="ext">${I.ext}</span></a>
      ${q.delivery ? `<span class="muted" style="font-size:12px;padding:0 8px">Last sent to ${esc(q.delivery.to)} via ${esc(q.delivery.channel)}</span>` : ''}
    </div>${canManage ? `<button class="ghostbtn sm" data-act="delete" style="margin-top:12px;color:var(--neg)">${I.trash}Delete permanently</button>` : ''}</section>`;
  }

  function briefCard() {
    if (!q.text || q.mode === 'catalog') return '';
    const notes = q.extraction?.brief || [];
    if (!notes.length && !canManage) return '';
    return `<section class="card brief-card"><div class="sec-head" style="margin-bottom:8px"><h2>AI summary</h2>${canManage ? `<button class="ghostbtn sm" data-brief>${notes.length ? 'Refresh' : 'Summarise with AI'}</button>` : ''}</div>
      ${notes.length ? `<ul class="brief">${notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : '<p class="muted" style="margin:0;font-size:13px">Short notes on what the client wants, any deadline or budget, and questions to ask.</p>'}</section>`;
  }

  function messageCard() {
    if (!q.text) return '';
    return `<section class="card"><details ${q.mode === 'catalog' ? '' : 'open'}><summary style="cursor:pointer"><h2 style="display:inline">${q.mode === 'catalog' ? 'Items picked' : 'Client message'}</h2></summary><div class="msg">${esc(q.text)}</div></details></section>`;
  }

  function timelineCard() {
    const ev = q.events?.length ? q.events : [{ at: q.createdAt, type: 'received', text: 'Inquiry received' }, ...(q.sentAt ? [{ at: q.sentAt, type: 'sent', text: `Sent to ${q.client.email}` }] : [])];
    return `<section class="card"><h2>Timeline</h2><ol class="tl">${ev.map((e) => `<li><i class="${esc(e.type)}"></i><span>${esc(e.text)}<time datetime="${esc(e.at)}">${esc(fmtDate(e.at))}, ${esc(fmtTime(e.at))}</time></span></li>`).join('')}</ol></section>`;
  }

  function balancePanel() {
    if (!q.invoiceNumber) return '';
    const total = q.pricing.total, paid = q.paidAmount || 0, pending = Math.max(0, total - paid);
    return `<section class="balance-panel card" aria-label="Invoice balances and payment schedule">
      <div class="balance-head"><div><span class="eyebrow">Payment overview</span><h2>${esc(q.invoiceNumber)}</h2></div>${status(q.status)}</div>
      <dl class="balance-values"><div><dt>Invoice total</dt><dd>${inr(total)}</dd></div><div><dt>Received</dt><dd class="received">${inr(paid)}</dd></div><div><dt>Pending</dt><dd>${inr(pending)}</dd></div></dl>
      <ol class="milestones">${(q.schedule || []).map(m => `<li class="milestone-${esc(m.status)}"><div class="milestone-top"><b>${esc(m.label)} · ${esc(m.pct)}%</b><span class="tag">${m.status === 'paid' ? 'Paid' : m.status === 'due' ? 'Due now' : 'Upcoming'}</span></div>
        <strong>${inr(m.amount)}</strong><small>Paid ${inr(m.paid)} · Pending ${inr(m.due)}</small></li>`).join('')}</ol>
      ${q.toVerify?.length ? '<p class="claim-note">A client has reported a payment. It is not included in the received total until verified.</p>' : ''}</section>`;
  }

  function render() {
    view.innerHTML = `
      <a class="crumb" href="#quotes">${I.back}Quotes</a>
      <div class="head" style="margin-bottom:20px"><div><h1>${esc(q.client.name)}</h1><p><span class="mono">${esc(q.number)}</span>${q.invoiceNumber ? ` · tax invoice <span class="mono">${esc(q.invoiceNumber)}</span>` : ''} · created ${esc(fmtDate(q.createdAt))}, ${esc(fmtTime(q.createdAt))}</p></div></div>
      <div class="record-workspace">
        <div class="record-context">${clientCard()}${actionCard()}${docsCard()}</div>
        <div class="record-document">${balancePanel()}<div data-sheet>${sheet(q, rateCard, { animate: first, readOnly: !canManage })}</div>${briefCard()}${messageCard()}${timelineCard()}</div>
      </div>`;
    first = false;
    if (canManage) bind();
  }

  function bind() {
    const sh = $('[data-sheet]', view);
    const items = () => q.extraction.items.map((i) => ({ ...i }));
    const custom = () => (q.extraction.custom || []).map((c) => ({ ...c }));
    sh.addEventListener('click', (e) => {
      const rm = e.target.closest('[data-rm]');
      if (rm && rm.dataset.rm.startsWith('custom_')) return save({ custom: custom().filter((c) => c.id !== rm.dataset.rm) });
      if (rm) return save({ items: items().filter((i) => i.id !== rm.dataset.rm) });
      if (e.target.closest('[data-custom]')) {
        return openDialog({
          title: 'Add a custom item',
          confirm: 'Add to quote',
          body: `<p>For work that is not in the rate card. You set the price by hand; overheads, buffer and GST are added on top.</p>
            <label class="f"><span class="lbl">Description</span><input class="in" name="description" maxlength="120" placeholder="Custom Tally integration" required></label>
            <label class="f"><span class="lbl">Price</span><div class="affix"><input class="in" name="amount" inputmode="numeric" required><span>₹</span></div><span class="help">Before GST</span></label>`,
          onSubmit: async (fd) => {
            const description = String(fd.get('description')).trim();
            const amount = Number(String(fd.get('amount')).replace(/[,₹\s]/g, ''));
            if (!description) throw new Error('Describe the item');
            if (!(amount > 0)) throw new Error('Enter a price');
            await save({ custom: [...custom(), { description, amount }] });
            toast('Custom item added');
          },
        });
      }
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
        const next = (q.schedule || []).find((m) => m.status === 'due');
        const suggest = next ? next.due : q.paidAmount ? balance : Math.min(balance, Math.round(q.pricing.total * ((q.terms?.milestones?.[0]?.pct ?? 40) / 100)));
        openDialog({
          title: 'Record a payment',
          body: `<p>Pending ${inr(balance)}.${q.status === 'sent' ? ' Recording the advance also raises the tax invoice.' : ''}</p>
            <div class="row2"><label class="f"><span class="lbl">Amount received</span><div class="affix"><input class="in" name="amount" inputmode="numeric" value="${suggest}" required><span>₹</span></div><span class="help">${next ? `Prefilled with the ${esc(next.label.toLowerCase())} amount due` : 'Prefilled with the balance'}</span></label>
            <label class="f"><span class="lbl">Paid by</span><select class="in" name="mode">${MODES.map((m) => `<option>${m}</option>`).join('')}</select></label></div>
            <div class="row2"><label class="f"><span class="lbl">Transaction ID <span class="opt">UTR, cheque no.</span></span><input class="in mono" name="ref" maxlength="40" placeholder="412345678901" autocomplete="off"><span class="help">Each ID can be used on one invoice only</span></label>
            <label class="f"><span class="lbl">Date received</span><input class="in" type="date" name="date" value="${new Date().toISOString().slice(0, 10)}" max="${new Date().toISOString().slice(0, 10)}"></label></div>`,
          confirm: 'Record payment',
          onSubmit: (fd) => {
            const amount = Number(String(fd.get('amount')).replace(/[,₹\s]/g, ''));
            if (!amount || amount <= 0) throw new Error('Enter the amount received');
            return act('pay', { amount, ref: fd.get('ref'), mode: fd.get('mode'), date: fd.get('date') }, (r) => (r.status === 'paid' ? 'Fully paid' : `${inr(amount)} recorded`));
          },
        });
      } else if (a === 'qr') {
        b.disabled = true;
        api(`/api/quotes/${q.id}/qr`, { method: 'POST' }).then(({ qr }) => {
          b.disabled = false;
          openDialog({
            title: `Pay ${inr(qr.amount)} · ${qr.milestone}`,
            confirm: 'Done', cancel: 'Close',
            body: `<div class="qrpop">${qr.qr || (qr.image ? `<img alt="UPI QR code" src="${esc(qr.image)}">` : '')}</div>
              <p style="text-align:center;margin:0">Pay to <b>${esc(qr.upiId || 'Razorpay')}</b> · ref <span class="mono">${esc(qr.ref)}</span><br>
              <span class="muted" data-left>Valid till ${esc(fmtTime(qr.expiresAt))}</span></p>
              <p class="muted" style="font-size:12px">Show this to the client to scan. When the money arrives, record it with the UPI transaction ID.</p>`,
            onSubmit: () => { location.reload(); },
          });
          const t = setInterval(() => {
            const el = $('#dlg [data-left]');
            if (!el || !$('#dlg').open) return clearInterval(t);
            const left = Math.max(0, Date.parse(qr.expiresAt) - Date.now());
            el.textContent = left ? `Expires in ${Math.floor(left / 60000)}:${String(Math.floor(left / 1000) % 60).padStart(2, '0')}` : 'Expired. Close and make a new one.';
            if (!left) { $('#dlg .qrpop').style.opacity = '.15'; clearInterval(t); }
          }, 500);
        }).catch((e) => { toast(e.message, 'err'); b.disabled = false; });
      } else if (a === 'delete') {
        openDialog({
          title: `Delete ${q.number} permanently?`, danger: true, confirm: 'Delete forever',
          body: `<p>The quote${q.invoiceNumber ? `, tax invoice ${esc(q.invoiceNumber)}` : ''} and its payment records for ${esc(q.client.name)} are removed for good. This cannot be undone.</p>
            <label class="f"><span class="lbl">Confirm admin password</span><input class="in" name="current" type="password" autocomplete="current-password" required></label>`,
          onSubmit: async (fd) => {
            await api(`/api/quotes/${q.id}/delete`, { method: 'POST', body: { current: String(fd.get('current') || '') } });
            toast(`${q.number} deleted`); refreshNav(); location.hash = 'quotes';
          },
        });
      }
    }));

    $$('[data-verify]', view).forEach((b) => b.addEventListener('click', () => {
      const ok = !!b.dataset.ok;
      openDialog({
        title: ok ? 'Record this payment?' : 'Reject this payment?', danger: !ok, confirm: ok ? 'Record payment' : 'Reject',
        body: ok ? '<p>Only do this after you have seen this transaction ID in your bank or UPI app with the same amount.</p>' : '<p>The client will need to share the correct transaction ID or pay again.</p>',
        onSubmit: () => act('verify-claim', { requestId: b.dataset.verify, approve: ok }, ok ? 'Payment recorded' : 'Marked as not found'),
      });
    }));

    $('[data-intro]', view)?.addEventListener('change', (e) => save({ intro: e.target.value }));
    $('[data-brief]', view)?.addEventListener('click', (e) => {
      const b = e.currentTarget;
      b.disabled = true;
      b.textContent = 'Summarising…';
      act('brief', null, 'Summary ready').catch((ex) => { toast(ex.message, 'err'); b.disabled = false; b.textContent = 'Summarise with AI'; });
    });
    $('[data-reminder]', view)?.addEventListener('click', async (e) => {
      const b = e.currentTarget;
      b.disabled = true;
      try {
        const d = await api(`/api/quotes/${q.id}/reminder-draft`, { method: 'POST' });
        openDialog({
          title: 'Payment reminder', confirm: 'Send reminder',
          body: `<p class="muted">${d.ai ? 'Drafted by AI. Read and edit it before sending.' : 'Standard reminder. Edit it before sending.'} It goes to ${esc(q.client.email)} with the amount due and a Pay button.</p>
            <label class="f"><span class="lbl">Subject</span><input class="in" name="subject" maxlength="120" value="${esc(d.subject)}" required></label>
            <label class="f"><span class="lbl">Message</span><textarea class="in" name="message" rows="9" maxlength="2000" required>${esc(d.message)}</textarea></label>`,
          onSubmit: (fd) => act('reminder', { subject: String(fd.get('subject') || ''), message: String(fd.get('message') || '') }, `Reminder emailed to ${q.client.email}`),
        });
      } catch (ex) { toast(ex.message, 'err'); } finally { b.disabled = false; }
    });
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
