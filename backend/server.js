// Zero-dependency HTTP server (Node 18+). AI reader: OPENROUTER_API_KEY (free models), or `npm i @anthropic-ai/sdk` + ANTHROPIC_API_KEY.
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const db = require('./src/db');
const spaces = require('./src/workspaces');
const { aiBudget, rulesExtract, extract, learn, forget, aiAvailable, MODEL, askJson, briefNotes } = require('./src/extractor');
const { adminText } = require('./src/safetext');
const { price, parseDiscount } = require('./src/pricing');
const templates = require('./src/templates');
const invoice = require('./src/invoice');
const intake = require('./src/intake');
const sec = require('./src/security');
const accounts = require('./src/accounts');
const authorization = require('./src/authorization');
const urls = require('./src/urls');
const ops = require('./src/operations');
const ledger = require('./src/ledger');
const outbox = require('./src/outbox');
const pay = require('./src/payments');
const reminders = require('./src/reminders');
const adminMail = require('./src/admin-mfa');
const demoDelivery = () => process.env.NODE_ENV === 'test' && process.env.QD_DEMO_MAIL === 'preview';
const reports = require('./src/exports');
const bankFeed = require('./src/bank-feed');
const working = require('./src/provisional');
const quoteTools = require('./src/quote-tools');
const business = require('./src/business');
const archives = require('./src/archives');
const documents = require('./src/document-access');
const { documentPdf } = require('./src/pdf');
const { checkEmail, suppress } = require('./src/emailcheck');

const PORT = process.env.PORT || 4000;
const FRONTEND = path.join(__dirname, '..', 'frontend');
// Use the same script policy for local pages as for the hosted frontend.
const staticHeaders = require('../vercel.json').headers.find(group =>
  group.headers.some(header => header.key === 'Content-Security-Policy')).headers;
// Provider QR images allowed by urls.qrImage(); keep both lists in step.
const QR_IMAGE_HOSTS = 'https://rzp.io https://*.rzp.io https://*.razorpay.com https://*.razorpaycdn.com';
const FRONTEND_HEADERS = Object.fromEntries(staticHeaders.map(({ key, value }) => [key, value]));
const SLA_MIN = 60;
const ALERT_MIN = 40;    // ping the owner
const ESCALATE_MIN = 55; // escalate to team lead

