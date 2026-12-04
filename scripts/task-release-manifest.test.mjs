import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRelease,verifyRelease} from './task-release-manifest.mjs';
const sha='a'.repeat(40);
test('release manifest checks clean entrypoints, exact commit and artifact bytes',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'tasks-release-'));
 try{
  fs.mkdirSync(path.join(root,'.vite'));fs.mkdirSync(path.join(root,'assets'));
  const manifest=Object.fromEntries(['CleanTasksWorkspace.jsx','CanonicalTemplateIdentityPage.jsx','LegacyArchivePage.jsx','RecurringTasksPage.jsx'].map(x=>['src/modules/tasks/pages/'+x,{file:'assets/task.js'}]));
  const source=path.join(root,'.vite','manifest.json'),asset=path.join(root,'assets','task.js');
  fs.writeFileSync(source,JSON.stringify(manifest));fs.writeFileSync(asset,'reviewed build');fs.writeFileSync(path.join(root,'index.html'),'<html></html>');
  assert.equal(createRelease(root,sha).ready,true);assert.equal(verifyRelease(root,sha).ready,true);
  assert.equal(verifyRelease(root,'b'.repeat(40)).ready,false);
  fs.writeFileSync(asset,'changed build');assert.equal(verifyRelease(root,sha).ready,false);
  fs.writeFileSync(asset,'reviewed build');fs.writeFileSync(path.join(root,'extra.js'),'unexpected');assert.equal(verifyRelease(root,sha).ready,false);
  fs.unlinkSync(path.join(root,'extra.js'));assert.equal(verifyRelease(root,sha).ready,true);
  manifest['src/modules/tasks/pages/MyDayPage.jsx']={file:'assets/task.js'};fs.writeFileSync(source,JSON.stringify(manifest));assert.throws(()=>createRelease(root,sha));
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
