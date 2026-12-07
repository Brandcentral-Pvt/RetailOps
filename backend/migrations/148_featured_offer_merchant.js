'use strict';

async function up(pool) {
  await pool.request().query(`
    IF COL_LENGTH('dbo.Asins', 'FeaturedOfferMerchantId') IS NULL
      ALTER TABLE dbo.Asins ADD FeaturedOfferMerchantId varchar(50) NULL;
    IF EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.Asins')
      AND name='BuyBoxWin' AND system_type_id=TYPE_ID('bit') AND is_nullable=0)
      ALTER TABLE dbo.Asins ALTER COLUMN BuyBoxWin bit NULL;
    IF OBJECT_ID('dbo.ScrapeJobHistory','U') IS NOT NULL
    BEGIN
      IF COL_LENGTH('dbo.ScrapeJobHistory','ParentLiveRunId') IS NULL
        ALTER TABLE dbo.ScrapeJobHistory ADD ParentLiveRunId varchar(50) NULL;
      IF COL_LENGTH('dbo.ScrapeJobHistory','ParentLiveLeaseToken') IS NULL
        ALTER TABLE dbo.ScrapeJobHistory ADD ParentLiveLeaseToken varchar(50) NULL;
    END;
  `);
}

module.exports = {up};
