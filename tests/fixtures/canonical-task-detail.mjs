// Shared test-only fixture for the real canonical task-detail boundary.
// Specialist commands still use each spec's original stateful HTTP handlers.
export async function registerTaskDetailFixture(page,{getTask,profileKey,sourceTaskId,mode,sellers=[{id:'s1',name:'Seller one'}],enabled=true}){
 const actorMode=mode==='manager'?'management':mode==='reviewer'?'review':mode==='worker'?'employee':mode;
 await page.route('**/api/tasks-workspace/detail/tasks/**',route=>{
  const request=route.request(),url=new URL(request.url()),task=getTask();
  const root='/api/tasks-workspace/detail/tasks/'+encodeURIComponent(task.id);
  const send=(data,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify({success:status===200,data})});
  if(request.method()!=='GET'||![root,root+'/evidence'].includes(url.pathname))return route.fallback();
  if(url.searchParams.get('mode')!==actorMode)return send(null,403);
  if(url.pathname===root)return send({
   task:{...task,profileKey:task.profileKey||profileKey},mode:actorMode,
   template:{id:task.templateId||'fixture-template',versionId:task.versionId||'fixture-version',version:1,sourceTaskId,name:task.title},
   sellers,activities:[],canUpdate:false,workflowAvailable:enabled
  });
  return send({taskId:task.id,mode:actorMode,taskRevision:task.revision,files:[],canUpload:false,scannerConfigured:true,
   formats:['pdf','csv','xlsx','png'],maxFileBytes:20*1048576,maxTaskBytes:100*1048576,maxFiles:50,maxRoundFiles:20,
   totalFiles:0,totalBytes:0,roundFiles:0,requirements:{sharedMinimum:0,sharedCount:0,requiredFiles:0,combinedCount:0}});
 });
}
