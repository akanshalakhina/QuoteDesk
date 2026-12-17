// Scope confirmation is not a tax event. Never raise, pay or change a
// confirmed estimate until the owner explicitly finalises or reopens it.
const confirmed = q => q.provisional?.confirmedAt && !q.invoiceNumber;
const target = 48 * 3600000;
const notice = 'Working estimate only, not a tax invoice. If complexity or scope changes, we will ask you to approve the revised price. We aim to issue the final invoice within 48 hours of scope confirmation. No payment is due yet.';
function confirm(q, by) {
  if (confirmed(q)) return;
  const at = Date.now();
  Object.assign(q.provisional, {
    confirmedAt: new Date(at).toISOString(), dueAt: new Date(at + target).toISOString(),
    by, approvedTotal: q.pricing.total,
  });
  q.events.push({ at: q.provisional.confirmedAt, type: 'info', text: `Scope confirmed by ${by}. Final invoice due within 48 hours.` });
}
function reopen(q) {
  if (!q.provisional || q.status !== 'sent' || q.invoiceNumber || q.delivery?.status === 'queued') {
    throw Object.assign(new Error('Only a published working estimate with no queued delivery can be revised.'), {code: 409});
  }
  const previous = q.provisional;
  (q.versions ||= []).push({ ...previous, sentAt: q.sentAt, lines: structuredClone(q.pricing.lines), total: q.pricing.total });
  q.provisional = { revision: previous.revision + 1 };
  q.status = 'needs_review';
  q.reason = 'Revised scope requires a new customer confirmation';
  for (const key of ['sentAt', 'delivery', 'sentBy', 'minutesToSend', 'token']) delete q[key];
  q.events.push({ at: new Date().toISOString(), type: 'edited', text: 'Revision started. Prior approval and document link retired.' });
}
module.exports = { confirmed, confirm, reopen, notice };
