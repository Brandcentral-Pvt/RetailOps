'use strict';
const {createHash}=require('node:crypto');
const {TextDecoder}=require('node:util');
const {invalid,error}=require('./corePersistence');
const MAX_FILE_BYTES=20*1024*1024,MAX_TASK_BYTES=100*1024*1024,MAX_FILES=50,MAX_ROUND_FILES=20;
const TYPES=Object.freeze({
 pdf:'application/pdf',png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',
 csv:'text/csv',txt:'text/plain',xls:'application/vnd.ms-excel',
 xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
 doc:'application/msword',docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
 ppt:'application/vnd.ms-powerpoint',pptx:'application/vnd.openxmlformats-officedocument.presentationml.presentation',
 mp4:'video/mp4',mov:'video/quicktime',zip:'application/zip'
});
const FORMATS=Object.freeze(Object.keys(TYPES));
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const bad=()=>invalid('The file content does not match a supported, safe file format.');
const prefix=(b,s,at=0)=>b.subarray(at,at+s.length).equals(Buffer.from(s,'binary'));
function safeName(name){
 if(typeof name!=='string')throw invalid('Choose a valid filename.');
 const n=name.normalize('NFC').trim();
 if(!n||n.length>160||/[\\/:*?"<>|\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(n)||n.includes('..')||n.startsWith('.')||n.endsWith('.'))throw invalid('Use a simple filename without paths or control characters.');
 return n;
}
function mimeMatches(ext,mime){
 const accepted=[TYPES[ext],'application/octet-stream',''];
 if(ext==='csv')accepted.push('text/plain','application/csv','application/vnd.ms-excel');
 if(ext==='zip')accepted.push('application/x-zip-compressed');
 if(ext==='mov')accepted.push('video/mp4');
 if(['xlsx','docx','pptx'].includes(ext))accepted.push('application/zip','application/x-zip-compressed');
 return accepted.includes(String(mime||'').toLowerCase().split(';')[0].trim());
}
// Inspect the central directory without extracting entries. Reject encrypted,
// split, ZIP64, traversal, symlinks, active content and unbounded expansion.
// ClamAV is still mandatory; this is only container validation.
function zipNames(b,ext){
 if(!prefix(b,'PK\x03\x04')||b.length<22)throw bad();
 let end=-1;
 for(let i=b.length-22;i>=Math.max(0,b.length-65557);i--){
  if(b.readUInt32LE(i)===0x06054b50&&i+22+b.readUInt16LE(i+20)===b.length){end=i;break;}
 }
 if(end<0||b.readUInt16LE(end+4)||b.readUInt16LE(end+6))throw bad();
 const count=b.readUInt16LE(end+10),size=b.readUInt32LE(end+12),start=b.readUInt32LE(end+16);
 if(!count||count>1000||count!==b.readUInt16LE(end+8)||start+size!==end)throw bad();
 const names=new Set();let off=start,expanded=0;
 for(let i=0;i<count;i++){
  if(off+46>end||b.readUInt32LE(off)!==0x02014b50)throw bad();
  const flags=b.readUInt16LE(off+8),method=b.readUInt16LE(off+10),packed=b.readUInt32LE(off+20),plain=b.readUInt32LE(off+24);
  const n=b.readUInt16LE(off+28),extra=b.readUInt16LE(off+30),comment=b.readUInt16LE(off+32),disk=b.readUInt16LE(off+34);
  const attrs=b.readUInt32LE(off+38),local=b.readUInt32LE(off+42),next=off+46+n+extra+comment;
  if(!n||n>512||next>end||disk||(flags&0x2041)||![0,8].includes(method)||packed===0xffffffff||plain===0xffffffff||
     (plain>0&&(!packed||plain/packed>250))||((attrs>>>16)&0xf000)===0xa000||local+30>start||b.readUInt32LE(local)!==0x04034b50)throw bad();
  const localName=b.readUInt16LE(local+26),localExtra=b.readUInt16LE(local+28);
  if(localName!==n||local+30+localName+localExtra+packed>start||b.readUInt16LE(local+6)!==flags||b.readUInt16LE(local+8)!==method||
     !b.subarray(local+30,local+30+localName).equals(b.subarray(off+46,off+46+n)))throw bad();
  let name;try{name=new TextDecoder('utf-8',{fatal:true}).decode(b.subarray(off+46,off+46+n));}catch{throw bad();}
  const lower=name.toLowerCase();
  if(!name||name.startsWith('/')||/[\\:\u0000-\u001f\u007f]/.test(name)||name.split('/').some(p=>p==='.'||p==='..')||names.has(lower))throw bad();
  if(/(^|\/)(vbaproject[^/]*|activex|embeddings|externallinks)(\/|$|\.)/.test(lower)||/\.(exe|dll|com|msi|bat|cmd|ps1|vbs|js|jar|scr|lnk|hta|html?|svg|sh|iso|rar|7z|gz|tar|zip|docm|xlsm|pptm)$/.test(lower))throw bad();
  if(ext==='zip'&&!name.endsWith('/')&&!['pdf','png','jpg','jpeg','webp','csv','txt','mp4','mov'].includes(lower.split('.').pop()))throw invalid('ZIP evidence may contain only supported non-archive images, documents, text or videos.');
  expanded+=plain;if(expanded>100*1024*1024)throw bad();
  names.add(lower);off=next;
 }
 if(off!==end)throw bad();
 return names;
}
function legacyHeader(b){
 if(b.length<512||!prefix(b,'\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1')||b.readUInt16LE(28)!==0xfffe||
  ![9,12].includes(b.readUInt16LE(30))||b.readUInt16LE(32)!==6||b.length%(1<<b.readUInt16LE(30)))throw bad();
}
function officeLegacy(b,ext){
 legacyHeader(b);
 let cfb;try{cfb=require('xlsx').CFB.read(b,{type:'buffer'});}catch{throw bad();}
 const paths=(cfb.FullPaths||[]).map(v=>String(v).toLowerCase());
 if(paths.length>1000||paths.some(v=>/(^|\/)(_vba_project|vba|macros|encryptedpackage|encryptioninfo|objectpool)(\/|$)/.test(v)))throw bad();
 const expected=ext==='xls'?/(^|\/)(workbook|book)$/:ext==='doc'?/(^|\/)worddocument$/:/(^|\/)powerpoint document$/;
 if(!paths.some(v=>expected.test(v)))throw bad();
}
function validateFile(raw,{deferLegacy=false}={}){
 const name=safeName(raw?.name),ext=name.split('.').pop().toLowerCase(),bytes=raw?.bytes;
 if(!Object.hasOwn(TYPES,ext)||!mimeMatches(ext,raw.mime))throw invalid('Choose a supported file type. Executables, scripts and macro-enabled documents are not accepted.');
 if(!Buffer.isBuffer(bytes)||!bytes.length)throw invalid('The file is empty.');
 if(bytes.length>MAX_FILE_BYTES)throw error('TASKS_EVIDENCE_TOO_LARGE','Files must be at most 20 MiB.',413);
 let ok=false;
 if(ext==='pdf')ok=prefix(bytes,'%PDF-')&&bytes.subarray(-2048).includes(Buffer.from('%%EOF'));
 else if(ext==='png')ok=prefix(bytes,'\x89PNG\r\n\x1a\n')&&bytes.length>=33&&prefix(bytes,'IHDR',12);
 else if(ext==='jpg'||ext==='jpeg')ok=bytes.length>=4&&prefix(bytes,'\xff\xd8\xff')&&bytes.at(-2)===255&&bytes.at(-1)===217;
 else if(ext==='webp')ok=bytes.length>=16&&prefix(bytes,'RIFF')&&prefix(bytes,'WEBP',8)&&bytes.readUInt32LE(4)+8===bytes.length;
 else if(ext==='mp4'||ext==='mov'){
  if(bytes.length>=16&&prefix(bytes,'ftyp',4)){
   const n=bytes.readUInt32BE(0);ok=n>=16&&n<=bytes.length&&(ext==='mov'?prefix(bytes,'qt  ',8):!prefix(bytes,'qt  ',8));
  }
 }else if(ext==='csv'||ext==='txt'){
  try{const encoding=prefix(bytes,'\xff\xfe')?'utf-16le':prefix(bytes,'\xfe\xff')?'utf-16be':'utf-8';const value=new TextDecoder(encoding,{fatal:true}).decode(bytes);ok=!!value.trim()&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);}catch{}
 }else if(['xls','doc','ppt'].includes(ext)){legacyHeader(bytes);if(!deferLegacy)officeLegacy(bytes,ext);ok=true;}
 else{
  const names=zipNames(bytes,ext);
  ok=ext==='zip'||names.has('[content_types].xml')&&names.has('_rels/.rels')&&names.has({xlsx:'xl/workbook.xml',docx:'word/document.xml',pptx:'ppt/presentation.xml'}[ext]);
 }
 if(!ok)throw bad();
 return {name,mime:TYPES[ext],bytes,size:bytes.length,hash:hash(bytes),ext};
}
function validateAfterScan(file){if(['xls','doc','ppt'].includes(file.ext))officeLegacy(file.bytes,file.ext);}
module.exports={validateFile,validateAfterScan,safeName,hash,TYPES,FORMATS,MAX_FILE_BYTES,MAX_TASK_BYTES,MAX_FILES,MAX_ROUND_FILES};
