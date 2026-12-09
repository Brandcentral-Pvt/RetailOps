'use strict';

const { createHash } = require('node:crypto');
const { sendsAlert, alertDecision } = require('./actions');
const advancedMigration='160_rules_v2_advanced_alerts.js';
const migration = '156_rules_v2_alert_actions.js';
const unavailable = () => Object.assign(new Error('Rule alert delivery migration or notification storage is unavailable.'), {
  status: 503, code: 'RULES_ALERT_UNAVAILABLE',
});

// The already authorized manual runner / approved scheduler is the recipient.
// Do not copy seller data or rule names into a notification that could outlive
// the viewer's source permissions. The linked evidence is separately authorized.
function makeRuleAlerts(sql) {
  async function ready(tx,config) {
    const {recordset} = await tx.request().input('migration',sql.NVarChar(255),migration).query(`
      SELECT CASE WHEN OBJECT_ID('dbo.Notifications','U') IS NOT NULL
        AND EXISTS (SELECT 1 FROM dbo.SchemaMigrations WHERE Name=@migration)
        AND EXISTS (SELECT 1 FROM sys.check_constraints
          WHERE parent_object_id=OBJECT_ID('dbo.RulesV2RunActions')
            AND name='CK_RulesV2RunActions_KindIncident' AND definition LIKE '%SEND_ALERT%'
            AND is_disabled=0 AND is_not_trusted=0)
        AND EXISTS (SELECT 1 FROM sys.triggers WHERE parent_id=OBJECT_ID('dbo.RulesV2RunActions')
            AND name='TR_RulesV2RunActions_TaskLink' AND is_disabled=0)
        THEN 1 ELSE 0 END AS ready;`);
    if (recordset[0]?.ready !== 1) throw unavailable();
    if(config?.alert){
      const advanced=(await tx.request().input('migration',sql.NVarChar(255),advancedMigration).query(`
        SELECT CASE WHEN EXISTS(SELECT 1 FROM dbo.SchemaMigrations WHERE Name=@migration)
         AND OBJECT_ID('dbo.RulesV2AlertDeliveries','U') IS NOT NULL
         AND EXISTS(SELECT 1 FROM sys.triggers WHERE parent_id=OBJECT_ID('dbo.RulesV2AlertDeliveries') AND name='TR_RulesV2AlertDelivery' AND is_disabled=0)
         AND EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.RulesV2AlertDeliveries') AND name='IX_RulesV2AlertCooldown' AND is_disabled=0)
        THEN 1 ELSE 0 END ready;`)).recordset[0];
      if(advanced?.ready!==1)throw unavailable();
    }
  }
  async function deliver(tx, {user,run,config,matched,newTaskLinks=[]}) {
    if (!sendsAlert(config)) throw new Error('Alert action was not configured.');
    await ready(tx,config);
    if (!Number.isSafeInteger(matched) || matched<0 || run.actorId!==user.Id) throw new Error('Invalid alert run identity.');
    if(config.alert)return deliverAdvanced(tx,{user,run,config,matched,newTaskLinks});
    if (!matched) return { status:'NO_MATCH', recipient:'RUN_ACTOR' };
    // The deterministic notification ID and run receipt commit in the same
    // transaction; a lost acknowledgement cannot send a second notification.
    await tx.request().input('id',sql.VarChar(50),run.id)
      .input('recipient',sql.VarChar(50),user.Id).input('rule',sql.VarChar(50),run.ruleId)
      .input('message',sql.NVarChar(255),'A Rulesets alert has matching products. Open Rulesets to review the authorized results.')
      .query(`INSERT dbo.Notifications(Id,RecipientId,Type,ReferenceModel,ReferenceId,Message,CreatedAt)
        VALUES(@id,@recipient,'RULESET','RulesetV2',@rule,@message,dbo.GetEnvDate());`);
    return { status:'CREATED', recipient:'RUN_ACTOR', notificationId:run.id };
  }
  async function deliverAdvanced(tx,{user,run,config,matched,newTaskLinks}){
    const policy=config.alert;
    let status=alertDecision(policy,matched);
    if(status==='ELIGIBLE'&&policy.cooldownMinutes>0){
      const prior=(await tx.request().input('rule',sql.VarChar(50),run.ruleId)
       .input('version',sql.Int,run.version).input('recipient',sql.VarChar(50),user.Id)
       .input('minutes',sql.Int,policy.cooldownMinutes).query(`
        SELECT TOP(1) RunId FROM dbo.RulesV2AlertDeliveries WITH(UPDLOCK,HOLDLOCK)
        WHERE RuleId=@rule AND RuleVersion=@version AND RecipientId=@recipient AND RecipientKind='RUN_ACTOR'
          AND Status='CREATED' AND CreatedAtUtc>DATEADD(minute,-@minutes,SYSUTCDATETIME())
        ORDER BY CreatedAtUtc DESC;`)).recordset[0];
      if(prior)status='COOLDOWN';
    }
    if(status==='ELIGIBLE')status='CREATED';
    const deliveries=[{recipientId:user.Id,kind:'RUN_ACTOR',status,notificationId:status==='CREATED'?run.id:null}];
    if(policy.notifyTaskTeam&&newTaskLinks.length){
      const ids=[...new Set(newTaskLinks.map(link=>link.taskId))];
      const tasks=(await tx.request().input('ids',sql.NVarChar(sql.MAX),JSON.stringify(ids))
        .input('version',sql.VarChar(50),config.task.templateVersionId).query(`
         SELECT t.Id id,t.AssignedTo assigneeId,t.ReviewerId reviewerId
         FROM dbo.PemsTaskInstances t WITH(HOLDLOCK)
         JOIN OPENJSON(@ids) j ON t.Id COLLATE DATABASE_DEFAULT=j.value COLLATE DATABASE_DEFAULT
         WHERE t.ReplacementVersionId=@version AND t.Status='ASSIGNED' AND t.AssignedTo IS NOT NULL AND t.ReviewerId IS NOT NULL;`)).recordset;
      if(tasks.length!==ids.length||new Set(tasks.map(t=>t.id)).size!==ids.length||tasks.some(t=>!ids.includes(t.id)||t.assigneeId===t.reviewerId))throw Error('New task notification scope mismatch.');
      const targets=new Map();
      for(const t of tasks)for(const [kind,recipientId] of [['TASK_ASSIGNEE',t.assigneeId],['TASK_REVIEWER',t.reviewerId]]){
        const key=JSON.stringify([recipientId,kind]);
        if(!targets.has(key))targets.set(key,{recipientId,kind,status:'CREATED',
          notificationId:'ra_'+createHash('sha256').update(JSON.stringify([run.id,recipientId,kind])).digest('hex').slice(0,40)});
      }
      deliveries.push(...targets.values());
    }
    // All inbox writes and the ledger share the fenced rule execution
    // transaction. No socket or external delivery before commit.
    await tx.request().input('run',sql.VarChar(50),run.id).input('rule',sql.VarChar(50),run.ruleId)
      .input('version',sql.Int,run.version).input('severity',sql.VarChar(8),policy.severity)
      .input('deliveries',sql.NVarChar(sql.MAX),JSON.stringify(deliveries)).query(`
       DECLARE @d TABLE(recipientId varchar(50),kind varchar(16),status varchar(16),notificationId varchar(50));
       INSERT @d SELECT recipientId,kind,status,notificationId FROM OPENJSON(@deliveries)
       WITH(recipientId varchar(50),kind varchar(16),status varchar(16),notificationId varchar(50));
       INSERT dbo.Notifications(Id,RecipientId,Type,ReferenceModel,ReferenceId,Message,CreatedAt)
       SELECT notificationId,recipientId,CASE kind WHEN 'RUN_ACTOR' THEN 'RULESET_'+@severity WHEN 'TASK_ASSIGNEE' THEN 'RULESET_TASK_ASSIGNED' ELSE 'RULESET_TASK_REVIEWER' END,
        CASE WHEN kind='RUN_ACTOR' THEN 'RulesetV2' ELSE 'RulesetTaskV2' END,
        CASE WHEN kind='RUN_ACTOR' THEN @rule ELSE @run END,
        CASE kind WHEN 'RUN_ACTOR' THEN 'A Rulesets alert reached its configured match threshold. Open Rulesets to review the authorized results.'
         WHEN 'TASK_ASSIGNEE' THEN 'New automated work has been assigned. Open My Day to review your current tasks.'
         ELSE 'New automated work has been assigned to your review responsibilities. Review it when submitted.' END,dbo.GetEnvDate()
       FROM @d WHERE status='CREATED';
       INSERT dbo.RulesV2AlertDeliveries(RunId,RuleId,RuleVersion,RecipientId,RecipientKind,Severity,Status,NotificationId)
       SELECT @run,@rule,@version,recipientId,kind,@severity,status,notificationId FROM @d;`);
    return {status,recipient:'RUN_ACTOR',severity:policy.severity,minimumMatches:policy.minimumMatches,
      cooldownMinutes:policy.cooldownMinutes,...(status==='CREATED'&&{notificationId:run.id}),
      taskAssigneeNotifications:deliveries.filter(d=>d.kind==='TASK_ASSIGNEE').length,
      taskReviewerNotifications:deliveries.filter(d=>d.kind==='TASK_REVIEWER').length};
  }
  return {ready,deliver};
}
module.exports={makeRuleAlerts};
