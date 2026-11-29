'use strict';
// Restartable scheduler around the terminal, drainable capture pass.
function create({createCapture,setTimer=setTimeout,clearTimer=clearTimeout}){
 let capture=null,running=false,stopping=null,timer=null,active=null,failures=0;
 const status=()=>({...capture?.status(),running,failures,inFlight:active!==null});
 function cancel(){if(timer!==null){clearTimer(timer);timer=null;}}
 function schedule(){if(!running||timer!==null)return;timer=setTimer(()=>{timer=null;void runOnce();},Math.min(900000,60000*2**Math.min(failures,4)));timer?.unref?.();}
 function runOnce(){if(!running)return Promise.resolve(status());if(active)return active;cancel();active=Promise.resolve().then(()=>capture.runOnce()).then(()=>{failures=capture.status().state==='needs_attention'?failures+1:0;}).catch(()=>{failures++;}).finally(()=>{active=null;schedule();});return active;}
 return Object.freeze({status,runOnce,start(){if(stopping)throw Error('Wait for capture to stop');if(running)return;capture=createCapture();failures=0;running=true;schedule();},stop(){if(stopping)return stopping;running=false;cancel();stopping=(async()=>{await capture?.stop();if(active)await active;})().finally(()=>{stopping=null;});return stopping;}});
}
module.exports={create};
