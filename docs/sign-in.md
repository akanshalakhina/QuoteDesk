# QuoteDesk: Continue with Google

The default **Sign in** link opens Overview in the normal dashboard shell, with Review desk, Quotes, History, Rate card and Admin in the sidebar. Guest navigation does not create a private session, request financial records or display fabricated totals. Verified customers use that same shell for their own Overview, Quotes and enquiry History. Shared business records require a verified team session and changes require administrator step-up. From the enquiry form choose **Open your private workspace** (or visit `/?access=account`) for verified account access. Existing verified sessions still open their workspace at `/`. The private entry offers **Continue with Google**. Every verified Google account can open a personal portal without approval, signup forms or a QuoteDesk password. Clients see only enquiries created under their signed Google identity, never records claimed by matching email. Approved internal users go directly to the shared read-only workspace. **Admin** still requires the separate administrator credentials and TOTP.

## Deployment

1. In Google Cloud / Google Auth Platform configure the OAuth consent screen (and test users if it is in Testing), then create a **Web application** OAuth client. Register the exact public origin, e.g. `https://invoice-one-ruby.vercel.app`, under **Authorized JavaScript origins**. For staging/local tests add the exact staging origin or `http://localhost:4000`. The button uses Google Identity Services popup mode, not a server redirect flow.
2. Set **`GOOGLE_CLIENT_ID`** in the corresponding Vercel environment to the web client ID ending in `.apps.googleusercontent.com`. No Google client secret, Auth0 credentials, `TEAM_EMAIL` or `TEAM_PASSWORD` are needed for this flow. Leave the existing Redis, `ADMIN_EMAIL`, `ADMIN_PASSWORD` and payment/email configuration intact.
3. The initial allowed Google address defaults to `ADMIN_EMAIL`. If the owner uses a different Gmail/Workspace address, set **`GOOGLE_OWNER_EMAIL`** to that address. Additional approved accounts are managed by the administrator in **Admin → Security → Google workspace access** (TOTP required). Email-based enrollment accepts Gmail or verified Google Workspace accounts; a third-party email attached to a Google account without Workspace proof is not trusted. Subsequent sign-ins are pinned to the verified Google account's immutable subject. Never share the administrator password with team members.
4. Test the real button, popup, approved staff account, new customer account, cross-account record isolation, logout and Admin unlock on the registered staging origin before deploying to production. Never accept a client-supplied email instead of the signed Google ID token. Rotating to a different client ID invalidates existing workspace sessions. If sign-in configuration is missing, access stays closed.

## Where the administrator signs in

Open **Admin** in the sidebar. Guests, customers and team members see the administrator email/password form immediately, followed by the authenticator code. A standalone admin does not need Google or Auth0. `ADMIN_EMAIL` and `ADMIN_PASSWORD` from Vercel bootstrap the administrator; if the credentials were changed in Admin, the current saved credentials are used instead (old environment credentials do not become a fallback). Never prefill or return the admin password. For a new admin, the first sign-in enrolls the authenticator after the correct password; later sign-ins verify the existing factor. Standalone tickets and sessions require an additional HttpOnly browser binding, rate-limited attempts and valid TOTP. Standalone login cannot trigger the Google-owner recovery shortcut. Normal dashboards and client APIs otherwise retain their existing permissions.

## Published pricing and financial records

Guest and personal Rate card views show the saved hourly billing rates, service names, units, base prices and GST. Guest Overview summarizes these prices rather than showing placeholder financial balances. Internal pricing rules, quote activity, receipts, client details and payment history are not included in the published catalogue. Use the private account entry (`/?access=account`) for the full business Overview; the Google provider and workspace membership must be configured. Local automated test records are disposable and are not proof that particular records exist on a production database.

## Dynamic templates

Open **Rate card → Dynamic templates**. Project starters and a template per current catalogue service are available to preview. Choose services, quantities, complexity and delivery; the preview uses the same pricing engine as an actual quote, including overheads and GST. Nothing is sent or saved by previewing. An elevated admin can save a named team template or transfer the selected scope to **New quote** without copying a previous client's details. Saved team templates live alongside the rate card, not in public catalogue responses. Changing rates reprices future previews. If a saved template references a removed service, it remains stored but unavailable rather than silently underpricing it.

## Permissions

- Normal Google sign-in: submit an enquiry, follow its quote/invoice and open its Accept or Pay link. Historical or external records are not automatically assigned by email. Normal users cannot view team data or unlock Admin. No `TEAM_EMAIL` or `TEAM_PASSWORD` needed.
- Approved staff Google sign-in: Overview, Review desk, quotes, invoices, per-milestone paid/pending amounts, payment and sales History, and rate card/catalog. No private data without a verified session; no mutations or bulk exports with a read-only session.
- Admin tab: a separate password plus authenticator code opens payment verification/entry, UPI and business settings, staff approval, rate changes, quote approval/deletion and CSV export. Elevations from a Google team account are bound to that exact workspace session; standalone administrator sessions are bound to the credentialed browser. Signing out revokes the admin session. Removing team approval blocks that account’s Google-bound elevation.
- Existing public enquiry forms and emailed client links are separate. Optional legacy customer accounts do not automatically grant internal workspace access.

Google setup: https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid
Google token verification: https://developers.google.com/identity/gsi/web/guides/verify-google-id-token

## Meeting checklist and limits

Service catalogue → cache/AI/rules → deterministic rate card → review if unresolved, low confidence, or over the configured maximum (bundled default INR 200,000). The reviewer can supply a manual item price. Approved quotation → client acceptance → invoice. The dashboard shows Advance/Beta/Go-live amounts (40/40/20), paid/pending, and payment History with dates.

A plain UPI QR uses an application countdown (default 10 minutes); it cannot enforce bank-side cancellation. A client UTR is only a claim until the administrator matches it in the bank. Razorpay is optional and requires a provider sandbox test. Resend outbound delivery is separate from inbound email and bounce/complaint webhooks. Email syntax, typo and receiving-domain checks reduce bounces, but are not proof of a genuine mailbox. Input cleaning, HTML escaping and CSV protection are separate from database authorization. The datastore is Redis, not SQL.

Release checks: verify both sign-in layers, read-only access and admin step-up on an isolated deployment; exercise Resend and Razorpay with test accounts. The previous audit's shared Redis snapshot/concurrency concern remains: durable accounting and external delivery under simultaneous writes still need a transactional design and recovery test before real-money rollout.