// Every response first saves pending changes and frees the write lock (db.settle): a serverless
// host may pause the process once the response is sent, so nothing is left for afterwards.
const SECURE = { 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'Permissions-Policy': 'camera=(), microphone=(), geolocation=()' };
const json = async (res, code, body) => {
  await db.settle(code, body?.step ? 'Verification requested' : '');
  const result = typeof body === 'function' ? body() : body;
  res.writeHead(code, { ...SECURE, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(result));
};
// Server-made pages: only our own inline scripts run (each gets this response's nonce); all client data is escaped
const html = async (res, code, page, referrerPolicy = 'no-referrer') => {
  const nonce = crypto.randomBytes(18).toString('base64');
  // Only the two trusted page templates can insert a script nonce. Never
  // grant one by rewriting script tags in already assembled HTML.
  await db.settle(code);
  const body = typeof page === 'function' ? page(nonce) : page;
  res.writeHead(code, { ...SECURE, 'Referrer-Policy': referrerPolicy, 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
    'Content-Security-Policy': `default-src 'self'; script-src 'nonce-${nonce}'; script-src-attr 'none'; object-src 'none'; style-src 'self'; font-src 'self'; img-src 'self' data: ${QR_IMAGE_HOSTS}; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'` });
  res.end(body);
};
function clientLinks(q, base) {
  const token = q.token ||= crypto.randomBytes(16).toString('hex');
  if (!/^\w+$/.test(q.id) || !/^[a-f0-9]{32}$/.test(token)) throw bad('Invalid document reference');
  const link = page => {
    const url = new URL(`/api/public/${page}/${q.id}`, base);
    url.searchParams.set('t', token);
    return url.href;
  };
  return { accept: link('accept'), view: link('doc'), pay: link('pay') };
}
// Count bytes before decoding so split UTF-8 characters remain intact for signatures.
function readBytes(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    req.on('error', () => reject(Object.assign(new Error('Request interrupted'), { code: 400 })));
    req.on('aborted', () => reject(Object.assign(new Error('Request interrupted'), { code: 400 })));
    req.on('data', chunk => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += buf.length;
      if (bytes > limit) {
        chunks.length = 0;
        reject(Object.assign(new Error('Request too large'), { code: 413 }));
      } else chunks.push(buf);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}
const bad = sec.bad;
// The least an address must look like before it is stored, even when the full check fails:
// one @, a dot in the domain, and no spaces, quotes or angle brackets.
const PLAIN_EMAIL = /^[^\s@<>"'`(),;:\\[\]]{1,64}@[^\s@<>"'`(),;:\\[\]]{1,253}\.[^\s@<>"'`(),;:\\[\]]{2,}$/;
async function readBody(req, validate = sec.sanitize) {
  const raw = await readBytes(req, 1000000);
  const type = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (raw && type !== 'application/json') throw bad('Expected JSON');
  let body;
  try { body = JSON.parse(raw || '{}'); } catch { throw bad('Invalid JSON body'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad('Expected a JSON object');
  return validate(body);
}
const readRaw = req => readBytes(req, 2000000);
// Our own sender address, so a bounce or auto-reply to our emails is never quoted
const OWN_FROM = (String(process.env.EMAIL_FROM || '').match(/<([^>]+)>/)?.[1] || process.env.EMAIL_FROM || 'onboarding@resend.dev').toLowerCase();
const findQuote = (id) => db.load().quotes.find((q) => q.id === id);
const now = () => new Date().toISOString();
async function sendDocumentPdf(res, q, url) {
  const format = url.searchParams.getAll('format');
  if (format.length !== 1 || format[0] !== 'pdf') throw bad('Choose PDF.', 400);
  await db.settle(); // Release the workspace snapshot before rendering a document.
  const data = invoice.documentData(pay.displaySnapshot(q));
  const bytes = await documentPdf(data, invoice.inr);
  const name = `${data.number.replace(/[^\w-]+/g, '-')}.pdf`;
  res.writeHead(200, {
    ...SECURE, 'Content-Type': 'application/pdf', 'Content-Length': bytes.length,
    'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store',
  });
  return res.end(bytes);
}
const log = (q, type, text) => { (q.events ||= []).push({ at: now(), type, text }); };
function reprice(q, gstMode = q.pricing?.gstMode) {
  const { items, custom, complexity, urgency } = q.extraction;
  q.pricing = price({ items, custom, complexity, urgency, returning: q.client.returning,
    adjustment: q.adjustment, gstMode }, db.getRateCard());
}
const LANE = { 'cache-exact': 'exact cache', 'cache-similar': 'similar past quote', rules: 'keyword rules', 'rules-lowconf': 'keyword rules (low confidence)', ai: 'AI', catalog: 'catalog selection' };

// Standard = registered catalog picks or a repeat of a past quote. Dynamic = scope read from a free-text message.
const kindOf = (src) => (src === 'catalog' || src === 'cache-exact' || src === 'cache-similar' ? 'standard' : 'dynamic');

// A high-value enquiry stays editable and reviewable; archiving is not deletion.
// This ceiling also protects deployments with an older, higher saved rate-card limit.
const HIGH_VALUE_CEILING = 200000;
const aboveCeiling = q => q.pricing.total > HIGH_VALUE_CEILING;
const archiveReason = 'Above ₹2,00,000: held in Archive for manual approval';
const reviewBucket = q => ['needs_review', 'ready'].includes(q.status)
  ? (aboveCeiling(q) ? 'archive' : 'review') : null;

function decide(q, rc) {
  if (aboveCeiling(q)) return { status: 'needs_review', reason: archiveReason };
  const scope = scopeChecks(q, rc);
  if (scope.length) return { status: 'needs_review', reason: scope[0] };
  const lowConf = q.extraction.confidence < rc.autoSend.minConfidence || q.extraction.source === 'rules-lowconf';
  const big = q.pricing.total > rc.autoSend.maxTotal;
  const empty = q.pricing.total < 1 || !q.pricing.lines.some((l) => !l.overhead);
  if (empty) return { status: 'needs_review', reason: 'No catalog items found in the message' };
  if (lowConf) return { status: 'needs_review', reason: `Confidence ${Math.round(q.extraction.confidence * 100)}% is below the ${Math.round(rc.autoSend.minConfidence * 100)}% auto-send bar` };
  const missing = (q.extraction.unmatched || []).filter(Boolean);
  if (missing.length) return { status: 'needs_review', reason: `Not in the rate card yet, price it by hand: ${missing.slice(0, 3).join(', ')}` };
  if (big) return { status: 'needs_review', reason: `Total is above the ₹${rc.autoSend.maxTotal.toLocaleString('en-IN')} auto-send limit` };
  if (!q.client.email) return { status: 'needs_review', reason: 'Client email is missing' };
  return { status: 'ready', reason: 'Confident match within limits' };
}

async function sendQuote(q, by, base) {
  if (by === 'auto' && aboveCeiling(q)) throw bad(archiveReason);
  const chk = await checkEmail(q.client.email);
  if (!chk.ok) throw bad(chk.reason);
  if (!q.sentAt) q.terms = pay.currentTerms(db.getRateCard()); // the terms the client is shown are the terms that apply
  q.sendCount = (q.sendCount || 0) + 1;
  q.delivery = await invoice.sendQuoteEmail(q, clientLinks(q, base));
  q.status = 'sent';
  q.sentAt = now();
  q.sentBy = by;
  q.minutesToSend = +((new Date(q.sentAt) - new Date(q.createdAt)) / 60000).toFixed(2);
  log(q, 'info', by === 'auto' ? 'Quotation published automatically' : 'Quotation approved and published');
}

function checkedUnitPrice(value, qty) {
  if (!Number.isSafeInteger(value) || value < 1 || value * qty > 1e8) {
    throw bad('Use a positive whole-rupee price. Each line must be at most ₹10,00,00,000.');
  }
  return value;
}

// Manual pricing is granted by the admin route, never by a submitted role or flag.
function validItems(items, rc, manualPricing = false) {
  if (!Array.isArray(items)) return [];
  const ids = new Set(rc.catalog.map(c => c.id));
  if (items.length > 100) throw bad('Limit each quotation to 100 catalogue services');
  const valid = [];
  for (const item of items) {
    if (!ids.delete(item?.id)) throw bad('Choose a current service only once.');
    const qty = Number(item.qty);
    if (!Number.isSafeInteger(qty) || qty < 0 || qty > 1000) throw bad('Choose a whole quantity up to 1,000');
    if (!qty) continue; // zero removes a line in the draft editor
    const line = { id: item.id, qty };
    if (manualPricing && item.unitPrice != null) line.unitPrice = checkedUnitPrice(item.unitPrice, qty);
    valid.push(line);
  }
  return valid;
}

// Keep amount as the total for existing drafts, invoices and approved copies.
function customLines(rows, rc) {
  if (rows == null) return [];
  if (!Array.isArray(rows) || rows.length > 20) throw bad('Use up to 20 custom items per quote.');
  const used = new Set(rc.catalog.map(item => item.id));
  return rows.map(row => {
    const description = sec.cleanLine(row?.description, 120);
    if (typeof row.description !== 'string' || !description || row.description.trim().length > 120) throw bad('Enter an item name of up to 120 characters.');
    const id = row.id ?? `custom_${crypto.randomBytes(8).toString('hex')}`;
    if (typeof id !== 'string' || !/^custom_\w{1,20}$/.test(id) || used.has(id)) throw bad('Choose each custom line only once.');
    used.add(id);
    const qty = row.qty ?? 1;
    if (!Number.isSafeInteger(qty) || qty < 1 || qty > 1000) throw bad('Enter a whole quantity from 1 to 1,000.');
    const unit = sec.cleanLine(row.unit, 30) || 'lot';
    const rate = checkedUnitPrice(row.unitPrice ?? (row.amount / qty), qty);
    return { id, description, unit, qty, amount: rate * qty };
  });
}

// Client details entered by a team member in New quote.
const onboardingChoices = {
  clientType: ['Individual', 'Startup', 'Small business', 'Enterprise', 'Nonprofit', 'Agency'],
  platform: ['Website', 'Android', 'iOS', 'Android and iOS', 'Web and mobile', 'Internal tool'],
  scale: ['Up to 100 users', '101–1,000 users', '1,001–10,000 users', 'More than 10,000 users'],
  readiness: ['Content ready', 'Some content ready', 'Need content and design', 'Not applicable'],
  hosting: ['Existing hosting', 'Railway', 'Vercel', 'Other managed hosting'],
  database: ['Existing database', 'Supabase', 'Managed PostgreSQL', 'No database'],
  storage: ['Google Drive', 'Private object storage', 'Existing file store', 'No file storage'],
  deliveryNetwork: ['Public assets via CDN', 'Existing CDN', 'No CDN'],
  retention: ['Daily backups', 'Weekly backups', 'Time-limited non-financial files', 'Keep existing policy'],
  goal: ['New project', 'Improve existing work', 'Migration', 'Consultation'],
  budget: ['Below ₹25,000', '₹25,000–₹1 lakh', '₹1–2 lakh', 'Over ₹2 lakh'],
  timeline: ['Within 2 weeks', '2–4 weeks', '1–3 months', 'Flexible'],
  contact: ['Email', 'Phone', 'WhatsApp'],
};
// Staff drafts can include these buyer fields but cannot set prices or discounts.
function clientAnswers(b) {
  const allowed = [...Object.keys(onboardingChoices), 'phone', 'city', 'category', 'serviceId', 'units', 'selections'];
  return Object.fromEntries(allowed.map(key => [key, b[key]]));
}
// Read bill-to details only from an administrator's draft, never from matching
// keywords or a price suggestion. Format validation is not GST registration proof.
function buyerBilling(input) {
  const gstin = String(input.buyerGstin || '').trim().toUpperCase();
  if (gstin && !/^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/.test(gstin)) {
    throw bad('Enter a 15-character client GSTIN or leave it blank.');
  }
  return { buyerGstin: gstin, billingAddress: sec.cleanLine(input.billingAddress, 220) };
}
function onboarding(b, rc) {
  const answers = {};
  for (const [key, options] of Object.entries(onboardingChoices)) {
    if (!b[key]) continue;
    if (!options.includes(b[key])) throw bad(`Choose a listed ${key} option`);
    answers[key] = b[key];
  }
  const phone = String(b.phone || '').replace(/[\s()-]/g, '');
  if (phone && !/^\+?\d{7,15}$/.test(phone)) throw bad('Check the contact number');
  if (answers.contact && answers.contact !== 'Email' && !phone) throw bad('Add a phone number for this contact preference');
  if (phone) answers.phone = phone;
  if (b.city) answers.city = sec.cleanLine(b.city, 70);
  if (b.category) {
    if (!rc.catalog.some(c => c.category === b.category)) throw bad('Choose a current service category');
    answers.category = b.category;
  }
  if (b.serviceId) {
    const c = rc.catalog.find(c => c.id === b.serviceId);
    if (!c || (b.category && c.category !== b.category)) throw bad('Choose a service from this category');
    const qty = Number(b.units || c.defaultQty);
    if (!Number.isSafeInteger(qty) || qty < 1 || qty > 1000) throw bad('Choose a whole quantity between 1 and 1,000');
    Object.assign(answers, { category: c.category, serviceId: c.id, service: c.name, units: qty, unit: c.unit });
  }
  if (b.selections !== undefined) {
    if (b.serviceId || b.category || !Array.isArray(b.selections) || b.selections.length > 12) {
      throw bad('Select up to 12 services, each once.');
    }
    const picks = validItems(b.selections, rc);
    if (picks.length !== b.selections.length || b.selections.some(row => !['number', 'string'].includes(typeof row.qty))) {
      throw bad('Each selected service needs a positive quantity.');
    }
    if (picks.length) {
      answers.selections = picks.map(({ id, qty }) => {
        const { name, unit, category } = rc.catalog.find(c => c.id === id);
        return { id, qty, name, unit, category };
      });
      const primary = answers.selections[0];
      Object.assign(answers, { category: primary.category, serviceId: primary.id, service: primary.name, units: primary.qty, unit: primary.unit });
    }
  }
  return answers;
}

// A catalogue-only preview: no workspace snapshot, provider, saved quote or AI credit.
function scopePreview(input, rc) {
  const text = sec.cleanText(input.text);
  if (text.length < 3 || text.length > 6000) throw bad('Describe the work in 3 to 6,000 characters.');
  const rules = rulesExtract(text, rc);
  const questions = new Set(rules.questions);
  if (rules.items.length > 12) questions.add('Choose the most important services first. Put the rest in your brief.');
  const items = rules.items.slice(0, 12).map(({ id, qty }) => ({ id, qty }));
  // Return suggestions only. A negative, optional or alternative phrase must not add work.
  return { items, questions: [...questions].slice(0, 8), clarify: rules.exclusion || !!questions.size };
}
function scopeChecks(q, rc) {
  const { extraction: e, client } = q;
  const info = client.onboarding || {};
  const questions = new Set(e.questions || []);
  if (e.custom?.length || e.items.some(item => item.unitPrice != null)) questions.add('Confirm the manually entered prices before sending.');
  if (e.source === 'ai') questions.add('Review the assistant’s suggestions before sending.');
  if (e.complexity === 'high') questions.add('High complexity: agree on deliverables and exclusions.');
  const categories = new Set(e.items.map(item => rc.catalog.find(c => c.id === item.id)?.category).filter(Boolean));
  if (categories.size > rc.autoSend.maxCategories) questions.add('More categories than the automatic quoting limit.');
  if (['1,001–10,000 users', 'More than 10,000 users'].includes(info.scale)) questions.add('Confirm peak usage, operating costs and response-time targets.');
  if (info.hosting || info.database || info.storage || info.deliveryNetwork || info.retention) {
    questions.add('Confirm infrastructure preferences, fees, access and retention. Preferences are not additional billable services.');
  }
  if (info.readiness === 'Need content and design') questions.add('Confirm which content and design deliverables are included.');
  if (info.platform) {
    const mobile = e.items.find(item => item.id === 'mobile_app');
    if (['Android and iOS', 'Web and mobile'].includes(info.platform) ||
        (['Android', 'iOS'].includes(info.platform) && (!mobile || mobile.qty !== 1))) {
      questions.add('Confirm target platforms, store releases and device coverage.');
    }
  }
  if (e.items.length > rc.autoSend.maxServices) questions.add('More services than the automatic quoting limit.');
  if ((q.text || '').split(/\s+/).length > rc.autoSend.maxBriefWords) questions.add('Long brief: confirm the deliverables.');
  if (['Migration', 'Consultation'].includes(info.goal)) questions.add('Confirm the scope and source material.');
  if (info.timeline === 'Within 2 weeks' && q.pricing.timelineWeeks > 2) questions.add('The requested deadline is shorter than the estimate.');
  const budget = { 'Below ₹25,000': 24999, '₹25,000–₹1 lakh': 100000, '₹1–2 lakh': 200000 }[info.budget];
  if (budget && q.pricing.total > budget) questions.add('The estimate exceeds the client’s budget range.');
  if (info.category && !e.items.some(i => rc.catalog.find(c => c.id === i.id)?.category === info.category)) {
    questions.add('The chosen category and the brief do not match.');
  }
  for (const item of e.items) {
    const service = rc.catalog.find(c => c.id === item.id);
    if (!service) questions.add('A requested service is no longer listed.');
    else if (service.reviewOnly || item.qty > service.maxAutoQty) questions.add(`Check scope for ${service.name}: ${service.reviewOnly ? 'manual approval required' : 'above the quantity limit'}.`);
  }
  return [...questions];
}

async function createQuote(body, base, { manualPricing = false } = {}) {
  const t0 = Date.now();
  const rc = db.getRateCard();
  const name = sec.cleanLine(body.name, 80);
  const email = String(body.email || '').trim().toLowerCase().slice(0, 254);
  if (!name) throw bad('Client name is required');
  const mailCheck = email ? await checkEmail(email) : null;
  // Validate the recipient before dispatching a quotation.
  if (mailCheck && !mailCheck.ok && (body.strictEmail || !PLAIN_EMAIL.test(email))) throw bad(mailCheck.reason);

  const answers = onboarding(body, rc);
  const billing = manualPricing && (body.buyerGstin || body.billingAddress) ? buyerBilling(body) : {};
  const adjustment = parseDiscount(body.adjustment);
  let extraction;
  let text = sec.cleanText(body.text);
  const picks = answers.selections?.map(({ id, qty }) => ({ id, qty })) ||
    (answers.serviceId ? [{ id: answers.serviceId, qty: answers.units }] : []);
  if (picks.length && !text) body = { ...body, mode: 'catalog', items: picks };
  if (body.mode === 'catalog') {
    const items = validItems(body.items, rc, manualPricing);
    const custom = manualPricing ? customLines(body.custom, rc) : [];
    if (!items.length && !custom.length) throw bad('Pick at least one catalog item or add a custom item');
    extraction = { items, complexity: ['low', 'medium', 'high'].includes(body.complexity) ? body.complexity : 'medium', urgency: body.urgency === 'rush' ? 'rush' : 'normal', confidence: 1, summary: '', unmatched: [], source: 'catalog' };
    if (custom.length) extraction.custom = custom;
    if (!text) text = items.map((i) => `${i.qty} × ${rc.catalog.find((c) => c.id === i.id).name}`).join(', ');
  } else {
    if (!picks.length && text.length < 10) throw bad('Describe the requirement in at least one sentence');
    extraction = await extract(text, { structured: !!picks.length, allowAi: body.useAssistant === true });
    if (picks.length) {
      const same = extraction.items.length === picks.length && picks.every(item =>
        extraction.items.some(match => item.id === match.id && item.qty === match.qty));
      if (!same) (extraction.questions ||= []).push('Compare the selected services with the brief. No extra keyword matches have been billed.');
      // Explicit choices win. Unconfirmed keyword suggestions are not additional line items.
      extraction.items = picks;
    }
  }

  const q = {
    id: spaces.quoteId(db.workspaceId()),
    number: null,
    createdAt: now(),
    client: { name, email, company: sec.cleanLine(body.company, 120), returning: !!body.returning, onboarding: answers, ...billing },
    adjustment,
    source: ['call', 'email', 'whatsapp', 'manual'].includes(body.source) ? body.source : 'manual',
    mode: body.mode === 'catalog' ? 'catalog' : 'message',
    kind: body.documentMode === 'provisional' ? 'dynamic' : kindOf(extraction.source),
    ...(body.documentMode === 'provisional' ? { provisional: { revision: 1 } } : {}),
    text,
    extraction,
    terms: pay.currentTerms(rc),
    events: [],
    processingMs: 0,
  };
  reprice(q, manualPricing ? body.gstMode : undefined);
  q.number = db.nextQuoteNumber();
  q.scopeChecks = scopeChecks(q, rc);
  log(q, 'received', `Inquiry received from ${q.client.name} via ${({ form: 'website form', call: 'call notes', email: 'email', whatsapp: 'WhatsApp', manual: 'manual entry' })[q.source] || q.source}`);
  log(q, 'priced', `Scope read by ${LANE[extraction.source] || extraction.source}, priced at ₹${q.pricing.total.toLocaleString('en-IN')}`);
  if (adjustment) log(q, 'edited', `Admin discount applied: ${invoice.inr(q.pricing.discount)} before GST`);
  const d = mailCheck && !mailCheck.ok ? { status: 'needs_review', reason: `Email check failed: ${mailCheck.reason}` } : decide(q, rc);
  q.status = d.status; q.reason = d.reason;
  if (d.status === 'ready' && body.autoSend !== false && !q.provisional) {
    try {
      await sendQuote(q, 'auto', base);
      if (q.mode === 'message' && !answers.serviceId) learn(q.text, q.extraction.items, q.extraction.complexity, q.extraction.urgency);
    } catch (e) {
      q.status = 'needs_review';
      q.reason = e.code === 400 ? ops.safeText(e.message) : 'Delivery is unavailable. Review before sending.';
      log(q, 'held', `Held for review: ${q.reason}`);
    }
  } else if (d.status === 'needs_review') {
    log(q, 'held', `Held for review: ${d.reason}`);
  }
  q.processingMs = Date.now() - t0;
  db.load().quotes.unshift(q);
  db.save();
  return q;
}

async function saveDraft(original, b, rc, res) {
  const q = structuredClone(original);
  if (Object.hasOwn(b, 'adjustment')) q.adjustment = parseDiscount(b.adjustment);
  if (b.items) q.extraction.items = validItems(b.items, rc, true);
  if (b.custom !== undefined) q.extraction.custom = customLines(b.custom, rc);
  if (['low', 'medium', 'high'].includes(b.complexity)) q.extraction.complexity = b.complexity;
  if (['normal', 'rush'].includes(b.urgency)) q.extraction.urgency = b.urgency;
  if (b.client) {
    const e = String(b.client.email ?? q.client.email).trim().toLowerCase();
    if (q.accountKey && e !== q.client.email) throw bad('For a different recipient, create a new quote. This draft belongs to a customer account.');
    if (e) { const chk = await checkEmail(e); if (!chk.ok) throw bad(chk.reason); }
    const billing = buyerBilling({ ...q.client, ...b.client });
    q.client = { ...q.client, ...billing, name: sec.cleanLine(b.client.name ?? q.client.name, 80) || q.client.name, company: sec.cleanLine(b.client.company ?? q.client.company, 120), returning: !!(b.client.returning ?? q.client.returning), email: e };
  }
  if (typeof b.intro === 'string') q.extraction.intro = sec.cleanLine(b.intro, 400); // the admin's own words for the email opener
  const previousBucket = reviewBucket(q);
  reprice(q, b.gstMode);
  if (aboveCeiling(q)) {
    q.status = 'needs_review'; q.reason = archiveReason;
    if (previousBucket !== 'archive') log(q, 'held', archiveReason);
  } else if (previousBucket === 'archive') {
    const decision = decide(q, rc);
    q.status = 'needs_review';
    q.reason = decision.status === 'ready' ? 'Repriced below the archive ceiling; waiting for manual approval' : decision.reason;
    log(q, 'held', 'Repriced and moved from Archive to Review desk; no email sent');
  }
  q.scopeChecks = scopeChecks(q, rc);
  if (Object.hasOwn(b, 'adjustment')) {
    log(q, 'edited', q.adjustment ? `Admin discount updated: ${invoice.inr(q.pricing.discount)} before GST` : 'Admin discount removed');
  }
  q.edited = true;
  const last = q.events?.[q.events.length - 1];
  if (!last || last.type !== 'edited') log(q, 'edited', 'Edited by reviewer');
  else last.at = now();
  Object.assign(original, q);
  db.save();
  return await json(res, 200, withSla(q));
}

// SLA stage for quotes that have not been sent yet
function slaOf(q) {
  if (q.sentAt) return { stage: q.minutesToSend <= SLA_MIN ? 'met' : 'missed', minutes: q.minutesToSend };
  if (!['needs_review', 'ready'].includes(q.status)) return { stage: 'closed' };
  const mins = (Date.now() - new Date(q.createdAt).getTime()) / 60000;
  const stage = mins >= SLA_MIN ? 'overdue' : mins >= ESCALATE_MIN ? 'escalated' : mins >= ALERT_MIN ? 'alert' : 'on_track';
  return { stage, minutes: +mins.toFixed(1), left: +(SLA_MIN - mins).toFixed(1) };
}
const withSla = (q, staff = null) => {
  q = pay.displaySnapshot(q);
  const out = { ...q, reviewBucket: reviewBucket(q), kind: q.kind || kindOf(q.extraction.source), sla: slaOf(q) };
  out.canRemove = quoteTools.eligible(q);
  delete out.token; // the client link token stays on the server
  delete out.staffId;
  delete out.accountKey; // portal ownership is not part of the workspace view
  if (q.invoiceNumber) {
    out.schedule = pay.schedule(q).map(m => ({ ...m, term: invoice.paymentTerm(q, m) }));
    out.balance = pay.balanceOf(q);
    const pending = pay.unresolved(q);
    out.activePayment = pending ? { ...pending, destination: pay.destination(pending) } : null;
    out.toVerify = pending && pending.status !== 'open' ? [pending] : [];
  }
  if (staff && q.invoiceNumber) {
    const publicRequest = r => ({ id: r.id, amount: r.amount, status: r.status, gateway: r.gateway, expiresAt: r.expiresAt });
    out.payRequests = (q.payRequests || []).map(publicRequest);
    out.activePayment = out.activePayment && publicRequest(out.activePayment);
    out.toVerify = out.toVerify.map(publicRequest);
    out.duplicateCharges = [];
    out.payments = (q.payments || []).map(({ at, amount, mode, milestone }) => ({ at, amount, mode, milestone }));
  }
  return out;
};

function stats(qs = db.load().quotes, restricted = false) {
  const s = db.load();
  const live = qs.filter((q) => q.status !== 'discarded');
  const by = (src) => live.filter((q) => q.extraction.source === src).length;
  const sent = qs.filter((q) => q.sentAt);
  const open = qs.filter((q) => ['needs_review', 'ready'].includes(q.status));
  const sum = (list) => list.reduce((a, q) => a + q.pricing.total, 0);
  const accepted = qs.filter((q) => q.acceptedAt);
  const awaiting = accepted.filter(q => {
    const r = pay.unresolved(pay.displaySnapshot(q));
    return r && r.status !== 'open';
  });
  return {
    topServices: quoteTools.topServices(qs, db.getRateCard().catalog),
    staticWebsite: quoteTools.staticWebsite(db.getRateCard().catalog),
    total: qs.length,
    sent: sent.length,
    pending: open.length,
    atRisk: open.filter((q) => ['alert', 'escalated', 'overdue'].includes(slaOf(q).stage)).length,
    avgMinutesToSend: sent.length ? +(sent.reduce((a, q) => a + q.minutesToSend, 0) / sent.length).toFixed(2) : null,
    withinSla: sent.filter((q) => q.minutesToSend <= SLA_MIN).length,
    byStatus: Object.fromEntries(['needs_review', 'ready', 'sent', 'accepted', 'paid', 'discarded'].map((k) => [k, qs.filter((q) => q.status === k).length])),
    byKind: { standard: qs.filter((q) => (q.kind || kindOf(q.extraction.source)) === 'standard').length, dynamic: qs.filter((q) => (q.kind || kindOf(q.extraction.source)) === 'dynamic').length },
    value: { quoted: sum(qs.filter((q) => q.status !== 'discarded')), accepted: sum(accepted), paid: qs.reduce((a, q) => a + (q.paidAmount || 0), 0), pending: accepted.reduce((a, q) => a + Math.max(0, q.pricing.total - (q.paidAmount || 0)), 0) },
    payments: { pendingInvoices: accepted.filter((q) => q.pricing.total > (q.paidAmount || 0)).length, toVerify: awaiting.length, gateway: pay.gateway(), upiSet: !!pay.settings().upiId },
    sources: { catalog: by('catalog'), cacheExact: by('cache-exact'), cacheSimilar: by('cache-similar'), rules: by('rules') + by('rules-lowconf'), ai: by('ai') },
    ...(restricted ? {} : { aiUsage: s.aiUsage, aiBudget: aiBudget(), cacheEntries: s.cache.length }),
    aiEnabled: aiAvailable() && db.getRateCard().aiAssist !== false,
    email: invoice.emailMode,
    inbound: db.isPrimary() && !!process.env.RESEND_WEBHOOK_SECRET,
    storage: db.storage,
    model: MODEL,
    slaMinutes: SLA_MIN, alertMinutes: ALERT_MIN, escalateMinutes: ESCALATE_MIN,
  };
}

function updateRateCard(body) {
  const rc = db.getRateCard();
  // Every number has a sensible ceiling, so a typo cannot turn into a crore-rupee quotation.
  const num = (v, name, max = 1e7) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) throw bad(`${name} must be a positive number`);
    if (n > max) throw bad(`${name} must be at most ${max.toLocaleString('en-IN')}`);
    return n;
  };
  if (body.rates) for (const [k, v] of Object.entries(body.rates)) if (Object.hasOwn(rc.rates, k)) rc.rates[k] = num(v, `Rate for ${k}`, 100000);
  if (body.overheads) for (const [k, v] of Object.entries(body.overheads)) if (Object.hasOwn(rc.overheads, k)) rc.overheads[k] = num(v, k, 100);
  if (body.gstPercent != null) rc.gstPercent = num(body.gstPercent, 'GST', 100);
  if (typeof body.aiAssist === 'boolean') rc.aiAssist = body.aiAssist;
  if (body.autoSend) {
    for (const [key, max] of [['maxServices', 100], ['maxCategories', 100], ['maxBriefWords', 1000]]) {
      if (body.autoSend[key] == null) continue;
      const value = num(body.autoSend[key], key, max);
      if (!Number.isInteger(value) || value < 1) throw bad('Scope limits must be positive whole numbers');
      rc.autoSend[key] = value;
    }
    if (body.autoSend.minConfidence != null) { const c = num(body.autoSend.minConfidence, 'Confidence'); if (c > 1) throw bad('Confidence must be between 0 and 1'); rc.autoSend.minConfidence = c; }
    if (body.autoSend.maxTotal != null) rc.autoSend.maxTotal = num(body.autoSend.maxTotal, 'Auto-send limit', 1e9);
  }
  if (body.terms) rc.terms = pay.validateTerms(body.terms);
  if (body.team) {
    const people = num(body.team.people ?? rc.team.people, 'Team size', 200);
    const hoursPerDay = num(body.team.hoursPerDay ?? rc.team.hoursPerDay, 'Working hours per day', 16);
    if (!Number.isInteger(people) || people < 1) throw bad('Team size must be a whole number of people');
    if (hoursPerDay < 1) throw bad('Working hours per day must be at least 1');
    rc.team = { ...rc.team, people, hoursPerDay };
  }
  if (body.catalog || body.addItem) {
    // New Quote appends one item under the workspace lock. Do not overwrite a
    // newer catalogue with the snapshot from when the owner opened the form.
    const addition = body.addItem;
    const incoming = addition ? [addition] : body.catalog;
    if (!Array.isArray(incoming) || !incoming.length) throw bad('The catalog needs at least one item');
    const existing = addition ? rc.catalog : [];
    if (existing.length + incoming.length > 200) throw bad('The catalog can hold up to 200 items');
    const seen = new Set(existing.map(item => item.id));
    const validated = incoming.map((c) => {
      const name = sec.cleanLine(c.name, 80);
      if (!name) throw bad('Every catalog item needs a name');
      if (addition) {
        if (typeof c.name !== 'string' || c.fixedPrice == null || c.name.trim().length > 80) throw bad('Enter a name of up to 80 characters and a fixed price.');
        if (existing.some(row => row.name.toLowerCase() === name.toLowerCase())) {
          throw bad('This service is in the catalog. Select it and use Edit price for a one-off rate.');
        }
        c = { ...c, id: '', reviewOnly: true, keywords: [name, ...(Array.isArray(c.keywords) ? c.keywords : [])] };
      }
      let id = String(c.id || name).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || 'item';
      while (seen.has(id)) id += '_2';
      seen.add(id);
      const hours = {};
      for (const role of ['dev', 'design']) { const h = num(c.hours?.[role] ?? 0, `${name} ${role} hours`, 10000); if (h > 0) hours[role] = h; }
      if (!Object.keys(hours).length) throw bad(`${name} needs some dev or design hours`);
      const extra = {};
      if (c.fixedPrice != null) {
        const amount = num(c.fixedPrice, 'Fixed base price', 10000000);
        if (!Number.isSafeInteger(amount) || amount < 1) throw bad('Use whole rupees for a fixed base price.');
        extra.fixedPrice = amount;
      }
      if (['admin_dashboard', 'web_pages', 'integration'].includes(c.replaces) && id !== c.replaces && !['admin_dashboard', 'web_pages', 'integration'].includes(id)) extra.replaces = c.replaces;
      const keywords = (Array.isArray(c.keywords) ? c.keywords : String(c.keywords || '').split(',')).map((k) => sec.cleanLine(k, 40).toLowerCase()).filter(Boolean).slice(0, 40);
      const maxAutoQty = num(c.maxAutoQty ?? c.defaultQty ?? 1, 'Quantity limit', 1000);
      if (!Number.isInteger(maxAutoQty) || maxAutoQty < 1) throw bad('Choose a positive whole quantity limit');
      return { id, name, unit: sec.cleanLine(c.unit, 30) || 'unit',
        defaultQty: Math.max(1, Math.round(num(c.defaultQty ?? 1, 'Default quantity', 1000))), hours, keywords,
        category: sec.cleanLine(c.category, 45) || 'Other', scopeNote: sec.cleanLine(c.scopeNote, 220),
        ...extra, maxAutoQty, reviewOnly: c.reviewOnly === true,
        ...(addition || c.quickPick === true ? { quickPick: true } : {}) };
    });
    rc.catalog = existing.concat(validated);
    // Retire cached matches only when the service definitions change. Old quotes stay intact.
    db.load().cache = [];
    db.save();
  }
  db.saveRateCard(rc);
  return rc;
}

// Client accepted (from the email link, or the team marked it): raise the tax invoice and email it
async function acceptQuote(q, by, base, receipt = null) {
  if (q.status !== 'sent' || q.invoiceNumber) throw bad('This quotation has already been processed.');
  if (q.provisional) {
    if (receipt) throw bad('Issue the final invoice before recording a payment.');
    if (by !== 'finalized') {
      working.confirm(q, by);
      db.save();
      return;
    }
    if (!working.confirmed(q) || q.provisional.approvedTotal !== q.pricing.total) throw bad('Confirm the current scope and total first.');
    q.provisional.finalizedAt = now();
  }
  q.status = 'accepted';
  q.acceptedAt = now();
  q.acceptedBy = by;
  q.invoiceNumber = db.nextInvoiceNumber();
  // Later business edits must not rewrite the seller on an issued invoice.
  q.issuer = invoice.company();
  log(q, 'accepted', by === 'client' ? `Client accepted from the email. Tax invoice ${q.invoiceNumber} created` : `Marked accepted. Tax invoice ${q.invoiceNumber} created`);
  ledger.record(db.load(), q, 'invoice-issued', q.pricing.total, by === 'client' ? 'client' : 'admin');
  if (receipt) pay.recordPayment(q, receipt);
  await emailInvoice(q, base);
  db.save();
}
async function emailInvoice(q, base) {
  try {
    const check = await checkEmail(q.client.email);
    if (!check.ok) throw bad(check.reason);
    q.invoiceDelivery = await invoice.sendInvoiceEmail(q, clientLinks(q, base));
  } catch (e) {
    const reason = e.code === 400 ? ops.safeText(e.message) : 'Invoice email unavailable. Check delivery in Admin.';
    q.invoiceDelivery = { status: 'held', error: reason, at: now() };
    log(q, 'held', `Tax invoice not emailed: ${reason}`);
  }
}

async function quoteAction(q, action, req, base) {
  if (action === 'approve') {
    if (!['needs_review', 'ready'].includes(q.status)) throw bad('Only drafts can be sent');
    if (!q.client.email) throw bad('Add the client email before sending');
    if (!q.pricing.lines.some((l) => !l.overhead) || q.pricing.total < 1) throw bad('Add at least one priced item before sending');
    await sendQuote(q, 'reviewer', base);
    if (q.mode === 'message' && !q.client.onboarding?.serviceId && !q.extraction.custom?.length &&
        !q.extraction.unmatched?.length && !q.extraction.exclusion && q.extraction.source !== 'ai') {
      learn(q.text, q.extraction.items, q.extraction.complexity, q.extraction.urgency);
    } // A catalogue-only cache entry must never represent a manually priced exception.
  } else if (action === 'accept') {
    if (q.status !== 'sent') throw bad('Only a sent quotation can be accepted');
    if (q.provisional) {
      const body = await readBody(req);
      if (body.revision !== q.provisional.revision || body.total !== q.pricing.total) throw sec.bad('Review the latest estimate.', 409);
    }
    await acceptQuote(q, 'team', base);
  } else if (action === 'finalize' || action === 'revise') {
    const body = await readBody(req);
    if (!q.provisional || body.revision !== q.provisional.revision || body.total !== q.pricing.total) {
      throw sec.bad('The estimate has changed. Reopen it before continuing.', 409);
    }
    if (action === 'revise') working.reopen(q);
    else await acceptQuote(q, 'finalized', base);
  } else if (action === 'resend-invoice') {
    if (!q.invoiceNumber) throw bad('This quote has no tax invoice yet');
    if (q.invoiceDelivery?.status === 'queued') throw bad('Invoice email already queued. Check delivery in Admin.');
    await emailInvoice(q, base);
  } else if (action === 'pay') { // manual entry: UPI, bank transfer, cash, cheque, card
    const b = await readBody(req);
    const amount = Number(b.amount);
    const ref = sec.cleanLine(b.ref, 40);
    const mode = b.mode || 'UPI';
    // A payment dialog owns one operation ID. Repeating that submission
    // returns its original outcome, even for cash with no bank reference.
    let operation;
    if (b.paymentAttempt !== undefined) {
      if (typeof b.paymentAttempt !== 'string' || !/^[a-zA-Z0-9_-]{16,80}$/.test(b.paymentAttempt)) {
        throw bad('Invalid payment confirmation. Reopen the payment dialog.');
      }
      operation = ops.digest('manual-payment', q.id, b.paymentAttempt);
      const previous = q.payments?.find(payment => payment.operation === operation);
      if (previous) {
        if (previous.amount !== amount || previous.ref !== pay.normUtr(ref) || previous.mode !== mode) {
          throw sec.bad('This confirmation was used with different payment details.', 409);
        }
        return true;
      }
    }
    if (!['accepted', 'sent'].includes(q.status)) throw bad('Record payment on a sent or accepted quote');
    if (!Number.isSafeInteger(amount) || amount <= 0) throw bad('Enter the amount received in whole rupees.');
    if (amount > pay.balanceOf(q)) throw bad(`That is more than the balance due of ₹${pay.balanceOf(q).toLocaleString('en-IN')}`);
    if (!pay.MODES.includes(mode) || mode === 'Razorpay') throw bad('Choose a manual payment method. Razorpay verifies its own payments.');
    if (ref && pay.utrTaken(ref)) throw bad('Transaction ID is already recorded or awaiting verification');
    if (Object.hasOwn(b, 'expectedPaid')) pay.confirmSnapshot(q, b.expectedPaid);
    const receipt = { amount, mode, ref, date: b.date, by: 'team', operation };
    if (q.status === 'sent') await acceptQuote(q, 'payment', base, receipt);
    else pay.recordPayment(q, receipt);
  } else if (action === 'qr') { // dashboard: show the client a payment QR (on a call, or in the office)
    if (!q.invoiceNumber) throw bad('Raise the tax invoice first');
    const b = await readBody(req);
    pay.confirmSnapshot(q, b.expectedPaid);
    const r = await pay.createRequest(q, 'team');
    db.save();
    return { qr: await pay.view(q, r) };
  } else if (action === 'check-qr') {
    const b = await readBody(req);
    if (b.notIssued === true || b.gatewayId) await pay.resolveUnknown(q, b.requestId, sec.cleanLine(b.gatewayId, 80));
    else if (b.settled === true) await pay.checkSettled(q, b.requestId);
    else await pay.checkRequest(q, b.requestId, false, {
      automatic: b.automatic === true, winner: b.statementConfirmed === true ? b.winner : undefined,
    });
    return withSla(q);
  } else if (action === 'bank-extra') {
    bankFeed.holdExtra(q, await readBody(req));
  } else if (action === 'bank-return') {
    bankFeed.recordReturn(q, await readBody(req));
  } else if (action === 'verify-claim') {
    const b = await readBody(req);
    bankFeed.reconcile(q, b);
  } else if (action === 'copy') {
    const draft = await quoteTools.copy(q, await readBody(req), base, createQuote);
    return withSla(draft);
  } else if (action === 'delete') {
    return quoteTools.remove([q], await readBody(req), req, false);
  } else if (action === 'brief') {
    if (!q.text) throw bad('This quote has no client message to summarise');
    // The service list and review questions already exist. No writing API is needed.
    const lines = q.pricing.lines.filter(line => !line.overhead).map(line => `${line.description} · ${line.qty} ${line.unit}`);
    q.extraction.brief = briefNotes([...(q.scopeChecks || []), ...lines]);
    if (!q.extraction.brief.length) q.extraction.brief = ['Confirm the missing services and quantity.'];
    db.save();
  } else if (action === 'reminder-draft') { // nothing is saved or sent: the admin reads and edits the draft first
    await readBody(req);
    return reminderDraft(q);
  } else if (action === 'reminder') {
    await sendReminder(q, await readBody(req), base);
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

// ---------- AI helpers: they draft, a person decides. Prices and sending stay with people. ----------
function nextDue(q) {
  if (invoice.paymentNotice(q)) throw bad('Check the current payment before requesting another collection.', 409);
  return q.invoiceNumber ? pay.nextDue(q) : null;
}

function reminderDraft(q) {
  const due = nextDue(q);
  if (!due) throw bad('Nothing is due on this invoice');
  const amount = invoice.inr(due.due);
  const subject = `Payment reminder: ${due.label} for ${q.invoiceNumber}`;
  const term = invoice.paymentTerm(q, due);
  const standard = `A reminder about the next instalment for invoice ${q.invoiceNumber}: ${due.label}, ${amount}${term ? ` · ${term}` : ''}.\n\nYou can pay by UPI with the button below. If you have already paid, do not pay again. Check your payment status on the invoice page.\n\nThank you for working with us.`;
  return { subject, message: standard, ai: false };
}

async function sendReminder(q, b, base) {
  if (Object.hasOwn(b, 'expectedPaid')) pay.confirmSnapshot(q, b.expectedPaid);
  const due = nextDue(q);
  if (!due) throw bad('Nothing is due on this invoice');
  const subject = sec.cleanLine(b.subject, 120);
  const message = adminText(b.message, 2000);
  if (!subject || message.length < 20) throw bad('Write a subject and a short message');
  if ((q.reminders || []).filter((r) => Date.now() - Date.parse(r.at) < 864e5).length >= 3) {
    throw Object.assign(new Error('Three reminders were already sent for this invoice today'), { code: 429 });
  }
  const check = await checkEmail(q.client.email);
  if (!check.ok) throw bad(check.reason);
  const delivery = await invoice.sendReminderEmail(q, clientLinks(q, base), { subject, message, due });
  q.reminders = [...(q.reminders || []), { at: now(), milestone: due.label, amount: due.due, to: delivery.to, delivery }].slice(-20);
}

// Requests that matched no catalogue service, grouped into suggested new services. The admin
// reviews each one (name, hours, keywords) before anything is added to the catalogue.
async function catalogSuggestions(allowAi) {
  const rc = db.getRateCard();
  const existing = new Set(rc.catalog.map((c) => c.name.toLowerCase()));
  const asks = new Map();
  for (const q of db.load().quotes) {
    for (const u of q.extraction?.unmatched || []) {
      const text = sec.cleanLine(u, 80);
      if (!text) continue;
      const entry = asks.get(text.toLowerCase()) || { text, count: 0 };
      entry.count += 1;
      asks.set(text.toLowerCase(), entry);
    }
  }
  const top = [...asks.values()].sort((a, b) => b.count - a.count).slice(0, 40);
  if (!top.length) return { ai: false, suggestions: [] };
  const hours = (v) => Math.min(500, Math.max(0, Math.round((Number(v) || 0) * 2) / 2));
  let suggestions = [];
  if (allowAi && aiAvailable()) {
    const out = await askJson(
      `You help a software agency grow its service catalogue. Group client requests that matched no existing service into at most 6 new services. For each give a short name, a unit (page, module, screen, integration, month...), realistic developer and designer hours per unit, up to 8 lowercase keywords in English or Hinglish that clients use for it, and the requests it covers. Never give prices. Existing services: ${rc.catalog.map((c) => c.name).join('; ')}.`,
      JSON.stringify(top.map((a) => ({ request: a.text, times: a.count }))),
      '{"suggestions":[{"name":"<service>","unit":"<unit>","devHours":0,"designHours":0,"keywords":["<word>"],"covers":["<request>"]}]}', 1200);
    suggestions = (Array.isArray(out?.suggestions) ? out.suggestions : []).map((s) => {
      const covers = (Array.isArray(s.covers) ? s.covers : []).map((c) => sec.cleanLine(c, 80)).filter(Boolean).slice(0, 5);
      return {
        name: sec.cleanLine(s.name, 80), unit: sec.cleanLine(s.unit, 30) || 'module', devHours: hours(s.devHours), designHours: hours(s.designHours),
        keywords: (Array.isArray(s.keywords) ? s.keywords : []).map((k) => sec.cleanLine(k, 40).toLowerCase()).filter(Boolean).slice(0, 8),
        covers, requests: Math.max(1, covers.reduce((n, c) => n + (asks.get(c.toLowerCase())?.count || 0), 0)),
      };
    }).filter((s) => s.name && !existing.has(s.name.toLowerCase()) && (s.devHours > 0 || s.designHours > 0)).slice(0, 6);
  }
  if (suggestions.length) return { ai: true, suggestions };
  // Without AI: the most frequent requests, for the admin to estimate by hand.
  return { ai: false, suggestions: top.slice(0, 6).map((a) => ({
    name: a.text.replace(/^./, (m) => m.toUpperCase()), unit: 'module', devHours: 0, designHours: 0,
    keywords: a.text.toLowerCase().split(/\s+/).filter((w) => w.length > 2).slice(0, 6), covers: [a.text], requests: a.count,
  })) };
}

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2' };

// ---------- Provider intake: inbound email and verified payments ----------
async function intakeRoute(req, res, p, url, base) {
  // Resend inbound email webhook (event email.received)
  if (p === '/api/intake/resend' && req.method === 'POST') {
    const raw = await readRaw(req);
    intake.verifySvix(raw, req.headers);
    const evt = ops.parseEvent(raw);
    const store = db.load();
    const data = evt.data || {};
    const incoming = evt.type === 'email.received';
    const key = incoming ? ops.digest('resend-inbound', data.email_id) : ops.digest('resend', req.headers['svix-id']);
    if (ops.received(store, key) || (incoming && store.inbound?.includes(data.email_id))) {
      await json(res, 200, { duplicate: true });
      return true;
    }
    let result;
    if (evt.type === 'email.bounced' || evt.type === 'email.complained') {
      const why = evt.type === 'email.bounced' ? 'bounce' : 'complaint';
      for (const recipient of [].concat(data.to || [])) {
        const to = String(recipient).trim().toLowerCase();
        if (!suppress(to, why)) continue;
        outbox.cancelRecipient(to);
        for (const q of store.quotes.filter(row => row.client.email === to)) {
          log(q, 'held', `Delivery stopped after a ${why}. Confirm the address before sending again.`);
        }
      }
      result = { ok: true };
    } else if (incoming) {
      const mail = await intake.fetchReceived(data.email_id);
      const from = mail.headers?.from || mail.from || data.from;
      result = await quoteFromEmail({ from, subject: mail.subject || data.subject, text: mail.text, html: mail.html }, base);
    } else {
      await json(res, 200, { ignored: 'unsupported event' });
      return true;
    }
    ops.remember(store, key);
    db.save();
    await json(res, 200, result);
    return true;
  }
  // Generic forwarder: POST {from, subject, text|html} with header x-intake-secret
  // Razorpay payment webhook: confirms QR payments automatically by transaction
  if (p === '/api/payments/bank' && req.method === 'POST') {
    const receipt = bankFeed.receive(await readBytes(req, 32768), req.headers);
    await json(res, 200, receipt);
    return true;
  }
  if (p === '/api/payments/razorpay' && req.method === 'POST') {
    await json(res, 200, await pay.razorpayWebhook(await readRaw(req), req.headers));
    return true;
  }
  if (p === '/api/intake/email' && req.method === 'POST') {
    intake.checkSecret(req.headers);
    const b = await readBody(req);
    const identity = req.headers['idempotency-key'];
    if (identity !== undefined && !/^[a-zA-Z0-9._:-]{1,128}$/.test(identity)) throw bad('Invalid delivery reference');
    const key = identity ? ops.digest('forwarder-id', identity) :
      ops.digest('forwarder-body', b.name, b.from, b.subject, b.text, b.html);
    const store = db.load();
    if (ops.received(store, key)) {
      await json(res, 200, { duplicate: true });
      return true;
    }
    const result = await quoteFromEmail({ from: b.name ? `${b.name} <${b.from}>` : b.from, subject: b.subject, text: b.text, html: b.html }, base);
    ops.remember(store, key, identity ? undefined : 15 * 60000);
    db.save();
    await json(res, 200, result);
    return true;
  }
  return false;
}

async function quoteFromEmail(mail, base) {
  const body = intake.inquiryFromEmail(mail);
  if (body.email && !PLAIN_EMAIL.test(body.email)) return { ignored: 'sender address is not a valid email' };
  if (!body.email || body.email === OWN_FROM || /mailer-daemon|no-?reply|postmaster/i.test(body.email)) return { ignored: 'automated sender' };
  if (body.text.length < 10) return { ignored: 'empty message' };
  const q = await createQuote(body, base);
  return { number: q.number, status: q.status, reason: q.reason };
}

// ---------- Client-facing pages (links in the emails) ----------
// GET shows the quote with an Accept button; only the POST accepts, so mail scanners that open links cannot accept by mistake.
// No company details until the customer has a valid document grant.
function invalidDocument(res) {
  return html(res, 404, nonce => invoice.clientPage('Link not valid',
    '<div class=card><h1>Reopen the latest email</h1><p class=muted>Please use the latest email we sent you, or reply to it and we will help.</p></div>', nonce, false));
}
async function publicRoute(req, res, { page, id, sub }, url, base) {
  const q = findQuote(id);
  const ok = q && accounts.published(q) && documents.grant(q, req, res, url, !sub);
  const { esc, inr, clientPage } = invoice;
  if (!ok) return invalidDocument(res);
  if (page === 'doc') {
    if (url.searchParams.has('format')) return sendDocumentPdf(res, q, url);
    return html(res, 200, nonce => invoice.render(pay.displaySnapshot(q), documents.links(q), nonce));
  }
  if (page === 'pay') return payRoute(req, res, q, sub, url);
  const { view, pay: payLink } = documents.links(q);
  if (req.method === 'POST' && q.status === 'sent') {
    // Two tabs may display different revisions of the same document. The form
    // must identify the estimate displayed, independently of the link cookie.
    if (q.provisional && !url.searchParams.has('t') && String(q.provisional.revision) !== url.searchParams.get('v')) {
      throw bad('Reopen the latest estimate to confirm the new scope and amount.', 409);
    }
    await acceptQuote(q, 'client', base);
  }
  if (['accepted', 'paid'].includes(q.status)) await html(res, 200, nonce => invoice.acceptedPage(q, view, payLink, nonce));
  else if (working.confirmed(q)) {
    await html(res, 200, nonce => clientPage('Scope confirmed', `<div class=card><h1>Scope confirmed</h1>
      <p>Thank you. We aim to send your final invoice within 48 hours. No payment is due yet.</p>
      <a class=b href="${esc(view)}">View working estimate</a></div>`, nonce));
  } else if (q.status === 'sent') await html(res, 200, nonce => invoice.confirmPage(q, view, nonce), 'same-origin');
  else await html(res, 200, clientPage(`Quotation ${q.number}`, `<div class=card><h1>Quotation ${esc(q.number)}</h1><p class=muted>This quotation can no longer be accepted online. Please reply to our email and we will help.</p></div>`));
  return true;
}

// Client payment page and its small API (token-protected like the other client links)
async function payRoute(req, res, q, sub, url) {
  const { clientPage, esc } = invoice;
  if (!q.invoiceNumber && sub) { await json(res, 400, { error: 'Payment opens once the quotation is accepted' }); return true; }
  if (!q.invoiceNumber) { await html(res, 200, nonce => clientPage('Payment', `<div class=card><h1>Nothing to pay yet</h1><p class=muted>Payment opens once quotation ${esc(q.number)} is accepted.</p></div>`, nonce)); return true; }
  if (req.method === 'GET') q = pay.displaySnapshot(q);
  else if (pay.refresh(q)) db.save();
  if (!sub && req.method === 'GET') {
    const pending = pay.unresolved(q);
    const active = pending?.status === 'open' ? await pay.view(q, pending) : null;
    await html(res, 200, nonce => invoice.payPage(q, pay.schedule(q), nonce, bankFeed.configured(), active));
    return true;
  }
  if (sub === 'qr' && req.method === 'POST') {
    const b = await readBody(req);
    pay.confirmSnapshot(q, b.expectedPaid);
    const r = await pay.createRequest(q, 'client');
    db.save();
    await json(res, 200, await pay.view(q, r));
    return true;
  }
  if ((sub === 'status' && req.method === 'GET') || (sub === 'check' && req.method === 'POST')) {
    const check = sub === 'check' ? await readBody(req) : null;
    const r = (q.payRequests || []).find(x => x.id === (check?.requestId || url.searchParams.get('r')));
    if (r && check) await pay.checkRequest(q, r.id, check.report === true, { automatic: check.automatic === true });
    await json(res, 200, { request: r ? { status: r.status, expiresAt: r.expiresAt } : null, paidText: invoice.inr(q.paidAmount || 0), balance: pay.balanceOf(q) });
    return true;
  }
  await json(res, 404, { error: 'Not found' });
  return true;
}

// ---------- Admin: password sign-in, settings, history ----------
const COMPANY_FIELDS = { name: 80, gstin: 15, email: 120, phone: 20, address: 200 };
// Staff partitions share the business's prices, invoice numbering and owner
// review workflow, but never the other members' records. Only verified admins
// get this directory and the member review projection.
function teamDirectory(store) {
  const google = sec.googleMembers();
  const counts = new Map();
  for (const q of store.quotes) {
    if (q.staffId) counts.set(q.staffId, (counts.get(q.staffId) || 0) + 1);
  }
  const linked = new Set((store.googleBindings || []).map(account => account.email));
  return { ...google, profiles: google.profiles.map(member => ({
    ...member, linked: linked.has(member.email), records: counts.get(member.id) || 0,
  })) };
}
function staffWorkspace(id) {
  const member = sec.googleMembers().profiles.find(row => row.role === 'staff' && row.workspaceId === id);
  if (!member) throw bad('Staff workspace unavailable. Refresh the member list.', 404);
  return member;
}
function reviewWorkspace(id) {
  const staff = staffWorkspace(id);
  const rows = db.load().quotes.filter(q => q.staffId === staff.id).map(q => ({
    id: q.id, number: q.number, invoice: q.invoiceNumber || '', client: q.client.name,
    status: q.status, total: q.pricing.total, createdAt: q.createdAt,
  }));
  return { email: staff.email, workspaceId: staff.workspaceId, company: invoice.company().name,
    canDraft: staff.canDraft, canSeeInvoices: staff.canSeeInvoices, rows };
}
async function inviteStaff(req, res, base) {
  const body = await readBody(req);
  const member = staffWorkspace(body.workspaceId);
  if (!adminMail.policy().mailReady) throw bad('Connect a verified sender or share the sign-in link.', 409);
  const pending = await sec.authorizeChange('send staff invitation',
    [member.workspaceId, member.email, base], body, req, res);
  if (pending) return json(res, 200, pending);
  const result = { ok: true, accepted: false, simulated: demoDelivery() };
  sec.audit('settings', 'Administrator requested a staff sign-in invitation', req);
  db.afterCommit(async () => {
    result.accepted = await adminMail.sendStaffInvite(member.email, base, member.workspaceId);
    sec.audit('mail', result.accepted ? 'Staff invitation accepted for sending' : 'Staff invitation delivery not confirmed', req);
  });
  return json(res, 200, result);
}
function adminView(req) {
  const s = db.load();
  const a = db.principal().admin || {};
  return {
    company: invoice.company(),
    isOwner: req.team.owner,
    owner: req.team.owner ? business.summary(s) : null,
    assistance: { ...aiBudget(), connected: aiAvailable(), allowed: db.getRateCard().aiAssist !== false },
    archiveStatus: req.team.owner ? archives.status(s) : null,
    payment: { ...pay.settings(), gateway: pay.gateway(), autoRefund: pay.autoRefund(), razorpayReady: pay.razorpayReady(),
      bankFeed: bankFeed.configured(), pendingDirect: s.quotes.filter(q => pay.bankCheck(q)).length },
    google: teamDirectory(s),
    demo: demoDelivery(),
    devices: sec.adminDevices(req), notices: sec.accountNotices(),
    deliveries: outbox.summary(s),
    financialHistory: (s.journal || []).slice(-50).reverse(),
    security: { email: a.email, ...sec.adminSecurity(a), passwordChangedAt: a.passChangedAt || a.createdAt || null, activeSessions: sec.activeAdminCount() },
    integrations: {
      // Expose configuration state, never deployment credentials or their values.
      primary: db.isPrimary(),
      reminderStatus: reminders.delivery(s).status,
      email: demoDelivery() ? 'Preview only · no email sent' : adminMail.policy().mailReady ? 'Resend sender configured' : 'Resend setup required',
      inbound: db.isPrimary() && process.env.RESEND_WEBHOOK_SECRET ? 'On' : 'Off (RESEND_WEBHOOK_SECRET missing)',
      ai: aiAvailable() && db.getRateCard().aiAssist !== false ? MODEL : 'Off (keyword rules only)',
      storage: db.storage === 'supabase' ? 'Supabase PostgreSQL' : db.storage === 'redis' ? 'Upstash Redis' : 'Local files',
      databaseArchives: db.storage === 'supabase',
      payments: pay.gateway() === 'razorpay' ? `Razorpay${pay.razorpayReady() ? ', configured' : ', setup incomplete'}` : bankFeed.configured() ? 'Direct UPI · bank feed configured, matching required' : 'Direct UPI · manual bank verification',
    },
    audit: (s.audit || []).slice(0, 50).map(({ at, type, text, ip }) => ({
      at, type, text: ops.safeText(text), ip: ip?.endsWith('.x') || ip === 'IPv6' ? ip : ops.networkLabel(ip),
    })),
  };
}

async function adminRoute(req, res, p) {
  if (p === '/api/admin/retention') {
    const body = await readBody(req);
    if (typeof body.policy !== 'string' || !Object.hasOwn(archives.schedules, body.policy) || (body.policy === 'prune' && db.storage !== 'supabase')) {
      throw bad('Choose a supported retention policy.');
    }
    const pending = await sec.authorizeChange('schedule encrypted backup', body.policy, body, req, res);
    if (!pending) {
      db.load().settings.archivePolicy = body.policy;
      sec.audit('backup', `Scheduled backup preference: ${body.policy}`, req);
    }
    await json(res, 200, pending || adminView(req));
    return true;
  }
  if (p === '/api/admin/owner') {
    const body = await readBody(req);
    const profile = business.profile(body);
    const pending = await sec.authorizeChange('update private owner profile', profile, body, req, res);
    if (!pending) {
      db.load().settings.ownerProfile = profile;
      sec.audit('settings', 'Private business profile and pricing references updated', req);
    }
    await json(res, 200, pending || adminView(req));
    return true;
  }
  if (p === '/api/admin/compare') {
    const result = await business.compare(db.load(), db.getRateCard(), await readBody(req));
    await json(res, 200, result);
    return true;
  }
  if (p === '/api/admin/delete-window') {
    await json(res, 200, { until: sec.deletionExpiry(req) });
    return true;
  }
  if (p === '/api/admin/delete-quotes') {
    const body = await readBody(req);
    await json(res, 200, quoteTools.remove(body.records, body, req));
    return true;
  }
  if (p === '/api/admin/mail/retry' && req.method === 'POST') {
    const delivery = outbox.retryNext();
    await json(res, 200, () => ({ status: delivery?.status || 'none', deliveries: outbox.summary(db.load()) }));
    return true;
  }
  if (p === '/api/admin/archives' || p === '/api/admin/archives/download') {
    if (db.storage !== 'supabase') throw bad('Database archives are not enabled for this workspace.');
    if (req.method === 'GET') {
      await json(res, 200, await db.listArchives());
    } else if (p.endsWith('/download')) {
      const { id } = await readBody(req);
      const ciphertext = await db.readArchive(id);
      sec.audit('backup', 'Encrypted database archive downloaded', req);
      await json(res, 200, { ciphertext });
    } else {
      // Only the opaque browser-encrypted file is kept in the archive table.
      // It is not parsed into records, used for sign-in or imported into the workspace.
      const type = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      if (type !== 'application/json') throw bad('Expected an encrypted business file.');
      const raw = await readBytes(req, 2800100);
      let envelope;
      try { envelope = JSON.parse(raw); } catch { throw bad('Invalid encrypted file.'); }
      if (!envelope || Object.keys(envelope).length !== 1) throw bad('Submit only the encrypted file.');
      const id = await db.saveArchive(envelope.ciphertext);
      sec.audit('backup', 'Encrypted business archive saved to the private database', req);
      await json(res, 201, { id });
    }
    return true;
  }
  if (p === '/api/admin/backup' && req.method === 'POST') {
    const body = await readBody(req);
    sec.requirePassword(body.current, req, 'export a business backup');
    const snapshot = archives.snapshot();
    sec.audit('backup', 'Business export requested', req);
    await json(res, 200, snapshot);
    return true;
  }
  if (req.method === 'POST') {
    const operation = {
      '/api/admin/recovery-code': sec.createRecoveryCode,
      '/api/admin/test-delivery': sec.testDelivery,
      '/api/admin/password': sec.changePassword,
    }[p];
    if (operation) {
      const result = await operation(await readBody(req), req, res);
      await json(res, 200, result);
      return true;
    }
  }
  if (p === '/api/admin/settings' && req.method === 'GET') { await json(res, 200, adminView(req)); return true; }
  if (p === '/api/admin/google-members' && req.method === 'PUT') {
    const pending = await sec.setGoogleMembers(await readBody(req), req, res);
    await json(res, 200, pending || adminView(req));
    return true;
  }
  if (p === '/api/admin/company' && req.method === 'PUT') {
    const b = await readBody(req);
    const pending = await sec.authorizeChange('change business details', Object.keys(COMPANY_FIELDS).map(k => b[k] || ''), b, req, res);
    if (pending) { await json(res, 200, pending); return true; }
    const c = {};
    for (const [k, max] of Object.entries(COMPANY_FIELDS)) c[k] = sec.cleanLine(b[k], max);
    if (!c.name) throw bad('Business name is required');
    if (c.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.email)) throw bad('Business email does not look right');
    if (c.gstin && !/^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/i.test(c.gstin)) throw bad('GSTIN should be 15 characters, like 27ABCDE1234F1Z5');
    c.gstin = c.gstin.toUpperCase();
    db.load().settings.company = c;
    sec.audit('settings', 'Business details changed', req);
    db.save();
    await json(res, 200, adminView(req)); return true;
  }
  if (p === '/api/admin/payment' && req.method === 'PUT') {
    const b = await readBody(req);
    const upiId = String(b.upiId || '').trim().toLowerCase();
    if (upiId && !pay.UPI_ID.test(upiId)) throw bad('UPI ID should look like yourname@okhdfcbank');
    const existing = pay.settings();
    const previousMode = pay.gateway();
    const mode = Object.hasOwn(b, 'qrMode') ? b.qrMode : previousMode;
    if (!['upi', 'razorpay'].includes(mode)) throw bad('Choose a valid payment QR method.');
    if (mode !== previousMode && mode === 'razorpay' && !pay.razorpayReady()) {
      throw bad('Connect a Razorpay merchant and webhook before switching.');
    }
    if (mode !== previousMode && mode === 'upi' && !upiId) {
      throw bad('Enter your receiving UPI ID before switching to direct UPI.');
    }
    const qrSeconds = pay.duration(b, mode);
    if (Object.hasOwn(b, 'expectedVersion') && b.expectedVersion !== existing.version) {
      throw bad('Payment settings were updated on another device. Reload before saving.', 409);
    }
    const before = existing.upiId;
    const refundPolicy = b.refundPolicy ?? existing.refundPolicy;
    if (!['verified', 'review'].includes(refundPolicy) || (refundPolicy === 'verified' && !pay.refundsConfigured())) {
      throw bad('Verified automatic refunds need an approved Razorpay configuration.');
    }
    const payeeName = sec.cleanLine(b.payeeName ?? existing.payeeName, 60);
    if (previousMode !== mode || before !== upiId || payeeName !== existing.payeeName || refundPolicy !== existing.refundPolicy || db.principal().admin?.authenticator) {
      sec.requireSecondFactor();
      // A saved QR is immutable: never rebuild its destination from current settings.
      if (before !== upiId && db.load().quotes.some(q => {
        const open = pay.bankCheck(q);
        return open && !pay.destination(open);
      })) throw bad('Resolve the legacy QR with an unknown destination before changing accounts.');
      const pending = await sec.authorizeChange('change payment method, destination or refund policy',
        [existing.version, previousMode, mode, before, upiId, payeeName, qrSeconds, existing.refundPolicy, refundPolicy], b, req, res);
      if (pending) {
        await json(res, 200, pending);
        return true;
      }
    } else {
      sec.requirePassword(b.current, req, 'change payment settings');
    }
    db.load().settings.payment = {
      ...db.load().settings.payment, version: crypto.randomUUID(), upiId, payeeName,
      qrMinutes: qrSeconds / 60, qrSeconds, refundPolicy,
      ...(Object.hasOwn(b, 'qrMode') ? { qrMode: mode } : {}),
    };
    if (previousMode !== mode) sec.audit('finance', `Payment QR method changed to ${mode === 'upi' ? 'direct UPI' : 'Razorpay'}`, req);
    if (refundPolicy !== existing.refundPolicy) sec.audit('finance', `Duplicate payment policy changed: ${refundPolicy}`, req);
    sec.audit('upi', before !== upiId ? 'UPI receiving account changed' :
      payeeName !== existing.payeeName ? 'UPI payee name changed' : 'Payment settings changed', req);
    db.save();
    await json(res, 200, adminView(req)); return true;
  }
  if (p === '/api/admin/logout-all' && req.method === 'POST') { sec.logout(req, res, true); await json(res, 200, { ok: true }); return true; }
  return false;
}

// Sales history: every quote sent, invoice raised and payment received, newest first
function history(quotes = db.load().quotes) {
  const rows = [];
  for (const q of quotes) {
    const base = { quoteId: q.id, number: q.number, invoice: q.invoiceNumber || '', client: q.client.name, company: q.client.company || '' };
    rows.push({ ...base, at: q.createdAt, type: 'enquiry', text: `Enquiry via ${q.source}`, amount: q.pricing.total });
    if (q.sentAt) rows.push({ ...base, at: q.sentAt, type: 'quote', text: q.delivery?.error ? 'Quotation published; check email delivery' : q.sentBy === 'auto' ? 'Quotation sent automatically' : 'Quotation sent after review', amount: q.pricing.total });
    if (q.acceptedAt) rows.push({ ...base, at: q.acceptedAt, type: 'invoice', text: `Tax invoice ${q.invoiceNumber} raised${q.acceptedBy === 'client' ? ', client accepted online' : ''}`, amount: q.pricing.total });
    for (const x of q.payments || []) rows.push({ ...base, at: x.at, type: 'payment', text: `Payment by ${x.mode || 'UPI'}${x.milestone ? ` · ${x.milestone}` : ''}`, amount: x.amount, ref: x.ref || '' });
    if (q.status === 'discarded') rows.push({ ...base, at: (q.events || []).filter((e) => e.type === 'discarded').pop()?.at || q.createdAt, type: 'discarded', text: 'Draft discarded', amount: q.pricing.total });
  }
  rows.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return rows;
}
function historyCsv() {
  const head = ['Date', 'Time', 'Type', 'Quote', 'Invoice', 'Client', 'Company', 'Details', 'Transaction ID', 'Amount (INR)'];
  const lines = history().map((r) => { const d = new Date(r.at); return [d.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' }), d.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' }), r.type, r.number, r.invoice, r.client, r.company, r.text, r.ref || '', r.amount]; });
  return [head, ...lines].map((l) => l.map(sec.csvCell).join(',')).join('\r\n');
}

// Per-visitor / workspace budgets per minute, shared across workers. Payment
// webhooks have their own signed delivery path and do not compete with polling.
const limits = [
  ['switch-workspace', /^\/api\/workspaces(?:\/switch)?$/, 30, 600],
  ['status', /^\/api\/(?:account|team|auth)\/me$/, 120, 2400],
  ['account-flow', /^\/api\/account\/(?:start|callback)$/, 30, 300],
  ['admin-login', /^\/api\/auth\/(?:setup|login|email-otp)$/, 30, 180],
  ['reports', /^\/api\/(?:history\.csv|admin\/export)$/, 12, 100],
  ['payment-edit', /^\/api\/quotes\/\w+\/(?:pay|verify-claim|accept|revise|finalize|bank-extra|bank-return)$/, 30, 300],
  ['owner-tools', /^\/api\/admin\/(?:owner|compare|retention)$/, 15, 100],
  ['mail-retry', /^\/api\/admin\/mail\/retry$/, 6, 30],
  ['mail-provider', /^\/api\/intake\/(?:email|resend)$/, 120, 1200],
  ['payment-provider', /^\/api\/payments\/(?:razorpay|bank)$/, 240, 2400],
  ['public-pricing', /^\/api\/public\/(?:ratecard|onboarding|templates(?:\/estimate)?)$/, 60, 900],
  ['payment-action', /^\/api\/(?:public\/pay|quotes)\/\w+\/(?:qr|check|check-qr)$/, 12, 240],
  ['payment-status', /^\/api\/public\/pay\/\w+\/status$/, 36, 1200],
  ['client-pages', /^\/api\/public\/(?:accept|doc|pay)\/\w+$/, 40, 600],
  ['drafting', /^\/api\/(?:admin\/ai\/catalog-suggestions|quotes\/\w+\/(?:brief|reminder-draft))$/, 6, 30],
  ['staff-invites', /^\/api\/admin\/staff-invite$/, 12, 80],
  ['admin-mail', /^\/api\/quotes\/\w+\/(?:resend-invoice|reminder)$/, 8, 40],
  ['scope-preview', /^\/api\/public\/scope$/, 12, 200],
  ['workspace-read', /^\/api\/(?:history|quotes|stats|ratecard|admin\/(?:reminders|staff-workspace)|account\/enquiries)$/, 120, 2400],
  ['quote-preview', /^\/api\/(?:staff\/)?price$/, 100, 1000],
  ['admin-archives', /^\/api\/admin\/archives(?:\/download)?$/, 6, 12],
  ['admin-backup', /^\/api\/admin\/backup$/, 3, 6],
  ['remove-quotes', /^\/api\/(?:admin\/delete-quotes|quotes\/\w+\/delete)$/, 12, 40],
  ['copy-quotes', /^\/api\/quotes\/\w+\/copy$/, 20, 60],
  ['admin-create', /^\/api\/(?:inquiries|staff\/drafts)$/, 30, 120],
  ['session-activity', /^\/api\/session\/activity$/, 30, 600],
  ['identity', /^\/api\/team\/google\/(?:start|verify)$/, 20, 240],
];
async function limitWork(req, path, res) {
  const rule = limits.find(([, pattern]) => pattern.test(path));
  if (!rule) return;
  const [bucket, , perSource, overall] = rule;
  const visitor = crypto.createHash('sha256').update(sec.clientIp(req)).digest('hex');
  if (!await db.allow(bucket, visitor, perSource, overall, 60)) {
    res.setHeader('Retry-After', '60');
    throw Object.assign(new Error('Please wait a minute before trying again.'), { code: 429 });
  }
}

// Requests that can change saved data take the workspace write lock, so two saves never
// overwrite each other. These two POSTs only read.
const READ_ONLY_POSTS = new Set(['/api/price', '/api/staff/price', '/api/team/google/start']);
const changesData = (req, p) => (req.method === 'GET' && ['/api/account/callback', '/api/history.csv'].includes(p)) ||
  (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !READ_ONLY_POSTS.has(p));
// Pages a client opens from an email (quotation, Accept, Pay). Their errors are shown as a page too.
const CLIENT_PAGE = /^\/api\/public\/(?:accept|doc|pay)\/\w+$/;

// Published views use only the catalogue, never the private database.
async function catalogRoute(req, res, p) {
  // Private estimate previews must use the selected business's catalogue; the
  // deployment's public catalogue still works with no session or workspace hint.
  const internal = req.headers['x-quotedesk-context'] !== undefined;
  if (internal) {
    await db.init();
    await authorization.authorize(req, 'workspace');
  }
  const readCard = () => internal ? db.getRateCard() : db.readCatalogCard();
  if (p === '/api/public/scope') {
    const preview = scopePreview(await readBody(req), await readCard());
    return await json(res, 200, preview);
  }
  if (p === '/api/public/onboarding') {
    const rc = await readCard();
    const services = rc.catalog.map(({ id, name, unit, category, defaultQty, scopeNote }) => ({ id, name, unit, category, defaultQty, scopeNote }));
    return await json(res, 200, { choices: onboardingChoices, services });
  }
  if (p === '/api/public/templates') {
    return await json(res, 200, templates.list(await readCard()));
  }
  if (p === '/api/public/templates/estimate') {
    return await json(res, 200, templates.estimate(await readBody(req), await readCard()));
  }
  if (p === '/api/public/ratecard') {
    const rc = await readCard();
    // Explicit customer-facing fields only. Never serialize the entire settings object.
    const labels = [['dev', 'Developer'], ['design', 'Designer'], ['pm', 'Project manager'], ['qa', 'QA tester']];
    return await json(res, 200, {
      currency: rc.currency, gstPercent: rc.gstPercent,
      hourly: labels.map(([role, label]) => ({ label, amount: rc.rates[role] })),
      services: rc.catalog.map(c => ({ name: c.name, unit: c.unit,
        ...(req.headers['x-catalog-view'] === 'scope' ? { category: c.category, scopeNote: c.scopeNote } : {}),
        basePrice: c.fixedPrice ?? Math.round((c.hours.dev || 0) * rc.rates.dev + (c.hours.design || 0) * rc.rates.design) })),
    });
  }
  return json(res, 404, { error: 'Not found' });
}

function commandFor(req, route, path, started) {
  if (path === '/api/session/activity') return null;
  const action = route.id ? (route.page ? `${route.page} ${route.sub || ''}`.trim() : `quote ${route.action || 'edit'}`)
    : path.slice(5).replace(/[/-]/g, ' ');
  const actor = ({ provider: 'Provider', link: 'Client link', redirect: 'Account' })[route.access];
  return { started, action, actor: actor || 'Sign-in', ip: ops.networkLabel(sec.clientIp(req)),
    interactive: route.action !== 'check-qr' && ['admin', 'team-login'].includes(route.access),
    record: route.id ? findQuote(route.id)?.number || '' : '' };
}

async function handler(req, res) {
  const started = now();
  try {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    const base = urls.publicBase(PORT);
    req.canonicalBase = base;
    if (!p.startsWith('/api/')) {
      const file = path.join(FRONTEND, p === '/' ? 'index.html' : path.normalize(p).replace(/^([\\/])+/, ''));
      if (!file.startsWith(FRONTEND + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404, { ...SECURE, 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end('Not found');
      }
      const ext = path.extname(file);
      const publicAsset = ['.js', '.css', '.svg', '.woff2'].includes(ext);
      const cache = publicAsset ? 'public, max-age=0, s-maxage=60, must-revalidate' : 'no-cache';
      const type = MIME[ext] || 'text/plain';
      res.writeHead(200, { ...SECURE, ...FRONTEND_HEADERS, 'Content-Type': type.startsWith('font/') ? type : type + '; charset=utf-8', 'Cache-Control': cache });
      return fs.createReadStream(file).pipe(res);
    }

    const route = authorization.match(req.method, p);
    if (!route) return await json(res, 404, { error: 'Not found' });
    if (route.access === 'scheduler') {
      if (!reminders.authorized(req.headers.authorization)) return await json(res, 401, { error: 'Not authorized' });
      const result = await reminders.runAll(base);
      const failed = ['unconfirmed', 'not-configured', 'changed'].includes(result.status);
      return await json(res, failed ? 503 : 200, result);
    }
    await limitWork(req, p, res);
    const requiresAppHeader = route.access !== 'link';
    if (route.access !== 'provider' && !urls.browserWrite(req, requiresAppHeader)) {
      return await json(res, 403, { error: 'Request blocked' });
    }
    if (route.access === 'catalog') return await catalogRoute(req, res, p);
    const writing = changesData(req, p);
    await db.init({ lock: writing });
    // Resolve the active business *before* record lookups, activity tracking,
    // pricing, rendering, and all other business operations. Background deliveries
    // cannot select a different merchant with an operator cookie or request field.
    let session;
    if (route.access === 'link') {
      const id = spaces.documentSpace(route.id);
      if (!db.directory().some(space => space.id === id)) return await invalidDocument(res);
      db.selectWorkspace(id);
    } else if (!['provider', 'redirect'].includes(route.access)) {
      session = await authorization.authorize(req, route.access, p);
    } else if (route.access === 'redirect') {
      req.team = sec.teamOf(req);
    }
    const command = writing ? commandFor(req, route, p, started) : null;
    if (command) db.track(command);
    if (writing && (['link', 'provider'].includes(route.access) ||
        (route.id && route.action !== 'delete') || p === '/api/inquiries' || p === '/api/staff/drafts' || p === '/api/ratecard' ||
        p === '/api/admin/templates' || p === '/api/admin/mail/retry')) db.beginBusiness();
    if (route.access === 'link') return await publicRoute(req, res, route, url, base);
    if (route.access === 'provider' && await intakeRoute(req, res, p, url, base)) return;
    if (route.access === 'redirect' && p === '/api/account/start') {
      const method = url.searchParams.get('method');
      if (!['google', 'email', 'signup'].includes(method)) throw bad('Choose a sign-in method');
      return await accounts.start(res, base, method);
    }
    if (route.access === 'redirect' && p === '/api/account/callback') return await accounts.callback(req, res, url, base, () => sec.teamLogout(req, res));

    if (command) {
      command.actor = sec.activityActor(req, session?.role);
      // Track unsuccessful workspace operations only after the role check.
      command.operator = route.access === 'admin' || route.access === 'workspace';
    }
    if (p === '/api/workspaces' && req.method === 'GET') {
      return await json(res, 200, sec.workspaceView(req.team));
    }
    if (p === '/api/workspaces' || p === '/api/workspaces/switch') {
      const create = p === '/api/workspaces';
      const result = sec.enterWorkspace(req, await readBody(req), create);
      // Do not associate the previous workspace's actor label with another business.
      db.track(null);
      return await json(res, create ? 201 : 200, result);
    }
    if (p === '/api/admin/staff-workspace') {
      return await json(res, 200, reviewWorkspace(url.searchParams.get('id')));
    }
    if (p === '/api/admin/staff-invite') return await inviteStaff(req, res, base);
    if (p === '/api/admin/export') {
      const params = await readBody(req, reports.validate);
      const { kind, format } = params;
      const store = db.load();
      const source = kind === 'history' ? history(store.quotes) : kind === 'reminders' ? reminders.list(store).rows
        : kind === 'quotes' ? store.quotes : store.quotes.filter(q => reviewBucket(q) === kind);
      const report = reports.prepare(params, source);
      sec.audit('export', `${report.title}: ${report.rows.length} rows requested as ${format.toUpperCase()}`, req);
      await db.settle(); // Do not hold the workspace write lock while rendering the file.
      const bytes = await reports.encode(report);
      const name = `quotedesk-${kind}-${now().slice(0, 10)}.${format}`;
      res.writeHead(200, { ...SECURE, 'Content-Type': report.type, 'Content-Length': bytes.length,
        'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' });
      return res.end(bytes);
    }
    if (p === '/api/admin/reminders') {
      const snapshot = reminders.list(db.load());
      if (snapshot.rows.length) snapshot.preview = reminders.message(snapshot, base);
      reports.identify('reminders', snapshot.rows);
      return await json(res, 200, snapshot);
    }
    if (p === '/api/admin/activity') {
      const read = url.searchParams.get('view') === 'transactions' ? ledger.transactionPage : ops.activityPage;
      return await json(res, 200, read(db.load(), url.searchParams));
    }
    const staff = session?.role === 'team' ? sec.staffRights(req.team.email) : null;
    const visible = () => db.load().quotes.filter(q => sec.canRead(staff, q));
    if (p === '/api/account/me') {
      return await json(res, 200, { configured: accounts.configured(), signedIn: !!req.account,
        email: req.account?.email || null, canOpenAdmin: false,
        adminOpen: false, portalView: accounts.portalView(req.account), session: req.account ? session : null });
    }
    if (p === '/api/account/logout' || p === '/api/team/logout') {
      await sec.teamLogout(req, res);
      await accounts.clear(req, res, base);
      return await json(res, 200, { ok: true });
    }
    if (p === '/api/account/enquiries') {
      const expected = req.headers['x-quotedesk-view'];
      if (expected !== undefined && expected !== accounts.portalView(req.account)) {
        throw sec.bad('Your account changed. Please reopen the workspace.', 401);
      }
      // Previously linked client records remain readable. Only a team member can start new work here.
      return await json(res, 200, accounts.enquiries(req.account, q => clientLinks(q, base)));
    }
    if (p === '/api/team/google/start') return await json(res, 200, sec.googleChallenge(req, res));
    if (p === '/api/team/google/verify') {
      const identity = await sec.teamGoogle(await readBody(req), req, res);
      await accounts.clear(req, res, base);
      return await json(res, 200, identity);
    }
    if (p === '/api/session/activity') {
      const { role } = await readBody(req); // expected role, not a grant
      return await json(res, 200, { session: await sec.noteActivity(req, role) });
    }
    if (p === '/api/team/me') {
      const admin = session?.role === 'admin';
      return await json(res, 200, {
        email: admin ? sec.sessionOf(req) : req.team?.email || req.account?.email || null,
        workspace: admin || staff ? 'team' : req.team?.privileged ? 'owner' : req.account ? 'personal' : null,
        ...(req.team ? sec.workspaceView(req.team) : {}),
        // A legacy Google client cookie is not fresh proof for owner setup.
        ...(req.googleUser && !req.team ? { googlePortal: true } : {}),
        ...(session?.role === 'owner' ? { ownerAccess: sec.ownerAccess(req) } : {}),
        ...(admin || staff ? sec.tabIdentity(req) : {}),
        ...(admin ? { lastChange: sec.accountNotices()[0], reminderCount: reminders.count(db.load()) } : {}),
        ...(staff ? { canDraft: staff.canDraft, scope: staff.scope, canSeeInvoices: staff.canSeeInvoices } : {}),
        admin, session,
        portalView: accounts.portalView(req.account),
      });
    }
    if (p === '/api/auth/recovery/start' || p === '/api/auth/recovery/finish') {
      const who = crypto.createHash('sha256').update(sec.clientIp(req)).digest('hex');
      const start = p.endsWith('/start');
      if (!await db.allow(start ? 'recovery-start' : 'recovery-finish', who, 5, 30, 900)) {
        throw Object.assign(new Error('Please wait 15 minutes before trying recovery again.'), { code: 429 });
      }
      const step = start ? sec.requestRecovery : sec.finishRecovery;
      return await json(res, 200, await step(await readBody(req), req, res));
    }
    if (p === '/api/auth/setup') return await json(res, 200, await sec.ownerSetup(await readBody(req), req, res));
    if (p === '/api/auth/login') {
      return await json(res, 200, await sec.loginPassword(await readBody(req), req, res));
    }
    if (p === '/api/auth/email-otp') {
      return await json(res, 200, await sec.verifyEmailOtp(await readBody(req), req, res));
    }
    if (p === '/api/auth/me') return await json(res, 200, { email: sec.sessionOf(req), configured: sec.configured() });
    if (p === '/api/auth/logout') {
      sec.endBrowserSession(req, res);
      return await json(res, 200, { ok: true });
    }
    if (p === '/api/templates' && req.method === 'GET') return await json(res, 200, templates.list(db.getRateCard(), true));
    if (p === '/api/admin/starters' && req.method === 'GET') {
      return await json(res, 200, db.missingServices(db.getRateCard()));
    }
    if (p === '/api/admin/templates' && req.method === 'POST') {
      const body = await readBody(req);
      const rc = db.getRateCard();
      const saved = templates.save(body, rc);
      db.saveRateCard(rc);
      return await json(res, 201, { id: saved.id, name: saved.name });
    }
    if (p === '/api/admin/ai/catalog-suggestions' && req.method === 'POST') {
      const body = await readBody(req);
      return await json(res, 200, await catalogSuggestions(body.useAssistant === true));
    }
    if (route.access === 'admin' && await adminRoute(req, res, p)) return;
    if (p === '/api/history' && req.method === 'GET') {
      const rows = history(visible());
      if (staff) for (const row of rows) delete row.ref;
      else reports.identify('history', rows);
      return await json(res, 200, rows);
    }
    if (p === '/api/history.csv' && req.method === 'GET') {
      sec.audit('export', 'Sales history export requested', req);
      await db.settle();
      res.writeHead(200, { ...SECURE, 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="sales-history-${new Date().toISOString().slice(0, 10)}.csv"`, 'Cache-Control': 'no-store' });
      return res.end('\uFEFF' + historyCsv());
    }
    if (p === '/api/inquiries' && req.method === 'POST') {
      const q = await createQuote(await readBody(req), base, { manualPricing: true });
      command.record = q.number;
      return await json(res, 201, withSla(q));
    }
    if (p === '/api/quotes' && req.method === 'GET') {
      const records = visible();
      const quotes = records.map(q => withSla(q, staff));
      if (!staff) reports.identify('quotes', quotes);
      if (url.searchParams.get('view') === 'shortcuts') {
        const catalog = db.getRateCard().catalog;
        return await json(res, 200, { quotes, top: quoteTools.topServices(records, catalog),
          staticSite: quoteTools.staticWebsite(catalog) });
      }
      if (url.searchParams.get('view') !== 'overview') return await json(res, 200, quotes);
      // One workspace read for a coherent dashboard. Do not load the full admin
      // settings, staff list, audit log and ledger into every browser refresh.
      const settings = db.load().settings;
      const setup = session?.role === 'admin' ? {
        company: { name: invoice.company().name }, owner: req.team.owner ? { profile: !!settings.ownerProfile } : null,
        priced: db.getRateCard().catalog.some(item => item.quickPick),
        backupDue: req.team.owner && archives.status(db.load()).due,
        notices: sec.accountNotices().filter(row => Date.parse(row.at) > Date.now() - 7 * 86400000).slice(0, 3),
      } : null;
      return await json(res, 200, { quotes, stats: stats(records, staff?.scope === 'own'), setup });
    }
    if (p === '/api/stats') return await json(res, 200, stats(visible(), staff?.scope === 'own'));
    if (p === '/api/staff/drafts' || p === '/api/staff/price') {
      if (!staff?.canDraft) throw bad('Ask your admin for draft access.', 403);
      if (p.endsWith('/drafts')) {
        const b = await readBody(req);
        const draft = await createQuote({ ...clientAnswers(b), name: b.name, email: b.email, company: b.company,
          source: b.source, mode: b.mode, items: b.items, text: b.text, documentMode: b.documentMode,
          complexity: b.complexity, urgency: b.urgency, autoSend: false, useAssistant: false }, base);
        command.record = draft.number;
        draft.staffId = staff.id;
        log(draft, 'info', 'Team draft submitted for administrator review.');
        return await json(res, 201, withSla(draft, staff));
      }
    }
    if (p === '/api/price' || p === '/api/staff/price') {
      const b = await readBody(req);
      const rc = db.getRateCard();
      const manual = p === '/api/price';
      return await json(res, 200, price({
        items: validItems(b.items, rc, manual),
        custom: manual ? customLines(b.custom, rc) : [],
        complexity: ['low', 'medium', 'high'].includes(b.complexity) ? b.complexity : 'medium',
        urgency: b.urgency === 'rush' ? 'rush' : 'normal',
        returning: manual && !!b.returning,
        adjustment: manual ? b.adjustment : null,
        gstMode: manual ? b.gstMode : undefined,
      }, rc));
    }
    if (p === '/api/ratecard' && req.method === 'GET') return await json(res, 200, db.getRateCard());
    if (p === '/api/ratecard' && req.method === 'PUT') {
      const updated = updateRateCard(await readBody(req));
      sec.audit('settings', 'Pricing or business terms changed', req);
      return await json(res, 200, updated);
    }
    if (route.id) {
      const q = findQuote(route.id);
      if (!q || !sec.canRead(staff, q)) return await json(res, 404, { error: 'Quote not found' });
      const { action } = route;
      if (!action && req.method === 'GET') {
        if (url.searchParams.get('view') === 'active-qr') {
          if (session?.role !== 'admin') throw bad('Admin verification required.', 403);
          const snapshot = pay.displaySnapshot(q);
          const open = pay.unresolved(snapshot);
          const qr = open?.status === 'open' && open.id === url.searchParams.get('request') ? await pay.view(snapshot, open) : null;
          return await json(res, 200, { qr });
        }
        return await json(res, 200, withSla(q, staff));
      }
      if (!action && req.method === 'PUT') { // reviewer edits client, items, complexity or urgency -> reprice
        if (!['needs_review', 'ready'].includes(q.status)) throw bad('A sent quotation can no longer be edited');
        const b = await readBody(req);
        const rc = db.getRateCard();
        // Work on a copy so failed pricing/validation cannot partially edit a draft.
        return await saveDraft(q, b, rc, res);
      }
      if (action === 'invoice') {
        if (url.searchParams.has('format')) return await sendDocumentPdf(res, q, url);
        return await html(res, 200, nonce => invoice.render(pay.displaySnapshot(q), {}, nonce));
      }
      if (req.method === 'POST') {
        const r = await quoteAction(q, action, req, base);
        if (r && typeof r === 'object') return await json(res, 200, r);
        if (r) return await json(res, 200, withSla(q));
      }
    }
    return await json(res, 404, { error: 'Not found' });
  } catch (e) {
    db.cancelBusiness();
    const known = [400, 401, 403, 404, 409, 413, 429, 502, 503].includes(e.code);
    if (!known) console.error('Request failed; details withheld.');
    if (!res.destroyed && !res.headersSent) {
      const code = known ? e.code : 500;
      const message = known ? e.message : 'Something went wrong on the server';
      // Error handling must finish even if storage cannot flush.
      try {
        if (CLIENT_PAGE.test(String(req.url).split('?')[0])) {
          const title = e.committed ? 'Record saved' : 'Please try again';
          const advice = e.committed ? 'Contact us if you do not receive confirmation.' : 'Go back and try once more. If this keeps happening, reply to our email and we will help.';
          await html(res, code, invoice.clientPage(title, `<div class=card><h1>${title}</h1><p class=muted>${invoice.esc(message)}</p><p class=muted>${advice}</p></div>`));
        } else {
          await json(res, code, { error: message });
        }
      } catch {
        res.writeHead(503, { ...SECURE, 'Cache-Control': 'no-store', 'Content-Type': 'application/json' });
        res.end('{"error":"Storage unavailable"}');
      }
    }
  }
}

const scopedHandler = (req, res) => db.requestScope(async () => {
  try { await handler(req, res); } finally { await db.release(); }
});
module.exports = scopedHandler; // used by api/index.js on Vercel

if (require.main === module) {
  const host = process.env.RAILWAY_ENVIRONMENT_ID ? '0.0.0.0' : undefined;
  reminders.schedule(() => urls.publicBase(PORT));
  http.createServer(scopedHandler).listen(PORT, host, () => console.log(`Invoice automation running on http://localhost:${PORT}  (AI tier: ${aiAvailable() ? MODEL : 'off - rules + cache only'}, email: ${invoice.emailMode}, storage: ${db.storage})`));
}
