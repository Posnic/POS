 'use strict';
// Local evidence only. The server must recheck this snapshot at approval time.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const hash=v=>crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex'),hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
function fail(){throw Error('Saved recovery review unavailable');}
function create({directory,safeStorage}){
 if(!path.isAbsolute(directory))fail();const parent=fs.realpathSync(path.dirname(directory)),root=path.join(parent,path.basename(directory));
 function protect(){if(!safeStorage?.isEncryptionAvailable()||safeStorage.getSelectedStorageBackend?.()==='basic_text')fail();}
 function folder(){const stat=fs.lstatSync(root);if(!stat.isDirectory()||stat.isSymbolicLink())fail();}
 function validate(record){
  if(!record||Object.keys(record).sort().join(',')!=='manifestHash,review,sourceBundleHash,version'||record.version!==1||!hex(record.sourceBundleHash)||!hex(record.manifestHash))fail();
  const review=record.review;if(!review||Object.keys(review).sort().join(',')!=='connections,reviewHash,state,version,workspaceId'||review.version!=='posnic.books-recovery-review/1'||review.state!=='reviewed_held'||typeof review.workspaceId!=='string'||!review.workspaceId||!Array.isArray(review.connections)||!review.connections.length||review.connections.length>1000)fail();
  const {reviewHash,...body}=review;if(!hex(reviewHash)||hash(body)!==reviewHash)fail();return record;
 }
 function recordFor(input){
  protect();if(!input||!hex(input.reviewHash))fail();folder();const file=path.join(root,input.reviewHash+'.json'),stat=fs.lstatSync(file);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size>2*1024*1024)fail();const text=fs.readFileSync(file,'utf8'),bytes=Buffer.from(text,'base64');if(bytes.toString('base64')!==text)fail();
  const record=validate(JSON.parse(safeStorage.decryptString(bytes)));
  if(record.review.reviewHash!==input.reviewHash)fail();
  return record;
 }
 function read(input){
  const record=recordFor(input);
  if(record.sourceBundleHash!==input.sourceBundleHash||record.manifestHash!==input.manifestHash||record.review.workspaceId!==input.workspaceId||record.review.reviewHash!==input.reviewHash)fail();return record.review;
 }
 // A prepared sibling may already have changed the server inventory.
 // Recover only unambiguous original reviews, never derive a fresh approval.
 function remaining({sourceBundleHash,manifestHash,slots}){
  protect();folder();
  const pending=slots.filter(slot=>!slot.selection);
  if(!pending.length)return [];
  const files=fs.readdirSync(root);
  if(files.length>1000)fail();
  const candidates=new Map();
  for(const name of files){
   if(!/^[a-f0-9]{64}\.json$/.test(name))fail();
   const record=recordFor({reviewHash:name.slice(0,-5)});
   if(record.sourceBundleHash!==sourceBundleHash||record.manifestHash!==manifestHash)continue;
   const {review}=record;
   const matches=slots.filter(({scope})=>review.connections.every(c=>c.licenseId===scope.licenseId&&c.branchId===scope.branchId));
   if(matches.length!==1||matches[0].selection)continue;
   const {shop}=matches[0];
   candidates.set(shop,candidates.has(shop)?null:{shop,manifestHash,reviewHash:review.reviewHash,workspaceId:review.workspaceId,review});
  }
  return pending.map(slot=>candidates.get(slot.shop)).filter(Boolean);
 }
 function save(comparison){
  protect();if(comparison?.state!=='reconciled_comparison_held'||comparison.matched!==true||!Array.isArray(comparison.serverReviews)||!comparison.serverReviews.length)fail();
  const records=comparison.serverReviews.map(review=>validate({version:1,sourceBundleHash:comparison.sourceBundleHash,manifestHash:comparison.manifestHash,review}));
  if(new Set(records.map(row=>row.review.reviewHash)).size!==records.length)fail();
  const included=new Set();for(const record of records)for(const connection of record.review.connections){
   if(typeof connection?.commandId!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(connection.commandId))fail();
   const key=JSON.stringify([record.review.workspaceId,connection.commandId]);if(included.has(key))fail();included.add(key);
  }
  try{fs.mkdirSync(root,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}folder();
  for(const record of records){const encoded=safeStorage.encryptString(JSON.stringify(record)).toString('base64');if(Buffer.byteLength(encoded)>2*1024*1024)fail();let fd;
   try{fd=fs.openSync(path.join(root,record.review.reviewHash+'.json'),'wx',0o600);fs.writeFileSync(fd,encoded);fs.fsyncSync(fd);}catch(e){if(e.code!=='EEXIST')throw e;}finally{if(fd!==undefined)fs.closeSync(fd);}
   if(JSON.stringify(read({...record,reviewHash:record.review.reviewHash,workspaceId:record.review.workspaceId}))!==JSON.stringify(record.review))fail();
  }
 }
 return Object.freeze({save,read,remaining});
}
module.exports={create};
