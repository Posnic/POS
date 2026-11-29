'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{JSDOM}=require('jsdom'),create=require('../frontend/static/script/js/modules/js/books-transfers');
const tick=()=>new Promise(r=>setTimeout(r,20));
test('transfer queue requires fresh consent and checks saved receipts after a lost reply',async()=>{
 const dom=new JSDOM('<section></section>'),container=dom.window.document.querySelector('section'),calls=[];let branch='one',state='pending',lost=true;
 const row={id:'a'.repeat(64),commandId:'request',connectionId:'b'.repeat(64),revision:'c'.repeat(64),sourceId:{kind:'string',value:'<img src=x>'}};
 const view=create({container,currentScope:()=>branch,request:async(method,path,body)=>{calls.push({method,path,body});if(method==='GET')return {type:'success',data:[{...row,state,receipt:state==='received'?{}:null}]};assert.deepEqual(body,{confirmed:true,id:row.id});state='received';if(lost)throw Error('lost');return {type:'success'};}});
 try{await view.load();assert.equal(calls.length,1);assert.equal(container.querySelector('img'),null);assert.equal(container.querySelector('[data-action=send]').disabled,true);
 container.querySelector('input').click();container.querySelector('[data-action=send]').click();await tick();assert.match(container.textContent,/not confirmed/);assert.equal(container.querySelector('[data-action=send]'),null);
 container.querySelector('[data-action=refresh]').click();await tick();assert.match(container.textContent,/Receipts confirmed: 1/);assert.equal(calls.filter(r=>r.method==='POST').length,1);
 state='pending';lost=false;await view.load();container.querySelector('input').click();container.querySelector('[data-action=send]').click();await tick();assert.match(container.textContent,/Saved receipt confirmed/);
 state='pending';await view.load();container.querySelector('input').click();branch='other';container.querySelector('[data-action=send]').click();await tick();assert.equal(calls.filter(r=>r.method==='POST').length,2);
 }finally{view.close();dom.window.close();}
});
test('Arabic queue ignores detached responses',async()=>{
 const dom=new JSDOM('<section></section>'),container=dom.window.document.querySelector('section');let release;
 const view=create({container,currentScope:()=>1,language:()=> 'ar',request:()=>new Promise(r=>release=r)});
 try{const pending=view.load();assert.equal(container.dir,'rtl');view.close();release({type:'success',data:[]});await pending;assert.equal(container.textContent,'');}finally{dom.window.close();}
});

test('malformed or duplicate queue rows remove send controls',async()=>{
 const dom=new JSDOM('<section></section>'),container=dom.window.document.querySelector('section');
 const row={id:'a'.repeat(64),connectionId:'b'.repeat(64),revision:'c'.repeat(64),sourceId:{kind:'string',value:'sale'},state:'pending'};
 const view=create({container,currentScope:()=>1,request:async()=>({type:'success',data:[row,row]})});
 try{await view.load();assert.match(container.textContent,/not confirmed/);assert.equal(container.querySelector('[data-action=send]'),null);}finally{view.close();dom.window.close();}
});
