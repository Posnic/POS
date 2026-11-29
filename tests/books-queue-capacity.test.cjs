'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),{limits,admit,snapshot}=require('../src/books-queue-capacity');
test('exact byte admission reserves receipt space and never blocks receipts solely on original count',()=>{
 const base={originals:999,pending:2,storedBytes:limits.bytes-3*limits.receiptBytes-100};
 admit(base,100);assert.throws(()=>admit(base,101),e=>e.code==='books_source_queue_capacity'&&e.reason==='storage');
 assert.throws(()=>admit({...base,originals:1000},1),e=>e.reason==='original_count');
 admit({originals:1000,pending:1,storedBytes:limits.bytes-100},100,true);
 assert.throws(()=>admit({originals:1,pending:1,storedBytes:limits.bytes-99},100,true),e=>e.reason==='storage');
 assert.throws(()=>admit({originals:0,pending:0,storedBytes:0},limits.receiptBytes+1,true),e=>e.reason==='record_size');
});
test('queue accounts for actual encryption expansion, retains duplicate originals and releases reservations after receipts',async()=>{
 assert.match(path.basename(os.tmpdir()),/^books-owned-check-/);const directory=fs.mkdtempSync(path.join(os.tmpdir(),'queue-size-'));
 const safeStorage={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.concat([Buffer.alloc(16384),Buffer.from(s)]),decryptString:b=>b.subarray(16384).toString()};
 const hash=s=>crypto.createHash('sha256').update(s).digest('hex'),identity={signSource:payload=>({payload:Object.fromEntries(Object.entries(payload).sort(([a],[b])=>a.localeCompare(b))),signature:'fixture'})};
 const queue=require('../src/books-source-queue').create({directory,safeStorage,identity,origin:'https://example.invalid',licenseId:'a'.repeat(24),branchId:'b'.repeat(24),fetch:async(url,options)=>{
  const p=JSON.parse(options.body).payload,r=p.record;return new Response(JSON.stringify({commandId:p.commandId,connectionId:p.connectionId,workspaceId:p.workspaceId,revision:r.revision,sourceKey:hash(JSON.stringify([p.workspaceId,p.licenseId,r.sourceId.kind,r.sourceId.value,r.revision])),state:'received',receivedAt:'2026-11-29T00:00:00.000Z'}));
 }});
 const sourceId={kind:'string',value:'one'},sourceJson=JSON.stringify({sourceId,values:{sales_id:'ONE'}}),input={connectionId:'c'.repeat(64),workspaceId:'workspace',record:{sourceId,sourceJson,revision:hash(sourceJson)}};
 const row=queue.enqueue(input),before=queue.capacity();assert.equal(before.originals,1);assert.equal(before.pending,1);assert.equal(before.reservedReceiptBytes,limits.receiptBytes);assert.ok(before.storedBytes>20000);
 assert.deepEqual(queue.enqueue(input),row);assert.deepEqual(queue.capacity(),before);
 await queue.deliver(row.id);const after=queue.capacity();assert.equal(after.pending,0);assert.equal(after.reservedReceiptBytes,0);assert.equal(after.storedBytes,fs.readdirSync(directory).reduce((n,f)=>n+fs.statSync(path.join(directory,f)).size,0));assert.ok(after.storedBytes>before.storedBytes);
 assert.equal(queue.enqueue(input).state,'received');assert.deepEqual(queue.capacity(),after);
 // Unsupported entries and orphan receipts must not be counted as free space.
 fs.writeFileSync(path.join(directory,'unexpected'),'x');assert.throws(()=>snapshot(directory));fs.unlinkSync(path.join(directory,'unexpected'));
 fs.writeFileSync(path.join(directory,'f'.repeat(64)+'.json.receipt'),'x');assert.throws(()=>snapshot(directory));
});
