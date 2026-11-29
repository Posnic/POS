'use strict';
// Portable encrypted evidence only. Opening never imports, sends or deletes records.
const crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path');
const maxBytes=96*1024*1024,magic=Buffer.from('POSNIC-BOOKS-EVIDENCE-1\n');
const fail=()=>{throw Object.assign(new Error('Transfer evidence could not be verified'),{code:'books_evidence_invalid'});};
function password(value){if(typeof value!=='string'||value.length<12||Buffer.byteLength(value)>1024)fail();}
function derive(passphrase,salt){return crypto.scryptSync(passphrase,salt,32,{N:32768,r:8,p:1,maxmem:64*1024*1024});}
function seal(queue,passphrase){
 password(passphrase);const evidence=queue.exportEvidence();queue.verifyEvidence(evidence);
 const plain=Buffer.from(JSON.stringify(evidence));if(plain.length>maxBytes)fail();
 const salt=crypto.randomBytes(16),iv=crypto.randomBytes(12),key=derive(passphrase,salt);
 try{const cipher=crypto.createCipheriv('aes-256-gcm',key,iv);cipher.setAAD(magic);
  const ciphertext=Buffer.concat([cipher.update(plain),cipher.final()]);
  return Buffer.concat([magic,salt,iv,cipher.getAuthTag(),ciphertext]);
 }finally{key.fill(0);plain.fill(0);}
}
function open(queue,bytes,passphrase){
 password(passphrase);if(!Buffer.isBuffer(bytes)||bytes.length<magic.length+45||bytes.length>maxBytes+magic.length+44||!bytes.subarray(0,magic.length).equals(magic))fail();
 const start=magic.length,key=derive(passphrase,bytes.subarray(start,start+16));let plain;
 try{const cipher=crypto.createDecipheriv('aes-256-gcm',key,bytes.subarray(start+16,start+28));cipher.setAAD(magic);cipher.setAuthTag(bytes.subarray(start+28,start+44));
  plain=Buffer.concat([cipher.update(bytes.subarray(start+44)),cipher.final()]);
  const evidence=JSON.parse(plain.toString('utf8'));const summary=queue.verifyEvidence(evidence);return {evidence,summary};
 }catch{fail();}finally{key.fill(0);plain?.fill(0);}
}
function save(queue,file,passphrase){
 if(typeof file!=='string'||!path.isAbsolute(file))fail();
 const bytes=seal(queue,passphrase);let descriptor;
 try{
  // Never overwrite a backup or follow a pre-existing final-path link.
  descriptor=fs.openSync(file,'wx+',0o600);fs.writeFileSync(descriptor,bytes);fs.fsyncSync(descriptor);
  const stat=fs.fstatSync(descriptor);if(!stat.isFile()||stat.size!==bytes.length)fail();
  const readback=Buffer.alloc(bytes.length);let offset=0;
  while(offset<readback.length){const count=fs.readSync(descriptor,readback,offset,readback.length-offset,offset);if(!count)fail();offset+=count;}
  if(!readback.equals(bytes))fail();
 }finally{if(descriptor!==undefined)fs.closeSync(descriptor);}
 // Reopen the selected path, not just the descriptor used to write it.
 const stat=fs.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.size!==bytes.length)fail();
 const saved=fs.readFileSync(file);if(!saved.equals(bytes))fail();
 const {summary}=open(queue,saved,passphrase);
 return {...summary,sha256:crypto.createHash('sha256').update(saved).digest('hex'),bytes:saved.length};
}
function readArchiveFile(queue,file,passphrase){
 password(passphrase);if(typeof file!=='string'||!path.isAbsolute(file))fail();
 const before=fs.lstatSync(file);if(!before.isFile()||before.isSymbolicLink()||before.size>maxBytes+magic.length+44)fail();
 let descriptor;try{
  descriptor=fs.openSync(file,'r');const stat=fs.fstatSync(descriptor);
  if(!stat.isFile()||stat.size!==before.size||stat.ino!==before.ino||stat.dev!==before.dev)fail();
  const bytes=Buffer.alloc(stat.size);let offset=0;
  while(offset<bytes.length){const count=fs.readSync(descriptor,bytes,offset,bytes.length-offset,offset);if(!count)fail();offset+=count;}
  const after=fs.fstatSync(descriptor);if(after.size!==stat.size||after.mtimeMs!==stat.mtimeMs)fail();
  const {summary,evidence}=open(queue,bytes,passphrase);
  return {evidence,summary:{...summary,sha256:crypto.createHash('sha256').update(bytes).digest('hex'),bytes:bytes.length}};
 }finally{if(descriptor!==undefined)fs.closeSync(descriptor);}
}
function checkFile(queue,file,passphrase){return readArchiveFile(queue,file,passphrase).summary;}
function reviewFile(queue,file,passphrase){const {evidence,summary}=readArchiveFile(queue,file,passphrase);return {...queue.reviewRetention(evidence),archiveHash:summary.sha256,recovery:queue.retentionRecovery(evidence,summary.sha256)};}
function retireFile(queue,file,input){
 const {evidence,summary}=readArchiveFile(queue,file,input.passphrase);
 if(summary.sha256!==input.archiveHash)fail();
 return queue.retireReviewed({evidence,reviewHash:input.reviewHash,archiveHash:summary.sha256});
}
function resumeFile(queue,file,input){
 const {evidence,summary}=readArchiveFile(queue,file,input.passphrase);
 if(summary.sha256!==input.archiveHash)fail();
 return queue.resumeRetention(evidence,summary.sha256,input.ids);
}
module.exports={seal,open,save,checkFile,reviewFile,retireFile,resumeFile};
