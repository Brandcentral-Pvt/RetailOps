# R26.3 dependency remediation

The dependency candidate was resolved by GitHub Actions run 47487309696 (job 145571819904), using lock-only npm resolution and audit with scripts disabled. Root audit: 0 vulnerabilities; backend audit: 11 moderate, 0 high, 0 critical. These are candidate audit results, not production certification.

Changes include the official SheetJS 0.20.3 distribution, DOMPurify, WebSocket and Engine.IO overrides, minimist, removal of unused Clerk, xmldom and legacy PM2 adapter dependencies, and the Bull 4 / PM2 upgrade. Npm resolved the transitive updates; package manifests and lock root dependencies were checked before committing.

Release requirements: clean npm ci for both packages, repeat high-severity audit, all frontend/backend/feature tests, disposable Docker startup, and Redis queue compatibility tests. Bull 1 to 4 is a major upgrade. Do not point the upgraded worker at live queues until their existing job formats, processors, retention and retry semantics are verified; arrange a controlled queue drain, backup and operator-approved migration if required. Existing live Redis data and VPS configuration are untouched. The React peer-dependency warning in react-popper remains a compatibility check. Eleven moderate backend findings remain for review.

The deployment workflow now refuses a major Bull version change unless the environment variable `QUEUE_MIGRATION_APPROVED_SHA` equals the exact target main SHA. Only set that Actions environment variable after the authorized operator verifies the live queue drain, backup, maintenance window and migration plan. The disposable Redis smoke test verifies job creation, bulk enqueue, deduplication and retry using the production wrapper; it is not proof of live Redis migration compatibility.
