'use strict';
// Disposable resolution only. Never writes a Git ref, invokes a deploy, reads
// production credentials, or runs package lifecycle scripts.
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const root=process.cwd(),out=path.join(root,'candidate-output');
fs.mkdirSync(out,{recursive:true});
const tarball='https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz';
const obsolete=['@clerk/clerk-sdk-node','@socket.io/pm2','xmldom'];
for(const name of obsolete){
 const check=spawnSync('git',['grep','-n','-F',name,'--','backend/**/*.js','backend/**/*.cjs','backend/**/*.mjs','backend/**/*.ts','backend/**/*.sh','Dockerfile.backend','docker-compose.yml','src/**/*.js','src/**/*.jsx','src/**/*.ts','src/**/*.tsx'],{encoding:'utf8'});
 if(check.status===0){console.error('Existing code reference prevents removal:',name);console.error(check.stdout);process.exit(1);}
 if(check.status!==1)throw Error('Source reference scan failed: '+name);
}
const manifestNames=['package.json','package-lock.json','backend/package.json','backend/package-lock.json'];
const before=Object.fromEntries(manifestNames.map(n=>[n,JSON.parse(fs.readFileSync(n,'utf8'))]));
function npm(cwd,args,{allowVulnerabilities=false,report}={}){
 const r=spawnSync('npm',args,{cwd,encoding:'utf8',maxBuffer:16*1024*1024,env:{...process.env,npm_config_ignore_scripts:'true',npm_config_fetch_retries:'1'}});
 if(report)fs.writeFileSync(path.join(out,report),r.stdout||'');
 if(r.stderr)process.stderr.write(r.stderr);
 if(!report&&r.stdout)process.stdout.write(r.stdout);
 if(r.error||r.signal||r.status!==0&&!(allowVulnerabilities&&r.status===1))throw Error('npm '+args.join(' ')+' failed: '+r.status);
 return r.status;
}
let failed=false;
for(const [dir,label] of [[root,'root'],[path.join(root,'backend'),'backend']]){
 const file=path.join(dir,'package.json'),p=JSON.parse(fs.readFileSync(file,'utf8'));
 p.dependencies.xlsx=tarball;
 p.overrides={...p.overrides,'ws@8':'8.23.0'};
 if(label==='root'){
  p.dependencies.dompurify='^3.5.0';
  p.overrides['minimist@1']='1.2.8';
 }else{
  for(const name of obsolete)delete p.dependencies[name];
  // Bull 4 matches the modern queue API already used in the application.
  // Production queue compatibility/maintenance is a separate release gate.
  p.dependencies.bull='4.16.5';
  p.dependencies.pm2='^7.1.4';
  p.overrides['engine.io@6']='^6.6.13';
 }
 fs.writeFileSync(file,JSON.stringify(p,null,2)+'\n');
 try{
  npm(dir,['install','--package-lock-only','--ignore-scripts','--no-audit','--no-fund']);
  npm(dir,['audit','fix','--package-lock-only','--ignore-scripts','--omit=dev','--no-fund'],{allowVulnerabilities:true});
  const status=npm(dir,['audit','--package-lock-only','--omit=dev','--audit-level=high','--json'],{allowVulnerabilities:true,report:label+'-audit.json'});
  const audit=JSON.parse(fs.readFileSync(path.join(out,label+'-audit.json'),'utf8'));
  if(audit.error||!audit.metadata?.vulnerabilities)throw Error('Audit did not return vulnerability metadata.');
  console.log(label+' audit: '+JSON.stringify(audit.metadata.vulnerabilities));
  if(status!==0)failed=true;
 }catch(e){console.error(label+' resolution failed:',e.message);failed=true;}
}
const patches=[];
for(const name of manifestNames){
 const raw=fs.readFileSync(name,'utf8'),after=JSON.parse(raw);
 fs.writeFileSync(path.join(out,name.replaceAll('/','-')),raw);
 if(name.endsWith('package-lock.json')){
  if(before[name].lockfileVersion!==3||after.lockfileVersion!==3)throw Error('Unexpected lock format');
  const {packages,...header}=after;
  const removed=Object.keys(before[name].packages).filter(k=>!Object.hasOwn(packages,k));
  const upsert=Object.fromEntries(Object.entries(packages).filter(([k,v])=>JSON.stringify(v)!==JSON.stringify(before[name].packages[k])));
  patches.push({path:name,header,removed,upsert});
 }else patches.push({path:name,content:after});
}
const patch=JSON.stringify(patches);
fs.writeFileSync(path.join(out,'patch.json'),patch);
for(let i=0;i<patch.length;i+=3000)console.log('R26DEP_PATCH '+String(i/3000).padStart(5,'0')+' '+patch.slice(i,i+3000));
console.log('R26DEP_PATCH_END '+Math.ceil(patch.length/3000));
process.exitCode=failed?1:0;
