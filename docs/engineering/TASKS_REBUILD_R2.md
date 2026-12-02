# Tasks rebuild R2: canonical contracts and additive core

Date: 2 December 2026.

R2 implements the second backend phase of the [approved master plan](TASKS_REBUILD_MASTER_PLAN.md), after R1 runtime controls. It extends existing PEMS template, version, task and portfolio identities. It does not introduce a separate task lifecycle.

## Delivered boundary

The core provides the following staging primitives behind `TASKS_CANONICAL_CORE_ENABLED=true`. `NODE_ENV=production` always disables them, regardless of that flag. The example configuration leaves the flag false.

| Contract | R2 behavior |
| --- | --- |
| Profile registry | Fourteen immutable profiles, thirteen source task codes and all ninety-two workbook row references. The two `DLY-0012` reports use distinct explicit variants. |
| Template versions | Inactive canonical drafts over `PemsTaskTemplates` and `PemsTaskTemplateVersions`, stable profile bindings, definition/policy hashes and source provenance. Editing requires a revision and request identity. Creating another draft on a bound template retains its identity and increments the version number. |
| Source aliases | Explicit namespace, source code, report variant, target profile, actor and reason. Aliases cannot be rebound or inferred from title/order. An inactive existing replacement template can be adopted with an audited crosswalk. Arbitrary legacy/OOS templates cannot be adopted through this endpoint. |
| Policy | Assignment, schedule, deadlines, sources, evidence, completion, review and escalation are typed data. Missing values remain null. P1 through P4 are preserved. Readiness reports missing fields. |
| Business items | Nine typed item kinds with seller, marketplace, source account and exact business identity. Identity is immutable; bounded attributes change under a revision. |
| Occurrence identity | Immutable identity independent of template version. Reserved, missed, deferred and exact historical linked outcomes are supported. No task is created and no scheduler cursor is advanced. |
| Handoffs | Internal recipient or external reference, an internal accountable owner, requested action, next action, due instant, reason, revision and append-only events. |

Every registered profile reports `publicationReady=false` and `executionReady=false`. Migration121 also blocks canonical publication, legacy activation of bound templates, old-format version creation under a binding, and new task admission from any bound template. Existing published definition bytes and existing task lifecycle records remain unchanged.

R3 owns the fresh Studio and draft workbook import. R4 owns scheduling, employee execution and handoff UI. Profile-specific source verification and executable workflows remain in their assigned later phases. An opaque source account identifier in an R2 item is an identity qualifier, not proof of a connected account or a successful provider operation.

## Source and identity rules

The registry is derived from `BC_Daily_Ops_14_Master(Trainer).xlsx`, sheet `Daily Operations Master`, SHA-256 `fbf1dd7f5e74fc07c158912da1dfde91325eaf0ce7e4031d675bcd2ff441a444`. The [source register](TASKS_REBUILD_SOURCE_REGISTER.json) remains the source-fidelity record.

`DLY-0012` requires `ADS_WALLET_REPORT` or `GMS_DAILY_REPORT`. Neither title matching nor `DLY-0012-1`/`DLY-0012-2` ordering chooses a variant. Historical names need a persisted alias command. Canonical workbook codes cannot be redirected to another profile by changing their namespace.

The canonical template identifier remains `PemsTaskTemplates.Id`. A template has one immutable profile binding. A version retains its canonical envelope, schema version, profile, priority, complete policy JSON/hash and optional source provenance. Reads verify the persisted envelope and companion metadata. A draft never inherits the old template creator's default 48-hour SLA, 24-hour TAT, brand-manager owner or zero target: the new insert explicitly stores null for those unresolved fields.

Business item identity includes kind, seller, marketplace, source account and the kind-specific identity object. Catalog identifiers are resolved against the exact current seller and ASIN. Parent catalog references must belong to the same seller. Attachments refer to existing evidence owned by the same task with matching content hash and supplied file metadata. Item creation is limited to the task profile's supported kinds.

