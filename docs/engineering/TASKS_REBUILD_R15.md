# Tasks R15: staged cutover, history and retirement gate

This PR implements the final cutover mechanism. It is not a production retirement certificate. Migration 137 defaults to COMPATIBLE; forward migration 138 adds legacy Tasks and standalone Actions identity-retention guards and does not delete, close, migrate, or reschedule existing tasks. No production changes are made by merging.

## Durable modes
- COMPATIBLE: legacy work and canonical work retain existing authority and feature gates.
- PAUSED: deny new legacy PEMS/foundation/Tasks/standalone Actions admissions, legacy recurrence receipts and draft release, while allowing previously admitted work to be resolved. Canonical profile-pinned work remains governed by TasksRuntimeControl.
- ARCHIVED: legacy task and evidence mutations are denied, legacy producer/queue paths are fenced, old workflow selectors/editors are hidden from main Tasks destinations, and historical PEMS identity and evidence/review metadata are available through /tasks/archive. Objective-linked Actions remain outside the legacy standalone-task fence.

Transitions must go COMPATIBLE -> PAUSED -> ARCHIVED. Rollback is ARCHIVED -> PAUSED -> COMPATIBLE. Each changes the legacy epoch and creates immutable release evidence and audit rows. Stale job/event epochs fail closed. Old provider requests already in flight cannot be recalled; a real drain rehearsal remains mandatory.

## Deployment procedure
1. Deploy the reviewed code and migrations 137 and 138, keeping all existing feature flags unchanged. Verify all migration receipts, trigger availability, application startup, shared Actions/Objectives, OOS tracker, GMS/Ads, live sync, existing links and canonical specialist behavior.
2. Before any mode transition, obtain and restore-test a backup, confirm compatible rollback code and queue-drain procedure, record exact deployed SHA, CI results, actual scoped source acceptance, account policies, live intended-merchant Buy Box proof and authorized operator approval. Do not provide fabricated evidence references. R15 stores operator attestations; it cannot independently verify external evidence.
3. From the deployment host, run a read-only inventory:
   ```sh
   node backend/scripts/tasksR15Cutover.js inspect
   ```
   The output is an identity/status reconciliation manifest with counts and digests, runtime and legacy epochs, and representative guards. It contains no evidence content. It is not a backup or a full content integrity proof. Save it privately and compare before/after each transition.
4. Prepare a reviewed private JSON file using the inspected epoch and manifestHash. Supported keys:
   ```json
   {
     "mode": "PAUSED",
     "epoch": 0,
     "manifestHash": "<actual inspected sha256>",
     "actor": "<authorized deployment operator>",
     "reason": "<reviewed reason>",
     "evidence": {
       "revision": "<actual 40-character deployed SHA>",
       "ciRun": "<actual CI evidence reference>",
       "backupRestore": "<actual restore-tested backup reference>",
       "rollbackRehearsal": "<actual rollback rehearsal reference>",
       "operationsApproval": "<actual approval reference>",
       "scopeReconciliation": "<actual reconciliation reference>"
     }
   }
   ```
   No example values are usable acceptance evidence. After approval, execute:
   ```sh
   node backend/scripts/tasksR15Cutover.js transition /secure/path/reviewed-cutover.json
   ```
   The operator must have deployment/database authorization. There is no HTTP mutation endpoint. Manifest drift, stale epoch, missing evidence or invalid transitions refuse the change.
5. While PAUSED, reconcile every remaining legacy PEMS, Tasks and standalone Actions record. Do not delete or mark unresolved work complete to empty a queue. Migration 138 rejects direct deletion or primary-key replacement of legacy Tasks and standalone Actions while PAUSED; objective-linked Actions retain their existing behavior. Beginning a pause requires the retention triggers to be installed and enabled. Preserve existing task identities and receipts. A legacy draft must be explicitly dispositioned; release remains blocked. Resolve schedule ownership, disable obsolete producers where appropriate and drain old workers/jobs. Canonical admission remains separate.
6. Reinspect; ARCHIVED requires zero unresolved legacy task records, OPEN canonical runtime, all 14 registered profiles, enabled specialist and R14 flags, and all pause evidence plus sourceAcceptance, buyBoxLiveProof, schedulerDrain and historyAcceptance references. Reconcile history/evidence and test links with actual users and current seller access. The archive UI is PEMS metadata only; independent legacy Tasks/Actions archives and historical private attachment retrieval need explicit acceptance.
7. Verify post-transition counts/digests, actual specialist work, archived write denial, objective-linked Actions, scheduler/notification fencing and rollback rehearsal. If any discrepancy appears, stop expansion. To roll back, inspect and transition to PAUSED, then COMPATIBLE with reviewed evidence; do not drop tables, rerun old deliveries or blindly recreate tasks. Preserve epoch/audit history.

## Verification and remaining gates
Dedicated CI runs R15 contract/HTTP tests, a disposable SQL cutover fixture (direct legacy admissions, canonical and objective isolation, archive history, stale epoch and rollback), R2-R14 SQL matrix, browser archive behavior and previous specialist/browser/build regressions. The minimal R15 SQL fixture tests the cutover guards, not live provider integration or migration against production data. The R14 suite exercises prior migration replay; a production-compatible rehearsal through 138 is still necessary.

Physical deletion of legacy services, archived private file retrieval replacement and retirement of every remaining shared route/import/producer require verified dependency and history acceptance. Legacy code remains for compatibility and controlled rollback until those gates close. Canonical recurring dispatch and live Buy Box provider adapter are not certified by this PR. Do not claim the original R0-R15 acceptance matrix is closed based on a merge or a fixture. 
