 'use strict';
// Trusted server requests only, freshly authenticated by the normal middleware.
// Never accept these contexts or grants from a renderer or JSON request body.
const {scoped}=require('./books-receipt-context');
function fail(){throw Object.assign(new Error('Owner access required for every included shop'),{code:'books_backup_owner_required',status:403});}
const hex=value=>typeof value==='string'&&/^[a-f0-9]{24}$/.test(value);
function objectId(value){if(value?._bsontype!=='ObjectId'||typeof value.toHexString!=='function')fail();const id=value.toHexString();if(!hex(id))fail();return id;}
function authorize(requests,scopes){
 if(!Array.isArray(requests)||!requests.length||requests.length>1000||!Array.isArray(scopes)||!scopes.length||scopes.length>1000)fail();
 const owners=requests.map(req=>{
  const {user,tenant}=scoped(req);
  if(tenant.validated!==true||user.api_token===true||req.isScopedApiToken===true||!['admin','super_admin'].includes(String(user.usertype||user.role||'').toLowerCase())||user.access?.sales?.read!==true||user.access?.branch?.write!==true||typeof req.db.databaseName!=='string'||!req.db.databaseName)fail();
  // Match branch ids using the same typed-id semantics as normal tenant access.
  return {databaseName:req.db.databaseName,licenseId:objectId(tenant.licenseId),actorId:objectId(user._id),branches:user.branch_access.map(row=>objectId(row?.branch_id))};
 });
 const seen=new Set(),grants=[];
 for(const scope of scopes){
  if(!scope||Object.keys(scope).sort().join(',')!=='branchId,databaseName,licenseId'||typeof scope.databaseName!=='string'||!scope.databaseName||!hex(scope.licenseId)||!hex(scope.branchId))fail();
  const key=JSON.stringify([scope.databaseName,scope.licenseId,scope.branchId]);if(seen.has(key))fail();seen.add(key);
  const owner=owners.find(row=>row.databaseName===scope.databaseName&&row.licenseId===scope.licenseId&&(!row.branches.length||row.branches.includes(scope.branchId)));if(!owner)fail();
  grants.push(Object.freeze({...scope,actorId:owner.actorId}));
 }
 return Object.freeze(grants);
}
async function describe(requests,scopes){
 authorize(requests,scopes);const {ObjectId}=require('mongodb'),{createHash}=require('node:crypto');const result=[];
 for(const scope of scopes){const req=requests.find(value=>value.db.databaseName===scope.databaseName&&value.tenantContext.licenseId.toHexString()===scope.licenseId);
  const row=await req.db.collection('branches').findOne({_id:new ObjectId(scope.branchId),license:{$in:[new ObjectId(scope.licenseId),scope.licenseId]}},{projection:{branch_name:1}});
  const name=typeof row?.branch_name==='string'&&row.branch_name.trim()&&row.branch_name.length<=256?row.branch_name.trim():null;
  result.push({shop:createHash('sha256').update(JSON.stringify([scope.databaseName,scope.licenseId,scope.branchId])).digest('hex'),branchName:name});
 }return result;
}
module.exports={authorize,describe};
