 'use strict';
// Native-host-only proposal: reconstruct it from held evidence and a fresh signed claim.
// Never accept this proposal, service adapter, directory or protection from a renderer.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const hash=v=>crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex'),hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v),uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
function fail(){throw Object.assign(new Error('Saved recovery approval needs review'),{code:'books_recovery_approval_intent_invalid'});}
function proposal(value){
 if(!value||Object.keys(value).sort().join(',')!=='binding,device,origin,request')fail();const {binding:b,device:d,request:r}=value;
 if(!b||Object.keys(b).sort().join(',')!=='commandId,connectionId,workspaceId'||!uuid(b.commandId)||typeof b.workspaceId!=='string'||!b.workspaceId||b.workspaceId.length>256||b.connectionId!==hash([b.workspaceId,b.commandId])||!d||Object.keys(d).sort().join(',')!=='branchId,installationId,licenseId,publicKeyHash'||!uuid(d.installationId)||!hex(d.publicKeyHash)||![d.licenseId,d.branchId].every(v=>typeof v==='string'&&/^[a-f0-9]{24}$/.test(v)))fail();
 if(!r||Object.keys(r).sort().join(',')!=='claimHash,commandId,confirmed,recovery'||r.commandId!==b.commandId||r.confirmed!==true||!hex(r.claimHash)||!r.recovery||Object.keys(r.recovery).sort().join(',')!=='manifestHash,review,sourceBundleHash'||!hex(r.recovery.manifestHash)||!hex(r.recovery.sourceBundleHash))fail();
 let service;try{service=new URL(value.origin);}catch{fail();}if(service.protocol!=='https:'||service.origin!==value.origin)fail();
 const review=r.recovery.review;if(!review||Object.keys(review).sort().join(',')!=='connections,reviewHash,state,version,workspaceId'||review.version!=='posnic.books-recovery-review/1'||review.state!=='reviewed_held'||review.workspaceId!==b.workspaceId||!Array.isArray(review.connections)||!review.connections.length||review.connections.length>1000)fail();
 const {reviewHash,...body}=review;if(!hex(reviewHash)||reviewHash!==hash(body)||!review.connections.some(row=>row.licenseId===d.licenseId&&row.branchId===d.branchId)||review.connections.some(row=>row.installationId===d.installationId||row.publicKeyHash===d.publicKeyHash||row.commandId===b.commandId))fail();
 if(Buffer.byteLength(JSON.stringify(value))>1024*1024)fail();return JSON.parse(JSON.stringify(value));
}
function create({directory,safeStorage,readProposal,authorize}){
 if(typeof directory!=='string'||!path.isAbsolute(directory)||typeof readProposal!=='function'||typeof authorize!=='function')fail();
 const parent=fs.realpathSync(path.dirname(directory)),target=path.join(parent,path.basename(directory)),file=path.join(target,'intent.json');let busy=false;
 function protect(){if(!safeStorage?.isEncryptionAvailable()||safeStorage.getSelectedStorageBackend?.()==='basic_text')fail();}
 function read(){protect();let stat;try{stat=fs.lstatSync(target);}catch(e){if(e.code==='ENOENT')return null;throw e;}
  if(!stat.isDirectory()||stat.isSymbolicLink()||JSON.stringify(fs.readdirSync(target))!==JSON.stringify(['intent.json']))fail();
  stat=fs.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>2*1024*1024)fail();const text=fs.readFileSync(file,'utf8'),bytes=Buffer.from(text,'base64');if(bytes.toString('base64')!==text)fail();const saved=JSON.parse(safeStorage.decryptString(bytes));
  if(!saved||Object.keys(saved).sort().join(',')!=='intentHash,proposal,state,version'||saved.version!==1||saved.state!=='approval_intent_saved'||saved.intentHash!==hash(proposal(saved.proposal)))fail();return saved;
 }
 // Pass saved review metadata only to the trusted host. The host must independently
 // revalidate local held evidence and the signed fresh claim; never simply echo it.
 async function reconstruct(){const prior=read();const candidate=prior?JSON.parse(JSON.stringify(prior.proposal)):null;const value=proposal(await readProposal(candidate));if(prior&&JSON.stringify(value)!==JSON.stringify(prior.proposal))fail();return value;}
 async function context(){protect();const initial=await reconstruct();await authorize(initial);if(JSON.stringify(await reconstruct())!==JSON.stringify(initial))fail();return initial;}
 async function guarded(work){if(busy)fail();busy=true;try{return await work();}finally{busy=false;}}
 const review=()=>guarded(async()=>{const value=await context();return {state:'approval_reviewed',intentHash:hash(value),workspaceId:value.binding.workspaceId,device:value.device,sourceBundleHash:value.request.recovery.sourceBundleHash,manifestHash:value.request.recovery.manifestHash};});
 const saved=()=>guarded(async()=>{const value=await context(),prior=read();if(prior&&JSON.stringify(prior.proposal)!==JSON.stringify(value))fail();return prior;});
 const save=input=>guarded(async()=>{
  if(!input||Object.keys(input).sort().join(',')!=='confirmed,intentHash'||input.confirmed!==true||!hex(input.intentHash))fail();const value=await context();if(hash(value)!==input.intentHash)fail();const expected={version:1,state:'approval_intent_saved',intentHash:input.intentHash,proposal:value},prior=read();if(prior){if(JSON.stringify(prior)!==JSON.stringify(expected))fail();return prior;}
  const encoded=safeStorage.encryptString(JSON.stringify(expected)).toString('base64');if(Buffer.byteLength(encoded)>2*1024*1024)fail();
  try{fs.mkdirSync(target,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;const stat=fs.lstatSync(target);if(!stat.isDirectory()||stat.isSymbolicLink())fail();}
  let fd;try{fd=fs.openSync(file,'wx',0o600);fs.writeFileSync(fd,encoded);fs.fsyncSync(fd);}catch(e){if(e.code!=='EEXIST')throw e;}finally{if(fd!==undefined)fs.closeSync(fd);}
  const result=read();if(JSON.stringify(result)!==JSON.stringify(expected))fail();return result;
 });
 async function send(input,owner,submit){return guarded(async()=>{
  if(!input||Object.keys(input).sort().join(',')!==(submit?'confirmed,intentHash':'intentHash')||submit&&input.confirmed!==true||!hex(input.intentHash)||typeof owner?.[submit?'approveRecovery':'checkRecoveryApproval']!=='function')fail();
  const value=await context(),prior=read();if(!prior||prior.intentHash!==input.intentHash||JSON.stringify(prior.proposal)!==JSON.stringify(value))fail();
  if(owner.origin!==value.origin)fail();
  if(submit){let fd;try{fd=fs.openSync(file,'r+');fs.fsyncSync(fd);}finally{if(fd!==undefined)fs.closeSync(fd);}if(JSON.stringify(read())!==JSON.stringify(prior))fail();}
  const result=await owner[submit?'approveRecovery':'checkRecoveryApproval'](value.binding,value.request);await authorize(value);
  if(JSON.stringify(read())!==JSON.stringify(prior)||JSON.stringify(await reconstruct())!==JSON.stringify(value))fail();
  const r=value.request,expectedHash=hash({commandId:r.commandId,claimHash:r.claimHash,sourceBundleHash:r.recovery.sourceBundleHash,manifestHash:r.recovery.manifestHash,reviewHash:r.recovery.review.reviewHash});
  if(result?.commandId!==r.commandId||result.requestHash!==expectedHash)fail();
  if(result.state==='missing'&&!submit&&Object.keys(result).sort().join(',')==='commandId,requestHash,state')return result;
  if(result.version!=='posnic.books-recovery-approval/1'||result.sourceBundleHash!==r.recovery.sourceBundleHash||result.manifestHash!==r.recovery.manifestHash||result.reviewHash!==r.recovery.review.reviewHash||result.connection?.id!==value.binding.connectionId||result.connection.workspaceId!==value.binding.workspaceId||result.connection.claimHash!==r.claimHash||result.connection.status!==(result.state==='approved'?'active':'revoked'))fail();
  if(!['approved','revoked'].includes(result?.state)||result.connection?.installationId!==value.device.installationId||result.connection.publicKeyHash!==value.device.publicKeyHash||result.connection.licenseId!==value.device.licenseId||result.connection.branchId!==value.device.branchId)fail();return result;
 });}
 return Object.freeze({review,save,saved,submit:(input,owner)=>send(input,owner,true),check:(input,owner)=>send(input,owner,false)});
}
module.exports={create};
