// Printable HTML, PDF downloads and Resend mail use the saved document and receipts.
const db = require('./db');
const outbox = require('./outbox');
const payments = require('./payments');
const { dueDate } = require('./reminders');
const working = require('./provisional');

// Wording built from the quote's own billing terms (Admin → Payments), never hard-coded.
const lower = (s) => String(s || '').replace(/^./, (m) => m.toLowerCase());
const termsLine = (q) => payments.termsOf(q).milestones.map((m) => `${m.pct}% ${lower(m.label)}`).join(', ');
const firstDue = (q) => payments.schedule(q).find(m => m.amount > 0) || payments.schedule(q)[0];
const kickoffText = (q) => {
  const n = payments.termsOf(q).kickoffDays ?? 1;
  const first = lower(firstDue(q).label);
  return n === 0 ? `On the day the ${first} is received` : `Within ${n} working day${n === 1 ? '' : 's'} of the ${first}`;
};

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const inr = (n) => '₹' + Number(n).toLocaleString('en-IN', {
  minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2,
});
const fmtDate = d => new Date(d).toLocaleDateString('en-IN', {
  timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric',
});
const { noLinks } = require('./safetext');
const plain = (s) => esc(noLinks(s));

const env = (k) => (process.env[k] || '').trim();
// Business details: what the admin saved in Admin -> Business details, else the COMPANY_* env vars
const ENV_COMPANY = { name: env('COMPANY_NAME') || 'Quote Desk', gstin: env('COMPANY_GSTIN'), email: env('COMPANY_EMAIL'), phone: env('COMPANY_PHONE'), address: env('COMPANY_ADDRESS') };
// Derive the company from this request's selected business. A process-global
// mutable company would mix branding between concurrent mail and PDF renders.
function company() {
  const saved = db.companySettings() || {};
  const defaults = db.isPrimary() ? ENV_COMPANY : { name: 'QuoteDesk' };
  return Object.fromEntries(Object.keys(ENV_COMPANY).map(key =>
    [key, (saved[key] || '').trim() || defaults[key] || '']));
}
// Clients see the business they deal with, so emails and client pages carry its initial, not the QuoteDesk logo.
const initial = () => (Array.from(String(company().name || '').trim())[0] || 'Q').toUpperCase();
const companyLines = (seller = company()) => [seller.address, seller.gstin && `GSTIN ${seller.gstin}`, seller.email, seller.phone].filter(Boolean);

function taxes(p, invoice) {
  if (p.gstLines?.length) return p.gstLines;
  // Retain the exact tax split printed on pre-upgrade invoices.
  if (!invoice) return [{ label: `GST @ ${p.gstPercent || 0}%`, amount: p.gst || 0 }];
  const half = Math.round(p.gst / 2);
  return [{ label: `CGST @ ${p.gstPercent / 2}%`, amount: half },
    { label: `SGST @ ${p.gstPercent / 2}%`, amount: p.gst - half }];
}

function paymentTerm(q, milestone) {
  const date = q.invoiceNumber && dueDate(q, milestone);
  return date ? `Due ${fmtDate(date)}` : milestone.when || '';
}

function paymentNotice(q) {
  const active = payments.unresolved(payments.displaySnapshot(q));
  if (!active) return '';
  return active.status === 'open' ? 'A payment request is open. Check its status before paying.' :
    'Payment awaiting verification. Do not pay again until the deposit has been checked.';
}

// Only customer-facing fields go into the download. No account, document
// tokens, internal notes, QR payloads or private transaction references.
function documentData(q) {
  const p = q.pricing, c = q.client, seller = q.issuer || company();
  const isTax = !!q.invoiceNumber;
  const title = isTax ? 'Tax invoice' : q.provisional ? `Working estimate · v${q.provisional.revision}` : 'Quotation';
  const issued = fmtDate(isTax ? q.acceptedAt : q.createdAt);
  const reference = isTax ? `Against quotation ${q.number}` : `Valid till ${fmtDate(Date.parse(q.createdAt) + 15 * 864e5)}`;
  const paid = q.paidAmount || 0;
  const balance = Math.max(0, payments.balanceOf(q));
  const costs = [
    p.contingency && ['Contingency buffer', p.contingency],
    p.rush && ['Rush delivery surcharge', p.rush],
    p.discount && [p.discountLabel || 'Returning client discount', -p.discount],
    ['Subtotal', p.subtotal ?? p.total],
    ...taxes(p, isTax).map(row => [row.label, row.amount]),
  ].filter(Boolean);
  const totalLabel = isTax ? 'Invoice total' : q.provisional ? 'Estimated total' : 'Quotation total';
  const milestones = payments.schedule(q).map(m => ({ ...m, term: paymentTerm(q, m) }));
  const note = isTax ? paymentNotice(q) : q.provisional ? working.notice : 'This quotation becomes a tax invoice on acceptance.';
  return {
    title, number: q.invoiceNumber || q.number, issued, reference, isTax, note,
    seller: [seller.name, ...companyLines(seller)],
    buyer: [c.name, c.company, c.buyerGstin && `GSTIN: ${c.buyerGstin}`, c.billingAddress, c.email].filter(Boolean),
    summary: q.extraction?.summary || '',
    items: p.lines.map(line => ({
      name: line.description, note: line.scopeNote || '', hours: String(line.hours || 0), amount: line.amount,
      quantity: line.overhead ? '' : `${line.qty} ${line.unit || ''}`.trim(),
      unitPrice: line.fixed || line.custom ? line.rate : null,
    })),
    costs, totalLabel, total: p.total, paid, balance, milestones,
    effort: `Estimated effort ${p.totalHours || 0} hours · delivery in about ${p.timelineWeeks || 1} week(s) · complexity: ${p.complexity || 'standard'}.`,
  };
}

