# Tasks replacement Phase 5: independent review and employee synchronization

Base: merged main `85ee01e09bc317a88fac8c0888bc896db868b7c3`, after page consolidation in PR #356.

## Purpose and rollout boundary

The consolidated Tasks pages could inspect submitted work but could not record a reviewer decision. This increment adds the independent human review loop to those existing pages, including per-item exception decisions, feedback, rework, immutable history and automatic employee updates.

Human acceptance records whether the employee's work was accepted. It does not create a marketplace observation, resolve a Buy Box incident or certify recovery. Phase 6 still owns durable provider verification, retry/cancellation and manager escalation. Production activation and real-provider acceptance remain Phase 7 gates.

Apply additive migration `119_tasks_replacement_review.js` after migrations 115 through 118. The existing foundation and execution gates remain prerequisites. The new `PEMS_REPLACEMENT_REVIEW_ENABLED` flag defaults to false and is hard-disabled in production through the existing execution gate. No schedule, provider capture, production feature flag or marketplace write is activated by this change.

## Canonical review behavior

The assigned reviewer needs current `tasks_view` and `tasks_approve` capabilities, an active account and role, and access to every seller and marketplace included in the task. A reviewer cannot review their own work, including when they have an administrator role. Lists, summaries, detail, history, evidence, decisions and event reads all use current authorization. A supervisor relationship alone grants no access.

Review commands carry an idempotency request ID, expected task revision, exact submission ID and submission revision. The service locks and checks the canonical task before accepting a command. Concurrent commands cannot both commit against the same revision. A retry with the same request and body returns the original receipt, subject to current access; a different body cannot reuse that request ID.

| Command | Result |
| --- | --- |
| `BEGIN_REVIEW` | Moves a submitted task to `UNDER_REVIEW`. |
| `ACCEPT_ITEM` | Accepts the employee work recorded for one sealed Buy Box exception item. It does not claim recovery. |
| `RETURN_ITEM` | Records item-specific correction feedback. Feedback is required. |
| `APPROVE` | Accepts the submission after all applicable exception items have been explicitly accepted. |
| `REWORK` | Returns the submission with required correction feedback. |
| `REJECT` | Records rejection with required feedback; the employee can prepare corrected work. |
| Employee `START_REWORK` | Reopens a returned or rejected task for correction, retaining earlier submissions and review history. |

Reviewable exception items are the affected or unknown items in the sealed submission. A later provider observation cannot silently change the work being reviewed. Item decisions are append-only and tied to that submission. A returned or undecided exception blocks whole-submission approval. Healthy and explicitly excluded submission items do not require an exception decision.

Rework resets completion and current evidence epochs, retaining typed values as editable drafts. Previous evidence and sealed submissions remain historical records. Corrected work must pass completion, evidence and Buy Box action requirements again before resubmission. The new submission has its own immutable revision. A decision referencing the earlier submission cannot mutate the new one.

## Persistence and notifications

The implementation extends the existing `PemsTaskReviews` and canonical task record. It adds submission, task revision and optional item references with integrity guards and unique final-decision/request indexes. Review history is immutable. No existing task, evidence or review record is deleted or converted into a second writable lifecycle.

The review row, task projection, audit record, idempotency receipt and recipient invalidations commit in one SQL transaction. `PemsReplacementOutbox` stores only the event type, recipient, task ID and revision. It contains no feedback, title, evidence content or provider payload. Event feeds revalidate current assignment and the complete portfolio before returning even those identifiers.

The frontend uses bounded five-second event polling while visible, canonical reconciliation on reconnect/focus and a thirty-second fallback. Each workspace owns its cursor in memory. An initial or reset cursor requests a canonical refresh. A committed decision is displayed without a page reload after the next successful poll; this is not a promise of instantaneous delivery when the client is offline.

Background updates preserve draft input and uncertain command identities. A stale reviewer must load the current submission before creating a new decision. A lost mutation response exposes a retry of the exact original command. An observed authorization failure clears private workspace data and invalidates pending reads so a delayed response cannot restore it.

## HTTP contract

All responses are authenticated and private with `Cache-Control: private, no-store`.

| Endpoint | Purpose |
| --- | --- |
| `POST /api/pems/replacement/oversight/tasks/:taskId/decisions` | Submit a guarded human review command. |
| `GET /api/pems/replacement/oversight/tasks/:taskId/review-history?mode=reviews&page=1&limit=50` | Read current-scope, paginated immutable decision history. |
| `GET /api/pems/replacement/employee/tasks/:taskId/review-history?page=1&limit=50` | Read the assigned employee's decision history. |
| `GET /api/pems/replacement/oversight/events?mode=reviews&cursor=...&limit=100` | Read scoped review invalidations. |
| `GET /api/pems/replacement/employee/events?cursor=...&limit=100` | Read scoped employee invalidations. |

Event cursors are decimal strings to preserve SQL bigint precision. Feed pages are bounded. The browser refetches the canonical task and queue rather than treating an event as a business result. Detail responses expose review availability, decision capabilities, exception counts and the initial history page; longer history remains paginated.

## Visual implementation

The supplied dashboard reference informs the existing Tasks module: a neutral background, white cards, restrained borders and shadows, dark typography, compact summary cards, pale table headers and clearer spacing. The module theme is scoped and includes review drawers rendered outside the page container. Mobile actions wrap and the detail workspace remains usable without widening the page.

The design uses actual task counts and review states. It adds no decorative business chart, invented trend or recovery percentage. The five existing Tasks destinations and historical URL handling remain intact.

## Verification

`.github/workflows/tasks-replacement-phase5.yml` runs native review/authorization contracts, authenticated route tests, the real disposable SQL Server integration suite, frontend API/registry/planner tests, a production frontend build and review/employee Playwright cases in the real application shell. Browser fixtures use synthetic authenticated data. Screenshots are retained as a CI artifact for visual review.

Required cases include concurrent decisions, immutable receipt replay, feedback validation, forged item/submission IDs, self-review, current whole-portfolio scope, rollback of decision plus event, rework and superseded submissions, missed-event/reconnect reconciliation and clearing private state after revocation. Existing consolidation, Tasks, OOS, Sellers and dashboard workflows remain regression gates.

CI results and inspected screenshot evidence belong in the PR verification section. Passing fixture tests does not establish a live provider's observation timestamp, merchant mapping, quota behavior or authenticated staging readiness.
