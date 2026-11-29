'use strict';
const path=require('node:path'),{createHash}=require('node:crypto');
function create({directory,safeStorage,origin,fetch}){
 const url=new URL(origin);if(url.protocol!=='https:'||url.origin!==origin)throw Error('Exact pairing origin required');
 const identity=require('./books-pairing-identity').create({directory:path.join(directory,'books-pairing'),safeStorage});
 function shopDirectory(scope){
  const shop=createHash('sha256').update(JSON.stringify([scope.databaseName,scope.licenseId,scope.branchId])).digest('hex');
  return path.join(directory,'books-pairing','shops',shop);
 }
 function sender(scope){
  return require('./books-pairing-sender').create({directory:shopDirectory(scope),safeStorage,identity,origin,licenseId:scope.licenseId,branchId:scope.branchId,fetch});
 }
 function queue(scope){return require('./books-source-queue').create({directory:path.join(shopDirectory(scope),'sources'),safeStorage,identity,origin,licenseId:scope.licenseId,branchId:scope.branchId,fetch});}
 function consent(scope){return require('./books-source-consent').create({directory:shopDirectory(scope),safeStorage,scope});}
 return Object.freeze({
  inspect(scope){const device=identity.inspect();return {origin,shop:{licenseId:scope.licenseId,branchId:scope.branchId},identity:device,request:device.state==='unprepared'?{status:'empty'}:sender(scope).inspect()};},
  prepare(scope,invitation){
   if(!invitation||Object.keys(invitation).sort().join(',')!=='commandId,issuer,secret,workspaceId'||invitation.issuer!==origin)throw Error('Pairing invitation origin mismatch');
   identity.prepare();return sender(scope).prepare({commandId:invitation.commandId,workspaceId:invitation.workspaceId,secret:invitation.secret});
  },
  async queueSource(scope,record){
   const connection=await sender(scope).check();
   if(connection.status!=='approved')throw Error('Books connection is not active');
   return queue(scope).enqueue({connectionId:connection.connectionId,workspaceId:connection.workspaceId,record});
  },
  sourceConsent:scope=>consent(scope).current(),
  async changeSourceConsent(scope,input){
   if(input?.enabled===true){const approval=await sender(scope).check();if(approval.status!=='approved'||approval.connectionId!==input.connectionId)throw Error('Approved Books connection required');}
   return consent(scope).apply(input);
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
  sourceQueue:scope=>queue(scope).list(),deliverSource:(scope,id)=>queue(scope).deliver(id),
  submit:scope=>sender(scope).submit(),check:scope=>sender(scope).check(),retire:(scope,commandId)=>sender(scope).retire(commandId)
 });
}
module.exports={create};
