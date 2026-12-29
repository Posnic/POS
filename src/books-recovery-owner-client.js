 'use strict';
// Only the desktop host supplies this fetch implementation, bound to an owner session.
// Never accept an origin, cookie, token or fetch implementation from a renderer request.
const crypto=require('node:crypto');
const hash=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
function fail(code='books_recovery_service_unavailable'){throw Object.assign(new Error('Books owner recovery check unavailable'),{code});}
function create({origin,fetch:send}){
 const url=new URL(origin);if(url.protocol!=='https:'||url.origin!==origin||typeof send!=='function')fail();
 function binding(value){if(!value||Object.keys(value).sort().join(',')!=='commandId,connectionId,workspaceId'||typeof value.workspaceId!=='string'||!value.workspaceId||value.workspaceId.length>256||typeof value.commandId!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value.commandId)||value.connectionId!==hash([value.workspaceId,value.commandId]))fail();return '/v1/workspaces/'+encodeURIComponent(value.workspaceId)+'/pos-pairing';}
 async function request(route,body,maximumBodyBytes=300*1024){
  const target=origin+route,encoded=body===undefined?undefined:JSON.stringify(body);if(encoded!==undefined&&Buffer.byteLength(encoded)>maximumBodyBytes)fail();
  const response=await send(target,{method:encoded===undefined?'GET':'POST',headers:{accept:'application/json',...(encoded===undefined?{}:{'content-type':'application/json',origin})},body:encoded,credentials:'include',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(15000)});
  if(response.status===401||response.status===403)fail('books_recovery_owner_access_required');
  if(!response.ok||response.redirected||response.url&&response.url!==target||!/^application\/json(?:;|$)/i.test(response.headers.get('content-type')||''))fail();
  const reader=response.body?.getReader();if(!reader)fail();let total=0;const chunks=[];
  try{while(true){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>2*1024*1024){await reader.cancel();fail();}chunks.push(Buffer.from(value));}}finally{reader.releaseLock();}
  try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{fail();}
 }
 async function readInventory(value){const route=binding(value),result=await request(route+'/recovery-inventory/'+value.commandId);if(result?.version!=='posnic.books-recovery-inventory/1'||result.state!=='retired_inventory'||result.connection?.id!==value.connectionId||result.connection?.workspaceId!==value.workspaceId)fail();return result;}
 async function readSource(value,envelope){const route=binding(value),p=envelope?.payload;if(!p||p.issuer!==origin||p.workspaceId!==value.workspaceId||p.connectionId!==value.connectionId||typeof p.commandId!=='string')fail();const result=await request(route+'/recovery-source',envelope);
  if(!['receipt_found','request_not_received'].includes(result?.state)||result.connectionId!==value.connectionId||result.commandId!==p.commandId||result.requestHash!==hash(p))fail();
  if(result.state==='receipt_found'&&(result.receipt?.connectionId!==value.connectionId||result.receipt?.workspaceId!==value.workspaceId||result.receipt?.commandId!==p.commandId||result.receipt?.revision!==p.record?.revision))fail();return result;
 }
 async function readReview(workspaceId,connections){
  if(!Array.isArray(connections)||!connections.length||connections.length>1000)fail();let route;
  for(const row of connections){route=binding({workspaceId,commandId:row.commandId,connectionId:hash([workspaceId,row.commandId])});if(Object.keys(row).sort().join(',')!=='branchReviewHash,commandId,receiptCount,receiptDigest'||!Number.isSafeInteger(row.receiptCount)||row.receiptCount<0||row.receiptCount>100000||![row.branchReviewHash,row.receiptDigest].every(v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)))fail();}
  const result=await request(route+'/recovery-review',{connections});if(!result||result.version!=='posnic.books-recovery-review/1'||result.state!=='reviewed_held'||result.workspaceId!==workspaceId||!Array.isArray(result.connections)||result.connections.length!==connections.length)fail();const {reviewHash,...review}=result;if(reviewHash!==hash(review))fail();return result;
 }
 function approvalInput(value,input){
  const route=binding(value),hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v),r=input?.recovery;
  if(!input||Object.keys(input).sort().join(',')!=='claimHash,commandId,confirmed,recovery'||input.confirmed!==true||input.commandId!==value.commandId||!hex(input.claimHash)||!r||Object.keys(r).sort().join(',')!=='manifestHash,review,sourceBundleHash'||!hex(r.manifestHash)||!hex(r.sourceBundleHash)||r.review?.version!=='posnic.books-recovery-review/1'||r.review.state!=='reviewed_held'||r.review.workspaceId!==value.workspaceId||!Array.isArray(r.review.connections)||!r.review.connections.length||r.review.connections.length>1000)fail();
  const {reviewHash,...review}=r.review;if(!hex(reviewHash)||reviewHash!==hash(review))fail();
  return {route,requestHash:hash({commandId:input.commandId,claimHash:input.claimHash,sourceBundleHash:r.sourceBundleHash,manifestHash:r.manifestHash,reviewHash})};
 }
 function approvalResult(value,input,expected,result,allowMissing){
  if(result?.commandId!==value.commandId||result.requestHash!==expected.requestHash)fail();
  if(allowMissing&&result.state==='missing'&&Object.keys(result).sort().join(',')==='commandId,requestHash,state')return result;
  if(result.version!=='posnic.books-recovery-approval/1'||!['approved','revoked'].includes(result.state)||result.sourceBundleHash!==input.recovery.sourceBundleHash||result.manifestHash!==input.recovery.manifestHash||result.reviewHash!==input.recovery.review.reviewHash||result.connection?.id!==value.connectionId||result.connection.workspaceId!==value.workspaceId||result.connection.claimHash!==input.claimHash||result.connection.status!==(result.state==='approved'?'active':'revoked'))fail();return result;
 }
 async function approveRecovery(value,input){const expected=approvalInput(value,input);return approvalResult(value,input,expected,await request(expected.route+'/recovery-confirm',input,1024*1024),false);}
 async function checkRecoveryApproval(value,input){const expected=approvalInput(value,input);return approvalResult(value,input,expected,await request(expected.route+'/recovery-result',{commandId:value.commandId,requestHash:expected.requestHash}),true);}
 // Only reconstruct this request from encrypted local intents and the
 // acknowledged branch set. No password, database name or invitation leaves POS.
 async function activation(coverage,proposals,lookup){
  const hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
  if(coverage?.state!=='coverage_saved'||!hex(coverage.reviewHash)||!Array.isArray(proposals)||
     !proposals.length||proposals.length>1000||coverage.branchCount!==proposals.length||
     typeof coverage.commandId!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(coverage.commandId))fail();
  const {sourceBundleHash,manifestHash,commandId}=coverage;
  const workspaceId=proposals[0].binding.workspaceId;
  const ordered=[...proposals].sort((a,b)=>a.binding.commandId<b.binding.commandId?-1:a.binding.commandId>b.binding.commandId?1:0);
  const connectionIds=ordered.map(p=>p.binding.connectionId);
  if(new Set(connectionIds).size!==ordered.length)fail();
  const branches=ordered.map(p=>{
   const {requestHash}=approvalInput(p.binding,p.request);
   const r=p.request.recovery;
   if(p.origin!==origin||p.binding.workspaceId!==workspaceId||r.sourceBundleHash!==sourceBundleHash||r.manifestHash!==manifestHash)fail();
   const connections=r.review.connections.map(c=>{
    if(c.branchId!==p.device.branchId||c.licenseId!==p.device.licenseId)fail();
    return {commandId:c.commandId,receiptCount:c.receiptCount,receiptDigest:c.receiptDigest,branchReviewHash:c.branchReviewHash};
   });
   return {commandId:p.binding.commandId,requestHash,connections};
  });
  const body={sourceBundleHash,manifestHash,commandId,confirmed:true,coverageHash:coverage.reviewHash,branches};
  const route=binding(ordered[0].binding)+(lookup?'/recovery-activation-result':'/recovery-activate');
  const result=await request(route,body,1024*1024);
  if(result?.requestHash!==hash(body)||result.commandId!==commandId)fail();
  if(lookup&&result.state==='missing'&&Object.keys(result).sort().join(',')==='commandId,requestHash,state')return result;
  if(result.version!=='posnic.books-recovery-activation/1'||result.state!=='activated'||result.workspaceId!==workspaceId||
     JSON.stringify(result.connectionIds)!==JSON.stringify(connectionIds))fail();
  return result;
 }
 const activateRecovery=(coverage,proposals)=>activation(coverage,proposals,false);
 const checkRecoveryActivation=(coverage,proposals)=>activation(coverage,proposals,true);
 return Object.freeze({origin,activateRecovery,checkRecoveryActivation,readInventory,readSource,readReview,approveRecovery,checkRecoveryApproval});
}
module.exports={create};
