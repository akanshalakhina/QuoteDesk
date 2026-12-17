// Owner-only onboarding. This projection never becomes public company data.
const { bad, cleanLine } = require('./security');
const { askJson, marketEnabled, marketSources } = require('./extractor');
const day = 86400000;
const types = ['Software & IT', 'Design & media', 'Consulting', 'Professional services', 'Other services'];
const goals = ['Faster quotes', 'Reduce write-offs', 'Improve margins', 'Collect sooner'];
const units = ['setup', 'project', 'hour', 'day', 'month', 'module', 'page', 'unit'];
const examples = [
  ['Advance Digital Marketing', 10000, 'https://advancedigitalmarketing.in/whatsapp-business-api'],
  ['Mecverse', 15000, 'https://www.mecverse.com/whatsapp-business-api'],
].map(([provider, amount, source]) => ({ provider, source, amount, observed: '2026-12-17',
  name: 'WhatsApp Business API setup', unit: 'setup', example: true }));

function rupees(value, label, required = false) {
  if (!required && (value === undefined || value === '' || value === null)) return null;
  if (!/^\d{1,10}$/.test(String(value)) || (required && (Number(value) < 1 || Number(value) > 1e8))) {
    throw bad(`Check ${label}. Enter whole rupees before GST.`);
  }
  return Number(value);
}
function reference(row) {
  const name = cleanLine(row.name, 80);
  const provider = cleanLine(row.provider, 80);
  const observed = String(row.observed || '');
  const when = Date.parse(observed);
  if (!name || !provider || !units.includes(row.unit) || !/^\d{4}-\d{2}-\d{2}$/.test(observed) ||
      !Number.isFinite(when) || new Date(when).toISOString().slice(0,10) !== observed || when > Date.now() + 12 * 3600000) {
    throw bad('Each reference needs a service, provider, unit and observation date.');
  }
  // Stored for the owner to read. The server never visits supplied URLs.
  let source = '';
  if (row.source) {
    let url;
    try { url = new URL(String(row.source)); } catch { throw bad('Check the price source.'); }
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.href.length > 280) {
      throw bad('Use a public HTTPS source without credentials, query or fragment.');
    }
    source = url.href;
  }
  return { name, provider, source, observed, amount: rupees(row.amount, 'reference price', true), unit: row.unit };
}
function profile(body) {
  if (!types.includes(body.sector) || !goals.includes(body.goal)) throw bad('Select your service area and current goal.');
  if (!Array.isArray(body.benchmarks) || body.benchmarks.length > 40) throw bad('Use at most 40 pricing references.');
  const margin = Number(body.margin);
  if (!Number.isInteger(margin) || margin < 0 || margin > 90) throw bad('Choose a margin from 0 to 90%.');
  const prior = rupees(body.prior, 'past billings');
  const spent = rupees(body.spent, 'past cost');
  const losses = rupees(body.losses, 'write-offs');
  if ((prior == null) !== (spent == null) || (losses != null && prior == null)) throw bad('Include both prior billings and costs, or leave the historical period blank.');
  return { sector: body.sector, goal: body.goal, focus: cleanLine(body.focus, 200), margin,
    prior, spent, losses, cost: rupees(body.cost, 'operating cost'), benchmarks: body.benchmarks.map(reference) };
}
function summary(store, now = Date.now()) {
  const p = store.settings.ownerProfile;
  const recent = store.quotes.filter(q => q.invoiceNumber && Date.parse(q.acceptedAt) > now - 30 * day && Date.parse(q.acceptedAt) <= now);
  const billed = recent.reduce((s,q) => s + q.pricing.subtotal, 0);
  const goal = p?.cost == null ? null : Math.ceil(p.cost * 100 / (100 - p.margin));
  return { types, goals, units, profile: p, billed, count: recent.length, goal,
    historicalResult: p?.prior == null ? null : p.prior - p.spent - (p.losses || 0),
    projectedResult: goal == null ? null : billed - p.cost, shortfall: goal == null ? null : Math.max(0, goal - billed) };
}

const normalize = s => s.toLowerCase().replace(/[^a-z0-9\u0900-\u097f]+/g, ' ').trim();
function key(name) {
  const normalized = normalize(name);
  return ['whatsapp api setup','whatsapp business api','whatsapp cloud api','meta whatsapp api','waba setup','whatsapp api'].includes(normalized)
    ? 'whatsapp business api setup' : normalized;
}

