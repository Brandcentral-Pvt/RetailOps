'use strict';
// Canonical task automation is a reviewed scheduling policy, not a second
// task writer. No user-authored SQL, legacy Action fallback or provider claims.
const {invalid,conflict,boundedText}=require('./corePersistence');
const {assertCapability}=require('./currentAccess');
const triggers=Object.freeze(['SCHEDULED','NO_OPEN_TASK','OPEN_OOS']);
function normalizeTaskRule(raw,profileKey){
 if(raw===undefined)return undefined;
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).some(k=>!['name','trigger'].includes(k)))throw invalid('Unsupported task automation rule fields.');
 if(!triggers.includes(raw.trigger))throw invalid('Choose a supported task automation trigger.');
 if(raw.trigger==='OPEN_OOS'&&profileKey!=='OOS_REPLENISHMENT')throw invalid('Open OOS incidents can trigger only the inventory recovery template.');
 if(profileKey==='OOS_REPLENISHMENT'&&raw.trigger!=='OPEN_OOS')throw invalid('Inventory recovery rules must use the open OOS incident trigger.');
 return {name:boundedText(raw.name,'task rule name',{min:3,max:120}),trigger:raw.trigger};
}
function assertRuleManager(user,config){
 if(config.taskRule){assertCapability(user,'rules_view');assertCapability(user,'rules_manage');}
}
// The approved seller/team scope and current actor have already been checked
// in the dispatch transaction. Check overlapping open canonical work across
// versions/templates for the same specialist profile, even if ownership changed.
// Do not disclose the existing task identity or change its status.
async function hasOpenWork(tx,sql,{profileKey,sellerIds,teamId}){
 const q=tx.request().input('profile',sql.VarChar(50),profileKey);
 let scope;
 if(teamId){
  q.input('team',sql.VarChar(50),teamId);
  scope="EXISTS(SELECT 1 FROM dbo.PemsTaskInternalScopes i WITH(HOLDLOCK) WHERE i.TaskId=t.Id AND i.TeamId=@team)";
 }else{
  q.input('sellers',sql.NVarChar(sql.MAX),JSON.stringify(sellerIds));
  scope="EXISTS(SELECT 1 FROM dbo.PemsTaskBrands b WITH(HOLDLOCK) JOIN OPENJSON(@sellers) j ON j.value COLLATE DATABASE_DEFAULT=b.SellerId WHERE b.TaskInstanceId=t.Id)";
 }
 const r=(await q.query("SELECT TOP(1) 1 present FROM dbo.PemsTaskInstances t WITH(UPDLOCK,HOLDLOCK) JOIN dbo.PemsTaskTemplateVersions v WITH(HOLDLOCK) ON v.Id=t.ReplacementVersionId AND v.TemplateId=t.TemplateId WHERE v.ContractSchemaVersion=1 AND v.Status='PUBLISHED' AND v.ProfileKey=@profile AND t.Status IN('ASSIGNED','ACCEPTED','IN_PROGRESS','SUBMITTED','UNDER_REVIEW','REWORK','REJECTED') AND "+scope+";")).recordset;
 return r.length>0;
}
// Named rules and ordinary recurring plans share dates and the same writer.
// The database's template/employee/day unique constraint remains the final
// admission fence; this additional check catches cross-version/owner overlaps.
async function assertNoRuleOverlap(tx,sql,{profileKey,config,slots,planId=null}){
 const dates=slots.map(s=>s.localDate);
 const q=tx.request().input('profile',sql.VarChar(50),profileKey).input('named',sql.Bit,!!config.taskRule)
  .input('dates',sql.NVarChar(sql.MAX),JSON.stringify(dates))
  .input('self',sql.VarChar(50),planId)
  .input('ongoing',sql.Bit,!config.endDate&&!!config.taskRule)
  .input('start',sql.VarChar(10),dates[0]||config.startDate||null)
  .input('end',sql.VarChar(10),config.endDate||null);
 let scope;
 if(config.teamId){
  q.input('team',sql.VarChar(50),config.teamId);
  scope="JSON_VALUE(p.ConfigJson,'$.teamId') COLLATE DATABASE_DEFAULT=@team";
 }else{
  q.input('sellers',sql.NVarChar(sql.MAX),JSON.stringify(config.sellerIds));
  scope="EXISTS(SELECT 1 FROM OPENJSON(p.ConfigJson,'$.sellerIds') old JOIN OPENJSON(@sellers) chosen ON old.value COLLATE DATABASE_DEFAULT=chosen.value COLLATE DATABASE_DEFAULT)";
 }
 const found=(await q.query("SELECT TOP(1) 1 present FROM dbo.PemsR18SchedulePlans p WITH(UPDLOCK,HOLDLOCK) "+
  "WHERE p.ProfileKey=@profile AND (@self IS NULL OR p.Id<>@self) AND (@named=1 OR JSON_QUERY(p.ConfigJson,'$.taskRule') IS NOT NULL) AND "+scope+
  " AND (EXISTS(SELECT 1 FROM dbo.PemsR18ScheduleSlots s WITH(HOLDLOCK) JOIN OPENJSON(@dates) d ON d.value COLLATE DATABASE_DEFAULT=CONVERT(char(10),s.LocalDate,23) COLLATE DATABASE_DEFAULT WHERE s.PlanId=p.Id) "+
  "OR (@ongoing=1 AND (EXISTS(SELECT 1 FROM dbo.PemsR18ScheduleSlots s WITH(HOLDLOCK) WHERE s.PlanId=p.Id AND s.LocalDate>=CONVERT(date,@start,23)) "+
  "OR (p.State='ACTIVE' AND JSON_VALUE(p.ConfigJson,'$.endDate') IS NULL AND JSON_QUERY(p.ConfigJson,'$.taskRule') IS NOT NULL))) "+
  "OR (@ongoing=0 AND p.State='ACTIVE' AND JSON_VALUE(p.ConfigJson,'$.endDate') IS NULL AND JSON_QUERY(p.ConfigJson,'$.taskRule') IS NOT NULL AND JSON_VALUE(p.ConfigJson,'$.startDate')<=@end));")).recordset;
 if(found.length)throw conflict('An existing task rule or schedule already covers this workflow, scope and date. Choose a non-overlapping period; existing history is preserved.');
}
async function assertAspSource(tx,sql,config,now){
 const r=(await tx.request().input('version',sql.VarChar(50),config.versionId).input('ids',sql.NVarChar(sql.MAX),JSON.stringify(config.sellerIds)).input('now',sql.DateTime2(3),now).query(
  "SELECT b.SellerId sellerId,COUNT(DISTINCT b.CatalogId) n FROM dbo.PemsR7ApprovedBaselines b WITH(HOLDLOCK) JOIN dbo.Asins a WITH(HOLDLOCK) ON a.Id=b.CatalogId AND a.SellerId=b.SellerId AND a.AsinCode=b.AsinCode JOIN OPENJSON(@ids) j ON j.value COLLATE DATABASE_DEFAULT=b.SellerId WHERE b.VersionId=@version AND b.EffectiveAtUtc<=@now AND a.Status='Active' AND ISNULL(a.SellerPauseOwned,0)=0 GROUP BY b.SellerId;")).recordset;
 if(config.sellerIds.some(id=>!r.some(row=>row.sellerId===id&&Number(row.n)>0)))throw conflict('Import approved Accounting Central prices for every selected seller on this template version before activating the ASP rule.');
 if(r.reduce((n,row)=>n+Number(row.n),0)>200)throw conflict('ASP rule exceeds the 200 active approved ASINs per task limit. Review the portfolio.');
}
function triggerLabel(rule,extras){
 return rule?.trigger||(extras?.onlyAffected===true?'OPEN_OOS':'SCHEDULED');
}
module.exports={triggers,normalizeTaskRule,assertRuleManager,hasOpenWork,assertNoRuleOverlap,assertAspSource,triggerLabel};
