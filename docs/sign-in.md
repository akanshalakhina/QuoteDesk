# QuoteDesk: sign-in and access

The first screen is one **Sign in to QuoteDesk** card:

- **Sign in**: the only option on the card. With `GOOGLE_CLIENT_ID` set it is Google's own **Sign in with Google** button: the first sign-in creates the account, later sign-ins log straight in. Without Google (not configured, or Google unreachable) the same **Sign in** opens the administrator sign-in, where the same admin MFA policy applies. Every verified Google account can open a personal portal without approval, signup forms or a QuoteDesk password. Clients see only enquiries created under their signed Google identity, never records claimed by matching email. Approved internal users go directly to the shared read-only workspace.
- **Administrator**: after signing in, open the **Admin** tab and enter the administrator email and password; production also requires a second factor as described below. No authenticator app or login QR is needed.
- The public enquiry form (`/enquiry.html`) and the published price list (`/?view=dashboard`) stay available by direct link. Guest navigation does not create a private session, request financial records or display fabricated totals.

Existing verified sessions still open their workspace at `/`. The enquiry form's **Open your private workspace** link (`/?access=account`) shows the same sign-in card. Verified customers use the dashboard shell for their own Overview, Quotes and enquiry History. Shared business records require a verified team session and changes require administrator sign-in.

## Deployment

1. In Google Cloud / Google Auth Platform configure the OAuth consent screen (and test users if it is in Testing), then create a **Web application** OAuth client. Register the exact public origin, e.g. `https://quotedesk-ashy.vercel.app`, under **Authorized JavaScript origins**. For staging/local tests add the exact staging origin or `http://localhost:4000`. The button uses Google Identity Services popup mode, not a server redirect flow.
2. Set **`GOOGLE_CLIENT_ID`** in the corresponding Vercel environment to the web client ID ending in `.apps.googleusercontent.com`. No Google client secret, Auth0 credentials, `TEAM_EMAIL` or `TEAM_PASSWORD` are needed for this flow. Leave the existing Redis, `ADMIN_EMAIL`, `ADMIN_PASSWORD` and payment/email configuration intact.
3. The initial allowed Google address defaults to `ADMIN_EMAIL`. If the owner uses a different Gmail/Workspace address, set **`GOOGLE_OWNER_EMAIL`** to that address. Additional approved accounts are managed by the administrator in **Admin → Workspace** (current admin password and fresh verification required). Email-based enrollment accepts Gmail or verified Google Workspace accounts; a third-party email attached to a Google account without Workspace proof is not trusted. Subsequent sign-ins are pinned to the verified Google account's immutable subject. Never share the administrator password with team members. Set each approved member to own submissions or workspace visibility, with the option to submit drafts. Previously approved members without a new profile keep shared read access. New own-only users can have an empty dashboard until they submit a draft.
4. Test the real button, popup, approved staff account, new customer account, cross-account record isolation, logout and Admin unlock on the registered staging origin before deploying to production. Never accept a client-supplied email instead of the signed Google ID token. Rotating to a different client ID invalidates existing workspace sessions. If sign-in configuration is missing, access stays closed.

## Where the administrator signs in

Open **Admin** in the sidebar, or use `/?view=dashboard#admin`. Enter the current administrator email and password. The standalone and team paths use the same verification policy. Customer Google sign-in is separate. `ADMIN_EMAIL` and `ADMIN_PASSWORD` initialize the administrator; after initialization the saved account is authoritative. Changing the bootstrap settings does not change the saved mailbox or password.

## Administrator MFA and setup

| Environment | Administrator policy |
|---|---|
| Production, including Vercel Production and deployed Railway environments | On by default. The deployment owner can switch the login code off with `ADMIN_EMAIL_OTP_ENABLED=false` (for example while someone tests the app); remove the variable and redeploy to turn it back on. |
| Vercel Preview / Development or local `NODE_ENV=development`, `staging` or `test` | Required by default. Only an explicit `ADMIN_EMAIL_OTP_ENABLED=false` enables password-only testing. Use an isolated database and synthetic accounts. |
| Missing or unrecognized deployment identity | Required. Do not treat a missing flag as permission to skip verification. |

