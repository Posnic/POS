 'use strict';
// Recovery intent only: never remove holds, rewrite staged evidence or start workers.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const hash=v=>crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex'),hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v),uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
function fail(){throw Object.assign(new Error('Recovery choice needs review'),{code:'books_recovery_choice_invalid'});}
 function proposal(value){
  if(!value||value.state!=='validation_required'||!hex(value.bundleHash)||!Array.isArray(value.shops)||!value.shops.length||value.shops.length>1000)fail();
  const state=value=>{if(!value||Object.keys(value).sort().join(',')!=='connectionId,enabled,revision'||typeof value.enabled!=='boolean'||!(value.connectionId===null||hex(value.connectionId))||!(value.revision===null||uuid(value.revision))||((value.revision===null)!==(value.connectionId===null))||(value.revision===null&&value.enabled))fail();return {enabled:value.enabled,connectionId:value.connectionId,revision:value.revision};};
  const shops=value.shops.map(row=>{if(!row||!hex(row.shop))fail();const consent={};for(const purpose of ['transfer','capture']){const item=row.consent?.[purpose];if(!item||Object.keys(item).sort().join(',')!=='current,pending')fail();consent[purpose]={current:state(item.current),pending:item.pending===null?null:state(item.pending)};}return {shop:row.shop,consent};}).sort((a,b)=>a.shop.localeCompare(b.shop));
  if(new Set(shops.map(row=>row.shop)).size!==shops.length)fail();
  const plan={version:1,bundleHash:value.bundleHash,decision:'keep_stopped',shops};return {...plan,reviewHash:hash(plan)};
 }
function create({directory,safeStorage,readReview,authorize}){
 if(typeof directory!=='string'||!path.isAbsolute(directory)||typeof readReview!=='function'||typeof authorize!=='function')fail();
 function protect(){if(!safeStorage?.isEncryptionAvailable()||safeStorage.getSelectedStorageBackend?.()==='basic_text')fail();}
 async function review(){protect();const initial=await readReview(),plan=proposal(initial);await authorize(initial);if(JSON.stringify(proposal(await readReview()))!==JSON.stringify(plan))fail();return plan;}
 function read(commandId){protect();if(!uuid(commandId))fail();const file=path.join(directory,commandId+'.json');let stat;try{stat=fs.lstatSync(file);}catch(e){if(e.code==='ENOENT')return null;throw e;}
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size>2*1024*1024)fail();const text=fs.readFileSync(file,'utf8'),bytes=Buffer.from(text,'base64');if(bytes.toString('base64')!==text)fail();const value=JSON.parse(safeStorage.decryptString(bytes));
  if(!value||Object.keys(value).sort().join(',')!=='commandId,plan,state,version'||value.version!==1||value.commandId!==commandId||value.state!=='choice_saved'||value.plan?.decision!=='keep_stopped')fail();return value;
 }
 async function save(input){
  if(!input||Object.keys(input).sort().join(',')!=='commandId,confirmed,reviewHash'||input.confirmed!==true||!uuid(input.commandId)||!hex(input.reviewHash))fail();
  const plan=await review();if(plan.reviewHash!==input.reviewHash)fail();const expected={version:1,state:'choice_saved',commandId:input.commandId,plan};
  const existing=read(input.commandId);if(existing){if(JSON.stringify(existing)!==JSON.stringify(expected))fail();return existing;}
  fs.mkdirSync(directory,{recursive:true});let fd;try{fd=fs.openSync(path.join(directory,input.commandId+'.json'),'wx',0o600);fs.writeFileSync(fd,safeStorage.encryptString(JSON.stringify(expected)).toString('base64'));fs.fsyncSync(fd);}catch(e){if(e.code!=='EEXIST')throw e;}finally{if(fd!==undefined)fs.closeSync(fd);}
  const saved=read(input.commandId);if(JSON.stringify(saved)!==JSON.stringify(expected))fail();return saved;
 }
 async function saved(){
  const plan=await review();let stat;try{stat=fs.lstatSync(directory);}catch(e){if(e.code==='ENOENT')return null;throw e;}
  if(!stat.isDirectory()||stat.isSymbolicLink())fail();const names=fs.readdirSync(directory);
  if(!names.length)return null;if(names.length!==1||!names[0].endsWith('.json'))fail();
  const value=read(names[0].slice(0,-5));if(!value||JSON.stringify(value.plan)!==JSON.stringify(plan))fail();return value;
 }
 // Returning a saved choice is not authorization to activate a restored connector.
 return Object.freeze({review,save,saved});
}
module.exports={create,reviewPlan:proposal};
