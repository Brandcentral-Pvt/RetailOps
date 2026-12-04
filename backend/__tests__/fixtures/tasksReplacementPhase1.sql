
CREATE TABLE dbo.PemsTaskTemplates(Id varchar(50) PRIMARY KEY,Name nvarchar(200),Department nvarchar(50),SubTaskDefinitions nvarchar(max),IsActive bit NOT NULL,AutoAssign bit,NextScheduledDate datetime2,UpdatedAt datetime2);
CREATE TABLE dbo.PemsTaskInstances(
 Id varchar(50) PRIMARY KEY,InstanceCode varchar(30) UNIQUE,TemplateId varchar(50) REFERENCES dbo.PemsTaskTemplates(Id),SellerId varchar(50),SellerName nvarchar(200),
 AssignedTo varchar(50),AssigneeName nvarchar(200),ReviewerId varchar(50),ReviewerName nvarchar(200),Department nvarchar(100),Status varchar(30) NOT NULL,
 ReviewStatus varchar(30),Frequency varchar(20),Title nvarchar(500),Description nvarchar(max),Priority varchar(20),Target decimal(18,2),Achievement decimal(18,2),
 SLAStatus varchar(20),SLAHours int,DueDate datetime2,AssignedAt datetime2,Attachments nvarchar(max),Tags nvarchar(max),Source nvarchar(50),SourceId varchar(50),SourceRef nvarchar(100),
 Asins nvarchar(max),Category nvarchar(100),ViewDefinitionId varchar(50),ViewDefinitionSnapshot nvarchar(max),SubTaskCount int,ActivityCount int);
CREATE TABLE dbo.PemsTaskBrands(Id varchar(50) PRIMARY KEY,TaskInstanceId varchar(50) NOT NULL REFERENCES dbo.PemsTaskInstances(Id),SellerId varchar(50) NOT NULL,SellerName nvarchar(200),SortOrder int,UNIQUE(TaskInstanceId,SellerId));
CREATE TABLE dbo.PemsSubTasks(Id varchar(50) PRIMARY KEY,TaskInstanceId varchar(50) REFERENCES dbo.PemsTaskInstances(Id),SubTaskCode varchar(30),Title nvarchar(500),Description nvarchar(max),Status varchar(30),ExpectedOutput nvarchar(max),SortOrder int,WorkflowPhaseKey varchar(50));
CREATE TABLE dbo.PemsActivities(Id varchar(50) PRIMARY KEY,SubTaskId varchar(50),TaskInstanceId varchar(50) REFERENCES dbo.PemsTaskInstances(Id),StepNo int,Title nvarchar(500),Instructions nvarchar(max),ExpectedOutput nvarchar(max),SupportDocuments nvarchar(max),IsMandatory bit,EvidenceRequired bit,WorkflowActivityKey varchar(50),ActivityType varchar(50));
CREATE TABLE dbo.PemsTaskAuditLogs(Id varchar(50) PRIMARY KEY,TaskInstanceId varchar(50) REFERENCES dbo.PemsTaskInstances(Id),Action varchar(50),FromStatus varchar(30),ToStatus varchar(30),ActorId varchar(50),ActorName nvarchar(200),Details nvarchar(max));
CREATE TABLE dbo.PemsEvidence(Id varchar(50) PRIMARY KEY,TaskInstanceId varchar(50) REFERENCES dbo.PemsTaskInstances(Id));
CREATE TABLE dbo.PemsTaskReviews(Id varchar(50) PRIMARY KEY,TaskInstanceId varchar(50) REFERENCES dbo.PemsTaskInstances(Id));
CREATE TABLE dbo.Roles(Id varchar(50) PRIMARY KEY,Name nvarchar(50),DisplayName nvarchar(50),IsActive bit);
CREATE TABLE dbo.Users(Id varchar(50) PRIMARY KEY,RoleId varchar(50),IsActive bit,ExtraPermissions nvarchar(max),ExcludedPermissions nvarchar(max),ForcePasswordReset bit,PasswordExpiresAt datetime2,IsFirstLogin bit,SetupCompletedAt datetime2);
CREATE TABLE dbo.Permissions(Id varchar(50) PRIMARY KEY,Name varchar(100));
CREATE TABLE dbo.RolePermissions(RoleId varchar(50),PermissionId varchar(50));
CREATE TABLE dbo.UserSellers(UserId varchar(50),SellerId varchar(50),PRIMARY KEY(UserId,SellerId));
CREATE TABLE dbo.UserSupervisors(UserId varchar(50),SupervisorId varchar(50),PRIMARY KEY(UserId,SupervisorId));
CREATE TABLE dbo.Teams(Id varchar(50) PRIMARY KEY,Name nvarchar(200) NOT NULL,ManagerId varchar(50) NOT NULL);
CREATE TABLE dbo.TeamMembers(TeamId varchar(50),UserId varchar(50),Role nvarchar(30),PRIMARY KEY(TeamId,UserId));
CREATE TABLE dbo.UserBrandManagers(UserId varchar(50),BrandManagerId varchar(50));
CREATE TABLE dbo.Sellers(Id varchar(50) PRIMARY KEY,Name nvarchar(200),Marketplace varchar(50),IsActive bit);
CREATE TABLE dbo.Asins(Id varchar(50) PRIMARY KEY,SellerId varchar(50),AsinCode nvarchar(100),Brand nvarchar(255),Status varchar(30),SellerPauseOwned bit);
INSERT dbo.PemsTaskTemplates VALUES('legacy','Legacy','Ops','[]',1,1,SYSUTCDATETIME(),SYSUTCDATETIME()),('new','Replacement','Ops','[]',0,0,NULL,SYSUTCDATETIME());
INSERT dbo.PemsTaskInstances(Id,InstanceCode,TemplateId,Status) VALUES('old','TASK-OLD','legacy','APPROVED');
INSERT dbo.PemsEvidence VALUES('old-evidence','old'); INSERT dbo.PemsTaskReviews VALUES('old-review','old');
INSERT dbo.PemsTaskAuditLogs(Id,TaskInstanceId,Action) VALUES('old-audit','old','APPROVED');
INSERT dbo.Roles VALUES('admin-role','admin','Admin',1),('worker-role','brand_manager','Worker',1),('review-role','operational_manager','Reviewer',1);
INSERT dbo.Users(Id,RoleId,IsActive,ForcePasswordReset,IsFirstLogin) VALUES('admin','admin-role',1,0,0),('worker','worker-role',1,0,0),('reviewer','review-role',1,0,0);
INSERT dbo.Permissions VALUES('all','*'),('view','tasks_view'),('execute','tasks_execute'),('approve','tasks_approve');
INSERT dbo.RolePermissions VALUES('admin-role','all'),('worker-role','view'),('worker-role','execute'),('review-role','view'),('review-role','approve');
INSERT dbo.Sellers VALUES('s1','One','amazon.in',1),('s2','Two','amazon.in',1),('paused','Paused','amazon.in',0),('ajio','Ajio','ajio',1);
INSERT dbo.UserSellers VALUES('worker','s1'),('worker','s2'),('worker','paused'),('worker','ajio');
INSERT dbo.UserSupervisors VALUES('worker','reviewer');
INSERT dbo.Asins VALUES('a1','s1','SAME','Brand','Active',0),('a2','s2','SAME','Brand','Active',0),('a3','s1','ARCHIVED','Brand','Archived',0),('a4','paused','PAUSE','Brand','Active',0),('a5','ajio','OTHER','Brand','Active',0),('a6','s2','PROTECTED','Brand','Active',1);

