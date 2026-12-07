'use strict';
// Canonical task automation is a reviewed scheduling policy, not a second
// task writer. No user-authored SQL, legacy Action fallback or provider claims.
const {invalid,boundedText}=require('./corePersistence');
const {assertCapability}=require('./currentAccess');
const triggers=Object.freeze(['SCHEDULED','NO_OPEN_TASK','OPEN_OOS']);
function normalizeTaskRule(raw,profileKey){
 if(raw===undefined)return undefined;
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).some(k=>!['name','trigger'].includes(k)))throw invalid('Unsupported task automation rule fields.');
 if(!triggers.includes(raw.trigger))throw invalid('Choose a supported task automation trigger.');
 if(raw.trigger==='OPEN_OOS'&&profileKey!=='OOS_REPLENISHMENT')throw invalid('Open OOS incidents can trigger only the inventory recovery template.');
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
function triggerLabel(rule,extras){
 return rule?.trigger||(extras?.onlyAffected===true?'OPEN_OOS':'SCHEDULED');
}
module.exports={triggers,normalizeTaskRule,assertRuleManager,hasOpenWork,triggerLabel};
