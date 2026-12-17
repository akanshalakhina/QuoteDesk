# Release roadmap

Each phase has a deliverable and an exit check. Local completion does not grant permission to move customer information, connect a production account or spend money.

| Phase | Focus and state | Definition of done | Responsible person |
| --- | --- | --- | --- |
| 0 | Baseline · checked locally | Preserve the existing working tree. Confirm the offline suites for authentication, customer separation, mail, pricing, payments and recovery. | Engineer |
| 1 | Owner workflow · built locally | Private business details, editable categories, service variants, reviewed gaps, mobile quote shortcuts, protected batch deletion and explicit scope revision. | Business owner reviews example rates and actual mobile workflow. |
| 2 | Settlement · implemented against fixtures | Single active reference, stable payee, no payer-entered UTR, verified ledger entry, exception/return queue and customer status. | Finance chooses manual bank matching, a signed bank bridge or a supported provider. |
| 3 | Access and continuity · built locally | Scoped staff drafts, optional app verification, history, reviewed backup policy and verified worker. Maintain data map and decisions. | Workspace owner and operator. |
| 4 | Staging · awaiting approval | Use non-production HTTPS, provider test modes, a private store and a separate recoverable snapshot. Verify real return flows, simultaneous clients, mail, MFA, backup failure behaviour and independent restoration. | Operator records dated evidence, cost and rollback steps. |
| 5 | Pilot · not deployed | Approve a single workspace, phone/browser results, monitoring, escalation and support. Reconcile all issued documents and deposits. Disable optional integrations with uncertain results. | Owner authorises an explicit release. |
| 6 | Ongoing | Review the last 30 days of delivery exceptions, held credits, unpaid invoices, overdue working estimates, service needs and backup freshness. Refresh price sources and docs. | Owner monthly; engineer each release. |

## Next decisions, in priority order

1. **Payment confirmation.** If the bank cannot provide final credits with reference, amount and original destination, keep direct UPI in manual mode. Do not show “paid” from a click or a countdown.
2. **Restore capability.** Select a store, account, independent encrypted destination and retention policy. Rehearse a full restore before allowing any cleanup.
3. **Operational ownership.** Assign staff accounts, enrol recovery, confirm who can finalise revised estimates and who reviews extra deposits. Test on actual phones before relying on the workflow at events.
4. **Business sign-off.** Review prices, scope exclusions, GST treatment, customer messaging and deployment terms. Decide whether opt-in AI adds value at all.

**Hold release** for any unaccounted settlement, lost document, failed restore, incorrect recipient visibility or unresolved change to the payment destination. A managed restore or cutover is not performed by this roadmap.

---
[Project home](../README.md) · [Release report](MEETING-REPORT.md) · [Next agent](AGENT-HANDOFF.md) · [Interactive map](knowledge-graph.html)
