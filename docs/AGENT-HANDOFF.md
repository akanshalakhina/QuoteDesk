# QuoteDesk · implementation and agent handoff

**Native owner pilot · 17 December 2026.** Read the [mobile guide](../mobile/README.md) and [assurance brief](INDEPENDENT-ASSURANCE.md). Android native views and SwiftUI call the existing admin endpoints over a paired, private Tailscale link. No new data store or unattended service. The Android pilot was built and signature-verified, and its network class exercised on a JVM; Swift grammar and project references were checked, not compiled. The 48 existing workflow/meeting cases passed. Real phones, iOS signing, merchant results, browser features not ported, and independent assurance remain outside this check. The web dependency explorer covers the existing web and server sources, not native projects.

**Local checkpoint:** 2026-12-17 · `E:\Invoice\QuoteDesk` · branch `main` · base HEAD `a001f05` · Node `v20.19.3`

**Owner workflow follow-up, 17 December:** Admin business setup now creates review-only fixed-price packages, reused from My services and + Quote. Owner-only recent contact selection, draft and invoice buyer GSTIN/address, gap-only optional assistance and a single role-scoped Overview read are in place. A hidden tab skips the dashboard refresh. Backup preferences support daily, weekly and 30-day copies; no job is scheduled by the app. See the [India decision brief](QuoteDesk-India-Research.pdf) and [monthly cost model](QuoteDesk-India-Costs.xlsx). Do not start a production migration or cleanup without approval.

**Payment and workspace follow-up, 17 December.** The newest local changes are in the existing Node server and browser workspace. Quotes and Overview surface an approved static website price before a sale without fabricating a bestseller. Quotes has five recent activities, invoice links and reversible multi-draft discard/restore. The AI explainer in Business details was removed without changing the budget. Staff use Admin → Workspace; invoice visibility is independent from scope and draft creation. Sensitive changes require email verification even when a development login is password-only. Admin → Transactions searches beyond the latest 50 journal rows. Admin → Security shows active sessions and account changes. Each new team sign-in can restore temporary encrypted tab state across reloads; unsaved changes are not a cloud record. An open QR and its original destination survive unrelated settings changes. The customer status page and the open owner invoice can request provider reconciliation when a notification is late.

**Latest focused verification:** 48/48 offline functional checks (28 meeting cases plus 20 workflow cases). A four-viewer direct UPI fixture recorded one receipt, held three extra credits and ignored a repeated report. Synthetic provider cases exercised a delayed notification, tied captures and conditional refund outcomes. Two separate Chrome contexts signed in, one changed the receiving ID using test email verification and signed out, the other restored the original QR and settled it. Only the next code used the new destination. The customer confirmation page updated automatically after a verified receipt. The main responsive checks covered 16 widths from 320 to 1,536 CSS px; no observed browser exceptions or API failures. Disposable PostgreSQL checks passed. Not a full-suite rerun, bank test, independent security review, physical-device test or production approval. No real credentials or external service activation needed for these fixtures.

**Previous focused verification:** 42 functional cases passed, plus isolated Chrome (16 widths, no observed browser or API errors) and disposable PostgreSQL (51 calls, seven archives retained). This is not a full rerun of the earlier checkpoint. Hosted backups, providers, physical phones and deployment remain unverified.

**Earlier meeting checkpoint: 179/179 tests passed, no failures or skips.** This includes the existing defensive modules and the December meeting workflows. The encrypted recovery drill, in-memory PostgreSQL, isolated Chrome and interactive dependency checks also passed. This is not production approval, an external payment confirmation, a managed restore or independent certification.

Start with the [meeting report](MEETING-REPORT.md), [decisions](DECISIONS.md), [interactive dependency map](knowledge-graph.html), [journeys](USER-JOURNEY.md) and [integration notes](INTEGRATIONS.md). The [project index](../README.md) links the maintenance plan, roadmap, ERD, deployment and data flows. Keep these current in the same change as their implementation.

