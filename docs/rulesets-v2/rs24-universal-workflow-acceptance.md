# RS24 universal workflow acceptance and release gates

**Release rule:** Do not promote or merge this draft until every required workflow on the latest PR commit is green. A successful older commit, a cancelled job, a mocked provider response or a passing browser demo is not production acceptance. No lint rule, security check, test or required pipeline is disabled by this phase.

## Coverage map

The native all-seller recurring coordinator uses the same canonical specialist publisher and assignment service that the existing specialist execution and review SQL suites exercise. The new disposable SQL acceptance helper lives at `backend/testUtils/rs24PortfolioAcceptance.cjs`.

| Profile | Native admission and employee start | Existing specialist lifecycle |
|---|---|---|
| MANAGEMENT_REQUEST | rulesV2.taskExecution.sql.node.cjs (existing all-seller case; expanded retry race regression) | tasksRebuildR4SqlServer.test.js |
| BUY_BOX_RECOVERY | RS24 in R5 SQL suite | R5 |
| OOS_REPLENISHMENT | RS24 in R6 SQL suite | R6 |
| ASP_RECONCILIATION | RS24 in R7 SQL suite | R7 |
| SUPPORT_CASES | RS24 in R8 SQL suite | R8 |
| SELLER_COMMUNICATION | RS24 in R8 SQL suite | R8 |
| DF_ORDER_OPERATIONS | RS24 in R9 SQL suite | R9 |
| PO_LIFECYCLE | RS24 in R10 SQL suite | R10 |
| LISTING_MANUAL | RS24 in R11 SQL suite | R11 |
| LISTING_BULK | RS24 in R11 SQL suite | R11 |
| TOP_ASIN_MONITORING | RS24 in R12 SQL suite | R12 |
| GMS_ANALYSIS | RS24 in R12 SQL suite | R12 |
| ADS_WALLET_REPORT | RS24 in R13 SQL suite | R13 |
| GMS_DAILY_REPORT | RS24 in R13 SQL suite | R13 |

The new cases publish a dynamic seller-owner template, reject worker approvals and manually selected seller lists, replay the creation receipt, add a seller after approval, execute the real scheduler, validate exact canonical assignment identities and seller groups, reject reviewer execution, replay ACCEPT and START, and verify stopping the rule preserves its history. The test helper refuses non-disposable specialist databases. Existing specialist tests remain responsible for profile-specific evidence, review and rework operations. This is not a claim that every newly automated assignment has already been exercised through every review outcome.

## RS24 continuation: automated-task lifecycle and capacity gates

The OOS, ASP, support case, seller communication and PO native-scheduler cases now exercise the actual generated task through first submission, supervisor rework, new evidence, resubmission and independent approval, in addition to the existing admission checks. They check stale submission rejection and receipt replay; the resulting approvals must not claim marketplace stock recovery, price correction, external case resolution, message delivery or invoice certification. The PO case uses an accountable manual request and verifies that neither recording it nor approving it creates a purchase order. The listing profiles already have dedicated generated-task lifecycle callbacks.

These are regression tests, not certification of provider behavior. Their real SQL results are required before release. The large-run SQL acceptance step is now part of ordinary Rulesets pull-request CI, and the Rulesets frontend has a zero-warning lint gate. Global frontend lint, the remaining generated-task profile lifecycles, retired-route browser assertions, and staged/live source acceptance remain outstanding.

## Targeted repairs

* Accessible seller failure filters use native select controls. The browser assertion still inspects the actual RETRY filter request.
* Worker failure bookkeeping matches rule, running occurrence, seller and observed attempt count. It never increments a newer or settled attempt. The SQL regression verifies an older retry snapshot is rejected and other sellers remain unchanged.
* Canonical task detail reauthorizes on network reconnect, realtime reconnect and restored visibility. Reconnection events carry no trusted task data. The browser test checks that private evidence and activity instructions disappear after a denied refresh.

## Acceptance checklist

1. Current-head Rulesets SQL and browser regression, all specialist SQL suites, R17 endpoint matrix, R19/R20/R21 release gates, master templates, template details and seller scope checks succeed.
2. Global frontend lint reports zero errors and warnings. Resolve real findings rather than changing severity or ignoring source files.
3. Replacement Phase 5 and Module Consolidation browser acceptance covers the current canonical workspace and preserves the old security and business invariants without restoring retired runtime routes.
4. Complete profile-specific evidence submission, independent supervisor approval, rejection and rework on automatically created tasks. Verify no false completion from a human decision.
5. Validate live provider and source contracts with an authorized test seller and controlled evidence. Buy Box and OOS verification remain distinct from review; do not infer live recovery from fixtures.
6. Verify current-head CI, staging deployment and rollback. Production verification requires access to the deployed environment and approved provider accounts.

## Baseline and outstanding release debt

Merged PR #488 had 25 successful and nine failing workflows. The previous global frontend lint output had 469 errors and 126 warnings. Historical replacement and consolidation browser suites also contain retired-route assumptions. The initial RS24 filter and retry fix passed Rulesets, R19, R20, R21, master template and template-detail workflows on that earlier commit, not on the complete final head. A subsequent SQL run exposed cross-realm fixture serialization in Jest; the fixture now uses the API's plain JSON object contract.

The remaining global lint and old browser acceptance regressions are still release blockers. Current-head SQL and browser acceptance must run on GitHub. No production database migration, worker, environment flag, or live provider call is introduced here.

## RS26 recurring workflow closure and work review

* Recurring history now opens the exact canonical task in the existing management detail modal, from both assigned seller receipts and linked failure-resolution actions. Product-rule changed-assignment receipts also open the same task. The existing current actor, task scope, and specialist authorization checks still control every read, upload, and action; a historical task receipt is not an access grant.
* Keyed directory, history, template, seller and routing reads no longer expose the previous request's controls when the selection changes. Failed history reads present an explicit retry instead of a permanent spinner. Idle schedule views recheck on restored visibility or connectivity. An in-flight or unconfirmed stop retains its original plan ID, revision and request ID and cannot be redirected to another plan.
* Management-request submissions now reject an unchanged returned result if no new proof was attached and the template is not guided. A valid fresh guided activity round or newly recorded proof can still substantiate the same observed value. This closes the zero-minimum-evidence loophole without forcing an employee to fabricate a changed number or status.
* Scheduler-generated Buy Box, DF, Top ASIN, GMS analysis, Ads wallet, GMS daily, and management tasks now have regression cases for first evidence, supervisor rework, fresh attributable evidence, exact submission identity, receipt replay and approval. Marketplace recovery, carrier delivery and report distribution remain separate business outcomes. The fixtures exercise specialist APIs and stored SQL source records, not live third-party providers.
* Recurring workspace lint is now included in the existing zero-warning Rulesets gate. Regression coverage verifies retryable history reads, generated task inspection, and clearing task details after current access is revoked.

Verification remains conditional on current-head SQL and browser pipelines. The last confirmed #505 Rulesets regression and backend/security/startup jobs passed, while global frontend lint still reported 360 errors and 126 warnings and the retired Phase 5 browser suite reported 22 failures. Those repository-wide release blockers, other retired-route suites, and staging/live provider validation are not closed by this change. Do not mark the full Tasks and Rulesets release complete on the basis of local native tests or an earlier merged commit.
