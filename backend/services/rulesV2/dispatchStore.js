'use strict';

const { randomUUID } = require('node:crypto');
const { dispatchRequestId, buildSlots } = require('./dispatchPolicy');
const { pagination } = require('../tasks/corePersistence');

const MAX_CLAIMS = 6;
const failures=require('./failureManagement');
const { MAX_ATTEMPTS } = require('./runStore');
const LEASE_SECONDS = 180;
const stale = () => Object.assign(new Error('The automatic rule binding or lease has changed.'),
  { status: 409, code: 'RULES_DISPATCH_SUPERSEDED' });
const conflict = () => Object.assign(new Error('Automatic rule settings have changed. Reload the binding.'),
  { status: 409, code: 'RULES_DISPATCH_CONFLICT' });
// A manager may only accelerate an already pending retry. Never reopen a
// terminal occurrence, extend its deadline, reset attempts, or replace its identity.
const attention = `(${failures.terminal('o')} OR (o.Status='PENDING' AND o.Attempts>0))`;
const eligibleRetry = `b.Enabled=1 AND o.Status='PENDING' AND o.Attempts BETWEEN 1 AND ${MAX_CLAIMS-1}
  AND o.FailureCode IS NOT NULL AND (o.RunId IS NOT NULL OR o.DeadlineUtc IS NULL OR o.DeadlineUtc>=SYSUTCDATETIME())
  AND (o.RunId IS NULL OR EXISTS(SELECT 1 FROM dbo.RulesV2Runs r WHERE r.Id=o.RunId
    AND r.RuleId=b.RuleId AND r.RuleVersion=b.RuleVersion AND r.ActorId=b.ActorId
    AND r.RequestId=o.RequestId AND r.Status='FAILED' AND r.Retryable=1 AND r.Attempts<${MAX_ATTEMPTS}))`;
const utc = column => `CONVERT(varchar(23),${column},126)+'Z'`;
const columns = `Id id,RuleId ruleId,Generation generation,ActorId actorId,RuleVersion version,
  ActivationRevision activationRevision,ConfigJson config,SourceKey source,Enabled enabled,${utc('UpdatedAtUtc')} updatedAtUtc,
  ${utc('LastPlanAttemptUtc')} lastPlanAttemptUtc,PlanFailureCode planningFailureCode`;
const binding = row => row ? { ...row, config: JSON.parse(row.config), enabled: Boolean(row.enabled) } : null;

