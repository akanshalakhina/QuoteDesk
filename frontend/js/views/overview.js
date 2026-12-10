import { api, esc, inr, pct, I, clock, ago, fmtMin, isDraft, STAGE, stageOf } from '../ui.js';

// Icon and colour for each kind of timeline event in Recent activity.
const EVENT = {
  received: [I.inbox, 'in'], priced: [I.rupee, 'in'], sent: [I.send, 'sent'], accepted: [I.stamp, 'ok'], paid: [I.check, 'ok'],
  held: [I.clock, 'warn'], edited: [I.pencil, 'in'], discarded: [I.trash, 'off'], info: [I.file, 'in'],
};

// First-run checklist for the administrator. It disappears once every step is done.
function setupCard(s, admin) {
  const company = admin?.company || {};
  const steps = [
    [!!company.name && company.name !== 'Quote Desk', 'Add your business details', 'Name, GSTIN and address appear on every quotation and tax invoice.', '#admin-business', 'Open business details'],
    [s.payments.upiSet, 'Set the UPI ID that receives payments', 'Each invoice gets its own payment QR for this UPI ID.', '#admin', 'Set UPI ID'],
    [s.email === 'resend', 'Connect email sending', 'Add the email service key in the hosting settings so quotations reach clients.', null, null],
    [s.total > 0, 'Create your first quotation', 'Paste a client message or pick services from the catalogue.', '#new', 'New quote'],
  ];
  const left = steps.filter(([done]) => !done).length;
  if (!left) return '';
  return `<section class="card setup-card" aria-label="Finish setting up">
    <div class="sec-head"><div><h2>Finish setting up</h2><p class="muted">${steps.length - left} of ${steps.length} done</p></div>
      <div class="setup-bar" aria-hidden="true"><i style="width:${pct(steps.length - left, steps.length)}%"></i></div></div>
    <ol class="setup-steps">${steps.map(([done, title, hint, href, label]) => `<li class="${done ? 'done' : ''}">
      <span class="dot" aria-hidden="true">${done ? I.check : ''}</span>
      <span><b>${title}</b><small>${hint}</small></span>
      ${done ? '<span class="tag payment">Done</span>' : href ? `<a class="btn sm" href="${href}">${label}</a>` : '<span class="tag">In hosting settings</span>'}</li>`).join('')}</ol>
  </section>`;
}

