import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
const RECEIPT='task-release-manifest.json';
const REQUIRED=['CleanTasksWorkspace.jsx','CanonicalTemplateIdentityPage.jsx','LegacyArchivePage.jsx','RecurringTasksPage.jsx'].map(x=>'src/modules/tasks/pages/'+x);
const RETIRED=['MyDayPage.jsx','OperationsCenterPage.jsx','ReviewQueuePage.jsx','TaskTemplatesPage.jsx','TaskReportsPage.jsx','TemplateDetailPage.jsx'].map(x=>'src/modules/tasks/pages/'+x);
export function gitRevision(cwd=process.cwd()){
 const actual=execFileSync('git',['rev-parse','HEAD'],{cwd,encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim();
 let clean=true;
 try{execFileSync('git',['diff','--quiet','HEAD','--'],{cwd,stdio:'ignore'});}catch{clean=false;}
 return {actual,clean};
}
function digest(file){return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');}
function scan(root){
 const assets={};
 function visit(relative=''){
  const dir=path.join(root,relative);
  for(const entry of fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
   const key=relative?relative+'/'+entry.name:entry.name;
   if(key===RECEIPT)continue;
   if(entry.isSymbolicLink())throw Error('Symlinks are not allowed in a release artifact.');
   if(entry.isDirectory())visit(key);
   else if(entry.isFile())assets[key]=digest(path.join(root,key));
   else throw Error('Unexpected release artifact entry.');
  }
 }
 if(!fs.statSync(root).isDirectory()||fs.lstatSync(root).isSymbolicLink())throw Error('Expected an ordinary build directory.');
 visit();return Object.fromEntries(Object.entries(assets).sort(([a],[b])=>a.localeCompare(b)));
}
function validateBuild(root){
 const manifest=JSON.parse(fs.readFileSync(path.join(root,'.vite','manifest.json'),'utf8'));
 if(REQUIRED.some(x=>!Object.hasOwn(manifest,x))||RETIRED.some(x=>Object.hasOwn(manifest,x)))throw Error('Artifact is not a clean Tasks build.');
}
export function createRelease(root,revision){
 if(!/^[a-f0-9]{40}$/.test(revision))throw Error('Exact commit required.');
 validateBuild(root);
 const assets=scan(root);
 const receipt={schemaVersion:1,revision,cleanTasksWorkspace:true,assets};
 fs.writeFileSync(path.join(root,RECEIPT),JSON.stringify(receipt,null,2)+'\n');
 return {ready:true,revision,assetCount:Object.keys(assets).length};
}
export function verifyRelease(root,revision){
 try{
  if(!/^[a-f0-9]{40}$/.test(revision))throw Error('Exact revision required.');
  validateBuild(root);
  const file=path.join(root,RECEIPT);
  if(fs.lstatSync(file).isSymbolicLink()||fs.statSync(file).size>5*1024*1024)throw Error('Invalid release manifest.');
  const r=JSON.parse(fs.readFileSync(file,'utf8')),assets=scan(root);
  if(r.schemaVersion!==1||r.revision!==revision||r.cleanTasksWorkspace!==true||JSON.stringify(r.assets)!==JSON.stringify(assets))throw Error('Release bytes do not match manifest.');
  return {ready:true,revision,assetCount:Object.keys(assets).length,manifestSha256:digest(file),localArtifactOnly:true};
 }catch{return {ready:false,reason:'CLEAN_RELEASE_ARTIFACT_MISMATCH_OR_MISSING'};}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
 try{
  const [action,dir='dist',...extra]=process.argv.slice(2);
  if(extra.length||!['create','verify'].includes(action))throw Error('Usage: node scripts/task-release-manifest.mjs create|verify [dist]');
  const revision=gitRevision();
  if(!revision.clean)throw Error('Tracked source has uncommitted changes.');
  const result=action==='create'?createRelease(dir,revision.actual):verifyRelease(dir,revision.actual);
  console.log(JSON.stringify(result,null,2));process.exitCode=result.ready?0:1;
 }catch(e){console.error('Task release artifact check failed:',e.message);process.exitCode=1;}
}