function render(q, links = {}, nonce = '') {
  const d = documentData(q);
  const rows = d.items.map(line => `<tr><td>${esc(line.name)}${line.note ? `<br><small class=muted>${esc(line.note)}</small>` : ''}</td>
    <td class=n>${esc(line.quantity)}${line.unitPrice != null ? `<br><small class=muted>@ ${inr(line.unitPrice)}</small>` : ''}</td>
    <td class=n>${esc(line.hours)}</td><td class=n>${inr(line.amount)}</td></tr>`).join('');
  const extra = d.costs.map(([label, value]) => `<tr><td colspan=3>${esc(label)}</td>
    <td class=n>${value < 0 ? '−' : ''}${inr(Math.abs(value))}</td></tr>`).join('');
  const payRows = d.isTax ? `<tr><td colspan=3>Received</td><td class=n>${inr(d.paid)}</td></tr>
    <tr class=tot><td colspan=3>Balance due</td><td class=n>${inr(d.balance)}</td></tr>` : '';
  const schedule = d.milestones.map(m => `<tr><td>${esc(m.label)} · ${m.pct}%<br><small class=muted>${esc(m.term)}</small></td>
    <td class=n>${inr(m.amount)}</td>${d.isTax ? `<td class=n>${inr(m.paid)}</td><td class=n>${inr(m.due)}</td>` : ''}</tr>`).join('');
  return `<!DOCTYPE html><html lang=en><head><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>${esc(d.number)}</title>
<link rel=stylesheet href="/doc.css"></head><body>
<div class=top><div><h1>${esc(d.title)}</h1><div class=muted>${esc(d.number)} · ${d.issued} · ${esc(d.reference)}</div></div>
<div><b>${esc(d.seller[0])}</b><br><span class=muted>${d.seller.slice(1).map(esc).join('<br>')}</span></div></div>
<div class=actions><a class=paylink href="?format=pdf" download>Download PDF</a><button id=print>Print or save as PDF</button>
${d.isTax && links.pay && d.balance > 0 ? `<a href="${esc(links.pay)}">${d.note ? 'Check payment status' : 'Pay online by UPI'}</a>` : ''}</div>
<p><b>Bill to:</b> ${d.buyer.map(esc).join('<br>')}</p>
${d.summary ? `<p class=muted>${esc(d.summary)}</p>` : ''}
<div class=scroll><table><thead><tr><th>Item</th><th class=n>Qty</th><th class=n>Hours</th><th class=n>Amount</th></tr></thead><tbody>${rows}${extra}
<tr class=tot><td colspan=3>${esc(d.totalLabel)}</td><td class=n>${inr(d.total)}</td></tr>${payRows}</tbody></table></div>
<p class=muted>${esc(d.effort)}<br>Payment terms: ${esc(termsLine(q))}.</p>
${d.note ? `<p class=note>${esc(d.note)}</p>` : ''}
<div class=scroll><table><thead><tr><th>Milestone</th><th class=n>Amount</th>${d.isTax ? '<th class=n>Received</th><th class=n>Pending</th>' : ''}</tr></thead><tbody>${schedule}</tbody></table></div>
${q.payments?.length ? `<div class=scroll><table><thead><tr><th>Payment received</th><th>Mode</th><th class=n>Amount</th></tr></thead><tbody>${q.payments.map(x => `<tr><td>${fmtDate(x.at)}</td><td>${esc(x.mode || '')}</td><td class=n>${inr(x.amount)}</td></tr>`).join('')}</tbody></table></div>` : ''}
<script nonce="${esc(nonce)}">document.getElementById('print').onclick = () => print(); if (location.search) history.replaceState(null, '', location.pathname);</script></body></html>`;
}

// Rendering is part of the business transaction. The exact message is
// dispatched from the durable outbox only after the transaction commits.
function deliver(q, kind, subject, html) {
  const from = (process.env.EMAIL_FROM || '').trim() || `${company().name.replace(/[<>"]/g, '')} <onboarding@resend.dev>`;
  return outbox.enqueue(q, kind, {
    from, to: [q.client.email], subject, html, ...(company().email ? { reply_to: company().email } : {}),
  });
}

// ---- Email templates: table layout + inline styles so they render the same in Gmail, Outlook and phones ----
const BLUE = '#1d4ed8', INK = '#171717', MUTE = '#6b7280', LINE = '#e5e7eb', SOFT = '#f8fafc';

// Client-facing wording for each rate-card item
const ABOUT = {
  web_pages: 'Custom design and build for every page, mobile friendly',
  auth: 'Sign up, login, password reset and user roles',
  admin_dashboard: 'Back office to manage users, content and data',
  payments: 'Secure online payments (Razorpay, Stripe or similar)',
  ecommerce: 'Product listings, cart, checkout and order tracking',
  mobile_app: 'App built and published to the store',
  crm: 'Capture, track and follow up on enquiries and leads',
  ai_chatbot: 'AI assistant that answers from your business information',
  integration: 'Connection to an outside service through its API',
  reports: 'Dashboards and downloadable reports',
  notifications: 'Automatic email, SMS or WhatsApp alerts',
  multilang: 'Content in more than one language',
  deployment: 'Server, domain, SSL certificate and go-live',
  maintenance: 'Bug fixes, updates and support every month',
};
const SHORT = {
  web_pages: (n) => `${n}-page website`, auth: () => 'user login', admin_dashboard: () => 'an admin dashboard',
  payments: () => 'online payments', ecommerce: () => 'an online store', mobile_app: (n) => `a mobile app (${n} platform${n > 1 ? 's' : ''})`,
  crm: () => 'lead management', ai_chatbot: () => 'an AI chatbot', integration: () => 'API integrations', reports: () => 'reports',
  notifications: () => 'notifications', multilang: () => 'multi-language support', deployment: () => 'hosting setup',
  maintenance: (n) => `${n} month${n > 1 ? 's' : ''} of support`,
};

