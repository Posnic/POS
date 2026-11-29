'use strict';
// Portable encrypted evidence only. Opening never imports, sends or deletes records.
const crypto=require('node:crypto');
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
module.exports={seal,open};