// Use only a single explicit whole-rupee amount in an attributed excerpt. Do
// not convert plans, currency, ranges, GST-inclusive prices or model prose.
function publishedPrice(content, name, unit) {
  const named = normalize(name).split(' ').filter(word => word.length > 1);
  const terms = normalize(content).split(' ');
  if (!named.length || !named.every(word => terms.includes(word)) || !terms.includes(unit)) return null;
  if (!/(?:\+|plus|before|excluding|excl\.?)\s*(?:gst|tax)/i.test(content)) return null;
  if (/\b(?:starts?|starting|from|onwards|up to|range|inclusive|incl\.?|per message|per user)\b/i.test(content)) return null;
  if (unit !== 'month' && /\b(?:monthly|month|annual|yearly|year|subscription)\b/i.test(content)) return null;
  if (units.some(other => other !== unit && new RegExp(`(?:\\bper\\s+|/)${other}\\b`, 'i').test(content))) return null;
  const currency = /(?:₹|\bINR\b|\bRs\.?)\s*/gi;
  const pieces = content.split(currency);
  if (pieces.length !== 2) return null;
  const price = pieces[1].match(/^((?:\d{1,3}(?:,\d{2})*,\d{3}|\d{1,3}(?:,\d{3})+|\d+))(?:\.00)?(?![\d\w]|[.,]\d|\s*(?:[–—-]|to\s*\d|k\b|lakh|crore|%))/i);
  const amount = Number(price?.[1].replaceAll(',', ''));
  return Number.isInteger(amount) && amount >= 1 && amount <= 1e8 ? amount : null;
}

async function research(name, unit, now) {
  if (!/^[\p{L}\p{M} &+-]{3,64}$/u.test(name)) {
    throw bad('Use a short, generic service name without customer details, numbers, links or instructions.');
  }
  const { citations, reason } = await marketSources(name, unit);
  if (reason) return { reason };
  const sources = new Map();
  for (const { type, url_citation: citation } of citations.filter(Boolean)) {
    if (type !== 'url_citation' || typeof citation?.url !== 'string' || citation.url.length > 350) continue;
    let url;
    try { url = new URL(citation.url); } catch { continue; }
    const provider = url.hostname.replace(/^www\./, '');
    if (url.protocol !== 'https:' || url.port || url.username || url.password ||
        !/^(?:[a-z\d-]+\.)+[a-z]{2,24}$/i.test(provider) || /\.(?:local|internal|localhost)$/i.test(provider) ||
        [...url.searchParams.keys()].some(k => !k.startsWith('utm_'))) continue;
    url.search = url.hash = '';
    const domain = provider.split('.').slice(/\.(?:co|com|org|net)\.in$/.test(provider) ? -3 : -2).join('.');
    if (sources.has(domain)) continue;
    const excerpt = typeof citation.content === 'string' ? citation.content.trim() : '';
    const amount = excerpt.length <= 2400 ? publishedPrice(excerpt, name, unit) : null;
    if (amount) sources.set(domain, { provider, source: url.href, name, unit, amount, observed: new Date(now).toISOString().slice(0, 10) });
  }
  const matches = [...sources.values()];
  if (matches.length < 2) return { reason: 'Fewer than two distinct sources gave a comparable INR price excluding GST. No range suggested. Check the scope and use your own references.' };
  return range(matches, unit, { researched: true });
}

function range(matches, unit, extra) {
  const amounts = matches.map(r => r.amount);
  return { matches, low: Math.min(...amounts), high: Math.max(...amounts), unit, ...extra };
}
// Compare like units only. The optional model can identify a reference by
// index, never supply a price or edit a draft. Known prices stay local.
async function compare(store, rc, body, now = Date.now()) {
  const name = cleanLine(body.name, 80);
  const unit = body.unit;
  const search = key(name);
  if (search.length < 3 || !units.includes(unit)) throw bad('Enter a service and unit to check.');
  const known = rc.catalog.find(c => [c.name, c.id, ...c.keywords].some(k => key(k) === search));
  if (known) return { catalog: { id: known.id, name: known.name, unit: known.unit } };
  if (/\bmeta\b/.test(search) && !/whatsapp/.test(search)) {
    return { reason: 'Which Meta product? Confirm the API and setup work first. API credentials are not a service price.' };
  }
  const all = [...(store.settings.ownerProfile?.benchmarks || []), ...examples].filter(r => r.unit === unit);
  const current = all.filter(r => now - Date.parse(r.observed) < 90 * day && Date.parse(r.observed) <= now + 43200000);
  const canResearch = marketEnabled() && rc.aiAssist !== false && !current.some(r => !r.example && key(r.name) === search);
  if (body.research === true && canResearch) return research(name, unit, now);
  let selected = search;
  let assisted = false;
  if (!body.research && !current.some(r => key(r.name) === selected) && current.length && body.useAssistant === true) {
    if (!/^[\p{L} &+/-]{3,80}$/u.test(name)) throw bad('Use a generic service name without contact details for assisted matching.');
    const choices = [...new Set(current.map(r => key(r.name)))].filter(x => /^[\p{L} ]+$/u.test(x));
    const match = choices.length && await askJson('Match the technical service and scope to an equivalent reference. Return its zero-based index or -1 when uncertain.',
      JSON.stringify({ service: name, unit, choices }), '{"index":-1}', 60);
    if (Number.isInteger(match?.index) && choices[match.index]) {
      selected = choices[match.index];
      assisted = true;
    }
  }
  const matches = current.filter(r => key(r.name) === selected);
  if (!matches.length) return { canResearch, reason: all.some(r => key(r.name) === search) ? 'Reference over 90 days old. Re-check the source and date in Business details.' : 'No comparable current source. Add a dated reference in Business details, or set a custom price manually.' };
  return range(matches, unit, { assisted, canResearch: canResearch && !assisted });
}
module.exports = { profile, summary, compare };
