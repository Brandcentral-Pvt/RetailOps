# Tasks replacement Phase 3: employee workspace, increment 1

Base: Phase 2 merge 78a505b6691eb1dba637763304c1da67c4cd9ea6. Phase 2 promotion PR #353 must land on main first. Do not create or merge a stacked PR into the earlier phase branch.

Implemented on this branch:
- Non-production, permission-gated employee-only queue and task detail. Current effective permission and the complete explicit active seller portfolio are rechecked within the serializable read transaction; revoked portfolio excludes the whole task from counts and data. No legacy task path is changed.
- My Day assigned replacement task panel with a read-only workspace drawer. It shows pinned version, required/completed/skipped/waiting progress, typed fields, evidence count, and conditional visibility.
- Pure conditional execution projection and proposed save/complete/reopen write sets. Only completed, schema-valid visible upstream output may drive a condition. A skipped parent skips its descendants; saved but incomplete output waits; invalid prior completion is flagged. Completion and evidence are checked independently of saving. Revision conflicts and foreign activity IDs fail.
- Native tests, disposable SQL read-path integration, branch CI and frontend build.

Not completed: transaction-scoped durable save/complete/reopen writes; immutable submission receipt; explicit release/admission; evidence upload and history; conditional publication; a separate legacy write-path audit; authenticated browser verification. Foundation draft-state SQL guard remains unchanged, no new migration, no production activation. The existing draft occurrence and conditional publication blocks intentionally remain in effect. This increment is not Phase 3 exit certification. Phase 4 Buy Box and Phase 5 review are out of scope.
