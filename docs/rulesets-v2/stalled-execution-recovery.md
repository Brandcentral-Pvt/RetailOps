# Rulesets stalled execution recovery

For a reported run, [reconcile committed tasks and retry state](run-reconciliation.md) before taking recovery action.

The run history records a durable claim before the transaction creates tasks and stores evidence. Nothing is visible until the final transaction commits. A RUNNING row alone is not a live heartbeat. Existing manual claims have a 120-second lease and three attempts; interrupted processes previously left claims indefinitely until an explicit replay.

- Rule claims and execution use a dedicated primary SQL pool (two connections per API process, 25-second query timeout, 5-second lock wait). A 95-second cooperative execution budget cancels an active request and waits for SQL settlement before rollback; it never races or misreports commit acknowledgement. Task writes remain atomic.
- Backend stage logs identify run/rule IDs, seller count, evaluation counts, task preparation count and confirmed commit. Prepared counts are not committed tasks.
- A primary-process reconciliation worker checks expired manual claims every 30 seconds, with a 15-second expiry grace, bounded batch and 1-second lock wait. It never reruns tasks, changes rule approvals, or settles an automatic occurrence. A transaction that still holds the run lock must finish or roll back before reconciliation can change that row. Existing automatic occurrence recovery stays separate.
- The history displays recovery required for an expired lease, attempt number and uncommitted counts. The original manual actor can retry its same request under the current approved version; duplicate new runs are refused while a claim is unfinished.
- Rule status/history reads use the short primary read pool; browser GETs have a 25-second deadline. Mutations preserve uncertain-outcome semantics.

No migration or mandatory configuration is needed. After CI and deployment, inspect the reported run in history and check its current status. If reconciled as interrupted, retry that run's original identity once. If the original version was paused or replaced, do not replay it; review the current rule first. Check PM2 stage logs for RESOLVE_SELLERS, EVALUATE_PRODUCTS, EVALUATED, ASSIGN_TASKS, TASKS_PREPARED, PERSIST_RESULTS and COMMITTED. A timeout may indicate the seller scope or task batch needs further query optimization. Do not increase the timeout or kill a writer merely because the lease elapsed.

Production lock contention and actual completion time need measurement; the execution budget bounds cooperative SQL work, not the duration of an arbitrary rollback, broken network or database outage. Long synchronous HTTP run requests may still lose their acknowledgement at the proxy; inspect the same run instead of submitting a new request.
