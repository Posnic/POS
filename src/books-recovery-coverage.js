'use strict';
// Local owner acknowledgement, never an activation permit or proof of completeness.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const digest=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
function fail(){throw Object.assign(Error('Recovery coverage needs review'),{code:'books_recovery_coverage_invalid'});}
function normalize(value){
 if(!value||Object.keys(value).sort().join(',')!=='manifestHash,scopes,sourceBundleHash'||![value.sourceBundleHash,value.manifestHash].every(v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v))||!Array.isArray(value.scopes)||!value.scopes.length||value.scopes.length>1000)fail();
 const scopes=value.scopes.map(scope=>{
  if(!scope||Object.keys(scope).sort().join(',')!=='branchId,databaseName,licenseId'||typeof scope.databaseName!=='string'||!scope.databaseName||scope.databaseName.length>128||![scope.licenseId,scope.branchId].every(v=>typeof v==='string'&&/^[a-f0-9]{24}$/.test(v)))fail();
  return {databaseName:scope.databaseName,licenseId:scope.licenseId,branchId:scope.branchId};
 }).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b),'en'));
 if(new Set(scopes.map(scope=>JSON.stringify(scope))).size!==scopes.length)fail();
 return {sourceBundleHash:value.sourceBundleHash,manifestHash:value.manifestHash,scopes};
}
function create({directory,safeStorage,readContext,authorize}){
 if(!path.isAbsolute(directory)||typeof readContext!=='function'||typeof authorize!=='function')fail();let busy=false;
 const file=path.join(directory,'coverage.json');
 function protection(){if(!safeStorage?.isEncryptionAvailable()||safeStorage.getSelectedStorageBackend?.()==='basic_text')fail();}
 function folder(){const stat=fs.lstatSync(directory);if(!stat.isDirectory()||stat.isSymbolicLink())fail();}
 function read(){
  let stat;try{stat=fs.lstatSync(directory);}catch(e){if(e.code==='ENOENT')return null;throw e;}folder();
  try{stat=fs.lstatSync(file);}catch(e){if(e.code==='ENOENT')fail();throw e;}
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size>1048576)fail();
  const text=fs.readFileSync(file,'utf8'),bytes=Buffer.from(text,'base64');if(bytes.toString('base64')!==text)fail();
  const record=JSON.parse(safeStorage.decryptString(bytes));
  if(!record||Object.keys(record).sort().join(',')!=='commandId,context,reviewHash,version'||record.version!==1||!validCommand(record.commandId)||JSON.stringify(normalize(record.context))!==JSON.stringify(record.context)||record.reviewHash!==digest(record.context))fail();
  return record;
 }
 function validCommand(value){return typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);}
 async function locked(action){if(busy)fail();busy=true;try{protection();const context=normalize(await readContext());await authorize(context.scopes);const result=await action(context);await authorize(context.scopes);if(JSON.stringify(normalize(await readContext()))!==JSON.stringify(context))fail();return result;}finally{busy=false;}}
 function result(record){return {state:'coverage_saved',reviewHash:record.reviewHash,commandId:record.commandId,sourceBundleHash:record.context.sourceBundleHash,manifestHash:record.context.manifestHash,branchCount:record.context.scopes.length};}
 function existing(context){const record=read();if(record&&JSON.stringify(record.context)!==JSON.stringify(context))fail();return record;}
 function review(){return locked(async context=>{const saved=existing(context);return {state:'coverage_review',reviewHash:digest(context),sourceBundleHash:context.sourceBundleHash,manifestHash:context.manifestHash,scopes:context.scopes,saved:saved?result(saved):null};});}
 function check(){return locked(async context=>{const record=existing(context);return record?result(record):{state:'coverage_missing',reviewHash:digest(context)};});}
 function save(input){return locked(async context=>{
  if(!input||Object.keys(input).sort().join(',')!=='branchesReviewed,businessDataReviewed,commandId,offlineWorkReviewed,reviewHash'||!validCommand(input.commandId)||input.reviewHash!==digest(context)||input.businessDataReviewed!==true||input.offlineWorkReviewed!==true||input.branchesReviewed!==true)fail();
  const record={version:1,commandId:input.commandId,context,reviewHash:input.reviewHash},prior=existing(context);if(prior){if(JSON.stringify(prior)!==JSON.stringify(record))fail();let fd;try{fd=fs.openSync(file,'r+');fs.fsyncSync(fd);}finally{if(fd!==undefined)fs.closeSync(fd);}return result(prior);}
  fs.mkdirSync(directory,{recursive:false,mode:0o700});folder();
  let fd;try{fd=fs.openSync(file,'wx',0o600);fs.writeFileSync(fd,safeStorage.encryptString(JSON.stringify(record)).toString('base64'));fs.fsyncSync(fd);}finally{if(fd!==undefined)fs.closeSync(fd);}
  const saved=read();if(JSON.stringify(saved)!==JSON.stringify(record))fail();return result(saved);
 });}
 return Object.freeze({review,check,save});
}
module.exports={create};
