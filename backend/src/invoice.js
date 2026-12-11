// Renders a printable quotation / proforma invoice (HTML -> browser "Save as PDF", or puppeteer in prod)
// and emails quotations and tax invoices to the client through Resend.
const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('./db');
const payments = require('./payments');

// Wording built from the quote's own billing terms (Admin → Payments), never hard-coded.
const lower = (s) => String(s || '').replace(/^./, (m) => m.toLowerCase());
const termsLine = (q) => payments.termsOf(q).milestones.map((m) => `${m.pct}% ${lower(m.label)}`).join(', ');
const firstDue = (q) => payments.schedule(q)[0];
const kickoffText = (q) => {
  const n = payments.termsOf(q).kickoffDays ?? 1;
  const first = lower(firstDue(q).label);
  return n === 0 ? `On the day the ${first} is received` : `Within ${n} working day${n === 1 ? '' : 's'} of the ${first}`;
};

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const inr = (n) => '₹' + Number(n).toLocaleString('en-IN');
const { noLinks } = require('./safetext');
const plain = (s) => esc(noLinks(s));

const env = (k) => (process.env[k] || '').trim();
// Business details: what the admin saved in Admin -> Business details, else the COMPANY_* env vars
const ENV_COMPANY = { name: env('COMPANY_NAME') || 'Quote Desk', gstin: env('COMPANY_GSTIN'), email: env('COMPANY_EMAIL'), phone: env('COMPANY_PHONE'), address: env('COMPANY_ADDRESS') };
const COMPANY = { ...ENV_COMPANY };
function applySettings(saved = {}) {
  for (const k of Object.keys(ENV_COMPANY)) COMPANY[k] = (saved[k] || '').trim() || ENV_COMPANY[k];
}
const company = () => ({ ...COMPANY });
// Clients see the business they deal with, so emails and client pages carry its initial, not the QuoteDesk logo.
const initial = () => (Array.from(String(COMPANY.name || '').trim())[0] || 'Q').toUpperCase();
const companyLines = () => [COMPANY.address, COMPANY.gstin && `GSTIN ${COMPANY.gstin}`, COMPANY.email, COMPANY.phone].filter(Boolean);

