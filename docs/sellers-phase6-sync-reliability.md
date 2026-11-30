# Sellers Phase 6: synchronization reliability

## Scope and baseline

This phase starts from main commit `86377e902d6c5dbde9b5c76f0a2b228e9c85419a`, after Sellers Phase 5 PR #346 and the intervening dependency updates. It completes the remaining Amazon live-sync and Playwright job reliability work before assessment of ASIN Manager as the next module.

The changes repair existing provider workflows and reuse their durable history. They do not add a provider, replace the task platform, or redesign the seller directory. The principal defects were persisted ASIN IDs being lost during scraper recovery, local process memory determining progress and cancellation, catalog lifecycle fields being overwritten during admission, and missing or partial work being presented as successful completion.

## Execution guarantees

### Playwright jobs

`ScrapeJobHistory` and `ScrapeJobDetails` remain the authorities for job identity, selection, ownership, results and cancellation. Admission canonicalizes the supplied internal catalog IDs against SQL, verifies every seller, deduplicates the selection and writes the job and its details in one transaction. Detail insertion uses `OPENJSON`, including for a 500-record selection, rather than one insertion round trip per record. Selected HTTP requests are limited to 500 records; full-seller scraper admission is limited to 100,000 catalog records and rejects larger requests explicitly.

SQL application locks serialize admission and execution capacity across API processes. Duplicate compatible requests reuse the recorded job. A different selection for an already active seller, or overlapping bulk work, is rejected rather than silently omitted. Execution claims a renewable 120-second lease by default. Heartbeats extend only a currently valid lease; an expired owner cannot resurrect itself. The existing global job limit applies across workers, rather than once per PM2 process.

Recovery reads internal IDs from the detail ledger. Completed items remain complete, unfinished attempts can be retried, and duplicate historical detail records cannot become repeat successful catalog writes. Provider reads may repeat after a crash. This is not an exactly-once promise to an external provider. A catalog update and its successful item result commit atomically under the current lease, with the affected row checked before success is counted.

Cancellation is persisted and observed by other workers. An in-flight provider response cannot commit after cancellation has won the transaction. A stale lease cannot finalize a replacement worker's run. Status and counts are read from SQL. Expired running leases are presented as queued for recovery; they are not presented as confirmed live execution. Cancellation acknowledgement remains nonterminal until the recorded result is cancelled.

The scheduler retains startup and hourly recovery, with at most 100 jobs considered per pass. A lease that is still valid during startup can wait until the next hourly sweep after expiry; expiry alone does not immediately start a replacement worker. Its completeness retry passes catalog row identities, and a cancellation or newly ineligible result stops that seller's retries within the current sweep. Global sweep completion counts exclude failed sellers and distinguish complete, partial and failed outcomes.

### Seller live sync

Individual seller runs share `LiveSyncRuns` with a `SellerScopeId` discriminator. `SellerLiveSyncItems` records the exact accepted catalog IDs and product codes. Existing global runs remain separate in history and aggregate reporting, so parent and child totals are not added together.

A request returns its durable `runId` only after admission commits. Concurrent requests reuse the seller's active run only when its ledger covers their eligible selection; a request containing additional products receives `409 seller_sync_scope_busy`. A run has a renewable 120-second SQL lease; Redis quota and provider concurrency controls remain in use, but process-local maps do not answer seller status. Status reads or a new admission reconcile an expired run to `INTERRUPTED`.

Live recovery is an explicit retry into a new run. `retryRunId` is validated against the selected seller and must name a terminal run. SQL reloads only failed or unfinished items from that run. Successfully completed and intentionally skipped items are excluded, and a selected-ASIN retry cannot expand to the full seller catalog.

API writes, provider fallback writes, history, optional enrichment and listing-quality writes share the run's current ownership and access boundary. Full scraper fallback runs under the parent live context rather than creating an independent child job that could continue after the parent stops. Optional enrichment or listing-quality failures do not undo a previously committed base provider result. Automated rules continue to use their own scheduler; seller completion no longer invokes a broad global ruleset evaluation.

