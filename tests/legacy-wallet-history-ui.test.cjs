'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{JSDOM}=require('jsdom');
const create=require('../frontend/static/script/js/modules/js/legacy-wallet-history');
const row={id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',customer:'Customer',sales:[{id:'sale',reference:'INV-42'}],requestedAt:'2026-11-29T10:00:00Z'};
const reply=(rows=[row],page=1,total=rows.length)=>({type:'success',data:{rows,page,total,pageSize:20}});
function fixture(){const dom=new JSDOM('<main></main>'),container=dom.window.document.querySelector('main'),pending=[];let scope='one';
 const screen=create({container,customerId:'c'.repeat(24),currentScope:()=>scope,request:(method,url)=>new Promise((resolve,reject)=>pending.push({method,url,resolve,reject})),detail:()=>({load(){},close(){}})});
 const search=(q,date='')=>{container.querySelector('input[type=search]').value=q;container.querySelector('input[type=date]').value=date;container.querySelector('form').dispatchEvent(new dom.window.Event('submit',{cancelable:true}));};
 return {dom,container,pending,screen,search,switchScope(){scope='two';}};
}
const settle=()=>new Promise(resolve=>setImmediate(resolve));
test('new search wins over an older result and older failure',async()=>{
 const f=fixture();try{const initial=f.screen.load();f.search('new');f.pending[1].resolve(reply([{...row,customer:'New'}]));await settle();f.pending[0].resolve(reply([{...row,customer:'Old'}]));await initial;
 assert.match(f.container.textContent,/New/);assert.doesNotMatch(f.container.textContent,/Old/);
 const old=f.screen.load();f.search('latest');f.pending[3].resolve(reply([{...row,customer:'Latest'}]));await settle();f.pending[2].reject(Error('offline'));await old;assert.match(f.container.textContent,/Latest/);assert.doesNotMatch(f.container.textContent,/Cannot read/);
 }finally{f.screen.close();f.dom.window.close();}
});
test('pagination retains applied filters and clear returns to unfiltered page one',async()=>{
 const f=fixture();try{f.search('Customer','2026-11-29');f.pending[0].resolve(reply([row],1,25));await settle();
 [...f.container.querySelectorAll('button')].find(b=>b.textContent==='Next').click();const params=new URL('http://test/'+f.pending[1].url).searchParams;assert.equal(params.get('q'),'Customer');assert.equal(params.get('date'),'2026-11-29');assert.equal(params.get('page'),'2');
 f.pending[1].resolve(reply([row],2,25));await settle();[...f.container.querySelectorAll('button')].find(b=>b.textContent==='Clear').click();const clear=new URL('http://test/'+f.pending[2].url).searchParams;assert.equal(clear.get('q'),'');assert.equal(clear.get('date'),'');assert.equal(clear.get('page'),'1');f.pending[2].resolve(reply());await settle();
 }finally{f.screen.close();f.dom.window.close();}
});
test('failed refresh removes previously available rows',async()=>{
 const f=fixture();try{const first=f.screen.load();f.pending[0].resolve(reply());await first;const second=f.screen.load();f.pending[1].reject(Error('offline'));await second;assert.doesNotMatch(f.container.textContent,/INV-42/);assert.match(f.container.textContent,/Cannot read/);
 }finally{f.screen.close();f.dom.window.close();}
});
test('late result from another scope clears its own panel',async()=>{
 const f=fixture();try{const pending=f.screen.load();f.switchScope();f.pending[0].resolve(reply());await pending;assert.equal(f.container.textContent,'');}finally{f.screen.close();f.dom.window.close();}
});
test('closed panel cannot erase a replacement when a response arrives',async()=>{
 const f=fixture();try{const pending=f.screen.load();f.screen.close();f.container.textContent='Replacement';f.pending[0].resolve(reply());await pending;assert.equal(f.container.textContent,'Replacement');}finally{f.dom.window.close();}
});

test('actual customer handler passes customer and branch context with GET only',async()=>{
 const fs=require('node:fs'),vm=require('node:vm');const source=fs.readFileSync(require('node:path').join(__dirname,'../frontend/static/script/js/modules/js/customers.js'),'utf8');
 const start=source.indexOf('    openWalletHistory: function'),end=source.indexOf('    partialy_checkbox:',start);
 const dom=new JSDOM('<div id="customer_wallet_doc_history" hidden></div>');let args,loaded=0,calls=0;
 const P={userACL:{customer:{write:true}},local:{get:key=>key},closesalesdetails:{},get(params,resolve){calls++;assert.equal(params.url,'wallet-settlements?customer=x');resolve({type:'success'});}};
 const context={PosnicPro:P,document:dom.window.document,window:{createLegacyWalletHistory:options=>{args=options;return {load(){loaded++;},close(){}};}},currentHash:'customers/'+ 'c'.repeat(24),API_URL:'local'};
 try{P.closesalesdetails=vm.runInNewContext('({'+source.slice(start,end)+'})',context);P.closesalesdetails.openWalletHistory();assert.equal(loaded,1);assert.equal(args.customerId,'c'.repeat(24));assert.equal(dom.window.document.querySelector('div').hidden,false);await args.request('GET','wallet-settlements?customer=x');assert.equal(calls,1);const before=JSON.stringify(args.currentScope());context.currentHash='customers/'+ 'd'.repeat(24);assert.notEqual(JSON.stringify(args.currentScope()),before);P.userACL.customer.write=false;P.closesalesdetails.openWalletHistory();assert.equal(loaded,1);}finally{dom.window.close();}
});
