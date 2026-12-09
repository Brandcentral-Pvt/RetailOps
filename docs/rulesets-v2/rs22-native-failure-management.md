# RS22.2 / RS22.3: Recurring seller failure management

## Operator workflow

Rulesets > Recurring workflows > Seller failure queue lists blocked seller receipts and pending retries across the native all-seller profiles. Search by seller, rule name or diagnostic; filter by workflow and outcome. Deferred outcomes have a separate filter because an existing open task or absence of OOS incidents is not necessarily a failure. Counts are receipt counts, not unique sellers or open incidents. Inspect the original occurrence and its filtered seller outcomes. Historical receipts remain immutable.

The manager endpoint rechecks current unrestricted seller access, rule/task permissions and workflow source permissions. Seller rows are limited to sellers currently in Amazon India. Performance source grants are checked against the saved policy. The original approval and historical counts are not rewritten.

## Escalations

Migration 161 creates an append-only terminal delivery ledger. New transitions to BLOCKED enqueue the exact affected seller receipt in the same transaction. The existing R18 worker processes a bounded batch after native dispatch, in separate delivery transactions. It rechecks runtime, approval, calendar, current seller scope, and the unique eligible employee/supervisor route. Only the currently eligible supervisor receives a private generic inbox message; no seller, ASIN, financial evidence or unrestricted manager link is copied into that message. If no route can be safely resolved, a manager-review outcome is recorded rather than inventing a recipient.

One notification per occurrence and supervisor is enforced by a unique filtered index and deterministic identity. Other affected seller receipts for the same supervisor are coalesced. Inbox dismissal never permits duplicate delivery. Delivery and receipt commit together; a failed notification write leaves delivery pending. Previously blocked historical receipts are not backfilled. Deferred work is not escalated automatically.

## Release

Apply migration 161 through the normal migration process and deploy matching backend and frontend code. Existing R18 scheduling flags and runtime gates still apply; no new worker process or flag is needed. No task receipt, schedule approval, retry budget, task assignment or reviewer decision is reset. Confirm the migration, escalation readiness, private inbox routing, and both native and product Rulesets regression suites before release.

The current implementation does not reopen terminal seller work, create recovery tasks, implement external notifications, or provide automatic recovery for a failed seller outside its approved admission window. Those require a separately reviewed idempotent recovery contract. Escalation outcomes and seller history are inspectable, but a comprehensive operator resolution/acknowledgement audit remains a follow-up. Full SQL Server and Playwright validation is required.
