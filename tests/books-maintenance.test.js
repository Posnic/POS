const test=require('node:test');
const assert=require('node:assert/strict');
const {create}=require('../src/books-maintenance');
const {guardedSetup}=require('../api/src/services/books-authority-preparation');
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
test('restore cannot enter between preparation inventory and identity creation',async()=>{
 const gate=create(),entered=deferred(),finish=deferred();let created=0,restored=0;
 const setup=guardedSetup({
  client:()=>({db:()=>({admin:()=>({listDatabases:async()=>{entered.resolve();await finish.promise;return {databases:[]};}})})}),
  setup:{inspect:()=>({state:'unprepared'}),prepare:()=>{created++;return {state:'prepared'};}},
  runExclusive:operation=>gate.prepare(operation)
 });
 const pending=setup.prepare();await entered.promise;
 await assert.rejects(gate.restore(()=>restored++),/setup or a restore is in progress/);
 await assert.rejects(setup.prepare(),{code:'books_authority_unavailable'});
 assert.equal(created,0);assert.equal(restored,0);
 finish.resolve();await pending;assert.equal(created,1);
 assert.equal(gate.read(()=>42),42);
 await gate.restore(()=>restored++);assert.equal(restored,1);
 assert.throws(()=>gate.read(()=>42),{code:'books_authority_unavailable'});
});
test('restore holds preparation while running and after partial failure, but allows restore retry',async()=>{
 const gate=create(),entered=deferred(),finish=deferred();let creates=0;
 const pending=gate.restore(async()=>{entered.resolve();await finish.promise;throw Error('partial restore');});
 await entered.promise;
 await assert.rejects(gate.prepare(()=>creates++),{code:'books_authority_unavailable'});
 assert.throws(()=>gate.read(()=>42),{code:'books_authority_unavailable'});
 await assert.rejects(gate.restore(()=>{}),/in progress/);
 finish.resolve();await assert.rejects(pending,/partial restore/);
 await assert.rejects(gate.prepare(()=>creates++),{code:'books_authority_unavailable'});
 assert.equal(creates,0);
 assert.equal(await gate.restore(()=> 'retried'),'retried');
 assert.throws(()=>gate.read(()=>42),{code:'books_authority_unavailable'});
 assert.equal(create().read(()=>42),42);
});
test('failed preparation releases exclusion without invalidating an existing identity',async()=>{
 const gate=create();await assert.rejects(gate.prepare(()=>{throw Error('inventory denied');}),/inventory denied/);
 assert.equal(await gate.prepare(()=>42),42);
 assert.equal(await gate.restore(()=> 'restored'),'restored');
});
