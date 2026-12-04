'use strict';
const path=require('node:path');
const {pathToFileURL}=require('node:url');
require('dotenv').config({path:path.join(__dirname,'..','.env')});
const certification=require('../services/tasks/r21Certification');
async function main(){
 const [command,expected,dist,...extra]=process.argv.slice(2);
 if(command!=='inspect'||!/^[a-f0-9]{40}$/.test(expected||'')||!dist||extra.length)throw Error('Usage: node backend/scripts/tasksR21Certify.js inspect <expected-deployed-commit-sha> <deployed-dist-directory>');
 const root=path.join(__dirname,'../..');
 const artifacts=await import(pathToFileURL(path.join(root,'scripts/task-release-manifest.mjs')).href);
 let revision={expected,actual:null,clean:false};
 try{revision={expected,...artifacts.gitRevision(root)};}catch{}
 const cleanBuild=artifacts.verifyRelease(path.resolve(dist),expected);
 const report=await certification.inspect({revision,cleanBuild});
 process.stdout.write(JSON.stringify(report,null,2)+'\n');
 // Machine readiness does not authorize deployment or assert live certification.
 return report.machineReady?0:1;
}
main().then(code=>process.exit(code)).catch(()=>{console.error('Production certification inspection refused or unavailable. Review the exact revision, build path and database connection.');process.exit(1);});
