# QuoteDesk · Meeting implementation report

**17 December 2026 · Local working tree · Recordings 1–3**

**Decision:** Ready for an owner walkthrough with sample records. **Not cleared for live billing.**

The owner can start a quote from the dashboard, reuse a previous scope for a different customer, approve prices, and reconcile money without treating a payment claim as a receipt. All **179 offline tests passed**. The separate Chrome, isolated PostgreSQL and dependency-map checks passed too. The three-payer example below is a simulation, not a real bank transfer.

[Desktop and mobile preview](QuoteDesk-Overview.png) · [Operating guide](USER-JOURNEY.md) · [Decisions](DECISIONS.md) · [Integration requirements](INTEGRATIONS.md) · [Dependency explorer](knowledge-graph.html)

![Owner Overview in Chrome with synthetic quotes and invoices](QuoteDesk-Overview.png)

## What to show at the next meeting

1. **Overview → Top services · 30 days.** Select a service. New quote opens with one unit at the current rate. Tap again to increase quantity. Use the quote total shortcut on a phone.
2. **Recent quotes → Copy.** Enter another customer. Check the scope and current prices. A new draft contains no prior recipient, approvals, payment history or document links. Custom items require confirmation; carrying a manual discount is optional.
3. **New quote → Working estimate.** Confirm scope, view the 48-hour target, revise the amount, and see why a new approval is required. Finalise only the agreed version. Standard quotations retain their existing acceptance flow.
4. **Overview → Bank credits to review.** A separate credit stays out of Received and Outstanding. Open the invoice and check the amount, original entry and QR reference. A return is recorded only after the bank confirms it.
5. **Admin → Activity.** Filter by a quote number or action. See the actor, masked network, duration and outcome. A rejected workspace edit can appear as “Not completed” without changing the invoice.

## Meeting requirements and outcomes

Times restart in each recording and are approximate. **Local** means implemented in this working copy. **Conditional** means code and simulated checks exist but the operator must commission a provider or a worker. **Adapted** identifies a deliberate difference, not exact compliance with the original wording.