**Overview and pricing follow-up:** Team Overview renders its charts inline inside the navy workspace, with recent records and a compact setup checklist. Keep the separate customer and guest projections. Admin-only Add item and Edit price use the same server-side pricing for previews and creation. Custom prices require review; only explicit opt-in saves a catalogue item. Quote copies restore catalogue rates, and separately confirmed custom quantities are preserved. The original meeting report, counts and earlier screenshots are historical snapshots.

## For the next agent

1. Open the **current working tree** at `E:\Invoice\QuoteDesk`, not HEAD alone. It contains pre-existing edits and untracked source and tests. A clean clone or this note alone will not contain them. Inspect the status first and preserve unrelated work. Nothing was committed, pushed or deployed in this pass.
2. Keep local checks isolated: synthetic identities, disposable data, loopback HTTP and mocked providers only. Do not copy secrets, access production records, send real mail or initiate real payments. Obtain explicit approval before using a sandbox, a hosted store or any deployment.
3. Reproduce the checks below. Then plan the staging gates at the end of this file. Keep authorization, customer isolation, quoting, invoice acceptance, payment reconciliation and exports covered together. Do not treat a successful provider submission as proof that an email reached an inbox or a payment settled.

## Reproduce the checks

From `E:\Invoice\QuoteDesk` in PowerShell, with project dependencies installed:

```powershell
git status --short --branch
node --version
npm.cmd run test:defenses
npm.cmd run test:operations
npm.cmd run test:recovery
npm.cmd run test:meeting
npm.cmd test
npm.cmd run docs:check
git diff --check
```

The focused permission and request suites account for 31 cases. The 21 operations tests include one recovery drill. These are subsets, not extra passes. The earlier working tree passed 160. This meeting pass adds nineteen cases, no new npm runtime dependency and no mandatory new setting for the existing paths. The bank bridge, authenticator and scheduled backups are optional and require operator setup. See [integrations](INTEGRATIONS.md).

| Offline suite | Passed |
| --- | ---: |
| Security regression | 65 |
| Invoice and payment workflow | 19 |
| Administrator MFA | 13 |
| Sessions | 13 |
| Authorization | 16 |
| Other request and data protections | 15 |
| Operations and recovery | 21 |
| Meeting acceptance | 17 |
| **Total** | **179** |

**Latest coverage:** with ₹20 remaining, three synthetic viewers shared one QR. Three ordered final credits produced one ₹20 receipt and two held entries. Returning the two extras and repeating the original delivery did not change sales. Plain UPI also supports manual recording of a separate deposit and a confirmed return. The phone journey uses ₹20.50 and checks the financial cards, activity, archive and one-receipt CSV. Missing returns fail archive verification. A failed operator edit leaves the financial record untouched. Optional search and remote transfer were simulated, not commissioned. The dependency explorer has 67 source files and 227 edges (`f0a3cb2cd9fe`).

**Earlier coverage:** two customer identities with one email kept separate portal records through invoicing and a partial payment. Selected and full-history CSV exports preserve the same client text. A new deposit stopped a pending invoice email with an outdated balance. Backup checks rejected mismatched postings even when control totals were unchanged. The drill verified a customised rate card, both next document numbers and the unchanged source records.

**Earlier AI test:** the old fixture assumed immediate AI credit and reuse of an unreviewed draft. It now earns credits with synthetic briefs and explicitly learns the reviewed scope before checking reuse. Application quotas, review and pricing rules were not relaxed. The Redis test double now reads the three workspace keys together and models the updated limits. No external service was contacted by these checks.

## Changes for the meeting

