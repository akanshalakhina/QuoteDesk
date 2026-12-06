# Dynamic Pricing Invoice Automation (prototype)

Client inquiry (form / email / WhatsApp / call notes) → priced quotation sent in **under 60 minutes**, with AI used only when free methods can't understand the request.

Full architecture: [docs/architecture.html](docs/architecture.html)

## Run

```
npm start              # http://localhost:4000  (Node 18+, no packages needed)
```

Optional AI tier (only used for vague requests):

```
npm install            # installs @anthropic-ai/sdk
set ANTHROPIC_API_KEY=...   # PowerShell: $env:ANTHROPIC_API_KEY="..."
npm start
```

Env vars: `PORT`, `AI_MODEL` (default `claude-haiku-5-5`), `COMPANY_NAME`, `COMPANY_GSTIN`, `COMPANY_EMAIL`, `COMPANY_PHONE`, `COMPANY_ADDRESS` (shown on quotes, invoices and emails; empty ones are left out).

### Email (Resend) and storage

| Env var | What it does |
|---|---|
| `RESEND_API_KEY` | Sends quotations and tax invoices by email through [Resend](https://resend.com). Without it, emails are written to `backend/data/outbox/`. |
| `EMAIL_FROM` | Sender, e.g. `Quote Desk <quotes@yourdomain.com>` on a domain verified in Resend. Default `onboarding@resend.dev`, which only delivers to the Resend account owner's own email. |
| `COMPANY_EMAIL` | Reply-to address on client emails. |
| `KV_REST_API_URL`, `KV_REST_API_TOKEN` (or `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`) | Keeps quotes in Upstash Redis. **Needed on Vercel**: serverless instances do not share files, so without it quotes and accept links get lost. |
| `PUBLIC_URL` | Optional. Base address used in email links; defaults to the address the request came in on. |
| `RESEND_WEBHOOK_SECRET` | Signing secret of the Resend webhook for `email.received`. Turns on quoting from inbound email. |
| `INTAKE_SECRET` | Shared secret for `POST /api/intake/email` (any other forwarder: Zapier, Make, a Gmail script). |
| `OPENROUTER_API_KEY` | Turns on the AI reader through OpenRouter. Every new enquiry is read by AI (free models: `google/gemma-4-31b-it:free`, then two fallbacks; change with `OPENROUTER_MODELS`, comma separated). Keyword rules take over if the AI call fails. |
| `ANTHROPIC_API_KEY` | Same, through Claude, when no OpenRouter key is set. |

### No manual entry: how inquiries come in

1. **Enquiry form** at `/enquiry.html`: the client fills their own name, email and requirement. Link it from your website.
2. **Email**: in Resend, open Emails → Receiving to get your `<id>.resend.app` address (or add an MX record for your own domain). Add a webhook for the `email.received` event pointing to `https://<your-app>/api/intake/resend` and set its signing secret as `RESEND_WEBHOOK_SECRET`. Every email the client sends to that address becomes a quote: sender name and email from the From header, company from the email domain, the requirement from the body (quoted replies and signatures removed).
3. **Anything else** (WhatsApp tools, CRMs): `POST /api/intake/email` with header `x-intake-secret` and body `{from, name, subject, text}`.

From there it is automatic: priced, emailed if it passes the auto-send rule, client accepts from the email, tax invoice emailed. Quotes that fail the rule (low confidence, above the limit) wait on the Review desk.

## How a request is answered (cheapest first)

| Lane | How | Cost |
|---|---|---|
| L1 exact cache | same requirement text seen before (hash) | free |
| L2 similar cache | cosine similarity ≥ 0.82 vs past requirements; quantities re-read from new text | free |
| L3 rules | keyword lists (English + Hinglish) + regex for pages / platforms / months / urgency | free |
| L4 AI | Claude Haiku 5.5, JSON schema output limited to catalog ids, fixed cached system prompt | ≈ $0.0003 / call |

**AI never computes the price.** `backend/src/pricing.js` prices everything from `backend/data/ratecard.json`:
hours × role rate × complexity multiplier + PM 10% + QA 15% + contingency 10% (+20% rush, −5% returning) + GST 18%.

**Auto-send** if items found, confidence ≥ 0.75, total ≤ ₹5,00,000 and email present; otherwise it waits in review with a "send before" deadline. Every sent quote (auto or approved after edits) is written back to the cache, so AI calls fall over time.

## Lifecycle

Automatic end to end: quote created → emailed to the client (if it passes the auto-send rule, otherwise after **Approve and send**) → client clicks **Accept quotation** in the email → tax invoice raised and emailed to the client. The accept link opens a confirmation page and only its button accepts, so email link scanners cannot accept by accident.

`needs_review` / `ready` (draft) → `sent` → `accepted` (tax invoice `INV-YYYY-NNNN` raised, its own number series) → `paid`. Drafts can be `discarded` and reopened.
SLA clock on every draft: alert to the owner at 40 min, escalation to the team lead at 55 min, overdue at 60 min.
Each quote is tagged **Standard** (catalog or cache match) or **Dynamic** (rules or AI read a custom requirement).

## Frontend (`frontend/`)

Plain ES modules, no build step. `js/main.js` is a hash router; each screen lives in `js/views/`:

| Screen | What it is for |
|---|---|
| Overview `#overview` | share sent within 60 min, average time to send, drafts at risk, how quotes were answered (cache / rules / AI and its cost), quote → payment funnel, activity |
| New quote `#new` | client details plus either a pasted client message or a catalog picker with a live price estimate. Press **N** anywhere to open it |
| Review desk `#review` | held drafts, oldest first, with the time left and why each was held |
| Quotes `#quotes` | all quotations and invoices with status filters and search |
| Quote `#quote-<id>` | the quotation sheet (edit quantities, items, complexity, delivery), approve and send, accept into a tax invoice, record payments, discard or reopen, edit client, timeline |
| Rate card `#settings`, `#settings-catalog` | hourly rates, overheads, GST, auto-send rule, and the service catalog with keywords |

Works on phones: the sidebar becomes a drawer and tables turn into cards.

## API

- `POST /api/inquiries` `{name, email, company, source, returning, text}` or catalog mode `{..., mode:'catalog', items:[{id,qty}], complexity, urgency}`
- `POST /api/price` `{items, complexity, urgency, returning}` → live estimate, nothing saved
- `GET /api/quotes`, `GET /api/quotes/:id`, `GET /api/stats`
- `PUT /api/quotes/:id` `{items, complexity, urgency, client}` → reprice (drafts only)
- `POST /api/quotes/:id/approve` → send and learn into the cache
- `POST /api/quotes/:id/accept` → raise the tax invoice and email it
- `POST /api/quotes/:id/resend-invoice` → email the tax invoice again
- `GET|POST /api/public/accept/:id?t=<token>` → client accept page (link in the quotation email)
- `GET /api/public/doc/:id?t=<token>` → client view of the quotation or tax invoice
- `POST /api/public/enquiry` `{name, email, company, text}` → enquiry form submission
- `POST /api/intake/resend` → Resend `email.received` webhook (Svix-signed)
- `POST /api/intake/email` `{from, name, subject, text|html}` + header `x-intake-secret` → generic email intake
- `POST /api/quotes/:id/pay` `{amount, ref}` → record a payment (capped at the balance)
- `POST /api/quotes/:id/discard`, `POST /api/quotes/:id/reopen`
- `GET /api/quotes/:id/invoice` → printable quotation or tax invoice (CGST/SGST split)
- `GET|PUT /api/ratecard` → validated rates, overheads, auto-send rule and catalog

`DATA_DIR` env var points storage at another folder (handy for a test copy).

## Prototype limits

JSON file or Redis storage, no login, no PDF attachment (clients get a link to a printable page). Production plan (Postgres, SES/Resend, WhatsApp Cloud API, Razorpay payment links, BullMQ SLA reminders) is in the architecture doc. Rates in the rate card are sample values.
