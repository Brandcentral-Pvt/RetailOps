# R26.4 priority release regressions

R26.3 merge 97df5f7ac983dffb3b5986523258214f7f47e131 retained zero high/critical dependency findings. Its previously failing acceptance runs exposed an actual SheetJS dense-layout regression, a workbook binary comparison problem, and a multiple-cascade-path error in fresh SQL Server installation.

- Restore formula/array-formula/Excel error rejection for current `!data` dense worksheets without regressing older dense or sparse worksheet formats. Preserve row and column diagnostics. Test actual workbook bytes, including header formulas and cached zero results.
- Normalize workbook output to a Node Buffer and compare exact saved bytes, not Jest cross-realm object equality. Keep immutable private filenames and checksums.
- Correct the fresh SQL bootstrap Alerts seller foreign key to NO ACTION. The ASIN delete cascade remains; permanent seller deletion is already disabled by the seller service. No production schema or seller data are altered by editing the bootstrap script. Add a delete-cascade graph regression and retain real database startup smoke.

Remaining release conditions: full merged-revision CI, lint remediation without rule suppression, verified fresh SQL Server startup, queue compatibility and authorized production deployment. No new feature phase is started until verified.

## Task UI integrity
The activity editor's rendered dirty/stale checks now use committed state for the saved baseline and revision. Seller labels are read from state rather than a mutable render-time ref. Event and request callbacks are refreshed in layout effects after a committed render. Existing stale revision and exact-request retry guards, access-denial clearing and dirty-work protections remain intact. The full clean workspace browser suite is required. These are targeted React correctness repairs, not a waiver of remaining repository-wide lint findings.

## CI follow-up
The first R26.4 CI run verified backend CI (1,099 Jest and 103 native tests passed), GMS ingestion, security, canonical task acceptance and the original cascade correction. The compatibility frontend bundle failed due to a duplicate useLayoutEffect import, which the clean bundle excludes. Remove the duplicate without disabling the compatibility build. The Docker bootstrap subsequently failed on the stale Asins.LQS index include; use the actual LqsScore column and statically check the full declared index inventory before real SQL startup. Keep both frontend bundles and lint as mandatory checks. No production deployment or credentials changed.
