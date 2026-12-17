# Acceptance plan · December meeting

**Goal:** the owner can prepare a reviewed, correctly priced document on a phone in front of a customer without retyping known work. Reusing a service must not reuse the earlier customer's identity or payment. Protect the distinction between a quote, an invoice, a reported payment and settled funds.

**Scope:** one business per workspace. No live account registration, bank access, outbound transfers, data migration, cloud scheduling or release is part of the local change. Times below restart per recording. Transcript labels are approximate. The [decision register](DECISIONS.md) resolves ambiguous instructions.

| Recording | Acceptance condition | Evidence or remaining gate |
| --- | --- | --- |
| 1 · 00:00–03:29 | Compare low-cost storage; a verified archive must precede any scheduled cleanup. | Local backup and database fixtures. Operator must approve a target, restore and schedule. |
| 1 · 02:42–09:17 | Business profile and catalogue price known work first. Keep unpriced Meta work separate. Never silently assign an API price. | Scope/variant and benchmark tests. Owner supplies actual brochure prices and observes AI use. |
| 1 · 09:32–15:42 | Short QR durations via select; mobile-first quote creation; move enquiry entry; shorten exposed document URLs. | Browser and document tests. Confirm real email links and return from a UPI app on physical phones. |
| 1 · 16:07–31:47 | Two viewers see the same active QR. Only one matching credit is revenue. Ambiguity, late credits and extras require reconciliation. | Local multi-viewer, settlement and simulated provider tests. Bank and gateway sandbox evidence still required. |
| 1 · 33:33–34:29 | Review the whole selection, confirm once, optionally reuse verification for ten minutes. Financial history is never a deletable draft. | Batch fixture, selection UI. |
| 1 · 35:09–41:56 | Top five invoiced services separate from recent transactions. One tap to add; copy scope and reprice for a different client. | Ranking and copy fixtures; phone layout tested in Chrome. |
| 1 · 41:56–42:54 | Warn that scope may change; require a fresh decision when the price changes; show 48-hour target. | Working-estimate state transitions, print/email and mobile check. |
| 1 · 42:54 onward; 2 · 00:00–02:37 | Different sessions must not reroute a live payment. Logging out must not delete invoices, QR history or receipts. | Original UPI address snapshot, session and ledger tests. Rehearse multi-instance delivery before launch. |
| 2 · 02:37–05:42 | Admin action history, optional app factor, explicit staff visibility and optional draft creation. | Permission, time-code and admin activity fixtures. Real identity provider still untested. |
| 2 · 06:39–12:35; 3 · 00:00–07:37 | Maintain the decision history, phase plan, operating guides, ERD, data paths and an explorer derived from code. | Local documents and generated map; content accuracy still needs human review on each change. |

## Repeat for the next release

1. Identify the touched flow in the [feature matrix](FEATURE-DEPENDENCIES.md) and open the graph to see its dependants. Record the decision before changing behaviour.
2. Use a disposable workspace and synthetic records. Check the happy path, pending state, retry and final reconciliation. Keep saved customer and company settings intact.
3. Run the meeting suite, the full suite, the platform checks and the graph freshness check. Report actual counts, failures and conditions not covered. Do not add subsets to the full suite.
4. Share the [roadmap](ROADMAP.md) and update the handoff. Live verification is a separate, explicitly approved release step with a rollback owner.

---
[Project home](../README.md) · [Release report](MEETING-REPORT.md) · [Next agent](AGENT-HANDOFF.md) · [Interactive map](knowledge-graph.html)
