# Large CREATE_TASK runs: atomic results

**Decision:** keep one execution transaction. The measured 215-seller, 12,023-match fixture completes inside the existing budget for both new and already-open incidents. Splitting commits by seller would change the meaning of retry and introduce partially assigned work; the measurements do not justify it.

- Routing for `ALL_ASSIGNED` determines the eligible sellers before evaluation. Record exclusions as skipped sellers, never as unmatched catalog rows. An explicit selection with an unroutable new match fails admission.
- After evaluation, every match must link to either a newly assigned task or an existing episode. `newItems + reusedItems` must equal `matched`. Count distinct tasks separately: one 200-item batch is one task.
- Store task-impact totals in the run's final metadata alongside evidence and receipts. An exception in any seller batch, alert delivery, or evidence write rolls the execution back. Missing impact metadata on historical runs is unknown, not zero.
- The 50,000-candidate limit is an upper bound, not a latency guarantee. When a workload repeatedly exceeds the SQL or transaction budget, inspect per-operation timings and split the approved seller scope. Revisit checkpointed commits only with a new run-state/receipt contract and measured evidence that the atomic contract cannot meet the required workload.
