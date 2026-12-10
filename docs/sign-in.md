# QuoteDesk: sign-in and access

The first screen is one **Sign in to QuoteDesk** card:

- **Sign in**: the only option on the card. With `GOOGLE_CLIENT_ID` set it is Google's own **Sign in with Google** button: the first sign-in creates the account, later sign-ins log straight in. Without Google (not configured, or Google unreachable) the same **Sign in** opens the administrator sign-in, so the owner is never locked out. Every verified Google account can open a personal portal without approval, signup forms or a QuoteDesk password. Clients see only enquiries created under their signed Google identity, never records claimed by matching email. Approved internal users go directly to the shared read-only workspace.
- **Administrator**: after signing in, open the **Admin** tab and enter the administrator email and password; the owner can optionally require an email OTP as described below. No authenticator app or login QR is needed.
- The public enquiry form (`/enquiry.html`) and the published price list (`/?view=dashboard`) stay available by direct link. Guest navigation does not create a private session, request financial records or display fabricated totals.

Existing verified sessions still open their workspace at `/`. The enquiry form's **Open your private workspace** link (`/?access=account`) shows the same sign-in card. Verified customers use the dashboard shell for their own Overview, Quotes and enquiry History. Shared business records require a verified team session and changes require administrator sign-in.

## Deployment

1. In Google Cloud / Google Auth Platform configure the OAuth consent screen (and test users if it is in Testing), then create a **Web application** OAuth client. Register the exact public origin, e.g. `https://quotedesk-ashy.vercel.app`, under **Authorized JavaScript origins**. For staging/local tests add the exact staging origin or `http://localhost:4000`. The button uses Google Identity Services popup mode, not a server redirect flow.
2. Set **`GOOGLE_CLIENT_ID`** in the corresponding Vercel environment to the web client ID ending in `.apps.googleusercontent.com`. No Google client secret, Auth0 credentials, `TEAM_EMAIL` or `TEAM_PASSWORD` are needed for this flow. Leave the existing Redis, `ADMIN_EMAIL`, `ADMIN_PASSWORD` and payment/email configuration intact.
3. The initial allowed Google address defaults to `ADMIN_EMAIL`. If the owner uses a different Gmail/Workspace address, set **`GOOGLE_OWNER_EMAIL`** to that address. Additional approved accounts are managed by the administrator in **Admin → Security → Google workspace access** (current admin password required). Email-based enrollment accepts Gmail or verified Google Workspace accounts; a third-party email attached to a Google account without Workspace proof is not trusted. Subsequent sign-ins are pinned to the verified Google account's immutable subject. Never share the administrator password with team members.
4. Test the real button, popup, approved staff account, new customer account, cross-account record isolation, logout and Admin unlock on the registered staging origin before deploying to production. Never accept a client-supplied email instead of the signed Google ID token. Rotating to a different client ID invalidates existing workspace sessions. If sign-in configuration is missing, access stays closed.

## Where the administrator signs in

Open **Admin** in the sidebar and enter the current admin email and password. With email OTP disabled a correct pair opens the dashboard in one step. With it enabled, the admin must also verify the emailed code. Standalone admin access does not require Google login or an authenticator app. `ADMIN_EMAIL` and `ADMIN_PASSWORD` bootstrap the administrator; subsequent changes made in Admin remain authoritative. Use a unique password and a password manager: when email OTP is disabled, possession of the credentials grants full admin access. Session binding, throttling, logout, and current-password confirmation for sensitive changes remain enabled. Client UPI payment QR codes are unaffected.

## Optional administrator email OTP (Resend)

Disabled by default. Set `ADMIN_EMAIL_OTP_ENABLED=true` **in staging first**, along with the existing `RESEND_API_KEY`, an explicit `EMAIL_FROM` authorized by that Resend account, and a working persistent Redis configuration for serverless deployment. No additional API key, webhook secret, Google account, or authenticator app is needed. Password-only access continues when the flag is unset or `false`. Leave production unchanged until actual delivery to the registered administrator inbox is confirmed. With email OTP enforced, an unavailable sender blocks login; there is no outbox or password-only fallback.

After a correct admin password, Resend sends a six-digit code **only to the registered admin email**. For an existing administrator this is the saved account email, not an arbitrary request address or necessarily a recently changed bootstrap environment variable. Confirm the mailbox is accessible before enabling in production. This does not send codes to clients. Provider acceptance does not prove inbox delivery.

