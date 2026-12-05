'use strict';
// Operator-only activation. Never writes a DB task, approves a plan, changes
// a permission, installs a provider or restarts PM2 automatically.
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {MODES,requestedFlags,configurationAssessment,activationAssessment}=require('../services/tasks/workspaceAvailability');
const envPath=path.join(__dirname,'..','.env');

function rewriteEnv(source,flags,parse){
 const wanted=new Set(flags),original=parse(source),seen=new Set();
 const eol=source.includes('\r\n')?'\r\n':'\n';
 const lines=source.split(/\r?\n/).filter((line,i,all)=>i!==all.length-1||line!=='');
 const next=[];
 for(const line of lines){
  const match=line.match(/^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=/);
  const key=match?.[1];
  if(!wanted.has(key)){next.push(line);continue;}
  // Refuse unusual or multiline settings rather than corrupting the env file.
  if(!/^\s*(?:export\s+)?[A-Z][A-Z0-9_]*\s*=\s*(?:true|false|'true'|'false'|"true"|"false")\s*(?:#.*)?$/.test(line))throw Error('Unsupported existing task setting format.');
  if(!seen.has(key)){next.push(key+'=true');seen.add(key);}
 }
 for(const key of flags)if(!seen.has(key))next.push(key+'=true');
 const output=next.join(eol)+eol,parsed=parse(output);
 for(const key of new Set([...Object.keys(original),...Object.keys(parsed)])){
  if(wanted.has(key)){if(parsed[key]!=='true')throw Error('Task setting was not updated.');}
  else if(original[key]!==parsed[key])throw Error('Non-task configuration would change.');
 }
 return output;
}
function persistEnv(file,original,next){
 if(original===next)return {changed:false,backup:null};
 const stat=fs.lstatSync(file);
 if(!stat.isFile()||stat.isSymbolicLink())throw Error('Use the actual regular backend .env file.');
 const suffix=Date.now()+'-'+randomUUID().slice(0,8);
 const backup=file+'.tasks-backup.'+suffix,temp=file+'.tasks-temp.'+suffix;
 fs.writeFileSync(backup,original,{mode:0o600,flag:'wx'});
 try{
  fs.writeFileSync(temp,next,{mode:0o600,flag:'wx'});
  if(fs.readFileSync(file,'utf8')!==original)throw Error('Environment changed concurrently; no update applied.');
  fs.renameSync(temp,file);
 }finally{if(fs.existsSync(temp))fs.unlinkSync(temp);}
 return {changed:true,backup:path.basename(backup)};
}
async function run(argv=process.argv.slice(2)){
 const [action,mode='workspace',...args]=argv;
 if(!['inspect','enable'].includes(action)||!MODES.includes(mode)||args.some(x=>x!=='--approve-existing-work')||args.length>1){
  throw Error('Usage: node scripts/tasksWorkspaceConfig.js <inspect|enable> <workspace|manual|recurring|all-manual|all-recurring> [--approve-existing-work]');
 }
 const dotenv=require('dotenv');
 const inherited={...process.env};
 const exists=fs.existsSync(envPath);
 if(action==='enable'&&!exists)throw Error('Existing backend .env required; do not replace production credentials.');
 const original=exists?fs.readFileSync(envPath,'utf8'):'';
 dotenv.config({path:envPath,quiet:true});
 const db=require('../database/db'),cert=require('../services/tasks/r21Certification'),startup=require('../services/taskRuntimeStartup');
 const safe=async fn=>{try{return await fn();}catch{return {ready:false,reason:'CHECK_UNAVAILABLE'};}};
 const schema=await safe(()=>cert.inspectSchema(db));
 const runtime=await safe(()=>startup.inspectReadiness({database:db}));
 const evidence=mode==='workspace'?{ready:null,required:false}:await safe(async()=>({ready:await require('../services/tasks/evidenceScanner').scanEvidence(Buffer.from('RetailOps task file screening probe\n'))===true,required:true}));
 const configuration=configurationAssessment(process.env,mode);
 const assessment=activationAssessment({mode,env:process.env,schema,runtime,evidenceReady:evidence.ready,approvePending:args.includes('--approve-existing-work')});
 const overrides=requestedFlags(mode).filter(key=>inherited[key]!==undefined&&inherited[key]!=='true');
 if(action==='enable'&&overrides.length){assessment.blockers.push('PROCESS_ENV_OVERRIDES');assessment.ready=false;}
 const report={mode,configuration,schema:{ready:schema.ready===true,missing:schema.missing||null},runtime:{ready:runtime.ready===true,mode:runtime.mode||null,missing:runtime.missing||[]},evidence,activation:assessment,processOverrides:overrides,
  trustedProviderCertification:false,productionCertified:false};
 if(action==='enable'&&assessment.ready){
  const next=rewriteEnv(original,assessment.flags,dotenv.parse);
  report.file=persistEnv(envPath,original,next);
  report.restartRequired=true;
  // Print only allowlisted boolean assignments, never other environment values.
  report.reloadCommand=assessment.flags.map(key=>key+'=true').join(' ')+' pm2 reload retailops-api --update-env';
 }
 process.stdout.write(JSON.stringify(report,null,2)+'\n');
 return action==='enable'?Number(!assessment.ready):Number(!assessment.ready||!configuration.ready);
}
if(require.main===module)run().then(code=>process.exit(code)).catch(()=>{
 console.error('Task workspace configuration check failed. Verify the command, existing environment file and database access. No database task data was changed.');
 process.exit(1);
});
module.exports={rewriteEnv,persistEnv};
