'use strict';
const express=require('express'),runtime=require('../services/books-pairing-runtime');
function createRouter({protect}){
 if(typeof protect!=='function')throw Error('Pairing requires normal authentication');
 const router=express.Router();router.use(protect);router.use(express.json({limit:'2kb',strict:true}));
 async function run(req,res,action){
  res.set('Cache-Control','no-store');
  try{
   let input;
   if(action==='openRecoveryOwner'){
    const body=req.body;if(!body||Object.keys(body).sort().join(',')!=='confirmed,language'||body.confirmed!==true||!['en','ar'].includes(body.language))return res.status(400).json({type:'error',code:'confirmation_required'});input={language:body.language};
   }else if(action==='activationConnectorRecovery'){
    const body=req.body,hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
    if(!body||Object.keys(body).sort().join(',')!=='bundleHash,confirmed,coverageHash,operation,passphrase'||
       !['check','submit','install'].includes(body.operation)||!hex(body.bundleHash)||!hex(body.coverageHash)||body.confirmed!==true||
       typeof body.passphrase!=='string'||body.passphrase.length<12||Buffer.byteLength(body.passphrase)>1024)
     return res.status(400).json({type:'error',code:'confirmation_required'});
    input={...body};if(input.operation==='check')delete input.confirmed;
   }else if(action==='coverageConnectorRecovery'){
    const body=req.body,hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v),uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
    const fields=body?.operation==='save'?'branchesReviewed,bundleHash,businessDataReviewed,commandId,confirmed,offlineWorkReviewed,operation,passphrase,reviewHash':'bundleHash,confirmed,operation,passphrase';
    if(!body||Object.keys(body).sort().join(',')!==fields||body.confirmed!==true||!['review','save','check'].includes(body.operation)||!hex(body.bundleHash)||typeof body.passphrase!=='string'||body.passphrase.length<12||Buffer.byteLength(body.passphrase)>1024||body.operation==='save'&&(!uuid(body.commandId)||!hex(body.reviewHash)||body.businessDataReviewed!==true||body.offlineWorkReviewed!==true||body.branchesReviewed!==true))return res.status(400).json({type:'error',code:'confirmation_required'});
    const {confirmed,...value}=body;input=value;
   }else if(['replacementConnectorRecovery','approvalConnectorRecovery'].includes(action)){
    const body=req.body,hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v),uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
    const replacement=action==='replacementConnectorRecovery',operations=replacement?['prepare','inspect','submit']:['review','save','submit','check'];
    let fields=['bundleHash','confirmed','operation','passphrase','reviewHash'];
    if(replacement)fields.push('shop','workspaceId');
    if(replacement&&body?.operation==='prepare')fields.push('invitation');
    if(!replacement&&body?.operation!=='review')fields.push('intentHash');
    if(!body||Object.keys(body).sort().join(',')!==fields.sort().join(',')||body.confirmed!==true||!operations.includes(body.operation)||!hex(body.bundleHash)||!hex(body.reviewHash)||typeof body.passphrase!=='string'||body.passphrase.length<12||Buffer.byteLength(body.passphrase)>1024||replacement&&(!hex(body.shop)||typeof body.workspaceId!=='string'||!body.workspaceId||body.workspaceId.length>256)||!replacement&&body.operation!=='review'&&!hex(body.intentHash))return res.status(400).json({type:'error',code:'confirmation_required'});
    if(replacement&&body.operation==='prepare'){const invitation=body.invitation;if(!invitation||Object.keys(invitation).sort().join(',')!=='commandId,secret,workspaceId'||!uuid(invitation.commandId)||invitation.workspaceId!==body.workspaceId||typeof invitation.secret!=='string'||!/^pospair_[a-f0-9]{64}$/.test(invitation.secret))return res.status(400).json({type:'error',code:'confirmation_required'});}
    input={...body};if(replacement&&body.operation==='inspect'||!replacement&&['review','check'].includes(body.operation))delete input.confirmed;
   }else if(action==='reconcileConnectorRecovery'){
    const body=req.body;if(!body||Object.keys(body).sort().join(',')!=='bundleHash,confirmed,operation,passphrase'||body.confirmed!==true||!['prepare','check','compare'].includes(body.operation)||typeof body.bundleHash!=='string'||!/^[a-f0-9]{64}$/.test(body.bundleHash)||typeof body.passphrase!=='string'||body.passphrase.length<12||Buffer.byteLength(body.passphrase)>1024)return res.status(400).json({type:'error',code:'confirmation_required'});input={bundleHash:body.bundleHash,passphrase:body.passphrase,operation:body.operation};
   }else if(action==='checkPendingConnectorRecovery'){
    const body=req.body,hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
    if(!body||Object.keys(body).sort().join(',')!=='bundleHash,confirmed,id,passphrase,shop'||body.confirmed!==true||!hex(body.bundleHash)||!hex(body.shop)||!hex(body.id)||typeof body.passphrase!=='string'||body.passphrase.length<12||Buffer.byteLength(body.passphrase)>1024)return res.status(400).json({type:'error',code:'confirmation_required'});
    input={bundleHash:body.bundleHash,shop:body.shop,id:body.id,passphrase:body.passphrase};
   }else if(action==='compareConnectorRecovery'){
    const body=req.body;if(!body||Object.keys(body).sort().join(',')!=='bundleHash,confirmed,passphrase'||body.confirmed!==true||typeof body.bundleHash!=='string'||!/^[a-f0-9]{64}$/.test(body.bundleHash)||typeof body.passphrase!=='string'||body.passphrase.length<12||Buffer.byteLength(body.passphrase)>1024)return res.status(400).json({type:'error',code:'confirmation_required'});input={bundleHash:body.bundleHash,passphrase:body.passphrase};
   }else if(action==='prepareConnectorRecovery'){
    const body=req.body,hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v),uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
    if(!body||Object.keys(body).sort().join(',')!=='bundleHash,commandId,confirmed,passphrase,reviewHash'||body.confirmed!==true||!hex(body.bundleHash)||!hex(body.reviewHash)||!uuid(body.commandId)||typeof body.passphrase!=='string'||body.passphrase.length<12||Buffer.byteLength(body.passphrase)>1024)return res.status(400).json({type:'error',code:'confirmation_required'});
    input={bundleHash:body.bundleHash,commandId:body.commandId,confirmed:true,passphrase:body.passphrase,reviewHash:body.reviewHash};
   }else if(action==='resumeSourceRetention'){
    const body=req.body,hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
    if(!body||Object.keys(body).sort().join(',')!=='archiveHash,confirmed,ids,passphrase'||body.confirmed!==true||!hex(body.archiveHash)||!Array.isArray(body.ids)||!body.ids.length||body.ids.length>20||!body.ids.every(hex)||new Set(body.ids).size!==body.ids.length||typeof body.passphrase!=='string'||body.passphrase.length<12||Buffer.byteLength(body.passphrase)>1024)return res.status(400).json({type:'error',code:'confirmation_required'});
    input={passphrase:body.passphrase,archiveHash:body.archiveHash,ids:body.ids};
   }else if(action==='applySourceRetention'){
    const body=req.body,hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
    if(!body||Object.keys(body).sort().join(',')!=='archiveHash,confirmed,passphrase,reviewHash'||body.confirmed!==true||!hex(body.archiveHash)||!hex(body.reviewHash)||typeof body.passphrase!=='string'||body.passphrase.length<12||Buffer.byteLength(body.passphrase)>1024)return res.status(400).json({type:'error',code:'confirmation_required'});
    input={passphrase:body.passphrase,archiveHash:body.archiveHash,reviewHash:body.reviewHash};
   }else if(['exportConnectorBackup','checkConnectorBackup','reviewConnectorRecovery','exportSourceEvidence','checkSourceEvidence','reviewSourceRetention'].includes(action)){
    const body=req.body;if(!body||Object.keys(body).sort().join(',')!=='confirmed,passphrase'||body.confirmed!==true||typeof body.passphrase!=='string'||body.passphrase.length<12||Buffer.byteLength(body.passphrase)>1024)return res.status(400).json({type:'error',code:'confirmation_required'});
    input={passphrase:body.passphrase};
   }else if(action==='readSource'){
    if(Object.keys(req.query).length)return res.status(400).json({type:'error',code:'invalid_query'});
    input={sourceId:{kind:req.params.kind,value:req.params.sourceId}};
   }else if(action==='queueSource'){
    const body=req.body;
    if(!body||Object.keys(body).sort().join(',')!=='confirmed,expectedRevision,sourceId'||body.confirmed!==true||!body.sourceId||Object.keys(body.sourceId).sort().join(',')!=='kind,value'||typeof body.expectedRevision!=='string'||! /^[a-f0-9]{64}$/.test(body.expectedRevision))return res.status(400).json({type:'error',code:'confirmation_required'});
    input={sourceId:body.sourceId,expectedRevision:body.expectedRevision};
   }else if(['changeSourceConsent','changeCaptureConsent'].includes(action)){
    const body=req.body,uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
    if(!body||Object.keys(body).sort().join(',')!=='commandId,confirmed,connectionId,enabled,expectedRevision'||body.confirmed!==true||typeof body.enabled!=='boolean'||!uuid(body.commandId)||(body.expectedRevision!==null&&!uuid(body.expectedRevision))||typeof body.connectionId!=='string'||! /^[a-f0-9]{64}$/.test(body.connectionId))return res.status(400).json({type:'error',code:'confirmation_required'});
    input={commandId:body.commandId,connectionId:body.connectionId,enabled:body.enabled,expectedRevision:body.expectedRevision};
   }else if(action==='deliverSource'){
    if(!req.body||Object.keys(req.body).sort().join(',')!=='confirmed,id'||req.body.confirmed!==true||typeof req.body.id!=='string'||! /^[a-f0-9]{64}$/.test(req.body.id))return res.status(400).json({type:'error',code:'confirmation_required'});
    input=req.body.id;
   }else if(action==='prepare'){
    if(!req.body||Object.keys(req.body).sort().join(',')!=='confirmed,invitation'||req.body.confirmed!==true) return res.status(400).json({type:'error',code:'confirmation_required'});
    input=req.body.invitation;
   }else if(action==='retire'){
    if(!req.body||Object.keys(req.body).sort().join(',')!=='commandId,confirmed'||req.body.confirmed!==true||typeof req.body.commandId!=='string'||! /^[a-f0-9-]{36}$/.test(req.body.commandId))return res.status(400).json({type:'error',code:'confirmation_required'});
    input=req.body.commandId;
   }else if(!['inspect','sourceQueue','sourceCapacity','sourceConsent','captureConsent'].includes(action)&&(!req.body||Object.keys(req.body).join(',')!=='confirmed'||req.body.confirmed!==true))return res.status(400).json({type:'error',code:'confirmation_required'});
   const refresh=()=>new Promise((resolve,reject)=>{
    if(res.destroyed||res.headersSent)return reject(Object.assign(new Error('Request ended'),{status:403}));
    const denied=()=>done(Object.assign(new Error('Authentication ended'),{status:403}));
    const done=error=>{res.off('finish',denied);res.off('close',denied);error?reject(error):resolve();};
    res.once('finish',denied);res.once('close',denied);
    Promise.resolve().then(()=>protect(req,res,done)).catch(done);
   });
   const result=await runtime.invoke(req,action,input,refresh);res.json({type:'success',data:result});
  }catch(error){if(res.headersSent)return;const status=[400,403,404,409].includes(error.status)?error.status:503;res.status(status).json({type:'error',code:status===403?'access_denied':status===409?'source_review_changed':status===404?'source_not_found':status===400?'invalid_source':'pairing_unavailable'});}
 }
 router.get('/sources/:kind/:sourceId',(req,res)=>run(req,res,'readSource'));
 router.get('/capture-consent',(req,res)=>run(req,res,'captureConsent'));
 router.post('/capture-consent',(req,res)=>run(req,res,'changeCaptureConsent'));
 router.get('/source-consent',(req,res)=>run(req,res,'sourceConsent'));
 router.post('/source-consent',(req,res)=>run(req,res,'changeSourceConsent'));
 router.post('/source-retention/resume',(req,res)=>run(req,res,'resumeSourceRetention'));
 router.post('/source-retention/review',(req,res)=>run(req,res,'reviewSourceRetention'));
 router.post('/source-retention/apply',(req,res)=>run(req,res,'applySourceRetention'));
 router.post('/connector-recovery/owner',(req,res)=>run(req,res,'openRecoveryOwner'));
 router.post('/connector-recovery/compare',(req,res)=>run(req,res,'compareConnectorRecovery'));
 router.post('/connector-recovery/check-pending',(req,res)=>run(req,res,'checkPendingConnectorRecovery'));
 router.post('/connector-recovery/reconcile',(req,res)=>run(req,res,'reconcileConnectorRecovery'));
 router.post('/connector-recovery/replacement',(req,res)=>run(req,res,'replacementConnectorRecovery'));
 router.post('/connector-recovery/activation',(req,res)=>run(req,res,'activationConnectorRecovery'));
 router.post('/connector-recovery/coverage',(req,res)=>run(req,res,'coverageConnectorRecovery'));
 router.post('/connector-recovery/approval',(req,res)=>run(req,res,'approvalConnectorRecovery'));
 router.post('/connector-recovery/review',(req,res)=>run(req,res,'reviewConnectorRecovery'));
 router.post('/connector-recovery/prepare',(req,res)=>run(req,res,'prepareConnectorRecovery'));
 router.post('/connector-backup/confirm-scope',(req,res)=>run(req,res,'confirmBackupScope'));
 router.post('/connector-backup/check',(req,res)=>run(req,res,'checkConnectorBackup'));
 router.post('/connector-backup/export',(req,res)=>run(req,res,'exportConnectorBackup'));
 router.post('/source-evidence/check',(req,res)=>run(req,res,'checkSourceEvidence'));
 router.post('/source-evidence/export',(req,res)=>run(req,res,'exportSourceEvidence'));
 router.get('/source-capacity',(req,res)=>run(req,res,'sourceCapacity'));
 router.get('/source-queue',(req,res)=>run(req,res,'sourceQueue'));
 router.post('/sources/queue',(req,res)=>run(req,res,'queueSource'));
 router.post('/source-queue/deliver',(req,res)=>run(req,res,'deliverSource'));
 router.get('/',(req,res)=>run(req,res,'inspect'));
 for(const action of ['prepare','submit','check','retire'])router.post('/'+action,(req,res)=>run(req,res,action));
 return router;
}
module.exports={createRouter};
