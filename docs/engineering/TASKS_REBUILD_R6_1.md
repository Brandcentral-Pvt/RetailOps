# R6.1: Legacy OOS continuity and authorization

## Why this follow-up exists

Merged PR #369 contained the pure R6 source policy, 14 source-policy tests, a planning document and workflow CI. It explicitly did **not** implement the executable DLY-004 task workflow. The merge did not make the R6 canonical task profile production-ready. This PR is a real, safe integration increment, not a retrospective claim that R6 is complete.

## Implemented contract

- New private read-only `GET /api/pems/r6/oos/status` and `GET /api/pems/r6/oos/tasks/:taskId/continuity`.
- Existing assigned OOS task identity is resolved by `OOS-RECON-001` or canonical `OOS_REPLENISHMENT`, never a task title or display name.
- The request actor and entire seller portfolio are rechecked against current database permissions, marketplace and seller grants before any task-bound OOS data is read. Partial revocation rejects the whole view.
- Only legacy bindings whose task, seller, channel and optional source-run TaskInstanceId match may expose a run or its observations. Invalid bindings surface as unresolved issues, never fallback to another seller's report.
- The continuity view reads existing run IDs, run status, source observation timestamp availability and current open OOS incidents for exactly bound seller/channel scopes. It preserves historical identifiers, unchanged.
- The existing OOS task view conditionally offers a **Continuity audit** tab, without adding a new top-level Tasks destination, changing the normal legacy workflow or creating extra incidents.
- The source coverage panel deliberately exposes unknown observation time instead of claiming a recent received report proves fresh stock.
- The panel shows vendor replenishment ETAs and existing follow-up ownership as historical records, never recovery certifications.
- The existing OOS writer, resync job path, reviewer approval rules, migrations and tables are untouched.
- Safe off-by-default flag `TASKS_R6_LEGACY_BRIDGE_ENABLED=false`.

## Accepted limitations and pending R6 release gates

This read-only compatibility path is **not** a replacement task lifecycle. It does not create or publish an R6 template, assign an occurrence, edit stock, send seller messages, verify replenishment, schedule follow-ups, or retire legacy OOS. Those operations need canonical R6 persistence, current grants, typed activities, review and a trusted stock source. None should be inferred from the old OOS stage labels.

Remaining R6 delivery: additive versioned OOS policy and SQL guards preserving R4/R5; exact seller/case binding or a recorded unresolved import; typed employee replenishment commitments and independent review; secure durable proof verification; retry/deadline/escalation; manager/employee responsive workspaces; disposable SQL and browser contract tests; historical reconciliation, scale tests and approved cutover.

## QA

The PR's CI includes R6 policy and scope unit tests, existing OOS policy/resync regression and a complete production Vite build. CI success is not evidence of certified live inventory recovery. The feature remains off unless the authorized operators review seller scoping and task binding behavior in staging.