// One line that says what this quote is for, built from what the client asked
function headline(q) {
  if (q.extraction.summary) return noLinks(q.extraction.summary);
  const parts = q.pricing.lines.filter((l) => !l.overhead).map((l) => (SHORT[l.id] ? SHORT[l.id](l.qty) : l.description.toLowerCase()));
  if (!parts.length) return 'your project';
  const [first, ...rest] = parts;
  const txt = rest.length ? `${first} with ${rest.length > 1 ? rest.slice(0, -1).join(', ') + ' and ' + rest[rest.length - 1] : rest[0]}` : first;
  return txt.charAt(0).toUpperCase() + txt.slice(1);
}

const btn = (href, label, primary) => `<a href="${esc(href)}" style="display:inline-block;padding:13px 24px;border-radius:8px;text-decoration:none;font-weight:700;font-size:15px;${primary ? `background:${BLUE};color:#ffffff;border:1px solid ${BLUE}` : `background:#ffffff;color:${INK};border:1px solid #d1d5db`}">${esc(label)}</a>`;
const label = (t) => `<div style="font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:${MUTE};margin:0 0 8px">${t}</div>`;
const section = (title, inner) => `<tr><td style="padding:24px 32px 0">${label(title)}${inner}</td></tr>`;

// Three facts side by side (stack on narrow phones because each cell keeps its own width)
const facts = (cells) => `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;background:${SOFT};border:1px solid ${LINE};border-radius:10px"><tr>${cells.map(([k, v], i) =>
  `<td valign="top" style="padding:14px 16px;${i ? `border-left:1px solid ${LINE};` : ''}width:${Math.floor(100 / cells.length)}%"><div style="font-size:12px;color:${MUTE};margin-bottom:4px">${k}</div><div style="font-size:15px;font-weight:700;color:${INK}">${v}</div></td>`).join('')}</tr></table>`;

function scopeTable(q, { tax } = {}) {
  const p = q.pricing;
  const td = `padding:12px 0;border-bottom:1px solid ${LINE};font-size:14px;vertical-align:top`;
  const num = `${td};text-align:right;white-space:nowrap`;
  const main = p.lines.filter((l) => !l.overhead);
  // Project management, QA and the risk buffer are one line for the client: they belong to every project
  const support = p.lines.filter((l) => l.overhead).reduce((a, l) => a + l.amount, 0) + p.contingency;
  const rows = main.map((l) => `<tr><td style="${td}"><div style="font-weight:600;color:${INK}">${esc(l.description)}</div>${(l.scopeNote || ABOUT[l.id]) ? `<div style="font-size:13px;color:${MUTE};margin-top:2px">${esc(l.scopeNote || ABOUT[l.id])}</div>` : ''}</td>
<td style="${num};color:${MUTE};padding-left:12px">${esc(l.qty)} ${esc(l.unit)}${l.qty > 1 ? 's' : ''}</td><td style="${num};padding-left:12px">${inr(l.amount)}</td></tr>`).join('');
  const supportRow = support ? `<tr><td style="${td}"><div style="font-weight:600;color:${INK}">Project management, testing &amp; quality</div><div style="font-size:13px;color:${MUTE};margin-top:2px">Planning, weekly updates, QA on every feature and a buffer for small changes</div></td><td style="${num};color:${MUTE};padding-left:12px">Included</td><td style="${num};padding-left:12px">${inr(support)}</td></tr>` : '';
  const adj = [p.rush ? ['Priority delivery', p.rush] : null, p.discount ? [esc(p.discountLabel || 'Returning client discount'), -p.discount] : null].filter(Boolean)
    .map(([k, v]) => `<tr><td colspan="2" style="${td}">${k}</td><td style="${num}">${v < 0 ? '−' + inr(-v) : inr(v)}</td></tr>`).join('');
  const gst = taxes(p, tax).map(line => `<tr><td colspan="2" style="padding:6px 0;font-size:14px;color:${MUTE}">${esc(line.label)}</td><td style="padding:6px 0;font-size:14px;text-align:right">${inr(line.amount)}</td></tr>`).join('');
  return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse">
<tr><td style="padding:0 0 8px;font-size:12px;color:${MUTE};border-bottom:1px solid ${INK}">Item</td><td style="padding:0 0 8px 12px;font-size:12px;color:${MUTE};text-align:right;border-bottom:1px solid ${INK}">Qty</td><td style="padding:0 0 8px 12px;font-size:12px;color:${MUTE};text-align:right;border-bottom:1px solid ${INK}">Amount</td></tr>
${rows}${supportRow}${adj}
<tr><td colspan="2" style="padding:14px 0 6px;font-size:14px;color:${MUTE}">Subtotal</td><td style="padding:14px 0 6px;font-size:14px;text-align:right">${inr(p.subtotal)}</td></tr>
${gst}
<tr><td colspan="3" style="padding:10px 0 0"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#eff6ff;border-radius:8px"><tr>
<td style="padding:14px 16px;font-size:15px;font-weight:700;color:${INK}">${tax ? 'Invoice total' : q.provisional ? 'Estimated total' : 'Quotation total'} <span style="font-weight:400;color:${MUTE};font-size:13px">incl. GST</span></td>
<td style="padding:14px 16px;font-size:20px;font-weight:700;color:${BLUE};text-align:right;white-space:nowrap">${inr(p.total)}</td></tr></table></td></tr></table>`;
}

function paySchedule(q) {
  const row = (k, when, v, hi) => `<tr><td style="padding:10px 0;border-bottom:1px solid ${LINE};font-size:14px"><b style="color:${hi ? BLUE : INK}">${k}</b> <span style="color:${MUTE}">· ${when}</span></td><td style="padding:10px 0;border-bottom:1px solid ${LINE};font-size:14px;text-align:right;white-space:nowrap;font-weight:${hi ? 700 : 400};color:${hi ? BLUE : INK}">${inr(v)}</td></tr>`;
  return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse">
${payments.schedule(q).map(m => {
  const label = q.invoiceNumber && m.status === 'paid' ? 'Paid' : paymentTerm(q, m);
  const remaining = m.paid && m.due ? ` · ${inr(m.due)} pending` : '';
  return row(`${esc(m.pct)}% ${esc(lower(m.label))}`, esc(label + remaining) || '&nbsp;', m.amount,
    q.invoiceNumber && m.status === 'due');
}).join('')}</table>`;
}

