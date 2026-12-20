# QuoteDesk · Quotes, invoices and payment reconciliation

A web app for running one or more service businesses in India. Each workspace has its own company, team, pricing, records, payment settings and reports. The same Google account can own one business and work as Staff or Admin in another. Customers can follow existing documents and use emailed acceptance and payment links. There is no public or personal client enquiry form.

**Web access.** Any verified Google account can open its own business from the normal sign-in page. Complete owner verification to see the full dashboard, including **Admin**. Returning owners reopen their existing business. No email allowlist is required for a new business. **Staff workspaces** is directly below **Admin**: saving a staff email creates a private workspace under the business. A staff invitation gives access only to the assigned role in that business. Ownership and staff permissions never carry into another business. Review the [sign-in and deployment notes](docs/sign-in.md) before upgrading. Local checks do not imply a deployment, live mail delivery or a live bank connection.

## Run locally

Use Node.js 20.19 or later and the project dependencies. Start in an isolated development checkout without live secrets, real recipients, production data or cloud access. Use a disposable data location and synthetic identities; do not point tests at a hosted service.

| Command | Purpose |
| --- | --- |
| `npm ci` | Install the locked dependencies in a clean checkout. Not needed for an already installed working tree. |
| `npm test` | Offline regression tests; no live authentication, mail or payments. |
| `npm run test:meeting` | Focused acceptance fixtures for the meeting changes. |
| `npm run test:workspaces` | Offline workspace, membership, session, billing and reminder checks with two owners. |
| `npm run test:platform` | Disposable PostgreSQL and isolated Chrome checks. Requires the separate test tools described in the handoff. |
| `npm run docs:check` | Verify that the documentation set exists and the generated graph matches the source. |
| `npm run docs:build` | Refresh the local HTML dependency map after reviewing affected documents. |
| `npm start` | Run a configured development instance; see [sign-in](docs/sign-in.md) first. Not part of the offline tests. |

## Native owner access · private pilot

The [Android and iPhone pilots](mobile/README.md) use the earlier standalone administrator login. They cannot sign in to this Google-bound web release. Use the responsive website until the native clients support the new flow. The [independent assurance brief](docs/INDEPENDENT-ASSURANCE.md) is a request for review, not a certification.

## Owner workflow

1. Sign in with Google, then enter the six-digit QuoteDesk code to open the dashboard. On first use, scan the QR in Microsoft Authenticator or another TOTP app. In **Admin → Security**, save a recovery code. In **Staff workspaces**, add staff and choose who can draft or view their own invoices. Only the owner can grant Admin. Configure the company separately from private business planning.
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
| **Reminders** (after **History**) | Review outstanding amounts, collection dates and payments to verify. **Preview email** shows the private summary sent to each verified workspace owner and admin at 09:00 IST on days with open invoices. Recipients and balances update automatically. [Mail setup](docs/sign-in.md#reminders-and-reports) |
| **Reminders → How to enable email** or **Admin → Connections** | Follow the server setup instructions for Resend, the scheduler, Google and payment processing. No secret goes into a browser field. The local demo uses sample accounts and cannot send real mail or process payments. |
| **Export** | Download PDF, Excel, CSV or JSON from History, Quotes, Review desk, Archive or Reminders. Choose selected rows where available, filtered results or all records in that list. |
| **Quote or invoice → Documents → Download PDF** | Save the individual document, including its itemized charges and GST. An invoice also shows confirmed receipts, the remaining balance and instalments. A customer can download the same document through their existing private link. |
| **Switch workspace** | Choose between granted businesses or staff workspaces. Verified admins can also start a separate business. Save work before switching. |
| **Staff workspaces** | Add a Google email and verify **Save team access**. Use **View workspace** to review a staff member’s submissions without signing in as them. Use **Copy sign-in link** or **Email invitation** to share the staff sign-in page. |
| **Admin → Security** | Review sign-ins and recent changes, check delivery and maintain recovery details. Protect the owner Google account; it is not editable here. Staff access and UPI changes require a fresh authenticator code. |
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
