'use strict';
// Synchronous per-desktop-process store. The application owns one userData writer.
const fs=require('node:fs'),path=require('node:path');
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const fail=()=>{throw Object.assign(new Error('Automatic transfer consent needs review'),{code:'books_transfer_consent_unavailable'});};
function create({directory,safeStorage,scope,purpose='transfer'}){
 if(!['transfer','capture'].includes(purpose))fail();
 const capture=purpose==='capture',version=capture?2:1,extra=capture?{purpose:'capture'}:{};
 if(!scope||Object.keys(scope).sort().join(',')!=='branchId,databaseName,licenseId'||typeof scope.databaseName!=='string'||!scope.databaseName||!['branchId','licenseId'].every(k=>typeof scope[k]==='string'&&/^[a-f0-9]{24}$/.test(scope[k])))fail();
 const bound={databaseName:scope.databaseName,licenseId:scope.licenseId,branchId:scope.branchId},file=path.join(directory,capture?'books-capture-consent.json':'books-source-consent.json'),pending=file+'.pending';
 function protect(){if(!safeStorage?.isEncryptionAvailable()||safeStorage.getSelectedStorageBackend?.()==='basic_text')fail();}
 function input(v){if(!v||Object.keys(v).sort().join(',')!=='commandId,connectionId,enabled,expectedRevision'||!uuid(v.commandId)||typeof v.enabled!=='boolean'||(v.expectedRevision!==null&&!uuid(v.expectedRevision))||typeof v.connectionId!=='string'||! /^[a-f0-9]{64}$/.test(v.connectionId))fail();return {commandId:v.commandId,connectionId:v.connectionId,enabled:v.enabled,expectedRevision:v.expectedRevision};}
 function validate(row){
  if(!row||Object.keys(row).sort().join(',')!==(capture?'history,purpose,scope,version':'history,scope,version')||row.version!==version||(capture&&row.purpose!=='capture')||JSON.stringify(row.scope)!==JSON.stringify(bound)||!Array.isArray(row.history)||row.history.length>1000)fail();
  const seen=new Set();let revision=null;for(const change of row.history){input(change);if(change.expectedRevision!==revision||seen.has(change.commandId))fail();seen.add(change.commandId);revision=change.commandId;}return row;
 }
 function read(target){protect();let stat;try{stat=fs.lstatSync(target);}catch(e){if(e.code==='ENOENT')return null;throw e;}try{if(!stat.isFile()||stat.isSymbolicLink()||stat.size>1024*1024)fail();const text=fs.readFileSync(target,'utf8'),bytes=Buffer.from(text,'base64');if(bytes.toString('base64')!==text)fail();return validate(JSON.parse(safeStorage.decryptString(bytes)));}catch{fail();}}
 const state=row=>{const last=row?.history.at(-1);return last?{enabled:last.enabled,connectionId:last.connectionId,revision:last.commandId}:{enabled:false,connectionId:null,revision:null};};
 function current(){if(read(pending))fail();return state(read(file));}
 function inspectRecovery(connectionIds){
  const saved=read(file),staged=read(pending);
  if(staged){
   const prior=saved?.history||[];
   if(!staged.history.length||JSON.stringify(prior)!==JSON.stringify(staged.history)&&JSON.stringify(prior)!==JSON.stringify(staged.history.slice(0,-1)))fail();
  }
  if(connectionIds!==undefined){if(!Array.isArray(connectionIds)||connectionIds.some(id=>typeof id!=='string'||!/^[a-f0-9]{64}$/.test(id)))fail();const allowed=new Set(connectionIds);for(const row of [saved,staged])if(row?.history.some(change=>!allowed.has(change.connectionId)))fail();}
  return {current:state(saved),pending:staged?state(staged):null};
 }
 function apply(value){
  const change=structuredClone(input(value));let saved=read(file)||{version,...extra,scope:bound,history:[]},staged=read(pending);
  if(staged){
   const last=staged.history.at(-1);if(JSON.stringify(last)!==JSON.stringify(change))fail();
   if(JSON.stringify(saved)!==JSON.stringify(staged)&&JSON.stringify(saved.history)!==JSON.stringify(staged.history.slice(0,-1)))fail();
   fs.renameSync(pending,file);saved=read(file);
  }
  const original=saved.history.find(row=>row.commandId===change.commandId);
  if(original){if(JSON.stringify(original)!==JSON.stringify(change))fail();return {original:{enabled:original.enabled,connectionId:original.connectionId,revision:original.commandId},current:state(saved)};}
  if(state(saved).revision!==change.expectedRevision||saved.history.length>=1000)fail();
  const next={version,...extra,scope:bound,history:[...saved.history,change]};protect();fs.mkdirSync(directory,{recursive:true});let fd;
  try{fd=fs.openSync(pending,'wx',0o600);fs.writeFileSync(fd,safeStorage.encryptString(JSON.stringify(next)).toString('base64'));fs.fsyncSync(fd);}finally{if(fd!==undefined)fs.closeSync(fd);}
  if(JSON.stringify(read(pending))!==JSON.stringify(next))fail();fs.renameSync(pending,file);
  const result=state(read(file));return {original:result,current:result};
 }
 return Object.freeze({current,apply,inspectRecovery});
}
// Recover only an existing protected scope; normal current() validation is repeated.
function discover({directory,safeStorage,purpose='transfer'}){
 if(!['transfer','capture'].includes(purpose))fail();
 if(!safeStorage?.isEncryptionAvailable()||safeStorage.getSelectedStorageBackend?.()==='basic_text')fail();
 const file=path.join(directory,purpose==='capture'?'books-capture-consent.json':'books-source-consent.json'),stat=fs.lstatSync(file);
 if(!stat.isFile()||stat.isSymbolicLink()||stat.size>1024*1024)fail();
 const text=fs.readFileSync(file,'utf8'),bytes=Buffer.from(text,'base64');if(bytes.toString('base64')!==text)fail();
 const scope=JSON.parse(safeStorage.decryptString(bytes)).scope;
 const saved=create({directory,safeStorage,scope,purpose}).current();return {scope,saved};
}
module.exports={create,discover};
