// Deterministic pricing engine. Same input -> same price, every time. No AI here.
const round = (n) => Math.round(n);

// Round once to whole rupees. Use integer basis points for common rates so
// a decimal percentage cannot move a half-rupee tie below the rounding point.
function percentOf(rupees, rate) {
  const points = round(rate * 100);
  if (!Number.isSafeInteger(rupees) || points / 100 !== rate) return round(rupees * rate / 100);
  return Math.trunc(rupees / 10000) * points + round((rupees % 10000) * points / 10000);
}

// The applicable treatment is selected by the reviewer, not inferred from a
// billing address. Both variants use the same pre-tax subtotal and total GST.
function taxLines(gst, rate, mode) {
  if (!rate) return [{ label: 'GST @ 0%', amount: 0 }];
  if (mode === 'inter') return [{ label: `IGST @ ${rate}%`, amount: gst }];
  return ['CGST', 'SGST'].map(name => ({ label: `${name} @ ${rate / 2}%`, amount: gst / 2 }));
}

// A single explicit adjustment replaces loyalty; never stack the two.
function parseDiscount(input) {
  if (input == null || input.kind === 'none') return null;
  const { kind, value } = input;
  const valid = kind === 'percent' ? Number.isFinite(value) && value > 0 && value < 100 && Math.round(value * 100) / 100 === value
    : kind === 'fixed' && Number.isSafeInteger(value) && value > 0 && value <= 1e8;
  if (!valid) throw Object.assign(new Error('Enter a positive whole rupee amount or a percentage below 100 with up to two decimal places.'), { code: 400 });
  return { kind, value };
}

function price({ items, custom = [], complexity = 'medium', urgency = 'normal', returning = false, adjustment = null, gstMode = 'intra' }, rc) {
  if (!['intra', 'inter'].includes(gstMode)) {
    throw Object.assign(new Error('Choose intra-state or inter-state GST treatment.'), { code: 400 });
  }
  const mult = rc.complexityMultiplier[complexity] || 1;
  const r = rc.rates;
  const o = rc.overheads;
  const lines = [];
  let devHours = 0, allHours = 0;

  for (const it of items) {
    const c = rc.catalog.find((x) => x.id === it.id);
    if (!c) continue;
    const qty = Math.max(0, Number(it.qty) || 0);
    const fixedRate = it.unitPrice ?? c.fixedPrice;
    if (fixedRate) {
      const hours = Object.values(c.hours).reduce((sum, h) => sum + h, 0) * qty;
      lines.push({ id: c.id, description: c.name, scopeNote: c.scopeNote || '', category: c.category, qty,
        unit: c.unit, hours: +hours.toFixed(1), rate: fixedRate, amount: fixedRate * qty, fixed: true,
        ...(it.unitPrice != null ? { priceOverride: true } : {}) });
      continue;
    }
    let amount = 0, hours = 0;
    for (const [role, h] of Object.entries(c.hours)) {
      const hh = (it.hoursOverride?.[role] ?? h) * qty * mult;
      hours += hh;
      amount += hh * r[role];
      if (role === 'dev') devHours += hh;
    }
    allHours += hours;
    lines.push({ id: c.id, description: c.name, scopeNote: c.scopeNote || '', category: c.category, qty, unit: c.unit, hours: +hours.toFixed(1), rate: round(amount / (hours || 1)), amount: round(amount) });
  }

  // Custom lines typed in by the team for work that is not in the rate card (fixed price, no complexity factor)
  for (const c of custom || []) {
    const amount = round(Math.max(0, Number(c.amount) || 0));
    const qty = c.qty ?? 1;
    if (amount > 0 && c.description) lines.push({ id: c.id, description: c.description, qty,
      unit: c.unit || 'lot', hours: 0, rate: amount / qty, amount, custom: true });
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
  const contingency = percentOf(base, o.contingencyPercent);
  const rush = urgency === 'rush' ? percentOf(base + contingency, o.rushPercent) : 0;
  const gross = base + contingency + rush;
  const override = parseDiscount(adjustment);
  const percent = override?.kind === 'percent' ? override.value : returning ? o.returningClientDiscountPercent : 0;
  const discount = override?.kind === 'fixed' ? override.value : percentOf(gross, percent);
  if (discount && discount >= gross) throw Object.assign(new Error('The discount must leave a positive pre-tax balance.'), { code: 400 });
  const discountLabel = override ? (override.kind === 'fixed' ? 'Fixed discount' : `Discount (${percent}%)`) : 'Returning client discount';
  const subtotal = gross - discount;
  const gst = percentOf(subtotal, rc.gstPercent);
  const total = subtotal + gst;
  const totalHours = lines.reduce((s, l) => s + l.hours, 0);
  const days = Math.ceil(totalHours / (rc.team.people * rc.team.hoursPerDay) * (urgency === 'rush' ? 0.75 : 1));

  return {
    lines, complexity, multiplier: mult, urgency,
    base, contingency, rush, discount, discountLabel, subtotal,
    gstPercent: rc.gstPercent, gst, gstMode, gstLines: taxLines(gst, rc.gstPercent, gstMode), total,
    totalHours: +totalHours.toFixed(1),
    timelineWeeks: Math.max(1, Math.ceil(days / 5)),
    currency: rc.currency,
  };
}

module.exports = { price, parseDiscount };
