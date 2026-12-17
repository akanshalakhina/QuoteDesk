# QuoteDesk: production checklist

## How it is delivered

QuoteDesk is delivered as **one isolated instance per customer**: its own Vercel or Railway project, its own Redis or Supabase database, its own administrator, sender address and UPI ID. Customers never share a database. Self-service signup for new businesses, plans and subscription billing are not part of this version; a new customer is onboarded by creating an instance with the steps below.

## 1. Create the instance

1. Start with an approved, isolated staging project. Production must be a separate, explicitly approved release.
2. Choose one dedicated database. For an existing installation, retain its current store until a reviewed migration is complete.
3. Configure the selected environment on the server. Check the application and database revisions together before release.

| Variable | Needed | Purpose |
|---|---|---|
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | Redis | Default hosted store. Use the matching pair. |
| `QD_STORAGE` | Optional | `supabase` explicitly selects PostgreSQL, `redis` explicitly requires Redis, unset keeps the default selection. |
| `SUPABASE_URL`, `SUPABASE_SECRET_KEY` | Supabase only | Bare project HTTPS origin and a backend-only secret key, never a browser or publishable key. |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | Yes | Bootstrap only. Use a unique generated password of at least 12 characters and a mailbox controlled by the administrator. Confirm the saved mailbox on existing installations. |
| `PUBLIC_URL` | Railway, custom domain or staging alias | Set the exact HTTPS origin used in the browser, without a path, credentials or query. This also controls emailed links and browser write checks. Otherwise the Vercel production alias takes precedence. |
| `RESEND_API_KEY`, `EMAIL_FROM` | Yes | Administrator MFA, quotation and invoice emails. `EMAIL_FROM` must be an address on a domain verified in that Resend account. |
| `RESEND_WEBHOOK_SECRET` | Recommended | Bounce and complaint tracking, and enquiries by email. Resend webhook: `<site>/api/intake/resend` with `email.received`, `email.bounced`, `email.complained`. |
| `GOOGLE_CLIENT_ID` | For Google sign-in | Shows **Continue with Google**. Setup is in `E:\Invoice\QuoteDesk\docs\sign-in.md`. No client secret is used. |
| `INTAKE_SECRET` | Optional generic mail forwarder | Use the `X-Intake-Secret` header only at `<site>/api/intake/email`. Supply a stable `Idempotency-Key` per message. Without an ID, the same content is recognized for 15 minutes. |
| `ADMIN_RESET_FROM` | Only for a one-time handover | Set to the currently saved admin email (for example a placeholder address) together with the new `ADMIN_EMAIL` and `ADMIN_PASSWORD`. The next sign-in with the new email and password moves the account, ends old admin sessions and records `admin_reset`. Remove it afterwards. |
| `GOOGLE_OWNER_EMAIL` | Optional | Only when the owner's Google address differs from `ADMIN_EMAIL`. |
| `OPENROUTER_API_KEY` | Optional | Only for explicitly requested admin assistance. Public enquiries use the local catalogue and keyword logic. |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | Optional | Automatic payment confirmation. Webhook: `<site>/api/payments/razorpay`. |
| `RAZORPAY_AUTO_REFUND_DUPLICATES` | Off unless explicitly approved | `true` permits verified duplicate refunds with a configured webhook and merchant credentials. Verify the selected policy in Admin → Payments. |
| `ADMIN_EMAIL_OTP_ENABLED` | Production enforces MFA | Set `true` in staging to rehearse sign-in. Only recognized non-production deployments may explicitly opt out with `false`. |
| `TRUST_PROXY` | Only outside Vercel | `1` only when the app runs behind your own proxy that overwrites `X-Forwarded-For`. Leave unset otherwise, so visitors cannot fake their address to dodge sign-in and enquiry limits. |

For Redis, use one complete pair. `KV_REST_API_URL` and `KV_REST_API_TOKEN` are an alternative to the Upstash pair. Do not mix aliases; if both pairs are present, they must match. The REST URL is a bare HTTPS origin. The optional `REDIS_PREFIX` is limited to 80 letters, digits, colons, underscores or hyphens. Changing the prefix selects another namespace; it does not migrate data. Keep the starter rate card in the deployment bundle but exclude runtime data, mail, archives and local environment files.

Variable names are exact and case-sensitive. Never put keys in the repository, in chat or in screenshots; rotate any key that was shared.

### Database, hosting and file destinations

