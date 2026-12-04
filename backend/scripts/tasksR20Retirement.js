'use strict';
const path=require('node:path');
require('dotenv').config({path:path.join(__dirname,'..','.env')});
const retirement=require('../services/tasks/r20Retirement');
async function main(){
 if(process.argv.slice(2).join(' ')!=='inspect')throw Error('Usage: node backend/scripts/tasksR20Retirement.js inspect');
 const result=await retirement.inspect();
 process.stdout.write(JSON.stringify({...result,configured:retirement.enabled()},null,2)+'\n');
 process.exitCode=result.ready?0:1;
}
main().then(()=>process.exit(process.exitCode||0)).catch(()=>{console.error('Retirement preflight unavailable.');process.exit(1);});
