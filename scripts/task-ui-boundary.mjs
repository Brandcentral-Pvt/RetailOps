// Every production build must prove that its actual module graph contains
// only the rebuilt task UI. A manifest containing six new pages is not enough.
const roots = [
 'pages/CleanTasksWorkspace.jsx','pages/CanonicalTemplateIdentityPage.jsx','pages/LegacyArchivePage.jsx',
 'pages/RecurringTasksPage.jsx','pages/ManagementR4Page.jsx','pages/BuyBoxR5Page.jsx',
 'pages/OosR6Page.jsx','pages/AspR7Page.jsx','pages/CoordinationR8Page.jsx','pages/DfR9Page.jsx',
 'pages/PoR10Page.jsx','pages/ListingR11Page.jsx','pages/PerformanceR12Page.jsx','pages/ReportsR13Page.jsx',
 'components/TasksModuleLayout.jsx','components/TaskDetailModal.jsx','components/WorkflowWorkspacePreview.jsx','components/WorkflowDemoPreview.jsx','services/tasksApi.js'
];
const reviewed = new Set([
 ...roots,
 ...[
 'AspR7Entry','AssignmentAvailabilityModal','BusinessR4Calendars','BuyBoxR5Entry','CleanTaskOperations',
 'CreateTaskModal','DfR9Entry','ListingR11Entry','ManagementR4Entry','ManagementR4Handoffs',
 'OosR6Entry','PerformanceR12Entry','PoR10Entry','R6LegacyReconciliation','R8CoordinationEntry',
 'ReportsR13Entry','RuleTaskProducts','TaskAssignmentPanel','TaskAttentionInbox','TaskEvidencePanel','TaskInventoryPanel','TaskProductivityPanel',
 'TaskTeamSelect','TaskWorkspaceUi'
 ].map(name=>'components/'+name+'.jsx'),
 ...[
 'CanonicalImport','CanonicalTemplateEditor','CanonicalTemplateLibrary','MasterTemplateSetup',
 'PolicyEditor','SourceReview','StudioUi','TemplateNavigationGuard'
 ].map(name=>'components/canonical/'+name+'.jsx'),
 ...[
 'buyBoxR5Entry','cleanTaskOperations','createTaskModal','managementR4Entry','taskAssignmentPanel',
 'taskAttentionInbox','taskDetailModal','taskEvidencePanel','taskProductivity','taskWorkspaceUi','workflowDemo'
 ].map(name=>'components/'+name+'.css'),
 'components/canonical/canonicalStudio.css','components/taskDetailContext.js','components/workflowApiContext.js','components/taskWorkRenderers.jsx',
 ...['aspR7','coordinationR8','dfR9','managementR4','oosR6','r5BuyBox','recurringTasks'].map(name=>'pages/'+name+'.css'),
 'taskWorkspaceR19.css','services/workspaceTransport.mjs',
 'hooks/templateNavigationGuard.js','hooks/useUnsavedTemplate.js','hooks/useSpecialistTasks.js',
 'constants/index.js','constants/workflowStatuses.js',
 ...['canonicalStudio','cleanWorkspace','exportUtils','rbac','taskHealth','taskNavigation','templateNavigation','templateValidation'].map(name=>'utils/'+name+'.js'),
 ...['r4WorkflowStarter','simpleTemplateSettings','retiredNavigation','taskActivityAreas','workflowWorkspace','workflowDemoCatalog','workflowDemoFixtures','workflowDemoData','workflowDemoApi'].map(name=>'utils/'+name+'.mjs')
]);
export function taskSource(id) {
 const clean=String(id).replaceAll('\\','/').split('?')[0];
 const marker='src/modules/tasks/';
 const index=clean.indexOf(marker);
 return index<0?null:clean.slice(index+marker.length);
}
export function assertTaskUiGraph(ids,{requireRoots=true}={}) {
 const sources=[...new Set(Array.from(ids,taskSource).filter(Boolean))].sort();
 const unexpected=sources.filter(path=>!reviewed.has(path));
 if(unexpected.length)throw Error('Unreviewed or retired task UI modules: '+unexpected.join(', '));
 const missing=requireRoots?roots.filter(path=>!sources.includes(path)):[];
 if(missing.length)throw Error('Required task UI modules missing: '+missing.join(', '));
 return sources;
}
export function taskUiBoundary() {
 return {
  name:'retailops-task-ui-boundary',
  apply:'build',
  generateBundle(_options,bundle){
   const ids=new Set(this.getModuleIds());
   for(const output of Object.values(bundle))if(output.type==='chunk')for(const id of Object.keys(output.modules))ids.add(id);
   const modules=assertTaskUiGraph(ids);
   this.emitFile({type:'asset',fileName:'task-ui-inventory.json',source:JSON.stringify({schemaVersion:1,modules},null,2)+'\n'});
   console.log('Verified canonical task UI module graph ('+modules.length+' reviewed modules).');
  }
 };
}