function render(q, links = {}) {
  const p = q.pricing;
  const rows = p.lines.map((l) => `<tr><td>${esc(l.description)}</td><td class=n>${l.overhead ? '' : esc(l.qty + ' ' + l.unit)}</td><td class=n>${l.hours}</td><td class=n>${inr(l.amount)}</td></tr>`).join('');
  const extra = [
    ['Contingency buffer', p.contingency],
    p.rush ? ['Rush delivery surcharge', p.rush] : null,
    p.discount ? ['Returning client discount', -p.discount] : null,
  ].filter(Boolean).map(([k, v]) => `<tr><td colspan=3>${k}</td><td class=n>${v < 0 ? '−' + inr(-v) : inr(v)}</td></tr>`).join('');
  const valid = new Date(new Date(q.createdAt).getTime() + 15 * 864e5).toLocaleDateString('en-IN');
  const isTax = !!q.invoiceNumber;
  const half = Math.round(p.gst / 2);
  const gstRows = isTax
    ? `<tr><td colspan=3>CGST @ ${p.gstPercent / 2}%</td><td class=n>${inr(half)}</td></tr><tr><td colspan=3>SGST @ ${p.gstPercent / 2}%</td><td class=n>${inr(p.gst - half)}</td></tr>`
    : `<tr><td colspan=3>GST @ ${p.gstPercent}%</td><td class=n>${inr(p.gst)}</td></tr>`;
  const paid = q.paidAmount || 0;
  const payRows = paid ? `<tr><td colspan=3>Received</td><td class=n>−${inr(paid)}</td></tr><tr class=tot><td colspan=3>Balance due</td><td class=n>${inr(Math.max(0, p.total - paid))}</td></tr>` : '';
  const meta = isTax
    ? `${esc(q.invoiceNumber)} · ${new Date(q.acceptedAt).toLocaleDateString('en-IN')} · against quotation ${esc(q.number)}`
    : `${esc(q.number)} · ${new Date(q.createdAt).toLocaleDateString('en-IN')} · valid till ${valid}`;
  return `<!DOCTYPE html><html><head><meta charset=utf-8><title>${esc(isTax ? q.invoiceNumber : q.number)}</title>
<style>body{font:14px/1.5 "IBM Plex Sans",system-ui,sans-serif;color:#171717;max-width:820px;margin:32px auto;padding:0 24px}
h1{font-size:28px;font-weight:500;margin:0}table{width:100%;border-collapse:collapse;margin-top:16px}td,th{padding:8px;border-bottom:1px solid #e5e5e5;text-align:left}
th{font-weight:500;color:#525252;font-size:13px}.n{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}.top{display:flex;justify-content:space-between;gap:24px;flex-wrap:wrap}.muted{color:#525252}
.tot td{font-weight:600;font-size:16px;border-top:2px solid #171717}button{font:inherit;padding:8px 16px;border-radius:8px;border:1px solid #d4d4d4;background:#fff;cursor:pointer}@media print{button{display:none}}</style></head><body>
<div class=top><div><h1>${isTax ? 'Tax invoice' : 'Quotation'}</h1><div class=muted>${meta}</div></div>
<div><b>${esc(COMPANY.name)}</b><br><span class=muted>${companyLines().map(esc).join('<br>')}</span></div></div>
<p><b>Bill to:</b> ${esc(q.client.name)}${q.client.company ? ', ' + esc(q.client.company) : ''}<br><span class=muted>${esc(q.client.email)}</span></p>
${q.extraction.summary ? `<p class=muted>${esc(q.extraction.summary)}</p>` : ''}
<table><thead><tr><th>Item</th><th class=n>Qty</th><th class=n>Hours</th><th class=n>Amount</th></tr></thead><tbody>${rows}${extra}
<tr><td colspan=3>Subtotal</td><td class=n>${inr(p.subtotal)}</td></tr>
${gstRows}
<tr class=tot><td colspan=3>${isTax ? 'Invoice total' : 'Total payable'}</td><td class=n>${inr(p.total)}</td></tr>${payRows}</tbody></table>
<p class=muted>Estimated effort ${p.totalHours} hours · delivery in about ${p.timelineWeeks} week(s) · complexity: ${esc(p.complexity)}.<br>
Payment terms: ${esc(termsLine(q))}.${isTax ? ' GST split assumes an intra-state supply; inter-state clients are billed IGST.' : ' This quotation becomes a tax invoice on acceptance.'}</p>
${(q.payments || []).length ? `<table><thead><tr><th>Payment received</th><th>Mode</th><th>Transaction ID</th><th class=n>Amount</th></tr></thead><tbody>${q.payments.map((x) => `<tr><td>${new Date(x.at).toLocaleDateString('en-IN')}</td><td>${esc(x.mode || '')}</td><td>${esc(x.ref || '—')}</td><td class=n>${inr(x.amount)}</td></tr>`).join('')}</tbody></table>` : ''}
<p>${isTax && links.pay && p.total - paid > 0 ? `<a href="${esc(links.pay)}" style="display:inline-block;padding:8px 16px;border-radius:8px;background:#1d4ed8;color:#fff;text-decoration:none;margin-right:8px">Pay online by UPI</a>` : ''}<button id=print>Print or save as PDF</button></p>
<script>document.getElementById('print').onclick = () => print();</script></body></html>`;
}

