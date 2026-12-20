# Integrations · owner and operator reference

**Snapshot: 17 Dec 2026.** This describes supported choices, not enrolled vendors. No keys, account data or payment instructions belong in a handoff. Always check actual provider availability, taxes, residency, minimum spend, eligibility, quotas and ongoing costs before purchasing. The published prices below are planning examples, not a quotation or a promise of a free commercial service.

## What connects to what

| Integration | Role and fallback | Verification boundary |
| --- | --- | --- |
| Google Identity / optional Auth0 | Google sign-in followed by a mandatory six-digit authenticator code for owners and admins. Approved staff have separate permissions. Optional Auth0 applies only to personal records. | Check the exact HTTPS origin, Google subject binding, recovery mail and sign-out in isolated staging. |
| Resend | Transactional mail, owner payment digest, inbox intake, bounce and complaint events. The business outbox is separate from verification and the daily digest. | Provider acceptance and offline fixtures do not prove inbox delivery. |
| Direct UPI | Merchant QR and reference. No Razorpay account needed to display the QR. Manual bank reconciliation is the default. | A UPI URI, app launch, screenshot, timer and payer report are **not** settlement evidence. Check bank terms and charges directly. |
| Merchant feed | Optional server-to-server receipt of signed final credits via a bank-specific adapter. | Interface implemented and locally exercised, **not** connected to an acquiring bank. No debit or refund initiation. |
| Optional Razorpay | Provider-managed fixed-amount, single-use QR, capture notifications, status checks and conditional duplicate refund. | Verify eligibility, charges, webhook and refund policy in provider test mode. Do not enable automatic refunds by assumption. |
| Optional model providers | OpenRouter or Anthropic assistance only when requested and permitted. Normal service matching, pricing and receipt checks require no model. | Verify business consent and spending policy. There is no background market search. |
| Storage | Local file store for one development process; shared Upstash Redis or explicitly selected Supabase for hosted use. | One configured namespace per business and environment. No implicit migration. |
| Archive destinations | Device download/share, private worker folder, Supabase archive table folder plus table, or a separate optional named remote. | Local file read-back cannot confirm a downstream cloud sync. No vendor account is attached here. |

## UPI: what happens after a scan

