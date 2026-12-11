# Tasks workspace first-load optimization

## Problem
The operational page used to execute one read that materialized the authorized workload plus every specialist follow-up and verification projection. It also polled task alerts on mount and could restart an outstanding overview request every minute. These requests inherited the general SQL request timeout of 600,000 ms.

## Changes
- The initial worklist requests section=workload. Follow-ups request section=queue and verification requests section=verification only when selected. Existing clients omitting section retain the all-sections response. Deferred fields are null, not zero.
- Server-side RBAC, whole-seller portfolio checks, canonical profile boundaries, pagination, and committed database reads are unchanged. No shared result cache or dirty reads are introduced.
- Operational and attention reads use a small dedicated pool against the primary database, default 4 connections per API process (TASKS_READ_POOL_MAX can be set to 2 through 8). Connection and acquire budgets are 5 seconds, per-query timeout is 12 seconds, and the read transaction uses a 4-second SQL lock timeout. These are per-operation budgets, not a guarantee of overall response latency. Task writes retain the existing general pool and transaction/retry settings.
- Browser deadlines are 20 seconds for workspace status and 25 seconds for worklist, task alerts, and performance reads. A stalled request becomes a visible retryable error rather than an indefinite spinner. Mutations retain their existing request identity and outcome handling.
- Background refresh does not replace a pending request. The interval is 90 seconds while visible, and the task alert badge loads after the first workload result. Explicit alert opening still works while the worklist is pending.
- Task tools, template views and task performance are loaded on demand.

## Release checks
Run the native task persistence and browser transport tests, the R14 real SQL integration suite, and the Tasks Playwright workspace suite. Confirm that the first overview network request includes section=workload and that the queue and verification queries only occur when their tabs open. Verify that group ownership, employee/supervisor access and manual task creation remain correct.

While a large rule is executing, measure authorized worklist load time and monitor SQL lock waits. Separate connection pools do not eliminate locks held by a long-running write transaction. If contention persists, capture the blocking session and transaction/query duration before changing the rule writer or database isolation settings. Do not kill active task-writing sessions, apply NOLOCK, weaken access checks, or increase the ten-minute timeout as a workaround.

No database migration is required by this change.
