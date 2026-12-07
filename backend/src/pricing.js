// Deterministic pricing engine. Same input -> same price, every time. No AI here.
const round = (n) => Math.round(n);

function price({ items, custom = [], complexity = 'medium', urgency = 'normal', returning = false }, rc) {
  const mult = rc.complexityMultiplier[complexity] || 1;
  const r = rc.rates;
  const o = rc.overheads;
  const lines = [];
  let devHours = 0, allHours = 0;

  for (const it of items) {
    const c = rc.catalog.find((x) => x.id === it.id);
    if (!c) continue;
    const qty = Math.max(0, Number(it.qty) || 0);
    let amount = 0, hours = 0;
    for (const [role, h] of Object.entries(c.hours)) {
      const hh = (it.hoursOverride?.[role] ?? h) * qty * mult;
      hours += hh;
      amount += hh * r[role];
      if (role === 'dev') devHours += hh;
    }
    allHours += hours;
    lines.push({ id: c.id, description: c.name, qty, unit: c.unit, hours: +hours.toFixed(1), rate: round(amount / (hours || 1)), amount: round(amount) });
  }

  // Custom lines typed in by the team for work that is not in the rate card (fixed price, no complexity factor)
  for (const c of custom || []) {
    const amount = round(Math.max(0, Number(c.amount) || 0));
    if (amount > 0 && c.description) lines.push({ id: c.id, description: c.description, qty: 1, unit: 'lot', hours: 0, rate: amount, amount, custom: true });
  }

  const add = (description, hours, rate) => {
    const amount = round(hours * rate);
    lines.push({ id: description.toLowerCase().replace(/\W+/g, '_'), description, qty: 1, unit: 'lot', hours: +hours.toFixed(1), rate, amount, overhead: true });
    return amount;
  };
  if (allHours > 0) {
    add('Project management', allHours * o.pmPercentOfHours / 100, r.pm);
    add('Quality assurance & testing', devHours * o.qaPercentOfDevHours / 100, r.qa);
  }
  const base = lines.reduce((s, l) => s + l.amount, 0);
  const contingency = round(base * o.contingencyPercent / 100);
  const rush = urgency === 'rush' ? round((base + contingency) * o.rushPercent / 100) : 0;
  const discount = returning ? round((base + contingency + rush) * o.returningClientDiscountPercent / 100) : 0;
  const subtotal = base + contingency + rush - discount;
  const gst = round(subtotal * rc.gstPercent / 100);
  const total = subtotal + gst;
  const totalHours = lines.reduce((s, l) => s + l.hours, 0);
  const days = Math.ceil(totalHours / (rc.team.people * rc.team.hoursPerDay) * (urgency === 'rush' ? 0.75 : 1));

  return {
    lines, complexity, multiplier: mult, urgency,
    base, contingency, rush, discount, subtotal,
    gstPercent: rc.gstPercent, gst, total,
    totalHours: +totalHours.toFixed(1),
    timelineWeeks: Math.max(1, Math.ceil(days / 5)),
    currency: rc.currency,
  };
}

module.exports = { price };
