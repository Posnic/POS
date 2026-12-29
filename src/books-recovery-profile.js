'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const digest=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
function fail(){throw Error('Recovered connector profile needs review');}

// Build a fresh profile in a private, unpublished directory. Never copy
// dispatch consent, queued work, backup credentials or restore holds.
function stage({directory,slots,proposals,activation,safeStorage,origin}){
 if(!path.isAbsolute(directory)||!Array.isArray(slots)||!slots.length||slots.length>1000||
    !Array.isArray(proposals)||proposals.length!==slots.length||activation?.state!=='activated'||
    !Array.isArray(activation.connectionIds)||activation.connectionIds.length!==slots.length||
    new Set(activation.connectionIds).size!==slots.length)fail();
 const expected=new Set(activation.connectionIds),branches=[];
 for(const slot of slots){
  const {scope,shop,selection}=slot;
  if(!selection||digest([scope.databaseName,scope.licenseId,scope.branchId])!==shop)fail();
  const proposal=proposals.find(p=>p.device.licenseId===scope.licenseId&&p.device.branchId===scope.branchId);
  if(!proposal||proposal.origin!==origin||proposal.binding.workspaceId!==activation.workspaceId||
     !expected.delete(proposal.binding.connectionId)||proposal.request.recovery.review.reviewHash!==selection.reviewHash||
     proposal.request.recovery.manifestHash!==selection.manifestHash)fail();
  const source=path.join(slot.directory,'books-pairing'),shopRoot=path.join(source,'shops',shop);
  for(const dir of [slot.directory,source,path.dirname(shopRoot),shopRoot]){
   const stat=fs.lstatSync(dir);if(!stat.isDirectory()||stat.isSymbolicLink())fail();
  }
  const request='books-pairing-request-'+digest([scope.licenseId,scope.branchId])+'.json';
  branches.push({scope,shop,proposal,files:[
   [source,'books-pairing-identity.json'],[shopRoot,request],[shopRoot,request+'.result']
  ]});
 }
 fs.mkdirSync(directory,{mode:0o700});
 const identities=require('./books-pairing-identity');
 identities.create({directory,safeStorage}).prepare();
 fs.mkdirSync(path.join(directory,'shops'),{mode:0o700});
 for(const {scope,shop,proposal,files} of branches){
  const target=path.join(directory,'shops',shop);
  fs.mkdirSync(target,{mode:0o700});
  for(const [from,name] of files){
   const file=path.join(from,name),stat=fs.lstatSync(file);
   if(!stat.isFile()||stat.isSymbolicLink()||stat.size>16384)fail();
   const fd=fs.openSync(path.join(target,name),'wx',0o600);
   try{fs.writeFileSync(fd,fs.readFileSync(file));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  }
  require('./books-shop-scope').create({directory:target,safeStorage}).remember(scope);
  const identity=identities.create({directory,shop,safeStorage});
  const sender=require('./books-pairing-sender').create({...scope,directory:target,origin,safeStorage,identity});
  const claim=sender.approvalClaim();
  if(JSON.stringify(claim.binding)!==JSON.stringify(proposal.binding)||JSON.stringify(claim.device)!==JSON.stringify(proposal.device)||
     claim.claimHash!==proposal.request.claimHash||sender.inspect().status!=='awaiting_owner')fail();
 }
 return {state:'profile_staged',branchCount:branches.length};
}

// Follow an append-only chain of protected selections. Each link is published
// once, after staging. A crash before publication leaves the old profile live.
function profiles({directory,safeStorage,origin}){
 const base=path.join(directory,'books-recoveries');
 const legacy=path.join(directory,'books-pairing');
 function folder(dir){
  const st=fs.lstatSync(dir);
  if(!st.isDirectory()||st.isSymbolicLink())fail();
 }
 function protect(){
  if(!safeStorage?.isEncryptionAvailable()||safeStorage.getSelectedStorageBackend?.()==='basic_text')fail();
 }
 function selected(){
  let current={directory:legacy,id:'original'};
  try{folder(base);}catch(e){if(e.code==='ENOENT')return current;throw e;}
  for(let depth=0;depth<1000;depth++){
   const link=path.join(base,'next-'+current.id+'.json');
   let stat;try{stat=fs.lstatSync(link);}catch(e){if(e.code==='ENOENT')return current;throw e;}
   if(!stat.isFile()||stat.isSymbolicLink()||stat.size>16384)fail();
   protect();
   const record=JSON.parse(safeStorage.decryptString(fs.readFileSync(link)));
   if(record.version!==1||record.previous!==current.id||record.origin!==origin||
      ![record.id,record.requestHash].every(v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)))fail();
   const next=path.join(base,'profile-'+record.id);
   folder(next);folder(path.join(next,'shops'));
   const identity=require('./books-pairing-identity').create({directory:next,safeStorage}).inspect();
   if(identity.state!=='prepared'||identity.publicKeyHash!==record.key)fail();
   current={id:record.id,directory:next,requestHash:record.requestHash};
  }
  fail();
 }
 function publish({expected,activation,slots,proposals,original,isQuiescent}){
  protect();folder(base);
  const prior=selected();
  if(prior.directory!==expected||!isQuiescent()||!/^[a-f0-9]{64}$/.test(activation.requestHash))fail();
  if(prior.requestHash===activation.requestHash)return prior;
  function check(){
   if(!isQuiescent()||selected().directory!==expected)fail();
   let exists=true;
   try{folder(expected);}catch(e){if(e.code!=='ENOENT')throw e;exists=false;}
   if(exists){
    const snapshot=require('./books-connector-backup').snapshot({directory:expected,safeStorage,isQuiescent});
    if(JSON.stringify(snapshot)!==JSON.stringify(original))fail();
    for(const {scope,shop} of slots)for(const purpose of ['capture','transfer']){
     const consent=require('./books-source-consent').create({directory:path.join(expected,'shops',shop),scope,safeStorage,purpose});
     if(consent.current().enabled)fail();
    }
   }
  }
  check();
  const id=crypto.randomBytes(32).toString('hex'),target=path.join(base,'profile-'+id);
  stage({directory:target,slots,proposals,activation,safeStorage,origin});
  const key=require('./books-pairing-identity').create({directory:target,safeStorage}).inspect().publicKeyHash;
  const record={version:1,id,key,origin,previous:prior.id,requestHash:activation.requestHash};
  const file=path.join(base,'selection-'+id+'.json');
  const fd=fs.openSync(file,'wx',0o600);
  try{fs.writeFileSync(fd,safeStorage.encryptString(JSON.stringify(record)));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  if(safeStorage.decryptString(fs.readFileSync(file))!==JSON.stringify(record))fail();
  check();
  fs.linkSync(file,path.join(base,'next-'+prior.id+'.json'));
  return selected();
 }
 return {selected,publish};
}
module.exports={stage,profiles};
