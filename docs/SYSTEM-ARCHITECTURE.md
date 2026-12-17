# System architecture · current implementation

One Node.js service serves the workspace, browser modules, document pages and HTTP API. The framework-free browser is a projection, not the source of truth for identity, money or billing. There is no separate payments microservice or always-running AI pipeline. Use the [dependency explorer](knowledge-graph.html) for actual source connections and the [data map](DATABASE-ERD.md) for stored fields.

```mermaid
flowchart LR
  W[Owner or staff workspace] --> S[HTTP service]
  P[Customer portal or enquiry] --> S
  L[Document link] --> S
  H[Verified provider notification] --> S
  S --> G[Method, access and action policy]
  G --> Q[Quote, catalogue and review]
  Q -.->|Explicit opt-in on missing work| X[Cited price sources for owner review]
  G --> D[Document access and rendering]
  G --> I[Identity and workspace permissions]
  Q --> F[Invoice and payment ledger]
  D --> F
  F --> T[Request-scoped store]
  Q --> T
  I --> T
  T --> A{One storage adapter}
  A --> J[Development file store]
  A --> R[Upstash Redis]
  A --> B[Supabase RPC]
  T --> O[Committed mail queue]
  O --> M[Resend or development delivery]
  K[Separate scheduled worker] --> T
  K --> E[Verified encrypted archive]
  E -.->|Optional| C[Operator-configured cloud remote]
```

## Boundaries and invariants

- **Client.** The overview, catalogue and draft editor use shared widgets. An owner sees private setup and financial actions. A staff member gets a restricted data projection and optional draft submission. A public template estimate never creates an invoice. Client portal ownership follows a verified account identity, not a matching display email.
- **Entry.** Route and method select a policy before the requested operation. Browser writes, verified provider deliveries and public document links are distinct flows. Hosted origins must be configured consistently. Approval is checked on the server, including when the UI is stale.
- **Pricing.** The saved catalogue, fixed base where specified, estimated effort, complexity, schedule, discount and GST are evaluated in code. A plain-language brief can yield suggestions, questions or a held draft. Neither a model response nor a price comparison approves the document. A sent scope and terms are preserved; a changed working estimate is a revision.
- **Documents.** Customer approval of a standard quote can issue an invoice. A working estimate instead records its revision, total, confirmation and deadline. Finalisation requires owner action. An issued invoice and a receipt are different events with different identities.
- **Payment.** One unresolved request gates the next request against the due milestone. The direct UPI address is captured when generated. An attempt may be open, awaiting verification or retired. The ledger records funds only on confirmation. Extra credits and completed returns are separate from recognised receipts.
- **Persistence.** Each request works on a scoped snapshot. Writers use shared store coordination and a revision check. Business failures discard their staged changes; authorised failed edits can still leave a dated outcome in Activity. Durable sign-in outcomes are recorded independently. Financial identity and journal consistency are checked on save. Provider operations are not part of a distributed database transaction.
- **Mail.** Reserve the outgoing business payload before dispatch, reuse delivery identity on retry and persist the outcome. The outbox is not the MFA sender. Delivery acceptance, mailbox delivery and client approval are distinct. A failed or uncertain attempt is not an instruction to create another quote.
- **Continuity.** A shared export projection keeps the encrypted business copy narrower than a database dump. The optional scheduled worker runs outside the HTTP service. Full recovery still requires a managed datastore snapshot and separate operator configuration.

## Code map and limitations

The map follows literal imports, frontend assets, HTTP links, explicit data/configuration bindings and test entry points. Edges are labelled. Select a component to navigate direct callers, dependencies and possible transitive impact. It shows external package names, not package source, customer records, configuration values or literal request bodies. It is a static approximation: dynamic imports, runtime conditions, provider behaviour, indirect data ownership and business rules require a human review. Regenerate with `npm run docs:build` and verify with `npm run docs:check`.

The application is intended for a small team. Persistent workspace snapshots and serialised writes are simple but storage, response size and lock duration grow with history. Monitor these before considering higher throughput. Neither the graph nor tests certify production capacity.

---
[Project home](../README.md) · [Release report](MEETING-REPORT.md) · [Next agent](AGENT-HANDOFF.md) · [Interactive map](knowledge-graph.html)