- The app is a responsive web workspace, not an Android/iOS binary or a bank. Direct UPI encodes the merchant address and name, INR amount, a unique reference and a short milestone note. Use the UPI app to verify the recipient before authorising payment. An ordinary camera may offer to open an app, show the URI as text or say the format is unsupported. A scan is not a bank transaction. QuoteDesk never needs the payer's PIN or a customer-entered UTR.
- A saved code is bound to the original invoice, amount, paid-to-date position, reference and recipient. The current destination can be updated with owner verification without changing that code. Only a new request uses the new destination. The app reuses the same active request across devices. The timer hides it; a screenshot, pending transfer or late credit may outlive that timer. Resolve the previous request before creating a replacement. After a partial payment, the next QR is for the next amount due, not the previous deposit.
- On a visible customer page, timed checks normally run every 10 seconds for up to 12 minutes per displayed state. Returning to the page triggers a recheck. With Razorpay, the browser can additionally request a rate-limited server check against [payments for this QR](https://razorpay.com/docs/api/qr-codes/fetch-payments/) about every 30 seconds while unresolved. Verified provider notifications and signed final bank credits can still arrive after the page is closed. Without a feed the button **I’ve paid** only requests a statement match. The customer's success display reflects the **invoice**, not which phone was debited.
- The first available eligible matching confirmation settles that request once. In a single complete report the bank posting order controls; for a provider check the app uses the earliest eligible provider creation time, which may not equal bank settlement time. Indistinguishable first credits remain in review until an owner confirms the statement sequence. A late earlier timestamp cannot silently replace an existing receipt. A later separate credit is not sales income. Razorpay refunds require the approved policy and a fully verified later capture. A pending, ambiguous or tied refund needs reconciliation and is not a completed return. Plain UPI does not block two independent bank debits or automatically refund them.
- A supported confirmation needs a merchant agreement, an adapter or provider account, and a validated HTTPS notification route. No public tunnel is needed for the local-only UI. Document links exchange the initial invitation for a time-limited document grant and remove the query from the visible address bar. That is not tunnelling, proof of payment or protection against someone sharing the original email link. Protect emailed links as private.

## Comparing alternatives for a small Indian merchant

| Option | Public indication | Confirm in writing before choosing |
| --- | --- | --- |
| Existing merchant bank | Direct UPI with manual matching has no additional QuoteDesk gateway fee. [Example bank collection APIs](https://www.icici.bank.in/business-banking/cms/corporate-api-suite/collections-api) can support merchant confirmation subject to onboarding. | Dynamic reference, final credit status, settlement order, reversal support, fixed API fee, refund fees, UPI terms. No assumption of free APIs. |
| [PhonePe Dynamic QR](https://business.phonepe.com/dynamic-qr) | [Pricing](https://business.phonepe.com/payment-gateway/pricing) advertises zero setup/annual fees and a limited-period transaction offer. | Duration, exclusions, standard rate after promotion, API support and applicable taxes. Not currently integrated. |
| [Paytm Dynamic QR](https://business.paytm.com/dynamic-qr) | [Pricing](https://business.paytm.com/pricing) includes zero UPI MDR in an in-store terminal schedule, not proof of a free web QR API. | Merchant-specific plan, onboarding, service costs, recurring minimums, status and settlement endpoints. Not currently integrated. |
| [Zoho Payments](https://www.zoho.com/in/payments/pricing/) | Lists 0.5% for online UPI; taxes may apply. | Check compatibility and the actual fee for a single-use, invoice-specific QR. Not currently integrated. |
| [Razorpay](https://razorpay.com/pricing/?preferred-country=IN) | The QR Codes section lists a 0.99% platform fee for UPI QR. The separate general gateway schedule is not the QR quote. | Confirm final contract, taxes, eligibility, settlement and duplicate refund policy. Current adapter tested with synthetic responses only. |

**Recommendation:** start with manual receipt matching at low volume. For automatic confirmation, ask the acquiring bank for a quote first, then compare the complete cost of PhonePe and the already-supported provider. No permanent, universally free automatic status plus refund service was verified. Do not activate provider charges or live transfers as part of a UI trial.

## Payment integration contract

A merchant can use **UPI without Razorpay**. Where the merchant has a suitable bank agreement, its independent adapter must validate the bank's final settlement data and preserve posting order, the original merchant reference and the original payee. If the bank cannot supply those attributes reliably, leave the feed disabled and reconcile with the actual statement. This is **not** a generic bank login or a built-in connection to every UPI app.

- Inbound endpoint: `POST /api/payments/bank` over HTTPS. Enable only with an independent server-side `QD_BANK_FEED_KEY` of at least 32 bytes. Never send it to a browser, include it in a link or store it in the business archive.
- The adapter supplies `x-qd-time` as Unix seconds and `x-qd-signature` as the lowercase hex HMAC-SHA256 of that timestamp, a period and the original JSON body. The server checks a five-minute delivery window. Fresh delivery time is separate from the actual posting time.
- Required envelope: `reference` from the QR merchant reference, `destination` from that QR's UPI destination, `currency` set to INR and a `credits` array of 1–50 final credits. Each has `state` set to settled, a unique stable `bankRef`, a positive integer `paise` and a bank posting timestamp `at` with timezone. Never send the payer's guess at an identifier.
- Deliver complete observations in bank order. Within a delivery the app sorts entries by posting time. A first eligible exact match is recognised once. Repeated identical observations are not a second sale. Equal timestamps in the same report require an operator choice. No system can infer an earlier unseen posting from a later incomplete report. Review delayed and out-of-order feeds with the bank.
- Response counts distinguish booked, held for review and repeated. An accepted event is not necessarily a booked payment. Review amount conflicts, unknown reference, closed requests and contradictory statements. If an extra credit actually settled, return it using the bank's verified process and record a confirmed, unique return reference. QuoteDesk **does not move money** for a direct UPI return.
- A failed payment where the merchant was not credited is a bank-resolution case, not a second debit from the merchant. Follow applicable bank guidance. See [RBI failed-transaction guidance](https://www.rbi.org.in/Scripts/NotificationUser.aspx?Id=11693), [Razorpay QR attributes](https://razorpay.com/docs/api/qr-codes/entity) and [provider refunds](https://razorpay.com/docs/payments/refunds?preferred-country=IN). Provider policies may change.

## Direct UPI without an automatic connector

Confirm the original deposit against the receiving statement using **Verify deposit**. If there was no deposit, wait for expiry and check with the bank before retiring the code. A separate confirmed entry on a paid or retired request can be held with **Record an extra bank credit**. Select the correct QR, enter the exact amount (including paise) and the separate statement reference. A repeated identical entry does not create a second hold. A reused or conflicting reference needs reconciliation, not another receipt.

The owner can filter **Overview → Bank credits to review**, including fully paid invoices. If the bank feed reported tied credits, first choose the earliest full statement entry using **Verify deposit**. Only after a full bank-confirmed return to the original payer should the owner select **Record a completed return**, check the displayed entry and amount, and enter the new return reference. This records the outcome, not an instruction to transfer. The received balance, sales history and payment CSV exclude these holds and returns. The financial journal and encrypted business archive preserve them.

## Optional price research

Catalogue and current owner references come first. **Off by default.** For the separate online option, the operator must approve cost and data sharing, enable `QD_PRICE_SEARCH=openrouter` with the existing server-only OpenRouter configuration and select a tool-capable first model. The rate card must allow assistance. The [OpenRouter web search server tool](https://openrouter.ai/docs/guides/features/server-tools/web-search) is a beta service; results, charges and supported models can change. There is no search on ordinary quote creation. Existing accounts are not opted in by this change.

- Type a **generic** missing service and billing unit in a review draft. Never enter a customer name or any confidential project details in the search field. The ordinary comparison does not automatically launch web search. A separate **Search Indian prices** button previews the terms when available. The service, unit and India market are the only query data supplied; no customer record, brief, business metrics or catalogue is attached.
- One shared allowance is reserved before calling, including if the call fails. Request one Exa search, up to five results and a short timeout. Search charges are additional to model costs. The limit is one application-initiated attempt per 21 free-text briefs, not a guarantee of the vendor's bill.
- The application ignores prices in the generated answer. It filters attributed excerpts for a matching name and unit, an explicit pre-tax marker and a single INR amount. Two distinct qualifying source domains are required for a researched range. No evidence means no suggestion. A lookup date is not a publication date, a guarantee of recency or proof that the vendors are independent. Check the original package, currency, taxes and ongoing fees yourself.
- The owner checks the source, opens a separate custom-line review and decides whether to add the rate. The app does not save the search excerpts or automatically change a draft. Only local response fixtures were used. Confirm service availability, citation fields, actual costs and policy on an approved test account before enabling it. Disable the feature by removing the opt-in setting.

## Owner authenticator and scheduled mail

Provision `GOOGLE_CLIENT_ID` and a separate `QD_TOTP_KEY` of 64 hexadecimal characters. Set `GOOGLE_OWNER_EMAIL` for the original business only. Other verified Google accounts own separate workspaces. Use a secret manager for the key and preserve it separately from the protected data. A fresh authenticator code is required for owner login and sensitive changes. `ADMIN_EMAIL_OTP_ENABLED=true` adds an inbox step to protected settings changes, not ordinary sign-in. Do not change keys without a recovery and re-enrollment plan.

For automatic payment summaries, configure `RESEND_API_KEY` and a verified `EMAIL_FROM` once. Standalone Node schedules 09:00 IST automatically, with same-day catch-up. Vercel production uses `GET /api/cron/reminders` at 03:30 UTC and also needs `CRON_SECRET`. Each verified workspace owner and admin gets a separate email based on the same invoices as the dashboard. An uncertain payment is marked for verification, not collection. See the [account guide](sign-in.md#reminders-and-reports).

## Archive worker contract

**Default:** manual only. Owner policy and operator scheduling are separate. The worker is a command-line job, not an HTTP route. `npm run backup:plan` reads due status and eligibility without requesting an archive or pruning. **Only after approval**, a trusted job runner can call `npm run backup:due` daily. It performs work on the first eligible run, then after 1, 7 or 30 days from the last verified run, not at the start of each calendar period. Daily and weekly never prune. The separate opt-in cleanup policy keeps a 30-day interval and a minimum discard age of 30 days. Admin → Security shows the selected store, last verified job and whether a copy is due. No runner is installed by this release.

| Setting | Meaning |
| --- | --- |
| `QD_ARCHIVE_TARGET` | `folder`, `database`, `both` (folder and database), or `remote` (a preconfigured rclone destination). Database needs the selected Supabase adapter and its private archive table. |
| `QD_ARCHIVE_PASSPHRASE` | Independent worker secret, at least 16 characters. Store separately and establish recovery custody. The manual browser passphrase never configures this job. |
| `QD_ARCHIVE_DIR` | Pre-existing private absolute folder outside the app and its public tree. Use persistent storage for a folder target. A synced folder requires an actual running sync client. |
| `QD_RCLONE_PATH` | Trusted operator-controlled absolute path to the rclone executable; remote worker only. Not a web setting. |
| `QD_ARCHIVE_REMOTE` | Name of a preconfigured remote available to the worker account, starting with a letter; use 2–48 letters, digits, underscores or hyphens. No path, credentials or colon. |
| `QD_OFFLINE_FILE_STORE=1` | Acknowledgement for a local file-store apply run **only when the web process is stopped**. Not mutual exclusion across processes. |
| `QD_PRUNE_DISCARDED=1` | Extra operator approval, insufficient by itself. Also requires the owner cleanup policy and verified database read-back. Leave unset for ordinary copies. |

The worker compares the saved bytes, decrypts, checks reconciliation and compares the reconstructed export with the snapshot. Only after successful target verification can a cleanup run remove eligible drafts whose last event was discard at least 30 days earlier. It must not remove sent quotes, invoiced work, payments, active drafts or queued deliveries. Retain independent managed backups and confirm remote restoration. The database keeps the latest seven encrypted files up to 2.1 MB each. The business file codec is bounded at 32 MB. Compare actual provider payload limits. Folder and remote copies have no automatic rotation. Check worker completion and storage independently.

### Destination choices and limits

- **Google Drive or MEGA, optional remote:** a separate trusted worker may use a previously approved [Drive](https://rclone.org/drive/) or [MEGA](https://rclone.org/mega/) remote. The binary and account are not bundled or configured by QuoteDesk. Only encrypted bytes are passed to [rcat](https://rclone.org/commands/rclone_rcat/); the same new, uniquely named object is read back using [cat](https://rclone.org/commands/rclone_cat/). Each operation has an 11-second bound and runs without a shell or an automatic retry. The worker does not sync or delete a directory. Test with a small synthetic file before committing to this option. If a provider is slow or a read-back fails, check for an existing object before retrying; the run is not verified. Remote-only mode cannot authorise pruning.
- **JioAICloud, Drive for desktop or MEGA desktop:** `folder` mode can target an approved private folder that an operator has already set up to sync. See [JioAICloud desktop help](https://www.jioaicloud.com/help/jiocloud-on-desktop). Confirm the encrypted file type is supported and recover the off-site copy independently. Local read-back is not a JioAICloud API receipt. No sync client is installed or started by the app.
- **Test boundary:** the remote commands were replaced by an in-memory test double. File and private-table paths used disposable stores. No real provider upload, paid plan, login or scheduling occurred. Keep credentials and the archive passphrase outside the project and the business export. Verify provider access and independent recovery separately.

## Low-cost choices reviewed

See the [India decision brief](QuoteDesk-India-Research.pdf) and [editable cost model](QuoteDesk-India-Costs.xlsx). The model is for one business, not an estimate for a multi-tenant service. The two existing hosted adapters are alternatives and do not synchronise. Read-back on the same database does not establish independent recovery.

| Public source | Published entry point at review | Decision for QuoteDesk |
| --- | --- | --- |
| [Supabase](https://supabase.com/pricing) | Free: two projects, 500 MB database per project, inactive projects can pause after a week; no automatic backup on Free. Pro from US$25/month. | Existing opt-in PostgreSQL RPC; best fit for in-database encrypted copies. Do not treat the free tier as an availability guarantee. |
| [Upstash](https://upstash.com/pricing/redis) | Free Redis: 250 MB and 500,000 commands/month. A free database can be removed [after about 30 days without requests](https://upstash.com/docs/redis/help/faq). Standard requests have a 10 MB limit. | Existing hosted alternative for a small pilot. Measure commands per action including coordination, reads and polling. Use independent backups. |
| [Neon](https://neon.com/pricing) | Free PostgreSQL resources include 100 CU-hours and scale-to-zero. | Candidate, not a switch: needs a different transport and integration tests. |
| [Cloudflare D1](https://developers.cloudflare.com/d1/platform/pricing/) | Free allocation lists five million rows read and 100,000 written daily with 5 GB account storage and 500 MB per free database. | Different SQL engine and runtime; would require a storage rewrite. No migration performed. |
| [Railway](https://railway.com/pricing) | Hobby US$5 minimum, Pro US$20 minimum, with usage terms. Check plan eligibility, sleep and scheduling support. | Static assets can use CDN caching; never cache private pages or payments. Not a promise of a free continuously running worker. |
| [Vercel](https://vercel.com/pricing) | Hobby for personal use; Pro starts at US$20/month, usage terms apply. | Existing hosting option. Budget explicitly for a commercial business. No plan purchased. |
| [Drive](https://support.google.com/drive/answer/10838124?hl=en), [MEGA](https://mega.io/syncing), [JioAICloud](https://www.jioaicloud.com/help/jiocloud-on-desktop) | Device and subscription dependent. No storage entitlement assumed. | Use the device chooser, a private synced folder, or the optional Drive/MEGA remote worker. Verify actual retrieval off the machine. |

**Lowest-complexity pilot:** keep the existing approved store, use direct UPI with manual reconciliation and export independent encrypted copies. Consider a contracted bank feed only when the time saved justifies its cost. Use eligible commercial hosting. Do not count AI, cloud storage or payment APIs as free without a contract.

## Two illustrative Indian price references

[Advance Digital Marketing](https://advancedigitalmarketing.in/whatsapp-business-api) lists ₹10,000 and [Mecverse](https://www.mecverse.com/whatsapp-business-api) lists ₹15,000 as one-time WhatsApp Business API setup examples at review. These are different vendors' packages, before GST for comparison, **not** a price for obtaining an API key. Confirm inclusions, BSP fees, messaging, subscription, hosting and recurring support separately. The owner can store up to 40 observations; matching uses a 90-day window and the requested unit. These sources are not consulted live on each quote.

---
[Project home](../README.md) · [Release report](MEETING-REPORT.md) · [Next agent](AGENT-HANDOFF.md) · [Interactive map](knowledge-graph.html)
