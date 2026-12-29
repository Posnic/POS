'use strict';
const capabilities=new WeakMap();
function unavailable(){throw Object.assign(new Error('Books pairing is unavailable'),{code:'books_pairing_unavailable',status:503});}
function attach(app,host){
 if(!app||capabilities.has(app)||!host||!['inspect','prepare','submit','check'].every(k=>typeof host[k]==='function'))unavailable();
 capabilities.set(app,host);
}
async function authorized(req,action){
 const context=await require('./books-connector-settings').context(req);
 if(req.tenantContext.validated!==true||req.user.usertype==='api'||req.user.role==='api'||
  context.license?._bsontype!=='ObjectId'||req.tenantContext.branchId?._bsontype!=='ObjectId'||
  typeof req.db.databaseName!=='string'||!req.db.databaseName)throw Object.assign(new Error('Validated shop required'),{code:'books_pairing_access_denied',status:403});
 const host=capabilities.get(req.app);if(!host||!['inspect','prepare','submit','check','retire','readSource','queueSource','sourceQueue','sourceCapacity','confirmBackupScope','openRecoveryOwner','exportConnectorBackup','checkConnectorBackup','reviewConnectorRecovery','prepareConnectorRecovery','compareConnectorRecovery','checkPendingConnectorRecovery','reconcileConnectorRecovery','replacementConnectorRecovery','approvalConnectorRecovery','coverageConnectorRecovery','activationConnectorRecovery','exportSourceEvidence','checkSourceEvidence','reviewSourceRetention','applySourceRetention','resumeSourceRetention','deliverSource','sourceConsent','changeSourceConsent','captureConsent','changeCaptureConsent'].includes(action)||(action!=='readSource'&&typeof host[action]!=='function'))unavailable();
 const scope=Object.freeze({databaseName:req.db.databaseName,licenseId:context.license.toHexString(),branchId:context.branchId});
 if(['readSource','queueSource','sourceQueue','sourceCapacity','confirmBackupScope','openRecoveryOwner','exportConnectorBackup','checkConnectorBackup','reviewConnectorRecovery','prepareConnectorRecovery','compareConnectorRecovery','checkPendingConnectorRecovery','reconcileConnectorRecovery','replacementConnectorRecovery','approvalConnectorRecovery','coverageConnectorRecovery','activationConnectorRecovery','exportSourceEvidence','checkSourceEvidence','reviewSourceRetention','applySourceRetention','resumeSourceRetention','deliverSource','sourceConsent','changeSourceConsent','captureConsent','changeCaptureConsent'].includes(action)&&req.user.access?.sales?.read!==true)throw Object.assign(new Error('Sales read permission required'),{status:403});
 return {host,scope,context};
}
async function invoke(req,action,input,refresh){
 const {host,scope,context}=await authorized(req,action);
 if(['confirmBackupScope','openRecoveryOwner'].includes(action)){
  if(typeof refresh!=='function')unavailable();await refresh();const fresh=await authorized(req,action);
  if(fresh.host!==host||JSON.stringify(fresh.scope)!==JSON.stringify(scope))throw Object.assign(new Error('Shop changed'),{status:403});
  require('./books-backup-owners').authorize([req],[scope]);return action==='openRecoveryOwner'?host.openRecoveryOwner(input):host.confirmBackupScope(scope);
 }
 if(['exportConnectorBackup','checkConnectorBackup','reviewConnectorRecovery','prepareConnectorRecovery','compareConnectorRecovery','checkPendingConnectorRecovery','reconcileConnectorRecovery','replacementConnectorRecovery','approvalConnectorRecovery','coverageConnectorRecovery','activationConnectorRecovery'].includes(action)){
  require('./books-backup-owners').authorize([req],[scope]);
  if(typeof refresh!=='function'||typeof host.backupScopes!=='function')unavailable();
  let reviewedScopes;const authorizeScopes=async scopes=>{
   await refresh();const fresh=await authorized(req,action);
   if(fresh.host!==host||JSON.stringify(fresh.scope)!==JSON.stringify(scope))throw Object.assign(new Error('Shop changed'),{status:403});
   require('./books-backup-owners').authorize([req],scopes);reviewedScopes=scopes;
  };
  const result=await host[action](input,{readScopes:()=>host.backupScopes(),authorize:authorizeScopes});
  if(action==='reviewConnectorRecovery'&&result?.state==='reviewed'&&Array.isArray(result.shops)){
   await authorizeScopes(reviewedScopes);const names=await require('./books-backup-owners').describe([req],reviewedScopes);await authorizeScopes(reviewedScopes);
   return {...result,shops:result.shops.map(row=>({...row,branchName:names.find(name=>name.shop===row.shop)?.branchName||null}))};
  }return result;
 }
 if(['exportSourceEvidence','checkSourceEvidence','reviewSourceRetention','applySourceRetention','resumeSourceRetention'].includes(action)){
  if(typeof refresh!=='function')unavailable();
  return host[action](scope,input,async()=>{
   await refresh();const fresh=await authorized(req,action);
   if(fresh.host!==host||JSON.stringify(fresh.scope)!==JSON.stringify(scope))throw Object.assign(new Error('Shop changed'),{status:403});
  });
 }
 if(['readSource','queueSource'].includes(action)){
  const {ObjectId}=require('mongodb');
  const selected={license:scope.licenseId,query:{license:{$in:[context.license,scope.licenseId]},branch_id:{$in:[new ObjectId(scope.branchId),scope.branchId]}}};
  const record=await require('../v1/accounting-export').readSale(req.db,selected,input.sourceId.kind,input.sourceId.value);
  if(action==='readSource')return record;
  if(record.revision!==input.expectedRevision)throw Object.assign(new Error('Source changed since review'),{status:409,code:'source_review_changed'});
  return host.queueSource(scope,record);
 }
 return host[action](scope,input);
}
module.exports={attach,invoke,attached:app=>capabilities.has(app)};
