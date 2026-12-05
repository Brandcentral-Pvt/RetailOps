'use strict';
// No deployment credentials are needed for this read-only GitHub Actions gate.
const {execFileSync}=require('node:child_process');
const fs=require('node:fs');
const REQUIRED_JOBS=Object.freeze([
 'Frontend CI','Backend CI','Security Audit','Docker Build and Database Startup',
 'Tasks release acceptance / contracts','Tasks release acceptance / sql-performance',
 'Tasks release acceptance / clean-release'
]);
const requireCondition=(ok,message)=>{if(!ok)throw new Error(message);};
function validateRelease({repo,branch,sha,currentSha,run,jobs,expectedRun,expectedAttempt}){
 requireCondition(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo),'Invalid repository');
 requireCondition(['main','develop'].includes(branch),'Invalid deployment branch');
 requireCondition(/^[0-9a-f]{40}$/.test(sha)&&currentSha===sha,'Target is no longer the current branch revision');
 requireCondition(run?.name==='CI Pipeline'&&run.path==='.github/workflows/ci.yml'&&
  run.event==='push'&&run.head_branch===branch&&run.head_sha===sha&&
  run.head_repository?.full_name===repo&&run.status==='completed'&&run.conclusion==='success',
  'No successful CI Pipeline push run for the exact target revision');
 requireCondition(Number.isSafeInteger(run.id)&&run.id>0&&Number.isSafeInteger(run.run_attempt)&&run.run_attempt>0,'Invalid CI run identity');
 if(expectedRun)requireCondition(String(run.id)===String(expectedRun),'CI run changed after authorization');
 if(expectedAttempt)requireCondition(String(run.run_attempt)===String(expectedAttempt),'CI attempt changed after authorization');
 requireCondition(Array.isArray(jobs),'Missing CI job inventory');
 for(const name of REQUIRED_JOBS){
  const found=jobs.filter(job=>job.name===name);
  requireCondition(found.length===1&&found[0].status==='completed'&&found[0].conclusion==='success'&&
   found[0].run_attempt===run.run_attempt,'Required job did not pass this CI attempt: '+name);
 }
 requireCondition(jobs.every(job=>job.status==='completed'&&job.conclusion==='success'),'CI attempt contains a non-successful job');
 return {sha,runId:String(run.id),attempt:String(run.run_attempt)};
}
function gh(path){
 return JSON.parse(execFileSync('gh',['api',path],{encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:30000,maxBuffer:8*1024*1024}));
}
function verifyFromGitHub(env=process.env,api=gh){
 const {REPO:repo,DEPLOY_BRANCH:branch,EVENT_SHA:sha,EXPECTED_CI_RUN:expectedRun,EXPECTED_CI_ATTEMPT:expectedAttempt}=env;
 requireCondition(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo||'')&&
  ['main','develop'].includes(branch)&&/^[0-9a-f]{40}$/.test(sha||''),'Invalid release target');
 const branchRef='repos/'+repo+'/git/ref/heads/'+branch;
 const currentSha=api(branchRef).object?.sha;
 requireCondition(currentSha===sha,'Target is no longer the current branch revision');
 const latest=()=>api('repos/'+repo+'/actions/workflows/ci.yml/runs?event=push&branch='+branch+'&head_sha='+sha+'&per_page=1').workflow_runs?.[0];
 const run=latest();
 requireCondition(Number.isSafeInteger(run?.id)&&run.id>0&&Number.isSafeInteger(run.run_attempt)&&run.run_attempt>0,'No exact-revision CI run');
 const jobs=[];
 for(let page=1;page<=5;page++){
  const data=api('repos/'+repo+'/actions/runs/'+run.id+'/attempts/'+run.run_attempt+'/jobs?per_page=100&page='+page);
  requireCondition(Array.isArray(data.jobs)&&Number.isSafeInteger(data.total_count)&&data.total_count>=0,'Invalid CI job response');
  jobs.push(...data.jobs);
  if(jobs.length>=data.total_count){requireCondition(jobs.length===data.total_count,'Inconsistent CI job inventory');break;}
  requireCondition(data.jobs.length===100&&page<5,'Incomplete CI job inventory');
 }
 const approved=validateRelease({repo,branch,sha,currentSha,run,jobs,expectedRun,expectedAttempt});
 const after=latest();
 requireCondition(after?.id===run.id&&after.run_attempt===run.run_attempt&&after.status==='completed'&&after.conclusion==='success','CI run changed during verification');
 requireCondition(api(branchRef).object?.sha===sha,'Branch changed during verification');
 return approved;
}
if(require.main===module){
 try{
  const approved=verifyFromGitHub();
  if(process.env.GITHUB_OUTPUT)fs.appendFileSync(process.env.GITHUB_OUTPUT,'sha='+approved.sha+'\nrun_id='+approved.runId+'\nattempt='+approved.attempt+'\n');
  console.log('Verified CI '+approved.runId+' attempt '+approved.attempt+' for '+approved.sha);
 }catch(error){
  // API errors can include credentials in diagnostics; never print raw stderr.
  console.error('::error::'+(error.code?'GitHub CI verification failed':error.message));
  process.exitCode=1;
 }
}
module.exports={REQUIRED_JOBS,validateRelease,verifyFromGitHub};
