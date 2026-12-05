// Requirement extraction: the ONLY place AI may be used.
// Order (cheapest first):  L1 exact cache -> L2 similar cache -> L3 rules -> L4 AI (Claude Haiku)
// AI never computes a price. It only maps free text to catalog item ids + quantities.
const crypto = require('crypto');
const db = require('./db');

const STOP = new Set('a an the and or of to for in on with is are be we i our my me you your it this that need want chahiye hai hain ka ki ke ko se mein aur ek bhi please also like some can will would should get make build banana banwana karna'.split(' '));

const normalize = (t) => t.toLowerCase().replace(/[^a-z0-9ऀ-ॿ\s-]/g, ' ').replace(/\s+/g, ' ').trim();
const tokens = (t) => normalize(t).split(' ').filter((w) => w.length > 2 && !STOP.has(w));
const hash = (t) => crypto.createHash('sha256').update(tokens(t).sort().join(' ')).digest('hex');

function tf(list) { const m = new Map(); for (const w of list) m.set(w, (m.get(w) || 0) + 1); return m; }
function cosine(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (const [k, v] of a) { na += v * v; if (b.has(k)) dot += v * b.get(k); }
  for (const v of b.values()) nb += v * v;
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

// ---------- L3: rule-based extractor (free, instant) ----------
const WORD_NUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, fifteen: 15, twenty: 20 };
function qtyNear(text, units) {
  const re = new RegExp(`(\\d+|${Object.keys(WORD_NUM).join('|')})\\s*(?:${units})`, 'i');
  const m = text.match(re);
  if (!m) return null;
  return WORD_NUM[m[1].toLowerCase()] || parseInt(m[1], 10);
}

function rulesExtract(text, rc) {
  const t = ' ' + normalize(text) + ' ';
  const items = [];
  for (const c of rc.catalog) {
    const hits = c.keywords.filter((k) => t.includes(' ' + k + ' ') || t.includes(' ' + k + 's '));
    if (!hits.length) continue;
    let qty = c.defaultQty;
    if (c.id === 'web_pages') qty = qtyNear(t, 'pages?|screens?') || qty;
    if (c.id === 'mobile_app') qty = (/\bboth\b|android.*ios|ios.*android/.test(t)) ? 2 : 1;
    if (c.id === 'maintenance') qty = qtyNear(t, 'months?|mahine') || qty;
    if (c.id === 'integration') {
      const named = ['tally', 'zoho', 'shiprocket', 'google maps', 'erp', 'sap', 'hubspot', 'salesforce'].filter((n) => t.includes(n)).length;
      qty = Math.max(1, named);
    }
    if (c.id === 'notifications') qty = Math.max(1, ['sms', 'whatsapp', 'email', 'push'].filter((n) => t.includes(n)).length);
    items.push({ id: c.id, qty, matched: hits.slice(0, 3) });
  }
  // Signals that change complexity / urgency
  const highSig = ['real-time', 'real time', 'realtime', 'scalable', 'lakh users', 'million', 'multi-vendor', 'multi vendor', 'marketplace', 'custom algorithm', 'enterprise'];
  const lowSig = ['simple', 'basic', 'small', 'chhota', 'static', 'template'];
  const complexity = highSig.some((s) => t.includes(s)) ? 'high' : lowSig.some((s) => t.includes(s)) ? 'low' : 'medium';
  const urgency = /urgent|asap|jaldi|immediately|within (a|one|1|2) weeks?|next week|rush/.test(t) ? 'rush' : 'normal';

  // Confidence: many matches + short text = confident; long text with few matches = probably missing something.
  const words = t.split(' ').length;
  let confidence = items.length ? Math.min(0.95, 0.45 + 0.12 * items.length) : 0.1;
  if (words > 60 && items.length < 3) confidence -= 0.2;
  if (/\b(custom|unique|complex|not sure|figure out|etc)\b/.test(t)) confidence -= 0.1;
  return { items, complexity, urgency, confidence: +Math.max(0, confidence).toFixed(2) };
}

// ---------- L4: Claude (only when rules are unsure) ----------
let client = null;
function getClient() {
  if (client !== null) return client;
  if (!process.env.ANTHROPIC_API_KEY) return (client = false);
  try { const Anthropic = require('@anthropic-ai/sdk'); client = new Anthropic(); }
  catch { client = false; }
  return client;
}

// Haiku 5.5 rates, USD per million tokens (input / output / cache read ~10% of input)
const PRICE = { in: 0.10, out: 0.50, cacheRead: 0.01 };
const MODEL = process.env.AI_MODEL || 'claude-haiku-5-5';

