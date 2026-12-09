'use strict';
// Read-only release evidence for one rule on the primary. No request identities,
// employee identities, evidence values or SQL provider messages are returned.
const net=require('node:net'),path=require('node:path');
const {id}=require('../services/rulesV2/contract');
function interval(from,to,now=Date.now()){
  const parse=s=>typeof s==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(s)?Date.parse(s):NaN;
  const a=parse(from),b=parse(to);
  if(!Number.isFinite(a)||!Number.isFinite(b)||b<=a||b>now||b-a>86400000)throw Error('Invalid closed UTC interval');
  return {from:new Date(a),to:new Date(b)};
}
async function inspect(pool,sql,ruleId,from,to){
  const r=await pool.request().input('rule',sql.VarChar(50),id(ruleId)).input('from',sql.DateTime2(3),from).input('to',sql.DateTime2(3),to).query(`
    SET DEADLOCK_PRIORITY LOW; SET LOCK_TIMEOUT 2000;
    SELECT TOP(101) r.Status status,r.Id runId,r.Matched matched,r.Attempts attempts,r.FailureCode failureCode,
      r.Evaluated evaluated,stored.items,actions.links,actions.created,actions.reused,actions.newItems,
      CASE WHEN r.RequestId LIKE 'rs06.%' THEN 1 ELSE 0 END automatic,linked.Status occurrenceStatus,
      JSON_QUERY(r.MetadataJson,'$.taskImpact') impact,
      (SELECT COUNT(*) FROM OPENJSON(r.MetadataJson,'$.taskRouting.skippedSellers')) skipped
    FROM dbo.RulesV2Runs r JOIN dbo.RulesV2Versions v ON v.RuleId=r.RuleId AND v.Version=r.RuleVersion
    LEFT JOIN dbo.RulesV2Occurrences linked ON linked.RequestId=r.RequestId AND linked.RunId=r.Id
    CROSS APPLY(SELECT COUNT(*) items FROM dbo.RulesV2RunItems i WHERE i.RunId=r.Id) stored
    CROSS APPLY(SELECT COUNT(*) links,COUNT(DISTINCT CASE WHEN ti.OpenedByRunId=a.RunId THEN ti.TaskId END) created,
      COUNT(DISTINCT CASE WHEN ti.OpenedByRunId<>a.RunId THEN ti.TaskId END) reused,
      COUNT(CASE WHEN ti.OpenedByRunId=a.RunId THEN 1 END) newItems
      FROM dbo.RulesV2RunActions a JOIN dbo.RulesV2TaskIncidents ti ON ti.Id=a.IncidentId WHERE a.RunId=r.Id AND a.ActionKind='CREATE_TASK') actions
    WHERE r.RuleId=@rule AND r.CreatedAtUtc>=@from AND r.CreatedAtUtc<@to AND JSON_VALUE(v.ConfigJson,'$.action')='CREATE_TASK'
    ORDER BY r.CreatedAtUtc,r.Id;
    SELECT o.Status status,COUNT(*) total FROM dbo.RulesV2Occurrences o JOIN dbo.RulesV2Bindings b ON b.Id=o.BindingId
    LEFT JOIN dbo.RulesV2Runs attached ON attached.Id=o.RunId
    WHERE b.RuleId=@rule AND ((o.AtUtc>=@from AND o.AtUtc<@to) OR (attached.CreatedAtUtc>=@from AND attached.CreatedAtUtc<@to)) GROUP BY o.Status;`);
  const [runs,occurrences]=r.recordsets,reasons=[];
  if(!runs.length || runs.length>100)reasons.push(runs.length?'NARROW_WINDOW':'NO_TASK_RUNS');
  for(const row of runs){
    const i=JSON.parse(row.impact||'null');delete row.impact;
    if(row.status!=='SUCCEEDED'||row.attempts!==1)reasons.push('RUN_NEEDS_REVIEW');
    if(row.automatic && row.occurrenceStatus!=='SUCCEEDED')reasons.push('OCCURRENCES_NEED_REVIEW');
    if(row.items!==row.evaluated||row.links!==row.matched||!i||i.newItems!==row.newItems||i.reusedItems!==row.links-row.newItems||i.createdTasks!==row.created||i.reusedTasks!==row.reused)reasons.push('RECEIPTS_NEED_REVIEW');
    if(row.skipped)reasons.push('COVERAGE_NEEDS_REVIEW');
  }
  if(!runs.some(r=>r.created>0))reasons.push('NO_NEW_TASK_EVIDENCE');
  if(occurrences.some(o=>o.status!=='SUCCEEDED'))reasons.push('OCCURRENCES_NEED_REVIEW');
  return {verdict:reasons.length?'HOLD':'PASS',reasons:[...new Set(reasons)],runs,occurrences};
}
async function main(args){
  if(args.length!==3)throw Error('Usage');const [ruleId,start,end]=args;id(ruleId);const {from,to}=interval(start,end);
  require('dotenv').config({quiet:true,path:path.join(__dirname,'../.env')});
  const sql=require('mssql'),e=process.env;
  const pool=new sql.ConnectionPool({server:e.DB_SERVER,database:e.DB_NAME,user:e.DB_USER,password:e.DB_PASSWORD,port:Number(e.DB_PORT||1433),
    options:{encrypt:e.DB_ENCRYPT===undefined?!net.isIP(e.DB_SERVER):e.DB_ENCRYPT==='true',trustServerCertificate:e.DB_TRUST_SERVER_CERT==='true',useUTC:true,appName:'Rulesets canary read'},
    pool:{min:0,max:1},requestTimeout:12000,connectionTimeout:5000});
  try{await pool.connect();const report=await inspect(pool,sql,ruleId,from,to);console.log(JSON.stringify(report));return report.verdict==='PASS'?0:2;}finally{await pool.close();}
}
if(require.main===module)main(process.argv.slice(2)).then(c=>{process.exitCode=c;}).catch(()=>{console.error('HOLD: verify rule ID, closed UTC interval, primary connection and SELECT permissions.');process.exitCode=1;});
module.exports={interval,inspect};
