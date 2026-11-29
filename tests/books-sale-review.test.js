'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{JSDOM}=require('jsdom'),fs=require('node:fs');
const create=require('../frontend/static/script/js/modules/js/books-sale-review'),tick=()=>new Promise(r=>setTimeout(r,20));
test('sale review queues only the reviewed revision with consent and fences changed sale',async()=>{
 const dom=new JSDOM('<section></section>'),container=dom.window.document.querySelector('section'),saleId='a'.repeat(24),calls=[];let scope='one';
 const record={sourceId:{kind:'objectId',value:saleId},revision:'b'.repeat(64),sourceJson:JSON.stringify({sourceId:{kind:'objectId',value:saleId},values:{sales_id:'SALE 1'}})};
 const view=create({container,saleId,currentScope:()=>scope,openTransfers(){},request:async(method,url,body)=>{calls.push({method,url,body});return {type:'success',data:method==='GET'?record:{...record,state:'pending'}};}});
 try{assert.equal(calls.length,0);container.querySelector('[data-action=review]').click();await tick();assert.equal(container.querySelector('[data-action=queue]').disabled,true);
 container.querySelector('input').click();container.querySelector('[data-action=queue]').click();await tick();assert.deepEqual(calls[1].body,{confirmed:true,sourceId:record.sourceId,expectedRevision:record.revision});assert.match(container.textContent,/Original retained/);
 }finally{view.close();dom.window.close();}
});
test('lost queue replies clear old confirmation and switching sale prevents dispatch',async()=>{
 const dom=new JSDOM('<section></section>'),container=dom.window.document.querySelector('section'),saleId='a'.repeat(24);let scope='one',posts=0;
 const record={sourceId:{kind:'objectId',value:saleId},revision:'b'.repeat(64),sourceJson:JSON.stringify({sourceId:{kind:'objectId',value:saleId}})};
 const view=create({container,saleId,currentScope:()=>scope,openTransfers(){},language:()=> 'ar',request:async method=>{if(method==='POST'){posts++;throw Error('lost');}return {type:'success',data:record};}});
 try{container.querySelector('[data-action=review]').click();await tick();container.querySelector('input').click();scope='other';container.querySelector('[data-action=queue]').click();await tick();assert.equal(posts,0);scope='one';container.querySelector('[data-action=queue]').click();await tick();assert.equal(posts,1);assert.equal(container.querySelector('[data-action=queue]'),null);assert.equal(container.dir,'rtl');}finally{view.close();dom.window.close();}
});
test('actual sale document mounts Books review without automatic request and keeps normal actions',()=>{
 const dom=new JSDOM('<div id="sales_doc"></div>',{runScripts:'outside-only',url:'http://localhost/#/sales/'+ 'a'.repeat(24)}),w=dom.window;w.eval(fs.readFileSync('frontend/static/script/js/jquery.min.js','utf8'));
 const source=fs.readFileSync('frontend/static/script/js/modules/js/sales.js','utf8'),start=source.indexOf('    renderSaleDoc: function'),end=source.indexOf('    searchItem:',start),method=source.slice(start,end).trim().replace(/^renderSaleDoc: /,'').replace(/,$/,'');
 let requests=0;w.electronAPI={};w.PosnicPro={local:{get:()=>''},userACL:{branch:{write:true},sales:{read:true}},i18n:{t:(_,v)=>v},restaurantSaleDetails:{render:()=>''},sales:{_openDocId:'a'.repeat(24),buildSaleSheet:()=>'<p>Normal invoice</p>'},get(){requests++;}};
 w.eval(fs.readFileSync('frontend/static/script/js/modules/js/books-sale-review.js','utf8'));const render=w.eval('('+method+')');
 try{render({_id:'a'.repeat(24)});assert.ok(w.document.getElementById('books_sale_review'));assert.match(w.document.body.textContent,/Normal invoice/);assert.match(w.document.body.textContent,/Print/);assert.equal(requests,0);w.PosnicPro.userACL.sales.read=false;render({_id:'a'.repeat(24)});assert.equal(w.document.getElementById('books_sale_review'),null);}finally{w.close();}
});

test('late sale success or failure cannot overwrite the newly selected document',()=>{
 const dom=new JSDOM('<div id="sales_doc"></div>',{runScripts:'outside-only',url:'http://localhost'}),w=dom.window;w.eval(fs.readFileSync('frontend/static/script/js/jquery.min.js','utf8'));
 const source=fs.readFileSync('frontend/static/script/js/modules/js/sales.js','utf8'),start=source.indexOf('    openDoc: function'),end=source.indexOf('    closeDoc:',start),method=source.slice(start,end).trim().replace(/^openDoc: /,'').replace(/,$/,'');const callbacks=[],rendered=[];
 w.hasher={setHash(){}};w.PosnicPro={masterDetail:{inSplit:()=>true},sales:{renderSaleDoc:d=>rendered.push(d)},get:(url,ok,fail)=>callbacks.push({ok,fail}),ACLForModule(){}};
 const open=w.eval('('+method+')');try{open('a'.repeat(24));open('b'.repeat(24));callbacks[0].ok({type:'success',data:{id:'old'}});callbacks[0].fail();assert.equal(rendered.length,0);callbacks[1].ok({type:'success',data:{id:'current'}});assert.equal(rendered[0].id,'current');}finally{w.close();}
});
