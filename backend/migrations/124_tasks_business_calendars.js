'use strict';

// Additive R4 scheduling policy storage. This creates no task instances,
// producer jobs or events. A concrete vertical must explicitly authorize
// execution before these reviewed forecasts can turn into live occurrences.
const TABLES=Object.freeze(['PemsTaskBusinessCalendars','PemsTaskCalendarVersions']);
const INTEGRITY=Object.freeze([
  ['PemsTaskBusinessCalendars','TR_TaskCalendarRevision'],
  ['PemsTaskCalendarVersions','TR_TaskCalendarVersion_Immutable'],
]);

async function up(pool,sql) {
  const tx=new sql.Transaction(pool);
  await tx.begin();
  try{
    const q=text=>tx.request().query(text);
    await q(`
      IF OBJECT_ID(N'dbo.TasksRuntimeControl','U') IS NULL
        OR OBJECT_ID(N'dbo.PemsTaskCoreCommandReceipts','U') IS NULL
        OR OBJECT_ID(N'dbo.PemsR4ManagementRequests','U') IS NULL
        THROW 52400,'Apply task rebuild migrations 120 through 123 before R4 calendars.',1;
      IF OBJECT_ID(N'dbo.PemsTaskBusinessCalendars','U') IS NULL
        CREATE TABLE dbo.PemsTaskBusinessCalendars(
          Id varchar(50) NOT NULL PRIMARY KEY,
          Name nvarchar(160) NOT NULL CHECK(LEN(LTRIM(RTRIM(Name)))>=3),
          TimeZone varchar(80) NOT NULL,
          Revision int NOT NULL CHECK(Revision>0),
          DefinitionJson nvarchar(max) NOT NULL CHECK(ISJSON(DefinitionJson)=1 AND DATALENGTH(DefinitionJson)<=65536),
          DefinitionHash char(64) NOT NULL CHECK(LEN(DefinitionHash)=64
            AND DefinitionHash COLLATE Latin1_General_100_BIN2 NOT LIKE '%[^0-9a-f]%'),
          CreatedBy varchar(50) NOT NULL,
          UpdatedBy varchar(50) NOT NULL,
          CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
          UpdatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME()
        );
      IF OBJECT_ID(N'dbo.PemsTaskCalendarVersions','U') IS NULL
        CREATE TABLE dbo.PemsTaskCalendarVersions(
          Id varchar(50) NOT NULL PRIMARY KEY,
          CalendarId varchar(50) NOT NULL,
          Revision int NOT NULL CHECK(Revision>0),
          DefinitionJson nvarchar(max) NOT NULL CHECK(ISJSON(DefinitionJson)=1 AND DATALENGTH(DefinitionJson)<=65536),
          DefinitionHash char(64) NOT NULL CHECK(LEN(DefinitionHash)=64
            AND DefinitionHash COLLATE Latin1_General_100_BIN2 NOT LIKE '%[^0-9a-f]%'),
          ChangedBy varchar(50) NOT NULL,
          CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
          CONSTRAINT FK_TaskCalendarVersion_Calendar FOREIGN KEY(CalendarId)
            REFERENCES dbo.PemsTaskBusinessCalendars(Id),
          CONSTRAINT UQ_TaskCalendarVersion_Revision UNIQUE(CalendarId,Revision)
        );
      IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.PemsTaskBusinessCalendars')
        AND name=N'IX_TaskCalendar_Name')
        CREATE INDEX IX_TaskCalendar_Name ON dbo.PemsTaskBusinessCalendars(Name,Id);
    `);
    for(const table of TABLES)await q(`CREATE OR ALTER TRIGGER dbo.TR_TasksControl_${table}
      ON dbo.${table} AFTER INSERT,UPDATE,DELETE AS
      BEGIN SET NOCOUNT ON;
        IF NOT EXISTS(SELECT 1 FROM inserted) AND NOT EXISTS(SELECT 1 FROM deleted) RETURN;
        DECLARE @mode varchar(12);
        SELECT @mode=Mode FROM dbo.TasksRuntimeControl WITH(HOLDLOCK) WHERE ControlId=1;
        IF @mode IS NULL OR @mode NOT IN('OPEN','DRAINING','RETIRED')
          THROW 52003,'Task calendar runtime control unavailable.',1;
        IF @mode='RETIRED' THROW 52002,'Task writes are retired.',1;
      END;`);
    await q(`CREATE OR ALTER TRIGGER dbo.TR_TaskCalendarVersion_Immutable
      ON dbo.PemsTaskCalendarVersions AFTER UPDATE,DELETE AS
      BEGIN SET NOCOUNT ON;
        IF EXISTS(SELECT 1 FROM deleted)
          THROW 52403,'Calendar history is immutable.',1;
      END;`);
    await q(`CREATE OR ALTER TRIGGER dbo.TR_TaskCalendarRevision
      ON dbo.PemsTaskBusinessCalendars AFTER UPDATE,DELETE AS
      BEGIN SET NOCOUNT ON;
        IF EXISTS(SELECT 1 FROM deleted d LEFT JOIN inserted i ON i.Id=d.Id
          WHERE i.Id IS NULL OR i.Id<>d.Id OR i.TimeZone<>d.TimeZone
            OR i.Revision<>d.Revision+1 OR i.CreatedBy<>d.CreatedBy
            OR i.CreatedAtUtc<>d.CreatedAtUtc)
          THROW 52404,'Calendar revisions are append-only and the time zone cannot change.',1;
      END;`);
    await tx.commit();
  }catch(error){await tx.rollback().catch(()=>{});throw error;}
}
module.exports={up,TABLES,INTEGRITY};
