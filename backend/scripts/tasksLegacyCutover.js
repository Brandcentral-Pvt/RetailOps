#!/usr/bin/env node
'use strict';
// Only the deployment operator can transition the durable cutover control.
// No HTTP write endpoint and no migration automatically changes the mode.
const fs=require('node:fs');
const {execFileSync}=require('node:child_process');
const policy=require('../services/tasks/r15CutoverPolicy');
function parseArgs(args,read=fs.readFileSync){
 if(args.length===1&&['status','preflight','reconcile'].includes(args[0]))return {command:args[0]};
 if(args[0]!=='set'||!policy.MODES.includes(args[1]))throw Error('Use status, preflight, reconcile, or set COMPATIBLE|DRAINING|CANONICAL_ONLY with reviewed evidence.');
 const allowed=['--expected-epoch','--actor','--reason','--inventory-hash','--commit','--manifest','--rollback-receipt'],options={};
 for(let i=2;i<args.length;i+=2){const k=args[i],v=args[i+1];if(!allowed.includes(k)||v===undefined||Object.hasOwn(options,k))throw Error('Unknown, missing or duplicate cutover argument.');options[k]=v;}
 for(const k of allowed.slice(0,5))if(!options[k])throw Error(k+' is required.');
 if(!/^(0|[1-9]\d*)$/.test(options['--expected-epoch']))throw Error('Explicit cutover epoch required.');
 let manifest;
 if(options['--manifest']){const b=read(options['--manifest']);if(b.length>128*1024)throw Error('Release manifest exceeds 128 KiB.');manifest=JSON.parse(String(b));}
 return {command:'set',input:{mode:args[1],expectedEpoch:Number(options['--expected-epoch']),actor:options['--actor'],reason:options['--reason'],expectedInventoryHash:options['--inventory-hash'],commit:options['--commit'],...(manifest?{manifest}:{}),...(options['--rollback-receipt']?{rollbackReceipt:options['--rollback-receipt']}:{})}};
}
async function main(args){
 const parsed=parseArgs(args),database=require('../database/db'),{makeCutover}=require('../services/tasks/r15CutoverService');
 // A release operator must provide the actual checked-out deployed revision.
 if(parsed.command==='set'){
   const sha=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
   if(sha!==parsed.input.commit)throw Error('The declared deployed revision does not match this checkout.');
 }
 const pool=await database.getPool();
 try{
   const svc=makeCutover({sql:database.sql,getPool:async()=>pool});
   const result=parsed.command==='set'?await svc.transition(parsed.input):await svc.preflight();
   process.stdout.write(JSON.stringify(result,null,2)+'\n');
   if(parsed.command==='reconcile'&&result.reconciliation?.match!==true)process.exitCode=2;
 }finally{await pool.close();}
}
if(require.main===module)main(process.argv.slice(2)).catch(err=>{const e=require('../services/taskRuntimeControl').normalizeError(err);process.stderr.write((e.code||'TASKS_R15_FAILED')+': '+(e.code?.startsWith('TASKS_')?e.message:'Cutover command failed. Inspect operator arguments and database readiness.')+'\n');process.exitCode=1;});
module.exports={parseArgs,main};
