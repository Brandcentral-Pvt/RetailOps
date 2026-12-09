-- Run on a dedicated, read-only connection to the primary. Bind @ruleId and
-- @runId as varchar(50). No row means the pair was not found, not zero tasks.
SET LOCK_TIMEOUT 2000;
SET DEADLOCK_PRIORITY LOW;
SET TRANSACTION ISOLATION LEVEL SERIALIZABLE;

-- One autocommit statement: counts and status describe the same read.
SELECT SYSUTCDATETIME() AS observedAtUtc,
       r.CreatedAtUtc, r.CompletedAtUtc, r.Status, r.Attempts, r.Retryable,
       r.FailureCode, r.Evaluated, r.Matched,
       CASE WHEN r.RequestId LIKE 'rs06.%' THEN 'AUTOMATIC' ELSE 'MANUAL' END AS origin,
       CASE WHEN o.LocalDate IS NOT NULL THEN 'SCHEDULE'
            WHEN o.EventId IS NOT NULL THEN 'POST_SYNC' END AS occurrenceKind,
       o.Status AS occurrenceStatus, o.Attempts AS occurrenceAttempts,
       o.AvailableAtUtc AS occurrenceAvailableAtUtc, o.FailureCode AS occurrenceFailureCode,
       (SELECT COUNT_BIG(*) FROM dbo.RulesV2RunItems i WHERE i.RunId=r.Id) AS savedItems,
       actions.actionReceipts, actions.createTaskReceipts, actions.reusedTasks,
       opened.openedIncidents, opened.createdTasks
FROM dbo.RulesV2Runs r
LEFT JOIN dbo.RulesV2Occurrences o ON o.RequestId=r.RequestId AND o.RunId=r.Id
CROSS APPLY (
    SELECT COUNT_BIG(*) AS actionReceipts,
           COUNT_BIG(CASE WHEN a.ActionKind='CREATE_TASK' THEN 1 END) AS createTaskReceipts,
           COUNT(DISTINCT CASE WHEN a.ActionKind='CREATE_TASK' AND ti.OpenedByRunId<>a.RunId
                               THEN ti.TaskId END) AS reusedTasks
    FROM dbo.RulesV2RunActions a
    LEFT JOIN dbo.RulesV2TaskIncidents ti ON ti.Id=a.IncidentId
    WHERE a.RunId=r.Id
) actions
CROSS APPLY (
    SELECT COUNT_BIG(*) AS openedIncidents, COUNT(DISTINCT t.Id) AS createdTasks
    FROM dbo.RulesV2TaskIncidents ti
    JOIN dbo.PemsTaskInstances t ON t.Id=ti.TaskId
    WHERE ti.OpenedByRunId=r.Id
) opened
WHERE r.Id=@runId AND r.RuleId=@ruleId;
