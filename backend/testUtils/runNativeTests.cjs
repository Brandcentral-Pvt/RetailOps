'use strict';
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const {native}=require('./nativeTestInventory.cjs');
const root=path.join(__dirname,'..','__tests__','unit');
const actual=fs.readdirSync(root).filter(n=>n.endsWith('.test.js')&&/require\(['"]node:test['"]\)/.test(fs.readFileSync(path.join(root,n),'utf8'))).map(n=>n.replace(/\.test\.js$/,'')).sort();
if(JSON.stringify(actual)!==JSON.stringify([...native].sort())){
 console.error('Native test inventory mismatch:',actual);process.exit(1);
}
const run=spawnSync(process.execPath,['--test',...native.map(n=>path.join(root,n+'.test.js'))],{stdio:'inherit',env:process.env});
process.exitCode=run.status??1;
