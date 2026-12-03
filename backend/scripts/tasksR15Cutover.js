'use strict';
// This command is for an authorized deployment operator on the server, not
// an HTTP mutation endpoint. No credentials or evidence contents are logged.
const fs=require('node:fs'),path=require('node:path');
require('dotenv').config({path:path.join(__dirname,'..','.env')});
const svc=require('../services/tasks/r15CutoverService');
async function main(){
 const [command,file,...extra]=process.argv.slice(2);
 if(extra.length||!['inspect','transition'].includes(command)||command==='inspect'&&file||command==='transition'&&!file)throw Error('Usage: node backend/scripts/tasksR15Cutover.js inspect | transition <reviewed-request.json>');
 let result;
 if(command==='inspect')result=await svc.inspect();
 else{
  const stat=fs.statSync(file);if(!stat.isFile()||stat.size>65536)throw Error('Provide one reviewed JSON transition request up to 64 KB.');
  result=await svc.transition(JSON.parse(fs.readFileSync(file,'utf8')));
 }
 process.stdout.write(JSON.stringify(result,null,2)+'\n');
}
main().then(()=>process.exit(0)).catch(e=>{console.error('Cutover refused:',String(e?.code||'ERROR'),String(e?.code||'').startsWith('TASK')?e.message:'Inspect the deployment database and request format.');process.exit(1);});
