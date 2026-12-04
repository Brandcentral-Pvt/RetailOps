'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {validateFile,validateAfterScan,FORMATS,MAX_FILE_BYTES,TYPES}=require('../services/tasks/evidenceFilePolicy');
const {scanEvidence}=require('../services/tasks/evidenceScanner');
const crc=require('crc-32');
function zip(entries,flags=0){
 const locals=[],centrals=[];let offset=0;
 for(const [name,value] of entries){
  const n=Buffer.from(name),b=Buffer.from(value),check=crc.buf(b)>>>0;
  const l=Buffer.alloc(30),c=Buffer.alloc(46);
  l.writeUInt32LE(0x04034b50);l.writeUInt16LE(20,4);l.writeUInt16LE(flags,6);l.writeUInt32LE(check,14);
  l.writeUInt32LE(b.length,18);l.writeUInt32LE(b.length,22);l.writeUInt16LE(n.length,26);
  c.writeUInt32LE(0x02014b50);c.writeUInt16LE(20,4);c.writeUInt16LE(20,6);c.writeUInt16LE(flags,8);c.writeUInt32LE(check,16);
  c.writeUInt32LE(b.length,20);c.writeUInt32LE(b.length,24);c.writeUInt16LE(n.length,28);c.writeUInt32LE(offset,42);
  locals.push(l,n,b);centrals.push(c,n);offset+=l.length+n.length+b.length;
 }
 const central=Buffer.concat(centrals),end=Buffer.alloc(22);
 end.writeUInt32LE(0x06054b50);end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10);end.writeUInt32LE(central.length,12);end.writeUInt32LE(offset,16);
 return Buffer.concat([...locals,central,end]);
}
const typed=(ext,bytes)=>({name:'report.'+ext,mime:TYPES[ext],bytes});
const office=(entry)=>zip([['[Content_Types].xml','<Types/>'],['_rels/.rels','<Relationships/>'],[entry,'<content/>']]);
const accept=(ext,b)=>assert.equal(validateFile(typed(ext,b)).mime,TYPES[ext]);
test('image, text, document, spreadsheet, presentation, video and restricted ZIP signatures are recognized',()=>{
 const png=Buffer.alloc(33);Buffer.from('\x89PNG\r\n\x1a\n','binary').copy(png);Buffer.from('IHDR').copy(png,12);
 const webp=Buffer.alloc(16);webp.write('RIFF');webp.writeUInt32LE(8,4);webp.write('WEBP',8);
 const mp4=Buffer.alloc(16);mp4.writeUInt32BE(16);mp4.write('ftypisom',4);
 const mov=Buffer.from(mp4);mov.write('qt  ',8);
 accept('png',png);accept('jpg',Buffer.from([255,216,255,217]));accept('jpeg',Buffer.from([255,216,255,217]));
 accept('webp',webp);accept('pdf',Buffer.from('%PDF-1.7\n%%EOF'));
 accept('csv',Buffer.from('asin,orders\nA,42'));accept('txt',Buffer.from('Review summary.'));
 accept('csv',Buffer.concat([Buffer.from([255,254]),Buffer.from('asin\torders\nA\t42','utf16le')]));
 accept('xlsx',office('xl/workbook.xml'));accept('docx',office('word/document.xml'));accept('pptx',office('ppt/presentation.xml'));
 accept('mp4',mp4);accept('mov',mov);accept('zip',zip([['reports/notes.txt','note']]));
 const CFB=require('xlsx').CFB;
 for(const [ext,name] of [['xls','Workbook'],['doc','WordDocument'],['ppt','PowerPoint Document']]){
  const c=CFB.utils.cfb_new();CFB.utils.cfb_add(c,name,Buffer.from('fixture'));
  const bytes=Buffer.from(CFB.write(c,{type:'buffer'}));
  const f=validateFile(typed(ext,bytes),{deferLegacy:true});
  assert.doesNotThrow(()=>validateAfterScan(f));accept(ext,bytes);
 }
 assert.equal(FORMATS.length,16);
});
test('mismatched content, unsafe names, macro-enabled containers, traversal and encrypted archives are rejected',()=>{
 const cases=[
  {name:'../file.pdf',mime:'application/pdf',bytes:Buffer.from('%PDF-1.7\n%%EOF')},
  {name:'file.pdf',mime:'application/pdf',bytes:Buffer.from('text')},
  {name:'file.exe',mime:'application/octet-stream',bytes:Buffer.from('MZ')},
  {name:'file.svg',mime:'image/svg+xml',bytes:Buffer.from('<svg/>')},
  {name:'file.png',mime:'image/png',bytes:Buffer.from('text')},
  {name:'file.txt',mime:'text/plain',bytes:Buffer.from([0,0,0])},
  typed('xlsx',office('word/document.xml')),
  typed('docx',zip([['[Content_Types].xml','a'],['_rels/.rels','b'],['word/document.xml','c'],['word/vbaProject.bin','x']])),
  typed('zip',zip([['../escape.txt','a']])),typed('zip',zip([['folder/tool.exe','x']])),
  typed('zip',zip([['nested.zip','x']])),typed('zip',zip([['report.txt','x']],1))
 ];
 for(const file of cases)assert.throws(()=>validateFile(file),{status:400});
 assert.throws(()=>validateFile(typed('txt',Buffer.alloc(MAX_FILE_BYTES+1,65))),{status:413});
});
test('scanner is fail-closed and streams exact bytes over a local socket',async()=>{
 await assert.rejects(scanEvidence(Buffer.from('safe'),{}),{status:503});
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'task-evidence-scan-')),socketPath=path.join(dir,'clamd.sock');
 let response='stream: OK',received=[];
 const server=net.createServer(socket=>{
  let input=Buffer.alloc(0),header=false;const chunks=[];
  socket.on('data',part=>{
   input=Buffer.concat([input,part]);
   if(!header){
    if(input.length<10)return;
    if(input.subarray(0,10).toString()!=='zINSTREAM\0'){socket.destroy();return;}
    input=input.subarray(10);header=true;
   }
   while(input.length>=4){
    const length=input.readUInt32BE(0);
    if(input.length<4+length)return;
    if(!length){received.push(Buffer.concat(chunks));socket.end(response+'\0');return;}
    chunks.push(input.subarray(4,4+length));input=input.subarray(4+length);
   }
  });
 });
 try{
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(socketPath,resolve);});
  const env={TASK_EVIDENCE_CLAMD_SOCKET:socketPath},bytes=Buffer.alloc(70000,65);
  assert.equal(await scanEvidence(bytes,env),true);assert.deepEqual(received[0],bytes);
  response='stream: Fixture.Test FOUND';await assert.rejects(scanEvidence(Buffer.from('fixture'),env),{status:422});
  response='stream: Scanner unavailable ERROR';await assert.rejects(scanEvidence(Buffer.from('fixture'),env),{status:503});
 }finally{await new Promise(resolve=>server.close(resolve));fs.rmSync(dir,{recursive:true,force:true});}
});
