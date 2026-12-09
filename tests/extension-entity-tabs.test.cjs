'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {JSDOM}=require('jsdom');
function setup(contributions){
 const dom=new JSDOM('<main><section id="normal">Normal records</section></main>',{runScripts:'outside-only',url:'https://example.test'});
 const w=dom.window;let branch='shop-a';
 w.PosnicPro={local:{get:()=>branch},request:(p,ok)=>ok({context:{slot:'sales.list',ids:[]},contributions})};
 w.eval(fs.readFileSync('frontend/static/script/js/modules/js/extensions.js','utf8'));
 return {dom,w,changeShop:()=>{branch='shop-b';}};
}
test('no installed contribution leaves the normal list unchanged',async()=>{
 const {dom,w}=setup([]);try{await w.PosnicPro.extensions.mountEntityTabs(w.document.querySelector('main'),'sales.list',[],'Sales');assert.equal(w.document.querySelectorAll('button').length,0);assert.equal(w.document.getElementById('normal').hidden,false);}finally{dom.window.close();}
});
test('extension and normal records occupy separate tabs and stale shop clicks do nothing',async()=>{
 const {dom,w,changeShop}=setup([{extensionId:'example.orders',label:'External orders'}]);try{
 let opened=0;w.PosnicPro.extensions.showDetails=async(id,options)=>{opened++;assert.equal(id,'example.orders');assert.equal(options.entityContext.slot,'sales.list');};
 const root=w.document.querySelector('main');await w.PosnicPro.extensions.mountEntityTabs(root,'sales.list',[],'Sales');
 const buttons=w.document.querySelectorAll('button');await buttons[1].onclick();assert.equal(opened,1);assert.equal(w.document.getElementById('normal').hidden,true);
 buttons[0].onclick();assert.equal(w.document.getElementById('normal').hidden,false);
 changeShop();await buttons[1].onclick();assert.equal(opened,1);
 }finally{dom.window.close();}
});
