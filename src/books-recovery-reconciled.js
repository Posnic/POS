 'use strict';
// Derive a new held profile from freshly rechecked receipts, never edit either prior copy.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),backup=require('./books-connector-backup');
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
function fail(){throw Object.assign(new Error('Reconciled recovery copy needs review'),{code:'books_recovery_reconciled_invalid'});}
async function execute({bytes,passphrase,sourceDirectory,workingDirectory,directory,recordDirectory,safeStorage,origin,scopes,readChoice,authorize,readSource,readInventory,readReview},createAllowed,compareRequested=false){
 if(![sourceDirectory,workingDirectory,directory,recordDirectory].every(value=>typeof value==='string'&&path.isAbsolute(value))||typeof authorize!=='function'||typeof readSource!=='function'||typeof readChoice!=='function')fail();
 const canonical=value=>path.join(fs.realpathSync(path.dirname(value)),path.basename(value)),key=value=>process.platform==='win32'?value.toLowerCase():value;
 const destinations=[sourceDirectory,workingDirectory,directory,recordDirectory].map(value=>key(canonical(value)));
 for(let i=0;i<destinations.length;i++)for(let j=0;j<i;j++){const a=destinations[i],b=destinations[j];if(a===b||a.startsWith(b+path.sep)||b.startsWith(a+path.sep))fail();}
 if(!createAllowed){const stat=fs.lstatSync(directory);if(!stat.isDirectory()||stat.isSymbolicLink())fail();}
 const choice=await readChoice(),options={directory:sourceDirectory,safeStorage,origin,scopes};
 const prior=await require('./books-recovery-working').check({bytes,passphrase,sourceDirectory,directory:workingDirectory,safeStorage,origin,scopes,readChoice:()=>choice,authorize});
 const initial=backup.inspectStaged(bytes,passphrase,options),lookups=[];
 const bundle=require('./books-recovery-transform').derive(bytes,passphrase,choice),files=new Map(bundle.files.map(row=>[row.path,row]));
 const checkedPending=await require('./books-recovery-pending').checkAll({bytes,passphrase,...options,recordDirectory,existingOnly:!createAllowed},{authorize:()=>authorize(initial),readSource});
 for(const saved of checkedPending){
  lookups.push({shop:saved.shop,id:saved.id,evidenceHash:hash(JSON.stringify(saved)),state:saved.result.state});
  if(saved.result.state==='receipt_found'){
   const file='shops/'+saved.shop+'/sources/'+saved.id+'.json.receipt';if(files.has(file))fail();
   const text=JSON.stringify(saved.result.receipt);files.set(file,{path:file,kind:'record',text,sha256:hash(text)});
  }
 }
 await authorize(initial);if(JSON.stringify(backup.inspectStaged(bytes,passphrase,options))!==JSON.stringify(initial))fail();
 const stillPrepared=await require('./books-recovery-working').check({bytes,passphrase,sourceDirectory,directory:workingDirectory,safeStorage,origin,scopes,readChoice:()=>choice,authorize});if(JSON.stringify(stillPrepared)!==JSON.stringify(prior))fail();
 const manifest=backup.validate({version:1,files:[...files.values()].sort((a,b)=>a.path.localeCompare(b.path))}),manifestHash=hash(JSON.stringify(manifest));
 const record={version:1,sourceBundleHash:hash(bytes),choiceCommandId:choice.commandId,workingManifestHash:prior.manifestHash,manifestHash,lookups},target=canonical(directory),recordFile=path.join(target,'reconciliation.json'),derived=path.join(target,'books-pairing');let created=false;
 if(createAllowed){try{fs.mkdirSync(target,{mode:0o700});created=true;}catch(e){if(e.code!=='EEXIST')throw e;}}
 const stat=fs.lstatSync(target);if(!stat.isDirectory()||stat.isSymbolicLink())fail();
 const protectedRecord=safeStorage.encryptString(JSON.stringify(record)).toString('base64');if(Buffer.byteLength(protectedRecord)>8*1024*1024)fail();
 if(created){let fd;try{fd=fs.openSync(recordFile,'wx',0o600);fs.writeFileSync(fd,protectedRecord);fs.fsyncSync(fd);}finally{if(fd!==undefined)fs.closeSync(fd);}
  backup.stageManifest(manifest,manifestHash,{directory:derived,safeStorage});
 }
 if(JSON.stringify(fs.readdirSync(target).sort())!==JSON.stringify(['books-pairing','reconciliation.json']))fail();
 const savedStat=fs.lstatSync(recordFile);if(!savedStat.isFile()||savedStat.isSymbolicLink()||savedStat.size>8*1024*1024)fail();const encoded=fs.readFileSync(recordFile,'utf8'),savedBytes=Buffer.from(encoded,'base64');if(savedBytes.toString('base64')!==encoded||safeStorage.decryptString(savedBytes)!==JSON.stringify(record))fail();
 const checked=backup.inspectManifest(manifest,manifestHash,{directory:derived,safeStorage,origin,scopes});
 if(checked.shops.some(shop=>Object.values(shop.consent).some(value=>value.pending!==null||value.current.enabled!==false)))fail();
 if(compareRequested){
  const comparison=await require('./books-recovery-comparison').compareManifest({manifest,manifestHash,directory:derived,safeStorage,origin,scopes},{authorize:()=>authorize(initial),readInventory,readReview});
  return {state:'reconciled_comparison_held',sourceBundleHash:record.sourceBundleHash,manifestHash,choiceCommandId:choice.commandId,matched:comparison.matched,connections:comparison.connections,serverReviews:comparison.serverReviews};
 }
 return {state:'reconciled_held',sourceBundleHash:record.sourceBundleHash,manifestHash,choiceCommandId:choice.commandId,receiptsAdded:lookups.filter(row=>row.state==='receipt_found').length,pending:checked.shops.reduce((sum,shop)=>sum+shop.queue.pending,0),files:manifest.files.length,shops:checked.shops.length};
}
module.exports={prepare:options=>execute(options,true),check:options=>execute(options,false),compare:options=>execute(options,false,true)};