const steps = (items) => `<table role="presentation" width="100%" cellspacing="0" cellpadding="0">${items.map((t, i) =>
  `<tr><td valign="top" style="padding:0 12px 10px 0;width:26px"><div style="width:24px;height:24px;line-height:24px;border-radius:12px;background:#eff6ff;color:${BLUE};font-size:12px;font-weight:700;text-align:center">${i + 1}</div></td><td style="padding:2px 0 10px;font-size:14px;color:${INK};line-height:1.5">${t}</td></tr>`).join('')}</table>`;

function wrap({ kind, number, preheader, body }) {
  const contact = companyLines();
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"></head>
<body style="margin:0;padding:0;background:#f3f4f6;font-family:Arial,Helvetica,sans-serif;color:${INK}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(preheader)}</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f3f4f6"><tr><td align="center" style="padding:28px 12px">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:620px;background:#ffffff;border-radius:14px;border:1px solid ${LINE};overflow:hidden">
<tr><td style="background:${INK};padding:22px 32px"><table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr>
<td style="font-size:18px;font-weight:700;color:#ffffff"><span style="display:inline-block;width:30px;height:30px;line-height:30px;border-radius:8px;background:#2563eb;color:#ffffff;text-align:center;font-size:16px;font-weight:700;margin-right:10px;vertical-align:middle">${esc(initial())}</span><span style="vertical-align:middle">${esc(company().name)}</span></td>
<td style="text-align:right;font-size:12px;color:#d1d5db;letter-spacing:.06em;text-transform:uppercase">${kind}<div style="font-size:14px;color:#ffffff;letter-spacing:0;text-transform:none;font-weight:700;margin-top:2px">${esc(number)}</div></td>
</tr></table></td></tr>
${body}
<tr><td style="padding:28px 32px;border-top:1px solid ${LINE};margin-top:28px;background:${SOFT}">
<div style="font-size:13px;font-weight:700;color:${INK}">${esc(company().name)}</div>
${contact.length ? `<div style="font-size:12px;color:${MUTE};line-height:1.6;margin-top:4px">${contact.map(esc).join(' · ')}</div>` : ''}
<div style="font-size:12px;color:${MUTE};margin-top:8px">Questions? Just reply to this email.</div>
</td></tr></table></td></tr></table></body></html>`;
}

function quoteEmail(q, links) {
  const p = q.pricing, c = q.client;
  const valid = fmtDate(new Date(q.createdAt).getTime() + 15 * 864e5);
  const ask = String(q.text || '').trim();
  const body = `
<tr><td style="padding:28px 32px 0">
<p style="font-size:15px;margin:0 0 6px">Hi ${plain(c.name.split(' ')[0] || c.name)},</p>
<p style="font-size:15px;line-height:1.6;margin:0;color:#374151">${q.extraction?.intro ? `${plain(q.extraction.intro)} Here is our quotation for` : 'Thank you for reaching out. Based on your requirement, here is our quotation for'} <b style="color:${INK}">${esc(headline(q))}</b>.</p>
</td></tr>
<tr><td style="padding:20px 32px 0">${facts([['Total incl. GST', inr(p.total)], ['Delivery', `~${esc(p.timelineWeeks)} week${p.timelineWeeks > 1 ? 's' : ''}`], ['Valid till', valid]])}</td></tr>
${section('Prepared for', `<div style="font-size:14px;line-height:1.6"><b>${plain(c.name)}</b>${c.company ? `<br>${plain(c.company)}` : ''}<br><span style="color:${MUTE}">${esc(c.email)}</span></div>`)}
${ask ? section('Your requirement', `<div style="border-left:3px solid ${BLUE};background:${SOFT};padding:12px 16px;font-size:14px;line-height:1.6;color:#374151;font-style:italic">“${plain(ask.length > 600 ? ask.slice(0, 600) + '…' : ask)}”</div>`) : ''}
${section('Scope and price', scopeTable(q))}
${section('Payment schedule', paySchedule(q))}
${q.provisional ? section('Confirm your scope', working.notice) : section('What happens next', steps(['Check the scope and price above.', 'Press <b>Accept quotation</b> below.', 'Your GST tax invoice is created and we schedule the kick-off call.']))}
<tr><td style="padding:24px 32px 32px">${btn(links.accept, q.provisional ? 'Confirm scope' : 'Accept quotation', true)}&nbsp;&nbsp;${btn(links.view, 'View full quotation')}
<div style="font-size:12px;color:${MUTE};margin-top:14px;line-height:1.5">Need a change in scope? Reply to this email and we will send a revised quotation. Prices are valid till ${valid}.</div></td></tr>`;
  return wrap({ kind: q.provisional ? 'Working estimate' : 'Quotation', number: q.number, preheader: `${headline(q)}: ${inr(p.total)} incl. GST, delivery in about ${esc(p.timelineWeeks)} week(s).`, body });
}

function invoiceEmail(q, links) {
  const p = q.pricing, c = q.client, due = payments.nextDue(q), seller = q.issuer || company();
  const hold = paymentNotice(q);
  const next = hold || (due ? `Next instalment: ${due.label} · ${inr(due.due)}${paymentTerm(q, due) ? ` · ${paymentTerm(q, due)}` : ''}.` : 'Your balance is clear.');
  const buyer = [c.company, c.buyerGstin && `GSTIN: ${c.buyerGstin}`, c.billingAddress, c.email].filter(Boolean);
  const body = `
<tr><td style="padding:28px 32px 0">
<p style="font-size:15px;margin:0 0 6px">Hi ${plain(c.name.split(' ')[0] || c.name)},</p>
<p style="font-size:15px;line-height:1.6;margin:0;color:#374151">Thank you for accepting quotation ${esc(q.number)} for <b style="color:${INK}">${esc(headline(q))}</b>. Your tax invoice is below. ${esc(next)}</p>
</td></tr>
<tr><td style="padding:20px 32px 0">${facts([['Invoice total', inr(p.total)], ['Received', inr(q.paidAmount || 0)], ['Balance', inr(payments.balanceOf(q))]])}</td></tr>
<tr><td style="padding:24px 32px 0"><table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr>
<td valign="top" style="width:50%;padding-right:12px">${label('Billed to')}<div style="font-size:14px;line-height:1.6"><b>${plain(c.name)}</b><br>${buyer.map(esc).join('<br>')}</div></td>
<td valign="top" style="width:50%">${label('Billed by')}<div style="font-size:14px;line-height:1.6"><b>${esc(seller.name)}</b><br>${companyLines(seller).map(esc).join('<br>')}</div></td>
</tr></table></td></tr>
${section(`Invoice details · ${fmtDate(q.acceptedAt)}`, scopeTable(q, { tax: true }))}
${section('Payment schedule', paySchedule(q))}
<tr><td style="padding:24px 32px 32px">${links.pay && due && !hold ? `${btn(links.pay, `Pay ${inr(due.due)} ${esc(lower(due.label))} by UPI`, true)}&nbsp;&nbsp;${btn(links.view, 'View or download invoice')}
<div style="font-size:12px;color:${MUTE};margin-top:14px;line-height:1.5">The payment page shows your current balance and a timed QR. If you have already paid, check its status instead of paying twice.</div>` : btn(links.view, 'View or download invoice', true)}
<div style="font-size:12px;color:${MUTE};margin-top:14px;line-height:1.5">Keep this email for your records. Open the invoice to see the latest balance.</div></td></tr>`;
  return wrap({ kind: 'Tax invoice', number: q.invoiceNumber, preheader: `Tax invoice ${q.invoiceNumber}: ${inr(p.total)}. ${next}`, body });
}

const sendQuoteEmail = (q, links) => deliver(q, 'quote',
  `${q.provisional ? `Working estimate v${q.provisional.revision}` : 'Your quotation'} for ${headline(q).replace(/^./, m => m.toLowerCase())} · ${q.number}`, quoteEmail(q, links));
// Payment reminder: the admin approved (and may have edited) the wording before it is sent.
function reminderEmail(q, links, { message, due }) {
  const first = q.client.name.split(' ')[0] || q.client.name;
  const paragraphs = String(message).split(/\n{2,}/).map((t) => `<p style="font-size:15px;line-height:1.6;margin:0 0 12px;color:#374151">${esc(t).replace(/\n/g, '<br>')}</p>`).join('');
  const body = `
<tr><td style="padding:28px 32px 0"><p style="font-size:15px;margin:0 0 10px">Hi ${plain(first)},</p>${paragraphs}</td></tr>
<tr><td style="padding:12px 32px 0">${facts([['Invoice', esc(q.invoiceNumber)], [`${esc(due.label)}${paymentTerm(q, due) ? ` · ${esc(paymentTerm(q, due))}` : ''}`, inr(due.due)], ['Balance', inr(payments.balanceOf(q))]])}</td></tr>
<tr><td style="padding:24px 32px 32px">${links.pay ? `${btn(links.pay, `Pay ${inr(due.due)} by UPI`, true)}&nbsp;&nbsp;` : ''}${btn(links.view, 'View invoice')}</td></tr>`;
  const term = paymentTerm(q, due);
  return wrap({ kind: 'Payment reminder', number: q.invoiceNumber, preheader: `${due.label}: ${inr(due.due)}${term ? ` · ${term}` : ''} · ${q.invoiceNumber}`, body });
}
const sendReminderEmail = (q, links, opts) => deliver(q, 'reminder', opts.subject, reminderEmail(q, links, opts));
const sendInvoiceEmail = (q, links) => deliver(q, 'invoice',
  `Tax invoice ${q.invoiceNumber} · ${inr(q.pricing.total)} · ${company().name}`, invoiceEmail(q, links));

// Pages the client sees after clicking a link in the email
const clientPage = (title, inner, privateNonce = '', branded = true) => `<!DOCTYPE html><html lang="en"><head><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<link rel=stylesheet href="/client.css"></head><body><div class=top><b class=badge aria-hidden=true>${branded ? esc(initial()) : 'Q'}</b>${branded ? esc(company().name) : 'QuoteDesk'}<span>${esc(title)}</span></div><main>${inner}
<p class="note center">${branded ? esc([company().name, ...companyLines()].join(' · ')) : ''}</p></main>${privateNonce ? `<script nonce="${esc(privateNonce)}">if (location.search) history.replaceState(null, '', location.pathname);</script>` : ''}</body></html>`;

const compactItems = (q, totalLabel) => {
  const p = q.pricing;
  const main = p.lines.filter((l) => !l.overhead);
  const support = p.lines.filter((l) => l.overhead).reduce((a, l) => a + l.amount, 0) + p.contingency;
  return `<ul class=items>${main.map((l) => `<li><span>${esc(l.description)} <span class=muted>× ${esc(l.qty)}</span></span><span>${inr(l.amount)}</span></li>`).join('')}
${support ? `<li><span>Project management, testing &amp; quality</span><span>${inr(support)}</span></li>` : ''}
${p.rush ? `<li><span>Priority delivery</span><span>${inr(p.rush)}</span></li>` : ''}${p.discount ? `<li><span>${esc(p.discountLabel || 'Returning client discount')}</span><span>−${inr(p.discount)}</span></li>` : ''}
${taxes(p, !!q.invoiceNumber).map(line => `<li><span class=muted>${esc(line.label)}</span><span>${inr(line.amount)}</span></li>`).join('')}
<li class=tot><span>${totalLabel}</span><span>${inr(p.total)}</span></li></ul>`;
};

// Before accepting: what they are agreeing to, and one clear button (POST, so mail scanners cannot accept)
function confirmPage(q, view, nonce = '') {
  if (q.provisional) return clientPage(`Working estimate ${q.number}`, `<div class=card>
    <h1>Confirm your scope · v${esc(q.provisional.revision)}</h1><p>${working.notice}</p>
    ${compactItems(q, 'Estimated total')}
    <form method=post action="?v=${esc(q.provisional.revision)}"><button class=b type=submit>Confirm scope</button><a class="b b2" href="${esc(view)}">View working estimate</a></form></div>`, nonce);
  const p = q.pricing, first = plain(q.client.name.split(' ')[0] || q.client.name);
  const valid = fmtDate(new Date(q.createdAt).getTime() + 15 * 864e5);
  return clientPage(`Quotation ${q.number}`, `<div class=card>
<h1>Hi ${first}, please confirm your quotation</h1><p class=muted>${esc(headline(q))}</p>
<div class=facts><div><small>Total incl. GST</small><b class=hi>${inr(p.total)}</b></div><div><small>Delivery</small><b>~${esc(p.timelineWeeks)} week${p.timelineWeeks > 1 ? 's' : ''}</b></div><div><small>${esc(firstDue(q).label)} to start</small><b>${inr(firstDue(q).amount)}</b></div></div>
<h2>What you are accepting</h2>${compactItems(q, 'Total payable')}
<form method=post class=mt20><button class=b type=submit>Accept quotation</button><a class="b b2" href="${esc(view)}">View full quotation</a></form>
<p class=note>Accepting creates your GST tax invoice and emails it to ${esc(q.client.email)}. Payment terms: ${esc(termsLine(q))}. Valid till ${valid}.</p></div>`, nonce);
}

// After accepting: confirmation, the invoice, what to pay now and what happens next
function acceptedPage(q, view, pay, nonce = '') {
  const p = q.pricing, first = plain(q.client.name.split(' ')[0] || q.client.name), due = payments.nextDue(q) || { label: 'Balance', due: 0 }, adv = due.due;
  const term = adv ? paymentTerm(q, due) : '';
  const hold = paymentNotice(q);
  const later = payments.schedule(q).filter(m => m.status === 'upcoming');
  const mailed = q.invoiceDelivery && !q.invoiceDelivery.error;
  const reply = company().email ? `<a class="b b2" href="mailto:${esc(company().email)}?subject=${encodeURIComponent(`Invoice ${q.invoiceNumber}`)}">Contact us</a>` : '';
  return clientPage(`Invoice ${q.invoiceNumber}`, `<div class=card>
<div class=ok>✓</div><h1>Thank you, ${first}! Your project is confirmed.</h1>
<p class=muted>You accepted quotation ${esc(q.number)} for ${esc(headline(q).replace(/^./, (m) => m.toLowerCase()))}.</p>
<div class=facts><div><small>Tax invoice</small><b>${esc(q.invoiceNumber)}</b></div><div><small>Invoice total</small><b>${inr(p.total)}</b></div><div><small>${adv ? `Next · ${esc(due.label)}` : 'Balance'}</small><b class=hi>${inr(adv)}</b>${term ? `<small>${esc(term)}</small>` : ''}</div></div>
${pay && p.total - (q.paidAmount || 0) > 0 ? `<a class=b href="${esc(pay)}">${hold ? 'Check payment status' : `Pay ${esc(lower(due.label))} by UPI`}</a><a class="b b2" href="${esc(view)}">View or download invoice</a>` : `<a class=b href="${esc(view)}">View or download invoice</a>`}${reply}
</div>
<div class=card><h2>What happens next</h2><ol class=steps>
<li class=done><b>Quotation accepted</b><span class=muted>${fmtDate(q.acceptedAt)}</span></li>
<li class=${mailed ? 'done' : ''}><b>${mailed ? 'Tax invoice submitted for email' : 'Tax invoice created'}</b><span class=muted>${mailed ? `Addressed to ${esc(q.client.email)}. Not in your inbox? Check spam or promotions.` : 'Email delivery has not been confirmed. Use the invoice link above to save your copy.'}</span></li>
<li class=${adv ? '' : 'done'}><b>${adv ? `${esc(due.label)}: ${inr(adv)}${term ? ` · ${esc(term)}` : ''}` : 'Paid in full'}</b><span class=muted>${hold ? esc(hold) : adv ? 'Use the payment page. Already paid? Check your status before paying again.' : 'Thank you, we received your payment.'}</span></li>
<li><b>Kick-off call</b><span class=muted>${esc(kickoffText(q))}, to plan screens, content and timelines.</span></li>
<li><b>Delivery in about ${esc(p.timelineWeeks)} week${p.timelineWeeks > 1 ? 's' : ''}</b><span class=muted>${later.length ? esc(later.map((m) => `${m.pct}% ${lower(m.when || m.label)}`).join(', ')) + '.' : 'No further instalments scheduled.'}</span></li>
</ol></div>
<div class=card><h2>Invoice summary</h2>${compactItems(q, 'Invoice total')}</div>`, nonce);
}

// No customer-entered payment identifiers. Only a captured or bank-verified payment changes a balance.
// It checks the status every few seconds, so a Razorpay or team confirmation shows up without a reload.
// JSON embedded as a literal in the payment script is a different output
// context from text and attributes. Do not leave HTML delimiters in it.
const js = value => JSON.stringify(value).replace(/[<>&\u2028\u2029]/g,
  c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
function payPage(q, sched, nonce = '', bankFeed = false, active = null) {
  const first = plain(q.client.name.split(' ')[0] || q.client.name);
  const balance = q.pricing.total - (q.paidAmount || 0);
  const rows = sched.map((m) => `<li><span><b>${esc(m.label)} · ${esc(m.pct)}%</b><br><span class=muted>${esc(paymentTerm(q, m))}</span></span><span class=right>${inr(m.amount)}<br><span class="tag ${esc(m.status)}">${m.status === 'paid' ? 'Paid' : m.status === 'due' ? (m.paid ? `${inr(m.due)} pending` : 'Next') : 'Later'}</span></span></li>`).join('');
  const due = sched.find((m) => m.status === 'due');
  const previous = payments.unresolved(q);
  const initial = active || (previous && { id: previous.id, gateway: previous.gateway, status: previous.status, expiresAt: previous.expiresAt });
  return clientPage(`Pay invoice ${q.invoiceNumber}`, `<div class=card><h1>${balance > 0 ? `Hi ${first}, pay for invoice ${esc(q.invoiceNumber)}` : 'This invoice is fully paid'}</h1>
<p class=muted>${esc(headline(q))}</p>
<div class=facts><div><small>Invoice total</small><b>${inr(q.pricing.total)}</b></div><div><small>Received</small><b>${inr(q.paidAmount || 0)}</b></div><div><small>${due ? `Next · ${esc(due.label)}` : 'Balance'}</small><b class=hi>${inr(due ? due.due : balance)}</b>${due && paymentTerm(q, due) ? `<small>${esc(paymentTerm(q, due))}</small>` : ''}</div></div>
<h2>Payment schedule</h2><ul class=items>${rows}</ul></div>
${due ? `<div class=card id=paycard><h2>Pay ${inr(due.due)} by UPI</h2>
${(q.paidAmount || 0) > 0 ? `<div class=note role=status>Payment confirmed · ${inr(q.paidAmount)} received for this invoice. This is the next instalment. Check your bank for your own debit.</div>` : ''}
<p class=muted>Only one person should pay. Open a UPI app to scan, then check the recipient and amount. If someone else paid or your bank shows a debit, do not pay again.</p>
<div id=live class=hide>
  <div class=qrbox id=qr></div>
  <p class="center tight"><span class=timer id=timer></span><br><span class=muted>Time left to scan</span></p>
  <p class="muted center wrap">Pay to <b id=upiid></b> · Ref <span id=ref></span></p>
</div>
<p id=message role=status></p>
<div class=pay-controls>
  <button class=b id=make>Show payment QR</button>
  <a class="b b2 hide" id=applink>Open in UPI app</a>
  <button class="b hide" id=report>I’ve paid</button>
  <button class="b b2 hide" id=check>Check status</button>
</div>
<p class=err id=err role=alert></p><p class=note>If debited without confirmation, check your UPI app or contact the bank. A timeout is not a refund. For extra debits contact the issuer of this invoice with your payment details.</p></div>` : ''}
<script nonce="${esc(nonce)}">
if (location.search) history.replaceState(null, '', location.pathname);
const base = ${js(`/api/public/pay/${q.id}`)};
const bankFeed = ${js(bankFeed)};
const expectedPaid = ${js(q.paidAmount || 0)};
const $ = id => document.getElementById(id);
const show = (id, on) => $(id)?.classList.toggle('hide', !on);
let req = ${js(initial || null)};
let busy = false, tick = null, poll = null, nextProviderCheck = 0;
async function call(path, body) {
  const response = await fetch(base + path + (req && !body ? '?r=' + encodeURIComponent(req.id) : ''), body ? {
    method: 'POST', redirect: 'error', referrerPolicy: 'same-origin',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  } : { redirect: 'error' });
  if (response.status === 404) throw new Error('Reopen the latest invoice email to refresh access. If debited, do not pay again.');
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Could not confirm your payment. Please check again.');
  return data;
}
function refreshStatus(s) {
  if (!s.request || s.request.status === 'paid' || s.balance !== ${js(balance)}) {
    clearInterval(poll);
    clearInterval(tick);
    location.reload();
    return;
  }
  if (req.status !== s.request.status) {
    req.status = s.request.status;
    present();
  } else if (req.status === 'open' && req.qrRendered && !document.hidden && Date.parse(req.expiresAt) > Date.now()) {
    show('live', true);
    show('applink', !!req.upi);
  }
}
function present() {
  const active = req?.status === 'open';
  const pending = req && !['open', 'closed', 'failed', 'rejected', 'cancelled'].includes(req.status);
  const manual = req?.gateway === 'upi';
  const shown = active && !!req.qrRendered;
  if (!shown) {
    clearInterval(tick);
    $('qr').replaceChildren();
    $('applink').removeAttribute('href');
  }
  show('live', shown);
  show('make', !pending && !shown);
  show('applink', shown && !!req.upi);
  show('report', manual && !bankFeed && (shown || req.status === 'expired'));
  show('check', !!(pending || shown));
  let message = '';
  if (shown) message = manual && !bankFeed ? 'After paying, tap “I’ve paid”. Our team will check the bank deposit.' : 'Waiting for the bank. This page updates when the payment is confirmed.';
  if (pending) message = manual ? (req.status === 'claimed' ? 'Payment reported. The team will check your deposit. Please don’t pay again.' : 'Time is up. Our team must check the bank before another QR can be issued.') : 'Waiting for the previous payment status. Check again before paying.';
  if (pending && manual && bankFeed) message = 'Awaiting verified bank confirmation. If you were debited, do not pay again. Contact the team if this stays pending.';
  if (req?.status === 'unknown' || req?.status === 'creating') message = 'QR creation needs a check. Please contact the team before paying.';
  if (req && !active && !pending) message = 'Previous QR closed. If your bank shows a debit, contact the team instead of paying again.';
  $('message').textContent = message;
  clearInterval(poll);
  if (pending || shown) {
    const until = Date.now() + 12 * 60 * 1000;
    poll = setInterval(() => {
      if (Date.now() >= until) {
        clearInterval(poll);
        $('message').textContent = 'Automatic checks paused. Tap Check status. Do not pay twice.';
        return;
      }
      if (!document.hidden && !busy) perform('poll');
    }, 10000);
  }
}
function draw(d) {
  req = d;
  req.qrRendered = true;
  const img = document.createElement('img');
  img.alt = 'UPI payment QR';
  // Treat the generated QR as an image, never as live markup in the page.
  if (d.qr) img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(d.qr);
  else if (d.image) img.src = d.image;
  else throw new Error('The QR is unavailable. Please check the payment status.');
  $('qr').replaceChildren(img);
  $('upiid').textContent = d.upiId || 'our account (Razorpay)';
  $('ref').textContent = d.ref;
  if (d.upi && d.upi.startsWith('upi://pay?')) $('applink').href = d.upi;
  else $('applink').removeAttribute('href');
  present();
  function countdown() {
    const seconds = Math.max(0, Math.ceil((Date.parse(d.expiresAt) - Date.now()) / 1000));
    $('timer').textContent = [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2,'0')).join(':');
    $('timer').classList.toggle('low', seconds < 60);
    if (!seconds) {
      req.status = 'expired';
      present();
    }
  }
  clearInterval(tick);
  tick = setInterval(countdown, 500);
  countdown();
}
async function perform(action) {
  if (busy) return;
  busy = true;
  const buttons = document.querySelectorAll('#paycard button');
  buttons.forEach(b => b.disabled = true);
  if (action !== 'poll') $('err').textContent = '';
  try {
    if (action === 'make') draw(await call('/qr', { expectedPaid }));
    else {
      const manual = action === 'check';
      const provider = req.gateway === 'razorpay' && !['unknown', 'creating'].includes(req.status);
      const check = action === 'report' || (provider && (manual || Date.now() >= nextProviderCheck));
      if (check && provider) nextProviderCheck = Date.now() + 30000;
      const s = check ? await call('/check', { requestId: req.id, report: action === 'report', automatic: action === 'poll' }) : await call('/status');
      $('err').textContent = '';
      refreshStatus(s);
      if (action === 'check' && s.request?.status === 'open') $('message').textContent = 'Not yet confirmed. If debited, please wait and don’t pay again.';
    }
  } catch (error) {
    $('err').textContent = error.message;
  } finally {
    buttons.forEach(b => b.disabled = false);
    busy = false;
  }
}
if ($('make')) {
  for (const action of ['make', 'report', 'check']) $(action).onclick = () => perform(action);
  if (req?.status === 'open' && (req.qr || req.image)) draw(req);
  else present();
  function recheck() {
    if (!req || !['open', 'expired', 'claimed', 'checking', 'unknown', 'creating'].includes(req.status)) return;
    show('live', false);
    show('applink', false);
    if (!document.hidden) {
      nextProviderCheck = 0;
      perform('poll');
    }
  }
  document.addEventListener('visibilitychange', recheck);
  window.addEventListener('pageshow', event => { if (event.persisted) recheck(); });
}
</script>`);
}

module.exports = { render, documentData, paymentTerm, paymentNotice, sendQuoteEmail, sendInvoiceEmail, sendReminderEmail, clientPage, confirmPage, acceptedPage, payPage, company, esc, inr, emailMode: outbox.mode };
