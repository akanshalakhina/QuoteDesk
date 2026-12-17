# Data model and ERD · physical versus logical

The same business state is represented by a workspace snapshot in all adapters. An invoice is part of a quote, **not** a second relational sales table. Distinguish invoice value, the unpaid balance, actual receipts and non-revenue exception rows. These diagrams describe the current model, not a proposed database migration.

## Physical PostgreSQL layout

```mermaid
erDiagram
  WORKSPACE ||--o{ EXPIRING : "scope (logical)"
  WORKSPACE ||--o{ ARCHIVES : "scope (logical)"
  WORKSPACE {
    text scope PK
    text records
    text card
    bigint revision
    uuid lease
    timestamptz lease_until
  }
  EXPIRING {
    text scope PK
    text label PK
    jsonb payload
    timestamptz until_at
  }
  ARCHIVES {
    text scope PK
    uuid id PK
    timestamptz created_at
    text ciphertext
  }
```

The three tables live in `qd_private`. The shared `scope` is a logical partition, not an asserted SQL foreign key. `records` and `card` hold serialized application state. The server calls `public.quotedesk_store` for store operations. Client browsers do not receive the privileged database credential. Expiration is indexed by scope and time. The archive relation retains a bounded list of encrypted business copies; it is not the operational workspace replica.

The file adapter has a records document and a rate-card document. Redis uses namespaced workspace, rate card, lease and revision keys alongside time-limited entries. An expiring verification or login record is not a business deletion. Switching adapters or scope names never migrates any of these records automatically.

## Logical business structure

```mermaid
erDiagram
  WORKSPACE ||--|| SETTINGS : configures
  WORKSPACE ||--|| RATE_CARD : prices
  RATE_CARD ||--o{ SERVICE : lists
  SETTINGS ||--o| OWNER_PROFILE : planning
  OWNER_PROFILE ||--o{ PRICE_REFERENCE : observes
  SETTINGS ||--o{ STAFF_GRANT : allows
  STAFF_GRANT o|--o{ QUOTE : submits
  WORKSPACE ||--o{ QUOTE : contains
  QUOTE ||--o{ LINE : prices
  QUOTE ||--o{ REVISION : supersedes
  QUOTE ||--o| INVOICE : issues
  INVOICE ||--o{ QR_REQUEST : requests
  INVOICE ||--o{ PAYMENT : receives
  QR_REQUEST o|--o{ PAYMENT : identifies
  QR_REQUEST ||--o{ EXTRA_CREDIT : holds
  QUOTE ||--o{ TIMELINE_EVENT : explains
  WORKSPACE ||--o{ JOURNAL_ROW : reconciles
  WORKSPACE ||--o{ ACTIVITY : attributes
  WORKSPACE ||--o{ MAIL_JOB : queues
```

The QR association allows historical/imported data; current settlement logic recognises at most one ordinary matching receipt per QR. A cash payment need not have a QR. A previously approved staff identity can be removed without rewriting financial history.

| Owner | Key attributes and meaning |
| --- | --- |
| Workspace | Counters, settings, quotes, cache, AI allowance, sessions, admin, security notes, activity, outbox, suppression, receipts, journal, last archive verification. Older records are normalized on load. |
| Private owner profile | Sector, goal, focus, prior billings, prior expenses, write-offs, forward cost, target margin, dated references. Kept separate from customer-facing company information. |
| Staff profile | Stable grant identifier, approved address, visibility (`own` or `workspace`), `canDraft` and `canSeeInvoices`. Not derived from a customer email string. |
| Catalogue item | Stable service ID, category, unit, keywords, effort, optional fixed base, scope and review limits. Standard rates and overhead policy are versioned by the amounts stored on a quote. |
| Quote | `id`, `number`, optional `accountKey` or `staffId`, client, status, creation time, source, structured brief, extraction, pricing lines, adjustment, terms and events. Publication and delivery are distinct from approval. |
| Working estimate | `provisional.revision`, confirmation time, approving party, approved total, due time and finalisation time; `versions` stores superseded lines and totals. It is not a tax document until issued. |
| Issued invoice | `invoiceNumber`, `acceptedAt`, agreed total, milestones, `paidAmount`, `payments`, `payRequests` and `duplicateCharges` on the quote. Numbers are never reused by copying a quote. |
| Payment request | Request ID, merchant reference, gateway, optional provider ID, direct destination captured at creation, amount, previous paid balance, state, creation, expiry, payment and closure timestamps. |
| Receipt | ID, request link if any, amount, mode, bank reference or provider ID, actor, dates and confirmation identity. A report alone is not a receipt. |
| Additional credit | Request ID, payment identity, bank reference when applicable, amount, reason, ordering flag, review/return result and confirmed return reference where applicable. Not an extra sale. |
| Journal | Sequence, event, quote ID, invoice number, amount, actor, optional payment ID, timestamp and previous/current hash. Consistency checks are not a separately hosted immutable log. |
| Activity | Operation, short actor and session label where available, optional record number, start, finish, masked network and outcome. Searchable rolling 30 days. No raw passwords, Wi-Fi name or document URL. |
| Archive run | Verification time, target, digest, count of eligible drafts removed and reconciliation manifest. Not a promise of remote folder sync. |

## Retention and export

- Recent activity is filtered to 30 days and pruned on saves. Security notes are distinct: up to 300 over 90 days. Neither replaces the financial journal. The UI is not a complete history of every read, click or aborted request.
- Mail, deduplication receipts and short-lived sessions have independent expiry. Never rely on a temporary event receipt to preserve ledger uniqueness.
- The encrypted business export includes customer and financial information, private owner planning details, rate card, versions and journal. It deliberately omits operational credentials, session state, portal bindings, customer access links, QR images and pending outbound jobs. Protect the export. Keep independent managed recovery for the full application.
- There is no 30-day deletion of invoices, settled payments or issued documents. Scheduled removal applies only to a narrow class of discarded drafts after explicit approval and verification. See [integration policy](INTEGRATIONS.md).

---
[Project home](../README.md) · [Release report](MEETING-REPORT.md) · [Next agent](AGENT-HANDOFF.md) · [Interactive map](knowledge-graph.html)
