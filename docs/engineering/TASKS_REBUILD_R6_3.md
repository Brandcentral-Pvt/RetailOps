# Tasks R6.3: durable OOS verification and escalation

## What this PR implements

This phase follows merged PR #371. Canonical `OOS_REPLENISHMENT` still uses the original `OosIncidents` as shared historical business records, and employee work acceptance does not prove physical stock restoration.

R6.3 introduces migration `127_tasks_r6_oos_verification.js`, a durable stock verification worker, and read-model details for the existing OOS task UI.

- An R6 submission enqueues one durable job per unresolved, pinned incident, **only when** both `TASKS_R6_OOS_ENABLED=true` and `TASKS_R6_VERIFICATION_ENABLED=true`. Submission, job creation, audit, and idempotent command receipt share the same SQL transaction. An incomplete or rejected submission admits no jobs.
- Each job is pinned to the exact current task, submission, published version, policy hash, seller, marketplace, catalog, ASIN, and task runtime epoch.
- The first check is scheduled after the reviewed `followUpMinutes`; the final deadline is `escalationAfterMinutes` after submission. Retries use the explicitly reviewed follow-up interval, with a technical safety cap of 50 attempts. These are not workbook-invented SLAs.
- SQL Server leases prevent parallel workers from completing the same attempt; an expired lease can be reclaimed after a process crash. Late, reused, stale, revoked or superseded results cannot create recovery.
- Only a separately installed, approved internal inventory adapter can supply provider-attested observed time, request-start time, source identity, quantity, and sellability. Evidence is validated against the pinned identity, approved source, observation age, request lineage, and completion criterion. `TR_R6TrustedStockProofGuard`, `TR_R6OutcomeProofGuard`, and an immutable source proof ledger give a second database integrity boundary.
- Without such an adapter, retries record `UNVERIFIED`, and an expired or exhausted job creates one explicit escalation per submission and item. The current independent reviewer is reauthorized; otherwise, the published fallback queue is retained. The escalation is **durable internal work**, not an email or seller message. Failed/unknown stock is never labeled recovered.
- Per-ASIN outcomes are separate from employee status and show `OPEN`, `ESCALATED` or evidence-backed `VERIFIED`. A verification can be proven in the canonical verifier while the original legacy OOS incident remains open. The API labels this as `PROVIDER_VERIFIED_LEGACY_RECONCILIATION_REQUIRED` rather than claiming that both systems agree.
- The UI displays attempt counts, next retry, source diagnostic, evidence outcome and manager/reviewer escalation history, within the existing Tasks navigation.
- Returned work cancels pending/leased jobs for the superseded submission transactionally. New evidence and a new submission create a new set of jobs. Older actions, attempts, proof and escalations remain immutable.
- The R6 verifier is initialized on the primary PM2 instance only, after mandatory migrations and task startup readiness.

## Feature activation and honest limitations

Safe deployment defaults are:

```dotenv
TASKS_R6_OOS_ENABLED=false
TASKS_R6_VERIFICATION_ENABLED=false
TASKS_R6_TRUSTED_STOCK_ENABLED=false
```

A live certified inventory provider implementation **is not included**. Turning on the third flag does not install one; the default provider returns `NO_APPROVED_STOCK_PROVIDER`. Positive proof tests use an injected test-only provider receipt, not real stock. Do not enable an automatic recovered count in production based on those fixtures.

This PR does not backfill older already-submitted OOS tasks that predate verification enablement; those need explicit reconciliation and idempotent admission instead of an assumed migration. It also does not automatically mark the original `OosIncidents` as closed, send marketplace actions, or create a recurring DLY-004 task. R6.4 source reconciliation, certified provider integration and approved cutover remain separate release gates.

## Acceptance checks

Dedicated CI includes real disposable SQL Server migration 115 through 127 replay; R4/R5 publishing compatibility; scope and immutable source policy; exact linked incident admission; sealed submission and rework cancellation; expiring leases; no-provider bounded retries and escalation; injected provider receipt verification; original OOS incident preservation; HTTP authorization; production React build; responsive browser visibility; and actual previous-phase tests.

The PR must remain a draft until the exact head has passing CI and reviewed performance/permission limitations. A merged branch is not a certified live source deployment.