export async function overview(view, { canManage }) {
  const [s, quotes, admin] = await Promise.all([
    api('/api/stats'), api('/api/quotes'),
    canManage ? api('/api/admin/settings').catch(() => null) : Promise.resolve(null),
  ]);
  const open = quotes.filter(isDraft).sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
  const events = quotes.flatMap((q) => (q.events || []).map((e) => ({ ...e, q }))).sort((a, b) => new Date(b.at) - new Date(a.at)).slice(0, 8);
  const dues = quotes.filter((q) => q.invoiceNumber && q.balance > 0).sort((a, b) => (b.toVerify?.length || 0) - (a.toVerify?.length || 0) || new Date(a.acceptedAt) - new Date(b.acceptedAt));
  const today = new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' });
  const sumOf = (st) => inr(quotes.filter((q) => st.includes(q.status)).reduce((a, q) => a + q.pricing.total, 0));

  view.innerHTML = `
    <div class="head desk-head"><div><span class="eyebrow">Billing workspace</span><h1>Overview</h1><p>${esc(today)}</p></div></div>

    ${canManage ? setupCard(s, admin) : ''}

    <section class="stats finance-metrics" aria-label="Business totals">
      <div class="stat"><span class="k">Quoted</span><span class="v">${inr(s.value.quoted)}</span><span class="d">Active quotations</span></div>
      <div class="stat"><span class="k">Invoiced</span><span class="v">${inr(s.value.accepted)}</span><span class="d">Accepted by clients</span></div>
      <div class="stat"><span class="k">Received</span><span class="v">${inr(s.value.paid)}</span><span class="d">Paid so far</span></div>
      <div class="stat"><span class="k">Pending</span><span class="v">${inr(s.value.pending)}</span><span class="d">${s.payments.pendingInvoices} invoice${s.payments.pendingInvoices === 1 ? '' : 's'} with money due</span></div>
    </section>
    <ul class="health" aria-label="Quotation performance">
      <li><b>${s.sent ? pct(s.withinSla, s.sent) + '%' : '—'}</b> sent within ${s.slaMinutes} min</li>
      <li><b>${esc(fmtMin(s.avgMinutesToSend))}</b> average time to send</li>
      <li class="${s.atRisk ? 'bad' : ''}"><b>${s.pending}</b> waiting for review${s.atRisk ? `, ${s.atRisk} past the alert` : ''}</li>
      <li class="${s.payments.toVerify ? 'warn' : ''}"><b>${s.payments.toVerify}</b> payment${s.payments.toVerify === 1 ? '' : 's'} to verify</li>
    </ul>

    <div class="work-queues">
      <section class="card queue-card">
        <div class="sec-head"><h2>Needs review</h2><a href="#review">Open review desk</a></div>
        ${open.length ? `<div class="rows">${open.slice(0, 6).map((q) => `
          <a class="qrow" href="#quote-${esc(q.id)}">${clock(q)}
            <span><span class="qn">${esc(q.client.name)}</span><span class="qm">${esc(q.number)} · <span class="stage ${stageOf(q)}">${STAGE[stageOf(q)]}</span> · ${esc(q.reason || '')}</span></span>
            <span class="qa">${inr(q.pricing.total)}</span></a>`).join('')}</div>`
        : `<div class="empty">${I.check}<b>Nothing waiting</b><span>Every quote has gone out to its client.</span></div>`}
      </section>

      <section class="card queue-card">
        <div class="sec-head"><h2>Outstanding invoices</h2><a href="#history">Sales history</a></div>
        ${dues.length ? `<div class="rows">${dues.slice(0, 6).map((q) => `
          <a class="qrow" href="#quote-${esc(q.id)}"><span class="tag ${q.toVerify?.length ? 'act' : 'pend'}">${q.toVerify?.length ? 'To verify' : 'Pending'}</span>
            <span><span class="qn">${esc(q.client.name)}</span><span class="qm">${esc(q.invoiceNumber)} · ${q.toVerify?.length ? `client reported ${inr(q.toVerify[0].amount)}, Txn ${esc(q.toVerify[0].utr)}` : `${esc((q.schedule || []).find((m) => m.status === 'due')?.label || '')} due · ${inr(q.paidAmount || 0)} of ${inr(q.pricing.total)} received`}</span></span>
            <span class="qa">${inr(q.balance)}</span></a>`).join('')}</div>`
        : `<div class="empty">${I.check}<b>No pending payments</b><span>Accepted invoices that still have money due show up here.</span></div>`}
      </section>
    </div>

    <section class="pipeline-panel" style="margin-top:24px">
      <div class="sec-head"><h2>From quote to payment</h2><a href="#quotes">All quotes</a></div>
      <div class="funnel">
        <a href="#quotes-drafts"><span class="k">Drafts</span><span class="v">${s.byStatus.needs_review + s.byStatus.ready}</span><span class="s">${sumOf(['needs_review', 'ready'])}</span></a>
        <a href="#quotes-sent"><span class="k">Sent, awaiting client</span><span class="v">${s.byStatus.sent}</span><span class="s">${sumOf(['sent'])}</span></a>
        <a href="#quotes-accepted"><span class="k">Accepted, invoice raised</span><span class="v">${s.byStatus.accepted}</span><span class="s">${sumOf(['accepted'])}</span></a>
        <a href="#quotes-paid"><span class="k">Fully paid</span><span class="v">${s.byStatus.paid}</span><span class="s">${sumOf(['paid'])}</span></a>
      </div>
    </section>

    <section class="card" style="margin-top:24px">
      <div class="sec-head"><h2>Recent activity</h2></div>
      ${events.length ? `<div class="feed">${events.map((e) => {
        const [icon, tone] = EVENT[e.type] || EVENT.info;
        return `<a class="e" href="#quote-${esc(e.q.id)}"><span class="ev ${tone}" aria-hidden="true">${icon}</span>
          <span><b>${esc(e.q.client.name)}</b> <span class="muted">· ${esc(e.q.invoiceNumber || e.q.number)}</span><small>${esc(e.text)}</small></span>
          <time datetime="${esc(e.at)}">${esc(ago(e.at))}</time></a>`;
      }).join('')}</div>`
      : `<div class="empty"><span>Activity shows up here once quotes start moving.</span></div>`}
    </section>`;
}
