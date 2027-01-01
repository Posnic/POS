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
  for(const name of [...collections,'_posnic_sync','sync_outbox','purchases']) assert.equal(await isEmpty(db(name),collections),false,name);
});
test('gateway identity and approval must match exactly and existing profiles stay bound',()=>{
  const identity={devicePolicy,branchIds:[a]}, approved={devicePolicy};
  assert.equal(verifyPolicy({},{}),null);
  assert.deepEqual(verifyPolicy(approved,identity),devicePolicy);
  const denied={code:'LOCAL_SHOP_CONFLICT'};
  for(const input of [{},{devicePolicy:null},{...identity,branchIds:[a,b]},{...identity,branchIds:[b]},
    {...identity,devicePolicy:{...devicePolicy,revision:2}}]) assert.throws(()=>verifyPolicy(approved,input),denied);
  assert.throws(()=>verifyPolicy({},identity),denied);
  verifyResume({deviceId:'first',devicePolicy},'first',devicePolicy);
  assert.throws(()=>verifyResume({deviceId:'other',devicePolicy},'first',devicePolicy),denied);
  assert.throws(()=>verifyResume({deviceId:'first'},'first',devicePolicy),denied);
});

test('the profile stores only validated branch and register assignments',()=>{
  const {profileBinding}=require('../src/replica-enrolment');
  const record={...devicePolicy,registers:[{branchId:a,ids:[b]}]};
  const saved=profileBinding('training','till-1',record);
  assert.deepEqual(saved,{tenantDb:'training',deviceId:'till-1',managed:true,devicePolicy:record});
  assert.notEqual(saved.devicePolicy.registers[0].ids,record.registers[0].ids);
  assert.deepEqual(profileBinding('training','legacy',null),{tenantDb:'training'});
  const denied={code:'LOCAL_SHOP_CONFLICT'};
  for(const bad of [{extra:'unexpected'},{operating:[a,a]},{operating:[a,'invalid']},
    {registers:[{branchId:a,ids:[b],extra:true}]},{registers:[{branchId:b,ids:[a]}]},
    {registers:[{branchId:a,ids:[b,b]}]},{registers:[...record.registers,...record.registers]},
    {registers:[{branchId:a,ids:['invalid']}]},{registers:Array(501).fill(null)}]){
    const policy={...record,...bad};
    assert.throws(()=>profileBinding('training','till-1',policy),denied);
    assert.throws(()=>verifyPolicy({devicePolicy:policy},{devicePolicy:policy,branchIds:[a]}),denied);
  }
  assert.throws(()=>profileBinding('bad/name','till-1',record),denied);
  assert.throws(()=>profileBinding('training','bad/name',record),denied);
});

test('startup keeps offline branch restrictions and sync requires a matching pair',t=>{
  const fs=require('node:fs'), path=require('node:path');
  const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'paired-restart-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const {managedAtStartup,profileBinding}=require('../src/replica-enrolment');
  const Manager=require('../src/sync-agent-manager');
  const manager=new Manager({app:{getPath:()=>dir}});
  const identity=path.join(dir,'cloud-shop-identity.json');
  const cloud=path.join(dir,'posnic-cloud.json');
  const managed=()=>managedAtStartup(identity,cloud);
  const write=(file,value)=>fs.writeFileSync(file,JSON.stringify(value));
  const legacy={gatewayUrl:'https://example.invalid',deviceId:'desktop-1',deviceToken:'synthetic'};
  const paired={...legacy,devicePolicy};
  assert.equal(managed(),false);
  write(cloud,legacy);
  assert.equal(managed(),false);
  assert.deepEqual(manager._loadConfig(),legacy);
  write(identity,{tenantDb:'shop'});
  assert.equal(managed(),false);
  assert.deepEqual(manager._loadConfig(),legacy);
  write(cloud,paired);
  assert.equal(managed(),true);
  assert.equal(manager._loadConfig(),null);
  fs.unlinkSync(identity);
  assert.equal(managed(),true);
  assert.equal(manager._loadConfig(),null);
  write(identity,profileBinding('shop',legacy.deviceId,devicePolicy));
  assert.deepEqual(manager._loadConfig(),paired);
  fs.unlinkSync(cloud);
  assert.equal(managed(),true);
  assert.equal(manager._loadConfig(),null);
  for(const changed of [legacy,{...paired,deviceId:'desktop-2'},
    {...paired,devicePolicy:{...devicePolicy,offline:[b],operating:[b]}}]){
    write(cloud,changed);
    assert.equal(managed(),true);
    assert.equal(manager._loadConfig(),null);
  }
  write(cloud,paired);
  fs.writeFileSync(identity,'{');
  assert.equal(managed(),true);
  assert.equal(manager._loadConfig(),null);
});

