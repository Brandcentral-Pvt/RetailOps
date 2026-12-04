# R16: Amazon process-aligned clean Tasks workspace

Stacked on PR #383. This increment introduces a clean application entry, dedicated API namespace and 14 guided template drafts. It does not assert that every specialist operation has passed live acceptance.

## Release switch

Build with VITE_TASKS_CLEAN_WORKSPACE=true only in acceptance environments until endpoint matrix, live source, role, migration and UI signoff. The existing build remains the default until approved cutover. No legacy tables, records, audit history, dependencies or migrations are deleted. Historical archive remains separate. Old API consumers are not silently redirected to incompatible controllers. Legacy services must be retired only after dependency and record reconciliation. New drafts do not publish, assign or change Amazon accounts automatically.

## API coverage

/api/tasks-workspace mounts 12 canonical route groups with their existing per-route permission and service checks; unrecognized routes terminate in private JSON 404. The seller directory rechecks current task-management and seller/marketplace scope and excludes non-Amazon India accounts. It deliberately fails rather than silently truncating >5000 sellers. Add paginated directory UI before reaching this limit. Canonical JSON responses must have an explicit success/data envelope. Legacy OOS compatibility and reconciliation stay outside the namespace; archive remains read-only under the R15 interface.

## Process references and policy

The process guide supplies typed draft activities for each of the fourteen registered profiles and public reference URLs. Company priority, SLA, calendars, tolerances, thresholds, review ownership, account roles, completion evidence and source authorization remain explicit publication requirements. Vendor contractual workflows and actual Seller Central/Vendor Central account permissions require account-specific validation. Draft changes must not rewrite published versions.

## Automated coverage added

The new route matrix enumerates mounted router stacks and checks authentication denial for every declared HTTP method/path, verifies JSON 404 isolation, and checks operations and directory permission/error envelopes. It uses mocked identity and service results, not live SQL. Existing client contract fixtures retain explicit success/data envelopes. CI runs the prior client consolidation suite, the new route suite and a clean-mode build.

## Acceptance still required

- Enumerate HTTP methods and paths, verify role and seller scope, wrong IDs, malformed payloads, missing sources, idempotency, concurrent commands, pagination, downloads and expected 4xx/5xx handling on real router/service/SQL integration fixtures. Run the prior R1-R15 checks without suppressing failures.
- Validate each template with an authorized Amazon account and current applicable process. Confirm live intended-merchant Featured Offer proof and escalation timing, actual DF/PO contract, source freshness, recurring dispatch and audit artifacts.
- Browser acceptance across every specialist page and drawer; align tables, date ranges, filters, loading, empty/error states, and keyboard interaction with shared GMS/Ads/Sellers patterns. Clean main pages use shared theme and header; specialist redesign is not complete.
- Complete dependency audit, backup restore rehearsal, migration 138 and production operator-approved cutover. Do not physically remove old operational code until the remaining dependencies are eliminated.
