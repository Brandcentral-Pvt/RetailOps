'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { makeRuleTasks } = require('../services/rulesV2/ruleTasks');

const config = { action: 'CREATE_TASK', task: { templateVersionId: 'approved-version' },
  sellerIds: ['seller-a', 'seller-b'] };
const actorId = 'manager';
const run = { id: 'run-7', ruleId: 'rule-2', version: 3, revision: 5, admittedAtMs: 1700000000000 };
const item = (sellerId, catalogId, verdict = 'MATCHED') => ({
  sellerId, catalogId, asin: 'B000000001', sku: catalogId, verdict,
  evidence: { stock: verdict === 'UNKNOWN' ? null : verdict === 'MATCHED' ? 0 : 1 },
  action: verdict === 'MATCHED' ? 'CREATE_TASK' : null,
});

function fixture(open = [], failure = null, routes = null) {
  const tx = {};
  const calls = [], prepared = { definition: {}, row: { Id: 'approved-version' } };
  const check = (currentTx, operation) => {
    assert.equal(currentTx, tx);
    calls.push(operation);
    if (operation === failure) throw Object.assign(new Error(operation), { status: 409 });
  };
  const admission = {
    async prepare(t, actor, versionId) {
      check(t, 'prepare');
      assert.equal(actor, actorId);
      assert.equal(versionId, config.task.templateVersionId);
      return prepared;
    },
    async planRouting(t, { sellerIds, prepared: handle }) {
      check(t, 'plan');
      assert.equal(handle,prepared);
      assert.deepEqual(sellerIds,routes.map(r=>r.sellerId));
      return {sellers:routes};
    },
    async admit(t, args) {
      check(t, 'admit');
      assert.equal(args.actorId, actorId);
      assert.equal(args.ruleId, run.ruleId);
      assert.equal(args.runId, run.id);
      assert.equal(args.versionId, config.task.templateVersionId);
      assert.equal(args.prepared, prepared);
      assert.ok(args.items.length > 0 && args.items.length <= 200);
      for (const row of args.items) {
        assert.ok((args.sellerIds || [args.sellerId]).includes(row.sellerId));
        assert.equal(row.verdict, 'MATCHED');
      }
      const id = 'task-' + calls.length;
      calls.push({ id, seller: args.sellerId, sellerIds: args.sellerIds, items: args.items.map(i => i.catalogId) });
      return { id };
    },
  };
  const incidents = {
    async ready(t) { check(t, 'ready'); },
    async assertOrdered(t, ruleId, runId) {
      check(t, 'ordered'); assert.equal(ruleId, run.ruleId); assert.equal(runId, run.id);
    },
    async existing(t, ruleId, _items, {includeAssignment}) {
      check(t, 'existing'); assert.equal(ruleId, run.ruleId); assert.equal(includeAssignment,!!routes); return open;
    },
  };
  const tasks = makeRuleTasks({ sql: {}, admission, incidents });
  const dynamic = { ...config, sellerScope:'ALL_ASSIGNED', sellerIds:routes?.map(r=>r.sellerId) };
  return { tx, calls, plan:()=>tasks.planAssigned(tx,{actorId,config:dynamic}),
    assigned:(items,routingPlan,sellerIds=routingPlan.sellerIds)=>tasks.apply(tx,{actorId,run,config:{...dynamic,sellerIds},items,routingPlan}),
    apply: items => tasks.apply(tx, { actorId, run, config, items }) };
}

