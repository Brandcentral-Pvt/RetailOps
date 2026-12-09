'use strict';
// Delivery is separate from task admission. Historical terminal receipts remain
// immutable; only blocked receipts captured by the new writer enter this queue.
async function up(pool,sql){
 const tx=new sql.Transaction(pool);await tx.begin();
 try{
 await tx.request().query(`
 IF OBJECT_ID('dbo.PemsR18FailureEscalations','U') IS NULL
 CREATE TABLE dbo.PemsR18FailureEscalations(
  RunId varchar(50) NOT NULL,SellerId varchar(50) NOT NULL,
  Status varchar(16) NOT NULL DEFAULT 'PENDING' CHECK(Status IN('PENDING','DELIVERED','COALESCED','MANAGER_REVIEW')),
  RecipientId varchar(50) NULL,NotificationId varchar(50) NULL,
  Reason varchar(100) NULL,CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),SettledAtUtc datetime2(3) NULL,
  PRIMARY KEY(RunId,SellerId),
  FOREIGN KEY(RunId,SellerId) REFERENCES dbo.PemsR18PortfolioWork(RunId,SellerId),
  CHECK((Status='PENDING' AND RecipientId IS NULL AND NotificationId IS NULL AND Reason IS NULL AND SettledAtUtc IS NULL)
   OR (Status IN('DELIVERED','COALESCED') AND RecipientId IS NOT NULL AND NotificationId IS NOT NULL AND Reason IS NULL AND SettledAtUtc IS NOT NULL)
   OR (Status='MANAGER_REVIEW' AND RecipientId IS NULL AND NotificationId IS NULL AND Reason IS NOT NULL AND SettledAtUtc IS NOT NULL))
 );
 IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsR18FailureEscalations') AND name='IX_R18FailureEscalationsPending')
 CREATE INDEX IX_R18FailureEscalationsPending ON dbo.PemsR18FailureEscalations(Status,CreatedAtUtc,RunId,SellerId);
 IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsR18FailureEscalations') AND name='UX_R18FailureEscalationsRecipient')
 CREATE UNIQUE INDEX UX_R18FailureEscalationsRecipient ON dbo.PemsR18FailureEscalations(RunId,RecipientId) WHERE Status='DELIVERED';
 `);
 await tx.request().query(`CREATE OR ALTER TRIGGER dbo.TR_R18FailureEscalation ON dbo.PemsR18FailureEscalations AFTER INSERT,UPDATE,DELETE AS
 BEGIN SET NOCOUNT ON;
 IF EXISTS(SELECT 1 FROM deleted d LEFT JOIN inserted i ON i.RunId=d.RunId AND i.SellerId=d.SellerId WHERE i.RunId IS NULL)
 THROW 54161,'Failure escalation history cannot be deleted.',1;
 IF EXISTS(SELECT 1 FROM inserted i JOIN deleted d ON d.RunId=i.RunId AND d.SellerId=i.SellerId
 WHERE d.Status<>'PENDING' OR i.Status='PENDING' OR i.CreatedAtUtc<>d.CreatedAtUtc)
 THROW 54161,'Settled failure escalation is immutable.',1;
 IF EXISTS(SELECT 1 FROM inserted i JOIN dbo.PemsR18PortfolioWork w ON w.RunId=i.RunId AND w.SellerId=i.SellerId
 LEFT JOIN deleted d ON d.RunId=i.RunId AND d.SellerId=i.SellerId
 WHERE w.State<>'BLOCKED' OR (d.RunId IS NULL AND i.Status<>'PENDING'))
 THROW 54161,'Only blocked seller receipts can enter escalation.',1;
 IF EXISTS(SELECT 1 FROM inserted i WHERE i.Status='DELIVERED' AND NOT EXISTS(
 SELECT 1 FROM dbo.Notifications n WHERE n.Id=i.NotificationId AND n.RecipientId=i.RecipientId
 AND n.ReferenceModel='TaskAutomationFailure' AND n.ReferenceId=i.RunId AND n.Type='TASK_AUTOMATION_FAILURE'))
 THROW 54161,'Delivered escalation must match its private inbox notification.',1;
 IF EXISTS(SELECT 1 FROM inserted i WHERE i.Status='COALESCED' AND NOT EXISTS(
 SELECT 1 FROM dbo.PemsR18FailureEscalations x WHERE x.RunId=i.RunId AND x.RecipientId=i.RecipientId
 AND x.NotificationId=i.NotificationId AND x.Status='DELIVERED'))
 THROW 54161,'Coalesced escalation requires its original delivery receipt.',1;
 END;`);
 await tx.commit();
 }catch(e){await tx.rollback().catch(()=>{});throw e;}
}
module.exports={up};