Source account IDs, occurrence keys and group keys retain Unicode and exact case. Occurrence identity is `(TemplateId, ProfileKey, OccurrenceKey, GroupKey)`. Version and scheduled instant are excluded from that key. A second version cannot create another occurrence for the same business identity. A changed scheduled instant or disposition conflicts instead of rewriting history. A reused identity returns the originally pinned version.

The pre-existing task occurrence index remains intact. R2 adds an identity ledger; it does not expand the old task-admission routine into a general scheduler. A RESERVED entry is an immutable staging reservation in this phase. Later admission/finalization requires its own reviewed migration and command design.

## Current authority and transaction behavior

`currentAccess.js` extracts the existing foundation's current-user resolver and portfolio checks without changing its public authorization semantics. Current active user/role, effective capabilities, password/setup state, seller assignments and marketplace scope are resolved inside the transaction. Cached token claims do not grant service access.

Administrative metadata operations require a current global `tasks_manage` user. Task item writes require the current assignee with `tasks_view` and `tasks_execute`. Task readers retain existing assignee, assigned reviewer and global-manager rules. The complete pinned portfolio must remain authorized; losing one seller or marketplace denies the aggregate, including paginated reads and receipt replays.

Each mutation requires `requestId` and `expectedRevision`. A receipt is scoped to operation and resource, and binds the current actor and normalized payload hash. Reusing the request ID with a different actor or body conflicts. Current authority and durable controls are checked before returning a receipt. Receipts return the original committed result even if the aggregate has subsequently advanced.

Commands use serializable SQL transactions with bounded deadlock retry. Draft/item/handoff changes, core audit records, handoff events where applicable, parent task revision, existing minimal invalidation outbox and command receipt commit together. A failure in receipt persistence rolls all of them back. Child writes require the existing transaction-owned replacement task grant; there is no bypass for older direct writers. Parent task status is not changed by these commands.

The child revision is the command's expected revision. Each successful child mutation also increments `PemsTaskInstances.ReplacementRevision`, returned as `taskRevision`. Newly created drafts, business items and handoffs start at revision zero. Submitted or terminal tasks cannot receive new child mutations.

No core command performs a provider call, sends a message, uploads a file to a provider, or holds a database transaction across an external operation. Existing invalidations remain task/assignee/reviewer signals. R2 does not activate handoff recipient notifications or claim new UI synchronization.

## Handoff accountability

| Current state | Allowed next states |
| --- | --- |
| REQUESTED | ACCEPTED, RETURNED, CANCELLED |
| ACCEPTED | RETURNED, COMPLETED, CANCELLED |
| RETURNED | REQUESTED, CANCELLED |
| COMPLETED or CANCELLED | None |

Only the exact current internal recipient can accept, return or complete an internal handoff, with current execution capability and access to the whole task portfolio. Acceptance transfers accountability to that recipient. A return transfers it to the original requester after checking that requester is currently eligible. Return and resubmission require a next action and explicit due instant. Completion requires a nonempty recorded result. Return and cancellation require a reason.

The requester, current owner or an authorized global manager may cancel or resubmit within those transition rules. Cancellation remains possible after the former owner loses access, because it closes work without assigning new work. The cancelling actor still needs current authority and complete portfolio access.

An external recipient has no login authority. The accountable internal owner manually records the external handoff's state and result. The reference does not send anything or prove external completion. Handoff participants can read their own handoff rows after current scope checks; that does not grant them unrestricted access to unrelated task items.

## Additive migration and operational controls

Migration `121_tasks_canonical_contracts.js` requires migrations115 through120. It uses a transaction-owned migration lock and seeds only fixed profile metadata. It creates:

* `PemsTaskProfiles`
* `PemsTaskTemplateProfiles`
* `PemsTaskSourceAliases`
* `PemsTaskOccurrenceIdentities`
* `PemsTaskBusinessItems`
* `PemsTaskHandoffs`
* `PemsTaskHandoffEvents`
* `PemsTaskCoreCommandReceipts`
* `PemsTaskCoreAudit`

