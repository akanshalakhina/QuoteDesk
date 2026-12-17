# QuoteDesk · Quotes, invoices and payment reconciliation

A web workspace for a service business in India, with [native owner pilots](mobile/README.md) for Android and iPhone. The **business owner** sets rates, approves non-standard work and controls payment collection. Staff use their own approved accounts. Customers can enquire or respond to their own documents without entering the workspace.

**Local review · 17 December 2026.** Start with the [meeting report](docs/MEETING-REPORT.md) for changes, proof and open decisions. The owner Overview now shows charts, filters and review notices directly in the billing workspace. No deployment or live bank connection is implied. The [agent handoff](docs/AGENT-HANDOFF.md) includes the baseline and the 20 defensive modules. This checkout contains uncommitted work.

## Run locally

Use Node.js 20.19 or later and the project dependencies. Start in an isolated development checkout without live secrets, real recipients, production data or cloud access. Use a disposable data location and synthetic identities; do not point tests at a hosted service.

| Command | Purpose |
| --- | --- |
| `npm ci` | Install the locked dependencies in a clean checkout. Not needed for an already installed working tree. |
| `npm test` | Offline regression tests; no live authentication, mail or payments. |
| `npm run test:meeting` | Focused acceptance fixtures for the meeting changes. |
| `npm run test:platform` | Disposable PostgreSQL and isolated Chrome checks. Requires the separate test tools described in the handoff. |
| `npm run docs:check` | Verify that the documentation set exists and the generated graph matches the source. |
| `npm run docs:build` | Refresh the local HTML dependency map after reviewing affected documents. |
| `npm start` | Run a configured development instance; see [sign-in](docs/sign-in.md) first. Not part of the offline tests. |

## Native owner access · private pilot

The [Android and iPhone guide](mobile/README.md) explains the paired apps and how to start, check and stop the owner-only connection. The PC remains the only writer. The local desktop site is unchanged. A private URL does not expose customer pages or receive inbound payment notifications. The mobile pilot is not an app-store release. The [independent assurance brief](docs/INDEPENDENT-ASSURANCE.md) is a request for third-party review, not a certification.

## Owner workflow

1. Complete **Admin → Security**, keep a recovery code, and use **Admin → Workspace** to choose staff visibility, draft rights and access to invoiced work. Configure the company separately from private business planning.
2. In **Admin → Business details → What do you sell?** add your own service, unit, scope, keywords and price. Use **+ Quote** here or **My services** from New quote. Confirm hourly rates, catalogue units, fixed prices, inclusions, GST, delivery and review limits. The starter library is optional; it must not replace existing business prices.
3. Check **Overview** for the quotation pipeline, collections and outstanding invoices. **Recent quotes → Copy** starts a fresh draft. In **New quote**, choose services or use **Add item** to enter a name, unit price and quantity. An admin can adjust the price for this quote only; saving a new catalogue service requires a separate checkbox. Manual prices require review. AI is optional and does not calculate prices or issue invoices.
4. Standard quotes become invoices on acceptance. Working estimates require confirmed scope and explicit finalisation. No payment before invoicing.
5. Match actual receipts, not screenshots or a payer's claim. Plain UPI cannot prove a credit or send a refund. Use [integration notes](docs/INTEGRATIONS.md) for recording extra credits and completed returns, the optional settlement adapter, opt-in price research and backup destinations.

## Where to find the owner controls

| Page | What to do |
| --- | --- |
| **Quotes → Set a static website rate** | Set your base price, inclusions and unit once. The saved shortcut appears in Quotes and Overview before the first sale. Top sellers count distinct invoices in 30 days; a saved rate is not a sale. |
| **Quotes → Recent activity** | Open the last five active records or copy one into a fresh draft. Invoice numbers open the issued documents. |
| **Quotes → Eligible drafts only → Delete selected** | Confirm once to move up to 100 unsent drafts to Discarded. Restore there without a password. Permanent removal remains protected. |
| **Admin → Workspace** | Add individual staff accounts, choose own or shared records, optional draft creation, and whether to show invoices and payments. Google sign-in is required for staff. |
| **Admin → Security** | Review active sign-ins and recent account changes. Password, admin email, staff access and UPI destination changes require a second factor, even in password-only local development. |
| **Admin → Transactions** | Search invoices, receipts, extra credits and recorded returns across all available journal pages. Only posted payments count as receipts. |

A refresh does not issue a new QR. The QR retains its original destination throughout its lifetime. An unresolved debit needs a final status, even after expiry. New logins can restore a draft in the same tab where supported; unsaved edits are not shared between devices. See [payment behaviour, provider options and limitations](docs/INTEGRATIONS.md).

## Operating costs and backups

Compare [India database and hosting options](docs/QuoteDesk-India-Research.pdf) with the [editable monthly cost model](docs/QuoteDesk-India-Costs.xlsx). The running local store is independent of a hosted workspace. Choose one hosted primary store and test migration and recovery separately. **Admin → Security → Business backup** shows the preference and latest verified worker run. Manual is the default; saving a frequency does not schedule a job. Never rely on a single copy in the same database.

## Project guide

| Question | Read |
| --- | --- |
| What did the meeting request, and what passed? | [Report](docs/MEETING-REPORT.md) · [Acceptance plan](docs/PLAN.md) |
| What did we decide, and what remains? | [Decision register](docs/DECISIONS.md) · [Phased roadmap](docs/ROADMAP.md) |
| What can each person do? | [User journey](docs/USER-JOURNEY.md) · [Sign-in and permissions](docs/sign-in.md) |
| Which components depend on each other? | [Interactive map](docs/knowledge-graph.html) · [System architecture](docs/SYSTEM-ARCHITECTURE.md) · [Feature dependencies](docs/FEATURE-DEPENDENCIES.md) |
| What is stored and where does it go? | [Database ERD](docs/DATABASE-ERD.md) · [Data flow](docs/DATA-FLOW.md) |
| What must be configured and validated? | [Integrations and costs](docs/INTEGRATIONS.md) · [Deployment architecture](docs/DEPLOYMENT-ARCHITECTURE.md) · [Release checklist](docs/production-checklist.md) |

Keep docs together when sharing the static guide. Open the HTML graph in a browser; no server or external assets are required. The guide contains no working credentials or business database. Only the source checkout can run the application.
