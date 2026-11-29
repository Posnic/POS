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


test('capacity display is read-only, preserves pending send controls on failure and clears stale usage after reread',async()=>{
 const dom=new JSDOM('<section></section>'),container=dom.window.document.querySelector('section'),calls=[];let bad=false;
 const row={id:'a'.repeat(64),connectionId:'b'.repeat(64),revision:'c'.repeat(64),sourceId:{kind:'string',value:'sale'},state:'pending'};
 const usage={originals:1000,pending:1,storedBytes:4000,reservedReceiptBytes:32768,limits:{originals:1000,bytes:67108864,originalBytes:4194304,receiptBytes:32768}};
 const view=create({container,currentScope:()=>1,request:async(method,url)=>{calls.push({method,url});return {type:'success',data:url.endsWith('source-capacity')?(bad?{...usage,reservedReceiptBytes:-1}:usage):[row]};}});
 const capacity=async()=>{container.querySelector('[data-action=capacity]').click();await tick();};
 try{await view.load();assert.equal(calls.length,1);await capacity();assert.match(container.textContent,/at its limit/);assert.equal(container.querySelector('[data-action=send]').disabled,true);assert.ok(container.querySelector('[data-role=capacity]'));
  bad=true;await capacity();assert.match(container.textContent,/Storage could not be confirmed/);assert.ok(container.querySelector('[data-action=send]'));assert.equal(calls.every(r=>r.method==='GET'),true);
  bad=false;await capacity();await view.load();assert.equal(container.querySelector('[data-role=capacity]'),null);
 }finally{view.close();dom.window.close();}
});
test('evidence export validates passwords, clears them before request and preserves queue on lost replies',async()=>{
 const dom=new JSDOM('<section></section>'),container=dom.window.document.querySelector('section'),calls=[];let mode='success',release;
 const row={id:'a'.repeat(64),connectionId:'b'.repeat(64),revision:'c'.repeat(64),sourceId:{kind:'string',value:'sale'},state:'pending'};
 const view=create({container,currentScope:()=>1,request:async(method,url,body)=>{if(method==='GET')return {type:'success',data:[row]};calls.push({method,url,body});if(mode==='lost')throw Error('lost');if(mode==='pending')return new Promise(r=>release=r);return {type:'success',data:mode==='cancel'?{state:'cancelled'}:{state:'verified',originals:1,pending:1,bytes:100,sha256:'a'.repeat(64)}};}});
 const submit=async(repeat='test-password-only')=>{const form=container.querySelector('[data-role=export] form');form.elements.password.value='test-password-only';form.elements.repeat.value=repeat;form.dispatchEvent(new dom.window.Event('submit',{cancelable:true}));await tick();};
 try{await view.load();await submit('different-password');assert.equal(calls.length,0);
 await submit();assert.match(container.textContent,/reopened and verified/);assert.equal(calls.length,1);assert.equal(calls[0].url,'books-pairing/source-evidence/export');assert.deepEqual(calls[0].body,{confirmed:true,passphrase:'test-password-only'});assert.equal(container.querySelector('input[type=password]').value,'');
 mode='cancel';await submit();assert.match(container.textContent,/Cancelled/);
 mode='lost';await submit();assert.match(container.textContent,/export could not be confirmed/);assert.ok(container.querySelector('[data-action=send]'));assert.equal(calls.length,3);
 mode='pending';await submit();assert.equal(container.querySelector('input[type=password]').value,'');view.close();release({type:'success',data:{state:'cancelled'}});await tick();assert.equal(container.textContent,'');
 }finally{view.close();dom.window.close();}
});
test('retention requires fresh review and consent, then recovers a lost result from the same archive',async()=>{
 const dom=new JSDOM('<section></section>'),container=dom.window.document.querySelector('section'),calls=[];let failed=false,complete=false;
 const id='a'.repeat(64),archiveHash='b'.repeat(64),reviewHash='c'.repeat(64),review=()=>({state:'reviewed',archiveHash,reviewHash,eligible:complete?[]:[{id}],pendingKept:1,missingFromArchive:0,archivePending:0,recovery:failed?[{id,state:complete?'retained_in_archive':'cleanup_pending'}]:[]});
 const view=create({container,currentScope:()=>1,request:async(method,url,body)=>{calls.push({method,url,body});if(method==='GET')return {type:'success',data:[]};if(url.endsWith('/review'))return {type:'success',data:review()};if(url.endsWith('/apply')){failed=true;throw Error('lost reply');}if(url.endsWith('/resume')){complete=true;return {type:'success',data:{state:'retained',archiveHash,ids:[id]}};}throw Error('unexpected');}});
 const form=()=>container.querySelector('[data-role=retention] form');const submit=async()=>{form().elements.password.value='test-password-only';form().dispatchEvent(new dom.window.Event('submit',{cancelable:true}));await tick();};
 try{await view.load();await submit();assert.match(container.textContent,/Ready for cleanup: 1/);assert.equal(form().querySelector('button').disabled,true);assert.equal(form().elements.password.value,'');
  await submit();assert.equal(calls.filter(c=>c.url.endsWith('/apply')).length,0);
  form().elements.confirmed.click();await submit();assert.match(container.textContent,/Cleanup is not confirmed/);assert.equal(calls.filter(c=>c.url.endsWith('/apply')).length,1);
  await submit();assert.match(container.textContent,/Unfinished cleanup: 1/);form().elements.confirmed.click();await submit();assert.match(container.textContent,/cleanup confirmed/);
  assert.deepEqual(calls.find(c=>c.url.endsWith('/resume')).body,{confirmed:true,passphrase:'test-password-only',archiveHash,ids:[id]});
  await submit();assert.match(container.textContent,/Already retained in archive: 1/);assert.equal(form().querySelector('button').disabled,true);
 }finally{view.close();dom.window.close();}
});

