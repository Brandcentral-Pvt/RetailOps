'use strict';

// Forward repair for deployments that already recorded migration 137.
// During reconciliation, legacy identities must survive even direct SQL writes.
const {standalone}=require('./137_tasks_r15_legacy_admission');

async function up(pool,sql){
 const tx=new sql.Transaction(pool);await tx.begin();
 try{
  const q=text=>tx.request().query(text);
  await q("IF OBJECT_ID('dbo.TasksLegacyAdmission','U') IS NULL THROW 53703,'R15 legacy admission control is required.',1;");
  const rows=(await q("SELECT t.name TableName,c.name ColumnName FROM sys.tables t JOIN sys.schemas s ON s.schema_id=t.schema_id JOIN sys.columns c ON c.object_id=t.object_id WHERE s.name='dbo' AND t.name IN('Tasks','Actions')")).recordset;
  const tables=new Map();
  for(const row of rows){if(!tables.has(row.TableName))tables.set(row.TableName,new Set());tables.get(row.TableName).add(row.ColumnName);}
  const links=['GoalId','ObjectiveId','KeyResultId'].filter(k=>tables.get('Actions')?.has(k));
  for(const table of ['Tasks','Actions']){
   if(!tables.has(table))continue;
   const scope=table==='Actions'?standalone('d',links):'1=1';
   await q("CREATE OR ALTER TRIGGER dbo.TR_R15RetainLegacy"+table+" ON dbo."+table+" AFTER UPDATE,DELETE AS BEGIN SET NOCOUNT ON; "+
    "IF NOT EXISTS(SELECT 1 FROM deleted d LEFT JOIN inserted i ON i.Id=d.Id WHERE i.Id IS NULL AND ("+scope+")) RETURN; "+
    "DECLARE @mode varchar(12); SELECT @mode=Mode FROM dbo.TasksLegacyAdmission WITH(HOLDLOCK) WHERE Id=1; "+
    "IF @mode IS NULL THROW 53703,'Legacy control unavailable.',1; "+
    "IF @mode='PAUSED' THROW 53701,'Legacy records must be retained during reconciliation.',1; "+
    "IF @mode='ARCHIVED' THROW 53705,'Legacy records are archived.',1; END;");
  }
  await tx.commit();
 }catch(e){await tx.rollback().catch(()=>{});throw e;}
}
module.exports={up};
