'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {JSDOM}=require('jsdom');
const create=require('../frontend/static/script/js/modules/js/books-transfers.js');
const hex=i=>i.toString(16).padStart(64,'0');
for(const lang of ['en','ar'])test('Reopen and choose a branch without replaying an approval · '+lang,async t=>{
 const dom=new JSDOM('<main></main>');
 t.after(()=>dom.window.close());
 const {document,KeyboardEvent,Event}=dom.window;
 const q=s=>document.querySelector(s),panel='[data-role=recovery-replacement] ';
 const names=['Dubai Marina','Ajman','Deira','Sharjah','Al Quoz','Al Ain','Barsha','Jumeirah','Creek','Business Bay','Marina Mall','دبي'];
 const shops=names.map((branchName,i)=>({shop:hex(i),branchName}));
 const branches=shops.map(({shop},i)=>{
  const reviewHash=hex(100+i),workspaceId='Books';
  return {shop,workspaceId,manifestHash:hex(42),reviewHash,state:'replacement_selection_saved',
   review:{state:'reviewed_held',workspaceId,reviewHash,connections:[{branchId:String(i),licenseId:'test'}]}};
 });
 const data={state:'reviewed',bundleHash:hex(30),reviewHash:hex(31),shops,replacements:branches.slice(0,2),remainingReviews:branches.slice(2),
  recovery:{state:'prepared_held',sourceBundleHash:hex(30),manifestHash:hex(41),choiceCommandId:'12345678-1234-4234-8234-123456789012',shops:12,files:3}};
 const calls=[];
 create({container:q('main'),currentScope:()=>1,language:()=>lang,canBackup:()=>true,request:async(method,url,body)=>{
  calls.push([url,body.operation,body.shop,body.reviewHash]);
  if(url.endsWith('/review'))return {type:'success',data};
  const claim={binding:{workspaceId:'Books',commandId:'claim'},device:{licenseId:'test',branchId:'1',publicKeyHash:hex(60)}};
  return {type:'success',data:{state:'replacement_prepared_held',claim,request:{...claim.binding,status:'awaiting_owner'}}};
 }});
 async function submit(f){
  f.elements.password.value='synthetic-only';f.elements.confirmed.click();f.requestSubmit();
  await new Promise(resolve=>setImmediate(resolve));
 }
 await submit(q('[data-role=connector-recovery] form'));
 const trigger=()=>q('[data-action=recovery-branch]'),search=()=>q(panel+'input[type=search]');
 const key=k=>document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:k,bubbles:true,cancelable:true}));
 function filter(value){search().value=value;search().dispatchEvent(new Event('input'));}
 assert.equal(q(panel+'textarea'),null);
 trigger().click();assert.equal(document.querySelectorAll('[data-action=choose-branch]').length,12);
 filter('aRiN');assert.equal(document.querySelectorAll('[data-action=choose-branch]').length,2);
 key('ArrowUp');assert.match(document.activeElement.textContent,/Marina Mall/);key('Escape');
 assert.equal(document.activeElement,trigger());assert.match(trigger().textContent,/Dubai Marina/);
 trigger().click();filter('jMa');key('ArrowDown');key('Enter');
 // jsdom does not synthesize activation for native button key events.
 if(document.activeElement.dataset.action==='choose-branch')document.activeElement.click();
 assert.match(trigger().textContent,/Ajman/);
 await submit(q(panel+'form'));
 assert.deepEqual(calls[1].slice(1),['inspect',hex(1),hex(101)]);
 const old=q('[data-role=recovery-approval] form');assert.ok(old);
 trigger().click();filter('دب');key('Enter');
 assert.ok(q(panel+'textarea'));assert.equal(q('[data-role=recovery-approval]'),null);
 old.elements.password.value='synthetic-only';old.elements.confirmed.checked=true;old.onsubmit({preventDefault(){}});
 q(panel+'textarea').value='discard on switch';
 trigger().click();q('[data-action=choose-branch]').click();
 assert.equal(q(panel+'textarea'),null);assert.equal(q(panel+'input[type=password]').value,'');
 assert.equal(calls.length,2);
});
