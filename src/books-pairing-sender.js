'use strict';
// Immutable local claim/outcome files. The trusted host supplies shop scope and HTTPS origin.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const digest=value=>crypto.createHash('sha256').update(value).digest('hex');
function fail(code='books_pairing_request_unavailable'){throw Object.assign(new Error(code),{code});}
function create({directory,safeStorage,identity,origin,licenseId,branchId,fetch:send=globalThis.fetch}){
 const url=new URL(origin);
 if(url.protocol!=='https:'||url.origin!==origin||![licenseId,branchId].every(v=>typeof v==='string'&&/^[a-f0-9]{24}$/.test(v)))throw Error('Trusted pairing origin and shop scope required');
 const base=path.join(directory,'books-pairing-request-'+digest(JSON.stringify([licenseId,branchId]))+'.json');
 function protection(){if(!safeStorage?.isEncryptionAvailable()||safeStorage.getSelectedStorageBackend?.()==='basic_text')fail();}
 function readFile(target){
  protection();let stat;try{stat=fs.lstatSync(target);}catch(e){if(e.code==='ENOENT')return null;fail();}
  try{if(!stat.isFile()||stat.isSymbolicLink()||stat.size>16384)fail();
   const text=fs.readFileSync(target,'utf8'),bytes=Buffer.from(text,'base64');if(bytes.toString('base64')!==text)fail();
   return JSON.parse(safeStorage.decryptString(bytes));
  }catch{fail();}
 }
 function writeOnce(target,value){
  protection();const encoded=safeStorage.encryptString(JSON.stringify(value)).toString('base64');
  fs.mkdirSync(directory,{recursive:true});let descriptor;
  try{descriptor=fs.openSync(target,'wx',0o600);fs.writeFileSync(descriptor,encoded,'utf8');fs.fsyncSync(descriptor);}
  catch(e){if(e.code!=='EEXIST')throw e;}finally{if(descriptor!==undefined)fs.closeSync(descriptor);}
  if(JSON.stringify(readFile(target))!==JSON.stringify(value))fail('books_pairing_request_conflict');
 }
 function originalAt(file){
  const row=readFile(file);if(!row)return null;
  if(row.version!==1||Object.keys(row).sort().join(',')!=='input,proof,version'||row.input?.issuer!==origin||row.input.licenseId!==licenseId||row.input.branchId!==branchId)fail();
  let proof;try{proof=identity.signClaim(row.input);}catch{fail();}
  if(JSON.stringify(proof)!==JSON.stringify(row.proof))fail();
  return row;
 }
 function active(){
  let file=base;const previous=[];
  for(let n=0;n<1000;n++){
   const row=originalAt(file),retired=readFile(file+'.retired');
   if(!retired)return {file,row,previous};
   if(!row||retired.version!==1||Object.keys(retired).sort().join(',')!=='terminal,version')fail();
   checkedStatus(row,retired.terminal);
   if(!['cancelled','expired','revoked'].includes(retired.terminal.status))fail();
   previous.push(row.input.commandId);
   file=base+'.'+digest(JSON.stringify(row.proof.claim));
  }
  fail();
 }
 function original(){return active().row;}
 function checkedResult(row,result){
  const c=row.proof.claim,p=result?.proposal;
  if(!result||Object.keys(result).sort().join(',')!=='commandId,createdAt,expiresAt,proposal,status,workspaceId'||result.status!=='claimed'||result.commandId!==c.commandId||result.workspaceId!==c.workspaceId||
    !p||Object.keys(p).sort().join(',')!=='branchId,claimHash,claimId,installationId,licenseId,publicKeyHash'||
    !['claimId','installationId','licenseId','branchId'].every(k=>p[k]===c[k])||p.claimHash!==digest(JSON.stringify(c))||p.publicKeyHash!==digest(Buffer.from(c.publicKey,'base64url'))||
    ![result.createdAt,result.expiresAt].every(v=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v)||Date.parse(result.expiresAt)-Date.parse(result.createdAt)!==600000)fail('books_pairing_reply_invalid');
  return {status:'awaiting_owner',commandId:c.commandId,workspaceId:c.workspaceId,proposal:p,expiresAt:result.expiresAt};
 }
 function inspect(){
  const {row,file}=active(),result=readFile(file+'.result');
  if(!row){if(result)fail();return {status:'empty'};}
  return result?checkedResult(row,result):{status:'pending',commandId:row.input.commandId,workspaceId:row.input.workspaceId};
 }
 function inspectRecovery(){
  protection();let names;
  try{const stat=fs.lstatSync(directory);if(!stat.isDirectory()||stat.isSymbolicLink())fail();names=fs.readdirSync(directory).filter(name=>name.startsWith('books-pairing-request-'));}catch(e){if(e.code==='ENOENT')return {current:{status:'empty'},retired:0,connections:[]};throw e;}
  const seen=new Set(),commands=new Set(),connections=[];let file=base,retiredCount=0;
  for(let n=0;n<1000;n++){
   const row=originalAt(file),result=readFile(file+'.result'),retired=readFile(file+'.retired');
   if(!row){if(result||retired)fail();}
   else{
    if(commands.has(row.input.commandId))fail();commands.add(row.input.commandId);seen.add(path.basename(file));
    connections.push({connectionId:digest(JSON.stringify([row.input.workspaceId,row.input.commandId])),workspaceId:row.input.workspaceId,commandId:row.input.commandId});
    if(result){checkedResult(row,result);seen.add(path.basename(file)+'.result');}
   }
   if(!retired){
    if(names.length!==seen.size||names.some(name=>!seen.has(name)))fail();
    return {current:row?(result?checkedResult(row,result):{status:'pending',commandId:row.input.commandId,workspaceId:row.input.workspaceId}):{status:'empty'},retired:retiredCount,connections};
   }
   if(retired.version!==1||Object.keys(retired).sort().join(',')!=='terminal,version')fail();
   checkedStatus(row,retired.terminal);
   if(!['cancelled','expired','revoked'].includes(retired.terminal.status))fail();
   seen.add(path.basename(file)+'.retired');retiredCount++;
   file=base+'.'+digest(JSON.stringify(row.proof.claim));
  }
  fail();
 }
 // Host-only, read-only reconstruction from the protected signed original.
 // Never exposes the invitation secret or signs/submits a replacement request.
 function approvalClaim(){
  inspectRecovery();const row=original();if(!row)fail();const c=row.proof.claim;
  return {binding:{workspaceId:c.workspaceId,commandId:c.commandId,connectionId:digest(JSON.stringify([c.workspaceId,c.commandId]))},
   device:{installationId:c.installationId,publicKeyHash:digest(Buffer.from(c.publicKey,'base64url')),licenseId:c.licenseId,branchId:c.branchId},claimHash:digest(JSON.stringify(c))};
 }
 function prepare(invitation){
  if(!invitation||Object.keys(invitation).sort().join(',')!=='commandId,secret,workspaceId')fail('books_pairing_invitation_invalid');
  const {row:existing,file,previous}=active();
  if(previous.includes(invitation.commandId))fail('books_pairing_request_conflict');
  if(existing){if(!['commandId','secret','workspaceId'].every(k=>existing.input[k]===invitation[k]))fail('books_pairing_request_conflict');return inspect();}
  if(readFile(file+'.result'))fail();
  const input={issuer:origin,workspaceId:invitation.workspaceId,commandId:invitation.commandId,claimId:crypto.randomUUID(),secret:invitation.secret,licenseId,branchId};
  const proof=identity.signClaim(input);writeOnce(file,{version:1,input,proof});return inspect();
 }
 async function exchange(row,action){
  const response=await send(origin+'/v1/pos-pairing/'+action,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({secret:row.input.secret,proof:row.proof}),redirect:'error',credentials:'omit',signal:AbortSignal.timeout(10000)});
  if(!response.ok){await response.body?.cancel();fail('books_pairing_reply_unconfirmed');}
  const chunks=[];let size=0;
  for await(const chunk of response.body){size+=chunk.length;if(size>8192)fail('books_pairing_reply_invalid');chunks.push(chunk);}
  let result;try{result=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{fail('books_pairing_reply_invalid');}
  return result;
 }
 async function submit(){
  const {row,file}=active();if(!row)fail();const saved=readFile(file+'.result');if(saved)return checkedResult(row,saved);
  const result=await exchange(row,'claim');
  const accepted=checkedResult(row,result);
  if(JSON.stringify(original())!==JSON.stringify(row))fail('books_pairing_request_conflict');
  writeOnce(file+'.result',result);return accepted;
 }
 function checkedStatus(row,result){
  const c=row.proof.claim;
  if(!result||Object.keys(result).sort().join(',')!=='checkedAt,claimHash,commandId,connectionId,status,workspaceId'||
    result.workspaceId!==c.workspaceId||result.commandId!==c.commandId||result.claimHash!==digest(JSON.stringify(c))||
    !['awaiting_submission','awaiting_owner','approved','cancelled','expired','revoked'].includes(result.status)||
    result.connectionId!==(['approved','revoked'].includes(result.status)?digest(JSON.stringify([c.workspaceId,c.commandId])):null)||
    typeof result.checkedAt!=='string'||!Number.isFinite(Date.parse(result.checkedAt))||new Date(result.checkedAt).toISOString()!==result.checkedAt)fail('books_pairing_reply_invalid');
  return result;
 }
 async function check(){
  const row=original();if(!row)fail();const result=checkedStatus(row,await exchange(row,'status'));
  if(JSON.stringify(original())!==JSON.stringify(row))fail('books_pairing_request_conflict');
  // A current check is not a durable grant to send data; every transfer needs server authorization.
  return result;
 }
 async function retire(commandId){
  const {row,file,previous}=active();
  // A lost local reply can be recovered without retiring the next invitation.
  if(previous.includes(commandId))return inspect();
  if(!row||row.input.commandId!==commandId)fail('books_pairing_request_conflict');
  const terminal=checkedStatus(row,await exchange(row,'status'));
  if(!['cancelled','expired','revoked'].includes(terminal.status))fail('books_pairing_still_active');
  const current=active();
  if(current.previous.includes(commandId))return inspect();
  if(current.file!==file||JSON.stringify(current.row)!==JSON.stringify(row))fail('books_pairing_request_conflict');
  writeOnce(file+'.retired',{version:1,terminal});
  return inspect();
 }
 return Object.freeze({prepare,inspect,inspectRecovery,approvalClaim,submit,check,retire});
}
module.exports={create};
