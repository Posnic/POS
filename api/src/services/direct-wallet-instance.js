'use strict';
const {randomUUID}=require('node:crypto');
// A process incarnation, not installation authority. Restart/failover invalidates
// permission to start an unknown old request; saved results remain readable.
const instances=new WeakMap();
function current(app){
 if(!app||!['object','function'].includes(typeof app))throw Object.assign(Error('Server context unavailable.'),{status:503});
 if(!instances.has(app))instances.set(app,'wallet-'+randomUUID());
 return instances.get(app);
}
function requireOriginal(req){
 if(req.body?.requestVersion===undefined)return; // Older installed client protocol.
 if(req.body.requestVersion!==2||!req.body.requestId||req.body.serverInstance!==current(req.app))throw Object.assign(Error('The original server changed. Check the saved result; do not submit a replacement.'),{status:409});
}
module.exports={current,requireOriginal};
