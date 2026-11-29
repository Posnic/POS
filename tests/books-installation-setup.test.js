'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{JSDOM}=require('jsdom');
const create=require('../frontend/static/script/js/modules/js/books-installation-setup');
const prepared={type:'success',data:{state:'prepared',authority:'books-11111111-1111-4111-8111-111111111111'}};
function fixture(lang='en'){
 const dom=new JSDOM('<main></main>'),container=dom.window.document.querySelector('main'),calls=[];let scope='original',reply=async()=>({type:'success',data:{state:'unprepared'}});
 const view=create({container,currentScope:()=>scope,language:()=>lang,request:async(...args)=>{calls.push(args);return reply(...args);}});
 return {dom,container,calls,view,setReply:f=>reply=f,switch:()=>scope='other'};
}
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
test('preparation needs consent and lost replies allow only read-only recovery',async()=>{
 const f=fixture();try{
 await f.view.load();assert.equal(f.calls.length,1);let button=f.container.querySelector('[data-action=prepare]');assert.equal(button.disabled,true);button.click();assert.equal(f.calls.length,1);
 f.container.querySelector('input').click();f.setReply(async()=>{throw Error('lost');});f.container.querySelector('[data-action=prepare]').click();await tick();assert.deepEqual(f.calls[1],['POST','books-installation',{confirmed:true}]);
 assert.equal(f.container.querySelector('[data-action=prepare]'),null);f.setReply(async()=>prepared);await f.view.load();assert.equal(f.calls.at(-1)[0],'GET');assert.match(f.container.textContent,/not enabled yet/);
 }finally{f.dom.window.close();}
});
test('Arabic error states never offer reset or a replacement identity',async()=>{
 const f=fixture('ar');try{
 for(const code of ['identity_unavailable','restart_required','access_denied']){
 f.setReply(async()=>({type:'error',code}));await f.view.load();assert.equal(f.container.dir,'rtl');assert.equal(f.container.querySelector('[data-action=prepare]'),null);
 }
 }finally{f.dom.window.close();}
});
test('account changes and closed views ignore late results and cannot prepare',async()=>{
 const f=fixture();try{
 let release;f.setReply(()=>new Promise(resolve=>release=resolve));const loading=f.view.load();f.switch();release({type:'success',data:{state:'unprepared'}});await loading;
 await f.view.load();assert.equal(f.calls.length,1);assert.equal(f.container.querySelector('[data-action=prepare]'),null);
 f.view.close();assert.equal(f.container.childNodes.length,0);
 }finally{f.dom.window.close();}
});
