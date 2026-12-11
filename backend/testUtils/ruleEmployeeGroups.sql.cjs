'use strict';

const assert = require('node:assert/strict');
const { makeTaskDetails } = require('../services/tasks/taskDetailService');
const { makeBuyBoxR5 } = require('../services/tasks/r5BuyBoxService');

const manager = { actorId: 'admin' };
const published = { expectedVersion: 1, expectedRevision: 3 };
function execute(rules, ruleId, requestId) {
  return rules.execute({ ...manager, ruleId, input: { ...published, requestId } });
}
async function links(rules, ruleId, runId) {
  const { items } = await rules.getRunItems({ ...manager, ruleId, runId });
  return new Map(items.filter(row => row.taskId).map(row => [row.catalogId, row]));
}

async function verifyBuyBoxGroups({ rules, deps, studio, query, activeRule, buyBoxDefinition }) {
  const buyBox = makeBuyBoxR5(deps);
  const draft = await studio.createDraft({ ...manager, requestId:'grouped-buybox-template', expectedRevision:0,
    definition:{ ...buyBoxDefinition, name:'Buy Box recovery by employee' } });
  const verification = { context:'CREATORS_DEFAULT_IN', maxObservationAgeMinutes:60, verificationDelayMinutes:5,
    retryIntervalMinutes:10, deadlineMinutes:90, maxAttempts:3, requiredSuccesses:2, fallbackQueue:'OPERATIONS_ESCALATION',
    merchantMappings:[{ sellerId:'s1', merchantIds:['SELLERONEMERCH'] },{ sellerId:'s2', merchantIds:['SELLERTWOMERCH'] }] };
  await buyBox.publish({ ...manager, versionId:draft.id, requestId:'grouped-buybox-publish', expectedRevision:0, verification });
  // The same ASIN has two offers. Each is owned only by the other seller's merchant.
  await query(`UPDATE dbo.Asins SET FeaturedOfferMerchantId=CASE Id WHEN 'a1' THEN 'SELLERTWOMERCH'
    WHEN 'a2' THEN 'SELLERONEMERCH' ELSE 'OTHERSELLER1' END WHERE Id IN ('a1','a2','group-four');
    INSERT dbo.UserSellers VALUES('worker','s4')`);
  const config = { sellerScope:'ALL_ASSIGNED', condition:{field:'buyBox',operator:'eq',value:'LOST'},
    task:{templateVersionId:draft.id} };
  const id = await activeRule(null, 'grouped-buybox', config);
  const saved = (await rules.detail({ ...manager, ruleId:id })).published.config;
  const preview = await rules.preview({ ...manager, input:saved });
  assert.deepEqual(preview.taskRouting.skippedSellers.filter(s=>s.sellerId==='s4').map(s=>[s.status,s.reason]),
    [['UNAVAILABLE','MERCHANT_MAPPING_MISSING']]);
  assert.equal(preview.matched,2);
  const run = await execute(rules, id, 'grouped-buybox-run');
  assert.equal(run.status, 'SUCCEEDED', run.failureCode);
  const pinned = await links(rules, id, run.id);
  assert.deepEqual([...pinned.keys()].sort(), ['a1','a2']);
  const taskId = pinned.get('a1').taskId;
  assert.equal(pinned.get('a2').taskId, taskId);
  const pool = await deps.getPool();
  const { recordset } = await pool.request().input('id',deps.sql.VarChar(50),taskId).query(`
    SELECT SellerId,CatalogId,AsinCode,MerchantIdsJson FROM dbo.PemsR5BuyBoxItems WHERE TaskInstanceId=@id ORDER BY SellerId`);
  assert.deepEqual(recordset.map(r => [r.SellerId,r.CatalogId,r.AsinCode,JSON.parse(r.MerchantIdsJson)]),
    [['s1','a1','B000000001',['SELLERONEMERCH']],['s2','a2','B000000001',['SELLERTWOMERCH']]]);
  const workspace = { actorId:'worker', taskId };
  const assigned = await buyBox.workspace(workspace);
  assert.equal(assigned.summary.pinnedTotal,2);
  await assert.rejects(buyBox.workspace({ ...workspace, actorId:'peer' }), { status:403 });
  const supervisor = { ...workspace, actorId:'reviewer' };
  assert.equal((await buyBox.workspace(supervisor)).summary.pinnedTotal,2);
  await assert.rejects(buyBox.workspace({ ...workspace, actorId:'peer-reviewer' }),{status:403});
  await query("DELETE dbo.UserSupervisors WHERE UserId='worker' AND SupervisorId='reviewer'");
  try { await assert.rejects(buyBox.workspace(supervisor),{status:403}); }
  finally { await query("INSERT dbo.UserSupervisors VALUES('worker','reviewer')"); }
  await query("DELETE dbo.UserSellers WHERE UserId='worker' AND SellerId='s2'");
  try {
    await assert.rejects(buyBox.workspace(workspace),{status:403});
    await assert.rejects(buyBox.workspace(supervisor),{status:403});
  } finally { await query("INSERT dbo.UserSellers VALUES('worker','s2')"); }
  const accepted = await buyBox.command({ ...workspace, action:'ACCEPT', requestId:'grouped-buybox-accept', expectedRevision:assigned.task.revision });
  await buyBox.command({ ...workspace, action:'START', requestId:'grouped-buybox-start', expectedRevision:accepted.revision });
  assert.equal((await buyBox.workspace(workspace)).summary.pinnedTotal,2);

  // A newly reviewed rule cannot assign seller Two an ASIN whose offer it owns.
  await query("UPDATE dbo.Asins SET FeaturedOfferMerchantId='SELLERTWOMERCH' WHERE Id='a2'");
  const changedId = await activeRule(null, 'grouped-buybox-own-offer', config);
  const correctedPreview = await rules.preview({ ...manager, input:saved });
  assert.equal(correctedPreview.matched,1);
  const changed = await execute(rules, changedId, 'grouped-buybox-own-run');
  assert.equal(changed.status,'SUCCEEDED',changed.failureCode);
  const changedLinks = await links(rules, changedId, changed.id);
  assert.deepEqual([...changedLinks.keys()],['a1']);
}

