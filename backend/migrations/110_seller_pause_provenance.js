'use strict';
// Provenance for seller-driven archive/restore. Old archived rows are never
// retroactively marked, because their previous status cannot be reconstructed.
module.exports={up:async pool=>pool.request().query(`
SET XACT_ABORT ON;
BEGIN TRY
 BEGIN TRANSACTION;
 DECLARE @lock int;
 EXEC @lock=sp_getapplock @Resource='retailops:seller-pause-110',@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=30000;
 IF @lock<0 THROW 51170,'Seller lifecycle migration lock unavailable',1;
 IF OBJECT_ID(N'dbo.Asins',N'U') IS NULL THROW 51171,'ASIN table missing',1;
 IF COL_LENGTH('dbo.Asins','SellerPauseOwned') IS NULL
  ALTER TABLE dbo.Asins ADD SellerPauseOwned bit NOT NULL CONSTRAINT DF_Asins_SellerPauseOwned DEFAULT(0);
 IF COL_LENGTH('dbo.Asins','SellerPausePreviousStatus') IS NULL
  ALTER TABLE dbo.Asins ADD SellerPausePreviousStatus nvarchar(50) NULL;
 COMMIT TRANSACTION;
END TRY
BEGIN CATCH
 IF XACT_STATE()<>0 ROLLBACK TRANSACTION;
 THROW;
END CATCH;
`)};
