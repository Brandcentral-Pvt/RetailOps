'use strict';

// Durable delivery decisions survive dismissal of the inbox notification.
// No seller, ASIN or financial evidence is copied into the inbox.
async function up(pool,sql){
 const tx=new sql.Transaction(pool);await tx.begin();
 try{
 await tx.request().query(`
 IF OBJECT_ID('dbo.RulesV2AlertDeliveries','U') IS NULL
 CREATE TABLE dbo.RulesV2AlertDeliveries(
  RunId varchar(50) NOT NULL REFERENCES dbo.RulesV2Runs(Id),
  RuleId varchar(50) NOT NULL,RuleVersion int NOT NULL,
  RecipientId varchar(50) NOT NULL,
  RecipientKind varchar(16) NOT NULL CHECK(RecipientKind IN('RUN_ACTOR','TASK_ASSIGNEE','TASK_REVIEWER')),
  Severity varchar(8) NOT NULL CHECK(Severity IN('INFO','WARNING','CRITICAL')),
  Status varchar(16) NOT NULL CHECK(Status IN('CREATED','NO_MATCH','BELOW_THRESHOLD','COOLDOWN')),
  NotificationId varchar(50) NULL,CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
  PRIMARY KEY(RunId,RecipientId,RecipientKind),
  FOREIGN KEY(RuleId,RuleVersion) REFERENCES dbo.RulesV2Versions(RuleId,Version),
  CHECK((Status='CREATED' AND NotificationId IS NOT NULL) OR (Status<>'CREATED' AND NotificationId IS NULL)),
  CHECK(RecipientKind='RUN_ACTOR' OR Status='CREATED')
 );
 IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.RulesV2AlertDeliveries') AND name='IX_RulesV2AlertCooldown')
 CREATE INDEX IX_RulesV2AlertCooldown ON dbo.RulesV2AlertDeliveries(RuleId,RuleVersion,RecipientId,RecipientKind,CreatedAtUtc DESC) WHERE Status='CREATED';
 `);
 await tx.request().query(`CREATE OR ALTER TRIGGER dbo.TR_RulesV2AlertDelivery ON dbo.RulesV2AlertDeliveries AFTER INSERT,UPDATE,DELETE AS
 BEGIN SET NOCOUNT ON;
 IF EXISTS(SELECT 1 FROM deleted) THROW 54160,'Alert delivery history is immutable.',1;
 IF EXISTS(SELECT 1 FROM inserted i JOIN dbo.RulesV2Runs r ON r.Id=i.RunId
 JOIN dbo.RulesV2Versions v ON v.RuleId=r.RuleId AND v.Version=r.RuleVersion
 WHERE r.Status<>'RUNNING' OR i.RuleId<>r.RuleId OR i.RuleVersion<>r.RuleVersion
  OR JSON_QUERY(v.ConfigJson,'$.alert') IS NULL
  OR ISNULL(JSON_VALUE(v.ConfigJson,'$.alert.severity'),'')<>i.Severity
  OR (i.RecipientKind='RUN_ACTOR' AND i.RecipientId<>r.ActorId)
  OR (i.RecipientKind<>'RUN_ACTOR' AND (ISNULL(JSON_VALUE(v.ConfigJson,'$.action'),'')<>'CREATE_TASK'
   OR ISNULL(JSON_VALUE(v.ConfigJson,'$.alert.notifyTaskTeam'),'false')<>'true')))
 THROW 54160,'Alert delivery must match the running approved version.',1;
 END;`);
 await tx.commit();
 }catch(e){await tx.rollback().catch(()=>{});throw e;}
}
module.exports={up};
