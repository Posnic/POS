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
  sourceQueue:scope=>queue(scope).list(),deliverSource:(scope,id)=>queue(scope).deliver(id),
  submit:scope=>sender(scope).submit(),check:scope=>sender(scope).check(),retire:(scope,commandId)=>sender(scope).retire(commandId)
 });
}
module.exports={create};