test('connector backup is owner-only, requires matching password and clears secrets on every result',async()=>{
 const dom=new JSDOM('<section></section>'),container=dom.window.document.querySelector('section');let owner=false,mode='success',calls=0;
 const view=create({container,canBackup:()=>owner,currentScope:()=>1,request:async(method,url,body)=>{if(method==='GET')return {type:'success',data:[]};calls++;assert.ok(['books-pairing/connector-backup/export','books-pairing/connector-backup/check'].includes(url));assert.deepEqual(body,{confirmed:true,passphrase:'long-test-password-only'});assert.equal(container.querySelector('[data-role=connector-backup] input[type=password]').value,'');if(mode==='lost')throw Error('lost');return {type:'success',data:mode==='cancel'?{state:'cancelled'}:{state:'verified',files:4,shops:2,bytes:200,sha256:'a'.repeat(64)}};}});
 const form=()=>container.querySelector('[data-role=connector-backup] form');
 const submit=async(repeat='long-test-password-only',confirmed=true)=>{form().elements.password.value='long-test-password-only';form().elements.repeat.value=repeat;form().elements.confirmed.checked=confirmed;form().dispatchEvent(new dom.window.Event('submit',{cancelable:true}));await tick();};
 try{
  await view.load();assert.equal(form(),null);owner=true;await view.load();await submit('different');assert.equal(calls,0);await submit(undefined,false);assert.equal(calls,0);
  await submit();assert.match(container.textContent,/Backup saved, reopened and verified. Shops: 2/);assert.equal(form().elements.password.value,'');assert.equal(form().elements.confirmed.checked,false);
  mode='cancel';await submit();assert.match(container.textContent,/Cancelled. No backup saved/);
  mode='lost';await submit();assert.match(container.textContent,/Backup is not confirmed/);assert.equal(calls,3);
  mode='success';const selector=form().elements.operation;selector.value='check';selector.dispatchEvent(new dom.window.Event('change'));assert.equal(form().elements.repeat,undefined);form().elements.password.value='long-test-password-only';form().elements.confirmed.checked=true;form().dispatchEvent(new dom.window.Event('submit',{cancelable:true}));await tick();assert.match(container.textContent,/Saved backup verified/);assert.equal(calls,4);
  owner=false;form().dispatchEvent(new dom.window.Event('submit',{cancelable:true}));await tick();assert.equal(calls,4);
 }finally{view.close();dom.window.close();}
});

test('older backup shop confirmation needs fresh owner consent and does not send invitation data',async()=>{
 const dom=new JSDOM('<section></section>'),container=dom.window.document.querySelector('section');let calls=0;
 const view=create({container,canBackup:()=>true,currentScope:()=>1,request:async(method,url,body)=>{calls++;assert.equal(url,'books-pairing/connector-backup/confirm-scope');assert.deepEqual(body,{confirmed:true});return {type:'success',data:{state:'confirmed'}};}});
 try{const button=container.querySelector('[data-action=backup-confirm-scope]');assert.equal(button.disabled,true);button.click();assert.equal(calls,0);button.parentElement.querySelector('input[type=checkbox]').click();button.click();await tick();assert.equal(calls,1);assert.match(container.textContent,/Original pairing unchanged/);assert.equal(container.querySelector('[data-action=backup-confirm-scope]').disabled,true);}finally{view.close();dom.window.close();}
});
