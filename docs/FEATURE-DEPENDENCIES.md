# Feature dependencies and change review

Open the [source map](knowledge-graph.html) and search the component names below. Each row pairs a user-facing behaviour with its supporting contracts and minimum regression evidence. A source edge is not by itself an explanation of a business rule.

| Change | Connected components | Do not break | Local verification |
| --- | --- | --- | --- |
| Identity and MFA | Login, admin controls, security, admin MFA, authenticator, sessions, account providers, store | Sign-in binding, recovery, action confirmation, logout and enrolment | `test:mfa`, `test:sessions`, browser |
| Tab continuity | Workspace login, frontend session state, draft, overview, quote filters and history | Keep temporary input local to this tab; never auto-send on restore or alter the ledger on a read | Browser refresh and two-context test |
| Transactions | Journal projection, Admin → Transactions, owner review and duplicate reconciliation | Never count a return or extra deposit as another receipt; retain pre-journal invoice rows | Meeting fixtures and transaction search |
| Staff visibility | Admin → Workspace, member editor, main, authorization, security, scoped quote list, detail, stats, history and print | Personal portal records remain separate; drafts cannot trigger mail or discounts | `test:authorization`, browser |
| Business setup | Owner form, business projection, rate editor, admin settings, overview setup | No private margin, cost or price-source exposure to customers | `test:meeting`, browser |
| Keyword scope | Enquiry form, onboarding, extractor, rate card, pricing, service variants | Explicit quantities override suggestions; vague integrations require review | `test:meeting`, full suite |
| Price comparison | Business comparison, optional assistant budget, quote detail and custom lines | Like units, valid dates, separate recurring fees, explicit owner choice; no web range from generated text or one domain | `test:meeting`, browser |
| Repeat order | Overview, Quotes shortcuts, quote tools, new quote, quote detail, pricing, selection | One count per invoice; new client details; no copied receipt, link or acceptance | `test:meeting`, browser |
| Revised scope | New quote, provisional state, public document, detail, overview reminders, mail | No tax invoice on scope confirmation. Reopen retires approval; owner finalises once | `test:meeting`, `test:workflow`, browser |
| Customer document | Document access, sessions, invoice renderer, public handlers | A grant is restricted to the intended document and current publication | `test:meeting`, `test:workflow`, browser |
| Payments and returns | Payments, bank feed, ledger, invoice status, owner review list, detail, history, archive | Original destination, one credit, no automatic manual-bank refund | `test:meeting`, `test:workflow`, platform |
| Audit and deletion | Selection, quote tools, admin, operations, request store | All-or-nothing selection; keep invoices, finance and sent history | `test:meeting`, `test:operations` |
| Business archives | Archives, archive worker, ledger, shared browser backup code, database | Encrypt, read back and reconcile, including held credits and returns. Remote simulation cannot authorise pruning | `test:operations`, `test:recovery`, `test:meeting`, platform |
| Storage and delivery | Store, URLs, intake, outbox, ledger, hosted RPC | Lease and revision handling, pending deliveries, suppression, consistent totals | `test:operations`, `test:platform`, full suite |
| Documentation | Architecture generator, guide, decisions and meeting report | Source fingerprint, labelled edges and manual flow descriptions | `docs:check`, manual graph navigation |

## Maintenance rule

Run named tasks with `npm run` and the task identifier; `npm test` is the combined offline regression suite. Platform checks are additional. The graph is not a runtime trace. For any change that touches a financial event, review the quote, invoice, outgoing message, ledger, payment exception, export and recovery views together. Avoid creating a second calculation in the frontend when the server already owns it.

**Simplification in this pass:** common eligibility for individual, batch and scheduled draft removal; one working-estimate state helper; one business export projection and one encrypted codec for both browser and worker; one place for bank reconciliation and a separate projection for owner-only pricing inputs. Existing integrations remain optional. There was no blanket framework rewrite or new application package.

---
[Project home](../README.md) · [Release report](MEETING-REPORT.md) · [Next agent](AGENT-HANDOFF.md) · [Interactive map](knowledge-graph.html)
