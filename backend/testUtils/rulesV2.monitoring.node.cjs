'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {filters,makeMonitoring,productRules,nativeRules,taskSql,tableSql}=require('../services/rulesV2/monitoring');

test('RS23 monitoring bounds all read filters and keeps the engine and section independent',()=>{
 assert.deepEqual(filters(),{page:1,limit:25,skip:0,engine:'PRODUCT',section:'RULES',days:7,search:''});
 assert.deepEqual(filters({engine:'NATIVE',section:'RUNS',days:90,page:3,limit:25,search:' seller '}),{page:3,limit:25,skip:50,engine:'NATIVE',section:'RUNS',days:90,search:'seller'});
 for(const bad of [{days:365},{days:'7'},{engine:'ALL'},{section:'invalid'},{page:0},{limit:101},{search:['bad']},{search:'x'.repeat(101)}])assert.throws(()=>filters(bad),{status:400});
});

test('RS23 SQL projections preserve stored identities and current scope, without a second task writer',()=>{
 assert.match(productRules,/o.Generation=m.generation/);
 assert.match(productRules,/b.RuleVersion=r.PublishedVersion/);
 assert.match(productRules,/scopeSellerIds/);
 assert.match(productRules,/skippedSellers/);
 assert.match(nativeRules(true),/PemsR12PerformancePolicies/);
 assert.doesNotMatch(nativeRules(false),/JOIN dbo.PemsR12PerformancePolicies/);
 assert.match(nativeRules(true),/p.RuntimeEpoch=ctl.Epoch/);
 assert.match(nativeRules(true),/NOT EXISTS\(SELECT 1 FROM dbo.PemsR18PortfolioWork/);
 assert.match(taskSql('PRODUCT',false),/OpenedByRunId=r.runId/);
 assert.match(taskSql('NATIVE',true),/a.Action='RECOVERED'/);
 assert.doesNotMatch(taskSql('NATIVE',false),/PemsR18FailureActions/);
 assert.match(taskSql('PRODUCT',false),/SELECT DISTINCT t.Id taskId/);
 assert.match(taskSql('PRODUCT',false),/MarketplaceSnapshot/);
 assert.match(tableSql('RUNS','PRODUCT',{}),/ORDER BY atUtc DESC,ruleId,occurrenceId/);
 assert.match(tableSql('AUDIT','PRODUCT',{audit:false}),/dbo.RulesV2Audit/);
 assert.doesNotMatch(tableSql('AUDIT','PRODUCT',{audit:false}),/dbo.RulesV2FailureActions/);
 assert.match(tableSql('AUDIT','NATIVE',{recovery:true,escalation:true}),/dbo.PemsTaskCoreAudit/);
 assert.match(tableSql('AUDIT','NATIVE',{recovery:true,escalation:true}),/dbo.PemsR18FailureActions/);
 assert.match(tableSql('AUDIT','NATIVE',{recovery:true,escalation:true}),/dbo.PemsR18FailureEscalations/);
});
function fixture(permissions){
 const calls=[];
 const sql={NVarChar:x=>x,VarChar:x=>x,MAX:0,Bit:'bit',Int:'int'};
 const summary={total:'2',succeeded:'1',partial:'1',failed:'0',missed:'0',skipped:'0',running:'0',pending:'0',evaluated:'5',matched:'2',unknown:'1'};
 const metrics={generated:'1',approved:'0',completed:'0',awaitingReview:'0',overdue:'1'};
 const db={transaction:fn=>fn({request(){const params={};return {input(key,_type,value){params[key]=value;return this;},async query(query){calls.push({query,params});return {recordsets:[[{asOfUtc:'2026-12-10T04:00:00Z',fromUtc:'2026-12-03T18:30:00Z',rules:'1',readyRules:'1',upcomingRules:'0'}],[summary],[metrics],[{day:'2026-12-10',...summary}],[{total:'1'}],[{ruleId:'rule1',generated:1,approved:0,completed:0,overdue:1}]]};}};}})};
 const monitoring=makeMonitoring({sql,db,authorize:async(_tx,actor,write)=>{assert.equal(actor,'manager');assert.equal(write,true);return {Id:actor,permissions};},allowedSources:()=>['AMAZON_CATALOG'],dispatchEnabled:()=>true,nativeEnabled:()=>true});
 return {calls,monitoring};
}
test('RS23 returns numeric summary and does not expose task metrics to rule-only managers',async()=>{
 const f=fixture(['rules_view','rules_manage','asinmanager_view']);
 const result=await f.monitoring({actorId:'manager'});
 assert.equal(result.summary.total,2);assert.equal(result.trend[0].total,2);assert.equal(result.tasks,null);
 assert.equal(result.taskMetricsAvailable,false);assert.deepEqual(result.rows,[{ruleId:'rule1'}]);
 assert.equal(f.calls[0].params.allowTasks,false);
 assert.doesNotMatch(f.calls[0].query,/JOIN dbo.PemsTaskInstances/);
 for(const selection of [{engine:'NATIVE'},{section:'TEAM'}])await assert.rejects(f.monitoring({actorId:'manager',...selection}),{status:403});
 assert.equal(f.calls.length,1);
});
test('RS23 task cohort includes distinct canonical assignments and uses parameterized bounded paging',async()=>{
 const f=fixture(['*']);
 const result=await f.monitoring({actorId:'manager',section:'RULES',days:30,page:2,limit:10,search:"Seller %'_"});
 assert.equal(result.tasks.generated,1);assert.equal(result.tasks.overdue,1);assert.equal(result.pagination.page,2);
 assert.equal(f.calls[0].params.skip,10);assert.equal(f.calls[0].params.search,"Seller %'_");
 assert.ok(!f.calls[0].query.includes("Seller %'_"));
 assert.match(f.calls[0].query,/SELECT DISTINCT t.Id taskId/);
 assert.match(f.calls[0].query,/SYSUTCDATETIME\(\)/);
});
