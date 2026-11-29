'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{JSDOM}=require('jsdom'),{randomUUID}=require('node:crypto'),baseCreate=require('../frontend/static/script/js/modules/js/books-automatic-transfers');
const tick=()=>new Promise(r=>setTimeout(r,25));
for(const mode of ['transfer','capture']){
const create=options=>baseCreate({...options,mode});
test('automatic preference retains original after lost reply, reopens and disables without connection lookup',async()=>{
 const dom=new JSDOM('<section></section>',{url:'http://localhost'}),container=dom.window.document.querySelector('section');let scope='one',saved={enabled:false,connectionId:null,revision:null},lost=true;const calls=[];
 const request=async(method,url,body)=>{calls.push({method,url,body});if(!url.endsWith('/check'))assert.equal(url,'books-pairing/'+(mode==='capture'?'capture-consent':'source-consent'));if(url.endsWith('/check'))return {type:'success',data:{status:'approved',connectionId:'a'.repeat(64)}};if(method==='GET')return {type:'success',data:saved};saved={enabled:body.enabled,connectionId:body.connectionId,revision:body.commandId};if(lost){lost=false;throw Error('lost');}return {type:'success',data:{original:saved,current:saved}};};
 const mount=()=>create({container,currentScope:()=>scope,request,randomUUID});let view=mount();const click=async id=>{container.querySelector('[data-action='+id+']').click();await tick();};
 try{await view.load();await click('review');assert.equal(container.querySelector('[data-action=enable]').disabled,true);container.querySelector('input').click();await click('enable');assert.ok(container.querySelector('[data-action=retry]'));const original=JSON.parse(dom.window.localStorage.getItem(dom.window.localStorage.key(0)));assert.equal(original.commandId,saved.revision);
 view.close();view=mount();await view.load();assert.equal(dom.window.localStorage.length,0);assert.match(container.textContent,/preference: on/);await click('disable');assert.equal(saved.enabled,false);assert.equal(calls.filter(c=>c.url.endsWith('/check')).length,1);
 await click('review');container.querySelector('input').click();scope='other';await click('enable');assert.equal(saved.enabled,false);
 }finally{view.close();dom.window.close();}
});
test('unreadable pending state blocks changes; Arabic view ignores detached responses',async()=>{
 const dom=new JSDOM('<section></section>',{url:'http://localhost'}),container=dom.window.document.querySelector('section');dom.window.localStorage.setItem((mode==='capture'?'books.automatic-capture.request:':'books.automatic-transfer.request:')+JSON.stringify('one'),'broken');let calls=0;
 let view=create({container,currentScope:()=> 'one',request:async()=>{calls++;},randomUUID,language:()=> 'ar'});
 try{await view.load();assert.equal(calls,0);assert.equal(container.querySelector('[data-action=enable]'),null);assert.equal(container.dir,'rtl');view.close();dom.window.localStorage.clear();let release;view=create({container,currentScope:()=> 'one',request:()=>new Promise(r=>release=r)});const running=view.load();view.close();release({type:'success',data:{enabled:false,connectionId:null,revision:null}});await running;assert.equal(container.textContent,'');}finally{view.close();dom.window.close();}
});
test('unsent original retries unchanged and storage failure prevents transmission',async()=>{
 const dom=new JSDOM('<section></section>',{url:'http://localhost'}),container=dom.window.document.querySelector('section');let fail=true,posts=[],saved={enabled:false,connectionId:null,revision:null};
 const request=async(method,url,body)=>{if(url.endsWith('/check'))return {type:'success',data:{status:'approved',connectionId:'a'.repeat(64)}};if(method==='GET')return {type:'success',data:saved};posts.push(body);if(fail)throw Error();saved={enabled:body.enabled,connectionId:body.connectionId,revision:body.commandId};return {type:'success',data:{original:saved,current:saved}};};
 const options={container,currentScope:()=> 'one',request,randomUUID};let view=create(options);const click=async action=>{container.querySelector('[data-action='+action+']').click();await tick();};
 try{await view.load();await click('review');container.querySelector('input').click();await click('enable');await click('refresh');assert.ok(container.querySelector('[data-action=retry]'));fail=false;await click('retry');assert.equal(posts.length,2);assert.deepEqual(posts[0],posts[1]);view.close();saved={enabled:false,connectionId:null,revision:null};view=create({...options,storage:{getItem:()=>null,setItem(){throw Error('full');}}});await view.load();await click('review');container.querySelector('input').click();await click('enable');assert.equal(posts.length,2);
 }finally{view.close();dom.window.close();}
});

}
