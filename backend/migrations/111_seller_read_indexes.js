'use strict';

// Read-only application changes do not depend on these indexes for correctness.
// Reuse equivalent unfiltered indexes, especially the wider ASIN covering
// indexes from migration 008, instead of installing duplicate count indexes.
const indexes = [
  {
    table: 'Sellers', name: 'IX_Sellers_Read_Name_Id', keys: ['Name', 'Id'],
    includes: ['Marketplace', 'IsActive', 'LastScrapedAt', 'CreatedAt', 'SellerId'],
  },
  { table: 'UserSellers', name: 'IX_UserSellers_Read_Seller_User', keys: ['SellerId', 'UserId'], includes: [] },
  { table: 'Asins', name: 'IX_Asins_Read_Seller_Status', keys: ['SellerId'], includes: ['Status'] },
];

async function ensureIndex(pool, spec) {
  const request = pool.request()
    .input('tableName', 'dbo.' + spec.table)
    .input('indexName', spec.name)
    .input('keys', JSON.stringify(spec.keys))
    .input('covers', JSON.stringify([...spec.keys, ...spec.includes]));
  const ddl = `CREATE INDEX [${spec.name}] ON dbo.[${spec.table}] (${spec.keys.map(k => `[${k}]`).join(',')})`
    + (spec.includes.length ? ` INCLUDE (${spec.includes.map(k => `[${k}]`).join(',')})` : '') + ';';
  await request.query(`
    SET XACT_ABORT ON;
    BEGIN TRY
      BEGIN TRANSACTION;
      DECLARE @lock int;
      EXEC @lock=sp_getapplock @Resource='retailops:seller-read-indexes-111',
        @LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=30000;
      IF @lock<0 THROW 51180,'Seller read index migration lock unavailable',1;
      DECLARE @objectId int=OBJECT_ID(@tableName,N'U');
      IF @objectId IS NULL THROW 51181,'Seller read index table missing',1;
      IF EXISTS (SELECT 1 FROM OPENJSON(@covers) C
        WHERE NOT EXISTS (SELECT 1 FROM sys.columns SC WHERE SC.object_id=@objectId AND SC.name=C.value))
        THROW 51182,'Seller read index column missing',1;
      IF NOT EXISTS (
        SELECT 1 FROM sys.indexes I
        WHERE I.object_id=@objectId AND I.type IN (1,2)
          AND I.has_filter=0 AND I.is_disabled=0 AND I.is_hypothetical=0
          AND NOT EXISTS (
            SELECT 1 FROM OPENJSON(@keys) K WHERE NOT EXISTS (
              SELECT 1 FROM sys.index_columns IC JOIN sys.columns C
                ON C.object_id=IC.object_id AND C.column_id=IC.column_id
              WHERE IC.object_id=I.object_id AND IC.index_id=I.index_id
                AND IC.key_ordinal=CONVERT(int,K.[key])+1 AND C.name=K.value
            )
          )
          AND NOT EXISTS (
            SELECT 1 FROM OPENJSON(@covers) K WHERE NOT EXISTS (
              SELECT 1 FROM sys.index_columns IC JOIN sys.columns C
                ON C.object_id=IC.object_id AND C.column_id=IC.column_id
              WHERE IC.object_id=I.object_id AND IC.index_id=I.index_id AND C.name=K.value
            )
          )
      )
      BEGIN
        IF EXISTS (SELECT 1 FROM sys.indexes WHERE object_id=@objectId AND name=@indexName)
          THROW 51183,'Existing seller read index has an incompatible definition',1;
        ${ddl}
      END;
      COMMIT TRANSACTION;
    END TRY
    BEGIN CATCH
      IF XACT_STATE()<>0 ROLLBACK TRANSACTION;
      THROW;
    END CATCH;
  `);
}

module.exports = {
  up: async pool => { for (const spec of indexes) await ensureIndex(pool, spec); },
};