- **Default:** existing Upstash Redis installations continue to work without new settings. Local files are for one process in development only. A hosted deployment without a valid store is refused. There is no automatic fallback to an empty local store.
- **Optional Supabase:** only after approval, use a dedicated staging project with the Data API enabled. Review `E:\Invoice\QuoteDesk\backend\supabase.sql` before applying it there. The RPC uses the caller's privileges, the data tables are in a private schema, and database operations require the server role. Configure the server environment only. Check the Supabase project, API role, schema grants, deployed RPC, body limits, concurrency, recovery and the private archive store. The local engine is not a hosted Data API test. See [Supabase keys](https://supabase.com/docs/guides/getting-started/api-keys) and [database functions](https://supabase.com/docs/guides/database/functions).
- **No implicit migration:** switching the selected database or namespace does not transfer any data. An existing instance must have an approved, reconciled migration and rollback plan before switching. Do not point an existing deployment at a blank store. Keep a protected independent backup.
- **Optional Railway:** the Node process uses the platform port and listens on all interfaces when its deployment marker is present. Use the exact HTTPS `PUBLIC_URL`, a remote store, production mode, a verified sender and MFA. The shared-cache response headers are only for public static assets. Confirm the CDN does not cache API replies, private links or session-dependent responses. Purge old assets on rollout. No hosting or CDN service is provisioned by the application.
- **Encrypted copies:** the owner can choose Drive/Files or a device download and, on Supabase, keep seven database copies up to 2.1 MB each. An optional separate worker can use a private folder, the database, both or a preconfigured named remote. A local folder read does not confirm off-site sync. Prove remote retrieval, decryption and full application recovery separately. See [worker requirements](INTEGRATIONS.md). Keep a separate managed backup and check the restoration procedure.
- **Price research:** leave `QD_PRICE_SEARCH` unset until cost, consent and actual citation evidence are approved. Verify on a test account that unavailable or incomparable sources never add a price, and that cancelling the custom-line review leaves the original total unchanged.
- **Merchant settings:** check the 30-second direct UPI option and the 2–10 minute options. Razorpay requires single-use fixed amount QR support, verified webhooks and at least two minutes. Check the supplied merchant, currency and amount. Keep automatic duplicate refunds off until independently approved and tested in a sandbox. One verified receipt is booked; a distinct, later, unreversed capture on the same code may be refunded if enabled. Ambiguous timing, provider errors and unknown outcomes require review. A direct UPI app cannot enforce expiry, cancel a transfer or automatically refund a second deposit. A provisioned bank bridge provides incoming status evidence only. Verify reference, original payee, currency, amount, final state, bank ordering, multiple devices, duplicate credits and return confirmation with synthetic provider data before authorising use. Leave `QD_BANK_FEED_KEY` unset unless such a merchant integration is approved.

## 2. First sign-in

Before rollout, confirm the registered mailbox, verified sender and storage in an isolated staging project. Test that the email arrives and that the administrator can complete verification. A valid provider acknowledgement alone is insufficient. Use an independent database for every staging deployment. Do not share production keys with test deployments.

Open **Admin** and complete password and email verification. In **Admin → Security**, check email delivery and save a single-use recovery code separately from the password. If delivery fails later, signing in with the saved code still requires the correct password. A forgotten password requires both recovery code and working email. Confirm a recovery procedure with the owner before launch. If the optional authenticator is linked, include an app code for sign-in and protected changes. Provision a separate `QD_TOTP_KEY` consistently across instances and rehearse recovery and re-enrolment before relying on it.

In **Admin** set the business details (name, GSTIN, address) and the UPI ID that receives payments. Set the rates and service catalogue in **Rate card**. Review private costs, margin target, service scope, fixed prices and dated comparisons. The seven optional service variants are not a replacement for owner-approved rates.

## 3. Checks on the customer's own address