test('run tasks group only new matching catalog identities by seller and bounded batch', async () => {
  const already = { sellerId: 'seller-a', catalogId: 'existing', taskId: 'prior-task', incidentId: 'prior-incident' };
  const f = fixture([already]);
  const first = Array.from({ length: 201 }, (_, i) => item('seller-a', 'catalog-' + String(i).padStart(3, '0')));
  const newItems = [...first, item('seller-b', 'another-catalog-id')];
  const output = await f.apply([
    item('seller-a', 'missing', 'UNKNOWN'), item('seller-a', 'in-stock', 'UNMATCHED'),
    item('seller-a', 'existing'), ...newItems,
  ]);
  const batches = f.calls.filter(c => c?.items);
  assert.deepEqual(batches.map(b => b.items.length).sort((a, b) => a - b), [1, 1, 200]);
  assert.equal(output.newTaskLinks.length, newItems.length);
  assert.deepEqual(output.taskImpact,{createdTasks:3,reusedTasks:1,newItems:202,reusedItems:1});
  assert.equal(new Set(output.newTaskLinks.map(l => l.catalogId)).size, newItems.length);
  for (const row of newItems) {
    const link = output.newTaskLinks.find(l => l.catalogId === row.catalogId);
    assert.equal(link.sellerId, row.sellerId);
    assert.ok(batches.some(b => b.id === link.taskId && b.seller === row.sellerId && b.items.includes(row.catalogId)));
  }
});

test('a repeat match and observations without new matches require no new admission', async () => {
  const f = fixture([{ catalogId: 'a', sellerId: 'seller-a', taskId: 'prior', incidentId: 'active' }]);
  const result = await f.apply([item('seller-a', 'a'), item('seller-b', 'b', 'UNKNOWN'),
    item('seller-a', 'c', 'UNMATCHED')]);
  assert.deepEqual(result, {newTaskLinks: [],taskImpact:{createdTasks:0,reusedTasks:1,newItems:0,reusedItems:1}});
  assert.equal(f.calls.includes('admit'), false);
});

test('stale execution and failed task preparation stop before an employee receives work', async () => {
  for (const failAt of ['ordered', 'prepare']) {
    const f = fixture([], failAt);
    await assert.rejects(f.apply([item('seller-a', 'a')]), { status: 409 });
    assert.equal(f.calls.includes('admit'), false);
  }
});

const ready = (sellerId, employee, supervisor) => ({sellerId,sellerName:'Shop '+sellerId,status:'READY',
  assignee:{id:employee,name:employee},reviewer:{id:supervisor,name:supervisor}});

test('all assigned sellers share a task only across one employee and one supervisor, while repeat and skipped identities remain untouched',async()=>{
  const a='seller-a',b='seller-b',c='seller-c',d='seller-d',e='unassigned',f='ambiguous',g='many';
  const resolved=[ready(a,'worker','manager1'),ready(b,'worker','manager1'),ready(c,'worker','manager2'),ready(d,'other','manager1')];
  const missing=[{sellerId:e,sellerName:'Shop E',status:'UNAVAILABLE'},
    {sellerId:f,sellerName:'Shop F',status:'AMBIGUOUS'},
    {sellerId:g,sellerName:'Shop G',status:'UNAVAILABLE',reason:'CANDIDATE_LIMIT'}];
  const setup=fixture([{catalogId:'old',sellerId:a,taskId:'previous',assigneeId:'worker',reviewerId:'manager1'}],null,[...resolved,...missing]);
  const plan=await setup.plan();
  assert.deepEqual(plan.routes,resolved);
  assert.deepEqual(plan.skippedSellers,missing);
  assert.deepEqual(plan.sellerIds,[a,b,c,d]);
  const items=[item(a,'old'),item(a,'aa'),item(b,'bb'),item(c,'cc'),item(d,'dd'),item(b,'unknown','UNKNOWN')];
  const {newTaskLinks,assignmentChanges}=await setup.assigned(items,{...plan});
  assert.deepEqual(assignmentChanges,[]);
  assert.deepEqual(setup.calls.filter(c=>c?.items).map(c=>c.sellerIds),[[a,b],[c],[d]]);
  assert.deepEqual(newTaskLinks.map(l=>[l.sellerId,l.catalogId]),[[a,'aa'],[b,'bb'],[c,'cc'],[d,'dd']]);
  assert.equal(newTaskLinks[0].taskId,newTaskLinks[1].taskId);
  assert.equal(setup.calls.filter(c=>c==='prepare').length,1);
  assert.equal(setup.calls.filter(c=>c==='plan').length,1);
  for(const verdict of ['MATCHED','UNMATCHED','UNKNOWN']) {
    const before=setup.calls.length;
    await assert.rejects(setup.assigned([item(e,'excluded',verdict)],plan),{code:'RULES_SOURCE_INTEGRITY'});
    await assert.rejects(setup.assigned([item(a,'no-merchant',verdict)],plan,[b,c,d]),{code:'RULES_SOURCE_INTEGRITY'});
    assert.equal(setup.calls.length,before);
  }
  await assert.rejects(setup.assigned([], {...plan,prepared:{}}), {code:'RULES_SOURCE_INTEGRITY'});
});

