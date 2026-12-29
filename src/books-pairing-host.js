'use strict';
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
function create({directory,safeStorage,origin,fetch,readSourcePage,chooseEvidenceFile,chooseSavedEvidenceFile,chooseConnectorBackupFile,chooseSavedConnectorBackupFile,createRecoveryOwner}){
 const url=new URL(origin);if(url.protocol!=='https:'||url.origin!==origin)throw Error('Exact pairing origin required');
 const profiles=require('./books-recovery-profile').profiles({directory,safeStorage,origin});
 let pinned;
 function activeRoot(){
  const selected=profiles.selected();
  if(pinned&&selected.directory!==pinned)throw Error('Restart POS to use the selected connector');
  pinned=selected.directory;return pinned;
 }
 function recoveryHeld(){try{fs.lstatSync(path.join(activeRoot(),'restore-hold.json'));return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}}
 function requireActive(){if(recoveryHeld())throw Object.assign(new Error('Connector recovery needs validation'),{code:'books_connector_restore_held'});}
 const identities=new Map();
 function identityFor(scope){
  const shop=path.basename(shopDirectory(scope));
  if(!identities.has(shop))identities.set(shop,require('./books-pairing-identity').create({directory:activeRoot(),safeStorage,shop}));
  return identities.get(shop);
 }
 function shopDirectory(scope){
  const shop=createHash('sha256').update(JSON.stringify([scope.databaseName,scope.licenseId,scope.branchId])).digest('hex');
  return path.join(activeRoot(),'shops',shop);
 }
 function sender(scope){requireActive();
  return require('./books-pairing-sender').create({directory:shopDirectory(scope),safeStorage,identity:identityFor(scope),origin,licenseId:scope.licenseId,branchId:scope.branchId,fetch});
 }
 function queue(scope){requireActive();return require('./books-source-queue').create({directory:path.join(shopDirectory(scope),'sources'),safeStorage,identity:identityFor(scope),origin,licenseId:scope.licenseId,branchId:scope.branchId,fetch});}
 function captureConsent(scope){requireActive();return require('./books-source-consent').create({directory:shopDirectory(scope),safeStorage,scope,purpose:'capture'});}
 function consent(scope){requireActive();return require('./books-source-consent').create({directory:shopDirectory(scope),safeStorage,scope});}
 const supervisor=require('./books-source-supervisor').create({readConsent:scope=>consent(scope).current(),createWorker:scope=>host.createSourceDispatcher(scope)});
 const captures=require('./books-source-supervisor').create({readConsent:scope=>captureConsent(scope).current(),createWorker:scope=>host.createSourceCapture(scope)});
 let recoveryOwner=null;
 let exporting=false,backupLocked=false;const mutations=new Set();
 const recovery=typeof chooseSavedConnectorBackupFile==='function'?require('./books-recovery-controller').create({directory:path.join(directory,'books-recoveries'),safeStorage,origin,chooseFile:chooseSavedConnectorBackupFile}):null;
 const host=Object.freeze({
  inspect(scope){requireActive();const device=identityFor(scope).inspect();return {origin,shop:{licenseId:scope.licenseId,branchId:scope.branchId},identity:device,request:device.state==='unprepared'?{status:'empty'}:sender(scope).inspect()};},
  prepare(scope,invitation){requireActive();
   if(!invitation||Object.keys(invitation).sort().join(',')!=='commandId,issuer,secret,workspaceId'||invitation.issuer!==origin)throw Error('Pairing invitation origin mismatch');
   identityFor(scope).prepare();const result=sender(scope).prepare({commandId:invitation.commandId,workspaceId:invitation.workspaceId,secret:invitation.secret});
   require('./books-shop-scope').create({directory:shopDirectory(scope),safeStorage}).remember(scope);return result;
  },
  async queueSource(scope,record){
   const connection=await sender(scope).check();
   if(connection.status!=='approved')throw Error('Books connection is not active');
   return queue(scope).enqueue({connectionId:connection.connectionId,workspaceId:connection.workspaceId,record});
  },
  async startSourceDispatchers(){const sending=await host.startSavedWorkers('transfer',supervisor);const collection=typeof readSourcePage==='function'?await host.startSavedWorkers('capture',captures):null;return {...sending,collection};},
  async startSavedWorkers(purpose,selectedSupervisor){
   if(recoveryHeld())return {held:["restore_validation_required"],results:[]};
   const root=path.join(activeRoot(),'shops');let entries;
   try{const stat=fs.lstatSync(root);if(stat.isSymbolicLink()||!stat.isDirectory())throw Error('Invalid shops directory');entries=fs.readdirSync(root,{withFileTypes:true});}catch(error){if(error.code==='ENOENT')return {held:[],results:await selectedSupervisor.start([])};throw error;}
   if(entries.length>1000)throw Error('Too many pairing shops');
   const scopes=[],held=[];
   for(const entry of entries){try{
    if(!entry.isDirectory()||entry.isSymbolicLink()||! /^[a-f0-9]{64}$/.test(entry.name))throw Error('Invalid shop directory');
    const selected=path.join(root,entry.name),{scope,saved}=require('./books-source-consent').discover({directory:selected,safeStorage,purpose});
    if(shopDirectory(scope)!==selected)throw Error('Scope directory mismatch');if(saved.enabled)scopes.push(scope);
   }catch(error){if(error.code!=='ENOENT')held.push(entry.name);}}
   return {held,results:await selectedSupervisor.start(scopes)};
  },
  stopSourceDispatchers:()=>Promise.all([supervisor.stop(),captures.stop(),recoveryOwner?.close()]),
  sourceCaptureStatus:()=>captures.status(),
  captureConsent:scope=>captureConsent(scope).current(),
  async changeCaptureConsent(scope,input){
   if(input?.enabled===true){if(typeof readSourcePage!=='function')throw Error('Collection reader unavailable');const approval=await sender(scope).check();if(approval.status!=='approved'||approval.connectionId!==input.connectionId)throw Error('Approved Books connection required');}
   const result=captureConsent(scope).apply(input);await captures.reconcile(scope);return result;
  },
  createSourceCapture(scope){
   if(typeof readSourcePage!=='function')throw Error('Collection reader unavailable');
   const selected=Object.freeze({...scope}),sources=queue(selected);
   return require('./books-capture-worker').create({createCapture:()=>require('./books-source-capture').create({
    readPage:query=>readSourcePage(selected,query),
    authorize:async()=>{
     const saved=captureConsent(selected).current();if(!saved.enabled)return null;
     const approval=await sender(selected).check(),current=captureConsent(selected).current();
     if(approval.status!=='approved'||approval.connectionId!==saved.connectionId||!current.enabled||current.revision!==saved.revision)return null;
     return {capture:true,connectionId:saved.connectionId,revision:saved.revision,workspaceId:approval.workspaceId};
    },
    enqueue:(record,grant)=>sources.enqueue({record,connectionId:grant.connectionId,workspaceId:grant.workspaceId})
   })});
  },
  sourceDispatcherStatus:()=>supervisor.status(),
  sourceConsent:scope=>consent(scope).current(),
  async changeSourceConsent(scope,input){
   if(input?.enabled===true){const approval=await sender(scope).check();if(approval.status!=='approved'||approval.connectionId!==input.connectionId)throw Error('Approved Books connection required');}
   const result=consent(scope).apply(input);await supervisor.reconcile(scope);return result;
  },
  createSourceDispatcher(scope,{readConsent=selected=>consent(selected).current()}={}){
   if(typeof readConsent!=='function')throw Error('Trusted consent reader required');
   const selected=Object.freeze({...scope}),sources=queue(selected);
   return require('./books-source-dispatcher').create({
    list:()=>sources.list(),deliver:id=>sources.deliver(id),
    authorize:async()=>{
     const consent=await readConsent(selected);if(consent?.enabled!==true)return null;
     const approval=await sender(selected).check();
     const current=await readConsent(selected);
     if(approval.status!=='approved'||approval.connectionId!==consent.connectionId||current?.enabled!==true||current.connectionId!==consent.connectionId||current.revision!==consent.revision)return null;
     return {enabled:true,connectionId:consent.connectionId,revision:consent.revision};
    }
   });
  },
  confirmBackupScope(scope){
   requireActive();const verified=sender(scope).inspectRecovery();if(!verified.connections.length)throw Error('Original pairing required');
   require('./books-shop-scope').create({directory:shopDirectory(scope),safeStorage}).remember(scope);
   return {state:'confirmed'};
  },
  backupScopes(){
   requireActive();const root=path.join(activeRoot(),'shops'),stat=fs.lstatSync(root);if(!stat.isDirectory()||stat.isSymbolicLink())throw Error('Invalid connector shops');
   const names=fs.readdirSync(root,{withFileTypes:true});if(!names.length||names.length>1000)throw Error('Installation scopes required');
   return names.map(entry=>{if(!entry.isDirectory()||entry.isSymbolicLink()||!/^[a-f0-9]{64}$/.test(entry.name))throw Error('Invalid connector shop');
    const scope=require('./books-shop-scope').create({directory:path.join(root,entry.name),safeStorage}).read();if(!scope)throw Error('Reconfirm this shop before backing up');
    sender(scope).inspectRecovery();return Object.freeze(scope);
   });
  },
  async openRecoveryOwner(input){
   if(exporting||typeof createRecoveryOwner!=='function')throw Error('Books owner sign-in unavailable');exporting=true;
   try{if(!recoveryOwner||recoveryOwner.closed){await recoveryOwner?.close();recoveryOwner=createRecoveryOwner();}return await recoveryOwner.open(input);}finally{exporting=false;}
  },
  async compareConnectorRecovery(input,{authorize}){
   if(exporting||!recovery||!recoveryOwner||recoveryOwner.closed)throw Error('Open Books owner sign-in');exporting=true;
   try{return await recovery.compare(input,{authorize,readInventory:binding=>recoveryOwner.readInventory(binding)});}finally{exporting=false;}
  },
  async checkPendingConnectorRecovery(input,{authorize}){
   if(exporting||!recovery||!recoveryOwner||recoveryOwner.closed)throw Error('Books owner sign-in required');exporting=true;
   try{const saved=await recovery.checkPending(input,{authorize,readSource:(binding,envelope)=>recoveryOwner.readSource(binding,envelope)});
    return {state:'pending_checked_held',bundleHash:saved.bundleHash,shop:saved.shop,id:saved.id,result:saved.result};
   }finally{exporting=false;}
  },
  async reconcileConnectorRecovery(input,{authorize}){
   if(exporting||!recovery||!recoveryOwner||recoveryOwner.closed)throw Error('Books owner sign-in required');exporting=true;
   try{return await recovery.reconcile(input,{authorize,readSource:(binding,envelope)=>recoveryOwner.readSource(binding,envelope),readInventory:binding=>recoveryOwner.readInventory(binding),readReview:(workspaceId,connections)=>recoveryOwner.readReview(workspaceId,connections)});}finally{exporting=false;}
  },
  async replacementConnectorRecovery(input,{authorize}){
   if(exporting||!recovery||!recoveryOwner||recoveryOwner.closed)throw Error('Books owner sign-in required');exporting=true;
   try{return await recovery.replacement(input,{authorize,readSource:(binding,envelope)=>recoveryOwner.readSource(binding,envelope),fetch});}finally{exporting=false;}
  },
  async coverageConnectorRecovery(input,{authorize}){
   if(exporting||!recovery||!recoveryOwner||recoveryOwner.closed)throw Error('Books owner sign-in required');exporting=true;
   try{return await recovery.coverage(input,{authorize,readSource:(binding,envelope)=>recoveryOwner.readSource(binding,envelope)});}finally{exporting=false;}
  },
  async activationConnectorRecovery(input,{authorize}){
   if(exporting||!recovery||!recoveryOwner||recoveryOwner.closed)throw Error('Books owner sign-in required');
   const install=input?.operation==='install';
   const quiet=()=>mutations.size===0&&![...supervisor.status().workers,...captures.status().workers].some(w=>w.running||w.inFlight);
   exporting=true;backupLocked=install;
   try{
    if(install){await Promise.allSettled([...mutations]);if(!quiet())throw Error('Stop transfers before switching');}
    const result=await recovery.activation(input,{authorize,readSource:(binding,envelope)=>recoveryOwner.readSource(binding,envelope),owner:recoveryOwner,
     publish:options=>profiles.publish({...options,expected:activeRoot(),isQuiescent:quiet})});
    if(result.state!=='activated')return result;
    const selection=profiles.selected();
    if(selection.requestHash!==result.requestHash)return result;
    return {...result,profile:pinned&&selection.directory!==pinned?'restart_required':'selected'};
   }finally{exporting=false;backupLocked=false;}
  },
  async approvalConnectorRecovery(input,{authorize}){
   if(exporting||!recovery||!recoveryOwner||recoveryOwner.closed)throw Error('Books owner sign-in required');exporting=true;
   try{return await recovery.approval(input,{authorize,readSource:(binding,envelope)=>recoveryOwner.readSource(binding,envelope),owner:recoveryOwner});}finally{exporting=false;}
  },
  async reviewConnectorRecovery(input,{authorize}){
   if(exporting||!recovery)throw Error('Connector recovery unavailable');exporting=true;
   try{return await recovery.review(input.passphrase,authorize);}finally{exporting=false;}
  },
  async prepareConnectorRecovery(input,{authorize}){
   if(exporting||!recovery)throw Error('Connector recovery unavailable');exporting=true;
   try{return await recovery.prepare(input,authorize);}finally{exporting=false;}
  },
  async checkConnectorBackup(input,{authorize}){
   if(exporting||typeof chooseSavedConnectorBackupFile!=='function'||typeof authorize!=='function')throw Error('Connector backup check unavailable');exporting=true;
   try{
    const file=await chooseSavedConnectorBackupFile();if(!file)return {state:'cancelled'};
    const backup=require('./books-connector-backup'),review=backup.reviewFile(file,input.passphrase);
    await authorize(review.scopes);
    const checked=backup.checkFile(file,input.passphrase);if(checked.sha256!==review.summary.sha256)throw Error('Selected backup changed');
    return {state:'verified',...checked};
   }finally{exporting=false;}
  },
  async exportConnectorBackup(input,{readScopes,authorize}){
   requireActive();if(exporting||typeof chooseConnectorBackupFile!=='function'||typeof readScopes!=='function'||typeof authorize!=='function')throw Error('Connector backup unavailable');
   exporting=true;backupLocked=true;
   const scopesNow=async()=>{
    const values=await readScopes();if(!Array.isArray(values)||!values.length||values.length>1000)throw Error('Installation scopes required');
    const normalized=values.map(scope=>{if(!scope||Object.keys(scope).sort().join(',')!=='branchId,databaseName,licenseId'||typeof scope.databaseName!=='string'||!scope.databaseName||!['licenseId','branchId'].every(k=>typeof scope[k]==='string'&&/^[a-f0-9]{24}$/.test(scope[k])))throw Error('Invalid backup scope');return Object.freeze({databaseName:scope.databaseName,licenseId:scope.licenseId,branchId:scope.branchId});}).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
    if(new Set(normalized.map(scope=>shopDirectory(scope))).size!==normalized.length)throw Error('Duplicate scope');return Object.freeze(normalized);
   };
   const stopped=scopes=>{requireActive();for(const scope of scopes)if(consent(scope).current().enabled||captureConsent(scope).current().enabled)throw Error('Stop collection and sending before backup');};
   const quiet=()=>mutations.size===0&&![...supervisor.status().workers,...captures.status().workers].some(worker=>worker.running||worker.inFlight);
   try{
    const scopes=await scopesNow();await authorize(scopes);
    await Promise.allSettled([...mutations]);stopped(scopes);
    await Promise.all(scopes.flatMap(scope=>[supervisor.reconcile(scope),captures.reconcile(scope)]));
    if(!quiet())throw Error('Wait for connector activity to stop');
    const file=await chooseConnectorBackupFile();if(!file)return {state:'cancelled'};
    const current=await scopesNow();if(JSON.stringify(scopes)!==JSON.stringify(current))throw Error('Installation shops changed');
    await authorize(current);stopped(current);if(!quiet())throw Error('Connector activity changed');
    // Every on-disk shop must be covered; do not silently skip an unknown scope.
    const root=activeRoot(),shops=fs.readdirSync(path.join(root,'shops')).sort();
    const expected=current.map(scope=>path.basename(shopDirectory(scope))).sort();if(JSON.stringify(shops)!==JSON.stringify(expected))throw Error('Backup scope coverage changed');
    return {state:'verified',...require('./books-connector-backup').save({directory:root,safeStorage,isQuiescent:quiet},file,input.passphrase)};
   }finally{backupLocked=false;exporting=false;}
  },
  async exportSourceEvidence(scope,input,authorize){
   if(typeof chooseEvidenceFile!=='function'||typeof authorize!=='function')throw Error('Evidence export unavailable');
   if(exporting)throw Error('Evidence export already open');exporting=true;
   try{
    const file=await chooseEvidenceFile();if(!file)return {state:'cancelled'};
    await authorize();
    return {state:'verified',...require('./books-queue-evidence').save(queue(scope),file,input.passphrase)};
   }finally{exporting=false;}
  },
  async checkSourceEvidence(scope,input,authorize){
   if(typeof chooseSavedEvidenceFile!=='function'||typeof authorize!=='function')throw Error('Evidence check unavailable');
   if(exporting)throw Error('Evidence selection already open');exporting=true;
   try{
    const file=await chooseSavedEvidenceFile();if(!file)return {state:'cancelled'};
    await authorize();return {state:'verified',...require('./books-queue-evidence').checkFile(queue(scope),file,input.passphrase)};
   }finally{exporting=false;}
  },
  async reviewSourceRetention(scope,input,authorize){
   if(typeof chooseSavedEvidenceFile!=='function'||typeof authorize!=='function'||exporting)throw Error('Evidence selection unavailable');exporting=true;
   try{const file=await chooseSavedEvidenceFile();if(!file)return {state:'cancelled'};await authorize();
    return {state:'reviewed',...require('./books-queue-evidence').reviewFile(queue(scope),file,input.passphrase)};
   }finally{exporting=false;}
  },
  async resumeSourceRetention(scope,input,authorize){return host.applySourceRetention(scope,input,authorize,true);},
  async applySourceRetention(scope,input,authorize,recover=false){
   if(typeof chooseSavedEvidenceFile!=='function'||typeof authorize!=='function'||exporting)throw Error('Evidence selection unavailable');exporting=true;
   const stopped=()=>{if(consent(scope).current().enabled===true||captureConsent(scope).current().enabled===true)throw Error('Stop collection and sending before retention');};
   try{
    stopped();await Promise.all([supervisor.reconcile(scope),captures.reconcile(scope)]);
    const file=await chooseSavedEvidenceFile();if(!file)return {state:'cancelled'};
    await authorize();stopped();
    await Promise.all([supervisor.reconcile(scope),captures.reconcile(scope)]);
    await authorize();stopped();
    const active=[...supervisor.status().workers,...captures.status().workers].some(worker=>
     worker.scope.databaseName===scope.databaseName&&worker.scope.licenseId===scope.licenseId&&worker.scope.branchId===scope.branchId&&(worker.running||worker.inFlight));
    if(active)throw Error('Wait for collection and sending to stop');
    const results=require('./books-queue-evidence')[recover?'resumeFile':'retireFile'](queue(scope),file,input);
    return {state:'retained',ids:results.map(row=>row.id),reviewHash:input.reviewHash,archiveHash:input.archiveHash};
   }finally{exporting=false;}
  },
  sourceCapacity:scope=>queue(scope).capacity(),
  sourceQueue:scope=>queue(scope).list(),deliverSource:(scope,id)=>queue(scope).deliver(id),
  submit:scope=>sender(scope).submit(),check:scope=>sender(scope).check(),retire:(scope,commandId)=>sender(scope).retire(commandId)
 });
 const exposed={...host};
 for(const name of ['confirmBackupScope','prepare','queueSource','changeCaptureConsent','changeSourceConsent','deliverSource','submit','retire'])exposed[name]=(...args)=>{
  if(backupLocked)throw Error('Connector backup is in progress');
  const result=host[name](...args);if(!result||typeof result.then!=='function')return result;
  let pending;pending=Promise.resolve(result).finally(()=>mutations.delete(pending));mutations.add(pending);return pending;
 };
 return Object.freeze(exposed);
}
module.exports={create};
