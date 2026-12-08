'use strict';

// A seller may grant access to several people, but automatic work needs one
// explicitly approved employee and reviewing supervisor. No arbitrary backfill
// is attempted for ambiguous existing seller memberships.
async function up(pool) {
  const { columnTypeDdl } = require('./_helpers');
  const sellerType = await columnTypeDdl(pool, 'Sellers', 'Id');
  const userType = await columnTypeDdl(pool, 'Users', 'Id');
  const valid = type => typeof type === 'string' && /^(?:n?varchar|n?char)\([1-9]\d{0,3}\)$/i.test(type);
  if (!valid(sellerType) || !valid(userType)) throw new Error('Migration 154: seller and user identities are unavailable.');

  const collation = async (table, column) => {
    const row = (await pool.request().input('table', require('mssql').NVarChar(128), table)
      .input('column', require('mssql').NVarChar(128), column).query(`
      SELECT c.collation_name AS collationName
      FROM sys.columns c JOIN sys.tables t ON t.object_id=c.object_id
      WHERE t.schema_id=SCHEMA_ID('dbo') AND t.name=@table AND c.name=@column;`)).recordset[0];
    if (!row || !/^[A-Za-z0-9_]+$/.test(row.collationName || '')) {
      throw new Error('Migration 154: could not validate identity collation.');
    }
    return row.collationName;
  };
  const sellerCollation = await collation('Sellers','Id');
  const userCollation = await collation('Users','Id');
  await pool.request().query(`
    IF OBJECT_ID('dbo.SellerTaskOwners','U') IS NULL
    BEGIN
      CREATE TABLE dbo.SellerTaskOwners (
        SellerId ${sellerType} COLLATE ${sellerCollation} NOT NULL PRIMARY KEY
          REFERENCES dbo.Sellers(Id),
        AssigneeId ${userType} COLLATE ${userCollation} NOT NULL
          REFERENCES dbo.Users(Id),
        ReviewerId ${userType} COLLATE ${userCollation} NOT NULL
          REFERENCES dbo.Users(Id),
        UpdatedBy ${userType} COLLATE ${userCollation} NOT NULL
          REFERENCES dbo.Users(Id),
        UpdatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
        CONSTRAINT CK_SellerTaskOwners_Separate CHECK (AssigneeId<>ReviewerId)
      );
    END;
    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.SellerTaskOwners')
      AND name='IX_SellerTaskOwners_Assignee')
      CREATE INDEX IX_SellerTaskOwners_Assignee ON dbo.SellerTaskOwners(AssigneeId,ReviewerId);
  `);
}
module.exports = { up };
