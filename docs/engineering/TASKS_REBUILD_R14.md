# Tasks rebuild R14: operational hardening and consolidated acceptance

R14 adds one read-only operational console over the fourteen specialist profiles and their existing records. It does not replace specialist actions, introduce a second task writer, or delete historical records.

## Implementation
- Shared operational console on My Day, Operations, Reviews and Reports. Role-specific, whole-portfolio seller and marketplace scope is checked against current database authorization on every read/export. Financial profiles require their corresponding source permissions.
- Workload counts are calculated from the full scoped population before pagination. Filters and bounded task/action pages apply consistently to listings and workload CSV export. CSV is restricted to operational metadata, not private notes or evidence, and neutralizes spreadsheet formulas.
- Recorded handoffs, case and communication follow-ups, PO requests, vendor/DF follow-ups, monitoring findings, report actions, manual delivery evidence and verification jobs are shown separately from task approval. Original specialist services own state changes.
- Per-profile feature flag, representative migration/table/guard and runtime state indicators are configuration checks, not live-source certification.
- Migration 136 adds read indexes without rewriting historical tasks or seller/catalog data. Retained legacy and generic replacement views use distinct populations; private PEMS reads bypass the former response cache. Specialist mutation authorization remains in the original services.

## Release register

| Profile | Required source and acceptance evidence before certification | Accountable role |
|---|---|---|
| Management requests | Reviewed owner, deliverables, evidence and independent review | Operations manager |
| Buy Box recovery | Intended merchant identity, trusted provider evidence, verified recovery and escalation | Seller operations owner |
| OOS replenishment | Trusted stock/sellability evidence and reviewed reconciliation | Inventory owner |
| ASP reconciliation | Approved price/tax/unit semantics, vendor evidence and independent recheck | Pricing owner |
| Support cases | Provider case identity, follow-up policy and actual provider evidence | Support owner |
| Seller communications | Reviewed channel policy, recipient identity and delivery evidence | Communication owner |
| Direct Fulfilment | Real orders, labels, manifests, private printing and carrier evidence | Fulfilment owner |
| Purchase orders | Native PO source, acceptance, Accounting Central and invoice verification | PO/Accounts owner |
| Manual listing | Actual category field rules and independent live listing evidence | Catalogue owner |
| Bulk listing | Native upload and processing schemas, correction and live verification | Catalogue owner |
| GMS analysis | Reconcile canonical financial source totals, coverage and approved thresholds | Reporting owner |
| Top ASIN monitoring | Complete mapped cohort, financial reconciliation and actual follow-up evidence | Brand operations owner |
| Ads/wallet daily report | Native Adbrew schema, wallet proof and reviewed recipient membership | Advertising/reporting owner |
| GMS daily report | Comparable source periods, approved target policy and actual distribution evidence | Reporting owner |

No provider integration, automated financial transaction, or external message delivery is certified by R14. Missing source evidence must remain visible. Manual attestation and approved work never imply provider recovery.

## Verification gates
1. Run the dedicated R14 workflow against the PR head. It includes specialist policy contracts, HTTP scope tests, SQL Server integration suites R2 through R14 (independent disposable databases), production frontend build, existing specialist browser tests, and the R14 three-role/three-device navigation matrix.
2. R14 SQL fixture replays migrations 115 through 136 twice and checks all fourteen profile identities, mixed-portfolio exclusion, permission revocation, separate counts, metadata-only exports and concurrent reads. Synthetic source policies in this fixture test operational isolation, not the actual specialist business workflow; the separate phase suites cover their contracts.
3. The opt-in scale fixture populates 100,000 and 250,000 catalog rows and 2,000 additional scoped canonical tasks, runs concurrent overview/export requests and emits observed p50/p95/max latency. This is a synthetic console workload, not a benchmark of every specialist capture or production traffic. Review measured results and execution plans; agree on staging SLOs before certifying. No measured production latency or pass result is asserted in this document.
4. Staging: verify a real manager, worker and independent reviewer; revoke one seller from a mixed portfolio; inspect archived/deleted seller handling, all fourteen links, each native specialist workflow, review/delivery distinctions, retry/escalation states, CSV contents and responsive layout. Exercise actual evidence adapters only where approved. Capture dated acceptance and owner sign-off.
5. R15 remains blocked until CI, staging, source reconciliation, backup/restore rehearsal and operational sign-off are recorded. Do not confuse feature enablement with certification.

## Deployment and rollback
- Deploy migration 136 after the earlier migrations through 135 are present and verified. Keep TASKS_R14_OPERATIONS_ENABLED=false until verification.
- Explicitly enable TASKS_R14_OPERATIONS_ENABLED=true after acceptance. Specialist flags remain independently controlled. Do not enable trusted provider flags solely to make a readiness indicator green.
- OPEN permits existing approved admission policy; DRAINING prevents new admissions while allowing existing runtime policy to drain; RETIRED prevents runtime activity. R14 displays this state and does not change it.
- For a console regression, disable the R14 flag to restore existing navigation. The additive indexes and tightened private-read/population boundaries remain. Revert code only through the normal reviewed rollback procedure if necessary. No task history deletion or recreation is required.
- Final legacy retirement, writer cutover, and destructive cleanup are outside R14 and require R15's separate approved plan.
