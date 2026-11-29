 'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const hash=v=>crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex');
function fail(){throw Error('Replacement device needs review');}
function create({directory,safeStorage,origin,sourceBundleHash,manifestHash,reviewHash,scopes,fetch}){
 const parent=fs.realpathSync(path.dirname(directory)),root=path.join(parent,path.basename(directory)),pairing=path.join(root,'books-pairing'),metadata=path.join(root,'replacement.json');
 const expected={version:1,origin,sourceBundleHash,manifestHash,reviewHash};
 if(new URL(origin).protocol!=='https:'||new URL(origin).origin!==origin||![sourceBundleHash,manifestHash,reviewHash].every(v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v))||!Array.isArray(scopes)||!scopes.length)fail();
 function protect(){if(!safeStorage?.isEncryptionAvailable()||safeStorage.getSelectedStorageBackend?.()==='basic_text')fail();}
 function dir(file){const stat=fs.lstatSync(file);if(!stat.isDirectory()||stat.isSymbolicLink())fail();}
 function read(){
  protect();dir(root);dir(pairing);const stat=fs.lstatSync(metadata);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>16384)fail();
  const text=fs.readFileSync(metadata,'utf8'),bytes=Buffer.from(text,'base64');if(bytes.toString('base64')!==text)fail();const record=JSON.parse(safeStorage.decryptString(bytes));
  if(!record||Object.keys(record).sort().join(',')!=='manifestHash,origin,reviewHash,scope,sourceBundleHash,version,workspaceId'||Object.keys(expected).some(k=>record[k]!==expected[k])||!scopes.some(scope=>JSON.stringify(scope)===JSON.stringify(record.scope))||typeof record.workspaceId!=='string'||!record.workspaceId)fail();
  const hold=path.join(pairing,'restore-hold.json'),holdStat=fs.lstatSync(hold);if(!holdStat.isFile()||holdStat.isSymbolicLink()||holdStat.size>1024||fs.readFileSync(hold,'utf8')!==JSON.stringify({version:1,state:'replacement_held',sourceBundleHash,manifestHash,reviewHash}))fail();
  return record;
 }
 function identity(){return require('./books-pairing-identity').create({directory:pairing,safeStorage});}
 function sender(record){const scope=record.scope;return require('./books-pairing-sender').create({directory:path.join(pairing,'shops',hash([scope.databaseName,scope.licenseId,scope.branchId])),safeStorage,identity:identity(),origin,...scope,fetch});}
 function inspect(){const record=read(),request=sender(record),claim=request.approvalClaim();if(claim.binding.workspaceId!==record.workspaceId)fail();return {state:'replacement_prepared_held',claim,request:request.inspect()};}
 function write(file,text){let fd;try{fd=fs.openSync(file,'wx',0o600);fs.writeFileSync(fd,text);fs.fsyncSync(fd);}finally{if(fd!==undefined)fs.closeSync(fd);}}
 function prepare({scope,invitation,confirmed}){
  protect();if(confirmed!==true||!scopes.some(row=>JSON.stringify(row)===JSON.stringify(scope))||!invitation||Object.keys(invitation).sort().join(',')!=='commandId,secret,workspaceId')fail();
  if(typeof invitation.workspaceId!=='string'||!invitation.workspaceId||invitation.workspaceId.length>256||typeof invitation.commandId!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(invitation.commandId)||typeof invitation.secret!=='string'||!/^pospair_[a-f0-9]{64}$/.test(invitation.secret))fail();
  const record={...expected,scope,workspaceId:invitation.workspaceId};let created=false;
  try{fs.mkdirSync(root,{mode:0o700});created=true;}catch(e){if(e.code!=='EEXIST')throw e;}
  if(created){write(metadata,safeStorage.encryptString(JSON.stringify(record)).toString('base64'));fs.mkdirSync(pairing,{mode:0o700});write(path.join(pairing,'restore-hold.json'),JSON.stringify({version:1,state:'replacement_held',sourceBundleHash,manifestHash,reviewHash}));identity().prepare();}
  const saved=read();if(JSON.stringify(saved)!==JSON.stringify(record)||identity().inspect().state!=='prepared')fail();sender(saved).prepare(invitation);return inspect();
 }
 async function submit(){const before=inspect();await sender(read()).submit();const after=inspect();if(JSON.stringify(before.claim)!==JSON.stringify(after.claim))fail();return after;}
 return Object.freeze({prepare,inspect,submit});
}
function readSelection({directory,safeStorage,origin,sourceBundleHash,scopes}){
 if(!path.isAbsolute(directory)||!safeStorage?.isEncryptionAvailable()||safeStorage.getSelectedStorageBackend?.()==='basic_text')fail();
 let stat;try{stat=fs.lstatSync(directory);}catch(e){if(e.code==='ENOENT')return null;throw e;}if(!stat.isDirectory()||stat.isSymbolicLink())fail();
 const file=path.join(directory,'replacement.json');stat=fs.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>16384)fail();
 const text=fs.readFileSync(file,'utf8'),bytes=Buffer.from(text,'base64');if(bytes.toString('base64')!==text)fail();const record=JSON.parse(safeStorage.decryptString(bytes));
 const device=create({directory,safeStorage,origin,sourceBundleHash,manifestHash:record.manifestHash,reviewHash:record.reviewHash,scopes});const result=device.inspect();
 if(result.claim.binding.workspaceId!==record.workspaceId)fail();
 return {state:'replacement_selection_saved',shop:hash([record.scope.databaseName,record.scope.licenseId,record.scope.branchId]),workspaceId:record.workspaceId,reviewHash:record.reviewHash,manifestHash:record.manifestHash};
}
module.exports={create,readSelection};
