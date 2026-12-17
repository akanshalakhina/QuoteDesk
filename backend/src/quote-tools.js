const db = require('./db');
const sec = require('./security');
const { forget } = require('./extractor');

function eligible(q) {
  return ['needs_review', 'ready', 'discarded'].includes(q.status) && !q.sentAt && !q.provisional?.confirmedAt &&
    !q.versions?.length && !q.delivery && !q.sendCount && !q.token && !q.invoiceNumber && !q.acceptedAt && !q.paidAmount &&
    !q.payments?.length && !q.duplicateCharges?.length && !q.payRequests?.length;
}

function remove(rows, body, req, bulk = true) {
  const store = db.load();
  if (!Array.isArray(rows) || !rows.length || rows.length > 100) throw sec.bad('Choose 1 to 100 eligible quotes.');
  const byId = new Map(store.quotes.map(q => [q.id, q]));
  const ids = new Set();
  // Verify the entire selection before removing any record. A refresh, delivery
  // or new invoice between selection and confirmation invalidates the batch.
  for (const row of rows) {
    const q = byId.get(row.id);
    if (!q || ids.has(q.id) || (bulk && (q.status !== row.status || q.number !== row.number || q.pricing.total !== row.total))) {
      throw sec.bad('The selection has changed. Refresh and select again.', 409);
    }
    if (!eligible(q) || store.mailQueue?.some(job => job.quoteId === q.id)) throw sec.bad('Keep sent documents, invoices and records with payment or mail activity.');
    ids.add(q.id);
  }
  if (bulk && ['discard', 'restore'].includes(body.mode)) {
    const restore = body.mode === 'restore';
    const chosen = [...ids].map(id => byId.get(id));
    if (chosen.some(q => (q.status === 'discarded') !== restore)) {
      throw sec.bad('Choose only discarded records to restore, or only active drafts to discard.', 409);
    }
    const at = new Date().toISOString();
    for (const q of chosen) {
      q.status = restore ? 'needs_review' : 'discarded';
      if (!restore && q.text) forget(q.text);
      const text = restore ? 'Reopened for review' : 'Moved to Discarded';
      (q.events ||= []).push({ at, type: restore ? 'held' : 'discarded', text });
      sec.audit('draft', `${q.number} · ${text}`, req);
    }
    db.save();
    return { changed: chosen.length, mode: body.mode };
  }
  if (body.mode != null && body.mode !== 'permanent') throw sec.bad('Select a valid action.');
  const until = sec.confirmDeletion(body, req);
  store.quotes = store.quotes.filter(q => !ids.has(q.id));
  for (const id of ids) {
    const q = byId.get(id);
    if (q.text) forget(q.text);
    sec.audit('delete', `Deleted unbilled quotation ${q.number}`, req);
  }
  db.save();
  return { deleted: bulk ? ids.size : true, until };
}

function topServices(quotes, catalog, now = Date.now()) {
  const live = new Map(catalog.map(c => [c.id,c]));
  const hits = new Map();
  for (const q of quotes) {
    const at = Date.parse(q.acceptedAt);
    if (!q.invoiceNumber || !(at <= now && at >= now - 30 * 86400000)) continue;
    const seen = new Set();
    for (const item of q.pricing.lines || []) {
      if (item.custom || item.overhead || !live.has(item.id) || seen.has(item.id) || !(item.qty > 0)) continue;
      seen.add(item.id);
      const hit = hits.get(item.id) || { id: item.id, name: live.get(item.id).name, count: 0, last: 0 };
      hit.count++;
      hit.last = Math.max(hit.last, at);
      hits.set(item.id, hit);
    }
  }
  return [...hits.values()].sort((a,b) => b.count - a.count || b.last - a.last).slice(0,5);
}

// Show an approved flat-rate package even before its first invoice. Never
// invent a price or an invoice count to get it into the sales rankings.
function staticWebsite(catalog) {
  const named = /\bstatic (?:web ?site|site)\b/i;
  const row = catalog.find(item => item.fixedPrice > 0 && (named.test(item.name) ||
    (item.replaces === 'web_pages' && item.keywords?.some(word => named.test(word)))));
  if (!row) return null;
  const { id, name, fixedPrice, unit } = row;
  return { id, name, fixedPrice, unit };
}

async function copy(source, body, base, createQuote) {
  const e = source.extraction;
  if (!e?.items?.length && !e?.custom?.length) throw sec.bad('No priced scope to reuse.');
  if (e.custom?.length && body.confirmCustom !== true) throw sec.bad('Review the custom descriptions and prices before copying.');
  const custom = (e.custom || []).map((line,i) => ({ id:`custom_copy${i}`, description:line.description, amount:line.amount, qty:line.qty, unit:line.unit }));
  const input = {
    name:body.name, company:body.company, email:body.email, source:'manual', autoSend:false,
    mode:'catalog', items:e.items.map(({id,qty}) => ({id,qty})), complexity:e.complexity, urgency:e.urgency,
    documentMode:source.provisional ? 'provisional' : 'standard',
    adjustment:body.includeDiscount === true ? source.adjustment : null,
  };
  // Explicit projection: no recipient, portal ownership, private brief, introductory
  // text, previous approval, document numbers, settlement or payment links.
  const q = await createQuote({ ...input, custom }, base, { manualPricing: true });
  q.events.push({ at:q.createdAt, type:'info', text:`Scope copied from ${source.number}. Current catalogue rates applied. Review before sending.` });
  return q;
}
module.exports = { remove, copy, eligible, topServices, staticWebsite };
