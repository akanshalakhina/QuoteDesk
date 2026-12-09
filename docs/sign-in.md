# QuoteDesk internal workspace

The first screen contains only Email, Password and Sign in. It is an internal team login, not client signup. Never give the normal team password to clients: it grants read access to **all clients** in this deployment.

## Configure before rollout

In the target Vercel environment set `TEAM_EMAIL` and `TEAM_PASSWORD` for one operator-provisioned internal account. Use a unique password at least 12 characters long. Both email and password must differ from the admin credentials. No Auth0/Google key is required for this workspace. For preview, use its own Redis database and test credentials. Do not deploy to production before provisioning this pair: it is the required first gate. No client records need to be migrated.

`ADMIN_EMAIL` and `ADMIN_PASSWORD` bootstrap the separate administrator. If the administrator has already enrolled and changed credentials, the saved administrator login is authoritative. Leave recovery flags off except during managed recovery.

## Permissions

- Team: read Overview, Review desk and suggested totals, all quotes/invoices, payment schedule and balances, payments and dated sales History, and rate card/catalog. No admin settings, mutations or bulk CSV export.
- Click Admin within the dashboard: enter the independent admin email and password, then the authenticator code. This unlocks all workspace actions for that team session: send/edit quotes and custom items, record/verify payments, generate payment requests, export history, edit pricing, business and UPI settings, and delete. UPI changes and other sensitive actions still require a current TOTP code.
- Team logout revokes both browser sessions. Changing the team credentials invalidates team cookies and their linked admin sessions. One shared team account is supported; per-person provisioning and attribution are not implemented.
- Clients: existing public enquiry form and token-protected quote/accept/pay links still work. Any legacy customer login remains limited to that customer's scoped enquiry endpoints. It is never accepted as a team login or a substitute for admin step-up.

## Meeting checklist and limits

Service catalogue → cache/AI/rules → deterministic rate card → review if unresolved, low confidence, or over the configured maximum (bundled default INR 200,000). The reviewer can supply a manual item price. Approved quotation → client acceptance → invoice. The dashboard shows Advance/Beta/Go-live amounts (40/40/20), paid/pending, and payment History with dates.

A plain UPI QR uses an application countdown (default 10 minutes); it cannot enforce bank-side cancellation. A client UTR is only a claim until the administrator matches it in the bank. Razorpay is optional and requires a provider sandbox test. Resend outbound delivery is separate from inbound email and bounce/complaint webhooks. Email syntax, typo and receiving-domain checks reduce bounces, but are not proof of a genuine mailbox. Input cleaning, HTML escaping and CSV protection are separate from database authorization. The datastore is Redis, not SQL.

Release checks: verify both sign-in layers, read-only access and admin step-up on an isolated deployment; exercise Resend and Razorpay with test accounts. The previous audit's shared Redis snapshot/concurrency concern remains: durable accounting and external delivery under simultaneous writes still need a transactional design and recovery test before real-money rollout.
