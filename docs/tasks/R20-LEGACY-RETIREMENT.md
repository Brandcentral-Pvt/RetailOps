# R20: controlled legacy runtime retirement

## Decisions

R19 was still open when R20 began. Four R19 workflows failed from two root causes (R18 migration 139 binary-collation comparison and an R4 legacy selector accessible name). They were repaired in R19, including additive forward migration 140 for installations already recording 139. Do not bypass either phase's CI. R20 is stacked on the repaired R19 head until R19 is merged into main; retarget R20 to main before merging it.

This phase removes legacy operational routes and worker registration from the **retired runtime**, and excludes six historical operational route entry chunks from the clean frontend build. Retained compatibility source remains available for controlled rollback. No tables, rows, original evidence, receipt history, queue entries or migrations are dropped. Permanent source deletion and storage decommission are not safe until live dependency and retention acceptance. There is no automatic archive or feature enable.

## Retirement activation

1. Review exact R19/R20 CI and deploy compatible backend plus `VITE_TASKS_CLEAN_WORKSPACE=true` frontend after staging acceptance. Do not enable retirement yet.
2. Reconcile live canonical/legacy and Objective populations, existing attachments, R6 legacy stock incidents, exact Buy Box merchant/provider evidence, R18 recurring dispatch, seller scope and reports. Drain existing legacy queues and verify backup restore/rollback. Use R15 inspect and reviewed operator transition only; do not generate fake evidence. Resolve all legacy open work before ARCHIVED.
3. On the deployment server run `node backend/scripts/tasksR20Retirement.js inspect`. Preflight is read-only. It requires archived R15 state, matching current archived receipt and manifest hash, no open legacy work, canonical runtime OPEN, enabled specialist/R14/R18 features, R15 guards and R18 migration 140. The external references are operator attestations, not independent live certification.
4. Only when accepted, set `TASKS_R20_LEGACY_RETIRED=true` and restart the backend using the accepted build. The server refuses to listen if the gate fails. Never use this switch as a substitute for R15 archive. The retired router returns private JSON 410 for legacy business routes, including old canonical aliases; canonical operations stay at /api/tasks-workspace.
5. To roll back, explicitly restore the compatible build and disable the runtime switch, then follow reviewed R15 ARCHIVED → PAUSED → COMPATIBLE transitions. Never reopen admissions merely by changing a frontend flag.

## Dependency inventory

| Surface | Retired runtime disposition |
|---|---|
| /api/pems legacy templates, instances, reviews, routines, dashboard and replacement execution; old canonical aliases | 410, no operational controller dispatch |
| /api/tasks mutations | 410 |
| /api/tasks GET | Scoped historical dashboard compatibility; labeled X-Tasks-Data-Scope: historical |
| /api/pems/r15/cutover | Existing read-only authorized archive |
| /api/pems/r6/oos | Original read-only continuity |
| /api/pems/r6/reconciliation | Required canonical evidence audit, including reviewed reconciliation command, not legacy task mutation |
| Exact OOS import/export and foundation evidence downloads | Lazy original authenticated read-only handlers, no legacy write route mount; existing retrieval availability and permissions apply |
| Notification reads and acknowledgments | Dedicated own-user-only compatibility router |
| PEMS recurrence/SLA cron, event producers and queue processors | Not registered; queue entries retained, not silently completed or deleted |
| Shared Actions recurrence and reminders | Objective-linked Actions only; password expiry and Keepa jobs retained |
| Canonical R5/R6 verifier and R18 dispatcher | Existing independent feature and runtime checks |
| R6 OosIncidents and historical source tables | Retain; still used by canonical OOS admission and review |
| All R1–R15 migration/data structures and shared persistence helpers | Retain; canonical specialist code uses them |

Historical attachment URLs and old evidence flags are not changed. PEMS archive is metadata plus original approved download routes where available; no expansion of reviewer file visibility. Standalone Actions and historical templates are preserved in SQL; complete dedicated archive UX and cross-module reporting replacement still need real retention/access acceptance. The clean workspace explicitly maps existing/foundation task bookmarks to the historical archive and does not convert arbitrary IDs into new tasks.

## Tests

The R20 route inventory records 282 historical method/path identities (including deprecated canonical aliases); 269 are expected to return 410. Synthetic route tests preserve exact history/download/notification/reconciliation paths and prove no operational fallback. Pure preflight tests verify stale, unready and missing evidence failures. R15 disposable SQL tests use the actual archived release receipt. Vite manifest and Playwright clean build verification check separation of historical entry chunks and clean navigation. These are not a production activation, live Amazon certification, or proof that every external dependency has been removed.
