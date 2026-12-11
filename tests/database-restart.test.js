const test = require('node:test');
const assert = require('node:assert/strict');
const restartFactory = require('../src/database-restart');
function setup(start, overrides = {}) {
  const states = [], errors = [], delays = [];
  const restart = restartFactory({start, stopping:()=>false,status:s=>states.push(s),failed:e=>errors.push(e),wait:async ms=>delays.push(ms),now:()=>1000,...overrides});
  return {restart,states,errors,delays};
}
test('recovery retries transient failures with bounded backoff and confirms success',async()=>{
  let count=0; const h=setup(async()=>{if(++count<3)throw Error('temporary');});
  await h.restart(); assert.equal(count,3); assert.deepEqual(h.delays,[1000,5000,15000]); assert.deepEqual(h.states,['recovering','ready']);
});
test('repeated crashes share a budget, rather than creating an infinite restart loop',async()=>{
  let count=0; const h=setup(async()=>{count++;});
  for(let i=0;i<4;i++)await h.restart();
  assert.equal(count,3);assert.equal(h.errors.length,1);assert.equal(h.states.at(-1),'failed');
});
test('full disk and foreign database stop automatic recovery without repair',async()=>{
  for(const code of ['MONGODB_DISK_FULL','MONGODB_PROFILE_MISMATCH']){
    let count=0;const h=setup(async()=>{count++;throw Object.assign(Error(code),{code});});
    await h.restart();assert.equal(count,1);assert.equal(h.errors[0].code,code);
  }
});
test('concurrent exit notifications share a single recovery',async()=>{
  let count=0,release;const h=setup(async()=>{count++;await new Promise(r=>release=r);});
  const a=h.restart(),b=h.restart();assert.equal(a,b);await Promise.resolve();release();await a;assert.equal(count,1);
});
test('quitting during backoff cannot start another database',async()=>{
  let stopping=false,count=0;const h=setup(async()=>count++,{stopping:()=>stopping,wait:async()=>{stopping=true;}});
  await h.restart();assert.equal(count,0);assert.equal(h.errors.length,0);
});

 test('resolved local port changes preserve credentials and do not rewrite remote targets',()=>{
  const {buildUri}=require('../src/credentials-store');const old=process.env.POSNIC_RESOLVED_MONGO_PORT;
  try {
    process.env.POSNIC_RESOLVED_MONGO_PORT='47880';
    const local=new URL(buildUri({username:'owner',password:'test-only'},'mongodb://localhost:47000/Shop?authSource=admin'));
    assert.equal(local.port,'47880');assert.equal(local.pathname,'/Shop');assert.equal(local.searchParams.get('authSource'),'admin');
    assert.equal(new URL(buildUri({username:'owner',password:'test-only'},'mongodb://example.test:27017/Shop')).port,'27017');
  } finally {if(old===undefined)delete process.env.POSNIC_RESOLVED_MONGO_PORT;else process.env.POSNIC_RESOLVED_MONGO_PORT=old;}
 });
