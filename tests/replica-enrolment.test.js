'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {isEmpty,verifyPolicy,verifyResume}=require('../src/replica-enrolment');
const collections=Object.keys(require('../api/src/sync/collections.json').synced);
const a='a'.repeat(24), b='b'.repeat(24);
const devicePolicy={version:1,revision:1,mode:'selected',deviceType:'connected_desktop',offline:[a],operating:[a],registers:[]};
test('only an unused profile qualifies for selective first download',async()=>{
  const db=occupied=>({collection:name=>({findOne:async()=>name===occupied?{_id:1}:null})});
  assert.equal(await isEmpty(db(null),collections),true);
  for(const name of [...collections,'_posnic_sync','purchases']) assert.equal(await isEmpty(db(name),collections),false,name);
});
test('gateway identity and approval must match exactly and existing profiles stay bound',()=>{
  const identity={devicePolicy,branchIds:[a]}, approved={devicePolicy};
  assert.equal(verifyPolicy({},{}),null);
  assert.equal(verifyPolicy(approved,identity),devicePolicy);
  const denied={code:'LOCAL_SHOP_CONFLICT'};
  for(const input of [{},{devicePolicy:null},{...identity,branchIds:[a,b]},{...identity,branchIds:[b]},
    {...identity,devicePolicy:{...devicePolicy,revision:2}}]) assert.throws(()=>verifyPolicy(approved,input),denied);
  assert.throws(()=>verifyPolicy({},identity),denied);
  verifyResume({deviceId:'first',devicePolicy},'first',devicePolicy);
  assert.throws(()=>verifyResume({deviceId:'other',devicePolicy},'first',devicePolicy),denied);
  assert.throws(()=>verifyResume({deviceId:'first'},'first',devicePolicy),denied);
});
