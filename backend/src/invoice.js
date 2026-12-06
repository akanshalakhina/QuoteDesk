// Renders a printable quotation / proforma invoice (HTML -> browser "Save as PDF", or puppeteer in prod)
// and emails quotations and tax invoices to the client through Resend.
const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('./db');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const inr = (n) => '₹' + Number(n).toLocaleString('en-IN');

const COMPANY = {
  name: process.env.COMPANY_NAME || 'Your Company Pvt. Ltd.',
  gstin: process.env.COMPANY_GSTIN || 'GSTIN: to be configured',
  email: process.env.COMPANY_EMAIL || 'billing@yourcompany.example',
};

function render(q) {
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
<div><b>${esc(COMPANY.name)}</b><br><span class=muted>${esc(COMPANY.gstin)}<br>${esc(COMPANY.email)}</span></div></div>
<p><b>Bill to:</b> ${esc(q.client.name)}${q.client.company ? ', ' + esc(q.client.company) : ''}<br><span class=muted>${esc(q.client.email)}</span></p>
${q.extraction.summary ? `<p class=muted>${esc(q.extraction.summary)}</p>` : ''}
<table><thead><tr><th>Item</th><th class=n>Qty</th><th class=n>Hours</th><th class=n>Amount</th></tr></thead><tbody>${rows}${extra}
<tr><td colspan=3>Subtotal</td><td class=n>${inr(p.subtotal)}</td></tr>
${gstRows}
<tr class=tot><td colspan=3>${isTax ? 'Invoice total' : 'Total payable'}</td><td class=n>${inr(p.total)}</td></tr>${payRows}</tbody></table>
<p class=muted>Estimated effort ${p.totalHours} hours · delivery in about ${p.timelineWeeks} week(s) · complexity: ${esc(p.complexity)}.<br>
Payment terms: 40% advance, 40% on beta, 20% on go-live.${isTax ? ' GST split assumes an intra-state supply; inter-state clients are billed IGST.' : ' This quotation becomes a tax invoice on acceptance. A payment link is added once the payment gateway is connected.'}</p>
<button onclick="print()">Print or save as PDF</button></body></html>`;
}

// ---------- Email (Resend) ----------
// RESEND_API_KEY set -> real email through https://resend.com. Not set -> written to data/outbox (local dev).
// EMAIL_FROM must use a domain verified in Resend; the default onboarding@resend.dev only delivers
// to the email address of the Resend account owner, which is enough for a demo.
const RESEND_KEY = (process.env.RESEND_API_KEY || '').trim().replace(/^['"]|['"]$/g, '').replace(/^Bearer\s+/i, '');
const FROM = process.env.EMAIL_FROM || `${COMPANY.name.replace(/[<>"]/g, '')} <onboarding@resend.dev>`;
const REPLY_TO = process.env.COMPANY_EMAIL || '';

async function deliver({ to, subject, html, tag }) {
  if (!RESEND_KEY) {
    const dir = path.join(DATA_DIR, 'outbox');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${tag}.html`);
    fs.writeFileSync(file, html);
    return { channel: 'email (outbox stub, RESEND_API_KEY not set)', to, at: new Date().toISOString(), file: path.basename(file) };
  }
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${RESEND_KEY}`, 'Content-Type': 'application/json', 'Idempotency-Key': tag },
    body: JSON.stringify({ from: FROM, to: [to], subject, html, ...(REPLY_TO ? { reply_to: REPLY_TO } : {}) }),
  });
  const out = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(`Email could not be sent: ${out.message || out.name || r.status}`), { code: 502 });
  return { channel: 'email (Resend)', to, at: new Date().toISOString(), id: out.id };
}

const btn = (href, label, primary) => `<a href="${esc(href)}" style="display:inline-block;padding:12px 22px;border-radius:8px;text-decoration:none;font-weight:600;font-size:14px;${primary ? 'background:#1d4ed8;color:#ffffff' : 'background:#ffffff;color:#171717;border:1px solid #d4d4d4'}">${esc(label)}</a>`;

function itemsTable(q) {
  const p = q.pricing;
  const td = 'padding:8px 0;border-bottom:1px solid #e5e5e5;font-size:14px';
  const rows = p.lines.map((l) => `<tr><td style="${td}">${esc(l.description)}${l.overhead ? '' : ` <span style="color:#737373">× ${esc(l.qty)} ${esc(l.unit)}</span>`}</td><td style="${td};text-align:right;white-space:nowrap">${inr(l.amount)}</td></tr>`).join('');
  const extra = [['Contingency buffer', p.contingency], p.rush ? ['Rush delivery', p.rush] : null, p.discount ? ['Returning client discount', -p.discount] : null]
    .filter(Boolean).map(([k, v]) => `<tr><td style="${td}">${k}</td><td style="${td};text-align:right">${v < 0 ? '−' + inr(-v) : inr(v)}</td></tr>`).join('');
  return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;margin:16px 0">${rows}${extra}
<tr><td style="${td}">Subtotal</td><td style="${td};text-align:right">${inr(p.subtotal)}</td></tr>
<tr><td style="${td}">GST @ ${p.gstPercent}%</td><td style="${td};text-align:right">${inr(p.gst)}</td></tr>
<tr><td style="padding:12px 0;font-weight:700;font-size:16px">${q.invoiceNumber ? 'Invoice total' : 'Total payable'}</td><td style="padding:12px 0;font-weight:700;font-size:16px;text-align:right;white-space:nowrap">${inr(p.total)}</td></tr></table>`;
}

const wrap = (inner) => `<!DOCTYPE html><html><body style="margin:0;background:#f5f5f5;font-family:Arial,Helvetica,sans-serif;color:#171717">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background:#ffffff;border-radius:12px;border:1px solid #e5e5e5"><tr><td style="padding:28px">
<div style="font-size:13px;color:#737373;margin-bottom:20px">${esc(COMPANY.name)}</div>${inner}
<p style="font-size:12px;color:#737373;margin:28px 0 0">${esc(COMPANY.name)} · ${esc(COMPANY.gstin)} · ${esc(COMPANY.email)}</p>
</td></tr></table></td></tr></table></body></html>`;

function quoteEmail(q, links) {
  const p = q.pricing;
  const valid = new Date(new Date(q.createdAt).getTime() + 15 * 864e5).toLocaleDateString('en-IN');
  return wrap(`<h1 style="font-size:22px;margin:0 0 4px">Your quotation ${esc(q.number)}</h1>
<p style="font-size:14px;color:#525252;margin:0">Valid till ${valid}</p>
<p style="font-size:14px;line-height:1.6">Hi ${esc(q.client.name)},<br>Thank you for your enquiry. Here is our quotation, worked out from the requirement you shared.</p>
${itemsTable(q)}
<p style="font-size:14px;color:#525252;line-height:1.6">About ${p.totalHours} hours of work, delivered in about ${p.timelineWeeks} week(s). Payment terms: 40% advance, 40% on beta, 20% on go-live.</p>
<p style="margin:24px 0 8px">${btn(links.accept, 'Accept quotation', true)}&nbsp;&nbsp;${btn(links.view, 'View full quotation')}</p>
<p style="font-size:13px;color:#737373;line-height:1.6">When you accept, your tax invoice is created and emailed to you straight away. Questions? Just reply to this email.</p>`);
}

function invoiceEmail(q, links) {
  return wrap(`<h1 style="font-size:22px;margin:0 0 4px">Tax invoice ${esc(q.invoiceNumber)}</h1>
<p style="font-size:14px;color:#525252;margin:0">Against quotation ${esc(q.number)} · ${new Date(q.acceptedAt).toLocaleDateString('en-IN')}</p>
<p style="font-size:14px;line-height:1.6">Hi ${esc(q.client.name)},<br>Thank you for accepting our quotation. Your tax invoice is below.</p>
${itemsTable(q)}
<p style="font-size:14px;color:#525252;line-height:1.6">Payment terms: 40% advance (${inr(Math.round(q.pricing.total * 0.4))}) to start, 40% on beta, 20% on go-live.</p>
<p style="margin:24px 0 8px">${btn(links.view, 'View or download invoice', true)}</p>`);
}

const sendQuoteEmail = (q, links) => deliver({ to: q.client.email, subject: `Quotation ${q.number} from ${COMPANY.name} · ${inr(q.pricing.total)}`, html: quoteEmail(q, links), tag: `${q.number}-${q.id}-quote-${q.sendCount || 1}` });
const sendInvoiceEmail = (q, links) => deliver({ to: q.client.email, subject: `Tax invoice ${q.invoiceNumber} from ${COMPANY.name} · ${inr(q.pricing.total)}`, html: invoiceEmail(q, links), tag: `${q.invoiceNumber}-${q.id}-invoice` });

// Pages the client sees after clicking a link in the email
const clientPage = (title, inner) => `<!DOCTYPE html><html><head><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>body{margin:0;background:#f5f5f5;font:15px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif;color:#171717}main{max-width:560px;margin:40px auto;background:#fff;border:1px solid #e5e5e5;border-radius:12px;padding:28px}
h1{font-size:22px;margin:0 0 4px}.muted{color:#525252}button,.b{display:inline-block;font:inherit;font-weight:600;padding:12px 22px;border-radius:8px;border:0;background:#1d4ed8;color:#fff;cursor:pointer;text-decoration:none}
.b2{background:#fff;color:#171717;border:1px solid #d4d4d4}.big{font-size:26px;font-weight:700;margin:12px 0}</style></head><body><main>
<div class=muted style="font-size:13px;margin-bottom:16px">${esc(COMPANY.name)}</div>${inner}</main></body></html>`;

module.exports = { render, sendQuoteEmail, sendInvoiceEmail, clientPage, esc, inr, emailMode: RESEND_KEY ? 'resend' : 'outbox' };