test('a shared employee portfolio splits deterministically at both limits with every matched seller represented exactly once per pin',async()=>{
  const sellers=Array.from({length:23},(_,i)=>'seller-'+String(i).padStart(2,'0'));
  const setup=fixture([],null,sellers.map(s=>ready(s,'worker','reviewer')));
  const plan=await setup.plan();
  const items=sellers.flatMap((s,index)=>Array.from({length:index===20?202:1},(_,j)=>item(s,s+'-'+j)));
  const {newTaskLinks}=await setup.assigned(items,plan);
  const batches=setup.calls.filter(c=>c?.items);
  assert.deepEqual(batches.map(b=>[b.sellerIds.length,b.items.length]), [[20,20],[1,200],[3,4]]);
  assert.equal(newTaskLinks.length,items.length);
  assert.equal(new Set(newTaskLinks.map(i=>i.catalogId)).size,items.length);
  assert.ok(batches.every(b=>new Set(b.sellerIds).size===b.sellerIds.length));
});

test('changed open assignments are counted separately per original task and seller without duplicating work or exposing participant identities', async()=>{
  const a='seller-a', b='seller-b', c='seller-c';
  const old=(catalogId,sellerId,taskId,assigneeId,reviewerId)=>({ catalogId,sellerId,taskId,assigneeId,reviewerId });
  const open=[old('1',a,'original','previous-owner','reviewer'),old('2',a,'original','previous-owner','reviewer'),
    old('3',b,'original','previous-owner','reviewer'),old('4',b,'another','worker','previous-supervisor'),
    old('5',c,'unchanged','worker','reviewer')];
  const suite=fixture(open,null,[a,b,c].map(seller=>ready(seller,'worker','reviewer')));
  const plan=await suite.plan();
  const result=await suite.assigned([...open.map(x=>item(x.sellerId,x.catalogId)),item(a,'new')],plan);
  assert.deepEqual(result.assignmentChanges,[
    {taskId:'original',sellerId:a,matched:2},
    {taskId:'original',sellerId:b,matched:1},
    {taskId:'another',sellerId:b,matched:1},
  ]);
  assert.deepEqual(result.newTaskLinks.map(l=>l.catalogId),['new']);
  assert.equal(suite.calls.filter(c=>c==='admit').length,1);
});

test('combined task template admission cannot bypass the management workflow gate',async()=>{
  const calls=[];
  const tx={};
  let profileKey='BUY_BOX_RECOVERY';
  const tasks=makeRuleTasks({
    admission:{async prepare(){calls.push('prepare');return {profileKey};},async admit(){assert.fail('Unsupported template must not reach admission.');}},
    incidents:{async ready(){calls.push('ready');}},
  });
  const combined={...config,source:'CATALOG_GMS'};
  await assert.rejects(tasks.prepare(tx,actorId,combined),{status:409,code:'RULES_TASK_TEMPLATE_UNAVAILABLE'});
  await assert.rejects(tasks.apply(tx,{actorId,run,config:combined,items:[item('seller-a','a')]}),{code:'RULES_TASK_TEMPLATE_UNAVAILABLE'});
  await assert.rejects(tasks.planAssigned(tx,{actorId,config:{...combined,sellerScope:'ALL_ASSIGNED'}}),{code:'RULES_TASK_TEMPLATE_UNAVAILABLE'});
  profileKey='MANAGEMENT_REQUEST';
  assert.equal((await tasks.prepare(tx,actorId,combined)).profileKey,'MANAGEMENT_REQUEST');
  profileKey='BUY_BOX_RECOVERY';
  assert.equal((await tasks.prepare(tx,actorId,{...config,source:'AMAZON_CATALOG'})).profileKey,'BUY_BOX_RECOVERY');
  assert.equal(calls.filter(c=>c==='prepare').length,5);
});