Use `ADMIN_EMAIL_OTP_ENABLED=true` to exercise the production flow in staging. Do not override Vercel's system environment markers. Vercel Preview is identified by its deployment marker, not the production-mode Node build. Set `RESEND_API_KEY` and an explicit `EMAIL_FROM` authorized by that Resend account, and use an isolated persistent Redis or Supabase store on Vercel. No OTP is sent to the local business outbox. Before rollout, confirm access to the **saved administrator inbox** and verify delivery in an isolated deployment. A demo mailbox is not a substitute for the owner's real mailbox.

**Check email delivery** in **Admin → Security** requires the current password and a code entered from the registered inbox. A configured sender or provider acknowledgement is not proof of receipt. The displayed date records the last completed check, not a continuously monitored status. It is possible to test delivery on a password-only staging instance before enabling MFA there.

After the password step, enter the six-digit email code in the same browser within five minutes. Codes are single use. Each purpose has its own cooldown (one minute), window (five sends per 15 minutes) and attempt limit (five attempts). Starting a new challenge for the same purpose supersedes the old one. Old password-only sessions must reauthenticate when MFA is required. An interrupted sign-in during an upgrade may need to be restarted.

**Sensitive changes:** confirm your current password once to start the action. When the verification step appears, the form clears and excludes the password. Only the exact authorized change can be confirmed with the code. Changing your password, sign-in email, approved Google members, receiving UPI ID, payee name or duplicate-refund policy requires a fresh, action-specific verification code. Without configured email verification these changes cannot be confirmed, even in local password-only mode. An enrolled authenticator is also checked. The printed business contact address is separate from the administrator sign-in email. A new admin email also needs a second confirmation at the new inbox before the address changes. Keep access to both inboxes. New passwords require 12–256 characters including letters and numbers. Changes do not force a password rotation for existing accounts. Password changes, resets, changes of email and recovery-code registration/use send best-effort security notices; a failed notice cannot undo a saved change and is not an authentication factor.

**Optional authenticator app:** the operator must first configure the separate encryption key as described in [integrations](INTEGRATIONS.md). Save a recovery code, then choose authenticator setup under **Admin → Security**. Confirm your password and email, scan the setup image privately and enter a current app code within five minutes. Linking or unlinking ends other admin sessions. When enrolled, use a fresh app code on sign-in and to start protected changes. Email verification is still required; do not share the setup image or store it in these notes.

## Recovery

- In **Admin → Security**, create a recovery code while you have mailbox access. Save it separately from your password. The browser generates it locally and displays it for one minute. Replacing it retires the previous one. Each new code expires after 365 days or one use. Older codes use the original creation date if available, otherwise the account creation date. Reissue legacy codes before relying on them.
- **Mailbox or Resend outage:** explicitly choose **Use a recovery code** at sign-in. The current password, a valid saved code and, if enrolled, a fresh authenticator code are required. No silent fallback exists. Fresh email confirmations are still required for sensitive changes. After delivery returns, save a new recovery code.
- **Forgot password:** the saved recovery code and a new email code are both required. A successful reset consumes the saved code and signs out all administrator devices and removes the old authenticator pairing. Sign in again and enroll a new recovery code and re-link the app if needed. An admin email change also retires the previously saved code.
- **No usable recovery method:** contact the deployment owner to restore authorized mail delivery or mailbox access. Do not disable production MFA or share login codes. There is no password-only production override.

## Session lifetimes and sign-out

| Signed-in role | Idle limit | Maximum since sign-in |
|---|---|---|
| Administrator | 30 minutes | 12 hours or the earlier end of the linked sign-in |
| Approved Google staff | 60 minutes | 8 hours |
| Google customer | 60 minutes | 8 hours |
| Optional Auth0 customer | 60 minutes | 2 hours |

