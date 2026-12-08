'use strict';

const { sendsAlert } = require('./actions');
const migration = '156_rules_v2_alert_actions.js';
const unavailable = () => Object.assign(new Error('Rule alert delivery migration or notification storage is unavailable.'), {
  status: 503, code: 'RULES_ALERT_UNAVAILABLE',
});

// The already authorized manual runner / approved scheduler is the recipient.
// Do not copy seller data or rule names into a notification that could outlive
// the viewer's source permissions. The linked evidence is separately authorized.
function makeRuleAlerts(sql) {
  async function ready(tx) {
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
  }
  async function deliver(tx, {user,run,config,matched}) {
    if (!sendsAlert(config)) throw new Error('Alert action was not configured.');
    await ready(tx);
    if (!Number.isSafeInteger(matched) || matched<0 || run.actorId!==user.Id) throw new Error('Invalid alert run identity.');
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
  return {ready,deliver};
}
module.exports={makeRuleAlerts};
