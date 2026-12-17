# Deployment architecture and operational gates

**Local state only.** No hosting, provider, scheduler or merchant account was changed. Run the [production checklist](production-checklist.md) before any pilot. Use the [operator notes](INTEGRATIONS.md) for conditional settings. Never commit operator credentials, customer data, decrypted exports or runtime logs.

```mermaid
flowchart TD
  U[Phone or desktop] -->|HTTPS| E[Canonical origin]
  E --> C[Cacheable public assets only]
  E --> N[Node web process or serverless handler]
  N --> R{Shared backend for this environment}
  R --> P[Supabase private schema via RPC]
  R --> K[Upstash Redis REST]
  N --> M[Approved mail and identity providers]
  N -.->|Optional typed service and unit| O[OpenRouter search]
  B[Merchant adapter or supported provider] -->|Verified event| N
  J[Owner-approved job runner] --> W[Archive worker]
  W --> R
  W --> D[Encrypted copies in private storage]
  W -.->|Optional ciphertext and read-back| A[Named remote via rclone]
  R --> F[Operator-managed full backup]
  F --> V[Isolated restoration drill]
```

## Hosting choices

| Environment | Process and persistence | Constraint |
| --- | --- | --- |
| Development | One Node process and disposable file data or isolated tests. | Do not share a file store across instances or run a writer while its offline archive job is running. |
| Railway-style service | Persistent Node service, public static cache headers, explicit HTTPS origin and shared backend. | Persistent volumes and private worker scheduling are separate operating choices. Use a plan suitable for the business. |
| Vercel-style service | Serverless entry and static assets, canonical public origin, external shared store. | Local filesystem is not durable. Do not rely on timers inside a web request for the backup job. |
| Supabase | Reviewed schema, private tables and server-only privileged RPC. | Requires explicit `QD_STORAGE=supabase`; a changed namespace does not migrate records. |
| Redis | Existing REST adapter with atomic lease, revision, counters and TTL state. | The database-copy target is different from Redis. Use an approved folder or a named remote on a trusted worker, plus a separate managed backup. |

## Cutover plan, only after authorisation

1. **Isolate.** Choose one business and separate development, staging and production stores, origin, sender, identity configuration and merchant mode. Keep the same intended settings across instances. Ensure private responses are not cached or logged with confidential link parameters.
2. **Prove recoverability.** With no live integrations enabled in the restore destination, recover a managed snapshot. Compare identities, journal, counters, rate card, outstanding balances, suppression and pending work. A business export alone is not a full restore.
3. **Validate on staging.** Test normal Google/optional Auth0 flows, mail receipt, enrollment and reset, mobile return from a UPI app, staff scopes, two sessions, one live QR reference, terminal payment state, duplicate returns and verified backup retrieval. Confirm operational alerts and ownership. Observe request size, lease duration, email latency and plan limits.
4. **Approve rollout.** Choose the exact release snapshot including reviewed untracked sources, record the storage revision and take a backup. Start optional integrations conservatively. Confirm new and older documents render correctly. No automatic replacement of an existing catalogue or environment is implied.
5. **Rollback.** Pause new financial writes where needed, preserve current evidence and reconcile provider actions first. Stop optional workers and delivery jobs. Do not replay payments, restore stale data over newer receipts or assume an older build can read a newer schema. Restore separately, compare and obtain owner approval before cutover.

## Operations to monitor

| Signal | Response |
| --- | --- |
| Unknown bank status, extra credit, or user-reported debit | Stop additional collection for that request; reconcile with merchant evidence. Never repeat an uncertain refund. |
| Confirmed scope nearing its deadline | Owner reviews final scope, issues or sends a revised estimate. |
| Undelivered document | Check outbox/provider and use the original delivery identity. Avoid duplicate invoice creation. |
| Archive overdue, read-back error or cloud file missing | Keep the previous good copy. Disable cleanup, inspect the operator job and prove retrieval before resuming. |
| Store size or slow serialised saves | Measure payload and contention; review retention and workload. Do not silently drop financial history. |

The application does not automatically provision the monitoring, external job runner, provider contracts or managed database snapshots described above.

---
[Project home](../README.md) · [Release report](MEETING-REPORT.md) · [Next agent](AGENT-HANDOFF.md) · [Interactive map](knowledge-graph.html)