-- Actual legacy createTemplate columns required by atomic Studio identity creation.
ALTER TABLE dbo.PemsTaskTemplates ADD TaskCode varchar(20) NULL,Description nvarchar(3000),Category varchar(30),Frequency varchar(20),CustomCron nvarchar(100),SLAHours int,TATHours int,Priority varchar(20),TargetType varchar(20),DefaultTarget decimal(18,2),ExpectedOutput nvarchar(500),ReviewerId varchar(50),AssigneeRole varchar(50),Activities nvarchar(max),Tags nvarchar(max),ReviewRequired bit,CriticalityScore int,EstimatedExecutionMinutes int,CreatedBy varchar(50),DueTime varchar(5),RunDays varchar(20),AssigneeUserIds nvarchar(max),BrandMode varchar(20);

CREATE UNIQUE INDEX UX_Test_TemplateCode ON dbo.PemsTaskTemplates(TaskCode) WHERE TaskCode IS NOT NULL;

-- Canonical typed activity output fields used by the Phase 3 read-only projection.
ALTER TABLE dbo.PemsActivities ADD OutputJson nvarchar(max) NULL,OutputRevision int NOT NULL DEFAULT 0,IsCompleted bit NOT NULL DEFAULT 0;
ALTER TABLE dbo.PemsEvidence ADD ActivityId varchar(50) NULL;

-- Columns present in the canonical production schema; fixture additions only.
ALTER TABLE dbo.PemsTaskInstances ADD AcceptedAt datetime2,StartedAt datetime2,SubmittedAt datetime2,UpdatedAt datetime2,ProgressPct decimal(5,2),WeightedProgressPct decimal(5,2),CompletedSubTasks int;
ALTER TABLE dbo.PemsSubTasks ADD IsCompleted bit NOT NULL DEFAULT 0,CompletedAt datetime2;
ALTER TABLE dbo.PemsActivities ADD OutputUpdatedBy varchar(50),OutputUpdatedAt datetime2,CompletedAt datetime2,CompletedBy varchar(50);
ALTER TABLE dbo.PemsEvidence ADD SubTaskId varchar(50),FileName nvarchar(500),FileUrl nvarchar(1000),FileType varchar(20),FileSize bigint,MimeType nvarchar(100),UploadedBy varchar(50);

-- Existing production display columns used by consolidated template/oversight reads.
ALTER TABLE dbo.Users ADD FirstName nvarchar(100),LastName nvarchar(100);
ALTER TABLE dbo.PemsTaskInstances ADD CreatedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME();
ALTER TABLE dbo.PemsTaskTemplates ADD CreatedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME();

-- Existing review columns, matched to migration 001; no production schema change.
ALTER TABLE dbo.PemsTaskReviews ADD ReviewerId varchar(50),Decision nvarchar(20),Feedback nvarchar(max),CreatedAt datetime2 DEFAULT dbo.GetEnvDate();
ALTER TABLE dbo.PemsTaskInstances ADD ReviewedAt datetime2,CompletedAt datetime2,ReworkCount int DEFAULT 0;
