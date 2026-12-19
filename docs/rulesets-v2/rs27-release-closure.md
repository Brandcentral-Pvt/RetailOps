# RS27: release blocker closure

Base: main after PR #506 (651d1ba).

## Recurring R12 acceptance
The manually scoped R12 fixtures intentionally admit only seller s1. The
portfolio scheduler acceptance, however, uses real UserSellers membership and
admits both active Amazon seller accounts s1 and s2 for the same employee.
The generated lifecycle must assert the exact persisted portfolio, deny a
seller outside it, and deny the entire grouped task after one assigned seller
is revoked. The remaining capture, decisions, submission, independent review,
rework, immutable revisions, exact retry and stop-schedule checks remain intact.

## Rulesets to Tasks handoff
A reused occurrence's original task ID is visible and opens the canonical
management task detail; a current 403 must clear private content. The run
history does not create or edit any task by opening that link.

## Browser acceptance contracts after R20/R29
The PEMS foundation employee/review editor, teammate planner, replacement
Studio editor, and legacy analytics writer are no longer live application
destinations. Their older browser fixtures target removed PEMS route shapes.
The two historical CI workflow names should test supported application
behavior, without re-enabling retired write endpoints or changing any
foundation SQL, backend route, security, or native contract gates.

| Historical browser contract | Supported release gate |
| --- | --- |
| Employer/reviewer work and sealed submission | tasks-r19-clean-workspace: template-driven updates, evidence upload/download and revocation, RS24 management/Buy Box review retry and rework; tasks-rebuild-r4 and r5 |
| Independent review, uncertain result, stale revision, dirty edit | tasks-r19-clean-workspace: exact retry, reconnect and revision reconciliation; phase 5 real SQL remains mandatory |
| Review history and marketplace proof | tasks-r19-clean-workspace/RS24 review; r5 specialist; R15 archive metadata and review decisions remain read-only |
| Navigation, permission gates and workspace identity | tasks-r19-clean-workspace and expanded tasks-rebuild-r15-cutover (seven destinations, template-only permission, exact old task bookmarks, direct review denial) |
| Report filters and export, data loss and retry | tasks-r19-clean-workspace: scoped R27 performance, refresh on error and permission revocation |
| Template pinning, validation, typed fields, revision, dirty navigation, exact retry and mobile layout | tasks-canonical-studio; R15 explicit historical version and fail-closed identity |
| Historical read-only records, current access and stale reads | expanded tasks-rebuild-r15-cutover: reconnect, old search race, denied task and mobile archive |

The older browser spec sources remain in the repository for historical
reference; the CI commands now invoke active canonical and archive tests.
This is an explicit contract migration, not a change to the required lint,
SQL, security, or deployment gates. The old task mutation API is not restored.

## Scoped client reads
Archive, template identity, assignment/team routing, task availability,
evidence and operational overview reads now associate results or actions with
the actual requested identity/scope and invalidate obsolete results. Canonical
Studio people and calendar directories use the same principle; task creation
now includes coverage for a delayed seller-owner response that arrives after
a new seller is selected. Keep the
backend authoritative: the client never grants access based on a cached
selection. Previously selected private evidence is removed when access fails.

## Specialist template assignment
Listing, Top ASIN/GMS performance and daily business-report manager pages had
assumed a non-null EXPLICIT assignee list and pinned reviewer. A published
SELLER_OWNER or supervisor-routed template cannot be assigned that way. These
pages now open the exact published version in the canonical template
workspace for the existing seller-owner/supervisor assignment flow. Explicit
assignments retain their own controls. Specialist list reads are keyed by
principal, mode and page, and late report destination lookups cannot replace
the current seller selections. The new shared read hook is explicitly included
in the reviewed task bundle allowlist; retired entry points remain prohibited.

## Release criteria
Do not merge until all required checks, including actual SQL Server and
Playwright jobs and the repository-wide zero-warning ESLint gate, succeed.
Local browser discovery or a successful production build does not prove
browser or SQL acceptance.