The server enforces the earlier deadline. The dashboard reports interactions such as typing, tapping and scrolling at most once per minute during normal work. Opening or reloading the page also counts as activity, so a refresh keeps you on the same page. Background refresh and status checks do not count. **Stay signed in** can extend an active idle window; it cannot move the maximum deadline or restore an expired session. The dashboard warns about two minutes before expiry. Save unfinished work before signing in again. Switching back to a tab checks the session before revealing private views. If the check cannot complete because of a network or server error, the workspace stays hidden and shows “Reconnecting…” until the server confirms the session; only a rejected or expired session shows the sign-in screen. After signing in again you return to the page you were on.

**Sign out** ends access in this browser. **Sign out all admin sessions** removes administrator access on all devices; it does not terminate unrelated customer or staff sign-ins or sign users out of Google. Other open tabs recheck session changes where the browser supports BroadcastChannel. Expiration does not delete invoices, payments or business data. Password and sign-in email changes end the other administrator logins. Admin → Security lists the active session labels and recent changes, and Overview highlights recent sensitive events. Browser restoring of encrypted drafts requires a new login after the update. It is a convenience for refreshing the same tab, not a backup.

Cookies are host-only, HttpOnly and Secure on hosted deployments. The only HTTP exception is local loopback development. Cookies use SameSite=Strict except for the short-lived Auth0 transaction cookie, which needs SameSite=Lax for the top-level callback. Serve production and staging over HTTPS. Use a distinct database for staging. No new environment variables are needed.

**Rollout:** old portal sessions without timing metadata will need a new sign-in. Older staff and administrator sessions use their original sign-in time, not the upgrade time. The configured remote database holds expiring portal markers and the workspace session records. In local file mode, portal markers are in memory and expire on restart. Do not use a local browser test as proof of a hosted provider callback or hosted database behavior.

## Published pricing and financial records

Guest and personal Rate card views show the saved hourly billing rates, service names, units, base prices and GST. Guest Overview summarizes these prices rather than showing placeholder financial balances. Internal pricing rules, quote activity, receipts, client details and payment history are not included in the published catalogue. Use the private account entry (`/?access=account`) for the full business Overview; the Google provider and workspace membership must be configured. Local automated test records are disposable and are not proof that particular records exist on a production database.

## Dynamic templates

Open **Rate card → Dynamic templates**. Project starters and a template per current catalogue service are available to preview. Choose services, quantities, complexity and delivery; the preview uses the same pricing engine as an actual quote, including overheads and GST. Nothing is sent or saved by previewing. An elevated admin can save a named team template or transfer the selected scope to **New quote** without copying a previous client's details. Saved team templates live alongside the rate card, not in public catalogue responses. Changing rates reprices future previews. If a saved template references a removed service, it remains stored but unavailable rather than silently underpricing it.

## Permissions

- The API checks the exact HTTP method and route against an explicit permission list. A button, dashboard view or role sent by the browser never grants access. Private operations use the current server session, including its expiry, staff approval and administrator binding, before processing a record or action.
- Normal Google or optional Auth0 sign-in: submit an enquiry, follow its quote/invoice and open its Accept or Pay link. Historical or external records are not automatically assigned by email. A personal session alone cannot view team data or unlock Admin. Administrator access alone does not establish a personal portal identity.
- Approved Google staff see the permitted part of Overview, Review desk, quotes, invoices, payment and sales History and the rate card. Own-only scope uses the stored staff identity, not an email match. Disabling View invoices & payments excludes invoiced records from that staff member’s list, history, document view and metrics. New members have this permission off; pre-existing approved accounts retain their prior invoice scope until updated. The optional draft grant permits preview and review-draft submission, not sending, discounts, AI, financial actions or administrative exports.
- Admin tab: completing administrator sign-in and required second-factor verification allows workspace changes, payment actions, AI tools, private pricing previews, settings, CSV export and business backups. Password and fresh-code confirmations still apply to sensitive actions. Elevations from a Google team account are bound to that exact workspace session; standalone administrator sessions are bound to the credentialed browser. Ending elevation restores the staff session’s actual grants. Removing staff approval also ends access through that Google-bound elevation.
- Public pricing, template estimates and the public enquiry form do not grant workspace access. Emailed client links require the original publication token or the matching short-lived document grant, even for an administrator. The first page hides the query in the address bar; the original email link remains confidential. Reopen the latest email if the 30-minute browser grant expires. Provider notifications and email intake retain their own verification requirements.

