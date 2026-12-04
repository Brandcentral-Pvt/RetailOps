# R21: Final production acceptance

Baseline: main merge 65e4e74bf7d1951fe75afa64794ca3dccaca39d5 (R20 PR #388). R20 acceptance passed; the startup source invariant failed because it expected server.listen immediately after migrations. R21 requires both migration completion and retirement preflight before the listener.

## Implemented release controls

Read-only inspection checks the exact backend revision, clean frontend artifact manifest, 21 migration receipts, core schema, 14 profile identities, specialist/schedule guards, nine operational indexes, runtime, archive, legacy queue counts, and bundled provider availability. It reports grouped verification/schedule counts, expired leases and stale plans. Archive receipt validation compares retired PEMS, Tasks and standalone Actions identity/state digests; ongoing canonical and Objective changes remain independent. Recurrence now requires migration 140. The retired notification response module is independent of route initialization.

Dedicated CI checks the exact PR head, canonical/retired HTTP boundaries, SQL R4 recurrence, R14 scope/load, R15 archive/rollback, and the clean browser build. The earlier R19 SQL fixture recorded p95 approximately 998 ms at 100k catalog rows and 597 ms at 250k, with 2,000 additional tasks and 21 requests per scale. New CI-only limits are p95 under 10 seconds and max under 20 seconds; these are not a production SLA.

## Deployment procedure

Merge only after required checks pass. Build from the exact merged revision and keep retirement disabled until the R15/R20 release prerequisites are met. On the deployment host:

```sh
VITE_TASKS_CLEAN_WORKSPACE=true npm run build -- --manifest
node scripts/verify-clean-task-bundle.mjs
node scripts/task-release-manifest.mjs create dist
node scripts/task-release-manifest.mjs verify dist
node backend/scripts/tasksR21Certify.js inspect <exact-deployed-commit-sha> <actual-deployed-dist-directory>
```

Preserve the complete build, including .vite/manifest.json and task-release-manifest.json. The inspector is read-only and exits nonzero on machine blockers. A zero exit does not certify production. Hashing local artifacts does not independently verify the bytes served remotely. Git checks tracked source changes, not deployment infrastructure or untracked files. Use the real server configuration and queue prefix. Redis counts are point-in-time observations; failed queue history is reported rather than erased. Restrict the report to operators.

## Outstanding blockers

Production Buy Box and stock proof adapters are not installed. Merely enabling provider flags cannot establish recovery. Complete authorized source integration and intended-account live proof, real seller/reviewer UAT for all 14 profiles, recurrence and escalation, R6 incident reconciliation, live queue drainage, backup restoration and rollback, exact served revision, production load measurement and retention/dependency acceptance. The inspector always reports certified:false; machine readiness cannot replace independent operator evidence. Permanent removal of legacy rollback source remains contingent on verified retention and dependency acceptance. No production state, records, flags or providers were changed.