async function aiExtract(text, rc) {
  const c = getClient();
  if (!c) return null;
  const ids = rc.catalog.map((x) => x.id);
  // System prompt is byte-identical on every call -> prompt cache hit after the first call.
  const system = [
    'You map a client requirement (English or Hinglish) to a fixed service catalog for a software agency.',
    'Return only catalog ids that are clearly required, with a realistic quantity in the item\'s unit.',
    'Never invent ids, never give prices. If something does not fit any id, mention it in "unmatched".',
    'Catalog (id | name | unit):',
    ...rc.catalog.map((x) => `${x.id} | ${x.name} | ${x.unit}`),
  ].join('\n');
  const schema = {
    type: 'object', additionalProperties: false,
    required: ['items', 'complexity', 'urgency', 'confidence', 'summary', 'unmatched'],
    properties: {
      items: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['id', 'qty'],
        properties: { id: { type: 'string', enum: ids }, qty: { type: 'integer' } } } },
      complexity: { type: 'string', enum: ['low', 'medium', 'high'] },
      urgency: { type: 'string', enum: ['normal', 'rush'] },
      confidence: { type: 'number' },
      summary: { type: 'string' },
      unmatched: { type: 'array', items: { type: 'string' } },
    },
  };
  try {
    const res = await c.messages.create({
      model: MODEL,
      max_tokens: 4096,
      cache_control: { type: 'ephemeral' },
      system,
      messages: [{ role: 'user', content: text }],
      output_config: { effort: 'low', format: { type: 'json_schema', schema } },
    });
    if (res.stop_reason === 'refusal') return null;
    const block = res.content.find((b) => b.type === 'text');
    const out = JSON.parse(block.text);
    const u = res.usage || {};
    const store = db.load();
    store.aiUsage.calls += 1;
    store.aiUsage.inputTokens += u.input_tokens || 0;
    store.aiUsage.outputTokens += u.output_tokens || 0;
    store.aiUsage.cacheReadTokens += u.cache_read_input_tokens || 0;
    store.aiUsage.usd += ((u.input_tokens || 0) * PRICE.in + (u.output_tokens || 0) * PRICE.out + (u.cache_read_input_tokens || 0) * PRICE.cacheRead) / 1e6;
    return { ...out, items: out.items.filter((i) => ids.includes(i.id) && i.qty > 0) };
  } catch (e) {
    console.error('AI extraction failed, falling back to rules:', e.message);
    return null;
  }
}

// ---------- Orchestrator ----------
const SIMILAR_THRESHOLD = 0.82;
const RULES_THRESHOLD = 0.6;

async function extract(text) {
  const rc = db.getRateCard();
  const store = db.load();
  const h = hash(text);
  const vec = tf(tokens(text));

  // L1 exact (same requirement text, any word order)
  const exact = store.cache.find((e) => e.hash === h);
  if (exact) { exact.hits = (exact.hits || 0) + 1; return { ...exact.extraction, source: 'cache-exact', similarity: 1 }; }

  // L2 similar requirement seen before -> reuse its item list, re-read quantities from this text
  let best = null, bestScore = 0;
  for (const e of store.cache) {
    const s = cosine(vec, new Map(Object.entries(e.tf)));
    if (s > bestScore) { bestScore = s; best = e; }
  }
  const rules = rulesExtract(text, rc);
  if (best && bestScore >= SIMILAR_THRESHOLD) {
    best.hits = (best.hits || 0) + 1;
    const ruleQty = Object.fromEntries(rules.items.map((i) => [i.id, i.qty]));
    const items = best.extraction.items.map((i) => ({ ...i, qty: ruleQty[i.id] ?? i.qty }));
    return { ...best.extraction, items, urgency: rules.urgency, source: 'cache-similar', similarity: +bestScore.toFixed(2) };
  }

  // L3 rules good enough
  if (rules.confidence >= RULES_THRESHOLD) {
    const result = { ...rules, summary: '', unmatched: [], source: 'rules' };
    remember(h, vec, result);
    return result;
  }

  // L4 AI
  const ai = await aiExtract(text, rc);
  if (ai) {
    const result = { ...ai, source: 'ai' };
    remember(h, vec, result);
    return result;
  }
  // No AI key / AI failed: rules result, flagged for human review
  return { ...rules, summary: '', unmatched: [], source: 'rules-lowconf' };
}

function remember(h, vec, extraction, golden = false) {
  const store = db.load();
  const { source, similarity, ...clean } = extraction;
  const existing = store.cache.find((e) => e.hash === h);
  if (existing) { existing.extraction = clean; existing.golden = existing.golden || golden; return; }
  store.cache.push({ hash: h, tf: Object.fromEntries(vec), extraction: clean, golden, hits: 0, createdAt: new Date().toISOString() });
}

// Called when a human approves/edits a quote: the corrected item list becomes the cached answer.
function learn(text, items, complexity, urgency) {
  remember(hash(text), tf(tokens(text)), { items, complexity, urgency, confidence: 0.95, summary: '', unmatched: [] }, true);
}

// Called when a draft is discarded: drop what was learned from it, unless a person approved that brief before.
function forget(text) {
  const store = db.load();
  const h = hash(text);
  store.cache = store.cache.filter((e) => e.hash !== h || e.golden);
}

module.exports = { extract, learn, forget, rulesExtract, aiAvailable: () => !!getClient(), MODEL };
