'use strict';

const invalid = message => Object.assign(new Error(message), { code: 'TASK_EVENTS_INVALID', status: 400 });
function input(cursor, limit = 50) {
  if (cursor !== undefined && (typeof cursor !== 'string' || !/^(0|[1-9][0-9]{0,18})$/.test(cursor) || BigInt(cursor) > 9223372036854775807n)) {
    throw invalid('Invalid event cursor.');
  }
  if (!['string', 'number'].includes(typeof limit) || !/^\d+$/.test(String(limit)) || !Number.isInteger(Number(limit)) || Number(limit) < 1 || Number(limit) > 100) {
    throw invalid('Event page size must be between 1 and 100.');
  }
  return { cursor, limit: Number(limit) };
}

// Identity allocation alone is not commit ordering. The transaction-owned
// stream lock prevents a higher committed ID from overtaking an earlier write.
async function streamLock(tx, mode) {
  await tx.request().query(`DECLARE @result int;
    EXEC @result=sys.sp_getapplock @Resource='PemsReplacementOutboxSequence',@LockMode='${mode}',@LockOwner='Transaction',@LockTimeout=10000;
    IF @result<0 THROW 51906,'Replacement invalidation stream is busy.',1;`);
}
async function append(tx, sql, task, revision, type) {
  await streamLock(tx, 'Exclusive');
  const recipients = [...new Set([task.AssignedTo, task.ReviewerId].filter(Boolean))];
  await tx.request().input('task', sql.VarChar(50), task.Id).input('revision', sql.Int, revision)
    .input('type', sql.VarChar(40), type).input('recipients', sql.NVarChar(sql.MAX), JSON.stringify(recipients))
    .query(`INSERT dbo.PemsReplacementOutbox(TaskInstanceId,Revision,EventType,RecipientId)
      SELECT @task,@revision,@type,value FROM OPENJSON(@recipients);`);
}
async function read(tx, sql, actorId, args, scopedRequest) {
  const f = input(args.cursor, args.limit);
  await streamLock(tx, 'Shared');
  // Release this short read lock before consulting task rows. Writers already
  // hold task locks, so retaining the stream lock would invert their order.
  const watermark = (await tx.request().query("SELECT CONVERT(varchar(20),ISNULL(MAX(Id),0)) AS [cursor] FROM dbo.PemsReplacementOutbox WITH(READCOMMITTEDLOCK);")).recordset[0].cursor;
  await tx.request().query("EXEC sys.sp_releaseapplock @Resource='PemsReplacementOutboxSequence',@LockOwner='Transaction';");
  if (f.cursor === undefined || BigInt(f.cursor) > BigInt(watermark)) {
    return { events: [], cursor: watermark, hasMore: false, reconcile: true };
  }
  const { request, where } = scopedRequest();
  const rows = (await request.input('recipient', sql.VarChar(50), actorId)
    .input('cursor', sql.VarChar(20), f.cursor).input('watermark', sql.VarChar(20), watermark).input('take', sql.Int, f.limit + 1)
    .query(`SELECT TOP(@take) CONVERT(varchar(20),e.Id) id,e.TaskInstanceId taskId,e.Revision revision,e.EventType type
      FROM dbo.PemsReplacementOutbox e WITH(READCOMMITTEDLOCK) JOIN dbo.PemsTaskInstances i ON i.Id=e.TaskInstanceId
      WHERE e.RecipientId=@recipient AND e.Id>CONVERT(bigint,@cursor) AND e.Id<=CONVERT(bigint,@watermark)
        AND ${where} ORDER BY e.Id;`)).recordset;
  const hasMore = rows.length > f.limit, events = rows.slice(0, f.limit);
  return { events, cursor: hasMore ? events.at(-1).id : watermark, hasMore, reconcile: false };
}
module.exports = { input, append, read };