All batches remain in the ledger when credentials or provider quota become unavailable. They are reported as pending/deferred rather than disappearing from the counts. Credential rotation shares one bounded retry budget. Provider errors are sanitized in public responses.

The OOS resync adapter preserves the persisted requesting account when invoking this shared service. It requires an exact, successfully completed live run before verifying recovery, does not resolve incidents merely because an active run was reused, and stops retrying when access is revoked. Its existing retry limit is enforced without resetting the attempt count on each dispatch.

## Catalog and access boundaries

Synchronization admission no longer rewrites the catalog's lifecycle `Status` to `Scraping`. Progress belongs to the job ledger. Archived, inactive, paused and seller-pause-owned products are excluded, and current eligibility is checked again before a write. A changed ASIN identity or seller owner cannot receive data from an old selection.

Background operations reread the account, role, effective permissions, seller assignments, marketplace access and seller lifecycle. Disabled accounts or roles, forced password resets, expired passwords, incomplete first-login setup, revoked grants and changed seller scope stop the work. Write-boundary checks use the same serializable transaction as the catalog commit, so access or pause changes cannot slip between validation and writing. A null actor is reserved for trusted server schedules, never an HTTP caller.

Job status, history, details, statistics and seller summaries enforce the current reader's seller and marketplace scope. Mixed bulk jobs are visible only when every item is still in scope. Missing or changed catalog owners fail closed. Public history is an explicit field projection and never includes lease tokens or internal actor context. Cancellation and retry both verify scope, and cancellation repeats the actor check within its write transaction. Shared socket events carry invalidation identifiers and status; sensitive results are retrieved through scoped HTTP reads.

### Historical `Scraping` records

The previous implementation did not record a trustworthy prior lifecycle value. This phase therefore does not invent `Active` as a restoration value. It clears a job-owned legacy `Scraping` record to `Error` only when current access permits the write, the seller is active, pause provenance is clear, and no other active job still owns that record. The item history records the reason. Archived, inactive, paused and revoked-scope records remain protected. An operator should review a legacy record before reactivating it.

## API and UI contract

| Operation | Contract |
| --- | --- |
| `POST /api/market-sync/sync/live/:sellerId` | Requires current `scraping_manage`; returns `sellerId`, `runId`, explicit active `status`, `accepted` and `reused` after SQL admission |
| Same route with `{retryRunId}` | Starts a new run for eligible unfinished items of that seller's recorded terminal run |
| `GET /api/market-sync/sync/status/:sellerId?runId=...` | Requires `scraping_view` or `scraping_manage`; returns the exact run or 404 for an unknown/mismatched run |
| Same GET without `runId` | Discovers that seller's latest active or recorded run; `IDLE` means no run was found, never completion |
| Scraper start and selected bulk routes | Validate selected internal IDs and current ownership; a seller-specific request cannot contain another seller's record |
| Scraper cancellation and retry | Persist cancellation across workers; explicit retries include failed/unfinished eligible items and retain the requesting actor |

Seller rows display recorded status and separate updated, failed, skipped and pending counts. Status discovery is limited to visible Amazon rows with a maximum of four concurrent reads. Once a run is accepted, polling follows that exact identifier. A page reload discovers the recorded run again. Access changes abort requests and clear retained status; obsolete responses cannot overwrite the new scope.

`COMPLETED` requires consistent counts, at least one successful update, and no failed, skipped or pending items. Mixed outcomes are `PARTIAL`, all failed work is `FAILED`, all skipped work is `SKIPPED`, provider-held pending work can be `DEFERRED`, explicit stops are `CANCELLED`, and expired live ownership is `INTERRUPTED`. Missing or contradictory evidence displays **Status unavailable** with **Check status**, without a success toast. Terminal retry actions pass the original run identifier rather than re-creating a broad selection.

Global notices also require recorded terminal evidence rather than treating an idle process as proof of completion. Global admission returns the persisted run identity after the existing global lock is acquired. Status reads use the tracker class and correctly mapped persisted counters.