For private operations, a missing or expired sign-in returns `401`; a signed-in user without the required permission receives `403`. An unregistered method, route or quote action returns `404`, even for an administrator. When adding an operation, register its permission and cover it in the offline suite (`npm run test:authorization`).

### Customer records and browser requests

Portal records are selected using the verified issuer and subject, not the displayed email. Drafts do not expose prices or action links before publication. To quote a different recipient, create a separate quote instead of editing the verified address on a portal draft. A per-sign-in view marker helps tabs detect account changes; it is neither a customer identifier nor an authorization credential. Emailed client links remain separate capabilities: keep them private.

Use the configured HTTPS origin for staging and production. Dashboard writes require the QuoteDesk request header, and browser writes are checked against the configured origin and browser request metadata. The public form and client links have distinct rules. JSON requests use `application/json`; provider webhooks retain the original signed bodies. Run `npm run test:defenses` for local regression checks.

Google setup: https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid
Google token verification: https://developers.google.com/identity/gsi/web/guides/verify-google-id-token

## Meeting checklist and limits

Service selections → keyword and cache matching → explicit optional admin assistance → deterministic rate card → review if unresolved, low confidence, or over the configured maximum (bundled default INR 200,000). The reviewer can supply a manual item price. Standard quotation → client acceptance → invoice. A working estimate starts a 48-hour target on confirmation; the owner issues the final invoice separately or requests fresh confirmation after revision. The dashboard shows Advance/Beta/Go-live amounts (40/40/20), paid/pending, and payment History with dates.

A direct UPI QR can be displayed for 30 seconds or 2–10 minutes (default 10 minutes). The countdown cannot cancel a bank payment. A client reports a payment without a UTR; the administrator must match the actual bank deposit unless an approved merchant adapter supplies matching final settlement evidence. A changed receiving address is for new codes only. A direct UPI return records a separate, already completed bank return; it never sends money. A report alone never books revenue. Razorpay codes are single-use with a 2–10 minute display choice. Razorpay is optional and requires a provider sandbox test. Resend outbound delivery is separate from inbound email and bounce/complaint webhooks. Email syntax, typo and receiving-domain checks reduce bounces, but are not proof of a genuine mailbox. Input cleaning, HTML escaping and CSV protection are separate from database authorization.

## Saving, mail and recovery

On Vercel or Railway, use an isolated Redis database or explicitly configured Supabase project. An incomplete or conflicting configuration is rejected rather than saving to a temporary folder. Workspace writers acquire a lock and read the saved state. Commits check both lock ownership and revision. The local file adapter isolates requests within a single Node process; do not run multiple file-mode workers on the same folder.

When a write is interrupted, reload the record before deciding what to do. A message that the record was saved but email confirmation is pending means **do not submit the action again**. Check the invoice, payment status and provider history. Do not treat uncertain payments or refunds as failed transactions. Issued invoices are retained. New invoice, payment and refund events appear in **Admin → Security → Financial activity**.

Quotation, invoice and reminder emails are queued with the saved record before submission. **Admin → Security → Business email delivery** lets an administrator refresh status and retry one due job at a time. Retries reuse the same provider reference, with waits of 1, 5 and 30 minutes, within a 23-hour window. They are not automatic. Check the provider before deliberately resending a held or expired message. Bounce and complaint suppression applies to business email, not sign-in codes. A queued or accepted status does not prove inbox delivery.

**Admin → Security → Business backup** creates a locally encrypted business archive. Use the native share or file picker to choose Drive/Files where supported. On Supabase, the administrator can also retain the latest seven encrypted copies of up to 2.1 MB each in the database. Check it with the separate passphrase before storing it. Verification does not upload or replace records. The offline recovery drill restores only synthetic business data to a fresh file store; managed backups and a hosted restore rehearsal are still required. See `E:\Invoice\QuoteDesk\docs\production-checklist.md` and `E:\Invoice\QuoteDesk\docs\AGENT-HANDOFF.md` for release checks.
