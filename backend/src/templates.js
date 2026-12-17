// Templates store scope, not prices. Every preview uses the currently saved rate card.
const { randomUUID } = require('node:crypto');
const { price } = require('./pricing');
const { cleanLine } = require('./security');
const bad = message => Object.assign(new Error(message), { code: 400 });
const bundles = [
  ['simple_website', 'Simple website', 'low', 'normal', [['web_pages', 5], ['auth', 1], ['deployment', 1]]],
  ['online_store', 'Online store', 'medium', 'normal', [['web_pages', 12], ['ecommerce', 1], ['payments', 1], ['admin_dashboard', 1], ['notifications', 2], ['integration', 1], ['deployment', 1], ['maintenance', 3]]],
  ['mobile_app', 'Mobile app', 'medium', 'rush', [['mobile_app', 2], ['auth', 1], ['payments', 1], ['admin_dashboard', 1], ['reports', 1]]],
];
function scope(body, rc) {
  const ids = new Set(rc.catalog.map(c => c.id));
  if (!Array.isArray(body.items) || !body.items.length || body.items.length > Math.min(100, ids.size)) throw bad('Choose from 1 to 100 catalogue services');
  const seen = new Set();
  const items = body.items.map(item => {
    if (!item || !ids.has(item.id) || seen.has(item.id)) throw bad('A selected service is no longer in the catalogue or was selected twice');
    if (!Number.isSafeInteger(item.qty) || item.qty < 1 || item.qty > 1000) throw bad('Quantity must be a whole number between 1 and 1,000');
    seen.add(item.id);
    return { id: item.id, qty: item.qty };
  });
  if (!['low', 'medium', 'high'].includes(body.complexity) || !['normal', 'rush'].includes(body.urgency)) throw bad('Choose a valid complexity and delivery speed');
  return { items, complexity: body.complexity, urgency: body.urgency };
}
function list(rc, internal = false) {
  const services = rc.catalog.map(c => ({ id: c.id, name: c.name, unit: c.unit, category: c.category, defaultQty: Math.min(1000, Math.max(1, c.defaultQty || 1)) }));
  const active = new Set(services.map(c => c.id));
  const starters = bundles.filter(b => b[4].every(([id]) => active.has(id))).map(([id, name, complexity, urgency, picks]) => ({
    id: 'bundle_' + id, name, group: 'Project templates', complexity, urgency, items: picks.map(([id, qty]) => ({ id, qty })),
  }));
  const singles = services.map(c => ({ id: 'service_' + c.id, name: c.name, group: 'Service templates',
    complexity: 'medium', urgency: 'normal', items: [{ id: c.id, qty: c.defaultQty }] }));
  // Keep saved templates intact when the catalogue changes. Do not silently omit missing lines.
  const saved = internal ? (rc.templates || []).map(t => ({ id: t.id, name: t.name, group: 'Saved team templates',
    ...{ items: t.items.map(i => ({ id: i.id, qty: i.qty })), complexity: t.complexity, urgency: t.urgency },
    unavailable: t.items.some(i => !active.has(i.id)) })) : [];
  return { services, templates: [...saved, ...starters, ...singles] };
}
function estimate(body, rc) {
  const p = price(scope(body, rc), rc);
  if (!Number.isSafeInteger(p.total)) throw bad('Cannot calculate this estimate with the current rate card');
  return { subtotal: p.subtotal, gst: p.gst, gstPercent: p.gstPercent, total: p.total, currency: p.currency,
    lines: p.lines.filter(l => !l.overhead).map(l => ({ name: l.description, qty: l.qty, unit: l.unit, amount: l.amount })) };
}
function save(body, rc) {
  const name = cleanLine(body.name, 80);
  if (!name) throw bad('Give the template a name');
  const saved = rc.templates || [];
  if (saved.length >= 100) throw bad('The rate card already has 100 saved templates');
  if (saved.some(t => t.name.toLowerCase() === name.toLowerCase())) throw bad('A team template with this name already exists');
  const template = { id: 'saved_' + randomUUID(), name, ...scope(body, rc) };
  rc.templates = [...saved, template];
  return template;
}
module.exports = { list, estimate, save };
