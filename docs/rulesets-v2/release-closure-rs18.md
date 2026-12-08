# RS18 Rulesets operational closure

This release fixes the RS16 browser/accessibility and retired Tasks handoff regressions observed in CI after RS17. It keeps the single V2 workspace, current source permissions, seller ownership, supervisor review, immutable version approval, and existing scheduling semantics.

## Improvements

- Native accessible card links and action buttons keep their labels and supplemental descriptions without losing their larger hit areas. The metric-source filter has an explicit accessible name. Directory and detail requests are keyed; stale responses are not used for a different query or rule. Automatic trigger controls no longer use a render callback that reads refs.
- The canonical Tasks integration test exercises an approved task template, seller selection, matching products and assignee/reviewer preview via V2. It verifies that the retired task automation page and legacy schedule writes are not used.
- Fast preview remains a read-only sample of up to 500 candidates; Full preview evaluates the complete authorized candidate scope up to the same 50,000 safety limit as execution. Both show a maximum of 100 matching product rows. The count is not a promise of future execution: data and assignments can change, and Buy Box execution also rechecks open incidents.
- Completed runs can export matched or all evaluated records as CSV after reauthorizing the pinned version and seller scope in a database transaction. The export includes evidence, seller names, and, only for authorized task runs, task receipt lineage. CSV formulas are neutralized. Failed and in-progress runs cannot be exported.
- Automation overview stays inside Rulesets. Server-side summary and pagination apply current source, task and seller grants before counting. It displays current approval state, next pending time, latest visible published-version run and new/reused tasks from that run. It does not imply successful automation just because a trigger was approved, or expose historical approvals from restricted versions. The directory shares the current seller marketplace predicate.
- Upgrade direct and ExcelJS-transitive unzipper to 0.12.5, addressing the high-severity advisory GHSA-2756-j7rr-9464. The lock was updated using existing published package metadata; clean npm installation, workbook compatibility and production audit remain release gates. Existing moderate transitive findings must still be reviewed.

## Validation and remaining scope

No new numbered migration or automatic configuration/activation. Existing migration 157 remains required. Run the Rulesets V2 lifecycle and workspace regression, Tasks integration, main CI, backend workbook tests, clean npm install and security audit. Keep repository-wide lint and production audit gates enabled; unrelated existing lint debt is not bypassed by this change. Production acceptance includes a complete Buy Box preview and successful run, checking the assigned task and supervisor, exporting the run, and verifying the trigger status.

Cross-source expressions, external alert channels/recipient routing, additional marketplace/source adapters and task workflow profiles are separate capability changes; this release does not represent unsupported options as working.