On phone widths, live results appear beneath the pinned seller identity so their counts and retry actions remain readable during horizontal scrolling. Desktop retains them in Last Sync. Column-owned layers keep the pinned identity, selection and headers above scrolling cells without relying on obsolete table-library class names.

Shared callers follow the same admission boundary. ASIN Manager submits verified Amazon selections through one bulk scraper request and retains non-Amazon adapter dispatch. Rejected or unconfirmed selections remain selected; selected live requests reconcile each seller's returned run instead of clearing every selected record on a partial admission. Shared socket events refresh the current scoped catalog without inventing completion counts or success notices. The scraper dashboard distinguishes cancellation acknowledgement from terminal cancellation, exposes partial results and eligible retries, includes skipped/cancelled items in processed progress, and labels queued recovery explicitly.

## Migrations and release

Two additive, idempotent migrations are required:

1. `113_scraper_job_leases.js` adds scraper scope, ownership, cancellation, result counters, item ownership and recovery indexes.
2. `114_seller_live_sync_runs.js` adds the seller-run discriminator, actor/lease metadata, deferred counts and the per-item live ledger.

They require the existing scraper history, global live tracking, seller catalog and seller pause-provenance schema. No new production dependency is introduced. Existing provider credentials, rate limits and environment choices remain applicable.

Release as one coordinated backend/frontend change:

1. Stop accepting new sync work and drain or stop old API and scheduled workers. Old workers do not honor the new leases, so do not run old and new worker implementations together.
2. Apply the normal migration command, `node backend/scripts/runMigrations.js`, and require zero failed migrations before starting the new application processes.
3. Start all API/scheduled workers on the same release and publish the matching frontend.
4. Verify one accepted run and its exact status on different workers, a cancelled in-flight scraper job, a paused seller, an assigned account and one explicit retry. Check that catalog lifecycle fields remain unchanged and that an interrupted live run does not display as completed.
5. Verify deployed revision and database migration state separately from CI results.

For rollback, stop new admissions and drain or terminate active work first. Keep the additive schema and histories. Restart all application workers on a consistent previous release only after reviewing active new-format runs; the old implementation cannot enforce the new token fences or understand the new seller-run ledger. A rolling rollback while new jobs remain active is unsafe.

## Verification

The Sellers regression workflow retains the prior native, disposable SQL and browser suites and adds Phase 6. Native tests cover execution access, malformed requests, public projections, scheduler cancellation, the OOS adapter, durable admission, result classification and strict presentation. Disposable SQL runs production migrations, services and queries against isolated databases with deterministic fake provider transports. It covers competing workers, lease takeover, stale writes, cancellation, paused/reassigned/archived records, revoked access, trigger failures, zero-row catalog updates, exact retry scope, history isolation and deferred counts.

Browser tests use the real application shell with controlled API responses. They cover exact run polling, reload recovery, duplicate starts, missing or stale status, terminal counts, retry scope, paused sellers, access revocation, existing seller workflows, responsive status layouts and the ASIN/scraper callers of the shared synchronization contracts. Responsive assertions check painted hit ownership as well as geometry so an overlapping fixed column cannot pass merely because its text remains in the DOM. Production build and screenshots are reviewed on the final PR head. CI uses no real seller provider credentials and does not certify production provider availability or deployed database latency.

## Explicit limits

The durable job guarantees in this phase apply to Amazon live sync and the in-house Playwright runner. Ajio and Octoparse retain their own legacy provider services and monitoring; their admission responses do not claim a durable Amazon run identifier. Removing the broad lifecycle mutation from the controller does not turn those provider implementations into leased workers. Extending those adapters is separate provider work, not a reason to add unrelated features to this phase.

Global orchestration retains its existing Redis coordination and provider quota policy. It uses durable seller child runs and corrected admission/status contracts, but this phase does not rebuild the global task platform. External provider requests can be repeated after a process crash; committed item results and late writes are what the SQL ownership model controls.
