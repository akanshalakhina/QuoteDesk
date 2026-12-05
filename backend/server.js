// Zero-dependency HTTP server (Node 18+). Optional: `npm i @anthropic-ai/sdk` + ANTHROPIC_API_KEY to enable the AI tier.
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const db = require('./src/db');
const { extract, learn, forget, aiAvailable, MODEL } = require('./src/extractor');
const { price } = require('./src/pricing');
const invoice = require('./src/invoice');
const intake = require('./src/intake');

const PORT = process.env.PORT || 4000;
const FRONTEND = path.join(__dirname, '..', 'frontend');
const SLA_MIN = 60;
const ALERT_MIN = 40;    // ping the owner
const ESCALATE_MIN = 55; // escalate to team lead

// Every response first writes pending changes to storage (Redis on Vercel)
const json = async (res, code, body) => { await db.flush(); res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
const html = async (res, code, body) => { await db.flush(); res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(body); };
// Public address of this app, used in the links inside client emails
const baseUrl = (req) => (process.env.PUBLIC_URL || `${(req.headers['x-forwarded-proto'] || 'http').split(',')[0]}://${req.headers['x-forwarded-host'] || req.headers.host}`).replace(/\/$/, '');
const tokenOf = (q) => (q.token ||= crypto.randomBytes(16).toString('hex'));
const clientLinks = (q, base) => ({
  accept: `${base}/api/public/accept/${q.id}?t=${tokenOf(q)}`,
  view: `${base}/api/public/doc/${q.id}?t=${tokenOf(q)}`,
});
const readBody = (req) => new Promise((ok, bad) => {
  let s = ''; req.on('data', (c) => { s += c; if (s.length > 1e6) req.destroy(); });
  req.on('end', () => { try { ok(s ? JSON.parse(s) : {}); } catch (e) { bad(Object.assign(new Error('Invalid JSON body'), { code: 400 })); } });
});
const bad = (msg) => Object.assign(new Error(msg), { code: 400 });
const readRaw = (req) => new Promise((ok) => { let s = ''; req.on('data', (c) => { s += c; if (s.length > 2e6) req.destroy(); }); req.on('end', () => ok(s)); });
// Our own sender address, so a bounce or auto-reply to our emails is never quoted
const OWN_FROM = (String(process.env.EMAIL_FROM || '').match(/<([^>]+)>/)?.[1] || process.env.EMAIL_FROM || 'onboarding@resend.dev').toLowerCase();
const findQuote = (id) => db.load().quotes.find((q) => q.id === id);
const now = () => new Date().toISOString();
const log = (q, type, text) => { (q.events ||= []).push({ at: now(), type, text }); };
const reprice = (q) => { q.pricing = price({ items: q.extraction.items, complexity: q.extraction.complexity, urgency: q.extraction.urgency, returning: q.client.returning }, db.getRateCard()); };
const LANE = { 'cache-exact': 'exact cache', 'cache-similar': 'similar past quote', rules: 'keyword rules', 'rules-lowconf': 'keyword rules (low confidence)', ai: 'AI', catalog: 'catalog selection' };

// Standard = registered catalog picks or a repeat of a past quote. Dynamic = scope read from a free-text message.
const kindOf = (src) => (src === 'catalog' || src === 'cache-exact' || src === 'cache-similar' ? 'standard' : 'dynamic');

function decide(q, rc) {
  const lowConf = q.extraction.confidence < rc.autoSend.minConfidence || q.extraction.source === 'rules-lowconf';
  const big = q.pricing.total > rc.autoSend.maxTotal;
  const empty = !q.pricing.lines.some((l) => !l.overhead);
  if (empty) return { status: 'needs_review', reason: 'No catalog items found in the message' };
  if (lowConf) return { status: 'needs_review', reason: `Confidence ${Math.round(q.extraction.confidence * 100)}% is below the ${Math.round(rc.autoSend.minConfidence * 100)}% auto-send bar` };
  if (big) return { status: 'needs_review', reason: `Total is above the ₹${rc.autoSend.maxTotal.toLocaleString('en-IN')} auto-send limit` };
  if (!q.client.email) return { status: 'needs_review', reason: 'Client email is missing' };
  return { status: 'ready', reason: 'Confident match within limits' };
}

async function sendQuote(q, by, base) {
  q.sendCount = (q.sendCount || 0) + 1;
  q.delivery = await invoice.sendQuoteEmail(q, clientLinks(q, base));
  q.status = 'sent';
  q.sentAt = now();
  q.sentBy = by;
  q.minutesToSend = +((new Date(q.sentAt) - new Date(q.createdAt)) / 60000).toFixed(2);
  log(q, 'sent', by === 'auto' ? `Sent automatically to ${q.client.email}` : `Approved and sent to ${q.client.email}`);
}

function validItems(items, rc) {
  if (!Array.isArray(items)) return [];
  const ids = new Set(rc.catalog.map((c) => c.id));
  return items.filter((i) => ids.has(i.id)).map((i) => ({ id: i.id, qty: Math.max(0, Math.round(Number(i.qty) || 0)) })).filter((i) => i.qty > 0);
}

async function createQuote(body, base) {
  const t0 = Date.now();
  const rc = db.getRateCard();
  const name = String(body.name || '').trim();
  const email = String(body.email || '').trim();
  if (!name) throw bad('Client name is required');
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw bad('That email address does not look right');

  let extraction;
  let text = String(body.text || '').trim();
  if (body.mode === 'catalog') {
    const items = validItems(body.items, rc);
    if (!items.length) throw bad('Pick at least one catalog item');
    extraction = { items, complexity: ['low', 'medium', 'high'].includes(body.complexity) ? body.complexity : 'medium', urgency: body.urgency === 'rush' ? 'rush' : 'normal', confidence: 1, summary: '', unmatched: [], source: 'catalog' };
    if (!text) text = items.map((i) => `${i.qty} × ${rc.catalog.find((c) => c.id === i.id).name}`).join(', ');
  } else {
    if (text.length < 10) throw bad('Describe the requirement in at least one sentence');
    extraction = await extract(text);
  }

  const q = {
    id: Math.random().toString(36).slice(2, 10),
    number: db.nextQuoteNumber(),
    createdAt: now(),
    client: { name, email, company: String(body.company || '').trim(), returning: !!body.returning },
    source: body.source || 'form',
    mode: body.mode === 'catalog' ? 'catalog' : 'message',
    kind: kindOf(extraction.source),
    text,
    extraction,
    events: [],
    processingMs: 0,
  };
  reprice(q);
  log(q, 'received', `Inquiry received from ${q.client.name} via ${({ form: 'website form', call: 'call notes', email: 'email', whatsapp: 'WhatsApp', manual: 'manual entry' })[q.source] || q.source}`);
  log(q, 'priced', `Scope read by ${LANE[extraction.source] || extraction.source}, priced at ₹${q.pricing.total.toLocaleString('en-IN')}`);
  const d = decide(q, rc);
  q.status = d.status; q.reason = d.reason;
  if (d.status === 'ready' && body.autoSend !== false) {
    try {
      await sendQuote(q, 'auto', base);
      learn(q.text, q.extraction.items, q.extraction.complexity, q.extraction.urgency);
    } catch (e) {
      q.status = 'needs_review'; q.reason = e.message;
      log(q, 'held', `Held for review: ${e.message}`);
    }
  } else if (d.status === 'needs_review') {
    log(q, 'held', `Held for review: ${d.reason}`);
  }
  q.processingMs = Date.now() - t0;
  db.load().quotes.unshift(q);
  db.save();
  return q;
}

// SLA stage for quotes that have not been sent yet
function slaOf(q) {
  if (q.sentAt) return { stage: q.minutesToSend <= SLA_MIN ? 'met' : 'missed', minutes: q.minutesToSend };
  if (!['needs_review', 'ready'].includes(q.status)) return { stage: 'closed' };
  const mins = (Date.now() - new Date(q.createdAt).getTime()) / 60000;
  const stage = mins >= SLA_MIN ? 'overdue' : mins >= ESCALATE_MIN ? 'escalated' : mins >= ALERT_MIN ? 'alert' : 'on_track';
  return { stage, minutes: +mins.toFixed(1), left: +(SLA_MIN - mins).toFixed(1) };
}
const withSla = (q) => ({ ...q, kind: q.kind || kindOf(q.extraction.source), sla: slaOf(q) });

function stats() {
  const s = db.load();
  const qs = s.quotes;
  const live = qs.filter((q) => q.status !== 'discarded');
  const by = (src) => live.filter((q) => q.extraction.source === src).length;
  const sent = qs.filter((q) => q.sentAt);
  const open = qs.filter((q) => ['needs_review', 'ready'].includes(q.status));
  const sum = (list) => list.reduce((a, q) => a + q.pricing.total, 0);
  const accepted = qs.filter((q) => q.acceptedAt);
  return {
    total: qs.length,
    sent: sent.length,
    pending: open.length,
    atRisk: open.filter((q) => ['alert', 'escalated', 'overdue'].includes(slaOf(q).stage)).length,
    avgMinutesToSend: sent.length ? +(sent.reduce((a, q) => a + q.minutesToSend, 0) / sent.length).toFixed(2) : null,
    withinSla: sent.filter((q) => q.minutesToSend <= SLA_MIN).length,
    byStatus: Object.fromEntries(['needs_review', 'ready', 'sent', 'accepted', 'paid', 'discarded'].map((k) => [k, qs.filter((q) => q.status === k).length])),
    byKind: { standard: qs.filter((q) => (q.kind || kindOf(q.extraction.source)) === 'standard').length, dynamic: qs.filter((q) => (q.kind || kindOf(q.extraction.source)) === 'dynamic').length },
    value: { quoted: sum(qs.filter((q) => q.status !== 'discarded')), accepted: sum(accepted), paid: qs.filter((q) => q.paidAt).reduce((a, q) => a + (q.paidAmount || 0), 0) },
    sources: { catalog: by('catalog'), cacheExact: by('cache-exact'), cacheSimilar: by('cache-similar'), rules: by('rules') + by('rules-lowconf'), ai: by('ai') },
    aiUsage: s.aiUsage,
    cacheEntries: s.cache.length,
    aiEnabled: aiAvailable(),
    email: invoice.emailMode,
    inbound: !!process.env.RESEND_WEBHOOK_SECRET,
    storage: db.storage,
    model: MODEL,
    slaMinutes: SLA_MIN, alertMinutes: ALERT_MIN, escalateMinutes: ESCALATE_MIN,
  };
}

function updateRateCard(body) {
  const rc = db.getRateCard();
  const num = (v, name) => { const n = Number(v); if (!Number.isFinite(n) || n < 0) throw bad(`${name} must be a positive number`); return n; };
  if (body.rates) for (const [k, v] of Object.entries(body.rates)) if (k in rc.rates) rc.rates[k] = num(v, `Rate for ${k}`);
  if (body.overheads) for (const [k, v] of Object.entries(body.overheads)) if (k in rc.overheads) rc.overheads[k] = num(v, k);
  if (body.gstPercent != null) rc.gstPercent = num(body.gstPercent, 'GST');
  if (body.autoSend) {
    if (body.autoSend.minConfidence != null) { const c = num(body.autoSend.minConfidence, 'Confidence'); if (c > 1) throw bad('Confidence must be between 0 and 1'); rc.autoSend.minConfidence = c; }
    if (body.autoSend.maxTotal != null) rc.autoSend.maxTotal = num(body.autoSend.maxTotal, 'Auto-send limit');
  }
  if (body.catalog) {
    if (!Array.isArray(body.catalog) || !body.catalog.length) throw bad('The catalog needs at least one item');
    const seen = new Set();
    rc.catalog = body.catalog.map((c) => {
      const name = String(c.name || '').trim();
      if (!name) throw bad('Every catalog item needs a name');
      let id = String(c.id || name).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || 'item';
      while (seen.has(id)) id += '_2';
      seen.add(id);
      const hours = {};
      for (const role of ['dev', 'design']) { const h = num(c.hours?.[role] ?? 0, `${name} ${role} hours`); if (h > 0) hours[role] = h; }
      if (!Object.keys(hours).length) throw bad(`${name} needs some dev or design hours`);
      const keywords = (Array.isArray(c.keywords) ? c.keywords : String(c.keywords || '').split(',')).map((k) => String(k).trim().toLowerCase()).filter(Boolean);
      return { id, name, unit: String(c.unit || 'unit').trim() || 'unit', defaultQty: Math.max(1, Math.round(num(c.defaultQty ?? 1, 'Default quantity'))), hours, keywords };
    });
  }
  db.saveRateCard(rc);
  return rc;
}

// Client accepted (from the email link, or the team marked it): raise the tax invoice and email it
async function acceptQuote(q, by, base) {
  q.status = 'accepted';
  q.acceptedAt = now();
  q.acceptedBy = by;
  q.invoiceNumber = db.nextInvoiceNumber();
  log(q, 'accepted', by === 'client' ? `Client accepted from the email. Tax invoice ${q.invoiceNumber} created` : `Marked accepted. Tax invoice ${q.invoiceNumber} created`);
  await emailInvoice(q, base);
}
async function emailInvoice(q, base) {
  try {
    q.invoiceDelivery = await invoice.sendInvoiceEmail(q, clientLinks(q, base));
    log(q, 'sent', `Tax invoice ${q.invoiceNumber} emailed to ${q.client.email}`);
  } catch (e) {
    q.invoiceDelivery = { error: e.message, at: now() };
    log(q, 'held', `Tax invoice not emailed: ${e.message}`);
  }
}

async function quoteAction(q, action, req, base) {
  if (action === 'approve') {
    if (!['needs_review', 'ready'].includes(q.status)) throw bad('Only drafts can be sent');
    if (!q.client.email) throw bad('Add the client email before sending');
    if (!q.pricing.lines.some((l) => !l.overhead)) throw bad('Add at least one item before sending');
    await sendQuote(q, 'reviewer', base);
    learn(q.text, q.extraction.items, q.extraction.complexity, q.extraction.urgency); // the approved scope feeds the cache
  } else if (action === 'accept') {
    if (q.status !== 'sent') throw bad('Only a sent quotation can be accepted');
    await acceptQuote(q, 'team', base);
  } else if (action === 'resend-invoice') {
    if (!q.invoiceNumber) throw bad('This quote has no tax invoice yet');
    await emailInvoice(q, base);
  } else if (action === 'pay') {
    if (!['accepted', 'sent'].includes(q.status)) throw bad('Record payment on a sent or accepted quote');
    const b = await readBody(req);
    const amount = Math.round(Number(b.amount));
    if (!Number.isFinite(amount) || amount <= 0) throw bad('Enter the amount received');
    const balance = q.pricing.total - (q.paidAmount || 0);
    if (amount > balance) throw bad(`That is more than the balance due of ₹${balance.toLocaleString('en-IN')}`);
    if (q.status === 'sent') await acceptQuote(q, 'payment', base);
    q.paidAmount = (q.paidAmount || 0) + amount;
    q.payments = [...(q.payments || []), { at: now(), amount, ref: String(b.ref || '').slice(0, 60) }];
    log(q, 'paid', `Payment of ₹${amount.toLocaleString('en-IN')} recorded${b.ref ? ` (${String(b.ref).slice(0, 60)})` : ''}`);
    if (q.paidAmount >= q.pricing.total) { q.status = 'paid'; q.paidAt = now(); log(q, 'paid', 'Fully paid'); }
  } else if (action === 'discard') {
    if (!['needs_review', 'ready'].includes(q.status)) throw bad('Only drafts can be discarded');
    q.status = 'discarded';
    forget(q.text); // a discarded brief should not be reused for later quotes
    log(q, 'discarded', 'Draft discarded');
  } else if (action === 'reopen') {
    if (q.status !== 'discarded') throw bad('Only discarded drafts can be reopened');
    q.status = 'needs_review';
    log(q, 'held', 'Draft reopened for review');
  } else {
    return false;
  }
  db.save();
  return true;
}

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

// ---------- Automatic intake: client enquiry form and inbound email ----------
async function intakeRoute(req, res, p, url, base) {
  // Public enquiry form (frontend/enquiry.html): the client types their own details and requirement
  if (p === '/api/public/enquiry' && req.method === 'POST') {
    const b = await readBody(req);
    if (b.website) { await json(res, 200, { ok: true }); return true; } // honeypot field, filled only by bots
    if (!String(b.email || '').trim()) throw bad('Please add your email so we can send the quotation');
    const q = await createQuote({ name: b.name, email: b.email, company: b.company, source: 'form', text: b.text }, base);
    await json(res, 201, { ok: true, number: q.number, status: q.status === 'sent' ? 'sent' : 'review', email: q.client.email });
    return true;
  }
  // Resend inbound email webhook (event email.received)
  if (p === '/api/intake/resend' && req.method === 'POST') {
    const raw = await readRaw(req);
    intake.verifySvix(raw, req.headers);
    const evt = JSON.parse(raw);
    if (evt.type !== 'email.received') { await json(res, 200, { ignored: evt.type }); return true; }
    const d = evt.data || {};
    const store = db.load();
    store.inbound ||= [];
    if (store.inbound.includes(d.email_id)) { await json(res, 200, { duplicate: true }); return true; } // Resend retries
    const mail = await intake.fetchReceived(d.email_id);
    const from = mail.headers?.from || mail.from || d.from;
    const result = await quoteFromEmail({ from, subject: mail.subject || d.subject, text: mail.text, html: mail.html }, base);
    store.inbound = [d.email_id, ...store.inbound].slice(0, 300);
    db.save();
    await json(res, 200, result);
    return true;
  }
  // Generic forwarder: POST {from, subject, text|html} with header x-intake-secret
  if (p === '/api/intake/email' && req.method === 'POST') {
    intake.checkSecret(req.headers, url);
    const b = await readBody(req);
    await json(res, 200, await quoteFromEmail({ from: b.name ? `${b.name} <${b.from}>` : b.from, subject: b.subject, text: b.text, html: b.html }, base));
    return true;
  }
  return false;
}

async function quoteFromEmail(mail, base) {
  const body = intake.inquiryFromEmail(mail);
  if (!body.email || body.email === OWN_FROM || /mailer-daemon|no-?reply|postmaster/i.test(body.email)) return { ignored: 'automated sender' };
  if (body.text.length < 10) return { ignored: 'empty message' };
  const q = await createQuote(body, base);
  return { number: q.number, status: q.status, reason: q.reason };
}

// ---------- Client-facing pages (links in the emails) ----------
// GET shows the quote with an Accept button; only the POST accepts, so mail scanners that open links cannot accept by mistake.
async function publicRoute(req, res, p, url, base) {
  const m = p.match(/^\/api\/public\/(accept|doc)\/(\w+)$/);
  if (!m) return false;
  const q = findQuote(m[2]);
  const t = url.searchParams.get('t') || '';
  const ok = q && q.token && t.length === q.token.length && crypto.timingSafeEqual(Buffer.from(t), Buffer.from(q.token));
  const { esc, inr, clientPage } = invoice;
  if (!ok) { await html(res, 404, clientPage('Link not valid', '<h1>This link is not valid</h1><p class=muted>Please use the latest email we sent you, or reply to it and we will help.</p>')); return true; }
  if (m[1] === 'doc') { await html(res, 200, invoice.render(q)); return true; }
  const view = clientLinks(q, base).view;
  if (req.method === 'POST' && q.status === 'sent') await acceptQuote(q, 'client', base);
  let body;
  if (['accepted', 'paid'].includes(q.status)) {
    const mailed = q.invoiceDelivery && !q.invoiceDelivery.error;
    body = `<h1>Thank you, ${esc(q.client.name)}</h1><p class=muted>Quotation ${esc(q.number)} is accepted.</p>
      <div class=big>Tax invoice ${esc(q.invoiceNumber)}</div><p>${inr(q.pricing.total)} including GST.${mailed ? ` A copy has been emailed to ${esc(q.client.email)}.` : ''}</p>
      <p><a class=b href="${esc(view)}">View or download invoice</a></p>`;
  } else if (q.status === 'sent') {
    body = `<h1>Quotation ${esc(q.number)}</h1><p class=muted>For ${esc(q.client.name)}${q.client.company ? ', ' + esc(q.client.company) : ''}</p>
      <div class=big>${inr(q.pricing.total)}</div><p class=muted>Including ${q.pricing.gstPercent}% GST · about ${q.pricing.timelineWeeks} week(s) · 40% advance, 40% on beta, 20% on go-live</p>
      <form method=post><button type=submit>Accept quotation</button> &nbsp;<a class="b b2" href="${esc(view)}">View full quotation</a></form>
      <p class=muted style="font-size:13px;margin-top:16px">Accepting creates your tax invoice and emails it to ${esc(q.client.email)}.</p>`;
  } else {
    body = `<h1>Quotation ${esc(q.number)}</h1><p class=muted>This quotation can no longer be accepted online. Please reply to our email and we will help.</p>`;
  }
  await html(res, 200, clientPage(`Quotation ${q.number}`, body));
  return true;
}

async function handler(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  const base = baseUrl(req);
  try {
    if (p.startsWith('/api/')) await db.init();
    if (await publicRoute(req, res, p, url, base)) return;
    if (await intakeRoute(req, res, p, url, base)) return;
    if (p === '/api/inquiries' && req.method === 'POST') return json(res, 201, withSla(await createQuote(await readBody(req), base)));
    if (p === '/api/quotes' && req.method === 'GET') return json(res, 200, db.load().quotes.map(withSla));
    if (p === '/api/stats') return json(res, 200, stats());
    if (p === '/api/price' && req.method === 'POST') { // live estimate, nothing saved
      const b = await readBody(req); const rc = db.getRateCard();
      return json(res, 200, price({ items: validItems(b.items, rc), complexity: ['low', 'medium', 'high'].includes(b.complexity) ? b.complexity : 'medium', urgency: b.urgency === 'rush' ? 'rush' : 'normal', returning: !!b.returning }, rc));
    }
    if (p === '/api/ratecard' && req.method === 'GET') return json(res, 200, db.getRateCard());
    if (p === '/api/ratecard' && req.method === 'PUT') return json(res, 200, updateRateCard(await readBody(req)));
    const m = p.match(/^\/api\/quotes\/(\w+)(?:\/([\w-]+))?$/);
    if (m) {
      const q = findQuote(m[1]);
      if (!q) return json(res, 404, { error: 'Quote not found' });
      const action = m[2];
      if (!action && req.method === 'GET') return json(res, 200, withSla(q));
      if (!action && req.method === 'PUT') { // reviewer edits client, items, complexity or urgency -> reprice
        if (!['needs_review', 'ready'].includes(q.status)) throw bad('A sent quotation can no longer be edited');
        const b = await readBody(req);
        const rc = db.getRateCard();
        if (b.items) q.extraction.items = validItems(b.items, rc);
        if (['low', 'medium', 'high'].includes(b.complexity)) q.extraction.complexity = b.complexity;
        if (['normal', 'rush'].includes(b.urgency)) q.extraction.urgency = b.urgency;
        if (b.client) {
          const e = String(b.client.email ?? q.client.email).trim();
          if (e && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw bad('That email address does not look right');
          q.client = { ...q.client, ...b.client, email: e };
        }
        reprice(q);
        q.edited = true;
        const last = q.events?.[q.events.length - 1];
        if (!last || last.type !== 'edited') log(q, 'edited', 'Edited by reviewer');
        else last.at = now();
        db.save(); return json(res, 200, withSla(q));
      }
      if (action === 'invoice') return html(res, 200, invoice.render(q));
      if (req.method === 'POST' && await quoteAction(q, action, req, base)) return json(res, 200, withSla(q));
    }
    if (p.startsWith('/api/')) return json(res, 404, { error: 'Not found' });
    // static frontend
    const file = path.join(FRONTEND, p === '/' ? 'index.html' : path.normalize(p).replace(/^([\\/])+/, ''));
    if (!file.startsWith(FRONTEND) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': (MIME[path.extname(file)] || 'text/plain') + '; charset=utf-8', 'Cache-Control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    json(res, [400, 401, 502].includes(e.code) ? e.code : 500, { error: e.message }).catch(() => {});
  }
}

module.exports = handler; // used by api/index.js on Vercel

if (require.main === module) {
  http.createServer(handler).listen(PORT, () => console.log(`Invoice automation running on http://localhost:${PORT}  (AI tier: ${aiAvailable() ? MODEL : 'off - rules + cache only'}, email: ${invoice.emailMode}, storage: ${db.storage})`));
}
