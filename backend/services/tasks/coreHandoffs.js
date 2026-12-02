'use strict';

const contracts = require('./canonicalContracts');
const { assertCapability } = require('./currentAccess');
const { conflict, invalid, missing, forbidden, pagination, boundedText } = require('./corePersistence');

const TRANSITIONS = Object.freeze({
  REQUESTED: ['ACCEPTED', 'RETURNED', 'CANCELLED'],
  ACCEPTED: ['RETURNED', 'COMPLETED', 'CANCELLED'],
  RETURNED: ['REQUESTED', 'CANCELLED'],
  COMPLETED: [], CANCELLED: [],
});

function makeHandoffs({ sql, generateId, access, db, read, mutate, task, authorizeTask, participant, globalManager, childWrite }) {
  async function event(tx, row, actorId, revision, fromState, toState, details) {
    await tx.request().input('id', sql.VarChar(50), generateId()).input('handoff', sql.VarChar(50), row.Id)
      .input('task', sql.VarChar(50), row.TaskInstanceId).input('revision', sql.Int, revision)
      .input('type', sql.VarChar(40), fromState === null ? 'HANDOFF_REQUESTED' : 'HANDOFF_' + toState)
      .input('actor', sql.VarChar(50), actorId).input('from', sql.VarChar(12), fromState).input('to', sql.VarChar(12), toState)
      .input('details', sql.NVarChar(sql.MAX), JSON.stringify(contracts.canonical(details))).query(`
      INSERT dbo.PemsTaskHandoffEvents(Id,HandoffId,TaskInstanceId,Revision,EventType,ActorId,FromState,ToState,DetailsJson)
      VALUES(@id,@handoff,@task,@revision,@type,@actor,@from,@to,@details);`);
  }
  async function requestHandoff({ actorId, requestId, expectedRevision, handoff }) {
    const command = contracts.command({ requestId, expectedRevision }), d = contracts.handoff(handoff), h = d.value;
    if (expectedRevision !== 0) throw conflict('A new handoff starts at revision zero.');
    return mutate('write', async tx => {
      const user = await access.actor(tx, actorId), state = await task(tx, h.taskId);
      authorizeTask(user, state, 'execute'); access.assertPortfolio(user, state.sellers, { active: true });
      // The proposed accountable owner and internal recipient must both be
      // currently eligible for the entire pinned task portfolio, even on replay.
      await participant(tx, h.ownerId, state.sellers);
      if (h.recipient.kind === 'INTERNAL') await participant(tx, h.recipient.userId, state.sellers);
      if (h.itemId) {
        const item = (await tx.request().input('id', sql.VarChar(50), h.itemId).input('task', sql.VarChar(50), h.taskId)
          .query('SELECT Id FROM dbo.PemsTaskBusinessItems WITH(HOLDLOCK) WHERE Id=@id AND TaskInstanceId=@task;')).recordset[0];
        if (!item || item.Id !== h.itemId) throw missing('Business item not found on this task.');
      }
      const receipt = await db.receipt(tx, 'HANDOFF_CREATE', h.taskId, user.Id, command, { handoff: h });
      if (receipt.replay) return receipt.replay;
      const id = generateId();
      const result = await childWrite(tx, state.task, 'CORE_HANDOFF_CHANGED', async () => {
        await tx.request().input('id', sql.VarChar(50), id).input('task', sql.VarChar(50), h.taskId)
          .input('item', sql.VarChar(50), h.itemId).input('action', sql.NVarChar(2000), h.requestedAction)
          .input('kind', sql.VarChar(8), h.recipient.kind).input('recipient', sql.VarChar(50), h.recipient.userId || null)
          .input('external', sql.NVarChar(200), h.recipient.externalName || null).input('reference', sql.NVarChar(200), h.recipient.externalReference || null)
          .input('owner', sql.VarChar(50), h.ownerId).input('actor', sql.VarChar(50), user.Id)
          .input('due', sql.DateTime2(3), new Date(h.dueAtUtc)).input('next', sql.NVarChar(2000), h.nextAction)
          .input('reason', sql.NVarChar(2000), h.reason).query(`
          INSERT dbo.PemsTaskHandoffs(Id,TaskInstanceId,ItemId,RequestedAction,RecipientKind,RecipientUserId,
            ExternalName,ExternalReference,OwnerId,RequestedBy,DueAtUtc,NextAction,Reason)
          VALUES(@id,@task,@item,@action,@kind,@recipient,@external,@reference,@owner,@actor,@due,@next,@reason);`);
        await event(tx, { Id: id, TaskInstanceId: h.taskId }, user.Id, 0, null, 'REQUESTED',
          { ownerId: h.ownerId, dueAtUtc: h.dueAtUtc, nextAction: h.nextAction, reason: h.reason });
        await db.audit(tx, { kind: 'HANDOFF', resourceId: id, taskId: h.taskId, actorId: user.Id,
          action: 'HANDOFF_REQUESTED', details: { revision: 0, contentHash: d.hash, recipientKind: h.recipient.kind, ownerId: h.ownerId } });
        return { id, taskId: h.taskId, state: 'REQUESTED', revision: 0 };
      }, user.Id);
      return db.putReceipt(tx, 'HANDOFF_CREATE', h.taskId, user.Id, command, receipt.payloadHash, result);
    });
  }
  function transitionInput({ toState, result, reason, nextAction, dueAtUtc }) {
    if (!Object.hasOwn(TRANSITIONS, toState)) throw invalid('Invalid handoff state.');
    const data = {
      toState,
      result: boundedText(result, 'handoff result', { min: 1, max: 3000, optional: toState !== 'COMPLETED' }),
      reason: boundedText(reason, 'handoff reason', { optional: !['RETURNED', 'CANCELLED'].includes(toState) }),
      nextAction: boundedText(nextAction, 'handoff next action', { optional: !['RETURNED', 'REQUESTED'].includes(toState) }),
      dueAtUtc: dueAtUtc === undefined || dueAtUtc === null ? null : contracts.utc(dueAtUtc),
    };
    if (['RETURNED', 'REQUESTED'].includes(toState) && !data.dueAtUtc) throw invalid('Return or resubmission requires an explicit next due time.');
    if (toState !== 'COMPLETED' && data.result !== null) throw invalid('Only a completed handoff can record its result.');
    return data;
  }
  function authorizeTransition(user, row, sellers, toState) {
    assertCapability(user, 'tasks_view'); access.assertPortfolio(user, sellers, { active: true });
    if (['ACCEPTED', 'RETURNED', 'COMPLETED'].includes(toState)) {
      assertCapability(user, 'tasks_execute');
      const accountableActor = row.RecipientKind === 'INTERNAL' ? row.RecipientUserId : row.OwnerId;
      if (user.Id !== accountableActor) throw forbidden();
    } else if (!globalManager(user)) {
      assertCapability(user, 'tasks_execute');
      if (user.Id !== row.RequestedBy && user.Id !== row.OwnerId) throw forbidden();
    }
  }
  async function transitionHandoff({ actorId, handoffId, requestId, expectedRevision, toState, result, reason, nextAction, dueAtUtc }) {
    contracts.id(handoffId);
    const command = contracts.command({ requestId, expectedRevision }), input = transitionInput({ toState, result, reason, nextAction, dueAtUtc });
    return mutate('write', async tx => {
      const user = await access.actor(tx, actorId);
      // Read the immutable parent ID first, then lock the parent before its
      // child. Statement-scoped read committed avoids retaining a child shared
      // lock while another command already holds the parent update lock.
      const parent = (await tx.request().input('id', sql.VarChar(50), handoffId)
        .query('SELECT Id,TaskInstanceId FROM dbo.PemsTaskHandoffs WITH(READCOMMITTED) WHERE Id=@id;')).recordset[0];
      if (!parent || parent.Id !== handoffId) throw missing('Handoff not found.');
      const state = await task(tx, parent.TaskInstanceId);
      const row = (await tx.request().input('id', sql.VarChar(50), handoffId).input('task', sql.VarChar(50), state.task.Id)
        .query('SELECT * FROM dbo.PemsTaskHandoffs WITH(UPDLOCK,HOLDLOCK) WHERE Id=@id AND TaskInstanceId=@task;')).recordset[0];
      if (!row) throw missing('Handoff not found on its task.');
      authorizeTransition(user, row, state.sellers, toState);
      const receipt = await db.receipt(tx, 'HANDOFF_TRANSITION', row.Id, user.Id, command, { handoffId, ...input });
      if (receipt.replay) return receipt.replay;
      if (row.Revision !== expectedRevision) throw conflict('Handoff revision changed.');
      if (!TRANSITIONS[row.State]?.includes(toState)) throw conflict('This handoff transition is not allowed.');
      let ownerId = row.OwnerId;
      if (toState === 'ACCEPTED' && row.RecipientKind === 'INTERNAL') ownerId = row.RecipientUserId;
      if (toState === 'RETURNED') ownerId = row.RequestedBy;
      // Closing an abandoned handoff must remain possible for an authorized
      // requester/operator after its owner loses access. No new work is assigned.
      if (toState !== 'CANCELLED') await participant(tx, ownerId, state.sellers);
      if (toState === 'REQUESTED' && row.RecipientKind === 'INTERNAL') await participant(tx, row.RecipientUserId, state.sellers);
      const due = input.dueAtUtc || new Date(row.DueAtUtc).toISOString();
      const next = input.nextAction || row.NextAction, why = input.reason || row.Reason;
      const value = await childWrite(tx, state.task, 'CORE_HANDOFF_CHANGED', async () => {
        await tx.request().input('id', sql.VarChar(50), row.Id).input('revision', sql.Int, expectedRevision)
          .input('state', sql.VarChar(12), toState).input('owner', sql.VarChar(50), ownerId)
          .input('due', sql.DateTime2(3), new Date(due)).input('next', sql.NVarChar(2000), next)
          .input('reason', sql.NVarChar(2000), why).query(`
          UPDATE dbo.PemsTaskHandoffs SET State=@state,OwnerId=@owner,DueAtUtc=@due,NextAction=@next,Reason=@reason,
            Revision=Revision+1,UpdatedAtUtc=SYSUTCDATETIME() WHERE Id=@id AND Revision=@revision;`);
        await event(tx, row, user.Id, row.Revision + 1, row.State, toState,
          { ownerId, dueAtUtc: due, nextAction: next, reason: why, result: input.result });
        await db.audit(tx, { kind: 'HANDOFF', resourceId: row.Id, taskId: row.TaskInstanceId, actorId: user.Id,
          action: 'HANDOFF_' + toState, details: { revision: row.Revision + 1, fromState: row.State, toState, ownerId, resultHash: input.result ? contracts.hash(input.result) : null } });
        return { id: row.Id, taskId: row.TaskInstanceId, state: toState, revision: row.Revision + 1 };
      }, user.Id);
      return db.putReceipt(tx, 'HANDOFF_TRANSITION', row.Id, user.Id, command, receipt.payloadHash, value);
    });
  }
  async function listHandoffs({ actorId, taskId, page = 1, limit = 25 }) {
    contracts.id(taskId); const p = pagination(page, limit);
    return read(async tx => {
      const user = await access.actor(tx, actorId), state = await task(tx, taskId);
      assertCapability(user, 'tasks_view'); access.assertPortfolio(user, state.sellers);
      let fullView = true;
      try { authorizeTask(user, state, 'view'); } catch (err) {
        if (err.status !== 403) throw err;
        assertCapability(user, 'tasks_execute'); fullView = false;
      }
      const request = () => tx.request().input('task', sql.VarChar(50), taskId).input('actor', sql.VarChar(50), user.Id).input('full', sql.Bit, fullView);
      const filter = 'TaskInstanceId=@task AND (@full=1 OR RecipientUserId=@actor OR OwnerId=@actor OR RequestedBy=@actor)';
      const total = (await request().query('SELECT COUNT_BIG(*) total FROM dbo.PemsTaskHandoffs WHERE ' + filter + ';')).recordset[0].total;
      if (!fullView && Number(total) === 0) throw forbidden();
      const rows = (await request().input('skip', sql.Int, p.skip).input('take', sql.Int, p.limit).query(`
        SELECT * FROM dbo.PemsTaskHandoffs WHERE ${filter} ORDER BY Id OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY;`)).recordset;
      return { handoffs: rows.map(row => ({ id: row.Id, taskId: row.TaskInstanceId, itemId: row.ItemId,
        state: row.State, revision: row.Revision, requestedAction: row.RequestedAction,
        recipient: row.RecipientKind === 'INTERNAL' ? { kind: 'INTERNAL', userId: row.RecipientUserId }
          : { kind: 'EXTERNAL', externalName: row.ExternalName, externalReference: row.ExternalReference },
        ownerId: row.OwnerId, requestedBy: row.RequestedBy, dueAtUtc: new Date(row.DueAtUtc).toISOString(), nextAction: row.NextAction, reason: row.Reason })),
        pagination: { page, limit, total: Number(total) } };
    });
  }
  return { requestHandoff, transitionHandoff, listHandoffs };
}

module.exports = { TRANSITIONS, makeHandoffs };
