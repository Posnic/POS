 'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{ObjectId}=require('mongodb');
const {authorize}=require('../api/src/services/books-backup-owners');
function request(databaseName,licenseId,branchIds,role='admin'){
 const license=new ObjectId(licenseId),branch=new ObjectId(branchIds[0]||'b'.repeat(24));
 return {db:{databaseName},tenantContext:{validated:true,licenseId:license,branchId:branch},user:{_id:new ObjectId(),license,usertype:role,branch_access:branchIds.map(id=>({branch_id:new ObjectId(id)})),access:{sales:{read:true},branch:{write:true}}}};
}
test('installation backup requires fresh owner coverage for every exact shop and branch',()=>{
 const a={databaseName:'shop-a',licenseId:'a'.repeat(24),branchId:'b'.repeat(24)},b={databaseName:'shop-b',licenseId:'c'.repeat(24),branchId:'d'.repeat(24)};
 const first=request(a.databaseName,a.licenseId,[a.branchId]),second=request(b.databaseName,b.licenseId,[b.branchId],'super_admin');
 const grants=authorize([first,second],[a,b]);assert.equal(grants.length,2);assert.equal(grants[0].actorId,first.user._id.toHexString());assert.equal(Object.isFrozen(grants),true);assert.equal(Object.isFrozen(grants[0]),true);
 assert.throws(()=>authorize([first],[a,b]));assert.throws(()=>authorize([first],[{...a,databaseName:'shop-b'}]));assert.throws(()=>authorize([first],[{...a,branchId:'e'.repeat(24)}]));assert.throws(()=>authorize([first],[a,a]));
 for(const mutate of [r=>r.user.usertype='cashier',r=>r.user.api_token=true,r=>r.isScopedApiToken=true,r=>r.tenantContext.validated=false,r=>r.user.access.sales.read=false,r=>r.user.access.branch.write=false,r=>r.user.license=new ObjectId(),r=>r.user.branch_access=undefined]){
  const denied=request(a.databaseName,a.licenseId,[a.branchId]);mutate(denied);assert.throws(()=>authorize([denied],[a]),e=>e.status===403);
 }
 const allBranches=request(a.databaseName,a.licenseId,[]);assert.equal(authorize([allBranches],[a,{...a,branchId:'e'.repeat(24)}]).length,2);
 const legacy=request(a.databaseName,a.licenseId,[a.branchId]);delete legacy.user.usertype;legacy.user.role='admin';assert.equal(authorize([legacy],[a]).length,1);
 // A previously issued in-memory grant never substitutes for current authority.
 first.user.access.branch.write=false;assert.throws(()=>authorize([first,second],[a,b]));assert.throws(()=>authorize(grants,[a,b]));
 assert.throws(()=>authorize([],[]));assert.throws(()=>authorize([second],[{...b,extra:true}]));
});
