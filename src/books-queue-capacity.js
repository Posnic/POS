'use strict';
const fs=require('node:fs'),path=require('node:path');
const limits=Object.freeze({originals:1000,bytes:64*1024*1024,originalBytes:4*1024*1024,receiptBytes:32*1024});
const unavailable=()=>{throw Object.assign(new Error('Books queue structure needs review'),{code:'books_source_queue_unavailable'});};
function snapshot(directory){
 let entries;try{const stat=fs.lstatSync(directory);if(!stat.isDirectory()||stat.isSymbolicLink())unavailable();entries=fs.readdirSync(directory);}catch(e){if(e.code==='ENOENT')return {originals:0,pending:0,storedBytes:0};throw e;}
 if(entries.length>20000||entries.some(n=>! /^[a-f0-9]{64}\.json(?:\.receipt)?$/.test(n)))unavailable();
 const names=new Set(entries);let originals=0,receipts=0,storedBytes=0;
 for(const name of entries){const stat=fs.lstatSync(path.join(directory,name));if(!stat.isFile()||stat.isSymbolicLink())unavailable();storedBytes+=stat.size;
  if(name.endsWith('.receipt')){if(!names.has(name.slice(0,-8)))unavailable();receipts++;}else originals++;
 }
 return {originals,pending:originals-receipts,storedBytes};
}
function admit(current,bytes,isReceipt=false){
 if(!Number.isSafeInteger(bytes)||bytes<1)unavailable();
 const reason=bytes>(isReceipt?limits.receiptBytes:limits.originalBytes)?'record_size':!isReceipt&&current.originals>=limits.originals?'original_count':current.storedBytes+bytes+(isReceipt?0:(current.pending+1)*limits.receiptBytes)>limits.bytes?'storage':null;
 if(reason)throw Object.assign(new Error('Books queue storage limit reached; saved originals are retained'),{code:'books_source_queue_capacity',reason});
}
module.exports={limits,snapshot,admit};
