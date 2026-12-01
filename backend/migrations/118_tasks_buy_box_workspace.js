'use strict';
// Dedicated observations and actions; no changes to existing catalog winner
// semantics, schedules or legacy OOS data. All new task rows append-only.
async function up(pool,sql){
  const tx=new sql.Transaction(pool);await tx.begin();
  try{
    const q=s=>tx.request().query(s);
    await q(`
      IF OBJECT_ID('dbo.PemsReplacementWriteGrants','U') IS NULL THROW 51800,'Migration 117 is required.',1;
      IF OBJECT_ID('dbo.PemsBbxObservations','U') IS NULL BEGIN
        CREATE TABLE dbo.PemsBbxObservations(
          Id varchar(50) PRIMARY KEY,RunId varchar(50) NOT NULL,RequestId varchar(50) NOT NULL,
          SellerId varchar(50) NOT NULL,CatalogId varchar(50) NOT NULL,AsinCode nvarchar(100) NOT NULL,
          Marketplace varchar(50) NOT NULL,ContextKey varchar(40) NOT NULL,Provider varchar(40) NOT NULL,
          Kind varchar(30) NOT NULL CHECK(Kind IN('MARKED_WINNER','NO_FEATURED_OFFER','UNKNOWN')),
          WinnerMerchantId varchar(50) NULL,WinnerName nvarchar(200) NULL,Price decimal(18,2) NULL,Currency varchar(3) NULL,
          Diagnostic varchar(50) NOT NULL,ReceivedAtUtc datetime2(3) NOT NULL,ObservedAtUtc datetime2(3) NULL,
          PayloadHash char(64) NOT NULL,RecordedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
          UNIQUE(RunId,CatalogId),CHECK(ObservedAtUtc IS NULL OR ObservedAtUtc<=ReceivedAtUtc));
        CREATE INDEX IX_PemsBbxObservation_Latest ON dbo.PemsBbxObservations(SellerId,Marketplace,CatalogId,AsinCode,ContextKey,ReceivedAtUtc DESC,Id DESC)
          INCLUDE(ObservedAtUtc,Kind,WinnerMerchantId,WinnerName,Price,Currency,Diagnostic);
      END;
      IF OBJECT_ID('dbo.PemsBbxItemActions','U') IS NULL BEGIN
        CREATE TABLE dbo.PemsBbxItemActions(
          Id varchar(50) PRIMARY KEY,TaskInstanceId varchar(50) NOT NULL,ItemId varchar(50) NOT NULL,
          ObservationId varchar(50) NULL,ObservedState varchar(30) NOT NULL CHECK(ObservedState IN('WON','LOST','NO_FEATURED_OFFER','UNKNOWN')),
          Reason varchar(30) NOT NULL CHECK(Reason IN('UNKNOWN','INVENTORY','PRICE','LISTING','ELIGIBILITY','FULFILLMENT','OTHER')),
          Disposition varchar(30) NOT NULL CHECK(Disposition IN('INVESTIGATING','ACTION_TAKEN','WAITING_SELLER','WAITING_MANAGER')),
          Note nvarchar(2000) NOT NULL,EvidenceId varchar(50) NULL,ActorId varchar(50) NOT NULL,
          IncidentId varchar(50) NULL,TaskRevision int NOT NULL,CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
          FOREIGN KEY(TaskInstanceId) REFERENCES dbo.PemsTaskInstances(Id),
          FOREIGN KEY(ItemId) REFERENCES dbo.PemsTaskCatalogItems(Id),
          FOREIGN KEY(ObservationId) REFERENCES dbo.PemsBbxObservations(Id),
          FOREIGN KEY(EvidenceId) REFERENCES dbo.PemsEvidence(Id),
          FOREIGN KEY(IncidentId) REFERENCES dbo.PemsTaskIncidents(Id));
        CREATE INDEX IX_PemsBbxActions_Latest ON dbo.PemsBbxItemActions(TaskInstanceId,ItemId,TaskRevision DESC,Id DESC)
          INCLUDE(ObservationId,ObservedState,Reason,Disposition,ActorId,IncidentId,CreatedAtUtc);
      END;
      IF OBJECT_ID('dbo.PemsBbxSubmissionItems','U') IS NULL BEGIN
        CREATE TABLE dbo.PemsBbxSubmissionItems(
          SubmissionId varchar(50) NOT NULL,TaskInstanceId varchar(50) NOT NULL,ItemId varchar(50) NOT NULL,
          ObservationId varchar(50) NULL,ActionId varchar(50) NULL,Outcome varchar(30) NOT NULL CHECK(Outcome IN('WON','LOST','NO_FEATURED_OFFER','UNKNOWN','EXCLUDED')),
          PRIMARY KEY(SubmissionId,ItemId),FOREIGN KEY(SubmissionId) REFERENCES dbo.PemsReplacementSubmissions(Id),
          FOREIGN KEY(TaskInstanceId) REFERENCES dbo.PemsTaskInstances(Id),
          FOREIGN KEY(ItemId) REFERENCES dbo.PemsTaskCatalogItems(Id),FOREIGN KEY(ObservationId) REFERENCES dbo.PemsBbxObservations(Id),
          FOREIGN KEY(ActionId) REFERENCES dbo.PemsBbxItemActions(Id));
      END;
    `);
    await q(`CREATE OR ALTER TRIGGER dbo.TR_PemsBbxObservation_Immutable ON dbo.PemsBbxObservations AFTER UPDATE,DELETE AS
      BEGIN SET NOCOUNT ON; IF EXISTS(SELECT 1 FROM deleted) THROW 51801,'Buy Box observations are immutable.',1; END;`);
    await q(`CREATE OR ALTER TRIGGER dbo.TR_PemsBbxAction_Integrity ON dbo.PemsBbxItemActions AFTER INSERT,UPDATE,DELETE AS
      BEGIN SET NOCOUNT ON;
        IF EXISTS(SELECT 1 FROM deleted) THROW 51802,'Buy Box actions are immutable.',1;
        IF EXISTS(SELECT 1 FROM inserted a
          LEFT JOIN dbo.PemsTaskCatalogItems i ON i.Id=a.ItemId AND i.TaskInstanceId=a.TaskInstanceId AND i.SignalCode='BUY_BOX'
          LEFT JOIN dbo.PemsBbxObservations o ON o.Id=a.ObservationId AND o.SellerId=i.SellerId AND o.CatalogId=i.CatalogId AND o.Marketplace=i.Marketplace AND o.AsinCode=i.AsinCode
          LEFT JOIN dbo.PemsEvidence e ON e.Id=a.EvidenceId AND e.TaskInstanceId=a.TaskInstanceId
          LEFT JOIN dbo.PemsTaskIncidents c ON c.Id=a.IncidentId AND c.SellerId=i.SellerId AND c.CatalogId=i.CatalogId AND c.Marketplace=i.Marketplace AND c.SignalCode=i.SignalCode
          WHERE i.Id IS NULL OR (a.ObservationId IS NOT NULL AND o.Id IS NULL) OR (a.EvidenceId IS NOT NULL AND e.Id IS NULL) OR (a.IncidentId IS NOT NULL AND c.Id IS NULL)
            OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g WHERE g.TaskInstanceId=a.TaskInstanceId AND g.TransactionId=CURRENT_TRANSACTION_ID()))
          THROW 51803,'Buy Box action identity or transaction invalid.',1;
      END;`);
    await q(`CREATE OR ALTER TRIGGER dbo.TR_PemsBbxSubmission_Integrity ON dbo.PemsBbxSubmissionItems AFTER INSERT,UPDATE,DELETE AS
      BEGIN SET NOCOUNT ON;
        IF EXISTS(SELECT 1 FROM deleted) THROW 51804,'Buy Box submission items are immutable.',1;
        IF EXISTS(SELECT 1 FROM inserted x
          LEFT JOIN dbo.PemsReplacementSubmissions s ON s.Id=x.SubmissionId AND s.TaskInstanceId=x.TaskInstanceId
          LEFT JOIN dbo.PemsTaskCatalogItems i ON i.Id=x.ItemId AND i.TaskInstanceId=x.TaskInstanceId AND i.SignalCode='BUY_BOX'
          LEFT JOIN dbo.PemsBbxObservations o ON o.Id=x.ObservationId AND o.SellerId=i.SellerId AND o.CatalogId=i.CatalogId AND o.Marketplace=i.Marketplace AND o.AsinCode=i.AsinCode
          LEFT JOIN dbo.PemsBbxItemActions a ON a.Id=x.ActionId AND a.ItemId=x.ItemId AND a.TaskInstanceId=x.TaskInstanceId
          WHERE s.Id IS NULL OR i.Id IS NULL OR (x.ObservationId IS NOT NULL AND o.Id IS NULL) OR (x.ActionId IS NOT NULL AND a.Id IS NULL)
            OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g WHERE g.TaskInstanceId=x.TaskInstanceId AND g.TransactionId=CURRENT_TRANSACTION_ID()))
          THROW 51805,'Buy Box submission identity or transaction invalid.',1;
      END;`);
    await tx.commit();
  }catch(e){await tx.rollback().catch(()=>{});throw e;}
}
module.exports={up};
