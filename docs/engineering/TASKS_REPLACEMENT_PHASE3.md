# Tasks replacement Phase 3: employee workspace and guarded staging execution

## Scope and release state

Phase 3 is a single main-target implementation PR after the Phase 2 promotion #353. It uses the existing PEMS task, phase, activity and evidence records, not a second task lifecycle. No production activation, provider calls, live schedules, Buy Box outcome claims, approval, or rework decisions are enabled.

The existing foundation gate requires the four earlier flags and NODE_ENV other than production. The additional PEMS_REPLACEMENT_EXECUTION_ENABLED=true flag is required for manual release and every mutation. Use isolated staging/disposable data only, not production data. The server hard-denies production even if all flags are set.

## Implemented

- Employee-only current authorization and complete explicit active portfolio checks inside serializable SQL transactions. Scoped paginated My Day queue and immutable template view, with guided and standard layouts.
- Staging-only explicit manual release of a published version, idempotent occurrence identity; accept and start; typed save and complete as distinct commands; conditional skip/wait and transitive reopening; server progress and phase reconciliation.
- Migration 117: transaction-local task-specific write grants, replacement child integrity fences, immutable submission/command receipts, private bounded binary evidence storage. Legacy template and existing OOS rows are unchanged. The existing task identity and version pin remain immutable. Only the new service can perform the allowed Phase 3 state transitions via the guarded transaction.
- Save/reopen increments evidence epoch, making prior evidence historical rather than silently reusing it. File evidence is limited to matching PDF, PNG or JPEG, 512 KiB each, five current files per activity and 100 historical files per task. Private authenticated attachment downloads; no public/static URL, no inline rendering. Signature validation is not full file scanning.
- Submission seals the current completed outputs, evidence IDs/hashes and progress, with independent reviewer authorization rechecked. Request receipts permit safe replay; stale task/activity revisions and reused request IDs with different input are rejected.
- Studio conditional field configuration and manual staging release UI; employee forms, save/complete/reopen/upload/download/submit, conflict and uncertain-request retry handling.
- Common legacy task list/detail, My Day, bulk transition/review and task-view paths exclude replacement records. Database write fences protect canonical replacement instances and child tables. Native tests, disposable real SQL integration and frontend production build CI are included.

## Verification and limits

Apply 115 and 116 before 117. All exact-head CI and authenticated isolated staging browser tests must pass before claiming Phase 3 exit. Verify SQL migration repeatability, concurrent requests, rollback, revocation, and legacy/OOS regressions. A comprehensive legacy dashboard/aggregation/export/OOS route read-path audit, file malware scanning and authenticated browser visual testing remain rollout gates. The new workspace is not a production-ready review center; Phase 5 will add scoped reviewer decisions and rework. No provider or marketplace outcome verification until later phases. Do not activate production replacement or recurring tasks.

The initial Phase 3 read-only increment is included in this PR; its draft-state-only design is superseded by the explicitly gated staging execution implementation. The employee-facing progress reports execution only, not Buy Box recovery.
