 'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),backup=require('./books-connector-backup'),choices=require('./books-recovery-choice');
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
function fail(){throw Object.assign(new Error('Connector recovery needs review'),{code:'books_recovery_unavailable'});}
function create({directory,safeStorage,origin,chooseFile}){
 if(typeof directory!=='string'||!path.isAbsolute(directory)||typeof chooseFile!=='function')fail();let busy=false;
 function protect(){if(!safeStorage?.isEncryptionAvailable()||safeStorage.getSelectedStorageBackend?.()==='basic_text')fail();}
 function folder(bundleHash){if(typeof bundleHash!=='string'||!/^[a-f0-9]{64}$/.test(bundleHash))fail();return path.join(directory,bundleHash);}
 function directoryOnly(file){const stat=fs.lstatSync(file);if(!stat.isDirectory()||stat.isSymbolicLink())fail();}
 function context(bundleHash,passphrase){
  protect();directoryOnly(directory);const root=folder(bundleHash);directoryOnly(root);const file=path.join(root,'original.posbooks'),details=backup.reviewFile(file,passphrase),bytes=backup.readEncryptedFile(file);if(details.summary.sha256!==bundleHash||hash(bytes)!==bundleHash)fail();
  const options={directory:path.join(root,'evidence'),safeStorage,origin,scopes:details.scopes};return {root,bytes,details,options,readReview:()=>backup.inspectStaged(bytes,passphrase,options)};
 }
 function choiceStore(saved,authorize){return choices.create({directory:path.join(saved.root,'choices'),safeStorage,readReview:saved.readReview,authorize:()=>authorize(saved.details.scopes)});}
 function workingOptions(saved,passphrase,readChoice,authorize){return {bytes:saved.bytes,passphrase,sourceDirectory:saved.options.directory,directory:path.join(saved.root,'working'),safeStorage,origin,scopes:saved.details.scopes,readChoice,authorize:()=>authorize(saved.details.scopes)};}
 async function savedResult(saved,passphrase,authorize){
  const choice=await choiceStore(saved,authorize).saved();let exists=true;try{fs.lstatSync(path.join(saved.root,'working'));}catch(e){if(e.code!=='ENOENT')throw e;exists=false;}
  if(!choice){if(exists)fail();return null;}
  if(!exists)return {state:'choice_saved',commandId:choice.commandId};
  return require('./books-recovery-working').check(workingOptions(saved,passphrase,()=>choice,authorize));
 }
 function branchSlots(saved){
  return require('./books-recovery-slots').slots({root:saved.root,scopes:saved.details.scopes,safeStorage,origin,sourceBundleHash:saved.details.summary.sha256});
 }
 async function review(passphrase,authorize){
  if(busy||typeof authorize!=='function')fail();busy=true;
  try{protect();const file=await chooseFile();if(!file)return {state:'cancelled'};
   const details=backup.reviewFile(file,passphrase);await authorize(details.scopes);const bytes=backup.readEncryptedFile(file);if(hash(bytes)!==details.summary.sha256)fail();
   fs.mkdirSync(directory,{recursive:true});directoryOnly(directory);const root=folder(details.summary.sha256);let created=false;
   try{fs.mkdirSync(root,{mode:0o700});created=true;}catch(e){if(e.code!=='EEXIST')throw e;directoryOnly(root);}
   if(created){let fd;try{fd=fs.openSync(path.join(root,'original.posbooks'),'wx',0o600);fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{if(fd!==undefined)fs.closeSync(fd);}
    backup.stage(bytes,passphrase,{directory:path.join(root,'evidence'),safeStorage});
   }
   const saved=context(details.summary.sha256,passphrase),current=saved.readReview();await authorize(saved.details.scopes);const plan=choices.reviewPlan(saved.readReview());if(plan.reviewHash!==choices.reviewPlan(current).reviewHash)fail();
   const slots=branchSlots(saved);
   const reviews=require('./books-recovery-review-record').create({directory:path.join(saved.root,'approval-reviews'),safeStorage});
   const replacements=slots.filter(slot=>slot.selection).map(({selection})=>{
    const review=reviews.read({sourceBundleHash:details.summary.sha256,manifestHash:selection.manifestHash,workspaceId:selection.workspaceId,reviewHash:selection.reviewHash});
    return {...selection,review};
   });
   const manifestHash=replacements[0]?.manifestHash;
   if(replacements.some(row=>row.manifestHash!==manifestHash))fail();
   const remainingReviews=manifestHash?reviews.remaining({sourceBundleHash:details.summary.sha256,manifestHash,slots}):[];
   const replacement=replacements.length===1?replacements[0]:null;
   await authorize(saved.details.scopes);
   return {state:'reviewed',bundleHash:details.summary.sha256,reviewHash:plan.reviewHash,shops:plan.shops,recovery:await savedResult(saved,passphrase,authorize),replacement,replacements,remainingReviews};
  }finally{busy=false;}
 }
 async function prepare(input,authorize){
  if(busy||typeof authorize!=='function'||!input||Object.keys(input).sort().join(',')!=='bundleHash,commandId,confirmed,passphrase,reviewHash'||input.confirmed!==true)fail();busy=true;
  try{const saved=context(input.bundleHash,input.passphrase);await authorize(saved.details.scopes);
   const store=choiceStore(saved,authorize),existing=await store.saved();if(existing&&existing.commandId!==input.commandId)fail();
   const request={commandId:input.commandId,confirmed:true,reviewHash:input.reviewHash};
   return await require('./books-recovery-working').prepare(workingOptions(saved,input.passphrase,()=>store.save(request),authorize));
  }finally{busy=false;}
 }
 async function compare(input,{authorize,readInventory}){
  if(busy||typeof authorize!=='function'||typeof readInventory!=='function'||!input||Object.keys(input).sort().join(',')!=='bundleHash,passphrase')fail();busy=true;
  try{const saved=context(input.bundleHash,input.passphrase);await authorize(saved.details.scopes);const prepared=await savedResult(saved,input.passphrase,authorize);if(prepared?.state!=='prepared_held')fail();
   return await require('./books-recovery-comparison').compare({bytes:saved.bytes,passphrase:input.passphrase,...saved.options},{authorize,readInventory});
  }finally{busy=false;}
 }
 async function checkPending(input,{authorize,readSource}){
  if(busy||typeof authorize!=='function'||typeof readSource!=='function'||!input||Object.keys(input).sort().join(',')!=='bundleHash,id,passphrase,shop')fail();busy=true;
  try{const saved=context(input.bundleHash,input.passphrase);await authorize(saved.details.scopes);if((await savedResult(saved,input.passphrase,authorize))?.state!=='prepared_held')fail();
   return await require('./books-recovery-pending').check({bytes:saved.bytes,passphrase:input.passphrase,...saved.options,recordDirectory:path.join(saved.root,'pending-checks'),shop:input.shop,id:input.id},{authorize,readSource});
  }finally{busy=false;}
 }
 async function reconcile(input,{authorize,readSource,readInventory,readReview}){
  if(busy||typeof authorize!=='function'||typeof readSource!=='function'||!input||Object.keys(input).sort().join(',')!=='bundleHash,operation,passphrase'||!['prepare','check','compare'].includes(input.operation)||input.operation==='compare'&&typeof readInventory!=='function')fail();busy=true;
  try{const saved=context(input.bundleHash,input.passphrase);await authorize(saved.details.scopes);if((await savedResult(saved,input.passphrase,authorize))?.state!=='prepared_held')fail();
   const store=choiceStore(saved,authorize);const result=await require('./books-recovery-reconciled')[input.operation]({bytes:saved.bytes,passphrase:input.passphrase,sourceDirectory:saved.options.directory,workingDirectory:path.join(saved.root,'working'),directory:path.join(saved.root,'reconciled'),recordDirectory:path.join(saved.root,'pending-checks'),safeStorage,origin,scopes:saved.details.scopes,readChoice:()=>store.saved(),authorize:()=>authorize(saved.details.scopes),readSource,readInventory,readReview});
   if(input.operation==='compare'&&result.matched){await authorize(saved.details.scopes);require('./books-recovery-review-record').create({directory:path.join(saved.root,'approval-reviews'),safeStorage}).save(result);}
   return result;
  }finally{busy=false;}
 }
 async function replacement(input,{authorize,readSource,fetch}){
  const operation=input?.operation,base='bundleHash,operation,passphrase,reviewHash,shop,workspaceId',keys=operation==='prepare'?'bundleHash,confirmed,invitation,operation,passphrase,reviewHash,shop,workspaceId':operation==='submit'?'bundleHash,confirmed,operation,passphrase,reviewHash,shop,workspaceId':base;
  if(busy||!input||!['prepare','inspect','submit'].includes(operation)||Object.keys(input).sort().join(',')!==keys||typeof authorize!=='function'||typeof readSource!=='function'||operation!=='inspect'&&input.confirmed!==true)fail();busy=true;
  try{
   const saved=context(input.bundleHash,input.passphrase);await authorize(saved.details.scopes);
   const slots=branchSlots(saved),slot=slots.find(row=>row.shop===input.shop);if(!slot)fail();
   const {scope}=slot;
   if(slots.some(row=>row!==slot&&row.selection?.reviewHash===input.reviewHash))fail();
   const choice=choiceStore(saved,authorize),checked=await require('./books-recovery-reconciled').check({bytes:saved.bytes,passphrase:input.passphrase,sourceDirectory:saved.options.directory,workingDirectory:path.join(saved.root,'working'),directory:path.join(saved.root,'reconciled'),recordDirectory:path.join(saved.root,'pending-checks'),safeStorage,origin,scopes:saved.details.scopes,readChoice:()=>choice.saved(),authorize:()=>authorize(saved.details.scopes),readSource});
   const review=require('./books-recovery-review-record').create({directory:path.join(saved.root,'approval-reviews'),safeStorage}).read({sourceBundleHash:input.bundleHash,manifestHash:checked.manifestHash,workspaceId:input.workspaceId,reviewHash:input.reviewHash});
   if(!review.connections.some(row=>row.licenseId===scope.licenseId&&row.branchId===scope.branchId))fail();
   const device=require('./books-recovery-device').create({directory:slot.directory,safeStorage,origin,sourceBundleHash:input.bundleHash,manifestHash:checked.manifestHash,reviewHash:input.reviewHash,scopes:[scope],fetch});
   await authorize(saved.details.scopes);let result;
   if(operation==='prepare'){if(input.invitation?.workspaceId!==input.workspaceId)fail();result=device.prepare({scope,invitation:input.invitation,confirmed:true});}
   else {const prior=device.inspect();if(prior.claim.binding.workspaceId!==input.workspaceId||review.connections.some(row=>row.installationId===prior.claim.device.installationId||row.publicKeyHash===prior.claim.device.publicKeyHash))fail();result=operation==='submit'?await device.submit():prior;}
   await authorize(saved.details.scopes);if(result.claim.binding.workspaceId!==input.workspaceId||review.connections.some(row=>row.installationId===result.claim.device.installationId||row.publicKeyHash===result.claim.device.publicKeyHash))fail();return result;
  }finally{busy=false;}
 }
 // All adapters are native-host dependencies, never renderer-supplied values.
 function approvalStore(saved,choice,slot,input,authorize,readSource){
   return require('./books-recovery-approval-intent').create({directory:slot.intent,safeStorage,authorize:()=>authorize(saved.details.scopes),readProposal:async retained=>{
    const checked=await require('./books-recovery-reconciled').check({bytes:saved.bytes,passphrase:input.passphrase,sourceDirectory:saved.options.directory,workingDirectory:path.join(saved.root,'working'),directory:path.join(saved.root,'reconciled'),recordDirectory:path.join(saved.root,'pending-checks'),safeStorage,origin,scopes:saved.details.scopes,readChoice:()=>choice.saved(),authorize:()=>authorize(saved.details.scopes),readSource});
    const {claim}=require('./books-recovery-device').create({directory:slot.directory,safeStorage,origin,sourceBundleHash:input.bundleHash,manifestHash:checked.manifestHash,reviewHash:input.reviewHash,scopes:[slot.scope]}).inspect();
    if(!claim||!saved.details.scopes.some(scope=>scope.licenseId===claim.device?.licenseId&&scope.branchId===claim.device?.branchId))fail();
    const review=require('./books-recovery-review-record').create({directory:path.join(saved.root,'approval-reviews'),safeStorage}).read({sourceBundleHash:input.bundleHash,manifestHash:checked.manifestHash,workspaceId:claim.binding.workspaceId,reviewHash:input.reviewHash});
    if(retained&&JSON.stringify(retained.request.recovery.review)!==JSON.stringify(review))fail();
    return {origin,binding:claim.binding,device:claim.device,request:{commandId:claim.binding.commandId,claimHash:claim.claimHash,confirmed:true,recovery:{sourceBundleHash:checked.sourceBundleHash,manifestHash:checked.manifestHash,review}}};
   }});
 }
 async function approval(input,{authorize,readSource,owner}){
  const operation=input?.operation,keys={review:'bundleHash,operation,passphrase,reviewHash',save:'bundleHash,confirmed,intentHash,operation,passphrase,reviewHash',submit:'bundleHash,confirmed,intentHash,operation,passphrase,reviewHash',check:'bundleHash,intentHash,operation,passphrase,reviewHash'};
  if(busy||!input||!keys[operation]||Object.keys(input).sort().join(',')!==keys[operation]||typeof authorize!=='function'||typeof readSource!=='function'||owner?.origin!==origin)fail();busy=true;
  try{
   const saved=context(input.bundleHash,input.passphrase);await authorize(saved.details.scopes);
   const choice=choiceStore(saved,authorize);
   const slot=branchSlots(saved).find(row=>row.selection&&row.selection.reviewHash===input.reviewHash);if(!slot)fail();
   const store=approvalStore(saved,choice,slot,input,authorize,readSource);
   if(operation==='review')return await store.review();
   if(operation==='save'){const result=await store.save({confirmed:input.confirmed,intentHash:input.intentHash});return {state:result.state,intentHash:result.intentHash};}
   if(operation==='submit')return await store.submit({confirmed:input.confirmed,intentHash:input.intentHash},owner);
   return await store.check({intentHash:input.intentHash},owner);
  }finally{busy=false;}
 }
 // Server activation only. This never removes the local hold or starts collection.
 async function activation(input,{authorize,readSource,owner,publish}){
  const submit=input?.operation==='submit',install=input?.operation==='install',keys=submit||install?'bundleHash,confirmed,coverageHash,operation,passphrase':'bundleHash,coverageHash,operation,passphrase';
  if(busy||!input||!['submit','check','install'].includes(input.operation)||Object.keys(input).sort().join(',')!==keys||
     (submit||install)&&input.confirmed!==true||owner?.origin!==origin||typeof authorize!=='function'||typeof readSource!=='function')fail();
  busy=true;
  try{
   const {bundleHash,passphrase}=input;
   const reconstruct=async()=>{
    const saved=context(bundleHash,passphrase);await authorize(saved.details.scopes);
    const coverageResult=await coverageStore(saved,input,authorize,readSource).check();
    if(coverageResult.state!=='coverage_saved'||coverageResult.reviewHash!==input.coverageHash)fail();
    const choice=choiceStore(saved,authorize),slots=branchSlots(saved),proposals=[];
    for(const slot of slots){
     if(!slot.selection||slot.selection.manifestHash!==coverageResult.manifestHash)fail();
     const request={bundleHash,passphrase,reviewHash:slot.selection.reviewHash};
     const intent=await approvalStore(saved,choice,slot,request,authorize,readSource).saved();
     if(!intent||intent.proposal.device.licenseId!==slot.scope.licenseId||intent.proposal.device.branchId!==slot.scope.branchId)fail();
     proposals.push(intent.proposal);
    }
    await authorize(saved.details.scopes);
    return {coverageResult,proposals};
   };
   const before=await reconstruct();
   const result=await owner[submit?'activateRecovery':'checkRecoveryActivation'](before.coverageResult,before.proposals);
   if(JSON.stringify(before)!==JSON.stringify(await reconstruct()))fail();
   if(install){
    if(result.state!=='activated'||typeof publish!=='function')fail();
    const saved=context(bundleHash,passphrase);
    await authorize(saved.details.scopes);
    publish({activation:result,slots:branchSlots(saved),proposals:before.proposals,original:backup.open(saved.bytes,passphrase)});
   }
   return result;
  }finally{busy=false;}
 }
 function coverageStore(saved,input,authorize,readSource){
   const choice=choiceStore(saved,authorize);return require('./books-recovery-coverage').create({directory:path.join(saved.root,'coverage'),safeStorage,authorize,readContext:async()=>{
    const checked=await require('./books-recovery-reconciled').check({bytes:saved.bytes,passphrase:input.passphrase,sourceDirectory:saved.options.directory,workingDirectory:path.join(saved.root,'working'),directory:path.join(saved.root,'reconciled'),recordDirectory:path.join(saved.root,'pending-checks'),safeStorage,origin,scopes:saved.details.scopes,readChoice:()=>choice.saved(),authorize:()=>authorize(saved.details.scopes),readSource});
    return {sourceBundleHash:input.bundleHash,manifestHash:checked.manifestHash,scopes:saved.details.scopes};
   }});
 }
 async function coverage(input,{authorize,readSource}){
  const operation=input?.operation,keys=operation==='save'?'branchesReviewed,bundleHash,businessDataReviewed,commandId,offlineWorkReviewed,operation,passphrase,reviewHash':'bundleHash,operation,passphrase';
  if(busy||!input||!['review','check','save'].includes(operation)||Object.keys(input).sort().join(',')!==keys||typeof authorize!=='function'||typeof readSource!=='function')fail();busy=true;
  try{
   const saved=context(input.bundleHash,input.passphrase);await authorize(saved.details.scopes);
   const store=coverageStore(saved,input,authorize,readSource);
   if(operation!=='save')return await store[operation]();
   const {bundleHash,operation:ignored,passphrase,...confirmation}=input;return await store.save(confirmation);
  }finally{busy=false;}
 }
 const actions={review,prepare,compare,checkPending,reconcile,replacement,approval,coverage,activation};
 return Object.freeze(Object.fromEntries(Object.entries(actions).map(([name,action])=>[
  name,(...args)=>backup.withinRecovery(()=>action(...args))
 ])));
}
module.exports={create};
