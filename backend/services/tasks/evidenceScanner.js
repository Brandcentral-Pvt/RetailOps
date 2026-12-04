'use strict';
const net=require('node:net');
const path=require('node:path');
const {error}=require('./corePersistence');
const unavailable=()=>error('TASKS_EVIDENCE_SCAN_UNAVAILABLE','File security screening is unavailable. Retry after the administrator restores it.',503);
function configured(env=process.env){return typeof env.TASK_EVIDENCE_CLAMD_SOCKET==='string'&&path.isAbsolute(env.TASK_EVIDENCE_CLAMD_SOCKET);}
function scanEvidence(bytes,env=process.env){
 if(!configured(env))return Promise.reject(unavailable());
 // Only a deployment-owned Unix socket is allowed. No user-controlled endpoint,
 // shell execution, external upload or best-effort bypass.
 return new Promise((resolve,reject)=>{
  let response='',finished=false;
  const socket=net.createConnection({path:env.TASK_EVIDENCE_CLAMD_SOCKET});
  const finish=(err)=>{if(finished)return;finished=true;clearTimeout(timer);socket.destroy();err?reject(err):resolve(true);};
  const timer=setTimeout(()=>finish(unavailable()),45000);
  socket.on('error',()=>finish(unavailable()));
  socket.on('close',()=>{if(!finished)finish(unavailable());});
  socket.on('data',chunk=>{
   response+=chunk.toString('utf8');
   if(response.length>2048)return finish(unavailable());
   if(!response.includes('\0')&&!response.includes('\n'))return;
   const result=response.replace(/[\0\r\n]+$/,'');
   if(result==='stream: OK')return finish();
   if(/^stream: .+ FOUND$/.test(result))return finish(error('TASKS_EVIDENCE_UNSAFE','File rejected by security screening.',422));
   finish(unavailable());
  });
  socket.once('connect',()=>{
   socket.write('zINSTREAM\0');
   let offset=0;
   const pump=()=>{
    if(finished)return;
    while(offset<bytes.length){
     const chunk=bytes.subarray(offset,Math.min(offset+65536,bytes.length)),header=Buffer.alloc(4);
     header.writeUInt32BE(chunk.length);socket.write(header);offset+=chunk.length;
     if(!socket.write(chunk)){socket.once('drain',pump);return;}
    }
    socket.write(Buffer.alloc(4));
   };
   pump();
  });
 });
}
module.exports={configured,scanEvidence};
