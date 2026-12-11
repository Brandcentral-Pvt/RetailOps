# Buy Box capacity check

Run `ADS_SQL_SMOKE=1 RULES_LARGE_SQL_SMOKE=1 node --test backend/testUtils/rulesV2.taskExecution.sql.node.cjs` against a disposable localhost SQL Server with the fixture's `ADS_TEST_SQL_PASSWORD`. It creates and drops a new test database. It exercises the real worker/reviewer engine and SQL triggers using the 25 s request and 95 s transaction budgets.

With 215 eligible sellers and 12,023 competing offers on a one-CPU SQL Server 2022 container, the first implementation timed out in pinned catalog selection after preparing just 16 batches. Materializing the exact pins before computing offer ownership reduced the maximum pinned read to 248 ms on the successful run. Grouping is permitted only when the seller-specific approved merchant lists agree.

This exposed a second bottleneck at finalization. The result store now sends bounded sets under the same transaction and lease lock; a later failure rolls back earlier sets. On this fixture the first run committed 61 tasks and 12,023 item receipts in 75.5 s. Re-evaluation reused those 61 tasks in 10.2 s. A concurrent independent workspace read took 14 ms and 35 ms respectively (baseline 13 ms). These are fixture observations, not a production latency guarantee.
