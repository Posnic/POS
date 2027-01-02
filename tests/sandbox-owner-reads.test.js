const test = require('node:test');
const assert = require('node:assert/strict');
const { ownerReads } = require('../scripts/sandbox/seed');

test('develop owner reads are temporary, membership-bound and never extend other grants', async () => {
  const when = new Date('2026-12-24T13:00:00Z');
  const ids = ['1','2','3'].map(x=>x.repeat(24));
  const rows = ids.map(id=>({id,currency:'INR',timezone:'Asia/Kolkata'}));
  const admin = {_id: 'test',branch_access:ids.map(branch_id=>({branch_id}))};
  const access = {active: Boolean, capabilities:()=>['stock.read','overview.read'],branchInfo:b=>b};
  let saved=[];
  const db = {
    databaseName:'PosnicDevelop',
    collection(name){
      if(name==='users')return {findOne:q=>q.usertype==='super_admin' && q.email && q.license ? admin:null};
      if(name==='branches')return {find:q=>{assert.deepEqual(q._id.$in.map(String),ids);return {toArray:()=>rows}}};
      assert.equal(name,'owner_grants');
      return {findOne:()=>saved[0],insertMany:docs=>{saved.push(...docs)}};
    }
  };
  const seed = (date=when)=>ownerReads(db,access,String,date);
  db.databaseName='Other';
  assert.equal(await seed(),0);
  db.databaseName='PosnicDevelop';
  assert.equal(await seed(new Date('2026-12-25T12:00:00Z')),0);
  const last=admin.branch_access.pop();
  assert.equal(await seed(),0);
  admin.branch_access.push(last);
  rows[1].currency='USD';
  assert.equal(await seed(),0);
  rows[1].currency='INR';
  assert.equal(await seed(),3);
  assert.equal(await seed(),0);
  assert.deepEqual(saved.map(g=>g.branchId),ids);
  for (const g of saved) {
    assert.deepEqual(g.actions,['summary','stock']);
    assert.equal(g.expiresAt.toISOString(),'2026-12-25T12:00:00.000Z');
    assert.equal(g.userId,admin._id);
  }
});
