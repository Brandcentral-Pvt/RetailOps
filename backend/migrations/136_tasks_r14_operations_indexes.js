'use strict';
// Add only narrow read indexes. Preserve every canonical and legacy record.
async function up(pool,sql){
 const tx=new sql.Transaction(pool);await tx.begin();
 try{
 const q=s=>tx.request().query(s);
 await q(`
 IF OBJECT_ID('dbo.PemsR13Assignments','U') IS NULL THROW 53600,'R14 requires R13 migration.',1;
 IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsTaskInstances') AND name='IX_R14CanonicalAssignee')
 CREATE INDEX IX_R14CanonicalAssignee ON dbo.PemsTaskInstances(AssignedTo,Status,DueDate,Id) INCLUDE(ReplacementVersionId,ReviewerId,Priority,ReplacementRevision) WHERE ReplacementVersionId IS NOT NULL;
 IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsTaskInstances') AND name='IX_R14CanonicalReviewer')
 CREATE INDEX IX_R14CanonicalReviewer ON dbo.PemsTaskInstances(ReviewerId,Status,DueDate,Id) INCLUDE(ReplacementVersionId,AssignedTo,Priority,ReplacementRevision) WHERE ReplacementVersionId IS NOT NULL;
 IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsTaskInstances') AND name='IX_R14CanonicalVersion')
 CREATE INDEX IX_R14CanonicalVersion ON dbo.PemsTaskInstances(ReplacementVersionId,Status,DueDate,Id) INCLUDE(AssignedTo,ReviewerId,Priority,ReplacementRevision) WHERE ReplacementVersionId IS NOT NULL;
 IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsR5VerificationJobs') AND name='IX_R14R5TaskState')
 CREATE INDEX IX_R14R5TaskState ON dbo.PemsR5VerificationJobs(TaskInstanceId,State) INCLUDE(NextAttemptAtUtc,DeadlineAtUtc,LeaseUntilUtc,RuntimeEpoch);
 IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsR6VerificationJobs') AND name='IX_R14R6TaskState')
 CREATE INDEX IX_R14R6TaskState ON dbo.PemsR6VerificationJobs(TaskInstanceId,State) INCLUDE(NextAttemptAtUtc,DeadlineAtUtc,LeaseUntilUtc,RuntimeEpoch);
 IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsR10FollowupEvents') AND name='IX_R14PoLatest')
 CREATE INDEX IX_R14PoLatest ON dbo.PemsR10FollowupEvents(FollowupId,SequenceNo DESC);
 IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsR13DeliveryEvents') AND name='IX_R14ReportDeliveryLatest')
 CREATE INDEX IX_R14ReportDeliveryLatest ON dbo.PemsR13DeliveryEvents(ArtifactId,SequenceNumber DESC) INCLUDE(Kind,CreatedAtUtc);
 `);
 await tx.commit();
 }catch(e){await tx.rollback().catch(()=>{});throw e;}
}
module.exports={up};