| Recording / time | Requested outcome | Status and implementation |
| --- | --- | --- |
| 1 · 00:00–02:42 | Keep the service affordable; compare databases and backups. | **Local comparison.** File storage for single-process development, Upstash Redis and optional Supabase PostgreSQL. Hosting, alternative stores and published cost examples are in [Integrations](INTEGRATIONS.md). No plan purchased or migration performed. |
| 1 · 00:00–01:10 | Back up every 30 days and reduce retained data. | **Conditional / adapted.** Manual by default. A separately scheduled worker encrypts, reads back, decrypts and reconciles. A folder, database, both, or optional named cloud remote are supported. Only eligible unsent drafts discarded for at least 30 days can be pruned, with explicit permissions and a verified database copy. Never auto-delete financial records. |
| 1 · 02:42–09:17 | Owner-first onboarding and service pricing. | **Local.** Business details, private prior billings, costs, write-offs, target margin, 30-day planning view, 60 starter services in 12 categories, seven optional variants, fixed bases, review controls, discounts and GST. Planning results are not audited profit. |
| 1 · 03:08–09:17 | Rules first; research only a missing price. | **Local + conditional.** Existing catalogue rates win. Compare same-unit, dated references. An optional owner-requested India lookup uses cited excerpts, not model-generated prices. A generic “Meta API” prompts clarification, not a fee. Live search is off by default and was not called in testing. |
| 1 · 09:32–11:27 | On-the-go invoicing, dropdowns, move the enquiry entry. | **Local.** Mobile catalogue, search, quantity, review, live total, 30-second direct UPI and 2–10 minute QR choices. The workspace enquiry entry is inside New quote; the public form remains for incoming enquiries. |
| 1 · 14:16–20:48 | Keep customer document links private and consistent. | **Adapted.** Short-lived document access removes the query from the visible address bar after opening. The original emailed link is still confidential. Hiding an address is not authentication. |
| 1 · 24:21–32:26 | No payer UTR, automatic status, duplicate handling and refunds. | **Local + conditional.** The payer reports payment without a UTR. Direct UPI requires bank evidence. Signed final-credit and optional Razorpay paths were exercised with fixtures. A second bank debit is not preventable by an ordinary UPI URI. See the settlement example below. |
| 1 · 33:33–34:29 | Delete eligible drafts together with one confirmation. | **Local.** Select up to 100, review the batch once and optionally remember approval for ten minutes within that admin session. A changed, sent, financial or ineligible entry stops the whole batch. |
| 1 · 35:09–41:56 | Quick repeat sales; distinguish invoices from frequent quotes. | **Local.** Overview ranks up to five services by distinct invoices over 30 days. New quote shows up to six frequent services by distinct saved quotes over 30 days. Recently sold uses invoice dates; Recently quoted includes unsold work. Past custom pricing is not silently imported. |
| 1 · 41:56–42:54 | Variable scope disclaimer and a final invoice within 48 hours. | **Adapted.** A working estimate is not a tax invoice. Scope confirmation starts a 48-hour target and a dashboard reminder. Revision retires the earlier approval. The owner issues once; no automatic charging or invoicing on a timer. |
| 1 · 42:54–end; 2 · 00:00–02:37 | Independent sessions and persistent payment destination. | **Local.** A live QR keeps its original reference, amount and UPI destination even when another session changes settings. New QRs use the new account. Signing out does not erase invoices or payment history. |
| 2 · 02:37–05:42 | Accountability, app verification, staff scope. | **Local + conditional.** Searchable 30-day activity, operator outcomes, separate financial journal, optional authenticator enrolment and staff-specific own/shared visibility and draft rights. Staff do not settle or publish. Masked networks are not Wi-Fi names; page views and outages are not a complete forensic record. |
| 2 · 06:39–12:35; 3 · 00:00–07:37 | Maintain decisions, phases, ERD, flow and source-derived map. | **Local.** The [project guide](../README.md) links all requested engineering notes and the [handoff](AGENT-HANDOFF.md). The explorer covers **67 files and 227 connections**. Its search, filters, dependency navigation and reset were exercised in Chrome. It is a source snapshot, not a runtime trace. |

## Payment evidence and limits

**Test: three viewers, ₹20 remaining on the invoice.** Three concurrent viewers received the same QR reference. A synthetic bank delivery contained three distinct settled credits of ₹20 in a different order from their timestamps.

| Check | Observed locally |
| --- | --- |
| Amount credited in the simulated statement | ₹60 across three entries |
| Applied to this QR | ₹20 once, from the earliest matching credit |
| Initially held for review | ₹40 across two separate entries; neither increased sales |
| After two simulated bank-return confirmations | Both exceptions marked returned; invoice remained paid |
| Repeated delivery of all three entries | Three repeats recognised, no new receipt or return |
| Equal-time entries in a separate test | Nothing booked until the administrator identified the first full entry |

**Direct UPI without a feed:** verify the real statement first. After verifying or retiring the original QR, use **Record an extra bank credit** with a distinct reference, exact amount and confirmation. If the bank has already returned the full amount to the payer, use **Record a completed return** with that separate reference. These controls record evidence; they do not move money. In the phone test, recording and returning an extra ₹20.50 left all four financial cards unchanged, and the filtered CSV contained one receipt.

**Connected options:** an approved bank adapter must send final credits with the correct original destination, reference, amount and chronological evidence. It is not a universal bank connector. The optional Razorpay path can reconcile eligible duplicate captures and request refunds only with the required merchant settings. Neither bank-level prevention nor actual refund settlement was proven here. If a payer is debited but a merchant credit is not confirmed, do not request a second payment or issue a speculative refund.

## Pricing and continuity decisions