// ---------- Email (Resend) ----------
// RESEND_API_KEY set -> real email through https://resend.com. Not set -> written to data/outbox (local dev).
// EMAIL_FROM must use a domain verified in Resend; the default onboarding@resend.dev only delivers
// to the email address of the Resend account owner, which is enough for a demo.
const RESEND_KEY = (process.env.RESEND_API_KEY || '').trim().replace(/^['"]|['"]$/g, '').replace(/^Bearer\s+/i, '');
const FROM = () => (process.env.EMAIL_FROM || '').trim() || `${COMPANY.name.replace(/[<>"]/g, '')} <onboarding@resend.dev>`;
const REPLY_TO = () => COMPANY.email || '';

async function deliver({ to, subject, html, tag }) {
  if (!RESEND_KEY) {
    const dir = path.join(DATA_DIR, 'outbox');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${tag}.html`);
    fs.writeFileSync(file, html);
    return { channel: 'email (outbox stub, RESEND_API_KEY not set)', to, at: new Date().toISOString(), file: path.basename(file) };
  }
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12000),
    headers: { Authorization: `Bearer ${RESEND_KEY}`, 'Content-Type': 'application/json', 'Idempotency-Key': tag },
    body: JSON.stringify({ from: FROM(), to: [to], subject, html, ...(REPLY_TO() ? { reply_to: REPLY_TO() } : {}) }),
  });
  const out = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(`Email could not be sent: ${out.message || out.name || r.status}`), { code: 502 });
  return { channel: 'email (Resend)', to, at: new Date().toISOString(), id: out.id };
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

const fmtDate = (d) => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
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
  const rows = main.map((l) => `<tr><td style="${td}"><div style="font-weight:600;color:${INK}">${esc(l.description)}</div>${ABOUT[l.id] ? `<div style="font-size:13px;color:${MUTE};margin-top:2px">${esc(ABOUT[l.id])}</div>` : ''}</td>
<td style="${num};color:${MUTE};padding-left:12px">${esc(l.qty)} ${esc(l.unit)}${l.qty > 1 ? 's' : ''}</td><td style="${num};padding-left:12px">${inr(l.amount)}</td></tr>`).join('');
  const supportRow = support ? `<tr><td style="${td}"><div style="font-weight:600;color:${INK}">Project management, testing &amp; quality</div><div style="font-size:13px;color:${MUTE};margin-top:2px">Planning, weekly updates, QA on every feature and a buffer for small changes</div></td><td style="${num};color:${MUTE};padding-left:12px">Included</td><td style="${num};padding-left:12px">${inr(support)}</td></tr>` : '';
  const adj = [p.rush ? ['Priority delivery', p.rush] : null, p.discount ? ['Returning client discount', -p.discount] : null].filter(Boolean)
    .map(([k, v]) => `<tr><td colspan="2" style="${td}">${k}</td><td style="${num}">${v < 0 ? '−' + inr(-v) : inr(v)}</td></tr>`).join('');
  const half = Math.round(p.gst / 2);
  const gst = tax
    ? `<tr><td colspan="2" style="padding:6px 0;font-size:14px;color:${MUTE}">CGST @ ${p.gstPercent / 2}%</td><td style="padding:6px 0;font-size:14px;text-align:right">${inr(half)}</td></tr><tr><td colspan="2" style="padding:6px 0;font-size:14px;color:${MUTE}">SGST @ ${p.gstPercent / 2}%</td><td style="padding:6px 0;font-size:14px;text-align:right">${inr(p.gst - half)}</td></tr>`
    : `<tr><td colspan="2" style="padding:6px 0;font-size:14px;color:${MUTE}">GST @ ${p.gstPercent}%</td><td style="padding:6px 0;font-size:14px;text-align:right">${inr(p.gst)}</td></tr>`;
  return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse">
<tr><td style="padding:0 0 8px;font-size:12px;color:${MUTE};border-bottom:1px solid ${INK}">Item</td><td style="padding:0 0 8px 12px;font-size:12px;color:${MUTE};text-align:right;border-bottom:1px solid ${INK}">Qty</td><td style="padding:0 0 8px 12px;font-size:12px;color:${MUTE};text-align:right;border-bottom:1px solid ${INK}">Amount</td></tr>
${rows}${supportRow}${adj}
<tr><td colspan="2" style="padding:14px 0 6px;font-size:14px;color:${MUTE}">Subtotal</td><td style="padding:14px 0 6px;font-size:14px;text-align:right">${inr(p.subtotal)}</td></tr>
${gst}
<tr><td colspan="3" style="padding:10px 0 0"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#eff6ff;border-radius:8px"><tr>
<td style="padding:14px 16px;font-size:15px;font-weight:700;color:${INK}">${tax ? 'Invoice total' : 'Total payable'} <span style="font-weight:400;color:${MUTE};font-size:13px">incl. GST</span></td>
<td style="padding:14px 16px;font-size:20px;font-weight:700;color:${BLUE};text-align:right;white-space:nowrap">${inr(p.total)}</td></tr></table></td></tr></table>`;
}

function paySchedule(q, { highlightFirst } = {}) {
  const row = (k, when, v, hi) => `<tr><td style="padding:10px 0;border-bottom:1px solid ${LINE};font-size:14px"><b style="color:${hi ? BLUE : INK}">${k}</b> <span style="color:${MUTE}">· ${when}</span></td><td style="padding:10px 0;border-bottom:1px solid ${LINE};font-size:14px;text-align:right;white-space:nowrap;font-weight:${hi ? 700 : 400};color:${hi ? BLUE : INK}">${inr(v)}</td></tr>`;
  return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse">
${payments.schedule(q).map((m, i) => row(`${m.pct}% ${esc(lower(m.label))}`, esc(lower((i === 0 && highlightFirst ? 'Due now, ' : '') + (m.when || ''))) || '&nbsp;', m.amount, i === 0 && highlightFirst)).join('')}</table>`;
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
<td style="font-size:18px;font-weight:700;color:#ffffff"><span style="display:inline-block;width:30px;height:30px;line-height:30px;border-radius:8px;background:#2563eb;color:#ffffff;text-align:center;font-size:16px;font-weight:700;margin-right:10px;vertical-align:middle">${esc(initial())}</span><span style="vertical-align:middle">${esc(COMPANY.name)}</span></td>
<td style="text-align:right;font-size:12px;color:#d1d5db;letter-spacing:.06em;text-transform:uppercase">${kind}<div style="font-size:14px;color:#ffffff;letter-spacing:0;text-transform:none;font-weight:700;margin-top:2px">${esc(number)}</div></td>
</tr></table></td></tr>
${body}
<tr><td style="padding:28px 32px;border-top:1px solid ${LINE};margin-top:28px;background:${SOFT}">
<div style="font-size:13px;font-weight:700;color:${INK}">${esc(COMPANY.name)}</div>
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
<tr><td style="padding:20px 32px 0">${facts([['Total incl. GST', inr(p.total)], ['Delivery', `~${p.timelineWeeks} week${p.timelineWeeks > 1 ? 's' : ''}`], ['Valid till', valid]])}</td></tr>
${section('Prepared for', `<div style="font-size:14px;line-height:1.6"><b>${plain(c.name)}</b>${c.company ? `<br>${plain(c.company)}` : ''}<br><span style="color:${MUTE}">${esc(c.email)}</span></div>`)}
${ask ? section('Your requirement', `<div style="border-left:3px solid ${BLUE};background:${SOFT};padding:12px 16px;font-size:14px;line-height:1.6;color:#374151;font-style:italic">“${plain(ask.length > 600 ? ask.slice(0, 600) + '…' : ask)}”</div>`) : ''}
${section('Scope and price', scopeTable(q))}
${section('Payment schedule', paySchedule(q))}
${section('What happens next', steps(['Check the scope and price above.', 'Press <b>Accept quotation</b> below.', 'Your GST tax invoice is emailed to you straight away and we schedule the kick-off call.']))}
<tr><td style="padding:24px 32px 32px">${btn(links.accept, 'Accept quotation', true)}&nbsp;&nbsp;${btn(links.view, 'View full quotation')}
<div style="font-size:12px;color:${MUTE};margin-top:14px;line-height:1.5">Need a change in scope? Reply to this email and we will send a revised quotation. Prices are valid till ${valid}.</div></td></tr>`;
  return wrap({ kind: 'Quotation', number: q.number, preheader: `${headline(q)}: ${inr(p.total)} incl. GST, delivery in about ${p.timelineWeeks} week(s).`, body });
}

function invoiceEmail(q, links) {
  const p = q.pricing, c = q.client, due = firstDue(q), adv = due.amount;
  const body = `
<tr><td style="padding:28px 32px 0">
<p style="font-size:15px;margin:0 0 6px">Hi ${plain(c.name.split(' ')[0] || c.name)},</p>
<p style="font-size:15px;line-height:1.6;margin:0;color:#374151">Thank you for accepting quotation ${esc(q.number)} for <b style="color:${INK}">${esc(headline(q))}</b>. Your tax invoice is below. We will start as soon as the ${esc(lower(due.label))} is received.</p>
</td></tr>
<tr><td style="padding:20px 32px 0">${facts([['Invoice date', fmtDate(q.acceptedAt)], ['Invoice total', inr(p.total)], ['Due now', inr(adv)]])}</td></tr>
<tr><td style="padding:24px 32px 0"><table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr>
<td valign="top" style="width:50%;padding-right:12px">${label('Billed to')}<div style="font-size:14px;line-height:1.6"><b>${plain(c.name)}</b>${c.company ? `<br>${plain(c.company)}` : ''}<br><span style="color:${MUTE}">${esc(c.email)}</span></div></td>
<td valign="top" style="width:50%">${label('Billed by')}<div style="font-size:14px;line-height:1.6"><b>${esc(COMPANY.name)}</b>${companyLines().length ? `<br><span style="color:${MUTE}">${companyLines().map(esc).join('<br>')}</span>` : ''}</div></td>
</tr></table></td></tr>
${section('Invoice details', scopeTable(q, { tax: true }))}
${section('Payment schedule', paySchedule(q, { highlightFirst: true }))}
<tr><td style="padding:24px 32px 32px">${links.pay ? `${btn(links.pay, `Pay ${inr(adv)} ${lower(due.label)} by UPI`, true)}&nbsp;&nbsp;${btn(links.view, 'View or download invoice')}
<div style="font-size:12px;color:${MUTE};margin-top:14px;line-height:1.5">The pay button opens a UPI QR made just for this invoice. Each QR works for 10 minutes; you can make a new one any time.</div>` : btn(links.view, 'View or download invoice', true)}
<div style="font-size:12px;color:${MUTE};margin-top:14px;line-height:1.5">GST is split as CGST and SGST for an intra-state supply; inter-state clients are billed IGST. Keep this email for your records.</div></td></tr>`;
  return wrap({ kind: 'Tax invoice', number: q.invoiceNumber, preheader: `Tax invoice ${q.invoiceNumber}: ${inr(p.total)}. ${due.label} due now ${inr(adv)}.`, body });
}

const sendQuoteEmail = (q, links) => deliver({ to: q.client.email, subject: `Your quotation for ${headline(q).replace(/^./, (m) => m.toLowerCase())} · ${q.number}`, html: quoteEmail(q, links), tag: `${q.number}-${q.id}-quote-${q.sendCount || 1}` });
// Payment reminder: the admin approved (and may have edited) the wording before it is sent.
function reminderEmail(q, links, { message, due }) {
  const first = q.client.name.split(' ')[0] || q.client.name;
  const paragraphs = String(message).split(/\n{2,}/).map((t) => `<p style="font-size:15px;line-height:1.6;margin:0 0 12px;color:#374151">${esc(t).replace(/\n/g, '<br>')}</p>`).join('');
  const body = `
<tr><td style="padding:28px 32px 0"><p style="font-size:15px;margin:0 0 10px">Hi ${plain(first)},</p>${paragraphs}</td></tr>
<tr><td style="padding:12px 32px 0">${facts([['Invoice', esc(q.invoiceNumber)], [`${esc(due.label)} due`, inr(due.due)], ['Balance', inr(payments.balanceOf(q))]])}</td></tr>
<tr><td style="padding:24px 32px 32px">${links.pay ? `${btn(links.pay, `Pay ${inr(due.due)} by UPI`, true)}&nbsp;&nbsp;` : ''}${btn(links.view, 'View invoice')}</td></tr>`;
  return wrap({ kind: 'Payment reminder', number: q.invoiceNumber, preheader: `${due.label} of ${inr(due.due)} is due for ${q.invoiceNumber}`, body });
}
const sendReminderEmail = (q, links, opts) => deliver({ to: q.client.email, subject: opts.subject, html: reminderEmail(q, links, opts), tag: `${q.invoiceNumber}-${q.id}-reminder-${opts.count}` });
const sendInvoiceEmail = (q, links) => deliver({ to: q.client.email, subject: `Tax invoice ${q.invoiceNumber} · ${inr(q.pricing.total)} · ${COMPANY.name}`, html: invoiceEmail(q, links), tag: `${q.invoiceNumber}-${q.id}-invoice` });

// Pages the client sees after clicking a link in the email
const clientPage = (title, inner) => `<!DOCTYPE html><html lang="en"><head><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f3f4f6;font:15px/1.6 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#171717}
.top{background:#171717;color:#fff;padding:18px 24px;font-weight:700;font-size:17px}.top .badge{display:inline-block;width:28px;height:28px;line-height:28px;border-radius:7px;background:#2563eb;color:#fff;text-align:center;font-size:15px;margin-right:10px;vertical-align:middle}.top span{float:right;font-weight:400;font-size:13px;color:#d1d5db;margin-top:2px}
main{max-width:620px;margin:28px auto;padding:0 16px}.card{background:#fff;border:1px solid #e5e7eb;border-radius:14px;padding:28px;margin-bottom:16px}
h1{font-size:24px;line-height:1.25;margin:0 0 6px}h2{font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:#6b7280;margin:0 0 12px}
.muted{color:#6b7280}.facts{display:grid;grid-template-columns:repeat(3,1fr);border:1px solid #e5e7eb;border-radius:10px;background:#f8fafc;margin:20px 0}
.facts div{padding:12px 14px}.facts div+div{border-left:1px solid #e5e7eb}.facts small{display:block;color:#6b7280;font-size:12px}.facts b{font-size:16px}.facts .hi{color:#1d4ed8}
.items{list-style:none;margin:0;padding:0}.items li{display:flex;justify-content:space-between;gap:16px;padding:10px 0;border-bottom:1px solid #e5e7eb;font-size:14px}.items li:last-child{border:0}
.items .tot{font-weight:700;font-size:16px;border-top:1px solid #171717;padding-top:12px}.items .tot span:last-child{color:#1d4ed8}
.steps{list-style:none;margin:0;padding:0;counter-reset:s}.steps li{position:relative;padding:0 0 16px 40px;font-size:14px}.steps li:before{counter-increment:s;content:counter(s);position:absolute;left:0;top:0;width:26px;height:26px;border-radius:13px;background:#eff6ff;color:#1d4ed8;font-weight:700;font-size:13px;text-align:center;line-height:26px}
.steps li.done:before{content:"✓";background:#dcfce7;color:#15803d}.steps b{display:block}
.ok{width:56px;height:56px;border-radius:28px;background:#dcfce7;color:#15803d;font-size:28px;line-height:56px;text-align:center;margin-bottom:16px}
.b{display:inline-block;font:inherit;font-weight:700;padding:13px 24px;border-radius:8px;border:1px solid #1d4ed8;background:#1d4ed8;color:#fff;cursor:pointer;text-decoration:none;margin:4px 8px 4px 0}
.b2{background:#fff;color:#171717;border-color:#d1d5db}.note{font-size:13px;color:#6b7280;margin:12px 0 0}
blockquote{margin:0;border-left:3px solid #1d4ed8;background:#f8fafc;padding:10px 14px;font-style:italic;color:#374151;font-size:14px}
@media(max-width:520px){.facts{grid-template-columns:1fr}.facts div+div{border-left:0;border-top:1px solid #e5e7eb}.card{padding:20px}}
</style></head><body><div class=top><b class=badge aria-hidden=true>${esc(initial())}</b>${esc(COMPANY.name)}<span>${esc(title)}</span></div><main>${inner}
<p class=note style="text-align:center">${esc([COMPANY.name, ...companyLines()].join(' · '))}</p></main></body></html>`;

const compactItems = (q, totalLabel) => {
  const p = q.pricing;
  const main = p.lines.filter((l) => !l.overhead);
  const support = p.lines.filter((l) => l.overhead).reduce((a, l) => a + l.amount, 0) + p.contingency;
  return `<ul class=items>${main.map((l) => `<li><span>${esc(l.description)} <span class=muted>× ${esc(l.qty)}</span></span><span>${inr(l.amount)}</span></li>`).join('')}
${support ? `<li><span>Project management, testing &amp; quality</span><span>${inr(support)}</span></li>` : ''}
${p.rush ? `<li><span>Priority delivery</span><span>${inr(p.rush)}</span></li>` : ''}${p.discount ? `<li><span>Returning client discount</span><span>−${inr(p.discount)}</span></li>` : ''}
<li><span class=muted>GST @ ${p.gstPercent}%</span><span>${inr(p.gst)}</span></li>
<li class=tot><span>${totalLabel}</span><span>${inr(p.total)}</span></li></ul>`;
};

// Before accepting: what they are agreeing to, and one clear button (POST, so mail scanners cannot accept)
function confirmPage(q, view) {
  const p = q.pricing, first = plain(q.client.name.split(' ')[0] || q.client.name);
  const valid = fmtDate(new Date(q.createdAt).getTime() + 15 * 864e5);
  return clientPage(`Quotation ${q.number}`, `<div class=card>
<h1>Hi ${first}, please confirm your quotation</h1><p class=muted>${esc(headline(q))}</p>
<div class=facts><div><small>Total incl. GST</small><b class=hi>${inr(p.total)}</b></div><div><small>Delivery</small><b>~${p.timelineWeeks} week${p.timelineWeeks > 1 ? 's' : ''}</b></div><div><small>${esc(firstDue(q).label)} to start</small><b>${inr(firstDue(q).amount)}</b></div></div>
<h2>What you are accepting</h2>${compactItems(q, 'Total payable')}
<form method=post style="margin-top:20px"><button class=b type=submit>Accept quotation</button><a class="b b2" href="${esc(view)}">View full quotation</a></form>
<p class=note>Accepting creates your GST tax invoice and emails it to ${esc(q.client.email)}. Payment terms: ${esc(termsLine(q))}. Valid till ${valid}.</p></div>`);
}

// After accepting: confirmation, the invoice, what to pay now and what happens next
function acceptedPage(q, view, pay) {
  const p = q.pricing, first = plain(q.client.name.split(' ')[0] || q.client.name), due = firstDue(q), adv = due.amount;
  const later = payments.schedule(q).slice(1);
  const mailed = q.invoiceDelivery && !q.invoiceDelivery.error;
  const reply = COMPANY.email ? `<a class="b b2" href="mailto:${esc(COMPANY.email)}?subject=${encodeURIComponent(`Invoice ${q.invoiceNumber}`)}">Contact us</a>` : '';
  return clientPage(`Invoice ${q.invoiceNumber}`, `<div class=card>
<div class=ok>✓</div><h1>Thank you, ${first}! Your project is confirmed.</h1>
<p class=muted>You accepted quotation ${esc(q.number)} for ${esc(headline(q).replace(/^./, (m) => m.toLowerCase()))}.</p>
<div class=facts><div><small>Tax invoice</small><b>${esc(q.invoiceNumber)}</b></div><div><small>Invoice total</small><b>${inr(p.total)}</b></div><div><small>${esc(due.label)} due now</small><b class=hi>${inr(adv)}</b></div></div>
${pay && p.total - (q.paidAmount || 0) > 0 ? `<a class=b href="${esc(pay)}">Pay ${esc(lower(due.label))} by UPI</a><a class="b b2" href="${esc(view)}">View or download invoice</a>` : `<a class=b href="${esc(view)}">View or download invoice</a>`}${reply}
</div>
<div class=card><h2>What happens next</h2><ol class=steps>
<li class=done><b>Quotation accepted</b><span class=muted>${fmtDate(q.acceptedAt)}</span></li>
<li class=${mailed ? 'done' : ''}><b>${mailed ? 'Tax invoice emailed' : 'Tax invoice on its way'}</b><span class=muted>${mailed ? `Sent to ${esc(q.client.email)}. Not in your inbox? Check spam or promotions.` : `We will email it to ${esc(q.client.email)} shortly.`}</span></li>
<li class=${(q.paidAmount || 0) >= adv ? 'done' : ''}><b>${(q.paidAmount || 0) >= adv ? `${esc(due.label)} received: ${inr(adv)}` : `Pay the ${due.pct}% ${esc(lower(due.label))}: ${inr(adv)}`}</b><span class=muted>${(q.paidAmount || 0) >= adv ? `Thank you. We have received your ${esc(lower(due.label))}.` : 'Scan the UPI QR on the payment page with any UPI app (GPay, PhonePe, Paytm, BHIM).'}</span></li>
<li><b>Kick-off call</b><span class=muted>${esc(kickoffText(q))}, to plan screens, content and timelines.</span></li>
<li><b>Delivery in about ${p.timelineWeeks} week${p.timelineWeeks > 1 ? 's' : ''}</b><span class=muted>${later.length ? esc(later.map((m) => `${m.pct}% ${lower(m.when || m.label)}`).join(', ')) + '.' : 'Paid in full upfront.'}</span></li>
</ol></div>
<div class=card><h2>Invoice summary</h2>${compactItems(q, 'Invoice total')}</div>`);
}

// Payment page: schedule, a fresh UPI QR on request (expires in N minutes), then the UTR form.
// It checks the status every few seconds, so a Razorpay or team confirmation shows up without a reload.
const js = (v) => JSON.stringify(v).replace(/</g, String.fromCharCode(92) + 'u003c');
function payPage(q, sched, base) {
  const first = plain(q.client.name.split(' ')[0] || q.client.name);
  const balance = q.pricing.total - (q.paidAmount || 0);
  const rows = sched.map((m) => `<li><span><b>${esc(m.label)} · ${m.pct}%</b><br><span class=muted>${esc(m.when)}</span></span><span style="text-align:right">${inr(m.amount)}<br><span class="tag ${m.status}">${m.status === 'paid' ? 'Paid' : m.status === 'due' ? (m.paid ? `${inr(m.due)} due now` : 'Due now') : 'Later'}</span></span></li>`).join('');
  const due = sched.find((m) => m.status === 'due');
  return clientPage(`Pay invoice ${q.invoiceNumber}`, `<style>
.tag{display:inline-block;font-size:12px;padding:1px 8px;border-radius:10px;background:#f3f4f6;color:#6b7280}.tag.paid{background:#dcfce7;color:#15803d}.tag.due{background:#eff6ff;color:#1d4ed8}
.qrbox{text-align:center;padding:8px 0}.qrbox svg,.qrbox img{width:240px;height:240px;border:1px solid #e5e7eb;border-radius:12px;padding:8px;background:#fff}
.qrbox.dead svg,.qrbox.dead img{opacity:.15;filter:blur(2px)}.timer{font-size:28px;font-weight:700;font-variant-numeric:tabular-nums}.timer.low{color:#dc2626}
input{font:inherit;width:100%;padding:12px;border:1px solid #d1d5db;border-radius:8px;margin:8px 0}.err{color:#dc2626;font-size:14px;min-height:20px}.hide{display:none}
</style>
<div class=card><h1>${balance > 0 ? `Hi ${first}, pay for invoice ${esc(q.invoiceNumber)}` : 'This invoice is fully paid'}</h1>
<p class=muted>${esc(headline(q))}</p>
<div class=facts><div><small>Invoice total</small><b>${inr(q.pricing.total)}</b></div><div><small>Received</small><b>${inr(q.paidAmount || 0)}</b></div><div><small>${due ? `${esc(due.label)} due now` : 'Balance'}</small><b class=hi>${inr(due ? due.due : balance)}</b></div></div>
<h2>Payment schedule</h2><ul class=items>${rows}</ul></div>
${due ? `<div class=card id=paycard><h2>Pay ${inr(due.due)} by UPI</h2>
<div id=start><p class=muted>We make a QR code just for this payment. It works for a few minutes, so open your UPI app (GPay, PhonePe, Paytm, BHIM) first.</p><button class=b id=make>Show payment QR</button></div>
<div id=live class=hide><div class=qrbox id=qr></div>
<p style="text-align:center;margin:4px 0"><span class=timer id=timer>10:00</span><br><span class=muted id=timerlbl>QR expires in</span></p>
<p style="text-align:center" class=muted>Pay to <b id=upiid></b> · Ref <span id=ref></span></p>
<p style="text-align:center"><a class="b b2" id=applink href="#">Open in UPI app</a><button class="b b2 hide" id=again>Make a new QR</button></p>
<hr style="border:0;border-top:1px solid #e5e7eb;margin:20px 0">
<form id=claim><b>Paid? Tell us the transaction ID</b><p class=muted style="margin:4px 0 0">Find the 12-digit UPI Ref No. / UTR in your payment app, under this payment.</p>
<input id=utr inputmode=numeric autocomplete=off maxlength=14 placeholder="e.g. 412345678901"><div class=err id=err></div><button class=b type=submit>Submit transaction ID</button></form></div>
<div id=done class=hide><div class=ok>✓</div><h1 id=donetitle>Thank you!</h1><p class=muted id=donetext></p></div></div>` : ''}
<script>
const base = ${js(`${base}/api/public/pay/${q.id}`)}, t = ${js(q.token)};
const $ = (id) => document.getElementById(id);
let req = null, tick = null, poll = null;
const show = (id, on) => $(id) && $(id).classList.toggle('hide', !on);
async function call(path, body) {
  const r = await fetch(base + path + '?t=' + t + (req && !body ? '&r=' + req.id : ''), body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'Something went wrong');
  return d;
}
function draw(d) {
  req = d;
  show('start', false); show('live', true); show('again', false); show('applink', !!d.upi);
  $('qr').innerHTML = d.qr || (d.image ? '<img alt="UPI QR code" src="' + d.image.replace(/"/g, '') + '">' : '');
  $('qr').classList.remove('dead');
  $('upiid').textContent = d.upiId || 'our account (Razorpay)';
  $('ref').textContent = d.ref;
  if (d.upi) $('applink').href = d.upi;
  clearInterval(tick);
  tick = setInterval(() => {
    const left = Math.max(0, Date.parse(d.expiresAt) - Date.now());
    $('timer').textContent = String(Math.floor(left / 60000)).padStart(2, '0') + ':' + String(Math.floor(left / 1000) % 60).padStart(2, '0');
    $('timer').classList.toggle('low', left < 60000);
    if (!left) { clearInterval(tick); $('qr').classList.add('dead'); $('timerlbl').textContent = 'This QR has expired'; show('again', true); show('applink', false); }
  }, 500);
  clearInterval(poll);
  poll = setInterval(async () => {
    try {
      const s = await call('/status');
      if (s.request && s.request.status === 'paid') finish('Payment received', 'We have received ' + s.paidText + '. A receipt is on your invoice page.');
    } catch {}
  }, 5000);
}
function finish(title, text) {
  clearInterval(tick); clearInterval(poll);
  show('live', false); show('start', false); show('done', true);
  $('donetitle').textContent = title; $('donetext').textContent = text;
}
async function make() {
  try { draw(await call('/qr', {})); } catch (e) { alert(e.message); }
}
if ($('make')) { $('make').onclick = make; $('again').onclick = make; }
if ($('claim')) $('claim').onsubmit = async (e) => {
  e.preventDefault(); $('err').textContent = '';
  try { await call('/claim', { requestId: req.id, utr: $('utr').value }); finish('Thank you, we got your transaction ID', 'Our team will match it with our bank and confirm on email. You do not need to pay again.'); }
  catch (ex) { $('err').textContent = ex.message; }
};
</script>`);
}

module.exports = { render, sendQuoteEmail, sendInvoiceEmail, sendReminderEmail, clientPage, confirmPage, acceptedPage, payPage, applySettings, company, esc, inr, emailMode: RESEND_KEY ? 'resend' : 'outbox' };