Verify within five minutes in the same browser. One active code per admin, five guesses per challenge, at least one minute between sends, at most five sends per fifteen minutes. A new issue supersedes an older challenge. The OTP is not saved in plain text or echoed by the API. Enabling the flag makes password-only sessions insufficient; sign in again. If recovery is needed, a trusted deployment owner can restore the previous configuration through Vercel, not through an unauthenticated web route.

## Published pricing and financial records

Guest and personal Rate card views show the saved hourly billing rates, service names, units, base prices and GST. Guest Overview summarizes these prices rather than showing placeholder financial balances. Internal pricing rules, quote activity, receipts, client details and payment history are not included in the published catalogue. Use the private account entry (`/?access=account`) for the full business Overview; the Google provider and workspace membership must be configured. Local automated test records are disposable and are not proof that particular records exist on a production database.

## Dynamic templates

Open **Rate card → Dynamic templates**. Project starters and a template per current catalogue service are available to preview. Choose services, quantities, complexity and delivery; the preview uses the same pricing engine as an actual quote, including overheads and GST. Nothing is sent or saved by previewing. An elevated admin can save a named team template or transfer the selected scope to **New quote** without copying a previous client's details. Saved team templates live alongside the rate card, not in public catalogue responses. Changing rates reprices future previews. If a saved template references a removed service, it remains stored but unavailable rather than silently underpricing it.

## Permissions

- Normal Google sign-in: submit an enquiry, follow its quote/invoice and open its Accept or Pay link. Historical or external records are not automatically assigned by email. Normal users cannot view team data or unlock Admin. No `TEAM_EMAIL` or `TEAM_PASSWORD` needed.
- Approved staff Google sign-in: Overview, Review desk, quotes, invoices, per-milestone paid/pending amounts, payment and sales History, and rate card/catalog. No private data without a verified session; no mutations or bulk exports with a read-only session.
- Admin tab: the separate administrator email and password open payment verification/entry, UPI and business settings, staff approval, rate changes, quote approval/deletion and CSV export. Elevations from a Google team account are bound to that exact workspace session; standalone administrator sessions are bound to the credentialed browser. Signing out revokes the admin session. Removing team approval blocks that account’s Google-bound elevation.
- Existing public enquiry forms and emailed client links are separate. Optional legacy customer accounts do not automatically grant internal workspace access.

Google setup: https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid
Google token verification: https://developers.google.com/identity/gsi/web/guides/verify-google-id-token

## Meeting checklist and limits

Service catalogue → cache/AI/rules → deterministic rate card → review if unresolved, low confidence, or over the configured maximum (bundled default INR 200,000). The reviewer can supply a manual item price. Approved quotation → client acceptance → invoice. The dashboard shows Advance/Beta/Go-live amounts (40/40/20), paid/pending, and payment History with dates.

A plain UPI QR uses an application countdown (default 10 minutes); it cannot enforce bank-side cancellation. A client UTR is only a claim until the administrator matches it in the bank. Razorpay is optional and requires a provider sandbox test. Resend outbound delivery is separate from inbound email and bounce/complaint webhooks. Email syntax, typo and receiving-domain checks reduce bounces, but are not proof of a genuine mailbox. Input cleaning, HTML escaping and CSV protection are separate from database authorization. The datastore is Redis, not SQL.

Saving: every request that changes data first takes one workspace write lock in Redis and reads the saved state. The save itself is a guarded script that is refused unless it comes from the lock holder and from the latest revision, so simultaneous enquiries, payments and admin edits cannot overwrite each other. A request that cannot get the lock within 10 seconds, or whose save is refused, answers "busy" (503) and can simply be retried; read-only requests never overwrite newer data. On Vercel the app refuses to serve data when Redis is not configured, instead of keeping records in a temporary folder.

Release checks: verify both sign-in layers, read-only access and admin sign-in on an isolated deployment; exercise Resend and Razorpay with test accounts. Still open before real-money rollout: the workspace is one Redis snapshot without per-record history or automatic backup, an email already handed to the provider is not taken back if the following save fails, and a restore drill has not been run. See `docs/production-checklist.md`.
