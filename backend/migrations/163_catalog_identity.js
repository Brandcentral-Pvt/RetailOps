'use strict';

// Preserve every historical record and its foreign keys. Only the earliest
// catalog ID in each seller/code identity participates in the unique index.
// Flagged legacy duplicates remain visible for explicit remediation.
async function up(pool, sql) {
  const tx = new sql.Transaction(pool);
  await tx.begin();
  try {
    await tx.request().query(`
      SET ANSI_NULLS ON; SET ANSI_PADDING ON; SET ANSI_WARNINGS ON;
      SET ARITHABORT ON; SET CONCAT_NULL_YIELDS_NULL ON; SET QUOTED_IDENTIFIER ON;
      SET NUMERIC_ROUNDABORT OFF;
      IF COL_LENGTH('dbo.Asins','CatalogIdentityKey') IS NULL
        ALTER TABLE dbo.Asins ADD CatalogIdentityKey AS CONVERT(nvarchar(30),UPPER(LTRIM(RTRIM(AsinCode)))) PERSISTED;
      IF COL_LENGTH('dbo.Asins','CatalogIdentityDuplicate') IS NULL
        ALTER TABLE dbo.Asins ADD CatalogIdentityDuplicate bit NOT NULL
          CONSTRAINT DF_Asins_CatalogIdentityDuplicate DEFAULT(0) WITH VALUES;
    `);
    await tx.request().query(`
      SET ANSI_NULLS ON; SET ANSI_PADDING ON; SET ANSI_WARNINGS ON;
      SET ARITHABORT ON; SET CONCAT_NULL_YIELDS_NULL ON; SET QUOTED_IDENTIFIER ON;
      SET NUMERIC_ROUNDABORT OFF;
      IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.Asins') AND name='UX_Asins_CatalogIdentity')
      BEGIN
        ;WITH Ranked AS (
          SELECT Id, ROW_NUMBER() OVER(PARTITION BY SellerId,CatalogIdentityKey ORDER BY Id) AS rn
          FROM dbo.Asins WITH (TABLOCKX,HOLDLOCK)
        )
        UPDATE a SET CatalogIdentityDuplicate=CASE WHEN r.rn=1 THEN 0 ELSE 1 END
          FROM dbo.Asins a JOIN Ranked r ON r.Id=a.Id;
        CREATE UNIQUE INDEX UX_Asins_CatalogIdentity
          ON dbo.Asins(SellerId,CatalogIdentityKey) WHERE CatalogIdentityDuplicate=0;
      END
    `);
    await tx.commit();
  } catch (error) {
    await tx.rollback();
    throw error;
  }
}
module.exports = { up };
