# R8: DLY-007 support cases and DLY-008 seller communication

## Implemented release increment

R8 follows merged PR #374, retaining the previous R4 management/handoffs, R5 Buy Box, R6 OOS, and R7 approved ASP workflows. It implements the two workbook profiles as specialized, role-aware Tasks workspaces under the existing five primary Tasks destinations:

- `/tasks/support-cases` for DLY-007
- `/tasks/seller-communications` for DLY-008

Migration 130 is additive and creates no cases, messages, replies, assignments or approved response deadlines automatically.

### Case identity and shared history

The shared support case identity is **seller ID, marketplace, provider, provider account ID and external case ID**. Two sellers can have the same number without their histories merging. A new task for an existing provider case attaches the original shared case rather than fabricating another case; a different current owner cannot be impersonated by an employee in a new assignment.

Case follow-up events are append only. They record reported external event time separately from local recording time, source type, external receipt, next action, explicit future follow-up, actor and event revision. Reopen requests and a provider-closed status keep history and use an explicit status `PROVIDER_CLOSED_UNVERIFIED`. They do not automatically resolve the linked Buy Box, OOS or ASP issue.

A separate `PemsR8IssueLinks` table connects cases or seller conversations to already existing, exact catalog items in R5/R6/R7 task portfolios. The linking employee must retain current view permission for the **entire target task seller portfolio**. Source item, task profile, marketplace and seller must agree, including at the SQL integrity boundary. No secondary stock, price or Buy Box incident is created by linking a case.

### Seller communication and response clocks

The seller inbox keys a conversation by **seller ID, marketplace, source account ID and external thread ID**. Channel types are WhatsApp, phone, email and scheduled meeting. The workbook distinguishes WhatsApp response within one to two hours, phone immediate/same day, scheduled meeting and email within twenty-four hours. These are **guidance**, not automatic production defaults. R8 publication requires an authorized manager to enter the exact numeric elapsed-minute targets for WhatsApp, phone and email. A meeting requires an explicit meeting time.

The approved elapsed UTC response deadline is pinned at intake; the first manually logged response timestamp is distinct from the request receipt, due time, follow-up, delivery confirmation and underlying business resolution. A response exactly at its deadline is on time; after the deadline is late. Recording a reply does not assert successful email/WhatsApp delivery, and a seller acknowledgment does not certify an underlying business fix.

Manual communication events include response recorded, seller acknowledgment, call summary, commitment, meeting scheduled, follow-up updated, urgency escalation and closure with a reason. Every unresolved item requires an accountable owner, next action and future follow-up. `BusinessResolved` and `DeliveryConfirmed` are **false and SQL-constrained** in this initial phase.

### Canonical task lifecycle

A reviewed canonical template must use `MANUAL` recurrence, explicit assigned users, a different independent reviewer, human work review and monitoring disposition. DLY-007 requires a reviewed `MANUAL_PORTAL` source option; DLY-008 requires explicit numeric response targets and documented sources. The source and fallback policy must match the pinned canonical template definition.

A global task manager manually admits one to twenty active sellers and selects a current capable employee and reviewer. The employee accepts, starts, documents at least one real case/conversation and submits a sealed source report. A returned report needs a fresh event after the last return before it can be resubmitted. Only the pinned independent reviewer can accept the documented work or return it with a reason. Human acceptance never closes a provider case, confirms message delivery or resolves a separate business incident.

All mutation paths use current database actors, live seller scope, transaction write grants, task runtime controls, expected revisions, idempotent request receipts, append-only audit/evidence and recipient-scoped invalidation.

### Explicit limitations and activation

```dotenv
TASKS_R8_CASES_COMMUNICATIONS_ENABLED=false
```

No live marketplace case submission, WhatsApp/phone/email sender, provider response ingestion, delivery receipt integration, remote assistance tool, external attachment upload, business holiday clock or automatically certified resolution is included. Manual source logs must retain their `MANUAL_*` label and documented external receipt. Category-specific resolution deadlines, holiday pause treatment, escalation recipient routing, payment-document RBAC and final issue evidence require separate business owner sign-off.

Do not activate without a real data sample for external case/provider-account IDs and seller channel references, authorized contact source, approved numeric SLA/clock policy, R8 SQL source and role regression, staged seller-permission checks, explicit rollback and no overlapping legacy writer cutover. Do not share sensitive customer addresses, bank documents, credentials or private contact files in test fixtures or the PR.

### Acceptance and regression checks

CI: Node policy tests for channel response boundaries and false delivery, Jest auth/role/seller scope tests, disposable SQL Server migrations 115 through 130 replayed twice, R8 case and conversation lifecycle, duplicate suppression, provider-closed but unresolved state, independent review and rework, previous R4 to R7 SQL admission regression, production Vite build and Chromium employee/reviewer/operations/mobile checks.

Do not treat merged code as certification of an external message provider. These R8 execution paths remain off until the data and operational acceptance gates are documented.
