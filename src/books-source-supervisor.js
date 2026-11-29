'use strict';
// Installation-owned workers. A restart re-reads consent; it never creates consent.
function create({readConsent,createWorker}){
 const entries=new Map();let started=false,closed=false,stopping=null;
 const key=scope=>JSON.stringify([scope.databaseName,scope.licenseId,scope.branchId]);
 function reconcile(scope){
  if(closed)return Promise.resolve();
  const id=key(scope);let entry=entries.get(id);
  if(!entry){if(entries.size>=1000)return Promise.reject(Error('Worker capacity reached'));entry={scope:Object.freeze({...scope}),worker:null,chain:Promise.resolve()};entries.set(id,entry);}
  entry.chain=entry.chain.catch(()=>{}).then(async()=>{
   if(closed||!started)return;
   let consent;try{consent=readConsent(entry.scope);}catch{await entry.worker?.stop();throw Error('Consent unavailable');}
   if(consent.enabled!==true){await entry.worker?.stop();return;}
   if(!entry.worker)entry.worker=createWorker(entry.scope);
   entry.worker.start();
  });return entry.chain;
 }
 return Object.freeze({
  async start(scopes){if(closed)throw Error('Supervisor stopped');started=true;return Promise.allSettled(scopes.map(reconcile));},
  reconcile,
  stop(){if(stopping)return stopping;closed=true;started=false;stopping=Promise.all([...entries.values()].map(async entry=>{await entry.chain.catch(()=>{});await entry.worker?.stop();}));return stopping;},
  status(){return {started,closed,workers:[...entries.values()].filter(e=>e.worker).map(e=>({scope:e.scope,...e.worker.status()}))};}
 });
}
module.exports={create};
