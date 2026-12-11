import test from 'node:test';
import assert from 'node:assert/strict';
import {assertTaskUiGraph,taskSource} from './task-ui-boundary.mjs';
import tasksApi from '../src/modules/tasks/services/tasksApi.js';
test('task details can include the products assigned by a rule',()=>{
 const modules=['components/TaskDetailModal.jsx','components/RuleTaskProducts.jsx'];
 assert.deepEqual(assertTaskUiGraph(modules.map(p=>'src/modules/tasks/'+p),{requireRoots:false}),modules.toSorted());
});
test('the rebuilt UI admits specialist components and read-only history, not prior operational screens or CSS',()=>{
 assert.deepEqual(assertTaskUiGraph(['/repo/src/modules/tasks/pages/ManagementR4Page.jsx','C:\\repo\\src\\modules\\tasks\\pages\\LegacyArchivePage.jsx','/repo/src/modules/tasks/components/TaskDetailModal.jsx?direct','/repo/src/App.jsx'],{requireRoots:false}),['components/TaskDetailModal.jsx','pages/LegacyArchivePage.jsx','pages/ManagementR4Page.jsx']);
 for(const path of ['pages/MyDayPage.jsx','components/ReplacementEmployeeWorkspace.jsx','components/TaskExperienceSwitch.jsx','components/TaskOversightPanel.jsx','views/oos/OosTaskView.jsx','task-module.css','services/retainedTasksApi.js','components/UnreviewedWidget.jsx']){
  assert.throws(()=>assertTaskUiGraph(['src/modules/tasks/'+path],{requireRoots:false}),/Unreviewed or retired/);
 }
 assert.throws(()=>assertTaskUiGraph(['src/modules/tasks/pages/CleanTasksWorkspace.jsx']),/Required task UI modules missing/);
 assert.equal(taskSource('src/components/dashboard/TaskItem.jsx'),null);
});
test('active API exposes current task operations, not retired mutation or reporting methods',()=>{
 for(const method of ['r23Create','r25Change','taskDetail','uploadTaskEvidence','r18Create','canonicalCreateDraft','r4Review','r5Review','r6Review','r7Review','r8Review','r9Review','r10Review','r11Review','r12Review','r13Review','r27Overview','r15Archive'])assert.equal(typeof tasksApi[method],'function',method);
 for(const method of ['createInstance','deleteTemplate','transitionStatus','bulkTransition','studioPublish','employeeWorkspaceCommand','oversightTasks','reviewDecision','generateRoutineToday','getDashboardSummary'])assert.equal(Object.hasOwn(tasksApi,method),false,method);
});

test('demo work area is reviewed UI, separate from retired task execution',()=>{
 const modules=['components/WorkflowWorkspacePreview.jsx','components/WorkflowDemoPreview.jsx','components/workflowDemo.css','utils/workflowDemoCatalog.mjs','utils/workflowDemoFixtures.mjs'];
 assert.deepEqual(assertTaskUiGraph(modules.map(p=>'src/modules/tasks/'+p),{requireRoots:false}),modules.toSorted());
});
