'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const gateFor = require('../src/retirement-gate');

test('desktop and LAN admissions, verified copy, retained data and restart', async t => {
  const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'posnic-gate-'));
  const identity=path.join(dir,'identity');
  const tenantDb='posnic_t_training';
  const values={POSNIC_MANAGED_PROFILE:identity,POSNIC_RETIREMENT_DB:tenantDb,POSNIC_RETIRE_LOCK_DB:tenantDb};
  const prior=Object.fromEntries(Object.keys(values).map(k=>[k,process.env[k]]));
  t.after(()=>{
    for(const [k,v] of Object.entries(prior))if(v===undefined)delete process.env[k];else process.env[k]=v;
    for(const name of ['identity','retired-v1.lock'])fs.rmSync(path.join(dir,name),{force:true});
    fs.rmdirSync(dir);
  });
  const msg={id:randomUUID(),revision:2,deviceId:'training',expiresAt:Date.now()+60000};
  fs.writeFileSync(identity,JSON.stringify({managed:true,tenantDb,deviceId:msg.deviceId,devicePolicy:{mode:'selected',revision:2}}));
  Object.assign(process.env,values);
  let gate=gateFor(dir),dirty,copy={success:true},current=true;
  const ready={initialSyncComplete:true,replicaReady:{deviceId:msg.deviceId,revision:msg.revision}};
  let status=ready;
  const command=(phase,overrides)=>gate.command({...msg,phase,...overrides},()=>current,async()=>copy,
    {collection:name=>({
      aggregate:()=>({toArray:async()=>{
        if (dirty===name) throw new Error('Stock check timed out');
        return [];
      }}),
      findOne:async query=>query._id==='__status'?status:dirty===name?{}:null
    })});
  let finish,started;
  const saleStarted=new Promise(resolve=>{started=resolve;});
  const server=http.createServer((req,res)=>{
    if(!gate.admit(req,res))return;
    if(req.url==='/sale'){finish=()=>res.end();started();}else res.end();
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const post=async route=>(await fetch('http://127.0.0.1:'+server.address().port+route,{method:'POST'})).status;
  const sale=post('/sale');
  await saleStarted;
  assert.equal(await command('hold'),'busy');
  finish();
  assert.equal(await sale,200);
  assert.equal(await command('hold',{expiresAt:1}),'blocked');
  assert.equal(await command('inspect'),'blocked');
  assert.equal(await command('inspect',{expiresAt:1}),'expired');
  assert.equal(await post('/desktop'),200);
  assert.equal(await command('hold',{revision:3}),'blocked');
  for(dirty of ['sync_outbox','cashregister','_posnic_sync','_local_parked_stock']){
    assert.equal(await command('hold'),'held');
    assert.equal(await post('/desktop'),423);
    assert.equal(await command('backup'),'blocked');
    assert.equal(await post('/desktop'),200);
  }
  dirty=null;
  assert.equal(await command('hold'),'held');
  assert.equal(await command('backup'),'backup_failed');
  assert.equal(await post('/lan'),200);
  copy.verifiedAtCreation=true;
  for(const late of [{...ready,registerConflict:{incompatible:true}},
    {...ready,failureKind:'register_conflict'},null,{...ready,initialSyncComplete:false},
    {...ready,replicaReady:{deviceId:msg.deviceId,revision:3}},
    {...ready,replicaReady:{deviceId:'other',revision:2}}]){
    assert.equal(await command('hold'),'held');
    assert.equal(await command('backup'),'verified');
    status=late;
    assert.equal(await command('commit'),'blocked');
    assert.equal(fs.existsSync(path.join(dir,'retired-v1.lock')),false);
    assert.equal(await post('/lan'),200);
    assert.equal(await post('/desktop'),200);
    status=ready;
  }
  assert.equal(await command('hold'),'held');
  assert.equal(await command('backup'),'verified');
  dirty='sync_outbox';
  assert.equal(await command('commit'),'blocked');
  dirty=null;
  assert.equal(await command('hold'),'held');
  assert.equal(await command('backup'),'verified');
  assert.equal(await command('commit',{id:randomUUID()}),'blocked');
  // A short read must never acknowledge retirement. Keep admissions closed
  // until the next startup can verify the durable marker independently.
  const read=fs.readSync;
  const stub=t.mock.method(fs,'readSync',function(fd,buffer,offset,length,position){
    if (length===64 && position===0) return 0;
    return read.apply(this,arguments);
  });
  try { assert.equal(await command('commit'),'blocked'); }
  finally { stub.mock.restore(); }
  assert.equal(await post('/lan'),423);
  gate=gateFor(dir);
  assert.equal(await command('inspect',{expiresAt:1}),'locked');
  // A second instance started before the first committed must not overwrite
  // an existing marker or resume admissions after exclusive creation fails.
  const marker=path.join(dir,'retired-v1.lock');
  const committed=fs.readFileSync(marker);
  fs.unlinkSync(marker);
  gate=gateFor(dir);
  assert.equal(await command('hold'),'held');
  assert.equal(await command('backup'),'verified');
  fs.writeFileSync(marker,committed,{flag:'wx'});
  assert.equal(await command('commit'),'blocked');
  assert.deepEqual(fs.readFileSync(marker),committed);
  assert.equal(await post('/desktop'),423);
  // Reset the synthetic fixture for a successful first commit.
  fs.unlinkSync(path.join(dir,'retired-v1.lock'));
  gate=gateFor(dir);
  assert.equal(await command('hold'),'held');
  assert.equal(await command('backup'),'verified');
  assert.equal(await command('commit'),'locked');
  assert.equal(await post('/lan'),423);
  gate=gateFor(dir);
  assert.equal(await command('inspect',{expiresAt:1}),'locked');
  assert.equal(await command('inspect',{expiresAt:1,id:randomUUID()}),'blocked');
  assert.equal(await command('inspect',{expiresAt:1,revision:3}),'blocked');
  assert.equal(await command('hold'),'locked');
  assert.equal(await command('hold',{id:randomUUID()}),'blocked');
  delete process.env.POSNIC_RETIRE_LOCK_DB;
  assert.equal(await post('/desktop'),423);
  assert.ok(fs.existsSync(identity));
});

test('the desktop package includes the gate and disabled pilots cannot hold a till', async t => {
  assert.ok(require('../package.json').build.files.includes('src/retirement-gate.js'));
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'gate-disabled-'));
  const identity = path.join(dir, 'binding.json');
  const previous = process.env;
  process.env = { ...previous, POSNIC_MANAGED_PROFILE: identity, POSNIC_RETIREMENT_DB: 'training' };
  t.after(() => {
    process.env = previous;
    fs.unlinkSync(identity);
    fs.rmdirSync(dir);
  });
  const msg = { id:randomUUID(), deviceId:'training', revision:1, phase:'hold', expiresAt:Date.now()+30000 };
  fs.writeFileSync(identity,JSON.stringify({managed:true,tenantDb:'training',deviceId:msg.deviceId,
    devicePolicy:{mode:'selected',revision:1}}));
  const gate=gateFor(dir);
  for(const scope of ['', 'different']){
    process.env.POSNIC_RETIRE_LOCK_DB=scope;
    assert.equal(await gate.command(msg,()=>true),'blocked');
  }
  delete process.env.POSNIC_RETIRE_LOCK_DB;
  assert.equal(gate.admit({method:'POST'},{}),true);
  assert.equal(fs.existsSync(path.join(dir,'retired-v1.lock')),false);
});
