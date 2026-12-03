# Tasks rebuild R12: Top ASIN monitoring and GMS analysis

Profiles: DLY-001 (TOP_ASIN_MONITORING) and DLY-0011 (GMS_ANALYSIS). Migration 134. Entry: /tasks/performance-monitoring.

## Source and scope contract
- All selected sellers must be active Amazon India sellers in the current task portfolio. INR is the only supported currency for this release. GMS facts do not contain a general currency field; cross-market currency inference is intentionally prohibited.
- Canonical GMS ownership mapping, ordered revenue and ordered units projections are reused. Units are not order count. The comparison period is the immediately preceding equal-length period, with a maximum reviewed window of 31 days. No observed facts is unknown, not zero. Incomplete day coverage, ambiguous ownership and nonpositive baselines prevent unsupported comparisons.
- Rank all eligible catalog subjects for each seller by the reviewed metric, using positive observed contributions. The reviewed cohort percentage (typically 80) identifies the smallest ordered prefix reaching the threshold. Unknown and nonpositive subjects stay in the full monitoring population; pagination never determines rank. Catalog-brand breakdowns show incomplete totals as unknown.
- Optional Ads source uses canonical INR daily reporting projections and ratios; ACoS and TACoS retain their distinct report denominators. Target comparison uses actual GMS and a matching stored full-period GMS target or exact stored daily GMS breakdowns. No inferred prorating. Conflicts, missing values and partial coverage are explicit; the policy determines whether unavailable target comparisons prevent submission.
- Catalog values and existing OOS, Buy Box, ASP, support and PO references are stored observations, not fresh independent external verification. Other categories including LQS, forecasts and DF are explicit reviewed manual evidence checks. Unknown remains unknown. A sales decline alone cannot establish a root cause.

## Workflow
Managers publish reviewed policy versions, assign eligible sellers and designate an independent reviewer through canonical task admissions. Employees accept/start the assigned occurrence, capture the selected period, and record a reasoned disposition for every subject. Follow-ups require a currently authorized owner, future deadline and next action. Escalation requires a different authorized manager/reviewer. Linking an existing issue requires an exact captured reference. This phase does not generate duplicate corrective tasks, change or close source incidents, send notifications, or admit automatic recurring occurrences.
Snapshots, row identities, dispositions, sealed submissions and independent review decisions are immutable. A recapture does not transfer old dispositions. Bulk no-action is restricted to unflagged unreviewed rows without outstanding manual checks. Review accepts the monitoring work, never certifies revenue recovery or provider-side issue closure.
Source read permissions are required alongside task permissions for workers and reviewers. Evidence exports additionally require applicable GMS and Ads export permissions. Historical snapshots are read-only; final review is pinned to the sealed manifest. All source reads and mutations remain seller scoped.

## Bounds and rollout
Enable only after migration 134, source reconciliation, policy/role review and environment verification: TASKS_R12_PERFORMANCE_ENABLED=true. Default is disabled.
The reviewed population is bounded to 5000 eligible catalog items, a 31-day maximum window, and bounded source groups, capture payloads and captures per occurrence. Oversized inputs fail closed rather than silently truncate. Larger single-seller portfolios require additional partition/scale work before certification.
The workspace includes a paginated board, source and cohort coverage, brand totals, period comparison, manual findings, follow-up owner and deadline, evidence export and independent review. No invented external source adapters or automatic remediation.

## Verification and regression
Dedicated CI covers Node policy contracts, HTTP authorization and mutation contracts, SQL Server replay of migrations 115 through 134 with real canonical financial fixture facts, R11/R10/R9 SQL regressions, frontend build and Chromium browser contracts. SQL fixture coverage does not establish production data quality or performance.
Also corrects R11 processing report runtime SQL references to the reserved RowCount column by quoting it consistently with migration 133.
Do not enable production solely because the code was merged. Confirm workflow checks, migration replay, representative scoped source totals, target coverage, browser workflow, authorization and rollback/flag behavior.