function makeDispatchStore(sql, { getCalendar } = {}) {
  const forRule = (tx, ruleId) => tx.request().input('rule', sql.VarChar(50), ruleId);
  const forClaim = (tx, c) => tx.request().input('id', sql.UniqueIdentifier, c.id)
    .input('token', sql.UniqueIdentifier, c.token).input('generation', sql.Int, c.generation);

  async function get(tx, ruleId, lock = false) {
    const r = await forRule(tx, ruleId).query(`SELECT ${columns} FROM dbo.RulesV2Bindings
      ${lock ? 'WITH(UPDLOCK,HOLDLOCK)' : ''} WHERE RuleId=@rule;`);
    return binding(r.recordset[0]);
  }

  // Configuration callers already hold the rule lock. Fence any earlier worker before
  // retiring its rows. A canonical claim interrupted between admission and execution
  // must also reach a terminal state, without affecting previously completed work.
  async function retire(tx, b) {
    await tx.request().input('binding', sql.UniqueIdentifier, b.id).input('generation', sql.Int, b.generation).query(`
      UPDATE r SET Status='FAILED',LeaseToken=NULL,LeaseUntilUtc=NULL,CompletedAtUtc=SYSUTCDATETIME(),
        FailureCode='RULES_DISPATCH_SUPERSEDED',Retryable=0
      FROM dbo.RulesV2Runs r JOIN dbo.RulesV2Occurrences o ON o.RunId=r.Id
      WHERE o.BindingId=@binding AND o.Generation=@generation AND o.Status IN('PENDING','RUNNING') AND r.Status='RUNNING';
      UPDATE dbo.RulesV2Occurrences SET Status='SKIPPED',FailureCode='RULES_DISPATCH_SUPERSEDED',LeaseToken=NULL,LeaseUntilUtc=NULL
      WHERE BindingId=@binding AND Generation=@generation AND Status IN('PENDING','RUNNING');`);
  }

  // A bounded set of future slots, never a hard end date. Per-generation
  // occurrence keys remain unique across restarts, concurrent workers and
  // retries. The outer planning transaction owns RulesV2.DispatchPlanning.
  async function insertScheduleSlots(tx, { bindingId, generation, graceMinutes, slots }) {
    const rows = slots.map(slot => {
      const occurrence = randomUUID();
      return { ...slot, id: occurrence, requestId: dispatchRequestId(bindingId,
        'schedule:' + generation + ':' + slot.localDate) };
    });
    if (!rows.length) return;
    await tx.request().input('slots', sql.NVarChar(sql.MAX), JSON.stringify(rows))
      .input('binding', sql.UniqueIdentifier, bindingId).input('gen', sql.Int, generation)
      .input('grace', sql.Int, graceMinutes).query(`
        INSERT dbo.RulesV2Occurrences(Id,BindingId,Generation,OccurrenceKey,RequestId,LocalDate,AtUtc,
          DeadlineUtc,AvailableAtUtc,Status,FailureCode)
        SELECT s.id,@binding,@gen,s.localDate,s.requestId,CAST(s.localDate AS date),t.atUtc,
          DATEADD(minute,@grace,t.atUtc),t.atUtc,s.state,s.reason
        FROM OPENJSON(@slots) WITH(id uniqueidentifier,requestId varchar(50),localDate varchar(10),
          atText varchar(24) '$.atUtc',state varchar(10),reason varchar(100)) s
        CROSS APPLY(SELECT CONVERT(datetime2(3),REPLACE(s.atText,'Z',''),126) atUtc) t
        WHERE NOT EXISTS(SELECT 1 FROM dbo.RulesV2Occurrences o WITH(UPDLOCK,HOLDLOCK)
          WHERE o.BindingId=@binding AND o.Generation=@gen AND o.OccurrenceKey=s.localDate COLLATE Latin1_General_100_BIN2);
      `);
  }

  // A short, fairly rotating planning batch. Invalid calendars or revoked
  // approving managers cannot starve other active rules: failed attempts are
  // durably timestamped and shown in the manager UI. They NEVER disable the
  // rule or reassign its work.
  async function materializeSchedule(tx) {
    if (!getCalendar) return;
    const candidates = (await tx.request().query(`
      SELECT TOP(12) b.Id id,b.Generation generation,b.ActorId actorId,b.ConfigJson config,
        CONVERT(varchar(23),SYSUTCDATETIME(),126)+'Z' nowUtc
      FROM dbo.RulesV2Bindings b
      JOIN dbo.RulesV2Rules r ON r.Id=b.RuleId AND r.State='ACTIVE' AND r.PublishedVersion=b.RuleVersion
      OUTER APPLY(SELECT MAX(o.LocalDate) lastDate FROM dbo.RulesV2Occurrences o
        WHERE o.BindingId=b.Id AND o.Generation=b.Generation) h
      WHERE b.Enabled=1 AND b.Kind='SCHEDULE' AND JSON_VALUE(b.ConfigJson,'$.endDate') IS NULL
        AND b.ActivationRevision=(SELECT MAX(Revision) FROM dbo.RulesV2Audit
          WHERE RuleId=r.Id AND Event='ACTIVATE')
        AND (h.lastDate IS NULL OR h.lastDate < DATEADD(day,21,CONVERT(date,SYSUTCDATETIME())))
        AND (b.LastPlanAttemptUtc IS NULL OR b.LastPlanAttemptUtc<DATEADD(minute,-10,SYSUTCDATETIME()))
      ORDER BY CASE WHEN b.LastPlanAttemptUtc IS NULL THEN 0 ELSE 1 END,
        b.LastPlanAttemptUtc,b.Id;`)).recordset;
    for (const candidate of candidates) {
      const config = JSON.parse(candidate.config), now = new Date(candidate.nowUtc);
      let slots, failure = null;
      try {
        const calendar = await getCalendar(tx, candidate.actorId, config.calendarId);
        if (calendar.revision !== config.calendarRevision) {
          failure = 'RULES_DISPATCH_CALENDAR_CHANGED';
        } else {
          slots = buildSlots(config, calendar, now);
        }
      } catch (error) {
        if (![400,401,403,404,409].includes(error.status)) throw error;
        failure = /^[A-Z0-9_]{1,80}$/.test(error.code || '') ? error.code : 'RULES_SCHEDULE_PLAN_INVALID';
      }
      const current = (await tx.request().input('binding', sql.UniqueIdentifier, candidate.id)
        .input('generation',sql.Int,candidate.generation).query(`
          SELECT Id FROM dbo.RulesV2Bindings WITH(UPDLOCK,HOLDLOCK)
          WHERE Id=@binding AND Generation=@generation AND Enabled=1 AND Kind='SCHEDULE';`)).recordset[0];
      if (!current) continue; // Stopped or replaced while calendar was read.
      if (!failure) {
        await insertScheduleSlots(tx, { bindingId:candidate.id,generation:candidate.generation,
          graceMinutes:config.graceMinutes,slots });
      }
      await tx.request().input('binding',sql.UniqueIdentifier,candidate.id)
        .input('generation',sql.Int,candidate.generation)
        .input('error',sql.VarChar(80),failure).query(`
          UPDATE dbo.RulesV2Bindings SET LastPlanAttemptUtc=SYSUTCDATETIME(),PlanFailureCode=@error
          WHERE Id=@binding AND Generation=@generation AND Enabled=1;`);
    }
  }

  async function put(tx, p) {
    const prev = await get(tx, p.ruleId, true);
    if ((prev?.generation ?? 0) !== p.expectedGeneration) throw conflict();
    if (prev) await retire(tx, prev);
    const id = prev?.id ?? randomUUID(), generation = p.expectedGeneration + 1;
    const sync = p.config.kind === 'POST_SYNC';
    const request = forRule(tx, p.ruleId).input('binding', sql.UniqueIdentifier, id).input('gen', sql.Int, generation)
      .input('actor', sql.VarChar(50), p.actorId).input('version', sql.Int, p.version)
      .input('activation', sql.Int, p.activationRevision).input('kind', sql.VarChar(12), p.config.kind)
      .input('source', sql.VarChar(50), p.source).input('seller', sql.VarChar(50), sync ? p.sellerIds[0] : null)
      .input('config', sql.NVarChar(sql.MAX), JSON.stringify(p.config))
      .input('ongoing',sql.Bit,!sync && !p.config.endDate);
    await request.query(`
      DECLARE @cursor bigint=0;
      IF @kind='POST_SYNC' SELECT @cursor=ISNULL(MAX(Seq),0) FROM dbo.RulesV2SyncEvents WITH(HOLDLOCK)
        WHERE SourceKey=@source AND SellerId=@seller;
      ${prev ? `UPDATE dbo.RulesV2Bindings SET Generation=@gen,Enabled=1,ActorId=@actor,RuleVersion=@version,
        ActivationRevision=@activation,Kind=@kind,SourceKey=@source,SellerId=@seller,ConfigJson=@config,
        SyncCursor=@cursor,LastPlanAttemptUtc=CASE WHEN @ongoing=1 THEN SYSUTCDATETIME() ELSE NULL END,
        PlanFailureCode=NULL,UpdatedAtUtc=SYSUTCDATETIME() WHERE Id=@binding;`
        : `INSERT dbo.RulesV2Bindings(Id,RuleId,Generation,Enabled,ActorId,RuleVersion,ActivationRevision,
          Kind,SourceKey,SellerId,ConfigJson,SyncCursor,LastPlanAttemptUtc) VALUES(@binding,@rule,@gen,1,@actor,@version,@activation,
          @kind,@source,@seller,@config,@cursor,CASE WHEN @ongoing=1 THEN SYSUTCDATETIME() ELSE NULL END);`}`);
    if (!sync) await insertScheduleSlots(tx,
      { bindingId:id,generation,graceMinutes:p.config.graceMinutes,slots:p.slots });
    return get(tx, p.ruleId);
  }

  async function stop(tx, { ruleId, expectedGeneration }) {
    const prev = await get(tx, ruleId, true);
    if (!prev || prev.generation !== expectedGeneration) throw conflict();
    if (prev.enabled) {
      await retire(tx, prev);
      await forRule(tx, ruleId).query(`UPDATE dbo.RulesV2Bindings SET Enabled=0,Generation=Generation+1,
        UpdatedAtUtc=SYSUTCDATETIME() WHERE RuleId=@rule;`);
    }
    return get(tx, ruleId);
  }

  async function enqueueSync(tx, { source, sellerId, eventId }) {
    // All completions for the same source and seller acquire the same index range
    // before allocating an identity. A later sequence cannot commit ahead of an
    // earlier one for that seller, including on READ COMMITTED source transactions.
    const r = await tx.request().input('source', sql.VarChar(50), source).input('seller', sql.VarChar(50), sellerId)
      .input('event', sql.VarChar(100), eventId).query(`
        DECLARE @tip bigint;
        SELECT TOP(1) @tip=Seq FROM dbo.RulesV2SyncEvents WITH(UPDLOCK,HOLDLOCK,INDEX(IX_RulesV2SyncEvents_Latest))
          WHERE SourceKey=@source AND SellerId=@seller ORDER BY Seq DESC;
        IF NOT EXISTS(SELECT 1 FROM dbo.RulesV2SyncEvents WHERE SourceKey=@source AND SellerId=@seller AND EventId=@event)
          BEGIN INSERT dbo.RulesV2SyncEvents(SourceKey,SellerId,EventId) VALUES(@source,@seller,@event); SELECT 1 saved; END
        ELSE SELECT 0 saved;`);
    return r.recordset[0].saved === 1;
  }

  async function materializeSync(tx) {
    // One uncompleted refresh per binding. When several committed syncs arrive
    // before a worker is free, evaluate the newest catalog state exactly once.
    const rows = (await tx.request().query(`
      SELECT TOP(8) b.Id id,b.Generation generation,CONVERT(varchar(20),e.Seq) seq,e.EventId eventId,
        ${utc('e.ReceivedAtUtc')} atUtc FROM dbo.RulesV2Bindings b WITH(UPDLOCK,HOLDLOCK)
      JOIN dbo.RulesV2Rules r ON r.Id=b.RuleId AND r.State='ACTIVE' AND r.PublishedVersion=b.RuleVersion
      CROSS APPLY(SELECT TOP(1) Seq,EventId,ReceivedAtUtc FROM dbo.RulesV2SyncEvents
        WHERE SourceKey=b.SourceKey AND SellerId=b.SellerId AND Seq>b.SyncCursor ORDER BY Seq DESC) e
      WHERE b.Enabled=1 AND b.Kind='POST_SYNC'
        AND b.ActivationRevision=(SELECT MAX(Revision) FROM dbo.RulesV2Audit WHERE RuleId=r.Id AND Event='ACTIVATE')
        AND NOT EXISTS(SELECT 1 FROM dbo.RulesV2Occurrences o
        WHERE o.BindingId=b.Id AND o.Generation=b.Generation AND o.Status IN('PENDING','RUNNING'))
      ORDER BY e.Seq,b.Id;`)).recordset;
    if (!rows.length) return;
    const inserts = rows.map(r => {
      const occurrence = randomUUID();
      return { ...r, occurrence, requestId: dispatchRequestId(r.id, occurrence) };
    });
    await tx.request().input('rows', sql.NVarChar(sql.MAX), JSON.stringify(inserts)).query(`
      DECLARE @work TABLE(id uniqueidentifier,generation int,seq bigint,eventId varchar(100),atUtc datetime2(3),
        occurrence uniqueidentifier,requestId varchar(50));
      INSERT @work SELECT id,generation,seq,eventId,CONVERT(datetime2(3),REPLACE(atText,'Z',''),126),occurrence,requestId
        FROM OPENJSON(@rows) WITH(id uniqueidentifier,generation int,seq bigint,eventId varchar(100),
          atText varchar(24) '$.atUtc',occurrence uniqueidentifier,requestId varchar(50));
      INSERT dbo.RulesV2Occurrences(Id,BindingId,Generation,OccurrenceKey,RequestId,EventId,AtUtc,AvailableAtUtc,Status)
        SELECT occurrence,id,generation,CONVERT(varchar(20),seq),requestId,eventId,atUtc,atUtc,'PENDING' FROM @work;
      UPDATE b SET SyncCursor=w.seq FROM dbo.RulesV2Bindings b JOIN @work w ON w.id=b.Id;`);
  }

  async function claim(tx) {
    // Serialize only the short planning transaction across scheduler replicas.
    // The executor releases this lock before evaluating a rule or calling Tasks.
    const lock = (await tx.request().query(`
      DECLARE @result int;
      EXEC @result=sys.sp_getapplock @Resource=N'RulesV2.DispatchPlanning',@LockMode='Exclusive',
        @LockOwner='Transaction',@LockTimeout=0;
      SELECT @result result;`)).recordset[0].result;
    if (lock === -1) return null;
    if (lock < 0) throw new Error('Could not acquire the rule dispatcher planning lock.');
    await materializeSync(tx);
    await materializeSchedule(tx);
    const r = await tx.request().query(`
      DECLARE @now datetime2(3)=SYSUTCDATETIME();
      UPDATE TOP(90) dbo.RulesV2Occurrences SET Status='MISSED',FailureCode='RULES_SCHEDULE_MISSED'
        WHERE Status='PENDING' AND RunId IS NULL AND DeadlineUtc<@now;
      DECLARE @exhausted TABLE(id uniqueidentifier PRIMARY KEY,runId varchar(50));
      UPDATE TOP(32) dbo.RulesV2Occurrences SET Status='FAILED',FailureCode='RULES_DISPATCH_EXHAUSTED',
        LeaseUntilUtc=NULL,LeaseToken=NULL OUTPUT inserted.Id,inserted.RunId INTO @exhausted
        WHERE Status='RUNNING' AND Attempts=${MAX_CLAIMS} AND LeaseUntilUtc<=@now;
      UPDATE r SET Status='FAILED',FailureCode='RULES_DISPATCH_EXHAUSTED',LeaseToken=NULL,LeaseUntilUtc=NULL,
        CompletedAtUtc=@now,Retryable=0
        FROM dbo.RulesV2Runs r JOIN @exhausted x ON x.runId=r.Id WHERE r.Status='RUNNING';
      UPDATE TOP(90) dbo.RulesV2Occurrences SET Status='MISSED',FailureCode='RULES_SCHEDULE_MISSED',
        LeaseToken=NULL,LeaseUntilUtc=NULL
        WHERE Status='RUNNING' AND LeaseUntilUtc<=@now AND RunId IS NULL AND DeadlineUtc<@now;
      DECLARE @candidate uniqueidentifier, @token uniqueidentifier=NEWID();
      SELECT TOP(1) @candidate=o.Id FROM dbo.RulesV2Occurrences o WITH(UPDLOCK,HOLDLOCK)
        JOIN dbo.RulesV2Bindings b ON b.Id=o.BindingId AND b.Generation=o.Generation AND b.Enabled=1
        WHERE o.Attempts<${MAX_CLAIMS} AND (o.RunId IS NOT NULL OR o.DeadlineUtc IS NULL OR o.DeadlineUtc>=@now)
          AND ((o.Status='PENDING' AND o.AvailableAtUtc<=@now) OR (o.Status='RUNNING' AND o.LeaseUntilUtc<=@now))
          AND NOT EXISTS(SELECT 1 FROM dbo.RulesV2Occurrences busy WHERE busy.BindingId=o.BindingId
              AND busy.Generation=o.Generation AND busy.Status='RUNNING' AND busy.Id<>o.Id)
        ORDER BY o.AvailableAtUtc,o.AtUtc,o.Id;
      UPDATE dbo.RulesV2Occurrences SET Status='RUNNING',LeaseUntilUtc=DATEADD(second,${LEASE_SECONDS},@now),
        LeaseToken=@token,Attempts=Attempts+1,FailureCode=NULL WHERE Id=@candidate;
      SELECT o.Id id,o.Generation generation,o.RequestId requestId,o.Attempts attempts,o.LeaseToken token,o.RunId runId,
        b.RuleId ruleId,b.ActorId actorId,b.RuleVersion version,b.ActivationRevision activationRevision,b.Kind kind,b.ConfigJson config
        FROM dbo.RulesV2Occurrences o JOIN dbo.RulesV2Bindings b ON b.Id=o.BindingId WHERE o.Id=@candidate;`);
    const row = r.recordset[0];
    return row ? { ...row, config: JSON.parse(row.config) } : null;
  }

  async function fence(tx, c) {
    // Both canonical phases obtain the rule lock first, the binding lock second,
    // then this occurrence lock. Stop/replace follow the same order.
    const b = await get(tx, c.ruleId, true);
    if (!b?.enabled || b.generation !== c.generation || b.actorId !== c.actorId
      || b.version !== c.version || b.activationRevision !== c.activationRevision) throw stale();
    const result = await forClaim(tx, c).input('binding', sql.UniqueIdentifier, b.id).query(`
      SELECT RunId runId,CASE WHEN RunId IS NULL AND DeadlineUtc<SYSUTCDATETIME() THEN 1 ELSE 0 END missed
      FROM dbo.RulesV2Occurrences WITH(UPDLOCK,HOLDLOCK) WHERE Id=@id AND BindingId=@binding AND Generation=@generation
        AND Status='RUNNING' AND LeaseToken=@token AND LeaseUntilUtc>SYSUTCDATETIME();`);
    if (!result.recordset.length) throw Object.assign(new Error('Another worker owns this dispatch occurrence.'),
      { status: 409, code: 'RULES_DISPATCH_LEASE_LOST' });
    if (result.recordset[0].missed) throw Object.assign(new Error('This schedule occurrence has missed its execution window.'),
      { status: 409, code: 'RULES_SCHEDULE_MISSED' });
    return b;
  }

  async function attachRun(tx, c, runId) {
    const r = await forClaim(tx, c).input('run', sql.VarChar(50), runId).query(`
      UPDATE o SET RunId=@run FROM dbo.RulesV2Occurrences o JOIN dbo.RulesV2Bindings b ON b.Id=o.BindingId
      JOIN dbo.RulesV2Runs r ON r.Id=@run AND r.RuleId=b.RuleId AND r.RuleVersion=b.RuleVersion AND r.ActorId=b.ActorId
        AND r.RequestId=o.RequestId
      WHERE o.Id=@id AND o.Generation=@generation AND o.Generation=b.Generation AND b.Enabled=1 AND o.Status='RUNNING'
        AND o.LeaseToken=@token AND (o.RunId IS NULL OR o.RunId=@run);
      SELECT @@ROWCOUNT updated;`);
    if (r.recordset[0].updated !== 1) throw stale();
    return true;
  }

  async function finish(tx, c, { status, runId = null, failureCode = null, delaySeconds = 30 }) {
    if (!['SUCCEEDED','FAILED','SKIPPED','MISSED','RETRY'].includes(status)) throw new Error('Invalid dispatch result.');
    const delay = Math.min(3600, Math.max(1, Math.floor(delaySeconds)));
    const r = await forClaim(tx, c).input('outcome', sql.VarChar(10), status)
      .input('run', sql.VarChar(50), runId).input('code', sql.VarChar(100), failureCode).input('delay', sql.Int, delay).query(`
        DECLARE @changed TABLE(runId varchar(50),state varchar(10),code varchar(100));
        UPDATE o SET Status=CASE WHEN @outcome='RETRY' AND Attempts<${MAX_CLAIMS} THEN 'PENDING'
          WHEN @outcome='RETRY' THEN 'FAILED' ELSE @outcome END,
          FailureCode=CASE WHEN @outcome='RETRY' AND Attempts=${MAX_CLAIMS} THEN 'RULES_DISPATCH_EXHAUSTED' ELSE @code END,
          LeaseToken=NULL,LeaseUntilUtc=NULL,AvailableAtUtc=CASE WHEN @outcome='RETRY' THEN DATEADD(second,@delay,SYSUTCDATETIME())
          ELSE AvailableAtUtc END OUTPUT inserted.RunId,inserted.Status,inserted.FailureCode INTO @changed
          FROM dbo.RulesV2Occurrences o WHERE Id=@id AND Generation=@generation AND LeaseToken=@token AND Status='RUNNING'
          AND (@run IS NULL OR @run=RunId) AND (@outcome<>'SUCCEEDED' OR EXISTS
            (SELECT 1 FROM dbo.RulesV2Runs r WHERE r.Id=o.RunId AND r.Status='SUCCEEDED'));
        UPDATE r SET Status='FAILED',FailureCode=ISNULL(LEFT(c.code,64),'RULES_DISPATCH_FAILED'),
          LeaseToken=NULL,LeaseUntilUtc=NULL,CompletedAtUtc=SYSUTCDATETIME(),Retryable=0
          FROM dbo.RulesV2Runs r JOIN @changed c ON c.runId=r.Id WHERE r.Status='RUNNING' AND c.state IN('FAILED','SKIPPED','MISSED');
        SELECT CASE WHEN EXISTS(SELECT 1 FROM @changed) OR (@outcome='SUCCEEDED' AND EXISTS(
          SELECT 1 FROM dbo.RulesV2Occurrences WHERE Id=@id AND Generation=@generation AND Status='SUCCEEDED' AND RunId=@run))
          THEN 1 ELSE 0 END updated;`);
    return r.recordset[0].updated === 1;
  }

  async function expediteRetry(tx, {ruleId, occurrenceId, expectedGeneration, expectedAttempts},actorId) {
    if(actorId&&!await failures.ready(tx,sql))throw failures.unavailable();
    const r = await forRule(tx,ruleId).input('id',sql.UniqueIdentifier,occurrenceId)
      .input('generation',sql.Int,expectedGeneration).input('attempts',sql.Int,expectedAttempts).query(`
      DECLARE @now datetime2(3)=SYSUTCDATETIME();
      DECLARE @changed TABLE(id uniqueidentifier,availableAtUtc datetime2(3));
      UPDATE o SET AvailableAtUtc=CASE WHEN o.AvailableAtUtc>@now THEN @now ELSE o.AvailableAtUtc END
        OUTPUT inserted.Id,inserted.AvailableAtUtc INTO @changed
      FROM dbo.RulesV2Occurrences o WITH(UPDLOCK,HOLDLOCK)
      JOIN dbo.RulesV2Bindings b ON b.Id=o.BindingId AND b.Generation=o.Generation
      WHERE b.RuleId=@rule AND o.Id=@id AND o.Generation=@generation AND o.Attempts=@attempts
        AND ${eligibleRetry};
      SELECT id,${utc('availableAtUtc')} availableAtUtc FROM @changed;`);
    if(!r.recordset.length)throw conflict();
    if(actorId)await failures.recordAction(tx,sql,{occurrenceId,generation:expectedGeneration,attempts:expectedAttempts,actorId,action:'RETRY_NOW'});
    return {occurrenceId:r.recordset[0].id,availableAtUtc:r.recordset[0].availableAtUtc,queued:true};
  }

  async function reviewFailure(tx,{ruleId,occurrenceId,expectedGeneration,expectedAttempts,actorId,reason}){
    const r=await forRule(tx,ruleId).input('id',sql.UniqueIdentifier,occurrenceId).input('generation',sql.Int,expectedGeneration).input('attempts',sql.Int,expectedAttempts).query(`SELECT o.Id FROM dbo.RulesV2Occurrences o WITH(UPDLOCK,HOLDLOCK) JOIN dbo.RulesV2Bindings b ON b.Id=o.BindingId AND b.Generation=o.Generation WHERE b.RuleId=@rule AND o.Id=@id AND o.Generation=@generation AND o.Attempts=@attempts AND ${failures.terminal('o')};`);
    if(!r.recordset.length)throw conflict();
    return {occurrenceId,reviewed:true,...await failures.recordAction(tx,sql,{occurrenceId,generation:expectedGeneration,attempts:expectedAttempts,actorId,action:'REVIEWED',reason})};
  }

  async function listOccurrences(tx, ruleId, page = 1, limit = 25, state = 'ALL') {
    const auditSupported=await failures.ready(tx,sql);
    const { skip } = pagination(page, limit);
    const from = `FROM dbo.RulesV2Occurrences o JOIN dbo.RulesV2Bindings b ON b.Id=o.BindingId
      AND b.Generation=o.Generation WHERE b.RuleId=@rule${state==='ATTENTION'?' AND '+attention:''}`;
    const r = await forRule(tx, ruleId).input('skip', sql.Int, skip).input('take', sql.Int, limit).query(`
      SELECT COUNT_BIG(*) total ${from};
      SELECT o.Id id,o.Generation generation,b.Kind kind,o.Status status,o.Attempts attempts,o.FailureCode failureCode,
        o.RunId runId,CONVERT(varchar(10),o.LocalDate,23) localDate,o.EventId eventId,${utc('o.AtUtc')} atUtc,
        ${utc('o.AvailableAtUtc')} availableAtUtc,CAST(CASE WHEN ${eligibleRetry} AND o.AvailableAtUtc>SYSUTCDATETIME() THEN 1 ELSE 0 END AS bit) retryEligible,
        CAST(CASE WHEN ${failures.partial('o')} THEN 1 ELSE 0 END AS bit) partialFailure,
        ${failures.historySql('o',auditSupported)}
        ${from} ORDER BY o.AtUtc DESC,o.Id OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY;`);
    return { auditSupported,occurrences: r.recordsets[1].map(({actionHistory,...row})=>({...row,actions:actionHistory?JSON.parse(actionHistory):[]})), pagination: { page, limit, total: Number(r.recordsets[0][0].total) } };
  }
  return { get, put, stop, enqueueSync, claim, fence, attachRun, finish, listOccurrences, expediteRetry,reviewFailure };
}

module.exports = { makeDispatchStore, MAX_CLAIMS, LEASE_SECONDS, attention };
