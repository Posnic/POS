'use strict';
// One shop worker. Consent/approval is supplied by the trusted host, never cached here.
function create({authorize,list,deliver,setTimer=setTimeout,clearTimer=clearTimeout}){
 if(![authorize,list,deliver,setTimer,clearTimer].every(f=>typeof f==='function'))throw Error('Dispatcher dependencies required');
 let running=false,stopping=false,timer=null,active=null,failures=0,state='stopped',delivered=0;
 const valid=grant=>grant?.enabled===true&&typeof grant.connectionId==='string'&&/^[a-f0-9]{64}$/.test(grant.connectionId)&&typeof grant.revision==='string'&&grant.revision.length>0&&grant.revision.length<=128;
 const same=(a,b)=>valid(b)&&a.connectionId===b.connectionId&&a.revision===b.revision;
 function cancelTimer(){if(timer!==null){clearTimer(timer);timer=null;}}
 function status(){return {running,state,delivered,failures,inFlight:active!==null};}
 function schedule(){if(!running||timer!==null)return;const delay=Math.min(900000,60000*2**Math.min(failures,4));timer=setTimer(()=>{timer=null;void runOnce();},delay);timer?.unref?.();}
 async function cycle(){
  try{
   state='checking';const grant=await authorize();if(!running)return;
   if(!valid(grant)){state='awaiting_opt_in';failures=0;return;}
   const rows=await list();if(!running)return;
   if(!Array.isArray(rows)||rows.length>1000)throw Error('Invalid queue');
   const seen=new Set();for(const row of rows){if(!row||typeof row.id!=='string'||! /^[a-f0-9]{64}$/.test(row.id)||seen.has(row.id)||!['pending','received'].includes(row.state)||typeof row.connectionId!=='string')throw Error('Invalid queue');seen.add(row.id);}
   const pending=rows.filter(row=>row.state==='pending'&&row.connectionId===grant.connectionId).slice(0,5);
   for(const row of pending){
    const fresh=await authorize();if(!running)return;
    if(!same(grant,fresh)){state='authorization_changed';failures=0;return;}
    state='sending';await deliver(row.id);delivered++;if(!running)return;
   }
   failures=0;state='waiting';
  }catch{failures++;state='retry_wait';}
 }
 function runOnce(){
  if(!running)return Promise.resolve(status());if(active)return active;
  cancelTimer();active=Promise.resolve().then(cycle).finally(()=>{active=null;if(!running)state='stopped';else schedule();});return active;
 }
 return Object.freeze({status,start(){if(stopping)throw Error('Wait for the dispatcher to stop');if(running)return;running=true;state='waiting';schedule();},runOnce,async stop(){stopping=true;running=false;cancelTimer();try{if(active)await active;state='stopped';return status();}finally{stopping=false;}}});
}
module.exports={create};
