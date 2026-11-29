'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
test('protected source queue retains original bytes through loss, restart, duplicate delivery and corrupted evidence',async()=>{
 assert.match(path.basename(os.tmpdir()),/^books-owned-check-/);const root=fs.mkdtempSync(path.join(os.tmpdir(),'source-queue-')),directory=path.join(root,'queue'),key=crypto.randomBytes(32),hash=v=>crypto.createHash('sha256').update(v).digest('hex');
 const safeStorage={isEncryptionAvailable:()=>true,encryptString(value){const iv=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',key,iv);return Buffer.concat([iv,Buffer.concat([cipher.update(value),cipher.final()]),cipher.getAuthTag()]);},decryptString(value){const cipher=crypto.createDecipheriv('aes-256-gcm',key,value.subarray(0,12));cipher.setAuthTag(value.subarray(-16));return Buffer.concat([cipher.update(value.subarray(12,-16)),cipher.final()]).toString();}};
 const identity=require('../src/books-pairing-identity').create({directory:root,safeStorage});identity.prepare();
 const origin='https://books.example.invalid',licenseId='a'.repeat(24),branchId='b'.repeat(24),connectionId='c'.repeat(64),workspaceId='workspace';let mode='lost';const calls=[];
 const create=()=>require('../src/books-source-queue').create({directory,safeStorage,identity,origin,licenseId,branchId,fetch:async(url,options)=>{
  assert.equal(url,origin+'/v1/pos-pairing/sources');assert.equal(options.redirect,'error');assert.equal(options.credentials,'omit');calls.push(options.body);
  if(mode==='lost')throw Error('Lost reply');if(mode==='revoked')return new Response('',{status:403});
  const p=JSON.parse(options.body).payload,r=p.record;
  return new Response(JSON.stringify({commandId:mode==='wrong'?crypto.randomUUID():p.commandId,connectionId,workspaceId,revision:r.revision,sourceKey:hash(JSON.stringify([workspaceId,licenseId,r.sourceId.kind,r.sourceId.value,r.revision])),state:'received',receivedAt:'2026-11-29T10:00:00.000Z'}));
 }});
 const sourceId={kind:'string',value:'private-sale'},sourceJson=JSON.stringify({schema:'posnic.sale-source.v1',sourceId,values:{_id:sourceId.value,license:licenseId,branch_id:branchId,sales_id:'SALE-105'}}),record={sourceId,sourceJson,revision:hash(sourceJson)};
 let queue=create();assert.deepEqual(queue.list(),[]);const saved=queue.enqueue({connectionId,workspaceId,record});assert.equal(saved.state,'pending');assert.equal(saved.saleNumber,'SALE-105');assert.equal(calls.length,0);
 assert.deepEqual(queue.enqueue({connectionId,workspaceId,record}),saved);
 const archive=require('../src/books-queue-evidence'),passphrase='test-only-long-passphrase';
 const pendingArchive=archive.seal(queue,passphrase),pendingEvidence=queue.exportEvidence();
 assert.ok(!pendingArchive.includes(Buffer.from('private-sale')));
 const exportedFile=path.join(root,'transfer-evidence.posbooks');
 const savedExport=archive.save(queue,exportedFile,passphrase),exportedBytes=fs.readFileSync(exportedFile);
 assert.deepEqual(archive.checkFile(create(),exportedFile,passphrase),savedExport);assert.throws(()=>archive.checkFile(create(),exportedFile,"wrong-password-only"));
 assert.deepEqual(savedExport,{originals:1,pending:1,sha256:hash(exportedBytes),bytes:exportedBytes.length});
 assert.deepEqual(archive.open(create(),exportedBytes,passphrase).evidence,pendingEvidence);
 assert.throws(()=>archive.save(queue,exportedFile,passphrase),{code:'EEXIST'});
 assert.deepEqual(fs.readFileSync(exportedFile),exportedBytes);
 assert.throws(()=>archive.save(queue,'relative.posbooks',passphrase));
 const invalidFile=path.join(root,'invalid-password.posbooks');assert.throws(()=>archive.save(queue,invalidFile,'short'));assert.equal(fs.existsSync(invalidFile),false);

 assert.deepEqual(archive.open(create(),pendingArchive,passphrase),{evidence:pendingEvidence,summary:{originals:1,pending:1}});
 assert.throws(()=>archive.seal(queue,'short'));assert.throws(()=>archive.open(queue,pendingArchive,'wrong-long-passphrase'));
 for(const index of [0,30,pendingArchive.length-1]){const changed=Buffer.from(pendingArchive);changed[index]^=1;assert.throws(()=>archive.open(queue,changed,passphrase));}
 assert.throws(()=>archive.open(queue,pendingArchive.subarray(0,-1),passphrase));
 assert.throws(()=>queue.verifyEvidence({...pendingEvidence,branchId:'f'.repeat(24)}));
 assert.throws(()=>queue.verifyEvidence({...pendingEvidence,records:[...pendingEvidence.records,...pendingEvidence.records]}));
 const changedEvidence=structuredClone(pendingEvidence);changedEvidence.records[0].envelope.payload.record.sourceJson+=' ';assert.throws(()=>queue.verifyEvidence(changedEvidence));
 assert.deepEqual(queue.list(),[saved]);assert.equal(calls.length,0);
 assert.equal(queue.reviewRetention(pendingEvidence).pendingKept,1);assert.equal(queue.reviewRetention(pendingEvidence).eligible.length,0);

 await assert.rejects(queue.deliver(saved.id));queue=create();assert.deepEqual(queue.list(),[saved]);assert.equal(calls.length,1);
 mode='wrong';await assert.rejects(queue.deliver(saved.id));assert.equal(queue.inspect(saved.id).state,'pending');
 mode='revoked';await assert.rejects(queue.deliver(saved.id));assert.equal(queue.inspect(saved.id).state,'pending');
 mode='valid';const results=await Promise.all([queue.deliver(saved.id),create().deliver(saved.id)]);assert.deepEqual(results[0],results[1]);assert.equal(new Set(calls).size,1);
 let count=calls.length;assert.deepEqual(await create().deliver(saved.id),results[0]);assert.equal(calls.length,count);assert.equal(create().list()[0].state,'received');
 const completeArchive=archive.seal(queue,passphrase),opened=archive.open(create(),completeArchive,passphrase);
 const restoredIdentity=require('../src/books-pairing-identity').create({directory:path.join(root,'restored-identity'),safeStorage});restoredIdentity.restoreRecovery(identity.exportRecovery(passphrase),passphrase);
 const restoredQueue=require('../src/books-source-queue').create({directory:path.join(root,'restored-queue'),safeStorage,identity:restoredIdentity,origin,licenseId,branchId,fetch:async()=>{throw Error('Recovery must not send');}});
 assert.deepEqual(archive.open(restoredQueue,completeArchive,passphrase).evidence,opened.evidence);assert.equal(fs.existsSync(path.join(root,'restored-queue')),false);
 assert.deepEqual(opened.summary,{originals:1,pending:0});assert.deepEqual(opened.evidence.records[0].receipt,results[0]);
 assert.deepEqual(archive.open(create(),pendingArchive,passphrase).summary,{originals:1,pending:1}); // historical snapshot, never rewinds live queue
 assert.equal(queue.list()[0].state,'received');assert.equal(calls.length,count);
 const beforeReview=queue.exportEvidence(),beforeCalls=calls.length;
 const eligible=queue.reviewRetention(opened.evidence);assert.equal(eligible.eligible.length,1);assert.equal(eligible.pendingKept,0);assert.match(eligible.reviewHash,/^[a-f0-9]{64}$/);assert.deepEqual(queue.reviewRetention(opened.evidence),eligible);
 const historical=queue.reviewRetention(pendingEvidence);assert.equal(historical.eligible.length,0);assert.equal(historical.archivePending,1);assert.notEqual(historical.reviewHash,eligible.reviewHash);
 const missing=queue.reviewRetention({...opened.evidence,records:[]});assert.equal(missing.missingFromArchive,1);assert.equal(missing.eligible.length,0);
 const otherReceipt=structuredClone(opened.evidence);otherReceipt.records[0].receipt.receivedAt='2026-11-29T11:00:00.000Z';assert.throws(()=>queue.reviewRetention(otherReceipt));
 assert.deepEqual(queue.exportEvidence(),beforeReview);assert.equal(calls.length,beforeCalls);
 const wrongReceipt=structuredClone(opened.evidence);wrongReceipt.records[0].receipt.commandId=crypto.randomUUID();assert.throws(()=>queue.verifyEvidence(wrongReceipt));
 for(const name of fs.readdirSync(directory))assert.ok(!fs.readFileSync(path.join(directory,name),'utf8').includes('private-sale'));
 assert.throws(()=>queue.enqueue({connectionId,workspaceId:'other',record}));
 const historyDirectory=directory+'-history',scope={origin,licenseId,branchId},history=require('../src/books-received-history').create({directory:historyDirectory,safeStorage,scope});
 const historyRecord={version:1,scope,id:saved.id,workspaceId,envelopeHash:hash(JSON.stringify(opened.evidence.records[0].envelope)),archiveHash:hash(completeArchive),summary:queue.inspect(saved.id)};
 assert.deepEqual(history.remember(historyRecord),historyRecord);assert.deepEqual(history.remember(historyRecord),historyRecord);
 assert.throws(()=>history.remember({...historyRecord,archiveHash:'f'.repeat(64)}));
 const sourceFile=path.join(directory,saved.id+'.json'),receiptFile=sourceFile+'.receipt',originalBytes=fs.readFileSync(sourceFile),receiptBytes=fs.readFileSync(receiptFile);
 // Simulate completed retention only inside this disposable fixture.
 fs.unlinkSync(receiptFile);fs.unlinkSync(sourceFile);
 const recollected=create().enqueue({connectionId,workspaceId,record});assert.deepEqual(recollected,historyRecord.summary);assert.equal(fs.existsSync(sourceFile),false);assert.equal(calls.length,count);
 assert.throws(()=>create().enqueue({connectionId,workspaceId:'foreign',record}));
 const historyFile=path.join(historyDirectory,saved.id+'.json'),historyBytes=fs.readFileSync(historyFile);assert.ok(!historyBytes.includes(Buffer.from('private-sale')));
 fs.writeFileSync(historyFile,'invalid');assert.throws(()=>create().enqueue({connectionId,workspaceId,record}));assert.equal(fs.existsSync(sourceFile),false);fs.writeFileSync(historyFile,historyBytes);
 assert.throws(()=>require('../src/books-received-history').create({directory:historyDirectory,safeStorage,scope:{origin,licenseId,branchId:'d'.repeat(24)}}).read(saved.id));
 fs.writeFileSync(sourceFile,originalBytes);fs.writeFileSync(receiptFile,receiptBytes);
 const retentionReview=queue.reviewRetention(opened.evidence);
 assert.throws(()=>queue.retireReviewed({evidence:opened.evidence,reviewHash:'0'.repeat(64),archiveHash:hash(completeArchive)}));
 const unlink=fs.unlinkSync;try{
  fs.unlinkSync=file=>{if(file===receiptFile)throw Error('interruption before first removal');return unlink(file);};
  assert.throws(()=>queue.retireReviewed({evidence:opened.evidence,reviewHash:retentionReview.reviewHash,archiveHash:hash(completeArchive)}));
 }finally{fs.unlinkSync=unlink;}
 assert.equal(fs.existsSync(sourceFile),true);assert.equal(fs.existsSync(receiptFile),true);assert.equal(create().inspect(saved.id).state,'received');
 try{fs.unlinkSync=file=>{if(file===sourceFile)throw Error('interruption after receipt removal');return unlink(file);};assert.throws(()=>create().finishRetirement(saved.id));}finally{fs.unlinkSync=unlink;}
 const recoveryFile=path.join(root,'recovery.posbooks');fs.writeFileSync(recoveryFile,completeArchive);
 assert.deepEqual(archive.reviewFile(create(),recoveryFile,passphrase).recovery,[{id:saved.id,state:'cleanup_pending'}]);
 assert.throws(()=>archive.resumeFile(create(),recoveryFile,{passphrase,archiveHash:'0'.repeat(64),ids:[saved.id]}));
 assert.throws(()=>archive.resumeFile(create(),recoveryFile,{passphrase,archiveHash:hash(completeArchive),ids:[saved.id,'f'.repeat(64)]}));
 assert.equal(fs.existsSync(sourceFile),true);assert.equal(fs.existsSync(receiptFile),false);assert.deepEqual(await create().deliver(saved.id),results[0]);assert.equal(calls.length,count);
 assert.equal(archive.resumeFile(create(),recoveryFile,{passphrase,archiveHash:hash(completeArchive),ids:[saved.id]})[0].state,'retained_in_archive');assert.deepEqual(archive.reviewFile(create(),recoveryFile,passphrase).recovery,[{id:saved.id,state:'retained_in_archive'}]);assert.deepEqual(create().list(),[]);assert.equal(create().capacity().originals,0);
 assert.equal(create().finishRetirement(saved.id).state,'retained_in_archive');assert.deepEqual(create().enqueue({connectionId,workspaceId,record}),historyRecord.summary);assert.equal(fs.existsSync(sourceFile),false);
 assert.throws(()=>create().finishRetirement('f'.repeat(64)));assert.equal(calls.length,count);
 const makeRecord=id=>{const sourceId={kind:'string',value:id},sourceJson=JSON.stringify({schema:'posnic.sale-source.v1',sourceId,values:{_id:id,license:licenseId,branch_id:branchId,sales_id:id}});return {sourceId,sourceJson,revision:hash(sourceJson)};};
 const nextRecord=makeRecord('next-sale'),pendingRecord=makeRecord('pending-sale');const nextSaved=queue.enqueue({connectionId,workspaceId,record:nextRecord}),pendingSaved=queue.enqueue({connectionId,workspaceId,record:pendingRecord});
 await queue.deliver(nextSaved.id);count=calls.length;
 const nextEvidence=queue.exportEvidence(),nextArchive=archive.seal(queue,passphrase),nextReview=queue.reviewRetention(nextEvidence);
 assert.equal(nextReview.eligible.length,1);assert.equal(nextReview.pendingKept,1);assert.equal(history.read(nextSaved.id),null);
 const nextFile=path.join(root,'next-evidence.posbooks');fs.writeFileSync(nextFile,nextArchive);
 const fileReview=archive.reviewFile(queue,nextFile,passphrase);assert.equal(fileReview.reviewHash,nextReview.reviewHash);assert.equal(fileReview.archiveHash,hash(nextArchive));
 assert.throws(()=>archive.retireFile(queue,nextFile,{passphrase,reviewHash:fileReview.reviewHash,archiveHash:'0'.repeat(64)}));assert.ok(fs.existsSync(path.join(directory,nextSaved.id+'.json')));
 const removed=archive.retireFile(queue,nextFile,{passphrase,reviewHash:fileReview.reviewHash,archiveHash:fileReview.archiveHash});assert.equal(removed.length,1);assert.ok(history.read(nextSaved.id));
 assert.equal(fs.existsSync(path.join(directory,nextSaved.id+'.json')),false);assert.equal(fs.existsSync(path.join(directory,pendingSaved.id+'.json')),true);assert.equal(queue.inspect(pendingSaved.id).state,'pending');
 assert.equal(queue.enqueue({connectionId,workspaceId,record:nextRecord}).commandId,nextSaved.commandId);assert.equal(calls.length,count);
 fs.writeFileSync(sourceFile,originalBytes);fs.writeFileSync(receiptFile,receiptBytes);
 const receipt=path.join(directory,saved.id+'.json.receipt'),bytes=fs.readFileSync(receipt);fs.writeFileSync(receipt,'invalid');await assert.rejects(queue.deliver(saved.id));assert.equal(calls.length,count);fs.writeFileSync(receipt,bytes);
 fs.writeFileSync(path.join(directory,saved.id+'.json'),'invalid');assert.throws(()=>create().list());await assert.rejects(queue.deliver(saved.id));assert.equal(calls.length,count);
});
