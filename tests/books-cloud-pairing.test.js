'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{JSDOM}=require('jsdom');
const create=require('../frontend/static/script/js/modules/js/books-cloud-pairing');
const tick=()=>new Promise(r=>setTimeout(r,10));
test('pairing requires consent, recovers original after lost reply, and fences branch changes',async()=>{
 const dom=new JSDOM('<section></section>'),container=dom.window.document.querySelector('section');
 let branch='a',saved='empty',lost=false;const calls=[];
 const view=create({container,currentScope:()=>branch,request:async(method,url,body)=>{
  calls.push({method,url,body});if(method==='GET')return {type:'success',data:{shop:{licenseId:'shop',branchId:'branch'},identity:{publicKeyHash:'fingerprint'},request:{status:saved}}};
  if(url.endsWith('/prepare')){saved='pending';if(lost)throw Error('lost');return {type:'success'};}
  return {type:'success',data:{status:'awaiting_owner'}};
 }});
 try{
  await view.load();assert.equal(calls.length,1);assert.equal(container.querySelector('[data-action=prepare]').disabled,true);
  container.querySelector('textarea').value='{"issuer":"https://books.test"}';container.querySelector('input').click();lost=true;container.querySelector('[data-action=prepare]').click();await tick();
  assert.match(container.textContent,/reply is not confirmed/);assert.equal(calls.filter(c=>c.method==='POST').length,1);
  container.querySelector('[data-action=local]').click();await tick();assert.match(container.textContent,/Original invitation saved/);
  container.querySelector('[data-action=submit]').click();await tick();assert.match(container.textContent,/compare the shop/);
  assert.equal(calls.filter(c=>c.method==='POST').length,2);assert.match(container.textContent,/fingerprint/);
  branch='other';container.querySelector('[data-action=remote]').click();await tick();assert.equal(calls.filter(c=>c.method==='POST').length,2);
 }finally{view.close();dom.window.close();}
});
test('Arabic view rejects malformed invitations and ignores detached results',async()=>{
 const dom=new JSDOM('<section></section>'),container=dom.window.document.querySelector('section');let resolve,calls=0;
 const view=create({container,currentScope:()=>1,language:()=> 'ar',request:async()=>{calls++;return calls===1?{type:'success',data:{request:{status:'empty'}}}:new Promise(r=>resolve=r);}});
 try{await view.load();assert.equal(container.dir,'rtl');container.querySelector('textarea').value='invalid';container.querySelector('input').click();container.querySelector('[data-action=prepare]').click();await tick();assert.equal(calls,1);
 const pending=view.load();view.close();resolve({type:'success',data:{request:{status:'pending'}}});await pending;assert.equal(container.textContent,'');
 }finally{dom.window.close();}
});
