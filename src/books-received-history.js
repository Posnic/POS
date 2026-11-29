'use strict';
// Installation-local duplicate prevention. Never sync or replay this execution history.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const hash=v=>crypto.createHash('sha256').update(v).digest('hex'),hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const fail=()=>{throw Object.assign(new Error('Protected Books receipt history needs review'),{code:'books_history_unavailable'});};
function create({directory,safeStorage,scope}){
 if(!scope||Object.keys(scope).sort().join(',')!=='branchId,licenseId,origin'||!['licenseId','branchId'].every(k=>/^[a-f0-9]{24}$/.test(scope[k])))fail();
 const url=new URL(scope.origin);if(url.origin!==scope.origin||url.protocol!=='https:')fail();
 function protect(){if(!safeStorage?.isEncryptionAvailable()||safeStorage.getSelectedStorageBackend?.()==='basic_text')fail();}
 function location(id){if(!hex(id))fail();return path.join(directory,id+'.json');}
 function validate(value,id){
  if(!value||Object.keys(value).sort().join(',')!=='archiveHash,envelopeHash,id,scope,summary,version,workspaceId'||value.version!==1||value.id!==id||JSON.stringify(value.scope)!==JSON.stringify(scope)||!hex(value.envelopeHash)||!hex(value.archiveHash)||typeof value.workspaceId!=='string'||!value.workspaceId||value.workspaceId.length>256)fail();
  const s=value.summary,r=s?.receipt;
  if(!s||Object.keys(s).sort().join(',')!=='commandId,connectionId,id,receipt,revision,saleNumber,sourceId,state'||s.id!==id||s.state!=='received'||!hex(s.connectionId)||!hex(s.revision)||typeof s.commandId!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(s.commandId)||!(s.saleNumber===null||typeof s.saleNumber==='string')||!s.sourceId||Object.keys(s.sourceId).sort().join(',')!=='kind,value'||!['objectId','string'].includes(s.sourceId.kind)||typeof s.sourceId.value!=='string'||!s.sourceId.value||s.sourceId.value.length>256||s.sourceId.kind==='objectId'&&!/^[a-f0-9]{24}$/.test(s.sourceId.value))fail();
  if(hash(JSON.stringify([s.connectionId,s.sourceId.kind,s.sourceId.value,s.revision]))!==id||!r||Object.keys(r).sort().join(',')!=='commandId,connectionId,receivedAt,revision,sourceKey,state,workspaceId'||!['commandId','connectionId','revision'].every(k=>r[k]===s[k])||r.workspaceId!==value.workspaceId||r.sourceKey!==hash(JSON.stringify([value.workspaceId,scope.licenseId,s.sourceId.kind,s.sourceId.value,s.revision]))||!['received','already_received'].includes(r.state)||typeof r.receivedAt!=='string'||!Number.isFinite(Date.parse(r.receivedAt))||new Date(r.receivedAt).toISOString()!==r.receivedAt)fail();
  return value;
 }
 function inspectDirectory(){try{const stat=fs.lstatSync(directory);if(!stat.isDirectory()||stat.isSymbolicLink())fail();}catch(e){if(e.code==='ENOENT')return [];throw e;}const names=fs.readdirSync(directory);if(names.some(n=>! /^[a-f0-9]{64}\.json$/.test(n))||names.length>100000)fail();return names;}
 function read(id){protect();inspectDirectory();const file=location(id);let stat;try{stat=fs.lstatSync(file);}catch(e){if(e.code==='ENOENT')return null;throw e;}
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size>32768)fail();
  try{const text=fs.readFileSync(file,'utf8'),bytes=Buffer.from(text,'base64');if(bytes.toString('base64')!==text)fail();return validate(JSON.parse(safeStorage.decryptString(bytes)),id);}catch{fail();}
 }
 function remember(value){protect();validate(value,value.id);const prior=read(value.id);if(prior){if(JSON.stringify(prior)!==JSON.stringify(value))fail();return prior;}
  const names=inspectDirectory();let total=0;for(const name of names){const stat=fs.lstatSync(path.join(directory,name));if(!stat.isFile()||stat.isSymbolicLink()||stat.size>32768)fail();total+=stat.size;}
  const encoded=safeStorage.encryptString(JSON.stringify(value)).toString('base64');if(names.length>=100000||Buffer.byteLength(encoded)>32768||total+Buffer.byteLength(encoded)>256*1024*1024)fail();
  fs.mkdirSync(directory,{recursive:true});let fd;try{fd=fs.openSync(location(value.id),'wx',0o600);fs.writeFileSync(fd,encoded);fs.fsyncSync(fd);}catch(e){if(e.code!=='EEXIST')throw e;}finally{if(fd!==undefined)fs.closeSync(fd);}
  const saved=read(value.id);if(JSON.stringify(saved)!==JSON.stringify(value))fail();return saved;
 }
 return Object.freeze({read,remember,ids(){protect();return inspectDirectory().sort().map(name=>name.slice(0,-5));}});
}
module.exports={create};