- In isolated HTTPS staging, confirm that the Google and optional Auth0 return flows sign in with the intended role. Check expiry on a quiet tab, the warning and Stay signed in action, sign-out in another tab, and the server-side deadline across two app instances using the selected staging database. Allow for one-time sign-in after upgrading older sessions.
- Administrator sign-in requires a second factor. Confirm security notices arrive and renew the recovery code after use or before its expiration.
- On the configured staging origin, check dashboard saves, personal enquiries after an account switch, the public enquiry form, emailed acceptance and the printable invoice. Existing tabs may need a reload when upgrading. Provider callbacks use their own state/signature checks.
- The Redis REST or Supabase project URL must be a bare HTTPS origin. The optional Auth0 domain is a hostname, not a URL. Confirm service endpoints and the payment provider's HTTPS QR image host in the sandbox. An unexpected destination or redirect is refused; do not retry an uncertain payment without reconciliation.
- A test enquiry from the public form produces a quotation email in a real inbox (not only "accepted" by the provider).
- On a standard quotation, **Accept** produces one tax invoice and the appropriate email. On a **Working estimate**, confirmation produces no payment or invoice; check the 48-hour alert. Reopening and revising a quote must require the revised approval before manual finalisation. Confirm the initial and cleaned document links in actual customer mail clients.
- In a sandbox, check the payment QR, payee and amount. A manual payment report is not a deposit: reconcile against the test ledger before recording it.
- An enquiry above INR 200,000 is held in Archive and is sent only after approval.
- History shows the quotation, invoice and payment; the CSV opens correctly.
- In isolated staging, verify a new customer sees only their portal. Confirm approved staff can only read their assigned scope. With an explicit grant they may submit review drafts, but cannot dispatch, settle, change prices or export. Ending elevation restores the underlying grant. Revocation ends shared access and the bound administrator elevation. Review one-confirmation deletion on synthetic unsent drafts; an issued invoice must be retained.
- Verify controlled Resend inbound and duplicate events, queued delivery, admin retry and bounce/complaint suppression. Confirm the test message arrives just once and held addresses stop receiving business mail.
- With Razorpay, reconcile a sandbox payment and its duplicate notification to one receipt. Check an uncertain outcome before deciding whether any further action is appropriate. Test concurrency with two instances on the same isolated staging store.

## 4. Running it

- **Storage:** keep the workspace, rate card and revision consistent. With Redis and the default namespace these are `quotedesk:db`, `quotedesk:ratecard` and `quotedesk:rev`. Other keys include temporary locks, counters and sign-in state. Before upgrading a store, reconcile issued invoices, receipt totals, provider IDs and bank references on an isolated, approved copy. Conflicts can stop writes until reviewed.
- **Managed recovery:** schedule encrypted, access-controlled backups of the datastore. Rehearse a restore in a fresh isolated environment with real mail, callbacks and payments disabled. Compare the journal, counters, invoices, payment totals, suppression and pending jobs. Do not blindly resume deliveries or reinstate old sessions. Preserve the original until the owner accepts the result.
- **Business archives:** in **Admin → Security → Business backup**, create an encrypted export and check it with a separate passphrase of at least 16 characters. Version 2 checks identities, totals, paid status and journal linkage. Each journaled invoice and payment must match its document and amount. Older records can predate the journal. If a check fails, keep the previous verified copy and reconcile the source records before relying on a new export. This is a business copy, not a full operational backup. No live restore is performed. The 32 MB browser limit is not a guarantee of hosting capacity. The offline `npm.cmd run test:recovery` drill uses synthetic records only.
- **Delivery:** review the business email panel in **Admin → Security**. **Retry next due email** processes one job, not the entire queue. It reuses the original delivery key with waits of 1, 5 and 30 minutes. No automatic worker runs. Renewed submission after 23 hours or three retries requires provider review first. If a save succeeded but confirmation was interrupted, do not repeat the business action. A provider receipt is not an inbox receipt.
- **Access and history:** only the administrator can change rates, the UPI ID, payments and staff approval. Check the security log and financial activity, including reconciliation events. Do not count invoice issuance, collections and refund-review entries together as revenue. Sign out on shared computers.
- **Retention:** on workspace saves, pending mail expires after 23 hours, delivery receipts after up to a week (5,000 entries), operational activity after 30 days and security notes and learned entries after up to 90 days (300 and 500 entries respectively). Financial history, issued documents and suppression are retained. Default policy is manual. Before enabling a worker or discard cleanup, verify independent restoration, read-back, owner and operator approval and an isolated staging run. Folder files, managed snapshots and hosted logs need independent retention policies.
- **Monitoring:** check application and provider status without copying sensitive records, full event bodies, sign-in details or access URLs into logs or support tickets. Validate the limits and response times with representative sandbox traffic.

## Known limits

- Direct UPI by itself cannot report deposits or issue refunds. Without an approved signed bank feed, finance must verify the actual statement entry. Payers report without a UTR. Extra credits must not become a second sale.
- Changes are saved one at a time per workspace. This suits a small team; while one long request is saving, another may be asked to retry.
- AI assistance is optional. The shared cap is one attempted request per 21 free-text briefs, including failed calls and optional drafting tools.
- One administrator account per instance. Approved Google staff can be restricted to their own submissions or read the workspace, with a separate opt-in right to submit drafts for review.

## Content Security Policy note

The static app page allows `'unsafe-inline'` in `style-src` only because Google Identity Services (the Sign in with Google button) injects its own `<style>` element and inline style attributes. Without it the button renders unstyled. QuoteDesk's own markup uses no inline styles, scripts stay restricted to `'self'` and Google's client, and the server-rendered client pages (invoice, accept, pay) keep a strict `style-src 'self'`. ZAP will report this one Medium item for the app page; it is an accepted, documented exception.