async function verifyEmployeeGroups({ rules, deps, studio, draft, buyBoxDefinition, schedule, permissions, query, activeRule }) {
  permissions['peer-reviewer'] = [...permissions.reviewer];
  await query(`DELETE dbo.UserSellers WHERE UserId='peer' AND SellerId='s1';
    INSERT dbo.Users(Id,RoleId,IsActive,ForcePasswordReset,IsFirstLogin) VALUES('peer-reviewer','review-role',1,0,0);
    UPDATE dbo.UserSupervisors SET SupervisorId='peer-reviewer' WHERE UserId='peer' AND SupervisorId='reviewer';
    INSERT dbo.Sellers(Id,Name,Marketplace,IsActive) VALUES('s3','Three','amazon.in',1),('s4','Four','amazon.in',1);
    INSERT dbo.UserSellers(UserId,SellerId) VALUES('peer','s3');
    INSERT dbo.Asins(Id,SellerId,AsinCode,Brand,Status,SellerPauseOwned,StockLevel) VALUES
      ('group-three','s3','B000000003','Third brand','Active',0,0),('group-four','s4','B000000004','Fourth brand','Active',0,0);`);
  const config = { name:'Group stock checks by seller owner', sellerScope:'ALL_ASSIGNED', source:'AMAZON_CATALOG',
    action:'CREATE_TASK', condition:{ field:'stock',operator:'eq',value:0 }, task:{templateVersionId:draft.id} };
  const id = await activeRule(null,'grouped-stock',config);
  const target = { ...manager, ruleId:id };
  const definition = (await rules.detail(target)).published.config;
  assert.equal(definition.sellerScope,'ALL_ASSIGNED');
  assert.equal(Object.hasOwn(definition,'sellerIds'),false);
  const count = async () => (await query('SELECT COUNT(*) n FROM dbo.PemsTaskInstances')).recordset[0].n;
  const before = await count();
  const preview = await rules.preview({ ...manager, input:definition });
  await assert.rejects(rules.preview({ actorId:'reader', input:definition }),{status:403});
  const groups = Object.fromEntries(preview.taskRouting.groups.map(g=>[g.assignee.id,{
    reviewer:g.reviewer.id, matched:g.matched, sellers:g.sellers.map(s=>[s.sellerId,s.matched]).sort(),
  }]));
  assert.deepEqual(groups,{
    worker:{ reviewer:'reviewer',matched:2,sellers:[['s1',1],['s2',1]] },
    peer:{ reviewer:'peer-reviewer',matched:1,sellers:[['s3',1]] },
  });
  assert.equal(await count(),before);
  const first = await execute(rules,id,'grouped-first');
  assert.equal(first.status,'SUCCEEDED',first.failureCode);
  assert.equal(first.metadata.taskRouting.selectedSellerCount,4);
  assert.equal(first.metadata.taskRouting.evaluatedSellerCount,3);
  assert.deepEqual(first.metadata.taskRouting.skippedSellers.map(s=>[s.sellerId,s.status]),[['s4','UNAVAILABLE']]);
  const assigned = await links(rules,id,first.id);
  assert.deepEqual([...assigned.keys()].sort(),['a1','a2','group-three']);
  const employeeTask = assigned.get('a1').taskId, otherTask = assigned.get('group-three').taskId;
  assert.equal(assigned.get('a2').taskId,employeeTask);
  assert.notEqual(employeeTask,otherTask);
  assert.equal(await count(),before+2);
  const details = makeTaskDetails(deps);
  const employee = { actorId:'worker',taskId:employeeTask,mode:'employee' };
  const task = await details.detail(employee);
  assert.equal(task.task.reviewerId,'reviewer');
  const peerTask = await details.detail({actorId:'peer',taskId:otherTask,mode:'employee'});
  assert.equal(peerTask.task.reviewerId,'peer-reviewer');
  assert.deepEqual(peerTask.ruleItems.map(row=>[row.sellerId,row.sellerName,row.brand]),[['s3','Three','Third brand']]);
  assert.deepEqual(task.ruleItems.map(row=>[row.sellerId,row.sellerName,row.catalogId,row.asin,row.brand]).sort(),
    [['s1','One','a1','B000000001','Brand'],['s2','Two','a2','B000000001','Brand']]);
  await assert.rejects(details.detail({ ...employee, actorId:'peer' }),{status:403});
  await assert.rejects(details.detail({ ...employee, taskId:otherTask }),{status:403});
  await assert.rejects(rules.getRunItems({ actorId:'reader', ruleId:id, runId:first.id }),{status:403});
  assert.equal((await execute(rules,id,'grouped-first')).id,first.id);
  const repeated = await execute(rules,id,'grouped-repeat');
  assert.deepEqual(repeated.metadata.taskRouting.assignmentChanges,[]);
  const repeats = await links(rules,id,repeated.id);
  for (const [catalogId,item] of assigned) {
    assert.equal(repeats.get(catalogId).taskDisposition,'REUSED');
    assert.equal(repeats.get(catalogId).taskId,item.taskId);
  }
  assert.equal(await count(),before+2);

  // A surviving incident keeps its original task when a seller moves to another employee.
  // The manager can distinguish that task from new assignments on the same run.
  await query(`DELETE dbo.UserSellers WHERE UserId='worker' AND SellerId='s1';
    INSERT dbo.UserSellers VALUES('peer','s1')`);
  try {
    const transferred = await execute(rules,id,'grouped-seller-transferred');
    assert.equal(transferred.status,'SUCCEEDED',transferred.failureCode);
    const warning = [{taskId:employeeTask,sellerId:'s1',matched:1}];
    assert.deepEqual(transferred.metadata.taskRouting.assignmentChanges,warning);
    const saved = await rules.getRun({ ...target,runId:transferred.id });
    assert.deepEqual(saved.metadata.taskRouting.assignmentChanges,warning);
    assert.equal((await links(rules,id,transferred.id)).get('a1').taskId,employeeTask);
    assert.equal(await count(),before+2);
  } finally {
    await query(`DELETE dbo.UserSellers WHERE UserId='peer' AND SellerId='s1';
      INSERT dbo.UserSellers VALUES('worker','s1')`);
  }
  // Changing only the supervisor affects both sellers' pins in the employee's existing task.
  await query("UPDATE dbo.UserSupervisors SET SupervisorId='peer-reviewer' WHERE UserId='worker' AND SupervisorId='reviewer'");
  try {
    const transferred = await execute(rules,id,'grouped-supervisor-changed');
    assert.equal(transferred.status,'SUCCEEDED',transferred.failureCode);
    assert.deepEqual(transferred.metadata.taskRouting.assignmentChanges.map(r=>[r.taskId,r.sellerId,r.matched]).sort(),
      [[employeeTask,'s1',1],[employeeTask,'s2',1]]);
    assert.equal(await count(),before+2);
  } finally {
    await query("UPDATE dbo.UserSupervisors SET SupervisorId='reviewer' WHERE UserId='worker' AND SupervisorId='peer-reviewer'");
  }
  const originalRoute = await execute(rules,id,'grouped-owner-restored');
  assert.deepEqual(originalRoute.metadata.taskRouting.assignmentChanges,[]);

  const dispatch = { ...published, expectedGeneration:0 };
  await assert.rejects(rules.setDispatch({ ...target,input:{ ...dispatch,trigger:{kind:'POST_SYNC'} } }),{status:400});
  await schedule.scheduler.setDispatch({ ...target,input:{...dispatch,trigger:schedule.trigger} });
  // At dispatch time seller Five is new, One is ambiguous and Two has no employee.
  // A stock change on both skipped sellers cannot close their existing incidents.
  await query(`INSERT dbo.Sellers(Id,Name,Marketplace,IsActive) VALUES('s5','Five','amazon.in',1);
    INSERT dbo.UserSellers VALUES('peer','s5'),('peer','s1');
    DELETE dbo.UserSellers WHERE UserId='worker' AND SellerId='s2';
    UPDATE dbo.Asins SET StockLevel=6 WHERE Id IN ('a1','a2');
    INSERT dbo.Asins(Id,SellerId,AsinCode,Brand,Status,SellerPauseOwned,StockLevel)
      VALUES('group-five','s5','B000000005','Fifth brand','Active',0,0);`);
  assert.equal((await rules.tick()).processed,1);
  const occurrence = (await rules.listDispatch(target)).occurrences.find(o=>o.status==='SUCCEEDED');
  assert.ok(occurrence,'the due occurrence reached its terminal state');
  const scheduled = await rules.getRun({ ...target, runId:occurrence.runId });
  assert.deepEqual([scheduled.metadata.taskRouting.selectedSellerCount,scheduled.metadata.taskRouting.evaluatedSellerCount],[5,2]);
  assert.deepEqual(scheduled.metadata.taskRouting.skippedSellers.map(row=>[row.sellerId,row.status]).sort(),
    [['s1','AMBIGUOUS'],['s2','UNAVAILABLE'],['s4','UNAVAILABLE']]);
  const scheduledLinks = await links(rules,id,scheduled.id);
  assert.deepEqual([...scheduledLinks.keys()].sort(),['group-five','group-three']);
  assert.equal(scheduledLinks.get('group-five').taskDisposition,'CREATED');
  assert.equal(scheduledLinks.get('group-three').taskId,otherTask);
  assert.equal(await count(),before+3);
  await assert.rejects(details.detail(employee),{status:403});
  await query(`DELETE dbo.UserSellers WHERE UserId='peer' AND SellerId='s1';
    INSERT dbo.UserSellers VALUES('worker','s2');
    UPDATE dbo.Asins SET StockLevel=0 WHERE Id IN ('a1','a2');`);
  const restored = await execute(rules,id,'grouped-restored');
  const restoredLinks = await links(rules,id,restored.id);
  for (const catalogId of ['a1','a2']) {
    assert.equal(restoredLinks.get(catalogId).taskDisposition,'REUSED');
    assert.equal(restoredLinks.get(catalogId).taskId,employeeTask);
  }
  assert.equal(await count(),before+3);
  assert.deepEqual((await rules.detail(target)).published.config,definition);
  assert.ok((await rules.listRuns(target)).runs.some(run=>run.id===first.id));
  await query("UPDATE dbo.Sellers SET Marketplace='ajio' WHERE Id='s2'");
  try {
    await assert.rejects(rules.getRun({ ...target,runId:first.id }),{status:403});
    await assert.rejects(rules.getRunItems({ ...target,runId:first.id }),{status:403});
    assert.equal((await rules.listRuns(target)).runs.some(run=>run.id===first.id),false);
  } finally { await query("UPDATE dbo.Sellers SET Marketplace='amazon.in' WHERE Id='s2'"); }
  assert.equal((await rules.getRun({ ...target,runId:first.id })).id,first.id);
  await verifyBuyBoxGroups({ rules, deps, studio, query, activeRule, buyBoxDefinition });
  const beforeUnavailable = await count();
  await query("DELETE dbo.UserSupervisors WHERE UserId IN ('worker','peer')");
  try {
    const empty = await rules.preview({ ...manager, input:definition });
    assert.deepEqual(empty.taskRouting.groups,[]);
    const run = await execute(rules,id,'grouped-no-eligible-routes');
    assert.equal(run.status,'SUCCEEDED',run.failureCode);
    assert.deepEqual([run.evaluated,run.matched,run.metadata.taskRouting.skippedSellers.length],[0,0,5]);
    assert.equal(await count(),beforeUnavailable);
  } finally { await query("INSERT dbo.UserSupervisors VALUES('worker','reviewer'),('peer','peer-reviewer')"); }
}

module.exports = { verifyEmployeeGroups };
