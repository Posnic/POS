 'use strict';
// Derive a disabled working manifest. Original encrypted evidence is never edited.
// Caller must freshly authorize the saved choice; this does not activate a restore.
const crypto=require('node:crypto'),backup=require('./books-connector-backup');
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
function fail(){throw Object.assign(new Error('Disabled recovery copy could not be prepared'),{code:'books_recovery_transform_invalid'});}
function derive(bytes,passphrase,choice){
 const bundle=backup.open(bytes,passphrase),plan=choice?.plan;
 if(!choice||choice.version!==1||choice.state!=='choice_saved'||!uuid(choice.commandId)||!plan||plan.version!==1||plan.decision!=='keep_stopped'||plan.bundleHash!==hash(bytes)||!Array.isArray(plan.shops))fail();
 const {reviewHash,...reviewed}=plan;if(hash(JSON.stringify(reviewed))!==reviewHash)fail();
 const files=new Map(bundle.files.map(row=>[row.path,{...row}])),shops=new Set(bundle.files.filter(row=>row.path.startsWith('shops/')).map(row=>row.path.split('/')[1])),seen=new Set();
 const state=row=>{const last=row?.history?.at(-1);return last?{enabled:last.enabled,connectionId:last.connectionId,revision:last.commandId}:{enabled:false,connectionId:null,revision:null};};
 for(const selected of plan.shops){
  if(!shops.has(selected.shop)||seen.has(selected.shop))fail();seen.add(selected.shop);
  for(const purpose of ['transfer','capture']){
   const file='shops/'+selected.shop+'/books-'+(purpose==='capture'?'capture':'source')+'-consent.json',current=files.has(file)?JSON.parse(files.get(file).text):null,pending=files.has(file+'.pending')?JSON.parse(files.get(file+'.pending').text):null,review=selected.consent?.[purpose];
   if(!review||JSON.stringify(state(current))!==JSON.stringify(review.current)||JSON.stringify(pending?state(pending):null)!==JSON.stringify(review.pending))fail();
   if(pending&&(JSON.stringify(current?.history||[])!==JSON.stringify(pending.history)&&JSON.stringify(current?.history||[])!==JSON.stringify(pending.history.slice(0,-1))))fail();
   const target=pending||current;if(!target)continue;
   if(!Array.isArray(target.history)||target.history.length>1000)fail();let revision=null;const commands=new Set();
   for(const item of target.history){if(!item||Object.keys(item).sort().join(',')!=='commandId,connectionId,enabled,expectedRevision'||!uuid(item.commandId)||commands.has(item.commandId)||item.expectedRevision!==revision||typeof item.enabled!=='boolean'||typeof item.connectionId!=='string'||!/^[a-f0-9]{64}$/.test(item.connectionId))fail();commands.add(item.commandId);revision=item.commandId;}
   const last=target.history.at(-1);
   if(last?.enabled){
    if(target.history.length>=1000)fail();const digest=hash(JSON.stringify([choice.commandId,selected.shop,purpose]));
    const commandId=digest.slice(0,8)+'-'+digest.slice(8,12)+'-4'+digest.slice(13,16)+'-8'+digest.slice(17,20)+'-'+digest.slice(20,32);
    if(commands.has(commandId))fail();target.history.push({commandId,connectionId:last.connectionId,enabled:false,expectedRevision:last.commandId});
   }
   const text=JSON.stringify(target);files.set(file,{path:file,kind:'record',text,sha256:hash(text)});files.delete(file+'.pending');
  }
 }
 if(seen.size!==shops.size)fail();return backup.validate({version:1,files:[...files.values()].sort((a,b)=>a.path.localeCompare(b.path))});
}
module.exports={derive};
