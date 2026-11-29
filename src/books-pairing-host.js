'use strict';
const path=require('node:path'),{createHash}=require('node:crypto');
function create({directory,safeStorage,origin,fetch}){
 const url=new URL(origin);if(url.protocol!=='https:'||url.origin!==origin)throw Error('Exact pairing origin required');
 const identity=require('./books-pairing-identity').create({directory:path.join(directory,'books-pairing'),safeStorage});
 function sender(scope){
  const shop=createHash('sha256').update(JSON.stringify([scope.databaseName,scope.licenseId,scope.branchId])).digest('hex');
  return require('./books-pairing-sender').create({directory:path.join(directory,'books-pairing','shops',shop),safeStorage,identity,origin,licenseId:scope.licenseId,branchId:scope.branchId,fetch});
 }
 return Object.freeze({
  inspect(scope){const device=identity.inspect();return {origin,shop:{licenseId:scope.licenseId,branchId:scope.branchId},identity:device,request:device.state==='unprepared'?{status:'empty'}:sender(scope).inspect()};},
  prepare(scope,invitation){
   if(!invitation||Object.keys(invitation).sort().join(',')!=='commandId,issuer,secret,workspaceId'||invitation.issuer!==origin)throw Error('Pairing invitation origin mismatch');
   identity.prepare();return sender(scope).prepare({commandId:invitation.commandId,workspaceId:invitation.workspaceId,secret:invitation.secret});
  },
  submit:scope=>sender(scope).submit(),check:scope=>sender(scope).check(),retire:(scope,commandId)=>sender(scope).retire(commandId)
 });
}
module.exports={create};
