# Data flow · action to outcome

The diagrams describe the normal implementation. Route identifiers are HTTP paths, not local file names. Examples omit credentials, customer links, personal data and actual payment identifiers.

## 1. Brief to invoice

```mermaid
sequenceDiagram
    participant Person as Owner / staff / customer
    participant App as QuoteDesk HTTP service
    participant Price as Scope and pricing
    participant Store as Workspace and journal
    participant Mail as Business mail
    Person->>App: Enquiry or selected catalogue items
    App->>Price: Validate scope and role, choose services
    Price-->>App: Lines, questions, total and review flags
    App->>Store: Save quotation and review state
    opt Approved publication
        App->>Store: Reserve published document and outgoing job
        Store-->>App: Commit confirmed
        App->>Mail: Submit with original delivery identity
        App->>Store: Record outcome
    end
    Person->>App: Confirm the current published document
    alt Working estimate
        App->>Store: Save confirmed revision, approved total and target
        Person->>App: Owner finalises or reopens
        App->>Store: Issue once or return to review for new approval
    else Standard
        App->>Store: Issue invoice once, record journal event
    end
```

| Input | Processing | Output or stopping condition |
| --- | --- | --- |
| `POST /api/public/scope` | Local candidate and scope rules | Suggestions only. No invoice, model call or private history. |
| `POST /api/public/enquiry` or `POST /api/account/enquiries` | Structured details and brief, server checks, optional portal ownership | Stored enquiry. Explicit choices override inferred additions. |
| `POST /api/staff/drafts` | Recheck staff grant, accept allowed fields, assign stable staff identity | Review draft; no AI, automatic send, discount or collection. |
| `POST /api/inquiries` or quote `copy` | Create or reuse scope, apply current approved rates, validate total | New identity. Copied work always needs review. |
| `POST /api/admin/compare` | Catalogue first, like-unit recent references, optional grouping or a separate owner-requested cited search on a generic name and unit | Known service, comparison or clarification. No change to a price without explicit action. |
| Quote `approve`, `accept`, `revise`, `finalize` | Validate current document type, revision and total; preserve prior versions | Sent, confirmed, back to review or issued. A deadline is an alert, not payment authorisation. |

## 2. QR to receipt

```mermaid
flowchart TD
  A[Issued invoice with balance] --> B{Outstanding QR?}
  B -->|Open and unchanged| C[Reuse original payment request]
  B -->|Pending or uncertain| D[Check prior status. Do not pay again]
  B -->|None| E[Create for current milestone and merchant]
  C --> F[Wait for payment evidence]
  E --> F
  F -->|Client reports or display expires| D
  F -->|Verified credit or authorised manual match| G{Matches one due amount?}
  D --> G
  G -->|Yes| H[One receipt and journal update]
  G -->|Order unclear or extra money| I[Hold for reconciliation]
  G -->|No credit confirmed and request closed| A
  I -->|Identify first eligible posting| H
  I -->|Verified extra returned| J[Record separate return, not revenue]
  H --> K[Refresh customer and owner balance]
```

The original email link is validated for the current publication. A 30-minute document-specific browser grant supports a clean address bar. Viewing a page is not acceptance. A revised publication requires a new link and fresh confirmation. The initial email link itself remains confidential.

`POST /api/public/pay/:id/qr` checks the expected paid amount. `GET /api/public/pay/:id/status` reads recorded progress. A payer report or `POST /api/public/pay/:id/check` is not equivalent to settled funds. Only the owner’s bank reconciliation, an accepted signed merchant report at `POST /api/payments/bank`, or a verified provider outcome can add a receipt. The payment status page reads QuoteDesk state, not the payer's phone or bank application. For an unresolved Razorpay QR it also requests a rate-limited server confirmation using the merchant QR and associated captures. The same booking path serves notifications and server checks. A tie without a verifiable first capture remains in review. A refresh reads the saved QR, amount and destination without creating another request or changing the ledger. Provider refunds require independently configured support; a direct bank return action only records one already completed.

For a separate statement entry on a paid or retired direct QR, the owner submits `bank-extra`. The hold creates a `credit-review` journal event, not a payment. The Overview review filter shows the entry even on a fully paid invoice. `bank-return` records a confirmed return and a `credit-returned` event. The archive verifier rebuilds the exception states, including entries selected from tied credits, independently of billed and received totals.

## 3. Stored action to audit and recovery

1. The application attributes a supported action to a short role/device label when available. Committed changes, selected verification outcomes and processed commands carry start and finish times. For refused, authorised workspace edits the logger records “Not completed” against the committed snapshot, not the partially edited record. Ordinary views and network outages are outside this timeline.
2. Business mail is reserved with the record before delivery. A delivery result is recorded separately. An uncertain result requires reconciliation, not another invoice or duplicate send.
3. `GET /api/admin/activity` shows a filtered, paginated 30-day view. Finance, review, security and outbox histories answer different questions. Private enquiry data is never a public activity dashboard.
4. The archive worker checks due status and policy, captures a consistent business view, validates the ledger, encrypts, stores, reads back and rechecks selected destinations. The optional cleanup has a second permission gate. The verified run and audit outcome are saved together. A failed target can leave a copy but must not be counted as a verified job.
5. Operator-managed recovery is separate: restore into an isolated environment, compare totals and identities, then reconcile pending external actions before re-enabling delivery or settlement.

---
[Project home](../README.md) · [Release report](MEETING-REPORT.md) · [Next agent](AGENT-HANDOFF.md) · [Interactive map](knowledge-graph.html)