test('enrolment reads back a durable binding before releasing the sync agent',t=>{
  const fs=require('node:fs'), path=require('node:path');
  const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'profile-readback-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'cloud-shop-identity.json');
  const {persistBinding,profileBinding}=require('../src/replica-enrolment');
  const save=(id,policy=devicePolicy)=>persistBinding(fs,file,'training',id,policy);
  const denied={code:'LOCAL_SHOP_CONFLICT'};
  assert.throws(()=>save('desktop-1',{...devicePolicy,unknown:true}),denied);
  assert.deepEqual(fs.readdirSync(dir),[]);
  save('desktop-1');
  const original=fs.readFileSync(file,'utf8');
  assert.deepEqual(JSON.parse(original),profileBinding('training','desktop-1',devicePolicy));
  save('desktop-1');
  assert.throws(()=>save('desktop-2'),denied);
  assert.throws(()=>save('desktop-1',null),denied);
  assert.equal(fs.readFileSync(file,'utf8'),original);
  const large=2n**60n;
  const replaced={...fs,
    fstatSync:(fd,options)=>{
      const stat=fs.fstatSync(fd,options);
      assert.equal(typeof stat.ino,'bigint');
      stat.ino=large;
      return stat;
    },
    lstatSync:(name,options)=>{
      const stat=fs.lstatSync(name,options);
      assert.equal(typeof stat.ino,'bigint');
      stat.ino=large+1n;
      return stat;
    }};
  assert.throws(()=>persistBinding(replaced,file,'training','desktop-1',devicePolicy),denied);
  assert.equal(fs.readFileSync(file,'utf8'),original);
  fs.writeFileSync(file,' '.repeat(65537));
  assert.throws(()=>save('desktop-1'),denied);
  assert.equal(fs.readFileSync(file).length,65537);
  const interrupted=path.join(dir,'partial.json');
  const broken={...fs,writeFileSync:fd=>{
    fs.writeFileSync(fd,JSON.stringify({tenantDb:'training'}));
  }};
  assert.throws(()=>persistBinding(broken,interrupted,'training','desktop-1',devicePolicy),denied);
});

test('a modified first write is rejected even when the JSON parses to the same assignment',t=>{
  const fs=require('node:fs'),path=require('node:path');
  const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'binding-bytes-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const {persistBinding}=require('../src/replica-enrolment');
  const file=path.join(dir,'identity.json');
  const denied={code:'LOCAL_SHOP_CONFLICT'};
  for(const tenant of ['','not a name','a'.repeat(101),'invalid\\name']){
    assert.throws(()=>persistBinding(fs,file,tenant,'desktop-1',null),denied);
    assert.equal(fs.existsSync(file),false);
  }
  const modified={...fs,writeFileSync:(fd,data)=>fs.writeFileSync(fd,data.toString()+' ')};
  assert.throws(()=>persistBinding(modified,file,'training','desktop-1',devicePolicy),denied);
  // Existing profiles may have been formatted by an earlier version.
  const prior=fs.readFileSync(file);
  persistBinding(fs,file,'training','desktop-1',devicePolicy);
  assert.deepEqual(fs.readFileSync(file),prior);
});

test('server profiles are explicit and cannot turn a single branch into a business replica',()=>{
  const branch={...devicePolicy,deviceType:'branch_server'};
  const both={...branch,offline:[a,b],operating:[a,b]};
  const business={...both,deviceType:'business_server'};
  const verify=(p,identity=p)=>verifyPolicy({devicePolicy:p},{devicePolicy:identity,branchIds:identity.offline});
  assert.deepEqual(verify(branch),branch);
  assert.deepEqual(verify(business),business);
  const denied={code:'LOCAL_SHOP_CONFLICT'};
  assert.throws(()=>verify(both),denied);
  assert.throws(()=>verify(branch,devicePolicy),denied);
  assert.throws(()=>verify({...business,offline:[a]}),denied);
  assert.throws(()=>verify({...branch,deviceType:'lan_terminal'}),denied);
});
