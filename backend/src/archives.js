// One explicit projection for manual exports and scheduled archives. Do not
// export account, session, URL, QR image, mail queue or staff-binding state.
const db = require('./db');
const ledger = require('./ledger');
const ops = require('./operations');
const invoice = require('./invoice');
const { eligible } = require('./quote-tools');
const day = 86400000;
const discardAge = 30 * day;
// Never shorten discard eligibility when an owner asks for more frequent copies.
const schedules = Object.freeze({ manual: 0, daily: 1, weekly: 7, backup: 30, prune: 30 });

function snapshot() {
  const s = db.load();
  // This is a business export, not a replica of authentication data or public access links.
  const quotes = s.quotes.map(q => ({
    id: q.id, number: q.number, status: q.status, createdAt: q.createdAt, client: q.client,
    source: q.source, text: q.text, extraction: q.extraction, pricing: q.pricing, terms: q.terms,
    adjustment: q.adjustment, provisional: q.provisional, versions: q.versions, sentAt: q.sentAt, acceptedAt: q.acceptedAt, invoiceNumber: q.invoiceNumber,
    paidAmount: q.paidAmount, paidAt: q.paidAt, duplicateCharges: q.duplicateCharges,
    payments: q.payments?.map(({ id, at, recordedAt, amount, mode, ref, by, requestId, gatewayId, milestone }) =>
      ({ id, at, recordedAt, amount, mode, ref, by, requestId, gatewayId, milestone })),
    events: q.events?.map(({ at, type, text }) => ({ at, type, text: ops.safeText(text) })), reason: q.reason,
    payRequests: q.payRequests?.map(r => ({ id: r.id, ref: r.ref, amount: r.amount, status: r.status,
      createdAt: r.createdAt, expiresAt: r.expiresAt, gateway: r.gateway, gatewayId: r.gatewayId })),
  }));
  ledger.validate(s);
  const rateCard = db.getRateCard();
  const journal = s.journal || [];
  return {
    version: 2, at: new Date().toISOString(), company: invoice.company(), ownerProfile: s.settings.ownerProfile, counters: s.counters, rateCard, quotes, journal,
    manifest: ledger.manifest(quotes, rateCard, journal),
  };
}

function discarded(store, now) {
  const pending = new Set((store.mailQueue || []).map(job => job.quoteId));
  return store.quotes.filter(q => {
    if (q.status !== 'discarded' || !eligible(q) || pending.has(q.id)) return false;
    const last = q.events?.at(-1);
    // Require a known final discard date; creation age alone never qualifies.
    return last?.type === 'discarded' && Date.parse(last.at) <= now - discardAge;
  });
}
function status(store, now = Date.now()) {
  const last = store.archiveRun;
  const policy = store.settings.archivePolicy || 'manual';
  const days = Object.hasOwn(schedules, policy) ? schedules[policy] : 0;
  const verifiedAt = Date.parse(last?.at);
  const next = days && Number.isFinite(verifiedAt) ? verifiedAt + days * day : null;
  return {
    policy, days, last, next: next == null ? null : new Date(next).toISOString(),
    due: days > 0 && (next == null || next <= now),
    eligible: discarded(store, now).length,
  };
}
module.exports = { snapshot, status, discarded, schedules };