The migration adds nullable canonical discriminator/policy/provenance fields to existing versions. Old versions retain null discriminators. Foreign keys bind item portfolios, handoffs to exact task/items, aliases to exact template/profiles, and occurrences to exact historical template/version/task/time. Triggers preserve immutable identity, next revisions, valid handoff transitions and append-only audit/event/receipt history.

| R1 mode | R2 effect |
| --- | --- |
| OPEN | Authorized core draft, item, handoff and occurrence commands are permitted in enabled nonproduction environments. |
| DRAINING | New RESERVED/LINKED occurrence records are denied. Existing work and explicit MISSED/DEFERRED audit outcomes with reasons remain permitted. No task or schedule cursor is advanced. |
| RETIRED | All core mutations and receipt retries are denied. Authorized historical reads remain available when the core is enabled. |

Enabled core APIs require the121 migration receipt, all new tables, enabled runtime/integrity triggers with their correct parent tables, and the baseline guards used by core writes. Missing or disabled required storage fails with `TASKS_CORE_SCHEMA_UNAVAILABLE`. The old worker startup still requires the R1 prerequisites; absent121 does not itself stop existing R1 workers. If new tables are present, their runtime guards join the startup inventory.

Migration replay retains reference identity, data, receipts and the current durable R1 mode/epoch. No production mode transition is included. Rollback of feature exposure is setting the core flag false; do not drop the additive tables or remove historical migration records.

## API surface

All routes mount below `/api/pems/core`. Responses use private, no-store cache headers. Actor identity comes exclusively from authentication. Unknown query/body properties and path-owned identity overrides are rejected; database errors are sanitized.

| Route | Purpose |
| --- | --- |
| GET `/status`, `/profiles` | Current administrator status and immutable profile metadata |
| POST `/validate` | Draft contract validation and unresolved policy readiness |
| GET `/versions`, `/templates/:templateId/versions/:versionId` | Bounded canonical version list and verified detail |
| POST `/drafts` | Create an inactive template/draft or another draft on an existing canonical binding |
| PUT `/templates/:templateId/versions/:versionId` | Revisioned draft edit |
| POST `/templates/:templateId/aliases`; GET `/aliases/resolve` | Audited immutable crosswalk and exact lookup |
| POST `/occurrences` | Record an immutable occurrence outcome without admission |
| GET/POST `/tasks/:taskId/items`; PUT `/tasks/:taskId/items/:itemId` | Scoped typed items |
| GET/POST `/tasks/:taskId/handoffs` | Scoped handoff list and request |
| POST `/handoffs/:handoffId/transitions` | Authorized revisioned handoff transition |

There is no canonical publish, release, provider-action or production activation endpoint in R2. Older Studio lists exclude canonical envelopes and older mutation routes reject bound templates. Historical reads and execution of existing tasks retain their established behavior.

## Verification and limits

Local validation passed148 native tests covering R1 controls/startup, shared OOS boundaries, replacement workflows and the21 new R2 contract/compatibility cases. The existing backend regression set passed224 tests across18 suites. The new HTTP route suite passed24 tests.

The dedicated `Tasks Rebuild R2` workflow runs the contract/compatibility and route suites on Node22, plus real SQL Server2022 tests through the actual `mssql` driver. The SQL harness builds disposable existing PEMS fixtures, runs115 through121, replays121, and checks concurrency, current effective scope and revocation before receipts, immutable mappings, Unicode identities, handoff ownership, direct SQL guards, whole-transaction rollback, and durable OPEN/DRAINING/RETIRED behavior. The PR's workflow result is the evidence for those SQL cases; a local skipped SQL suite is not evidence of database success.

This phase does not certify production migrations, live provider credentials, workbook import UI, scheduler behavior, any new executable workflow profile, or operational cutover. Those remain explicit gates in the [acceptance plan](TASKS_REBUILD_ACCEPTANCE_AND_ROLLOUT.md).
