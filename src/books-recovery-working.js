 'use strict';
// Prepare an isolated, still-held profile. Never edit or activate the source.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),backup=require('./books-connector-backup');
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
function fail(){throw Object.assign(new Error('Recovery working copy needs review'),{code:'books_recovery_working_invalid'});}
async function execute({bytes,passphrase,sourceDirectory,directory,safeStorage,origin,scopes,readChoice,authorize},createAllowed){
 if(typeof sourceDirectory!=='string'||!path.isAbsolute(sourceDirectory)||typeof directory!=='string'||!path.isAbsolute(directory)||typeof readChoice!=='function'||typeof authorize!=='function'||!safeStorage?.isEncryptionAvailable()||safeStorage.getSelectedStorageBackend?.()==='basic_text')fail();
 const source=fs.realpathSync(sourceDirectory),target=path.join(fs.realpathSync(path.dirname(directory)),path.basename(directory));
 const key=p=>process.platform==='win32'?p.toLowerCase():p,a=key(source),b=key(target);if(a===b||a.startsWith(b+path.sep)||b.startsWith(a+path.sep))fail();
 const options={directory:sourceDirectory,safeStorage,origin,scopes},initial=backup.inspectStaged(bytes,passphrase,options),choice=await readChoice();
 if(JSON.stringify(choice?.plan)!==JSON.stringify(require('./books-recovery-choice').reviewPlan(initial)))fail();
 await authorize(initial);if(JSON.stringify(backup.inspectStaged(bytes,passphrase,options))!==JSON.stringify(initial))fail();
 const bundle=require('./books-recovery-transform').derive(bytes,passphrase,choice),manifestHash=hash(JSON.stringify(bundle));
 const record={version:1,sourceBundleHash:hash(bytes),choiceCommandId:choice.commandId,reviewHash:choice.plan.reviewHash,manifestHash},recordFile=path.join(target,'recovery.json'),working=path.join(target,'books-pairing');let created=false;
 if(!createAllowed){const stat=fs.lstatSync(target);if(!stat.isDirectory()||stat.isSymbolicLink())fail();}
 else try{fs.mkdirSync(target,{mode:0o700});created=true;}catch(e){if(e.code!=='EEXIST')throw e;const stat=fs.lstatSync(target);if(!stat.isDirectory()||stat.isSymbolicLink())fail();}
 if(created){let fd;try{fd=fs.openSync(recordFile,'wx',0o600);fs.writeFileSync(fd,safeStorage.encryptString(JSON.stringify(record)).toString('base64'));fs.fsyncSync(fd);}finally{if(fd!==undefined)fs.closeSync(fd);}
  backup.stageManifest(bundle,manifestHash,{directory:working,safeStorage});
 }
 // Completed retries only: partial/unknown destinations stay untouched and held.
 if(JSON.stringify(fs.readdirSync(target).sort())!==JSON.stringify(['books-pairing','recovery.json']))fail();
 const stat=fs.lstatSync(recordFile);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>8192)fail();const text=fs.readFileSync(recordFile,'utf8'),encoded=Buffer.from(text,'base64');if(encoded.toString('base64')!==text||safeStorage.decryptString(encoded)!==JSON.stringify(record))fail();
 const reviewed=backup.inspectManifest(bundle,manifestHash,{directory:working,safeStorage,origin,scopes});
 if(reviewed.shops.some(shop=>Object.values(shop.consent).some(item=>item.pending!==null||item.current.enabled!==false)))fail();
 return {state:'prepared_held',sourceBundleHash:record.sourceBundleHash,manifestHash,choiceCommandId:choice.commandId,files:bundle.files.length,shops:reviewed.shops.length};
}
module.exports={prepare:options=>execute(options,true),check:options=>execute(options,false)};
