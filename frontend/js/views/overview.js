import { api, esc, inr, pct, I, clock, ago, fmtMin, isDraft, STAGE, stageOf } from '../ui.js';

export async function overview(view) {
  const [s, quotes] = await Promise.all([api('/api/stats'), api('/api/quotes')]);
  const open = quotes.filter(isDraft).sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
  const events = quotes.flatMap((q) => (q.events || []).map((e) => ({ ...e, q }))).sort((a, b) => new Date(b.at) - new Date(a.at)).slice(0, 8);
  const dues = quotes.filter((q) => q.invoiceNumber && q.balance > 0).sort((a, b) => (b.toVerify?.length || 0) - (a.toVerify?.length || 0) || new Date(a.acceptedAt) - new Date(b.acceptedAt));
  const today = new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' });
  const sumOf = (st) => inr(quotes.filter((q) => st.includes(q.status)).reduce((a, q) => a + q.pricing.total, 0));

  view.innerHTML = `
    <div class="head"><div><h1>Overview</h1><p>${esc(today)}. Every inquiry should reach the client as a priced quotation within ${s.slaMinutes} minutes.</p></div>
      <a class="primary" href="#new">${I.plus}New quote</a></div>

    <section class="stats" aria-label="Key figures">
      <div class="stat"><span class="k">Sent within ${s.slaMinutes} min</span><span class="v">${s.sent ? pct(s.withinSla, s.sent) + '%' : '—'}</span><span class="d">${s.withinSla} of ${s.sent} sent quotes</span></div>
      <div class="stat"><span class="k">Average time to send</span><span class="v">${esc(fmtMin(s.avgMinutesToSend))}</span><span class="d">From inquiry to client inbox</span></div>
      <div class="stat"><span class="k">Waiting for review</span><span class="v">${s.pending}</span><span class="d${s.atRisk ? ' bad' : ''}">${s.atRisk ? `${s.atRisk} past the 40 min alert` : 'None at risk'}</span></div>
      <div class="stat"><span class="k">Pending payments</span><span class="v">${inr(s.value.pending)}</span><span class="d${s.payments.toVerify ? ' bad' : ''}">${s.payments.toVerify ? `${s.payments.toVerify} to verify` : `${inr(s.value.paid)} received so far`}</span></div>
    </section>

      <section class="card">
        <div class="sec-head"><h2>Needs attention</h2><a href="#review">Open review desk</a></div>
        ${open.length ? `<div class="rows">${open.slice(0, 6).map((q) => `
          <a class="qrow" href="#quote-${esc(q.id)}">${clock(q)}
            <span><span class="qn">${esc(q.client.name)}</span><span class="qm">${esc(q.number)} · <span class="stage ${stageOf(q)}">${STAGE[stageOf(q)]}</span> · ${esc(q.reason || '')}</span></span>
            <span class="qa">${inr(q.pricing.total)}</span></a>`).join('')}</div>`
        : `<div class="empty">${I.check}<b>Nothing waiting</b><span>Every quote has gone out to its client.</span></div>`}
      </section>

    <section class="card" style="margin-top:24px">
      <div class="sec-head"><h2>Payments</h2><a href="#history">Sales history</a></div>
      ${!s.payments.upiSet && s.payments.gateway === 'upi' ? `<div class="notice" style="margin-bottom:12px">Add your UPI ID in <a href="#admin">Admin → Payments</a> so clients can pay invoices by QR.</div>` : ''}
      ${dues.length ? `<div class="rows">${dues.slice(0, 6).map((q) => `
        <a class="qrow" href="#quote-${esc(q.id)}"><span class="tag ${q.toVerify?.length ? 'warnt' : ''}">${q.toVerify?.length ? 'Verify' : 'Pending'}</span>
          <span><span class="qn">${esc(q.client.name)}</span><span class="qm">${esc(q.invoiceNumber)} · ${q.toVerify?.length ? `client reported ${inr(q.toVerify[0].amount)}, Txn ${esc(q.toVerify[0].utr)}` : `${esc((q.schedule || []).find((m) => m.status === 'due')?.label || '')} due · ${inr(q.paidAmount || 0)} of ${inr(q.pricing.total)} received`}</span></span>
          <span class="qa">${inr(q.balance)}</span></a>`).join('')}</div>`
      : `<div class="empty">${I.check}<b>No pending payments</b><span>Accepted invoices that still have money due show up here.</span></div>`}
    </section>

    <section style="margin-top:24px">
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
      ${events.length ? `<div class="feed">${events.map((e) => `<a class="e" href="#quote-${esc(e.q.id)}"><i style="background:${e.type === 'sent' ? 'var(--accent)' : e.type === 'accepted' || e.type === 'paid' ? 'var(--pos)' : e.type === 'held' ? 'var(--warn)' : 'var(--faint)'}"></i><span><b>${esc(e.q.number)}</b> ${esc(e.text)}</span><time datetime="${esc(e.at)}">${esc(ago(e.at))}</time></a>`).join('')}</div>`
      : `<div class="empty"><span>Activity shows up here once quotes start moving.</span></div>`}
    </section>`;
}
