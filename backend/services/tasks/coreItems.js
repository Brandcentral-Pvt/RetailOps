'use strict';

const contracts = require('./canonicalContracts');
const { conflict, missing, forbidden, pagination, error } = require('./corePersistence');

function makeItems({ sql, generateId, access, db, read, mutate, task, authorizeTask, childWrite, security }) {
  async function verifyReferences(tx, state, item) {
    const seller = state.sellers.find(row => row.Id === item.sellerId && row.MarketplaceSnapshot === item.marketplace);
    if (!seller || !seller.IsActive || security.market(seller.Marketplace) !== item.marketplace) throw forbidden();
    const identity = item.identity;
    const catalogId = identity.catalogId || (item.kind === 'PO_LINE' ? item.attributes.catalogId : null);
    if (catalogId) {
      const row = (await tx.request().input('id', sql.VarChar(50), catalogId).input('seller', sql.VarChar(50), item.sellerId).query(`
        SELECT Id,AsinCode FROM dbo.Asins WITH(HOLDLOCK)
        WHERE Id=@id AND SellerId=@seller AND Status='Active' AND ISNULL(SellerPauseOwned,0)=0;`)).recordset[0];
      if (!row || row.Id !== catalogId || (item.attributes.asinCode !== undefined && item.attributes.asinCode !== row.AsinCode)) {
        throw conflict('Catalog identity does not match the current seller and ASIN.');
      }
      if (item.attributes.parentCatalogId) {
        const parent = (await tx.request().input('id', sql.VarChar(50), item.attributes.parentCatalogId)
          .input('seller', sql.VarChar(50), item.sellerId).query('SELECT Id FROM dbo.Asins WITH(HOLDLOCK) WHERE Id=@id AND SellerId=@seller;')).recordset[0];
        if (!parent || parent.Id !== item.attributes.parentCatalogId) throw conflict('Parent catalog identity belongs to another seller or is unavailable.');
      }
    }
    if (item.kind === 'CASE' && item.attributes.linkedItemIds?.length) {
      const linked = item.attributes.linkedItemIds;
      const rows = (await tx.request().input('task', sql.VarChar(50), state.task.Id).input('seller', sql.VarChar(50), item.sellerId)
        .input('market', sql.VarChar(50), item.marketplace).input('ids', sql.NVarChar(sql.MAX), JSON.stringify(linked)).query(`
        SELECT Id FROM dbo.PemsTaskBusinessItems WITH(HOLDLOCK) WHERE TaskInstanceId=@task AND SellerId=@seller
          AND Marketplace=@market AND Id IN(SELECT value FROM OPENJSON(@ids));`)).recordset;
      if (rows.length !== linked.length || rows.some(row => !linked.includes(row.Id))) {
        throw conflict('Case links must refer to exact items on this task for the same seller and marketplace.');
      }
    }
    if (item.kind === 'ATTACHMENT') {
      const row = (await tx.request().input('id', sql.VarChar(50), identity.evidenceId).input('task', sql.VarChar(50), state.task.Id).query(`
        SELECT e.Id,b.ContentHash,e.FileName,e.MimeType,e.FileSize FROM dbo.PemsEvidence e WITH(HOLDLOCK)
        JOIN dbo.PemsReplacementEvidenceBlobs b ON b.EvidenceId=e.Id WHERE e.Id=@id AND e.TaskInstanceId=@task;`)).recordset[0];
      if (!row || row.Id !== identity.evidenceId || row.ContentHash !== identity.contentHash
        || (item.attributes.fileName !== undefined && item.attributes.fileName !== row.FileName)
        || (item.attributes.mediaType !== undefined && item.attributes.mediaType !== row.MimeType)
        || (item.attributes.byteSize !== undefined && item.attributes.byteSize !== Number(row.FileSize))) {
        throw conflict('Attachment must reference matching evidence already owned by this task.');
      }
    }
  }
  function persisted(row) {
    try {
      const value = contracts.item({ kind: row.Kind, sellerId: row.SellerId, marketplace: row.Marketplace,
        sourceAccountId: row.SourceAccountId, identity: JSON.parse(row.IdentityJson), attributes: JSON.parse(row.AttributesJson) });
      if (value.identityHash !== row.IdentityHash || JSON.stringify(value.value.identity) !== row.IdentityJson
        || JSON.stringify(value.value.attributes) !== row.AttributesJson) throw new Error('Item hash mismatch.');
      return value.value;
    } catch (cause) { throw Object.assign(error('TASKS_CORE_INTEGRITY', 'Stored business item failed its integrity check.'), { cause }); }
  }
  async function putItem({ actorId, taskId, itemId = null, requestId, expectedRevision, item }) {
    contracts.id(taskId); if (itemId !== null) contracts.id(itemId);
    const command = contracts.command({ requestId, expectedRevision }), d = contracts.item(item);
    return mutate('write', async tx => {
      const user = await access.actor(tx, actorId), state = await task(tx, taskId);
      authorizeTask(user, state, 'execute'); access.assertPortfolio(user, state.sellers, { active: true });
      if (!contracts.profile(state.task.ProfileKey).itemKinds.includes(d.value.kind)) throw conflict('This business item kind is not supported by the task profile.');
      let row;
      if (itemId) {
        row = (await tx.request().input('id', sql.VarChar(50), itemId).input('task', sql.VarChar(50), taskId)
          .query('SELECT * FROM dbo.PemsTaskBusinessItems WITH(UPDLOCK,HOLDLOCK) WHERE Id=@id AND TaskInstanceId=@task;')).recordset[0];
        if (!row || row.Id !== itemId || row.TaskInstanceId !== taskId) throw missing('Business item not found on this task.');
        persisted(row);
        if (row.IdentityHash !== d.identityHash) throw conflict('Business item identity cannot be changed or moved.');
      }
      // Current authority is resolved before checking the receipt. A retry is
      // not permission to read a result from a portfolio the user has lost.
      const kind = itemId ? 'ITEM_UPDATE' : 'ITEM_CREATE', resource = itemId || taskId;
      const receipt = await db.receipt(tx, kind, resource, user.Id, command, { taskId, itemId, item: d.value });
      if (receipt.replay) return receipt.replay;
      if (row ? row.Revision !== expectedRevision : expectedRevision !== 0) throw conflict('Business item revision changed.');
      await verifyReferences(tx, state, d.value);
      const id = itemId || generateId();
      const result = await childWrite(tx, state.task, 'CORE_ITEM_CHANGED', async () => {
        const request = tx.request().input('id', sql.VarChar(50), id).input('actor', sql.VarChar(50), user.Id)
          .input('attributes', sql.NVarChar(sql.MAX), JSON.stringify(d.value.attributes));
        if (row) {
          await request.input('revision', sql.Int, expectedRevision).query(`
            UPDATE dbo.PemsTaskBusinessItems SET AttributesJson=@attributes,Revision=Revision+1,UpdatedBy=@actor,UpdatedAtUtc=SYSUTCDATETIME()
            WHERE Id=@id AND Revision=@revision;`);
        } else {
          await request.input('task', sql.VarChar(50), taskId).input('seller', sql.VarChar(50), d.value.sellerId)
            .input('market', sql.VarChar(50), d.value.marketplace).input('kind', sql.VarChar(40), d.value.kind)
            .input('source', sql.NVarChar(100), d.value.sourceAccountId).input('identity', sql.NVarChar(sql.MAX), JSON.stringify(d.value.identity))
            .input('hash', sql.Char(64), d.identityHash).query(`
            INSERT dbo.PemsTaskBusinessItems(Id,TaskInstanceId,SellerId,Marketplace,Kind,SourceAccountId,IdentityJson,IdentityHash,AttributesJson,CreatedBy,UpdatedBy)
            VALUES(@id,@task,@seller,@market,@kind,@source,@identity,@hash,@attributes,@actor,@actor);`);
        }
        const revision = row ? row.Revision + 1 : 0;
        await db.audit(tx, { kind: 'ITEM', resourceId: id, taskId, actorId: user.Id, action: row ? 'BUSINESS_ITEM_UPDATED' : 'BUSINESS_ITEM_CREATED',
          details: { revision, identityHash: d.identityHash, contentHash: d.hash, itemKind: d.value.kind } });
        return { id, taskId, revision };
      });
      return db.putReceipt(tx, kind, resource, user.Id, command, receipt.payloadHash, result);
    });
  }
  async function listItems({ actorId, taskId, page = 1, limit = 25 }) {
    contracts.id(taskId); const p = pagination(page, limit);
    return read(async tx => {
      const user = await access.actor(tx, actorId), state = await task(tx, taskId); authorizeTask(user, state, 'view');
      const request = () => tx.request().input('task', sql.VarChar(50), taskId);
      const total = (await request().query('SELECT COUNT_BIG(*) total FROM dbo.PemsTaskBusinessItems WHERE TaskInstanceId=@task;')).recordset[0].total;
      const rows = (await request().input('skip', sql.Int, p.skip).input('take', sql.Int, p.limit).query(`
        SELECT * FROM dbo.PemsTaskBusinessItems WHERE TaskInstanceId=@task ORDER BY Id OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY;`)).recordset;
      return { items: rows.map(row => ({ id: row.Id, taskId: row.TaskInstanceId, revision: row.Revision, ...persisted(row) })),
        pagination: { page, limit, total: Number(total) } };
    });
  }
  return { putItem, listItems };
}

module.exports = { makeItems };
