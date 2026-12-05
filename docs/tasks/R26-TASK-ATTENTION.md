# R26: Task SLA, reminders and private attention inbox

Canonical assignments, reassignment, submission, returned work, approval and cancellation produce metadata-only attention events in the same SQL transaction as the existing lifecycle. No legacy notification producer or queue is restarted. System-first verification is explicitly separate from human work acceptance.

The 30-minute reminder and overdue threshold use the saved absolute task due date. Escalation uses the published template's saved delay, in elapsed minutes from the later of the deadline or current work/review episode start. This is an overall task deadline, not an independently contracted reviewer SLA. A late submission or rework does not instantly exhaust the newly responsible person's grace. Ordinary activity saves and file uploads do not create a new reminder episode. Reassignment, a changed deadline or transition between execution/review does. Completed/cancelled work is not alerted as overdue.

The primary worker uses a database transaction application lock, bounded batches and immutable event identities. Escalation targets the pinned reviewer only while the current direct-supervisor relation exists, plus a distinct explicit saved escalation owner if currently authorized for global task management. Obsolete reviewers are not silently replaced. A fallback queue label is not a real delivery destination; management must repair mappings. No external email, WhatsApp, browser push or unsupported queue delivery is claimed.

## Privacy
Alerts are account-local, separate from the legacy global notification feed. Server rechecks current active account, role grants, full seller portfolio, assignee or current supervisor, positive team membership and source permissions. Old assignments and superseded SLA episodes are hidden. Revoked scope hides alerts and prevents acknowledgement. Supervisors receive only minimal escalation metadata for unsubmitted work, not notes, evidence or expanded task-detail privileges. Acknowledgement is idempotent and does not alter task status.

## Deployment
Migration 145 registers existing open work without fabricating historical lifecycle notifications; initial escalation grace starts at migration for that work. Enable the primary worker using TASKS_R26_ATTENTION_ENABLED=true after validation. Disable the flag to suspend inbox and worker without deleting records. A retired task runtime stops new timing alerts. No changes to live seller mappings, deadlines, assignments or provider credentials. R21 certification includes the new migration, guards, indexes and flag.

CI must validate policy, route inventory, real SQL integration and browser acceptance. Independently verify the deployed primary worker, actual organization mappings, revoked access and UI. CI does not certify live delivery.

R26 also addresses the inherited R23 create-task retry accessibility regression observed on the merged R25 revision. The retry button has an explicit accessible name, and acceptance asserts that the actual 503 response preserves the identical request payload before retry. The test is not waived.

## R26.1 migration recovery
The original migration 145 declared a two-column revision invariant as an inline column CHECK. SQL Server rejects that definition during CREATE TABLE. The corrected pending migration declares a named table-level CHECK, validates its trusted/enabled state and preserves the recipient foreign key. The startup runner stops on a failed migration; do not skip 145 or manually insert its receipt. The migration is transactional and can be rerun after the failed transaction rolls back. The integration fixture runs every migration twice and checks trusted constraints, invalid revision rejection and cross-recipient acknowledgement rejection. If an environment has already recorded a manually altered 145 receipt, inspect the installed schema and reconcile it before enabling the worker. No production data or feature flags are changed by this repair.
