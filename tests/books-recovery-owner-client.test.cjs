 'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto'),{create}=require('../src/books-recovery-owner-client');
const origin='https://books.example.invalid',commandId=crypto.randomUUID(),workspaceId='workspace',connectionId=crypto.createHash('sha256').update(JSON.stringify([workspaceId,commandId])).digest('hex'),binding={workspaceId,commandId,connectionId};
test('owner client pins service routes, session transport and bounded JSON results',async()=>{
 let calls=0,response={version:'posnic.books-recovery-inventory/1',state:'retired_inventory',connection:{id:connectionId,workspaceId}},mode='ok';
 const client=create({origin,fetch:async(url,options)=>{calls++;assert.equal(url,origin+'/v1/workspaces/workspace/pos-pairing/recovery-inventory/'+commandId);assert.equal(options.credentials,'include');assert.equal(options.redirect,'error');assert.equal(options.method,'GET');assert.equal(options.body,undefined);assert.equal(options.headers.cookie,undefined);if(mode==='denied')return new Response('{}',{status:403});if(mode==='large')return new Response('x'.repeat(2*1024*1024+1),{headers:{'content-type':'application/json'}});if(mode==='html')return new Response('<html>',{headers:{'content-type':'text/html'}});return Response.json(response);}});
 assert.deepEqual(await client.readInventory(binding),response);await assert.rejects(client.readInventory({...binding,workspaceId:'other'}));assert.equal(calls,1);
 for(const next of ['denied','large','html']){mode=next;await assert.rejects(client.readInventory(binding));}mode='ok';response={...response,connection:{id:'f'.repeat(64),workspaceId}};await assert.rejects(client.readInventory(binding));assert.throws(()=>create({origin:'http://books.example.invalid',fetch:()=>{}}));
});

test('atomic owner review keeps workspace and input bound to the native session',async()=>{
 const connections=[{commandId,receiptCount:1,receiptDigest:'a'.repeat(64),branchReviewHash:'b'.repeat(64)}];let mode='ok';
 const review={version:'posnic.books-recovery-review/1',state:'reviewed_held',workspaceId,connections:[{...connections[0],connectionId}]},result={...review,reviewHash:crypto.createHash('sha256').update(JSON.stringify(review)).digest('hex')};
 const client=create({origin,fetch:async(url,options)=>{assert.equal(url,origin+'/v1/workspaces/workspace/pos-pairing/recovery-review');assert.equal(options.method,'POST');assert.equal(options.credentials,'include');assert.deepEqual(JSON.parse(options.body),{connections});if(mode==='denied')return new Response('{}',{status:403});return Response.json(mode==='corrupt'?{...result,reviewHash:'0'.repeat(64)}:result);}});
 assert.deepEqual(await client.readReview(workspaceId,connections),result);mode='corrupt';await assert.rejects(client.readReview(workspaceId,connections));mode='denied';await assert.rejects(client.readReview(workspaceId,connections));await assert.rejects(client.readReview(workspaceId,[{...connections[0],receiptCount:-1}]));
});
