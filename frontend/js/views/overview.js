import { api, esc, inr, usd, pct, I, clock, ago, fmtMin, isDraft, STAGE, stageOf } from '../ui.js';

const LANES = [
  ['catalog', 'Catalog pick', 'Standard items chosen by the team', '#e4e4e7'],
  ['cacheExact', 'Exact cache', 'Same brief seen before', '#c4c4c8'],
  ['cacheSimilar', 'Similar past quote', '82% or closer match', '#a1a1a6'],
  ['rules', 'Keyword rules', 'English and Hinglish keywords', '#71717a'],
  ['ai', 'AI', 'Only when the free lanes are unsure', 'var(--accent)'],
];

export async function overview(view) {
  const [s, quotes] = await Promise.all([api('/api/stats'), api('/api/quotes')]);
  const open = quotes.filter(isDraft).sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
  const laneTotal = LANES.reduce((a, [k]) => a + (s.sources[k] || 0), 0);
  const free = laneTotal - (s.sources.ai || 0);
  const events = quotes.flatMap((q) => (q.events || []).map((e) => ({ ...e, q }))).sort((a, b) => new Date(b.at) - new Date(a.at)).slice(0, 8);
  const today = new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' });
  const sumOf = (st) => inr(quotes.filter((q) => st.includes(q.status)).reduce((a, q) => a + q.pricing.total, 0));

  view.innerHTML = `
    <div class="head"><div><h1>Overview</h1><p>${esc(today)}. Every inquiry should reach the client as a priced quotation within ${s.slaMinutes} minutes.</p></div>
      <a class="primary" href="#new">${I.plus}New quote</a></div>

    <section class="stats" aria-label="Key figures">
      <div class="stat"><span class="k">Sent within ${s.slaMinutes} min</span><span class="v">${s.sent ? pct(s.withinSla, s.sent) + '%' : '—'}</span><span class="d">${s.withinSla} of ${s.sent} sent quotes</span></div>
      <div class="stat"><span class="k">Average time to send</span><span class="v">${esc(fmtMin(s.avgMinutesToSend))}</span><span class="d">From inquiry to client inbox</span></div>
      <div class="stat"><span class="k">Waiting for review</span><span class="v">${s.pending}</span><span class="d${s.atRisk ? ' bad' : ''}">${s.atRisk ? `${s.atRisk} past the 40 min alert` : 'None at risk'}</span></div>
      <div class="stat"><span class="k">Accepted value</span><span class="v">${inr(s.value.accepted)}</span><span class="d">${inr(s.value.paid)} received so far</span></div>
    </section>

    <div class="grid cols-ov">
      <section class="card">
        <div class="sec-head"><div><h2>How quotes were answered</h2><p class="muted" style="margin:2px 0 0;font-size:13px">${laneTotal ? `${pct(free, laneTotal)}% needed no AI at all` : 'No quotes yet'}</p></div></div>
        <div class="stack" role="img" aria-label="Share of quotes by lane">${laneTotal ? LANES.map(([k, , , c]) => (s.sources[k] ? `<i style="width:${(s.sources[k] / laneTotal) * 100}%;background:${c}"></i>` : '')).join('') : ''}</div>
        <div class="legend">${LANES.map(([k, name, sub, c]) => `<div class="r"><span class="sw" style="background:${c}"></span><span class="t">${name}<small>${sub}</small></span><span class="n">${s.sources[k] || 0}</span><span class="p">${pct(s.sources[k] || 0, laneTotal)}%</span></div>`).join('')}</div>
        <div class="cost"><span><b>${usd(s.aiUsage.usd)}</b>AI spend to date</span><span><b>${s.aiUsage.calls}</b>AI calls</span><span><b>${s.cacheEntries}</b>briefs remembered</span><span>${s.aiEnabled ? `AI lane on, ${esc(s.model)}` : 'AI lane off, rules and cache only'}</span></div>
      </section>

      <section class="card">
        <div class="sec-head"><h2>Needs attention</h2><a href="#review">Open review desk</a></div>
        ${open.length ? `<div class="rows">${open.slice(0, 6).map((q) => `
          <a class="qrow" href="#quote-${esc(q.id)}">${clock(q)}
            <span><span class="qn">${esc(q.client.name)}</span><span class="qm">${esc(q.number)} · <span class="stage ${stageOf(q)}">${STAGE[stageOf(q)]}</span> · ${esc(q.reason || '')}</span></span>
            <span class="qa">${inr(q.pricing.total)}</span></a>`).join('')}</div>`
        : `<div class="empty">${I.check}<b>Nothing waiting</b><span>Every quote has gone out to its client.</span></div>`}
      </section>
    </div>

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