- **Example scope:** a static dashboard and Supabase setup use saved rates where available. Clarify the missing Meta product and implementation before charging for it. The price of integration is not the price of a key or recurring messaging fees.
- **Research:** owner-supplied observations are compared by unit and date. The optional OpenRouter web tool requires opt-in, AI assistance enabled and an available shared allowance. It requests only a generic service and billing unit plus the Indian market. Two distinct qualifying source domains are required for a web range. The source must be checked before a custom-line review; cancelling that review leaves the quote unchanged. Results are not verified offers. Search may incur charges. The shared cap is one attempted request per 21 free-text briefs, not measured cost savings.
- **Backup choices:** Google Drive and MEGA can use an operator-configured rclone remote. JioAICloud uses a desktop-synced private folder, not a native QuoteDesk API. A local write does not prove an off-site copy. Confirm independent retrieval and restore before relying on any destination. A damaged read-back was rejected in a simulated remote test. Removing the return from a test archive also failed reconciliation, despite unchanged sales totals.
- **Maintainability:** reuse the existing price calculation, one draft-eligibility rule, a single export projection and shared backup verifier. No new runtime npm dependency. Source changes require a documentation review and graph rebuild, not a promise of continuous automatic maintenance.

## Verification · 17 December 2026

| Offline suite | Passed |
| --- | ---: |
| Security regression | 65 |
| Invoice and payment workflows | 19 |
| Administrator verification | 13 |
| Sessions | 13 |
| Authorization | 16 |
| Other defensive checks | 15 |
| Operations and recovery | 21 |
| Meeting acceptance | 17 |
| **Total** | **179 of 179** |

No failed, skipped, cancelled or pending tests. The 17 meeting tests and recovery drill are included above, not added again. Node.js 20.19.3 reported a non-fatal module-format warning when loading the shared browser backup helper.

| Additional local check | Result |
| --- | --- |
| Isolated Chrome | Passed. Synthetic recipients, no browser exceptions or API errors observed in the scripted run. Sign-in, quote, customer documents, original QR, manual evidence, returns, CSV, backup, draft pricing, owner controls and activity exercised. |
| Layout | No page-level horizontal overflow on Overview, New quote and Bank credits at 320, 344, 360, 375, 390, 412, 430, 540, 640, 768, 820, 960, 1,024, 1,200, 1,366 and 1,536 CSS pixels. The phone shortcut row scrolls within its own area. |
| Isolated PostgreSQL | Schema applied twice; concurrent writers, stale data protection, verified backup before eligible cleanup, seven encrypted copies retained, recent discard and invoice protected. Failed-edit activity preserved the original records. The transport was simulated, not hosted Supabase. |
| Dependency map | Build `f0a3cb2cd9fe`. Verified navigation and mobile fit. Static edges do not prove runtime behaviour. |

## Decisions before a live pilot

| Owner | Required action |
| --- | --- |
| Finance | Choose manual statement matching or an approved bank/provider connection. Reconcile real two-device payment, late-credit, duplicate and refund results in an authorised test environment. |
| Business owner | Confirm catalogue, margin assumptions, price examples, GST, the scope-confirmation deadline, staff permissions and any paid search budget. |
| Operator | Choose commercial hosting and a shared store. Validate identity callbacks, authenticator recovery, email receipt, physical phone/scanner behaviour, the worker schedule and remote recovery. |
| Release reviewer | Review the whole working tree including untracked source. Confirm backup restoration, independent assessment and rollback ownership before approving deployment. |

**No release was performed.** No existing customer records were used for verification. No live charge, refund, cloud upload, provider enrolment, migration, scheduled task, commit, push or deployment was made. No existing business data was deleted. Synthetic fixtures ran in disposable local workspaces.

[Acceptance plan](PLAN.md) · [Roadmap](ROADMAP.md) · [Architecture](SYSTEM-ARCHITECTURE.md) · [Feature dependencies](FEATURE-DEPENDENCIES.md) · [Data flow](DATA-FLOW.md) · [Database ERD](DATABASE-ERD.md) · [Deployment](DEPLOYMENT-ARCHITECTURE.md) · [Release checklist](production-checklist.md)
