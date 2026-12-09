-- Optional DBA check for a completed run. Bind @ruleId and @runId as varchar(50).
-- Query Store aggregates by interval, plan and execution type, not application run.
SET LOCK_TIMEOUT 2000;
SET DEADLOCK_PRIORITY LOW;

SELECT actual_state_desc, query_capture_mode_desc, interval_length_minutes,
       wait_stats_capture_mode_desc
FROM sys.database_query_store_options;

SELECT TOP (30) i.start_time AS intervalStart, i.end_time AS intervalEnd,
       q.query_id, s.plan_id, s.execution_type_desc, s.count_executions,
       s.first_execution_time, s.last_execution_time,
       ROUND(s.last_duration/1000.0,0) AS lastElapsedMs,
       ROUND(s.last_cpu_time/1000.0,0) AS lastCpuMs, s.last_logical_io_reads,
       CASE WHEN CHARINDEX('OPENJSON(@ruleItems)',t.query_sql_text)>0
                 AND CHARINDEX('LEN(a.AsinCode)=10',t.query_sql_text)>0
                 AND CHARINDEX('a.Brand brand',t.query_sql_text)>0 THEN 'R5 pinned catalog selection'
            WHEN CHARINDEX('offer.win=0',t.query_sql_text)>0
                 AND CHARINDEX('RulesV2TaskIncidents',t.query_sql_text)>0 THEN 'Buy Box candidate selection'
            ELSE 'Other statement' END AS statementFamily
FROM dbo.RulesV2Runs r
JOIN sys.query_store_runtime_stats_interval i
  ON i.start_time<=TODATETIMEOFFSET(r.CompletedAtUtc,'+00:00')
 AND i.end_time>=TODATETIMEOFFSET(r.CreatedAtUtc,'+00:00')
JOIN sys.query_store_runtime_stats s ON s.runtime_stats_interval_id=i.runtime_stats_interval_id
JOIN sys.query_store_plan p ON p.plan_id=s.plan_id
JOIN sys.query_store_query q ON q.query_id=p.query_id
JOIN sys.query_store_query_text t ON t.query_text_id=q.query_text_id
WHERE r.Id=@runId AND r.RuleId=@ruleId AND s.execution_type IN (3,4) -- aborted or exception
  AND s.first_execution_time<=TODATETIMEOFFSET(r.CompletedAtUtc,'+00:00')
  AND s.last_execution_time>=TODATETIMEOFFSET(r.CreatedAtUtc,'+00:00')
ORDER BY s.last_execution_time DESC, s.runtime_stats_id DESC;
