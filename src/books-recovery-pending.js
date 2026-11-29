 'use strict';
// Save server lookup evidence separately; never alter original or working queues.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),backup=require('./books-connector-backup');
const hash=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex'),hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
function fail(){throw Object.assign(new Error('Pending recovery evidence needs review'),{code:'books_recovery_pending_unavailable'});}
async function check({bytes,passphrase,recordDirectory,shop,id,existingOnly=false,...options},{authorize,readSource}){
 if(typeof existingOnly!=='boolean'||!hex(shop)||!hex(id)||typeof authorize!=='function'||typeof readSource!=='function'||typeof recordDirectory!=='string'||!path.isAbsolute(recordDirectory))fail();
 const root=fs.realpathSync(options.directory),destination=path.join(fs.realpathSync(path.dirname(recordDirectory)),path.basename(recordDirectory)),key=p=>process.platform==='win32'?p.toLowerCase():p;
 if(key(root)===key(destination)||key(destination).startsWith(key(root)+path.sep)||key(root).startsWith(key(destination)+path.sep))fail();
 const inspect=()=>backup.inspectStaged(bytes,passphrase,options),initial=inspect(),selected=initial.shops.find(row=>row.shop===shop);if(!selected)fail();await authorize(options.scopes);
 const scope=options.scopes.find(row=>hash([row.databaseName,row.licenseId,row.branchId])===shop),identity=require('./books-pairing-identity').create({directory:root,safeStorage:options.safeStorage});
 const queue=require('./books-source-queue').create({directory:path.join(root,'shops',shop,'sources'),safeStorage:options.safeStorage,identity,origin:options.origin,licenseId:scope.licenseId,branchId:scope.branchId}),source=queue.pendingRecovery(selected.pairing.connections).find(row=>row.id===id);if(!source)fail();
 const payload=source.envelope.payload,binding=selected.pairing.connections.find(row=>row.connectionId===payload.connectionId&&row.workspaceId===payload.workspaceId);if(!binding)fail();
 const result=await readSource(Object.freeze({...binding}),source.envelope),expectedKeys=result?.state==='receipt_found'?'commandId,connectionId,receipt,requestHash,state':'commandId,connectionId,requestHash,state';
 if(!result||Object.keys(result).sort().join(',')!==expectedKeys||!['receipt_found','request_not_received'].includes(result.state)||result.commandId!==payload.commandId||result.connectionId!==binding.connectionId||result.requestHash!==hash(payload))fail();
 if(result.state==='receipt_found')queue.verifyEvidence({version:'posnic.books-queue-evidence/1',origin:options.origin,licenseId:scope.licenseId,branchId:scope.branchId,records:[{...source,receipt:result.receipt}]});
 await authorize(options.scopes);if(JSON.stringify(inspect())!==JSON.stringify(initial))fail();
 const record={version:1,bundleHash:initial.bundleHash,shop,id,envelopeHash:hash(source.envelope),result},file=path.join(destination,shop+'-'+id+'.json');
 if(!existingOnly)try{fs.mkdirSync(destination,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}
 const directoryStat=fs.lstatSync(destination);if(!directoryStat.isDirectory()||directoryStat.isSymbolicLink())fail();
 function read(){let stat;try{stat=fs.lstatSync(file);}catch(e){if(e.code==='ENOENT')return null;throw e;}if(!stat.isFile()||stat.isSymbolicLink()||stat.size>65536)fail();const text=fs.readFileSync(file,'utf8'),encoded=Buffer.from(text,'base64');if(encoded.toString('base64')!==text)fail();return JSON.parse(options.safeStorage.decryptString(encoded));}
 let saved=read();if(saved){if(JSON.stringify(saved)!==JSON.stringify(record))fail();return saved;}
 if(existingOnly)fail();
 const encoded=options.safeStorage.encryptString(JSON.stringify(record)).toString('base64');if(Buffer.byteLength(encoded)>65536)fail();let fd;
 try{fd=fs.openSync(file,'wx',0o600);fs.writeFileSync(fd,encoded);fs.fsyncSync(fd);}catch(e){if(e.code!=='EEXIST')throw e;}finally{if(fd!==undefined)fs.closeSync(fd);}
 saved=read();if(JSON.stringify(saved)!==JSON.stringify(record))fail();return saved;
}
module.exports={check};