- **Owner:** save private business metrics and up to 40 price observations; compare current like-unit references, never import a model price. The optional, separately approved web lookup requires citations from two qualifying domains and explicit source review. Seven optional service variants support fixed bases and review. Existing saved rate cards are retained.
- **Repeat work:** top five services by distinct invoices over 30 days; one-tap add; copy into a fresh client draft. Customer form access is inside New quote. Deletion checks the entire selection of eligible, unsent drafts and can remember confirmation in one admin session for ten minutes.
- **Working estimates:** no payment on confirmation. The owner can issue the confirmed invoice or reopen a new revision. Confirmation starts the 48-hour target. Customer-facing links are exchanged for short-lived document grants and the visible query is removed.
- **Settlement:** a live QR retains its original payee and reference across sessions. A signed ordered merchant credit feed is optional. Hold duplicates outside revenue; confirm a real bank return before recording it. No outbound direct-UPI refund or universal automatic banking connection is supplied.
- **Access and continuity:** own/workspace visibility, optional staff draft-only submission, authenticator enrolment, 30-day activity and an opt-in worker with read-back. Preserve manual recovery and owner review as defaults.

## Existing product features and test coverage

- **Catalogue and scope.** The starter rate card now contains 60 generic services in 12 categories, including Google Drive, Railway, CDN, Supabase and backup planning. The 32 additions have provisional hours and are marked **Always review**. Existing saved rate cards are not replaced: use **Rate card → Service catalog → Starter library** to choose additions. Review prices and scope notes before allowing automatic quotations.
- **Client onboarding.** Public and signed-in forms allow up to 12 different services with quantities, plus optional business type, goal, budget, timeline, contact, platform, scale, readiness, hosting, storage and retention preferences. For a complex job, use **Suggest services from my brief**, add relevant suggestions, answer the follow-up questions and have the reviewer agree inclusions and exclusions. The preview uses local keyword rules and no model or workspace history. Preferences never place orders, create infrastructure or trigger deletion. Explicit selections win over inferred lines; mismatches go to review.
- **Controls.** Default automatic scope limits are 6 services, 3 categories and 100 words, plus per-service quantity and review rules. The hard ₹200,000 ceiling still applies. The scope preview is limited to 12 requests per source and 200 per workspace per minute. Workspace list reads have a separate budget. Customer enquiry, identity and payment budgets stay independent.
- **AI is optional.** No provider call is needed for normal enquiries, previews or pricing. Ambiguity produces a checklist and a review draft. Only explicitly requested admin assistance can spend the shared non-accumulating allowance of one attempted call per 21 free-text briefs, including failed calls. This is a cap below 5%, not a measured cost saving. Optional calls have short timeouts. The admin can also turn assistance off in the rate card.
- **Admin and mobile.** Native browser selects, touch controls, quick discount percentages, custom percentage or fixed rupee amounts, and multi-selection by displayed group or inversion. Selection totals separate document and payment types. Exports stay within the current filter. Discounts are applied once before GST. Forgot password requires a saved recovery code and verification by email. A protected change starts with the current password; the follow-up step clears it and verifies the exact change with the one-time code. No password is needed to confirm a deposit inside the authorized administrator workspace.
- **Payments.** Direct UPI displays a QR for 30 seconds or 2–10 whole minutes. Razorpay offers 2–10 minutes. The provider may still need to close the two-minute code after the display ends. A pending, expired-but-unchecked or unknown attempt blocks replacement. The client uses **I’ve paid** without entering a UTR. Direct UPI is booked only after a real bank match by an administrator or a final matching credit from a provisioned merchant feed. A timed-out display cannot cancel a bank transaction or a saved copy of a direct UPI code.
- **Duplicate captures.** A provider single-use QR closes on payment. Confirmed captures on the same code are compared using the provider list and timestamps when available. One receipt is booked, not the sum of duplicates. A later capture can receive a full idempotent refund only if the merchant has enabled verified refunds. Ambiguous, tied, already-refunded and uncertain outcomes need review. **Check extra charges** is available for a paid Razorpay QR. Never resubmit an uncertain refund. See the [QR rules](https://razorpay.com/docs/api/qr-codes/create) and [normal refund rules](https://razorpay.com/docs/api/refunds/create-normal).
- **Storage and deployment.** Existing local and Redis paths remain. An explicit Supabase option uses a private Postgres schema and a server-only RPC for the workspace, atomic limits, expiring state and encrypted files. Railway hosting markers, HTTPS origin and public static asset cache headers are supported. Neither a deployment nor a data migration took place. See the production checklist for the opt-in settings. The client’s project preferences are separate from QuoteDesk’s own backend.
- **Encrypted copies.** Download locally, use the native Drive/Files chooser where available, or retain a copy in an enabled Supabase database. The private table keeps the newest seven encrypted files of up to 2.1 MB each. Only the encrypted file is uploaded to that table. Manual by default. The optional worker is separate from the web app and must be scheduled and verified by an operator. Never prune financial records. Keep a separate managed backup.

### Optional platform checks (separate from the offline test count)

`E:\Invoice\QuoteDesk\tests\platform.cjs` uses separate isolated processes via `npm.cmd run test:platform`. The latest run used `@electric-sql/pglite` 0.3.14 and `playwright-core` 1.52.0 in a disposable directory. Supply `NODE_PATH` for the separate test dependencies and `QD_CHROME_PATH` for a test Chrome executable. These are not runtime dependencies. No live database, actual mailbox or existing browser profile is needed.

- **PostgreSQL passed:** applied the schema twice in a disposable PostgreSQL engine, used the backend role, checked simultaneous writers, stale state, limits, portal markers, verification, encrypted-file retention and successful decryption. HTTP transport was mocked, not a hosted Supabase Data API. The latest run made 51 local calls, retained a declined-edit outcome without saving its proposed changes, proved scheduled read-back before cleanup and kept seven archives, the issued invoice and a recent discard.
- **Chrome passed:** 390 px mobile emulation and 1366 px desktop, synthetic customers and local mail. Checked onboarding, suggestions, admin sign-in, verification, discounts, multi-select, quote acceptance, QR display, reporting, bank reconciliation and one persisted receipt. The printable quote and invoice preserved the client name and enabled the print control without printing. A filtered CSV contained just the selected receipt. The downloaded backup was byte-identical to the stored copy and reconciled. No runtime exceptions or API errors were observed. Drive/Files was stopped at the chooser; no external share was made. This run also checked owner setup, draft scope controls, activity, copying, the 48-hour reminder, a fixed service base and an unpriced API question, the opt-in cited price review and cancellation, manual extra credits, return confirmation and the owner review list (267 local database calls). Overview, New quote and Bank credits each fit 16 tested widths from 320 to 1536 CSS pixels. Node 20.19 emits a non-fatal module-type warning when importing the shared browser archive module.
- **Not performed:** ZAP scan, hosted database migration, live callbacks, real charge/refund, external file sharing, physical-device or native app testing. These browser checks demonstrate functional behavior only.

## Implementation status

| Module | What the local implementation does |
| --- | --- |
| 1. Authentication and administrator MFA | Preserves Google staff/customer sign-in, optional Auth0 accounts, administrator password and second-factor policy, action confirmations and recovery. |
| 2. Session expiration and secure cookies | Preserves server idle and maximum deadlines, parent-session bounds, logout and cross-tab handling. |
| 3. Server-side authorization | Explicit method and route permissions. Staff are read-only by default; an approved grant allows only scoped review-draft submission and preview. Owner configuration, financial actions, dispatch and exports remain administrator operations. |
| 4. Customer data isolation | Selects portal rows by verified issuer and subject. No email-based claims. Unpublished prices and private fields stay out of the projection. Portal draft recipients cannot be reassigned. A per-sign-in view marker detects stale tabs; it is not a credential. Shared cache results are field-selected and word counts are keyed by digest. |
| 5. XSS prevention | Uses the hosted frontend script policy locally. Only trusted document templates receive script nonces. Page text and script literals use different encoding. Payment QR content is displayed as an image, not inserted as markup. |
| 6. Injection prevention | Validates JSON field shapes and size limits, finite numbers and nested records. Protects spreadsheet cells and multiline CSV fields, email headers and outbox names. Signed webhook bodies stay raw for provider checks. |
| 7. CSRF protection | Dashboard writes require the application header. Browser writes check fetch metadata and the configured origin, with a referrer fallback. Public form and client-link requests have different rules; provider callbacks retain their own verification. |
| 8. SSRF prevention | Provider calls use a central service, method and path policy with timeouts and no redirects. Google, Auth0, Redis, Supabase, Resend, Razorpay, OpenRouter and Anthropic are covered. Auth0 and Redis destinations are deployment-configured, not supplied in customer requests. |
| 9. URL and redirect validation | Checks the public origin, limits sign-in destinations and callback paths, validates document links and payment destinations, and restricts QR images to recognized HTTPS provider hosts. |
| 10. Rate limiting and abuse prevention | Applies separate source and workspace budgets to sign-in, enquiries, polling, payment actions, mail, webhooks, previews and exports. Adds a recipient limit for public enquiries and a retry delay on limited requests. |
| 11. Secure configuration and environment validation | Checks the Redis origin, matched URL/token pair and namespace. Vercel and Railway require remote storage. An explicit Supabase configuration selects a single project RPC. Hosted business mail needs a sender and provider configuration. Local data, mail, archives and environment files are excluded from deployment inputs. |
| 12. Sensitive data and error-log redaction | Masks network details and common sensitive fields in operational notes. Unexpected failures and provider errors return controlled messages. Business records themselves still contain private data. |
| 13. Webhook verification and duplicate processing prevention | Verifies Resend/Svix and Razorpay signatures on raw deliveries before processing. Stores bounded receipt digests with the change. Uses the received message ID for inbound email and a separate forwarder identity. Unresolved payment lookups can be reconciled later. |
| 14. Duplicate invoice and payment prevention | Advances document numbers past existing records. Checks invoice, payment, transaction and provider identities. Manual payment dialogs carry a stable confirmation ID and the balance snapshot. Issued invoices cannot be deleted. |
| 15. Transaction integrity and concurrent updates | Uses isolated request state, a single writer and revision checks. Redis and PostgreSQL read the workspace, rate card and revision together. Invoice issuance and the first payment are saved with history before mail. The development file adapter is for one Node process only. |
| 16. Reliable email delivery and retry management | Saves the pending business mail with the record before submission. Admin retries use the exact payload and original delivery key. Authentication codes are never queued. See retry rules below. |
| 17. Email bounce and complaint suppression | Verified notifications stop pending business mail and block future sends to the normalized recipient. New suppression entries use address digests; complaints take precedence over bounces. |
| 18. Security audit trails and financial activity history | Shows recent security and financial activity in Admin. Links new invoice, receipt, reconciliation and refund events with SHA-256 checksums. The full financial journal is retained. The chain is a consistency check, not an independently signed or immutable audit log. |
| 19. Secure backups and data retention | Matches each journaled invoice issuance and payment to its document and amount once, checks identities, paid status and totals, and bounds transient state on saves. Older records may predate the journal. Manual and scheduled business archives use the same projection and verification codec. The export is not a complete operational database backup. |
| 20. Recovery verification and final regression testing | Restores synthetic business records into an empty temporary store, reopens them in a separate Node process, checks the journal, totals, customised rate card and next quote and invoice numbers, and verifies that the source is unchanged. The full offline suite passed. |

## Operator notes

- **Interrupted writes:** refresh the record and reconcile the payment before reissuing any action. If the response says the record was saved but confirmation is pending, do **not** submit it again. The provider may have accepted the message. Check the delivery history. Preserve pending or uncertain QR and refund states for reconciliation.
- **Mail:** in **Admin → Security → Business email delivery**, refresh status and select **Retry next due email**. There is no scheduled worker. After the first attempt the waits are 1, 5 and 30 minutes. Stop after three retries or 23 hours, whichever comes first. Check the provider before deliberately resending. The retry window is shorter than [Resend’s 24-hour idempotency window](https://resend.com/docs/dashboard/emails/idempotency-keys). Accepted means submitted, not delivered. Queued payloads may contain confidential links. Capacity is 100 jobs or 2 MiB of serialized payloads, whichever comes first.
- **Forwarders:** send the existing intake secret only in `X-Intake-Secret`, not in a URL. Supply a stable, unique `Idempotency-Key` per inbound message. Without it, duplicate content is recognized for 15 minutes. Other receipts are held for up to seven days and the newest 5,000 entries. Ledger identities and suppression do not expire with receipts.
- **Retention:** bounded mail, sessions, 90-day security notes and learning cache are separate from 30-day action history. Financial records, suppression and issued documents do not age out. Only discarded, unsent, non-financial drafts whose last event was discard at least 30 days ago can qualify for the separate opt-in database cleanup, following verified backup. Previously exported files and managed backups need their own policy.
- **Archive:** use **Admin → Security → Business backup**. Creation requires current password confirmation. Choose a separate passphrase of at least 16 characters and store it separately. The browser uses PBKDF2-SHA-256 with 600,000 iterations and AES-256-GCM. The passphrase for manual exports stays in the browser; a scheduled worker needs its own separately managed secret. The file limit is 32 MB; hosting limits can be lower. **Check a backup** decrypts locally without uploading or replacing data. Version 2 checks document identities, counts, billed and received amounts, held direct credits, return states and journal linkage. The optional remote worker requires a separate operator-provided rclone installation, not needed in the web server. Version 1 remains readable without control totals.
- **Recovery scope:** the encrypted business archive contains company details, private owner planning details, rate card, counters, quotations, invoices, payments and the financial journal. It excludes sign-in records, portal associations, client access tokens, delivery queue, suppressions, webhook receipts and other operational settings. It cannot bring a live instance back on its own. No live import route or managed backup schedule was added. Retain encrypted, access-controlled managed snapshots and rehearse full recovery separately.

## Key files

- Starter catalogue: `E:\Invoice\QuoteDesk\backend\data\ratecard.json`
- Onboarding, selections and discounts: `E:\Invoice\QuoteDesk\frontend\js\onboarding.js`, `E:\Invoice\QuoteDesk\frontend\js\selection.js`, `E:\Invoice\QuoteDesk\frontend\js\sheet.js`
- Supabase schema and optional checks: `E:\Invoice\QuoteDesk\backend\supabase.sql`, `E:\Invoice\QuoteDesk\tests\platform.cjs`

- Request dispatch: `E:\Invoice\QuoteDesk\backend\server.js`
- API permission registry: `E:\Invoice\QuoteDesk\backend\src\authorization.js`
- Origin, request, provider and redirect policy: `E:\Invoice\QuoteDesk\backend\src\urls.js`
- Accounts and input validation: `E:\Invoice\QuoteDesk\backend\src\accounts.js`, `E:\Invoice\QuoteDesk\backend\src\security.js`
- Scope cache: `E:\Invoice\QuoteDesk\backend\src\extractor.js`
- Documents and payments: `E:\Invoice\QuoteDesk\backend\src\invoice.js`, `E:\Invoice\QuoteDesk\backend\src\payments.js`
- Browser API and customer views: `E:\Invoice\QuoteDesk\frontend\js\ui.js`, `E:\Invoice\QuoteDesk\frontend\js\session.js`, `E:\Invoice\QuoteDesk\frontend\js\views\login.js`
- Storage, operational state, ledger and delivery: `E:\Invoice\QuoteDesk\backend\src\db.js`, `E:\Invoice\QuoteDesk\backend\src\operations.js`, `E:\Invoice\QuoteDesk\backend\src\ledger.js`, `E:\Invoice\QuoteDesk\backend\src\outbox.js`
- Intake and suppression: `E:\Invoice\QuoteDesk\backend\src\intake.js`, `E:\Invoice\QuoteDesk\backend\src\emailcheck.js`
- Admin controls, payments and archive verifier: `E:\Invoice\QuoteDesk\frontend\js\views\admin.js`, `E:\Invoice\QuoteDesk\frontend\js\views\detail.js`, `E:\Invoice\QuoteDesk\frontend\js\backup.js`
- Delivery packaging: `E:\Invoice\QuoteDesk\vercel.json`, `E:\Invoice\QuoteDesk\.vercelignore`, `E:\Invoice\QuoteDesk\.gitignore`
- Operations and recovery checks: `E:\Invoice\QuoteDesk\tests\operations.test.cjs`, `E:\Invoice\QuoteDesk\package.json`
- Focused tests: `E:\Invoice\QuoteDesk\tests\defenses.test.cjs`, `E:\Invoice\QuoteDesk\tests\authorization.test.cjs`
- Fixture changes: `E:\Invoice\QuoteDesk\tests\security.test.cjs`, `E:\Invoice\QuoteDesk\tests\workflow.test.cjs`
- Operating notes: `E:\Invoice\QuoteDesk\docs\sign-in.md`, `E:\Invoice\QuoteDesk\docs\production-checklist.md`
- Meeting scope and repeat quoting: `E:\Invoice\QuoteDesk\backend\src\provisional.js`, `E:\Invoice\QuoteDesk\backend\src\quote-tools.js`, `E:\Invoice\QuoteDesk\backend\src\business.js`, `E:\Invoice\QuoteDesk\frontend\js\business.js`
- Merchant and identity changes: `E:\Invoice\QuoteDesk\backend\src\bank-feed.js`, `E:\Invoice\QuoteDesk\backend\src\document-access.js`, `E:\Invoice\QuoteDesk\backend\src\authenticator.js`
- Archive worker and regression fixtures: `E:\Invoice\QuoteDesk\backend\src\archives.js`, `E:\Invoice\QuoteDesk\scripts\archive.cjs`, `E:\Invoice\QuoteDesk\tests\meeting.test.cjs`
- Generate and inspect dependencies: `E:\Invoice\QuoteDesk\scripts\architecture.cjs`, `E:\Invoice\QuoteDesk\docs\knowledge-graph.html`. Use `npm.cmd run docs:build` after source changes, then `npm.cmd run docs:check`.

## Release gates — separate approval required

1. **Prepare isolated staging.** Review tracked and untracked changes together. Use one project and store per business. Check the deployment bundle includes the starter rate card and excludes local runtime records and mail. Configure the exact HTTPS `PUBLIC_URL`, one complete matching Redis REST pair or an isolated approved Supabase project and the intended namespace. Confirm provider origins, sender and deployment-level network controls. Do not include secrets in the handoff or logs.
2. **Validate legacy data and storage.** Use synthetic or owner-approved sanitized records. New ledger checks can reject writes if old references, document numbers, receipt sums or invoice totals conflict. Resolve discrepancies with the owner; do not silently alter history. Exercise two instances sharing the chosen staging database, including simultaneous acceptance, rate limits, lost or interrupted writes and payload size limits. File mode, Redis mocks and an in-memory PostgreSQL engine are not proof of hosted behavior.
3. **Verify identity and the browser.** Exercise Google and optional Auth0 callbacks over HTTPS, admin MFA and recovery delivery, expiry, cross-tab logout, staff revocation and account switching. Verify customer isolation for distinct subjects with the same display email. Check warning, resume, printing, status and transaction dialogs on a physical mobile device.
4. **Exercise business flows with sandbox providers.** Confirm public intake, quote review, receipt of business mail, delivery retries, duplicate webhook handling, suppression, customer acceptance, the payment QR image host, manual reconciliation, Razorpay capture/refund outcomes and CSV exports. Check real receipt in a controlled inbox. Review limits and latency before choosing production values. Validate original payee across a settings change, unambiguous bank credit ordering, delayed and tied deposits, manual return proof, a working estimate revision and the actual backup job runner before enabling those features.
5. **Rehearse managed recovery.** Restore into an isolated destination, not over a live database. Keep outbound integrations disabled during reconciliation. Check the data, rate card and revision together, verify financial totals and counters, review pending deliveries and suppression, and confirm privacy and retention rules. Record the results and obtain explicit release approval before deployment.

Emailed links still grant access to their holder. Treat links, archives and queued messages as confidential. Digests are not anonymization. Local regression and browser results are not production sign-off.
