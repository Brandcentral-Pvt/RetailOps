'use strict';
// Reviewed CSV export from the original trainer workbook, not invented SOPs.
// The CSV is release input only: saved templates and revisions are read from SQL.
const fs=require('node:fs'),path=require('node:path');
const XLSX=require('xlsx');
const registry=require('./profileRegistry');
const reader=require('./workbookReader');
const contracts=require('./canonicalContracts');
const {invalid}=require('./corePersistence');
const SOURCE_PATH=path.join(__dirname,'data','dailyOpsMaster.csv');
const FILE_NAME='BC_Daily_Ops_14_Master(Trainer) - Daily Operations Master.csv';
function activityRows(rows){
 const activities=[];
 for(const row of rows){
  const title=row.resolvedSubTask.trim();
  if(row.mergedFrom){
   const prior=activities.find(a=>a.key==='ROW_'+row.mergedFrom.slice(1));
   if(!prior)throw invalid('Missing original merged activity.');
   prior.instructions=[prior.instructions,row.cells.G].filter(Boolean).join('\n\n');
   continue;
  }
  const fullTitle=title.length>180?title.slice(0,177).trimEnd()+'...':title;
  const instructions=[title.length>180?title:'',row.cells.G].filter(Boolean).join('\n\n');
  // No required-output or alternative branch rule is inferred from prose.
  // The original source and instructions are retained in the snapshot.
  activities.push({key:'ROW_'+row.row,title:fullTitle,instructions,required:false,outputKind:'TEXT',dependsOn:[],alternativeGroup:null});
 }
 return activities;
}
function loadMaster(){
 const bytes=fs.readFileSync(SOURCE_PATH);
 const book=XLSX.read(bytes.toString('utf8'),{type:'string',raw:true});
 const rows=XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]],{header:1,defval:'',raw:false});
 if(rows.length!==93||rows.some(row=>row.length!==26)||reader.COLUMNS.some(([,label],i)=>rows[0][i]!==label))throw invalid('The stored master sheet has an unexpected layout.');
 // R3 source reconciliation established this exact terminal space in G45
 // from the original XLSX. The CSV itself retains its own truthful hash.
 if(String(rows[44][6]).endsWith('order acceptance and further'))rows[44][6]+=' ';
 const file={fileName:FILE_NAME,sha256:reader.hash(bytes),sheet:reader.SHEET};
 const profiles=[],groups=[],seen=new Set();
 for(const profile of registry.PROFILE_LIST){
  const sourceRowsDetail=profile.sourceRows.map(n=>{
   if(seen.has(n))throw invalid('Master sheet has duplicate row coverage.');seen.add(n);
   const raw=rows[n-1],cells=Object.fromEntries(reader.COLUMNS.map(([column],i)=>[column,String(raw[i]??'').replace(/\r\n?/g,'\n')]));
   if(cells.B.trim()!==profile.sourceTaskId||cells.D.trim()!==profile.name.trim()||cells.C.trim()!==profile.sourcePriority)throw invalid('Master sheet profile does not match the reviewed source register.');
   const mergedFrom=n===43?'F42':null,resolvedSubTask=mergedFrom?String(rows[41][5]):cells.F;
   if(!resolvedSubTask.trim()||mergedFrom&&cells.F.trim())throw invalid('Master sheet has an unresolved activity title.');
   return {row:n,hidden:false,cells,resolvedSubTask,mergedFrom};
  });
  const sourceRows=profile.sourceRows,activities=activityRows(sourceRowsDetail);
  const definition=contracts.definition({schemaVersion:1,profileKey:profile.profileKey,name:profile.name,priority:profile.sourcePriority,description:'',source:{...file,rowStart:sourceRows[0],rowEnd:sourceRows.at(-1)},policy:{},activities}).value;
  const classified=reader.classify(sourceRowsDetail,definition);
  const source={profileKey:profile.profileKey,name:definition.name,sourceTaskId:profile.sourceTaskId,variantKey:profile.variantKey,sourceRows,sourceRowsDetail,definition,...classified,
   suggestions:[],unresolved:classified.unresolved.filter(x=>x.field!=='activities')};
  source.sourceContentHash=reader.hash(reader.semantic(source));
  if(Buffer.byteLength(JSON.stringify(source),'utf8')>reader.LIMITS.profileBytes)throw invalid('Master template source is too large.');
  profiles.push(source);
  groups.push({groupKey:reader.hash({sourceTaskId:profile.sourceTaskId,sourceMainTask:profile.name.trim()}),sourceTaskId:profile.sourceTaskId,sourceMainTask:profile.name.trim(),sourceRows,profileKey:profile.profileKey,requiresMapping:false});
 }
 if(seen.size!==92||profiles.length!==14||profiles.reduce((n,p)=>n+p.definition.activities.length,0)!==91)throw invalid('Master sheet does not cover all 92 rows and 14 templates.');
 profiles.sort((a,b)=>a.profileKey.localeCompare(b.profileKey));groups.sort((a,b)=>a.groupKey.localeCompare(b.groupKey));
 const result={file,summary:{profileCount:14,sourceTaskIdCount:13,rowCount:92,activityCount:91},profiles,groups,warnings:[],canCommit:true,profileMappings:[]};
 if(Buffer.byteLength(JSON.stringify(result),'utf8')>reader.LIMITS.sourceBytes)throw invalid('Master sheet exceeds its supported source limit.');
 return result;
}
module.exports={loadMaster,activityRows,FILE_NAME};
