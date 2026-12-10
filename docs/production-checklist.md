# QuoteDesk: production checklist

## How it is delivered

QuoteDesk is delivered as **one isolated instance per customer**: its own Vercel project, its own Upstash Redis database, its own administrator, sender address and UPI ID. Customers never share a database. Self-service signup for new businesses, plans and subscription billing are not part of this version; a new customer is onboarded by creating an instance with the steps below.

## 1. Create the instance

1. Create a Vercel project from this repository (production branch `main`).
2. Create an Upstash Redis database for this customer and copy its REST URL and token.
3. Add the environment variables below to **Production**, then redeploy. A variable only takes effect after a redeploy.

| Variable | Needed | Purpose |
|---|---|---|
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | Yes | The database. Without them the app answers 503 instead of storing records where they would be lost. |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | Yes | First administrator sign-in. Use a unique password of 10+ characters; it can be changed later in Admin. |
| `PUBLIC_URL` | With a custom domain | The `https://` address used in emailed links. Without it the Vercel production address is used. |
| `RESEND_API_KEY`, `EMAIL_FROM` | Yes | Quotation and invoice emails. `EMAIL_FROM` must be an address on a domain verified in that Resend account. |
| `RESEND_WEBHOOK_SECRET` | Recommended | Bounce and complaint tracking, and enquiries by email. Resend webhook: `<site>/api/intake/resend` with `email.received`, `email.bounced`, `email.complained`. |
| `GOOGLE_CLIENT_ID` | For Google sign-in | Shows **Continue with Google**. Setup is in `docs/sign-in.md`. No client secret is used. |
| `GOOGLE_OWNER_EMAIL` | Optional | Only when the owner's Google address differs from `ADMIN_EMAIL`. |
| `OPENROUTER_API_KEY` | Recommended | AI reading of enquiries. Without it the app uses the cache and keyword rules only. |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | Optional | Automatic payment confirmation. Webhook: `<site>/api/payments/razorpay`. |
| `ADMIN_EMAIL_OTP_ENABLED` | Optional | `true` adds an emailed code after the admin password. Test delivery first. |
| `TRUST_PROXY` | Only outside Vercel | `1` only when the app runs behind your own proxy that overwrites `X-Forwarded-For`. Leave unset otherwise, so visitors cannot fake their address to dodge sign-in and enquiry limits. |

Variable names are exact and case-sensitive. Never put keys in the repository, in chat or in screenshots; rotate any key that was shared.

## 2. First sign-in

Open the site, choose **Sign in with admin email**, then in **Admin** set the business details (name, GSTIN, address) and the UPI ID that receives payments. Set the rates and service catalogue in **Rate card**.

## 3. Checks on the customer's own address

- Admin sign-in works; a wrong password is refused.
- A test enquiry from the public form produces a quotation email in a real inbox (not only "accepted" by the provider).
- **Accept** in that email produces the tax invoice email with the right company details and GST.
- The payment page shows a QR that opens in a UPI app with the right payee and amount; pay a small test amount, submit the UTR, and record it from the dashboard.
- An enquiry above INR 200,000 is held in Archive and is sent only after approval.
- History shows the quotation, invoice and payment; the CSV opens correctly.
- Google sign-in: one approved staff account and one new client account, each seeing only what it should.
- Resend's test webhook event is accepted, and a bounced address is not emailed again.
- With Razorpay: one sandbox payment is confirmed automatically.

## 4. Running it

- **Backups:** all records live in the Redis keys `quotedesk:db` and `quotedesk:ratecard`. Turn on Upstash backups or export both keys on a schedule, and try one restore.
- **Access:** only the administrator can change rates, the UPI ID, payments and staff approval. Sign out on shared computers.
- **Monitoring:** check Vercel logs and the Resend dashboard for failed sends after going live.

## Known limits

- A plain UPI QR cannot tell the app that money arrived. The client submits the UTR and the administrator confirms it against the bank; only Razorpay confirms automatically.
- Changes are saved one at a time per workspace. This suits a small team; while one long request is saving, another may be asked to retry.
- Free AI models have daily request limits; choose a paid model for regular use.
- One administrator account per instance. Staff signed in with Google can read but not change records.
