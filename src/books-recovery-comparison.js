 'use strict';
// Read-only comparison of verified held evidence with a trusted owner-session service.
// A match is never permission to remove the hold or activate this identity.
const path=require('node:path'),crypto=require('node:crypto'),backup=require('./books-connector-backup');
const hash=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex'),hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
function fail(){throw Object.assign(new Error('Recovery comparison needs review'),{code:'books_recovery_comparison_unavailable'});}
async function compareValidated(options,{authorize,readInventory,readReview},inspect){
 if(typeof authorize!=='function'||typeof readInventory!=='function')fail();
 const initial=inspect();await authorize(options.scopes);
 const results=[],expectedReviews=new Map();
 for(const shop of initial.shops){
  const scope=options.scopes.find(value=>hash([value.databaseName,value.licenseId,value.branchId])===shop.shop);if(!scope)fail();
  const identity=require('./books-pairing-identity').create({directory:options.directory,safeStorage:options.safeStorage,shop:shop.shop}),device=identity.inspect();
  const queue=require('./books-source-queue').create({directory:path.join(options.directory,'shops',shop.shop,'sources'),safeStorage:options.safeStorage,identity,origin:options.origin,licenseId:scope.licenseId,branchId:scope.branchId});
  const pending=queue.pendingRecovery(shop.pairing.connections),local=queue.recoveryInventory(shop.pairing.connections),known=new Set(local.map(row=>row.connectionId));
  for(const binding of shop.pairing.connections){
   const server=await readInventory(Object.freeze({...binding})),original=server?.connection,row=local.find(item=>item.connectionId===binding.connectionId);
   if(server?.version!=='posnic.books-recovery-inventory/1'||server.state!=='retired_inventory'||original?.id!==binding.connectionId||original.workspaceId!==binding.workspaceId||original.licenseId!==scope.licenseId||original.branchId!==scope.branchId||original.installationId!==device.installationId||original.publicKeyHash!==device.publicKeyHash||original.status!=='revoked'||!hex(server.receiptDigest)||!Number.isSafeInteger(server.receiptCount)||server.receiptCount<0||server.receiptCount>100000||!Array.isArray(server.relatedConnections)||!server.relatedConnections.length||server.relatedConnections.length>1000||!Array.isArray(server.pendingClaims)||server.pendingClaims.length>1000||server.branchReviewHash!==hash({relatedConnections:server.relatedConnections,pendingClaims:server.pendingClaims}))fail();
   const seen=new Set();for(const other of server.relatedConnections){if(!hex(other?.id)||seen.has(other.id)||other.workspaceId!==binding.workspaceId||other.licenseId!==scope.licenseId||other.branchId!==scope.branchId||!['active','revoked'].includes(other.status))fail();seen.add(other.id);}
   if(!seen.has(binding.connectionId)||JSON.stringify(server.relatedConnections.find(item=>item.id===binding.connectionId))!==JSON.stringify(original))fail();
   // Each branch keeps a complete checked history. Approving another branch
   // must not change this review; activation will check the whole set afresh.
   const reviewKey=JSON.stringify([binding.workspaceId,scope.licenseId,scope.branchId]);
   if(!expectedReviews.has(reviewKey))expectedReviews.set(reviewKey,{workspaceId:binding.workspaceId,scope,device,connections:[]});
   expectedReviews.get(reviewKey).connections.push({commandId:binding.commandId,receiptCount:row.receiptCount,receiptDigest:row.receiptDigest,branchReviewHash:server.branchReviewHash});
   const reasons=[];
   if(server.relatedConnections.some(item=>!known.has(item.id)))reasons.push('connections_missing_from_backup');
   if(server.relatedConnections.some(item=>item.status==='active'))reasons.push('active_replacement');
   if(server.pendingClaims.length)reasons.push('pending_pairing_approval');
   if(row.receiptCount!==server.receiptCount||row.receiptDigest!==server.receiptDigest)reasons.push('receipt_history_mismatch');
   if(shop.queue.pending)reasons.push('pending_originals');
   results.push({shop:shop.shop,connectionId:binding.connectionId,workspaceId:binding.workspaceId,receiptCount:row.receiptCount,serverReceiptCount:server.receiptCount,branchReviewHash:server.branchReviewHash,reasons,pending:pending.filter(item=>item.envelope.payload.connectionId===binding.connectionId).map(item=>({id:item.id,sourceId:item.envelope.payload.record.sourceId,revision:item.envelope.payload.record.revision}))});
  }
  if(!shop.pairing.connections.length)fail();
 }
 const serverReviews=[];
 if(readReview&&results.every(row=>row.reasons.length===0))for(const {workspaceId,scope:reviewScope,device,connections} of expectedReviews.values()){
  const review=await readReview(workspaceId,connections);if(!review||review.version!=='posnic.books-recovery-review/1'||review.state!=='reviewed_held'||review.workspaceId!==workspaceId||!Array.isArray(review.connections)||review.connections.length!==connections.length)fail();
  const {reviewHash,...body}=review;if(reviewHash!==hash(body))fail();const seen=new Set();
  for(const row of review.connections){const expected=connections.find(item=>item.commandId===row.commandId),scope=options.scopes.find(item=>item.licenseId===row.licenseId&&item.branchId===row.branchId);
   if(!expected||seen.has(row.commandId)||!scope||row.licenseId!==reviewScope.licenseId||row.branchId!==reviewScope.branchId||row.connectionId!==hash([workspaceId,row.commandId])||row.installationId!==device.installationId||row.publicKeyHash!==device.publicKeyHash||row.receiptCount!==expected.receiptCount||row.receiptDigest!==expected.receiptDigest||row.branchReviewHash!==expected.branchReviewHash)fail();seen.add(row.commandId);
  }serverReviews.push(review);
 }
 await authorize(options.scopes);if(JSON.stringify(inspect())!==JSON.stringify(initial))fail();
 return {state:'comparison_held',bundleHash:initial.bundleHash,matched:results.every(row=>row.reasons.length===0),connections:results,...(readReview?{serverReviews}:{})};
}
module.exports={
 compare:({bytes,passphrase,...options},adapters)=>compareValidated(options,adapters,()=>backup.inspectStaged(bytes,passphrase,options)),
 compareManifest:({manifest,manifestHash,...options},adapters)=>{
  if(manifestHash!==hash(manifest)||typeof adapters.readReview!=='function')fail();
  return compareValidated(options,adapters,()=>backup.inspectManifest(manifest,manifestHash,options));
 }
};
