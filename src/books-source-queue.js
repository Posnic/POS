'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const capacity=require('./books-queue-capacity');
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
const fail=()=>{throw Object.assign(new Error('Books source queue needs review'),{code:'books_source_queue_unavailable'});};
function create({directory,safeStorage,identity,origin,licenseId,branchId,fetch:send=globalThis.fetch}){
 const issuer=new URL(origin);if(issuer.protocol!=='https:'||issuer.origin!==origin||![licenseId,branchId].every(v=>typeof v==='string'&&/^[a-f0-9]{24}$/.test(v)))fail();
 const history=require('./books-received-history').create({directory:directory+'-history',safeStorage,scope:{origin,licenseId,branchId}});
 function protect(){if(!safeStorage?.isEncryptionAvailable()||safeStorage.getSelectedStorageBackend?.()==='basic_text')fail();}
 function location(id){if(typeof id!=='string'||!/^[a-f0-9]{64}$/.test(id))fail();return path.join(directory,id+'.json');}
 function read(file){
  protect();let stat;try{stat=fs.lstatSync(file);}catch(e){if(e.code==='ENOENT')return null;throw e;}
  try{if(!stat.isFile()||stat.isSymbolicLink()||stat.size>4*1024*1024)fail();const text=fs.readFileSync(file,'utf8'),bytes=Buffer.from(text,'base64');if(bytes.toString('base64')!==text)fail();return JSON.parse(safeStorage.decryptString(bytes));}catch{fail();}
 }
 function write(file,value,encoded){
  protect();const prior=read(file);if(prior)return prior;
  const text=encoded??safeStorage.encryptString(JSON.stringify(value)).toString('base64');
  capacity.admit(capacity.snapshot(directory),Buffer.byteLength(text),file.endsWith('.receipt'));
  fs.mkdirSync(directory,{recursive:true});let fd;
  try{fd=fs.openSync(file,'wx',0o600);fs.writeFileSync(fd,text);fs.fsyncSync(fd);}catch(e){if(e.code!=='EEXIST')throw e;}finally{if(fd!==undefined)fs.closeSync(fd);}
  return read(file);
 }
 const key=p=>hash(JSON.stringify([p.connectionId,p.record.sourceId.kind,p.record.sourceId.value,p.record.revision]));
 function checked(id,envelope){
  try{
   const p=envelope.payload;if(p.issuer!==origin||p.licenseId!==licenseId||p.branchId!==branchId||key(p)!==id)fail();
   const input={issuer:p.issuer,connectionId:p.connectionId,commandId:p.commandId,workspaceId:p.workspaceId,licenseId:p.licenseId,branchId:p.branchId,record:p.record};
   if(JSON.stringify(identity.signSource(input))!==JSON.stringify(envelope))fail();
   return envelope;
  }catch{fail();}
 }
 function original(id){const envelope=read(location(id));if(!envelope)fail();return checked(id,envelope);}
 function receipt(envelope,result){
  const p=envelope.payload,r=p.record,sourceKey=hash(JSON.stringify([p.workspaceId,p.licenseId,r.sourceId.kind,r.sourceId.value,r.revision]));
  if(!result||Object.keys(result).sort().join(',')!=='commandId,connectionId,receivedAt,revision,sourceKey,state,workspaceId'||
   !['commandId','connectionId','workspaceId'].every(k=>result[k]===p[k])||result.revision!==r.revision||result.sourceKey!==sourceKey||!['received','already_received'].includes(result.state)||typeof result.receivedAt!=='string'||!Number.isFinite(Date.parse(result.receivedAt))||new Date(result.receivedAt).toISOString()!==result.receivedAt)fail();
  return result;
 }
 function completed(id){
  const saved=history.read(id);if(!saved)return null;
  const retained=read(location(id)),savedReceipt=read(location(id)+'.receipt');
  if(retained&&(hash(JSON.stringify(checked(id,retained)))!==saved.envelopeHash))fail();
  if(savedReceipt&&JSON.stringify(savedReceipt)!==JSON.stringify(saved.summary.receipt))fail();
  return saved;
 }
 function inspect(id){const done=completed(id);if(done)return done.summary;const envelope=original(id),saved=read(location(id)+'.receipt');const number=JSON.parse(envelope.payload.record.sourceJson).values?.sales_id;return {id,saleNumber:typeof number==='string'||typeof number==='number'?String(number):null,commandId:envelope.payload.commandId,connectionId:envelope.payload.connectionId,sourceId:envelope.payload.record.sourceId,revision:envelope.payload.record.revision,state:saved?'received':'pending',receipt:saved?receipt(envelope,saved):null};}
 function enqueue({connectionId,workspaceId,record}){
  const envelope=identity.signSource({issuer:origin,connectionId,workspaceId,record,licenseId,branchId,commandId:crypto.randomUUID()}),id=key(envelope.payload),file=location(id);
  const historical=completed(id);
  if(historical){
   const originalEnvelope=identity.signSource({issuer:origin,connectionId,workspaceId,record,licenseId,branchId,commandId:historical.summary.commandId});
   if(historical.workspaceId!==workspaceId||hash(JSON.stringify(originalEnvelope))!==historical.envelopeHash)fail();
   receipt(originalEnvelope,historical.summary.receipt);
   return historical.summary;
  }
  const prior=read(file);
  if(prior){const p=checked(id,prior).payload;if(p.workspaceId!==workspaceId||JSON.stringify(p.record)!==JSON.stringify(envelope.payload.record))fail();return inspect(id);}
  // Never replace an interrupted original; a partial write is held for review.
  if(read(file+'.receipt'))fail();
  // Measure the actual encrypted file, including base64 and keystore overhead.
  protect();const encoded=safeStorage.encryptString(JSON.stringify(envelope)).toString('base64');
  const saved=checked(id,write(file,envelope,encoded));
  if(saved.payload.workspaceId!==workspaceId||JSON.stringify(saved.payload.record)!==JSON.stringify(envelope.payload.record))fail();
  return inspect(id);
 }
 async function deliver(id){
  const done=completed(id);if(done)return done.summary.receipt;
  const envelope=original(id),saved=read(location(id)+'.receipt');if(saved)return receipt(envelope,saved);
  const response=await send(origin+'/v1/pos-pairing/sources',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(envelope),redirect:'error',credentials:'omit',signal:AbortSignal.timeout(10000)});
  if(!response.ok){await response.body?.cancel();fail();}
  const chunks=[];let size=0;for await(const chunk of response.body){size+=chunk.length;if(size>8192)fail();chunks.push(chunk);}
  let result;try{result=receipt(envelope,JSON.parse(Buffer.concat(chunks).toString('utf8')));}catch{fail();}
  if(JSON.stringify(original(id))!==JSON.stringify(envelope))fail();
  const stored=receipt(envelope,write(location(id)+'.receipt',result));if(JSON.stringify(stored)!==JSON.stringify(result))fail();return stored;
 }
 function list(){
  protect();let entries;try{entries=fs.readdirSync(directory);}catch(e){if(e.code==='ENOENT')return [];throw e;}
  if(entries.length>20000||entries.some(name=>! /^[a-f0-9]{64}\.json(?:\.receipt)?$/.test(name)))fail();
  for(const name of entries.filter(name=>name.endsWith('.receipt')))if(!entries.includes(name.slice(0,-8)))fail();
  return entries.filter(name=>name.endsWith('.json')).sort().map(name=>inspect(name.slice(0,-5)));
 }
 // Read-only recovery audit. It never clears a restore hold or starts a transfer.
 function pendingRecovery(connections){
  inspectRecovery(connections);let names=[];try{names=fs.readdirSync(directory);}catch(e){if(e.code!=='ENOENT')throw e;}
  return names.filter(name=>name.endsWith('.json')).map(name=>name.slice(0,-5)).filter(id=>!completed(id)&&inspect(id).state==='pending').sort().map(id=>({id,envelope:original(id)}));
 }
 function recoveryInventory(connections){
  if(!Array.isArray(connections))fail();inspectRecovery(connections);
  const groups=new Map(connections.map(row=>[row.connectionId,{workspaceId:row.workspaceId,receipts:new Map()}]));
  const ids=new Set(history.ids());try{for(const name of fs.readdirSync(directory))ids.add(name.slice(0,64));}catch(e){if(e.code!=='ENOENT')throw e;}
  for(const id of ids){const saved=completed(id),row=saved?saved.summary:inspect(id),r=row.receipt;if(!r)continue;
   const group=groups.get(r.connectionId);if(!group||group.workspaceId!==r.workspaceId||group.receipts.has(r.commandId))fail();
   group.receipts.set(r.commandId,[r.commandId,r.sourceKey,r.revision,r.state,r.receivedAt]);
  }
  return [...groups].sort(([a],[b])=>a.localeCompare(b)).map(([connectionId,group])=>{const rows=[...group.receipts.values()].sort((a,b)=>a[0].localeCompare(b[0]));return {connectionId,workspaceId:group.workspaceId,receiptCount:rows.length,receiptDigest:hash(JSON.stringify(rows))};});
 }
 function inspectRecovery(connections){
  let bindings;
  if(connections!==undefined){
   if(!Array.isArray(connections))fail();bindings=new Map();
   for(const row of connections){
    if(!row||Object.keys(row).sort().join(',')!=='commandId,connectionId,workspaceId'||typeof row.commandId!=='string'||typeof row.workspaceId!=='string'||!row.workspaceId||row.connectionId!==hash(JSON.stringify([row.workspaceId,row.commandId]))||bindings.has(row.connectionId))fail();
    bindings.set(row.connectionId,row.workspaceId);
   }
  }
  const linked=(connectionId,workspaceId)=>{if(bindings&&bindings.get(connectionId)!==workspaceId)fail();};
  protect();const historical=history.ids(),ids=new Set(historical);let names=[];
  try{const stat=fs.lstatSync(directory);if(!stat.isDirectory()||stat.isSymbolicLink())fail();names=fs.readdirSync(directory);}catch(e){if(e.code!=='ENOENT')throw e;}
  if(names.length>20000||names.some(name=>! /^[a-f0-9]{64}\.json(?:\.receipt)?$/.test(name)))fail();
  const present=new Set(names);for(const name of names)ids.add(name.slice(0,64));
  const result={pending:0,received:0,retained:0,cleanupPending:0};
  for(const id of ids){
   const saved=completed(id);
   if(saved){
    linked(saved.summary.connectionId,saved.workspaceId);
    result.retained++;
    if(present.has(id+'.json')||present.has(id+'.json.receipt'))result.cleanupPending++;
   }else{
    const row=inspect(id);linked(row.connectionId,original(id).payload.workspaceId);result[row.state]++;
   }
  }
  return result;
 }
 function exportEvidence(){
  // Synchronous capture: no transfer callback can interleave these reads.
  capacity.snapshot(directory);const rows=list();
  return {version:'posnic.books-queue-evidence/1',origin,licenseId,branchId,
   records:rows.map(row=>({id:row.id,envelope:original(row.id),receipt:row.receipt}))};
 }
 function verifyEvidence(value){
  if(!value||Object.keys(value).sort().join(',')!=='branchId,licenseId,origin,records,version'||value.version!=='posnic.books-queue-evidence/1'||value.origin!==origin||value.licenseId!==licenseId||value.branchId!==branchId||!Array.isArray(value.records)||value.records.length>capacity.limits.originals)fail();
  const ids=new Set();for(const row of value.records){
   if(!row||Object.keys(row).sort().join(',')!=='envelope,id,receipt'||ids.has(row.id))fail();ids.add(row.id);
   const envelope=checked(row.id,row.envelope);if(row.receipt!==null)receipt(envelope,row.receipt);
  }
  return {originals:value.records.length,pending:value.records.filter(row=>row.receipt===null).length};
 }
 function reviewRetention(evidence){
  verifyEvidence(evidence);const live=exportEvidence(),archived=new Map(evidence.records.map(row=>[row.id,row]));
  const result={eligible:[],pendingKept:0,missingFromArchive:0,archivePending:0};
  for(const row of live.records){
   if(row.receipt===null){result.pendingKept++;continue;}
   const saved=archived.get(row.id);if(!saved){result.missingFromArchive++;continue;}
   if(saved.receipt===null){result.archivePending++;continue;}
   // A valid but different receipt/original is not authority to remove live evidence.
   if(JSON.stringify(saved)!==JSON.stringify(row))fail();
   result.eligible.push({id:row.id,commandId:row.envelope.payload.commandId,revision:row.envelope.payload.record.revision});
  }
  const canonical=value=>({...value,records:[...value.records].sort((a,b)=>a.id.localeCompare(b.id))});
  return {...result,reviewHash:hash(JSON.stringify({version:'posnic.books-retention-review/1',live:canonical(live),archive:canonical(evidence)}))};
 }
 function retentionRecovery(evidence,archiveHash){
  verifyEvidence(evidence);if(typeof archiveHash!=='string'||!/^[a-f0-9]{64}$/.test(archiveHash))fail();
  const records=[];for(const row of evidence.records){
   const saved=completed(row.id);if(!saved)continue;
   if(saved.archiveHash!==archiveHash||saved.envelopeHash!==hash(JSON.stringify(row.envelope))||JSON.stringify(saved.summary.receipt)!==JSON.stringify(row.receipt))fail();
   records.push({id:row.id,state:read(location(row.id))!==null||read(location(row.id)+'.receipt')!==null?'cleanup_pending':'retained_in_archive'});
  }
  return records;
 }
 function resumeRetention(evidence,archiveHash,ids){
  if(!Array.isArray(ids)||!ids.length||ids.length>1000||new Set(ids).size!==ids.length)fail();
  const known=new Set(retentionRecovery(evidence,archiveHash).map(row=>row.id));
  if(ids.some(id=>!known.has(id)))fail();
  return ids.map(finishRetirement);
 }
 function finishRetirement(id){
  const saved=completed(id);if(!saved)fail();
  const root=path.resolve(directory),files=[location(id)+'.receipt',location(id)];
  // Names derive only from a validated digest. Verify containment before removal.
  for(const file of files){if(path.dirname(path.resolve(file))!==root)fail();}
  for(const file of files){
   // Re-read both remaining pieces before each unlink. Corruption is a hold.
   completed(id);const value=read(file);if(value!==null)fs.unlinkSync(file);
  }
  return {id,state:'retained_in_archive',receipt:saved.summary.receipt};
 }
 function retireReviewed({evidence,reviewHash,archiveHash}){
  if(typeof archiveHash!=='string'||!/^[a-f0-9]{64}$/.test(archiveHash))fail();
  const review=reviewRetention(evidence);if(review.reviewHash!==reviewHash)fail();
  const records=new Map(evidence.records.map(row=>[row.id,row]));
  const results=[];for(const candidate of review.eligible){
   const row=records.get(candidate.id),summary=inspect(candidate.id);
   if(summary.state!=='received')fail();
   history.remember({version:1,scope:{origin,licenseId,branchId},id:row.id,workspaceId:row.envelope.payload.workspaceId,
    envelopeHash:hash(JSON.stringify(row.envelope)),archiveHash,summary});
   results.push(finishRetirement(row.id));
  }
  return results;
 }
 return Object.freeze({enqueue,inspect,inspectRecovery,recoveryInventory,pendingRecovery,deliver,list,exportEvidence,verifyEvidence,reviewRetention,retireReviewed,finishRetirement,retentionRecovery,resumeRetention,capacity(){list();const current=capacity.snapshot(directory);return {...current,reservedReceiptBytes:current.pending*capacity.limits.receiptBytes,limits:capacity.limits};}});
}
module.exports={create};
