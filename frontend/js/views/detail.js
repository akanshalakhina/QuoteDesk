import { remember, recall } from '../session.js';
import { api, esc, inr, bankAmount, I, clock, status, fmtDate, fmtTime, fmtDateTime, toast, openDialog, isDraft, LANE, KIND, SOURCE, STAGE, MODES, stageOf, setErr, mailStatus, $, $$ } from '../ui.js';
import { bindReferences, referenceCard } from '../business.js';
import { deleteQuotes, copyForClient } from '../selection.js';
import { sheet, discountFields, chosenDiscount, syncDiscount, gstField } from '../sheet.js';

export async function detail(view, { id, rateCard, refreshNav, canManage }) {
  let q;
  try { q = await api(`/api/quotes/${encodeURIComponent(id)}`); }
  catch (e) {
    view.innerHTML = `<a class="crumb" href="#quotes">${I.back}Quotes</a><div class="card"><div class="empty"><b>${e.status === 404 ? 'This quote does not exist' : 'Could not load this quote'}</b><span>${esc(e.message)}</span><a class="u-mt-8px btn" href="#quotes">Back to quotes</a></div></div>`;
    return;
  }
  if (location.hash !== `#quote-${id}` || !view.isConnected) return;
  const lifetime = new AbortController();
  const visibleRecord = () => !lifetime.signal.aborted && view.isConnected && location.hash === `#quote-${id}`;
  const modal = $('#dlg');
  let displayed = null;
  let checking = false;
  let nextProviderCheck = 0;
  let editingClient = false;
  let first = true;

  const act = async (path, body, msg) => {
    q = await api(`/api/quotes/${q.id}/${path}`, { method: 'POST', body });
    if (!visibleRecord()) return;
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
    return d.error ? `<div class="u-mt-8px notice">Invoice email: ${esc(d.error)}</div>`
      : `<p class="u-m-8px-0-0_fs-13px muted">${esc(mailStatus('Invoice', d))} · ${esc(fmtDateTime(d.at))}</p>`;
  }

  const closedUPI = () => (q.payRequests || []).filter(r => r.gateway === 'upi' && ['paid', 'rejected'].includes(r.status));

  function creditNotice(row) {
    const direct = row.gateway === 'upi';
    const done = row.status === 'processed';
    const request = q.payRequests?.find(r => r.id === row.requestId);
    let note;
    if (row.awaitingChoice) note = 'Use Verify deposit to match the first full credit on your bank statement.';
    else if (done) note = direct ? `Bank return recorded · ${esc(fmtDate(row.returnedAt))}` : 'Refund processed';
    else if (direct) note = `${esc(row.reason)}. Check the return with your bank.`;
    else note = row.status === 'pending' ? 'Refund pending' : 'Check the refund in Razorpay before taking action.';
    const canReturn = canManage && direct && !row.awaitingChoice && row.status === 'review';
    return `<div class="notice payment-alert${done ? ' ok' : ''}">
      <b>${row.awaitingChoice ? 'Unallocated credit' : direct ? 'Separate bank credit' : 'Extra charge'} · ${bankAmount(row.amount)}</b>
      <span>Not counted as revenue.</span>
      <span>Entry <bdi class="mono">${esc(row.bankRef || row.paymentId)}</bdi>${request?.ref ? `<br>QR ${esc(request.ref)}` : ''}</span>
      <span>${note}${row.refundId ? ` · <bdi class="mono">${esc(row.refundId)}</bdi>` : ''}</span>
      ${canReturn ? `<button type="button" class="btn sm" data-bank-return="${esc(row.paymentId)}">Record a completed return</button>` : ''}
    </div>`;
  }

  function actionCard() {
    const e = q.extraction;
    const balance = q.pricing.total - (q.paidAmount || 0);
    let body = '';
    if (!canManage) {
      body = isDraft(q) ? `<p class="muted">${esc(q.reason || 'Waiting for review')}</p>` : '';
    } else if (isDraft(q)) {
      const blocked = !q.client.email ? 'Add the client email to send this quote.' : !q.pricing.lines.some((l) => !l.overhead) ? 'Add at least one item to send this quote.' : '';
      body = `<div class="u-d-flex_jc-space-between_ai-center_gap-12px">${clock(q, true)}<span class="stage ${stageOf(q)}">${STAGE[stageOf(q)]}</span></div>
        <div class="notice">${q.reason ? `<b class="u-fwt-500">Held because</b> ${esc(q.reason.charAt(0).toLowerCase() + q.reason.slice(1))}. Check the scope, then send.` : 'Waiting for review'}</div>
        <label class="f intro-f"><span class="lbl">Opening line of the email</span><textarea class="in" data-intro rows="3" maxlength="400" placeholder="Thank you for reaching out. Based on your requirement, here is our quotation…">${esc(q.extraction.intro || '')}</textarea>
          <span class="help">${q.extraction.intro ? 'Written by AI from the client’s message. Edit it freely.' : 'Leave empty for the standard greeting.'}</span></label>
        <div class="actions">
          <button class="primary block lg" data-act="approve" ${blocked ? 'disabled' : ''}>${I.send}Approve and send</button>
          ${blocked ? `<span class="u-ta-center help">${blocked}</span>` : ''}
          <button class="ghostbtn block" data-act="discard">${I.trash}Discard draft</button>
        </div>`;
    } else if (q.status === 'sent' && q.provisional) {
      const p = q.provisional;
      const due = p.dueAt && fmtDateTime(p.dueAt);
      body = `<div class="notice"><b>Working estimate · v${p.revision}</b><p>${due
        ? `Scope confirmed. Final invoice ${Date.parse(p.dueAt) < Date.now() ? 'overdue since' : 'due by'} ${esc(due)}.`
        : 'Awaiting customer confirmation. No payment is due yet.'}</p></div>
        <div class="actions">
          ${due ? '<button class="primary block" data-provisional="finalize">Issue final invoice</button>'
            : '<button class="btn block" data-provisional="accept">Record customer confirmation</button>'}
          <button class="btn block" data-provisional="revise">Revise &amp; request new approval</button>
        </div>`;
    } else if (q.status === 'sent') {
      body = `${clock(q)}<p class="u-m-8px-0-0_fs-13px muted">${esc(mailStatus('Quotation', q.delivery))} When ${esc(q.client.name)} clicks <b class="u-fwt-500">Accept quotation</b> in the email, the tax invoice is raised automatically. If they confirm by phone instead, mark it here.</p>
        <div class="actions">
          <button class="primary block lg" data-act="accept">${I.stamp}Client accepted, raise tax invoice</button>
          <button class="btn block" data-act="pay">${I.rupee}Record advance payment</button>
        </div>`;
    } else if (q.status === 'accepted') {
      body = `<div class="notice info">Tax invoice <span class="mono">${esc(q.invoiceNumber)}</span> raised on ${esc(fmtDate(q.acceptedAt))}${q.acceptedBy === 'client' ? ', accepted by the client from the email' : ''}</div>${invoiceMail()}
        <div class="actions">${q.activePayment ? '' : `<button class="primary block lg" data-act="pay">${I.rupee}Record payment</button>`}${!q.activePayment || q.activePayment.status === 'open' ? `<button class="btn block" data-act="qr">${I.qr}Show payment QR</button>` : ''}<button class="ghostbtn block sm" data-act="resend-invoice">${I.send}Email invoice again</button>${balance > 0 && !q.activePayment ? `<span class="help">Editable client reminder · no AI</span>
          <button class="ghostbtn block sm" data-reminder>${I.message}Send payment reminder</button>` : ''}</div>
        ${q.reminders?.length ? `<p class="u-m-8px-0-0_fs-12px muted">Last reminder ${esc(fmtDateTime(q.reminders[q.reminders.length - 1].at))} · ${q.reminders.length} sent</p>` : ''}`;
    } else if (q.status === 'paid') {
      body = `<div class="notice ok">Invoice fully paid.</div>${invoiceMail()}`;
    } else if (q.status === 'discarded') {
      body = `<p class="u-m-8px-0-0_fs-13px muted">This draft was discarded and will not be sent.</p><div class="actions"><button class="btn block" data-act="reopen">${I.undo}Reopen draft</button></div>`;
    }
    const active = q.activePayment;
    const bank = active?.gateway === 'upi';
    const verify = active ? `<div class="verify">
      <div><b>${bank ? 'Check bank deposit' : 'Check Razorpay'} · ${inr(active.amount)}</b>
      <span class="muted">${esc(active.status)} · ${esc(active.ref || active.id)}${bank && active.destination ? ` · Payee ${esc(active.destination)}` : ''}</span>
      <span class="help">${bank ? 'Match the sender, time, amount and receiving account in your bank. A client report alone is not proof.' : active.captureReview?.length ? 'Several payments have the same or missing time. Verify which came first on the merchant statement.' : 'Do not enter this deposit manually. Check the provider for a final status.'}</span></div>
      ${canManage ? `<div class="verify-b">${bank ? `<button class="primary sm" data-verify="${esc(active.id)}" data-ok="1">Verify deposit</button><button class="btn sm" data-verify="${esc(active.id)}">No deposit</button>` : `<button class="btn sm" data-check-qr>${active.captureReview?.length ? 'Review captures' : 'Check status'}</button>`}</div>` : ''}</div>` : '';
    const settled = (q.payRequests || []).filter(r => r.gateway === 'razorpay' && r.status === 'paid' && r.gatewayId);
    const checkPaid = canManage && settled.length ? `<div class="verify"><label class="f"><span class="lbl">Check completed QR</span>
      <select class="in" data-paid-id>${settled.map(r => `<option value="${esc(r.id)}">${esc(r.milestone || 'Payment')} · ${inr(r.amount)} · ${esc(r.ref || r.id)}</option>`).join('')}</select></label>
      <button class="btn sm" type="button" data-check-paid>Check extra charges</button></div>` : '';
    const bankCredits = canManage && closedUPI().length
      ? `<button class="btn sm" type="button" data-extra-credit>Record an extra bank credit</button>` : '';
    const extra = (q.duplicateCharges || []).map(creditNotice).join('');
    const pay = (q.status === 'accepted' || q.status === 'paid' || q.paidAmount) ? `
      <div class="u-mt-16px_pt-16px_bt-1px-solid-line">
        <div class="u-d-flex_jc-space-between_fs-13px"><span class="ink2">Received</span><span class="num">${inr(q.paidAmount || 0)} of ${inr(q.pricing.total)}</span></div>
        <div class="bar"><i data-w="${Math.min(100, ((q.paidAmount || 0) / q.pricing.total) * 100) || 0}"></i></div>
        ${balance > 0 ? `<span class="u-fs-12px muted">Pending ${inr(balance)}</span>` : ''}
        ${verify}${checkPaid}${bankCredits}${extra}
        ${(q.payments || []).length ? `<h3 class="u-m-16px-0-4px_fs-13px">Payments received</h3><dl class="kv">${q.payments.map((p) => `<dt>${esc(fmtDate(p.at))} · ${esc(p.mode || 'UPI')}${p.ref ? ` · <span class="mono">${esc(p.ref)}</span>` : ''}</dt><dd class="num">${inr(p.amount)}</dd>`).join('')}</dl>` : ''}
      </div>` : '';
    return `<section class="card"><div class="u-d-flex_jc-space-between_ai-center_mb-12px"><h2>Status</h2>${status(q.status)}</div>${q.reviewBucket === 'archive' ? `<div class="notice"><b>High-value Archive</b> · Suggested total ${inr(q.pricing.total)}. Automatic email is on hold.</div>` : ''}${body}${pay}
      <dl class="u-mt-16px_pt-16px_bt-1px-solid-line kv">
        <dt>Type</dt><dd>${KIND[q.kind] || '—'}</dd>
        <dt>Scope read by</dt><dd>${esc(LANE[e.source] || e.source)}${e.similarity && e.similarity < 1 ? `, ${Math.round(e.similarity * 100)}% match` : ''}</dd>
        <dt>Confidence</dt><dd class="num">${Math.round(e.confidence * 100)}%</dd>
        <dt>Came in through</dt><dd>${esc(SOURCE[q.source] || q.source)}</dd>
      </dl></section>`;
  }

  function clientCard() {
    const c = q.client;
    const profile = c.onboarding || {};
    const fields = {
      ...(profile.selections?.length ? {} : { category: 'Category', service: 'Requested service', units: 'Quantity' }),
      clientType: 'Client type', goal: 'Goal', budget: 'Budget', timeline: 'Target', platform: 'Platform', scale: 'Audience',
      readiness: 'Materials', hosting: 'Hosting', database: 'Database', storage: 'Storage', deliveryNetwork: 'Delivery',
      retention: 'Retention', contact: 'Follow-up', phone: 'Phone', city: 'City',
    };
    const requested = (profile.selections || []).map(item =>
      `<dt>${esc(item.category)}</dt><dd>${esc(item.name)} · ${esc(item.qty)} ${esc(item.unit)}</dd>`).join('');
    const details = Object.entries(fields).filter(([k]) => profile[k]).map(([k, name]) =>
      `<dt>${name}</dt><dd>${esc(profile[k])}${k === 'units' ? ` ${esc(profile.unit)}` : ''}</dd>`).join('');
    if (editingClient) return `<section class="card"><h2>Client</h2><form class="clientform" data-clientform novalidate>
      <label class="f"><span class="lbl">Name</span><input class="in" name="name" value="${esc(c.name)}" required></label>
      <label class="f"><span class="lbl">Email</span><input class="in" name="email" type="email" value="${esc(c.email)}"></label>
      <label class="f"><span class="lbl">Company <span class="opt">optional</span></span><input class="in" name="company" value="${esc(c.company)}"></label>
      <label class="f">Client GSTIN<input class="in" name="buyerGstin" value="${esc(c.buyerGstin || '')}" maxlength="15"></label>
      <label class="f">Billing address<input class="in" name="billingAddress" value="${esc(c.billingAddress || '')}" maxlength="220"></label>
      ${gstField(q.pricing.gstMode)}
      <div class="u-d-flex_gap-8px_jc-flex-end"><button type="button" class="btn sm" data-cancelclient>Cancel</button><button class="primary sm" type="submit">Save client</button></div></form></section>`;
    return `<section class="card"><div class="u-d-flex_jc-space-between_ai-center"><h2>Client</h2>${canManage && isDraft(q) ? `<button class="edit-link" data-editclient>Edit</button>` : ''}</div>
      <dl class="kv client-kv"><dt>Name</dt><dd>${esc(c.name)}</dd><dt>Email</dt><dd class="trunc" title="${esc(c.email)}">${c.email ? esc(c.email) : `<span class="u-c-warn">Missing</span>`}</dd>${c.company ? `<dt>Company</dt><dd>${esc(c.company)}</dd>` : ''}${c.buyerGstin ? `<dt>GSTIN</dt><dd>${esc(c.buyerGstin)}</dd>` : ''}${c.billingAddress ? `<dt>Billing address</dt><dd>${esc(c.billingAddress)}</dd>` : ''}<dt>Returning</dt><dd>${c.returning ? (q.adjustment ? 'Yes, custom discount' : 'Yes, loyalty discount') : 'No'}</dd>${requested}${details}</dl></section>`;
  }

  function docsCard() {
    return `<section class="card"><h2>Documents</h2><div class="links">
      <a href="/api/quotes/${esc(q.id)}/invoice?format=pdf" download>${I.download}Download ${q.invoiceNumber ? 'tax invoice' : 'quotation'} PDF</a>
      <a href="/api/quotes/${esc(q.id)}/invoice" target="_blank" rel="noopener">${I.file}Open print view<span class="ext">${I.ext}</span></a>
      ${q.delivery && !q.delivery.error && !q.invoiceNumber ? `<span class="u-fs-12px_p-0-8px muted">${esc(mailStatus('Quotation', q.delivery))}</span>` : ''}
    </div>${canManage && q.canRemove && q.status === 'discarded' ? `<button class="u-mt-12px_c-neg ghostbtn sm" data-act="delete">${I.trash}Delete permanently</button>` : ''}</section>`;
  }

  function briefCard() {
    if (!q.text || q.mode === 'catalog') return '';
    const notes = q.extraction?.brief || [];
    if (!notes.length && !canManage) return '';
    return `<section class="card brief-card"><div class="u-mb-8px sec-head"><h2>Scope checklist</h2>${canManage ? `<button class="ghostbtn sm" data-brief>${notes.length ? 'Refresh' : 'Build checklist'}</button>` : ''}</div>
      ${notes.length ? `<ul class="brief">${notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : '<p class="u-m-0_fs-13px muted">Create notes from priced services and pending questions. No AI call.</p>'}</section>`;
  }

  function messageCard() {
    if (!q.text) return '';
    return `<section class="card"><details ${q.mode === 'catalog' ? '' : 'open'}><summary class="u-cur-pointer"><h2 class="u-d-inline">${q.mode === 'catalog' ? 'Items picked' : 'Client message'}</h2></summary><div class="msg">${esc(q.text)}</div></details></section>`;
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
      <ol class="milestones">${(q.schedule || []).map(m => `<li class="milestone-${esc(m.status)}"><div class="milestone-top"><b>${esc(m.label)} · ${esc(m.pct)}%</b><span class="tag">${m.status === 'paid' ? 'Paid' : m.status === 'due' ? 'Next' : 'Upcoming'}</span></div>
        <strong>${inr(m.amount)}</strong><small>Paid ${inr(m.paid)} · Pending ${inr(m.due)}</small>
        ${m.term ? `<small>${esc(m.term)}</small>` : ''}</li>`).join('')}</ol>
      ${q.toVerify?.length ? '<p class="claim-note">Check the previous QR before requesting another payment. Only confirmed deposits count as received.</p>' : ''}</section>`;
  }

  function render() {
    if (!visibleRecord()) return;
    view.innerHTML = `
      <a class="crumb" href="#quotes">${I.back}Quotes</a>
      <div class="u-mb-20px head"><div><h1>${esc(q.client.name)}</h1><p><span class="mono">${esc(q.number)}</span>${q.invoiceNumber ? ` · tax invoice <span class="mono">${esc(q.invoiceNumber)}</span>` : ''} · created ${esc(fmtDate(q.createdAt))}, ${esc(fmtTime(q.createdAt))}</p></div>
        ${canManage && q.pricing.lines.some(l => !l.overhead) ? `<button type="button" class="btn" data-act="copy">${I.plus} Copy for new client</button>` : ''}</div>
      <div class="record-workspace">
        <div class="record-context">${clientCard()}${actionCard()}${canManage && isDraft(q) ? referenceCard(q, rateCard) : ''}${docsCard()}</div>
        <div class="record-document">${balancePanel()}<div data-sheet>${sheet(q, rateCard, { animate: first, readOnly: !canManage })}</div>${briefCard()}${messageCard()}${timelineCard()}</div>
      </div>`;
    first = false;
    if (canManage) bind();
  }

  const fingerprint = row => JSON.stringify([row.paidAmount, row.status, row.activePayment?.id, row.activePayment?.status,
    row.activePayment?.captureReview, row.duplicateCharges?.map(item => item.status)]);

  async function refreshPayment(force = false) {
    if (!visibleRecord() || !q.invoiceNumber || checking || document.hidden || editingClient) return;
    if (modal.open && !displayed) return;
    const previous = q;
    const pending = q.activePayment;
    const provider = canManage && pending?.gateway === 'razorpay' && pending.gatewayId &&
      !pending.captureReview?.length && Date.now() >= nextProviderCheck;
    checking = true;
    try {
      if (provider) nextProviderCheck = Date.now() + 30000;
      const latest = provider
        ? await api(`/api/quotes/${q.id}/check-qr`, { method: 'POST', body: { requestId: pending.id, automatic: true } })
        : await api(`/api/quotes/${q.id}`);
      if (!visibleRecord() || previous !== q || editingClient || (modal.open && !displayed)) return;
      if (displayed && (latest.activePayment?.id !== displayed.id || latest.activePayment?.status !== 'open')) modal.close();
      if (force || fingerprint(q) !== fingerprint(latest)) {
        if (latest.paidAmount > (q.paidAmount || 0)) toast(`Payment confirmed · ${latest.invoiceNumber}`);
        q = latest;
        render();
        refreshNav();
      }
      if (displayed && !document.hidden && modal.open && Date.parse(displayed.expiresAt) > Date.now()) {
        $('#dlg .qrpop')?.removeAttribute('hidden');
      }
    } catch (error) {
      if (force || displayed) toast(error.message, 'err');
    } finally { checking = false; }
  }

  function showQR(qr) {
    if (!visibleRecord() || !qr || modal.open) return;
    const image = qr.qr ? 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(qr.qr) : qr.image;
    displayed = qr;
    remember('openQR', { quote: q.id, request: qr.id });
    openDialog({
      title: `Pay ${inr(qr.amount)} · ${qr.milestone}`,
      confirm: 'Done', cancel: 'Close',
      body: `<div class="qrpop"><img alt="UPI QR code" src="${esc(image)}"></div>
        <p class="u-ta-center_m-0">Pay to <b>${esc(qr.upiId || 'Razorpay')}</b> · ref <span class="mono">${esc(qr.ref)}</span><br>
        <span class="muted" data-left>Valid till ${esc(fmtTime(qr.expiresAt))}</span></p>
        <p class="u-fs-12px muted">One payer only. ${qr.gateway === 'upi' ? 'Check the original receiving account for the actual deposit.' : 'Wait for a confirmed capture. Do not record it twice.'}</p>`,
    });
    const countdown = () => {
      const left = Math.max(0, Date.parse(qr.expiresAt) - Date.now());
      const node = $('#dlg [data-left]');
      if (!node || !modal.open) return;
      node.textContent = left ? `Expires in ${Math.floor(left / 60000)}:${String(Math.floor(left / 1000) % 60).padStart(2, '0')}` : 'Time is up. Check the payment status.';
      if (!left) {
        $('#dlg .qrpop').replaceChildren();
        clearInterval(timer);
        refreshPayment(true);
      }
    };
    const timer = setInterval(countdown, 500);
    countdown();
    modal.addEventListener('close', () => {
      clearInterval(timer);
      displayed = null;
      remember('openQR', undefined);
      if (!lifetime.signal.aborted) refreshPayment(true);
    }, { once: true });
  }

  function bind() {
    $$('[data-provisional]', view).forEach(button => button.addEventListener('click', () => {
      const action = button.dataset.provisional;
      const [title, text] = {
        finalize: ['Issue the final tax invoice?', `Invoice ${esc(q.client.name)} for the confirmed amount of ${inr(q.pricing.total)} and send by email.`],
        accept: ['Record scope confirmation?', 'Only proceed if the client confirmed this version and amount. The 48-hour target starts now.'],
        revise: ['Withdraw this version?', 'The old link and approval will expire. Edit the draft and send the revised estimate for new approval.'],
      }[action];
      openDialog({ title, body: `<p>${text}</p>`, onSubmit: () => act(action, {
        revision: q.provisional.revision, total: q.pricing.total,
      }, 'Estimate updated') });
    }));
    const sh = $('[data-sheet]', view);
    const items = () => q.extraction.items.map((i) => ({ ...i }));
    const custom = () => (q.extraction.custom || []).map((c) => ({ ...c }));
    function addItem(label = '', price = '') {
      if (custom().length >= 20) return toast('Keep up to 20 custom lines.', 'err');
        return openDialog({
          title: 'Add a custom item',
          confirm: 'Add to quote',
          body: `<p>For work that is not in the rate card. You set the price by hand; buffer, rush charges, discounts and GST may apply. Only add services not already on this draft.</p>
            <label class="f"><span class="lbl">Description</span><input class="in" name="description" value="${esc(label)}" maxlength="120" placeholder="Custom Tally integration" required></label>
            <label class="f"><span class="lbl">Price</span><div class="affix"><input class="in" name="amount" value="${esc(price)}" inputmode="numeric" required><span>₹</span></div><span class="help">Before GST</span></label>`,
          onSubmit: async (fd) => {
            const description = String(fd.get('description')).trim();
            const amount = Number(String(fd.get('amount')).replace(/[,₹\s]/g, ''));
            if (!description) throw new Error('Describe the item');
            if (!Number.isSafeInteger(amount) || amount <= 0 || amount > 1e8) throw new Error('Enter a positive whole rupee price.');
            q = await api(`/api/quotes/${q.id}`, { method: 'PUT', body: { custom: [...custom(), { description, amount }] } });
            render();
            refreshNav();
            toast('Custom item added');
          },
        });
    }
    bindReferences(view, addItem);
    sh.addEventListener('click', (e) => {
      const rm = e.target.closest('[data-rm]');
      if (rm && rm.dataset.rm.startsWith('custom_')) return save({ custom: custom().filter((c) => c.id !== rm.dataset.rm) });
      if (rm) return save({ items: items().filter((i) => i.id !== rm.dataset.rm) });
      if (e.target.closest('[data-discount]')) {
        openDialog({
          title: 'Discount for this quotation', confirm: 'Apply discount',
          body: discountFields(q.adjustment),
          onSubmit: async (fd, form) => {
            q = await api(`/api/quotes/${q.id}`, { method: 'PUT', body: { adjustment: chosenDiscount(form) } });
            render();
            toast('Quotation totals updated');
          },
        });
        const form = $('#dlg form');
        syncDiscount(form);
        form.discountKind.addEventListener('change', () => syncDiscount(form));
        return;
      }
      if (e.target.closest('[data-custom]')) {
        return addItem();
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

    $$('[data-act]', view).forEach((b) => b.addEventListener('click', async () => {
      const a = b.dataset.act;
      if (a === 'approve') {
        b.disabled = true;
        act('approve', null, r => mailStatus(r.number, r.delivery)).catch((e) => { toast(e.message, 'err'); b.disabled = false; });
      } else if (a === 'discard') {
        openDialog({ title: 'Discard this draft?', body: `<p>${esc(q.number)} for ${esc(q.client.name)} will not be sent. You can reopen it later from Quotes.</p>`, confirm: 'Discard draft', danger: true, onSubmit: () => act('discard', null, 'Draft discarded') });
      } else if (a === 'reopen') {
        act('reopen', null, 'Draft reopened').catch((e) => toast(e.message, 'err'));
      } else if (a === 'accept') {
        openDialog({ title: 'Raise the tax invoice?', body: `<p>This marks ${esc(q.number)} as accepted by ${esc(q.client.name)}, creates the next number in the GST invoice series and emails the invoice to ${esc(q.client.email)}. Invoice numbers cannot be reused, so only do this once the client has confirmed.</p>`, confirm: 'Raise and email invoice', onSubmit: () => act('accept', null, (r) => `Tax invoice ${r.invoiceNumber} raised`) });
      } else if (a === 'resend-invoice') {
        b.disabled = true;
        act('resend-invoice', null, r => mailStatus('Invoice', r.invoiceDelivery)).catch((e) => { toast(e.message, 'err'); b.disabled = false; });
      } else if (a === 'pay') {
        const paymentAttempt = crypto.randomUUID();
        const expectedPaid = q.paidAmount || 0;
        const balance = q.pricing.total - expectedPaid;
        const next = (q.schedule || []).find((m) => m.status === 'due');
        const suggest = next ? next.due : q.paidAmount ? balance : Math.min(balance, Math.round(q.pricing.total * ((q.terms?.milestones?.[0]?.pct ?? 40) / 100)));
        openDialog({
          title: 'Record a payment',
          body: `<p>Pending ${inr(balance)}.${q.status === 'sent' ? ' Recording the advance also raises the tax invoice.' : ''}</p>
            <div class="row2"><label class="f"><span class="lbl">Amount received</span><div class="affix"><input class="in" name="amount" inputmode="numeric" value="${suggest}" required><span>₹</span></div><span class="help">${next ? `Prefilled with the ${esc(next.label.toLowerCase())} amount due` : 'Prefilled with the balance'}</span></label>
            <label class="f"><span class="lbl">Paid by</span><select class="in" name="mode">${MODES.map((m) => `<option>${m}</option>`).join('')}</select></label></div>
            <div class="row2"><label class="f"><span class="lbl">Bank reference <span class="opt">optional</span></span><input class="in mono" name="ref" maxlength="40" placeholder="412345678901" autocomplete="off"><span class="help">Each ID can be used on one invoice only</span></label>
            <label class="f"><span class="lbl">Date received</span><input class="in" type="date" name="date" value="${new Date().toISOString().slice(0, 10)}" max="${new Date().toISOString().slice(0, 10)}"></label></div>`,
          confirm: 'Record payment',
          onSubmit: (fd) => {
            const amount = Number(String(fd.get('amount')).replace(/[,₹\s]/g, ''));
            if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error('Enter the amount received in whole rupees.');
            return act('pay', { amount, paymentAttempt, expectedPaid, ref: fd.get('ref'), mode: fd.get('mode'), date: fd.get('date') }, (r) => (r.status === 'paid' ? 'Fully paid' : `${inr(amount)} recorded`));
          },
        });
      } else if (a === 'qr') {
        b.disabled = true;
        try {
          const { qr } = await api(`/api/quotes/${q.id}/qr`, { method: 'POST', body: { expectedPaid: q.paidAmount || 0 } });
          if (!visibleRecord()) return;
          showQR(qr);
          await refreshPayment(true);
        } catch (error) { toast(error.message, 'err'); }
        finally { b.disabled = false; }
      } else if (a === 'copy') {
        copyForClient(q);
      } else if (a === 'delete') {
        deleteQuotes([q], () => { refreshNav(); location.hash = 'quotes'; });
      }
    }));

    $('[data-extra-credit]', view)?.addEventListener('click', () => {
      const closed = closedUPI();
      openDialog({
        title: 'Record a separate deposit?', confirm: 'Hold for review',
        body: `<p>For ${esc(q.invoiceNumber)} only. Check that this is a different deposit from the original payment. It will not add revenue or send a refund.</p>
          <label class="f">Original UPI request<select class="in" name="requestId" required>
          ${closed.length > 1 ? '<option value="">Select the original QR</option>' : ''}
          ${closed.map(r => `<option value="${esc(r.id)}">${esc(r.ref || r.id)} · ${inr(r.amount)} · ${esc(fmtDate(r.createdAt))}</option>`).join('')}</select></label>
          <label class="f">Extra amount received (₹)<input class="in" type="number" min="0.01" max="10000000000" step="0.01" name="amount" required inputmode="decimal"></label>
          <label class="f">Separate bank statement entry ID<input class="in" name="bankRef" required minlength="4" maxlength="40"></label>
          <label class="check"><input type="checkbox" name="confirmed" required> I verified this additional deposit in the bank statement</label>`,
        onSubmit: (fd, form) => {
          if (!form.reportValidity()) throw new Error('Check the credit and confirm the bank entry.');
          const bankRef = fd.get('bankRef').trim().toUpperCase();
          return act('bank-extra', {
            requestId: fd.get('requestId'), bankRef, amount: fd.get('amount'), confirmed: fd.has('confirmed'),
          }, updated => updated.duplicateCharges.some(c => c.bankRef === bankRef && c.status === 'processed')
            ? 'Return already recorded' : 'Extra credit held for review');
        },
      });
    });
    $$('[data-bank-return]', view).forEach(btn => btn.addEventListener('click', () => {
      const credit = q.duplicateCharges.find(c => c.paymentId === btn.dataset.bankReturn);
      openDialog({
        title: 'Record a completed bank return?', confirm: 'Record return',
        body: `<p class="credit-summary"><b>${bankAmount(credit.amount)}</b> · ${esc(q.invoiceNumber)}<br>Original entry: <bdi class="mono">${esc(credit.bankRef)}</bdi></p>
          <p>This does not move money. Only record a return after your bank confirms the full amount went back to the original payer.</p>
          <label class="f">Return statement reference<input class="in" name="refundId" required minlength="4" maxlength="40"></label>
          <label class="check"><input type="checkbox" required name="confirmed"> I verified the full return in the bank statement</label>`,
        onSubmit: (fd, form) => {
          if (!form.reportValidity()) throw new Error('Confirm the completed return and enter its reference.');
          return act('bank-return', {
            paymentId: credit.paymentId, refundId: fd.get('refundId').trim(), confirmed: fd.has('confirmed'),
          }, 'Return recorded');
        },
      });
    }));
    $('[data-check-paid]', view)?.addEventListener('click', () => {
      const requestId = $('[data-paid-id]', view).value;
      openDialog({
        title: 'Reconcile a completed QR?', confirm: 'Check payments',
        body: '<p>The original stays booked. If verified refunds are enabled, newly confirmed duplicate charges may be refunded under your saved policy.</p>',
        onSubmit: () => act('check-qr', { requestId, settled: true }, 'Provider payments checked'),
      });
    });
    $('[data-check-qr]', view)?.addEventListener('click', async () => {
      const requestId = q.activePayment.id;
      if (q.activePayment.captureReview?.length) {
        openDialog({
          title: 'Match the first payment', confirm: 'Confirm first credit',
          body: `<p>Check ${esc(q.invoiceNumber)} and ${esc(q.activePayment.ref)} with Razorpay. The other captures will stay in review unless independently eligible for a refund.</p>
            <label class="f">First confirmed payment<select class="in" name="winner" required><option value="">Choose from the statement</option>
            ${q.activePayment.captureReview.map(item => `<option>${esc(item)}</option>`).join('')}</select></label>
            <label class="check"><input type="checkbox" name="verified" required> I confirmed the order with the merchant.</label>`,
          onSubmit: (fd, form) => {
            if (!form.reportValidity()) throw new Error('Confirm the first credit before continuing.');
            return act('check-qr', { requestId, winner: fd.get('winner'), statementConfirmed: true }, 'First credit matched');
          },
        });
        return;
      }
      if (q.activePayment.gatewayId) {
        try { await act('check-qr', { requestId }, 'Payment status refreshed'); }
        catch (error) { toast(error.message, 'err'); }
        return;
      }
      openDialog({
        title: 'Check the merchant dashboard', confirm: 'Reconcile attempt',
        body: `<p>Check invoice ${esc(q.invoiceNumber)} and request ${esc(requestId)} in Razorpay.</p>
          <label class="f">QR ID<input class="in" name="gatewayId" placeholder="qr_…"></label>
          <label class="check"><input type="checkbox" name="notIssued"> I confirmed no QR was issued and no payment was received</label>`,
        onSubmit: fd => {
          const gatewayId = fd.get('gatewayId').trim();
          const notIssued = fd.has('notIssued');
          if (!!gatewayId === notIssued) throw new Error('Enter a QR ID or confirm none was issued.');
          return act('check-qr', { requestId, gatewayId, notIssued }, 'Attempt checked');
        },
      });
    });

    $$('[data-verify]', view).forEach((b) => b.addEventListener('click', () => {
      const ok = !!b.dataset.ok;
      const tied = (q.duplicateCharges || []).filter(c => c.requestId === b.dataset.verify && c.awaitingChoice);
      const entry = tied.length ? `<label class="f">First full credit on your statement<select class="in" name="bankRef" required>
          <option value="">Choose the first bank entry</option>
          ${tied.map(c => `<option value="${esc(c.bankRef)}">${esc(c.bankRef)} · ${bankAmount(c.amount)}</option>`).join('')}
        </select></label>` : '<label class="f">Bank statement entry ID<input class="in" name="bankRef" required minlength="4" maxlength="40"></label>';
      openDialog({
        title: ok ? 'Record this payment?' : 'Reject this payment?', danger: !ok, confirm: ok ? 'Record payment' : 'Reject',
        body: ok ? `<p>Confirm only after matching this deposit to the correct customer in your bank.</p>${entry}` : '<p>Wait for expiry first. Only retire the code if your bank shows no deposit and the client has no pending debit.</p>',
        onSubmit: fd => act('verify-claim', { requestId: b.dataset.verify, approve: ok, bankRef: fd.get('bankRef') }, ok ? 'Payment recorded' : 'Marked as not found'),
      });
    }));

    $('[data-intro]', view)?.addEventListener('change', (e) => save({ intro: e.target.value }));
    $('[data-brief]', view)?.addEventListener('click', (e) => {
      const b = e.currentTarget;
      b.disabled = true;
      b.textContent = 'Preparing…';
      act('brief', null, 'Summary ready').catch((ex) => { toast(ex.message, 'err'); b.disabled = false; b.textContent = 'Build checklist'; });
    });
    $('[data-reminder]', view)?.addEventListener('click', async (e) => {
      const b = e.currentTarget;
      b.disabled = true;
      try {
        const expectedPaid = q.paidAmount || 0;
        const d = await api(`/api/quotes/${q.id}/reminder-draft`, { method: 'POST', body: {} });
        openDialog({
          title: 'Payment reminder', confirm: 'Send reminder',
          body: `<p class="muted">Standard reminder. Edit it before sending. It goes to ${esc(q.client.email)} with the next instalment, its due date and a Pay button.</p>
            <label class="f"><span class="lbl">Subject</span><input class="in" name="subject" maxlength="120" value="${esc(d.subject)}" required></label>
            <label class="f"><span class="lbl">Message</span><textarea class="in" name="message" rows="9" maxlength="2000" required>${esc(d.message)}</textarea></label>`,
          onSubmit: (fd) => act('reminder', { expectedPaid, subject: String(fd.get('subject') || ''), message: String(fd.get('message') || '') }, r => mailStatus('Reminder', r.reminders.at(-1)?.delivery)),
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
        q = await api(`/api/quotes/${q.id}`, { method: 'PUT', body: {
          gstMode: f.gstMode.value,
          client: { name: f.name.value.trim(), email: em, company: f.company.value.trim(),
            buyerGstin: f.buyerGstin.value, billingAddress: f.billingAddress.value },
        } });
        editingClient = false; toast('Client saved'); render();
      } catch (ex) { toast(ex.message, 'err'); }
    });
  }

  render();
  const previousQR = recall('openQR');
  if (canManage && previousQR?.quote === q.id) {
    if (q.activePayment?.status === 'open' && q.activePayment.id === previousQR.request) {
      const request = encodeURIComponent(previousQR.request);
      api(`/api/quotes/${q.id}?view=active-qr&request=${request}`)
        .then(({ qr }) => { if (qr && q.activePayment?.id === qr.id) showQR(qr); })
        .catch(() => { if (visibleRecord()) toast('Check the active code before trying again.', 'err'); });
    } else remember('openQR', undefined);
  }
  let elapsed = 0;
  const updates = setInterval(() => {
    if (!visibleRecord()) return clearInterval(updates);
    if (q.activePayment || ++elapsed >= 3) {
      elapsed = 0;
      refreshPayment();
    }
  }, 10000);
  document.addEventListener('visibilitychange', () => {
    if (displayed) $('#dlg .qrpop')?.setAttribute('hidden', '');
    if (!document.hidden) refreshPayment(true);
  }, { signal: lifetime.signal });
  return {
    tick() {
      if (!isDraft(q)) return;
      const c = $('.aside .clock', view);
      if (c) c.outerHTML = clock(q, true);
    },
    dispose() {
      lifetime.abort();
      clearInterval(updates);
      if (displayed && modal.open) modal.close();
    },
  };
}
