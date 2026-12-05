'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {REQUIRED_JOBS,validateRelease,verifyFromGitHub}=require('./release-ci-gate.cjs');
const sha='a'.repeat(40),repo='Brandcentral-Pvt/RetailOps';
function fixture(branch='main'){
 return {repo,branch,sha,currentSha:sha,expectedRun:'123',expectedAttempt:'2',
  run:{id:123,run_attempt:2,name:'CI Pipeline',path:'.github/workflows/ci.yml',event:'push',head_branch:branch,head_sha:sha,head_repository:{full_name:repo},status:'completed',conclusion:'success'},
  jobs:REQUIRED_JOBS.map(name=>({name,status:'completed',conclusion:'success',run_attempt:2}))};
}
test('both main and develop require the exact successful push and every release job',()=>{
 for(const branch of ['main','develop'])assert.deepEqual(validateRelease(fixture(branch)),{sha,runId:'123',attempt:'2'});
});
test('rejects stale SHA, fork, pull request, wrong branch, skipped or failed CI and changed run/attempt',()=>{
 for(const mutate of [
  f=>f.currentSha='b'.repeat(40),f=>f.run.head_sha='b'.repeat(40),
  f=>f.run.head_repository.full_name='other/RetailOps',f=>f.run.event='pull_request',
  f=>f.run.head_branch='develop',f=>f.run.conclusion='skipped',f=>f.run.conclusion='failure',
  f=>f.run.status='in_progress',f=>f.expectedRun='124',f=>f.expectedAttempt='1',
  f=>f.run.path='.github/workflows/other.yml',f=>f.branch='feature'
 ]){const f=fixture();mutate(f);assert.throws(()=>validateRelease(f));}
});
test('rejects missing, duplicate, stale attempt and unsuccessful jobs',()=>{
 for(const mutate of [
  f=>f.jobs.pop(),f=>f.jobs.push({...f.jobs[0]}),f=>f.jobs[0].conclusion='failure',
  f=>f.jobs[0].conclusion='skipped',f=>f.jobs[0].status='in_progress',
  f=>f.jobs[0].run_attempt=1,f=>f.jobs.push({name:'Additional check',status:'completed',conclusion:'failure'})
 ]){const f=fixture();mutate(f);assert.throws(()=>validateRelease(f));}
});
test('rechecks the latest run and branch after reading the attempt-specific jobs',()=>{
 const f=fixture(),env={REPO:repo,DEPLOY_BRANCH:'main',EVENT_SHA:sha,EXPECTED_CI_RUN:'123',EXPECTED_CI_ATTEMPT:'2'};
 const call=(change)=>{let refs=0,runs=0;return path=>{
  if(path.includes('/git/ref/'))return {object:{sha:++refs===2&&change==='branch'?'b'.repeat(40):sha}};
  if(path.includes('/actions/workflows/'))return {workflow_runs:[{...f.run,run_attempt:++runs===2&&change==='attempt'?3:2}]};
  assert.match(path,/\/123\/attempts\/2\/jobs/);
  return {total_count:f.jobs.length,jobs:f.jobs};
 };};
 assert.equal(verifyFromGitHub(env,call()).sha,sha);
 assert.throws(()=>verifyFromGitHub(env,call('branch')),/Branch changed/);
 assert.throws(()=>verifyFromGitHub(env,call('attempt')),/CI run changed/);
});
test('fails closed on incomplete job inventory and API failures',()=>{
 const f=fixture(),env={REPO:repo,DEPLOY_BRANCH:'main',EVENT_SHA:sha};
 assert.throws(()=>verifyFromGitHub(env,path=>{
  if(path.includes('/git/ref/'))return {object:{sha}};
  if(path.includes('/actions/workflows/'))return {workflow_runs:[f.run]};
  return {total_count:100,jobs:f.jobs};
 }),/Incomplete CI job inventory/);
 assert.throws(()=>verifyFromGitHub(env,()=>{throw new Error('unavailable');}),/unavailable/);
});
