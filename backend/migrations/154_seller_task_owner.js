'use strict';

// A seller may grant access to several people, but automatic work needs one
// explicitly approved employee and reviewing supervisor. No arbitrary backfill
// is attempted for ambiguous existing seller memberships.
async function up(pool) {
  // Do not import the application DB singleton here. Migration callers already
  // provide a SQL pool and the isolated seller SQL test deliberately installs
  // its driver outside backend/node_modules.
  async function columnTypeDdl(table, column) {
    const row = (await pool.request().input('table', table).input('column', column).query(`
      SELECT ty.name AS typeName, c.max_length AS bytes
      FROM sys.columns c JOIN sys.types ty ON ty.user_type_id=c.user_type_id
      JOIN sys.tables t ON t.object_id=c.object_id
      WHERE t.schema_id=SCHEMA_ID('dbo') AND t.name=@table AND c.name=@column;`)).recordset[0];
    if (!row || !['varchar','nvarchar','char','nchar'].includes(row.typeName) ||
        !Number.isInteger(row.bytes) || row.bytes<1) return null;
    const width = row.typeName.startsWith('n') ? row.bytes / 2 : row.bytes;
    return Number.isInteger(width) && width > 0 ? `${row.typeName}(${width})` : null;
  }
  const sellerType = await columnTypeDdl('Sellers', 'Id');
  const userType = await columnTypeDdl('Users', 'Id');
  const valid = type => typeof type === 'string' && /^(?:n?varchar|n?char)\([1-9]\d{0,3}\)$/i.test(type);
  if (!valid(sellerType) || !valid(userType)) throw new Error('Migration 154: seller and user identities are unavailable.');

  const collation = async (table, column) => {
    const row = (await pool.request().input('table', table).input('column', column).query(`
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
