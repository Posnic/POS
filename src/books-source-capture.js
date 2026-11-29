'use strict';
const {createHash}=require('node:crypto');

// A bounded scan of CURRENT evidence, not a change log. One instance per trusted
// shop scope. Restart deliberately rescans: enqueue must retain exact originals
// idempotently before a page can advance. No cursor is trusted as delivery proof.
function create({authorize,readPage,enqueue}){
 if(![authorize,readPage,enqueue].every(fn=>typeof fn==='function'))throw Error('Capture dependencies required');
 let cursor=null,bound=null,active=null,closed=false,state='idle',retained=0,scans=0;
 const valid=g=>g?.capture===true&&typeof g.connectionId==='string'&&/^[a-f0-9]{64}$/.test(g.connectionId)&&typeof g.revision==='string'&&g.revision.length>0&&g.revision.length<=128;
 const same=(a,b)=>valid(b)&&a.connectionId===b.connectionId&&a.revision===b.revision;
 const status=()=>({state,retained,scans,inFlight:active!==null,closed});
 async function allowed(grant){return !closed&&same(grant,await authorize())&&!closed;}
 function checkPage(page){
  if(page?.schema!=='posnic.sale-source-page.v1'||!Array.isArray(page.data)||page.data.length>25||page.meta?.count!==page.data.length||!(page.meta.next_cursor===null||typeof page.meta.next_cursor==='string'&&/^[A-Za-z0-9_-]{1,2048}$/.test(page.meta.next_cursor))||page.meta.next_cursor!==null&&(!page.data.length||page.meta.next_cursor===cursor))throw Error('Invalid capture page');
  const seen=new Set();for(const record of page.data){
   const id=record?.sourceId;
   if(!id||!['objectId','string'].includes(id.kind)||typeof id.value!=='string'||!id.value||id.value.length>256||id.kind==='objectId'&&!/^[a-f0-9]{24}$/.test(id.value)||typeof record.sourceJson!=='string'||Buffer.byteLength(record.sourceJson)>262144||createHash('sha256').update(record.sourceJson).digest('hex')!==record.revision)throw Error('Invalid source');
   const source=JSON.parse(record.sourceJson),key=JSON.stringify([id.kind,id.value]);
   if(source.sourceId?.kind!==id.kind||source.sourceId.value!==id.value||seen.has(key))throw Error('Invalid source identity');seen.add(key);
  }
 }
 async function pass(){
  try{
   state='checking';const grant=await authorize();if(closed)return;
   if(!valid(grant)){state='awaiting_opt_in';return;}
   if(!same(grant,bound)){cursor=null;bound={...grant};}
   const page=await readPage({cursor,limit:25});checkPage(page);
   for(const record of page.data){
    if(!await allowed(grant)){state='authorization_changed';return;}
    state='retaining';const saved=await enqueue(record,grant);
    if(saved?.connectionId!==grant.connectionId||saved.sourceId?.kind!==record.sourceId.kind||saved.sourceId.value!==record.sourceId.value||saved.revision!==record.revision||!['pending','received'].includes(saved.state))throw Error('Original not confirmed');
    retained++;
   }
   if(!await allowed(grant)){state='authorization_changed';return;}
   cursor=page.meta.next_cursor;if(cursor===null)scans++;state='waiting';
  }catch{state='needs_attention';}
 }
 return Object.freeze({status,runOnce(){if(closed)return Promise.resolve(status());if(active)return active;active=Promise.resolve().then(pass).finally(()=>{active=null;if(closed)state='stopped';});return active;},async stop(){closed=true;if(active)await active;state='stopped';return status();}});
}
module.exports={create};
