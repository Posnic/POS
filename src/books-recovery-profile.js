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
module.exports={stage};
