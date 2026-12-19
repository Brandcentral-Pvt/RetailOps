'use strict';
const { randomUUID } = require('node:crypto');
const security = require('./sellerSecurity');
const { managerRole } = require('./sellerReadService');
const { parseSellerCsv, SellerImportError, issuesCsv } = require('./sellerImportCsv');
const EXPIRES_HOURS = 24;
const MAX_PENDING_OWNER = 20;
const error = (code, message, status = 400) => new SellerImportError(code, message, status);
const problem = (column, code, message) => ({ column, code, message });
const jsonType = sql => sql.NVarChar(sql.MAX);
const JOB_COLUMNS = `Id,OwnerId,FileName,SourceSha256,Status,RowsJson,SummaryJson,ResultJson,MarketplacesJson,
 CONVERT(varchar(23),CreatedAt,126)+'Z' AS CreatedAt,
 CONVERT(varchar(23),ExpiresAt,126)+'Z' AS ExpiresAt,
 CASE WHEN CompletedAt IS NULL THEN NULL ELSE CONVERT(varchar(23),CompletedAt,126)+'Z' END AS CompletedAt`;

function assertImportAccess(user) {
  if (!security.has(user, 'seller_manage') || !security.globalUser(user)) throw security.deny('Seller imports require global seller management access.');
  const id = user?.Id || user?._id || user?.id;
  if (typeof id !== 'string' || !id || id.length > 50) throw error('authentication_required', 'Authentication required.', 401);
  return id;
}
function pagination(page = 1, limit = 50) {
  const number = (value, max, label) => {
    if (!['string', 'number'].includes(typeof value) || !/^\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value)) || Number(value) < 1 || Number(value) > max) throw error('invalid_pagination', `Invalid ${label}.`);
    return Number(value);
  };
  return { page: number(page, 1000000, 'page'), limit: number(limit, 100, 'page size') };
}
const validateId = id => {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9-]{1,50}$/.test(id)) throw error('import_not_found', 'Seller import not found.', 404);
  return id;
};
const fileName = name => {
  if (typeof name !== 'string' || !name.trim()) throw error('invalid_filename', 'Select a CSV file.');
  const clean = name.split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f]/g, '_').slice(0, 255);
  if (!/\.csv$/i.test(clean)) throw error('invalid_file_type', 'Select a CSV file.');
  return clean;
};
function summary(rows, createdCount = 0) {
  const invalidRows = rows.filter(row => row.errors.length).length;
  return { totalRows: rows.length, validRows: rows.length - invalidRows, invalidRows, errorCount: rows.reduce((total, row) => total + row.errors.length, 0), createdCount };
}
function assertBatchMarkets(user, batch) {
  for (const marketplace of JSON.parse(batch.MarketplacesJson)) security.assertMarket(user, marketplace);
}
function dto(batch, page = 1, limit = 50, includeRows = true) {
  const allRows = includeRows && batch.RowsJson ? JSON.parse(batch.RowsJson) : [];
  const result = batch.ResultJson ? JSON.parse(batch.ResultJson) : null;
  const value = {
    id: batch.Id, status: batch.Status, fileName: batch.FileName,
    createdAt: batch.CreatedAt, expiresAt: batch.ExpiresAt, completedAt: batch.CompletedAt,
    summary: JSON.parse(batch.SummaryJson), canConfirm: batch.Status === 'READY', result
  };
  if (includeRows) {
    const total = allRows.length, totalPages = Math.ceil(total / limit), effectivePage = Math.min(page, Math.max(1, totalPages));
    value.rows = allRows.slice((effectivePage - 1) * limit, effectivePage * limit).map(row => ({
      row: row.row, name: row.name, sellerId: row.sellerId, marketplace: row.marketplace, email: row.email,
      poCode: row.poCode || '', dfCode: row.dfCode || '', warehouseCode: row.warehouseCode || '',
      managers: row.managers || [], errors: row.errors || [], ...(row.createdSellerId ? { createdSellerId: row.createdSellerId } : {})
    }));
    value.pagination = { page: effectivePage, limit, total, totalPages };
  }
  return value;
}
async function expireOwned(pool, sql, owner) {
  await pool.request().input('owner', sql.VarChar(50), owner).query("UPDATE dbo.SellerImportBatches SET Status='EXPIRED',RowsJson=NULL,CompletedAt=SYSUTCDATETIME() WHERE OwnerId=@owner AND Status IN ('READY','INVALID') AND ExpiresAt<=SYSUTCDATETIME();");
}
async function readBatch(db, sql, owner, id, lock = false) {
  const row = (await db.request().input('owner', sql.VarChar(50), owner).input('id', sql.VarChar(50), validateId(id))
    .query(`SELECT ${JOB_COLUMNS} FROM dbo.SellerImportBatches ${lock ? 'WITH(UPDLOCK,HOLDLOCK)' : ''} WHERE Id=@id AND OwnerId=@owner;`)).recordset[0];
  if (!row) throw error('import_not_found', 'Seller import not found.', 404);
  return row;
}
async function transaction(pool, sql, fn) {
  const tx = new sql.Transaction(pool);
  await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try { const value = await fn(tx); await tx.commit(); return value; }
  catch (cause) { try { await tx.rollback(); } catch {} throw cause; }
}
async function freshOwner(tx, sql, ownerId, resolveProfile) {
  const row = (await tx.request().input('owner', sql.VarChar(50), ownerId).query(`
    SELECT U.Id,U.RoleId,U.IsActive,U.ExtraPermissions,U.ExcludedPermissions,U.ForcePasswordReset,U.PasswordExpiresAt,U.IsFirstLogin,U.SetupCompletedAt,
      R.Name AS RoleName,R.DisplayName AS RoleDisplayName,R.IsActive AS RoleActive
    FROM dbo.Users U WITH(UPDLOCK,HOLDLOCK) LEFT JOIN dbo.Roles R ON R.Id=U.RoleId WHERE U.Id=@owner;`)).recordset[0];
  if (!row?.IsActive || !row.RoleActive || row.ForcePasswordReset || (row.PasswordExpiresAt && new Date(row.PasswordExpiresAt) <= new Date()) || (row.IsFirstLogin && !row.SetupCompletedAt)) throw error('access_changed', 'Import access changed. Refresh your session before continuing.', 403);
  const resolve = resolveProfile || require('./accessProfileService').resolveAccessProfile;
  const profile = await resolve(row, tx);
  const user = { Id: row.Id, ...profile };
  assertImportAccess(user);
  return user;
}
async function validateRows(db, sql, user, sourceRows, { lock = false } = {}) {
  const rows = sourceRows.map(row => ({ ...row, errors: [...row.errors], managers: [] }));
  for (const row of rows) if (Object.hasOwn(security.MARKETPLACES, row.marketplace)) security.assertMarket(user, row.marketplace);
  const identities = rows.filter(row => row.sellerId && row.sellerId.length <= 100).map(row => ({ row: row.row, sellerId: row.sellerId }));
  if (identities.length) {
    // SQL collation and the global SellerId unique constraint define identity.
    // The locked confirm read also fences concurrent ordinary seller creation.
    const found = await db.request().input('rows', jsonType(sql), JSON.stringify(identities)).query(`
      SELECT incoming.RowNumber,incoming.SellerId,S.Id AS ExistingId,
        COUNT_BIG(*) OVER(PARTITION BY incoming.SellerId) AS DuplicateCount
      FROM OPENJSON(@rows) WITH(RowNumber int '$.row',SellerId nvarchar(100) '$.sellerId') incoming
      LEFT JOIN dbo.Sellers S ${lock ? 'WITH(UPDLOCK,HOLDLOCK)' : ''} ON S.SellerId=incoming.SellerId;`);
    const byRow = new Map(rows.map(row => [row.row, row]));
    for (const item of found.recordset) {
      const target = byRow.get(item.RowNumber);
      if (Number(item.DuplicateCount) > 1) target.errors.push(problem('sellerId', 'duplicate_in_file', 'This external seller ID appears more than once in the file. Keep one row.'));
      if (item.ExistingId) target.errors.push(problem('sellerId', 'seller_exists', 'This external seller ID already exists. Seller onboarding creates new sellers only.'));
    }
  }
  const validIds = [...new Set(rows.flatMap(row => row.managerIds).filter(id => id && id.length <= 50))];
  const validEmails = [...new Set(rows.flatMap(row => row.managerEmails).filter(email => email && email.length <= 255).map(email => email.toLowerCase()))];
  let people = [];
  if (validIds.length || validEmails.length) {
    people = (await db.request().input('ids', jsonType(sql), JSON.stringify(validIds)).input('emails', jsonType(sql), JSON.stringify(validEmails)).query(`
      SELECT U.Id,U.FirstName,U.LastName,U.Email,U.IsActive,R.Name AS RoleName,R.IsActive AS RoleActive
      FROM dbo.Users U ${lock ? 'WITH(UPDLOCK,HOLDLOCK)' : ''} LEFT JOIN dbo.Roles R ON R.Id=U.RoleId
      WHERE U.Id IN (SELECT value FROM OPENJSON(@ids)) OR LOWER(LTRIM(RTRIM(U.Email))) IN (SELECT value FROM OPENJSON(@emails));`)).recordset;
  }
  for (const row of rows) {
    const selected = new Map();
    for (const field of ['managerIds', 'managerEmails']) for (const reference of row[field]) {
      const matches = people.filter(person => String(field === 'managerIds' ? person.Id : person.Email || '').trim().toLowerCase() === reference.toLowerCase());
      if (matches.length !== 1) row.errors.push(problem(field, matches.length ? 'ambiguous_manager' : 'manager_not_found', `Manager ${field === 'managerIds' ? 'ID' : 'email'} "${reference}" must match exactly one account.`));
      else if (!matches[0].IsActive || !matches[0].RoleActive || !managerRole(matches[0])) row.errors.push(problem(field, 'manager_ineligible', `Manager "${reference}" is inactive or does not have an eligible manager role.`));
      else selected.set(matches[0].Id, matches[0]);
    }
    row.managers = [...selected.values()].map(person => ({ id: person.Id, name: [person.FirstName, person.LastName].filter(Boolean).join(' '), email: person.Email || '' }));
    if (row.managers.length > 500) row.errors.push(problem('managerIds', 'too_many_managers', 'A seller may have at most 500 manager assignments.'));
  }
  return rows;
}
async function stageImport({ pool, sql, user, fileName: inputName, csv }) {
  const owner = assertImportAccess(user), name = fileName(inputName), parsed = parseSellerCsv(csv);
  const markets = [...new Set(parsed.rows.map(row => row.marketplace).filter(value => Object.hasOwn(security.MARKETPLACES, value)))].sort();
  for (const market of markets) security.assertMarket(user, market);
  await expireOwned(pool, sql, owner);
  const rows = await validateRows(pool, sql, user, parsed.rows), counts = summary(rows), id = randomUUID();
  return transaction(pool, sql, async tx => {
    const quota = await tx.request().input('owner', sql.VarChar(50), owner).query("SELECT COUNT_BIG(*) AS n FROM dbo.SellerImportBatches WITH(UPDLOCK,HOLDLOCK) WHERE OwnerId=@owner AND Status IN ('READY','INVALID');");
    if (Number(quota.recordset[0].n) >= MAX_PENDING_OWNER) throw error('pending_import_limit', 'You have 20 pending seller imports. Cancel an older preview before uploading another file.', 429);
    await tx.request().input('id', sql.VarChar(50), id).input('owner', sql.VarChar(50), owner).input('name', sql.NVarChar(255), name)
      .input('hash', sql.Char(64), parsed.sourceSha256).input('status', sql.VarChar(16), counts.invalidRows ? 'INVALID' : 'READY')
      .input('rows', jsonType(sql), JSON.stringify(rows)).input('summary', jsonType(sql), JSON.stringify(counts)).input('markets', sql.NVarChar(500), JSON.stringify(markets))
      .input('hours', sql.Int, EXPIRES_HOURS).query(`INSERT dbo.SellerImportBatches(Id,OwnerId,FileName,SourceSha256,Status,RowsJson,SummaryJson,MarketplacesJson,CreatedAt,ExpiresAt)
        VALUES(@id,@owner,@name,@hash,@status,@rows,@summary,@markets,SYSUTCDATETIME(),DATEADD(hour,@hours,SYSUTCDATETIME()));`);
    return dto(await readBatch(tx, sql, owner, id));
  });
}
async function getImport({ pool, sql, user, id, page, limit }) {
  const owner = assertImportAccess(user), paging = pagination(page, limit);
  await expireOwned(pool, sql, owner);
  const batch = await readBatch(pool, sql, owner, id); assertBatchMarkets(user, batch);
  return dto(batch, paging.page, paging.limit);
}
async function listImports({ pool, sql, user, page, limit }) {
  const owner = assertImportAccess(user), paging = pagination(page, limit);
  await expireOwned(pool, sql, owner);
  const request = pool.request().input('owner', sql.VarChar(50), owner).input('page', sql.Int, paging.page).input('limit', sql.Int, paging.limit);
  let predicate = 'OwnerId=@owner';
  const allowed = security.marketScope(user);
  if (allowed) {
    request.input('markets', sql.NVarChar(500), JSON.stringify(allowed));
    predicate += ' AND NOT EXISTS(SELECT 1 FROM OPENJSON(MarketplacesJson) M WHERE M.value NOT IN (SELECT value FROM OPENJSON(@markets)))';
  }
  const result = await request.query(`DECLARE @total int=(SELECT COUNT(*) FROM dbo.SellerImportBatches WHERE ${predicate});
    DECLARE @pages int=CEILING(CONVERT(float,@total)/@limit);
    SET @page=CASE WHEN @pages=0 THEN 1 WHEN @page>@pages THEN @pages ELSE @page END;
    SELECT ${JOB_COLUMNS.replace('RowsJson,', '')} FROM dbo.SellerImportBatches WHERE ${predicate} ORDER BY CreatedAt DESC,Id DESC OFFSET ((@page-1)*@limit) ROWS FETCH NEXT @limit ROWS ONLY;
    SELECT @page AS page,@limit AS limit,@total AS total,@pages AS totalPages;`);
  return { items: result.recordsets[0].map(batch => dto(batch, 1, paging.limit, false)), pagination: result.recordsets[1][0] };
}
async function confirmImport({ pool, sql, user, id, resolveProfile }) {
  const owner = assertImportAccess(user); validateId(id);
  const outcome = await transaction(pool, sql, async tx => {
    const currentUser = await freshOwner(tx, sql, owner, resolveProfile);
    let batch = await readBatch(tx, sql, owner, id, true); assertBatchMarkets(currentUser, batch);
    if (batch.Status === 'COMPLETED') return { data: dto(batch), replayed: true };
    await tx.request().input('id', sql.VarChar(50), id).query("UPDATE dbo.SellerImportBatches SET Status='EXPIRED',RowsJson=NULL,CompletedAt=SYSUTCDATETIME() WHERE Id=@id AND Status IN ('READY','INVALID') AND ExpiresAt<=SYSUTCDATETIME();");
    batch = await readBatch(tx, sql, owner, id);
    if (batch.Status !== 'READY') return { rejected: error('import_not_ready', 'Only a valid, unexpired preview can be confirmed.', 409), data: dto(batch) };
    const reviewedRows = JSON.parse(batch.RowsJson);
    const rows = await validateRows(tx, sql, currentUser, reviewedRows, { lock: true });
    for (let index = 0; index < rows.length; index++) {
      const reviewed = (reviewedRows[index].managers || []).map(manager => manager.id).sort();
      const resolved = rows[index].managers.map(manager => manager.id).sort();
      if (JSON.stringify(reviewed) !== JSON.stringify(resolved)) rows[index].errors.push(problem('managerIds', 'manager_assignment_changed', 'The resolved manager accounts changed after preview. Upload the file again to review the new assignments.'));
    }
    const counts = summary(rows);
    if (counts.invalidRows) {
      await tx.request().input('id', sql.VarChar(50), id).input('rows', jsonType(sql), JSON.stringify(rows)).input('summary', jsonType(sql), JSON.stringify(counts))
        .query("UPDATE dbo.SellerImportBatches SET Status='INVALID',RowsJson=@rows,SummaryJson=@summary WHERE Id=@id;");
      return { rejected: error('onboarding_validation_changed', 'Seller identities or manager assignments changed after preview. Review the updated errors and upload a corrected file.', 409), data: dto(await readBatch(tx, sql, owner, id)) };
    }
    // Match the existing seller write path's 24-character internal identifiers.
    const created = rows.map(row => ({ ...row, createdSellerId: randomUUID().replace(/-/g, '').slice(0, 24) }));
    await tx.request().input('rows', jsonType(sql), JSON.stringify(created)).query(`
      INSERT dbo.Sellers(Id,Name,SellerId,Marketplace,Email,PoCode,DfCode,WarehouseCode,IsActive,IsPriority,[Plan],ScrapeLimit,LiveSyncEnabled,CreatedAt,UpdatedAt)
      SELECT Id,Name,SellerId,Marketplace,NULLIF(Email,''),NULLIF(PoCode,''),NULLIF(DfCode,''),NULLIF(WarehouseCode,''),1,0,'Starter',100,0,dbo.GetEnvDate(),dbo.GetEnvDate()
      FROM OPENJSON(@rows) WITH(Id varchar(50) '$.createdSellerId',Name nvarchar(255) '$.name',SellerId nvarchar(100) '$.sellerId',Marketplace nvarchar(50) '$.marketplace',Email nvarchar(255) '$.email',PoCode nvarchar(100) '$.poCode',DfCode nvarchar(100) '$.dfCode',WarehouseCode nvarchar(255) '$.warehouseCode');
      INSERT dbo.UserSellers(UserId,SellerId)
      SELECT M.Id,R.Id FROM OPENJSON(@rows) WITH(Id varchar(50) '$.createdSellerId',Managers nvarchar(max) '$.managers' AS JSON) R
      CROSS APPLY OPENJSON(R.Managers) WITH(Id varchar(50) '$.id') M;`);
    const receipt = { createdCount: created.length, sellerIds: created.map(row => row.createdSellerId) };
    await tx.request().input('id', sql.VarChar(50), id).input('rows', jsonType(sql), JSON.stringify(created))
      .input('summary', jsonType(sql), JSON.stringify(summary(created, created.length))).input('result', jsonType(sql), JSON.stringify(receipt))
      .query("UPDATE dbo.SellerImportBatches SET Status='COMPLETED',RowsJson=@rows,SummaryJson=@summary,ResultJson=@result,CompletedAt=SYSUTCDATETIME() WHERE Id=@id;");
    return { data: dto(await readBatch(tx, sql, owner, id)), replayed: false };
  });
  if (outcome.rejected) { outcome.rejected.data = outcome.data; throw outcome.rejected; }
  return outcome;
}
async function cancelImport({ pool, sql, user, id }) {
  const owner = assertImportAccess(user); validateId(id);
  return transaction(pool, sql, async tx => {
    const batch = await readBatch(tx, sql, owner, id, true); assertBatchMarkets(user, batch);
    if (batch.Status === 'COMPLETED') throw error('import_completed', 'A completed import cannot be cancelled. Manage its sellers individually.', 409);
    if (['READY', 'INVALID'].includes(batch.Status)) await tx.request().input('id', sql.VarChar(50), id).query("UPDATE dbo.SellerImportBatches SET Status='CANCELLED',RowsJson=NULL,CompletedAt=SYSUTCDATETIME() WHERE Id=@id;");
    return dto(await readBatch(tx, sql, owner, id));
  });
}
async function errorReport({ pool, sql, user, id }) {
  const owner = assertImportAccess(user);
  await expireOwned(pool, sql, owner);
  const batch = await readBatch(pool, sql, owner, id); assertBatchMarkets(user, batch);
  const rows = batch.RowsJson ? JSON.parse(batch.RowsJson) : [];
  if (!rows.some(row => row.errors.length)) throw error('no_import_errors', 'This import has no retained validation errors.', 409);
  return { csv: issuesCsv(rows), fileName: `seller-import-${batch.Id}-errors.csv` };
}
module.exports = { stageImport, getImport, listImports, confirmImport, cancelImport, errorReport, assertImportAccess, pagination, EXPIRES_HOURS, MAX_PENDING_OWNER };
