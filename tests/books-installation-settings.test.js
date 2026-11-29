'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),{JSDOM}=require('jsdom'),jquery=require('jquery');
const tick=()=>new Promise(resolve=>setTimeout(resolve,30));
function fixture(desktop=true){
 const dom=new JSDOM(fs.readFileSync('frontend/modules/settings_write.html','utf8'),{runScripts:'outside-only',url:'http://localhost'}),w=dom.window,$=jquery(w),calls=[];
 w.$=w.jQuery=$;w.matchMedia=()=>({matches:false});w.electronAPI=desktop?{}:undefined;
 let branch='branch',reply={type:'success',data:{state:'unprepared'}},failure=null;
 w.PosnicPro={userACL:{branch:{write:true},sales:{read:true}},timeZone:()=> 'Asia/Dubai',commonDate:()=>{},lazyPhoneInput:()=>{},local:{get:key=>key==='userid'?'cashier':key==='branch_id'?branch:''},i18n:{t:(key,fallback)=>fallback},alert:()=>{}};
 w.PosnicPro.get=(options,ok,fail)=>{const url=typeof options==='string'?options:options.url;calls.push(['GET',url]);if(url==='books-pairing')return ok({type:'success',data:{request:{status:'empty'}}});if(url==='books-installation'){if(failure)return fail(failure);return ok(reply);}return ok({type:'success',data:[]});};
 w.PosnicPro.request=(options,ok,fail)=>{calls.push(['POST',options.url,JSON.parse(options.data)]);failure?fail(failure):ok(reply);};
 w.eval(fs.readFileSync('frontend/static/script/js/jquery.validate.min.js','utf8'));
 w.eval(fs.readFileSync('frontend/static/script/js/modules/js/books-installation-setup.js','utf8'));
 w.eval(fs.readFileSync('frontend/static/script/js/modules/js/books-cloud-pairing.js','utf8'));
 w.eval(fs.readFileSync('frontend/static/script/js/modules/js/books-transfers.js','utf8'));
 w.eval(fs.readFileSync('frontend/static/script/js/modules/js/books-automatic-transfers.js','utf8'));
 w.eval(fs.readFileSync('frontend/static/script/js/modules/js/settings.js','utf8'));
 return {dom,w,calls,open:()=>w.eval(w.document.getElementById('v-pills-integrations-tab').getAttribute('onclick')),reply:value=>reply=value,fail:value=>failure=value,branch:value=>branch=value};
}
test('actual Settings Integrations handler loads setup and preserves token/webhook reads',async()=>{
 const f=fixture();try{
 f.open();await tick();const panel=f.w.document.getElementById('books_installation_setup');assert.equal(panel.hidden,false);assert.equal(f.w.document.getElementById('books_transfers').hidden,false);assert.equal(f.w.document.getElementById('books_automatic_transfers').hidden,false);assert.equal(f.w.document.getElementById('books_automatic_capture').hidden,false);assert.ok(f.calls.some(call=>call[1]==='books-pairing/capture-consent'));assert.ok(f.calls.some(call=>call[1]==='books-pairing/source-consent'));assert.ok(f.calls.some(call=>call[1]==='books-pairing/source-queue'));assert.equal(f.w.document.getElementById('books_cloud_pairing').hidden,false);assert.ok(f.calls.some(call=>call[1]==='books-pairing'));
 assert.ok(f.calls.some(call=>call[1]==='books-installation'));
 assert.ok(f.calls.some(call=>call[1].includes('api-tokens')));assert.ok(f.calls.some(call=>call[1].includes('webhooks')));
 assert.equal(panel.querySelector('[data-action=prepare]').disabled,true);
 panel.querySelector('input').click();f.fail({responseJSON:{type:'error',code:'restart_required'}});panel.querySelector('[data-action=prepare]').click();await tick();
 assert.deepEqual(f.calls.filter(call=>call[0]==='POST'),[['POST','books-installation',{confirmed:true}]]);assert.match(panel.textContent,/Restart POS/);
 f.fail(null);f.reply({type:'success',data:{state:'unprepared'}});f.open();await tick();assert.equal(panel.querySelector('[data-action=prepare]').disabled,true);
 panel.querySelector('input').click();f.branch('other');panel.querySelector('[data-action=prepare]').click();await tick();assert.equal(f.calls.filter(call=>call[0]==='POST').length,1);
 }finally{f.dom.window.close();}
});
test('web settings retain integration controls without offering desktop preparation',async()=>{
 const f=fixture(false);try{f.open();assert.equal(f.w.document.getElementById('books_transfers').hidden,true);assert.equal(f.w.document.getElementById('books_automatic_transfers').hidden,true);assert.equal(f.w.document.getElementById('books_automatic_capture').hidden,true);await tick();assert.equal(f.w.document.getElementById('books_installation_setup').hidden,true);assert.equal(f.calls.some(call=>call[1]==='books-installation'),false);assert.equal(f.w.document.getElementById('books_cloud_pairing').hidden,true);assert.equal(f.calls.some(call=>call[1]==='books-pairing'),false);assert.ok(f.calls.length>=2);}finally{f.dom.window.close();}
});

test('revoked sales access closes the transfer control on settings reload',async()=>{
 const f=fixture();try{f.open();await tick();const before=f.calls.filter(c=>c[1]==='books-pairing/source-queue').length;
 f.w.PosnicPro.userACL.sales.read=false;f.open();await tick();assert.equal(f.w.document.getElementById('books_transfers').hidden,true);assert.equal(f.w.document.getElementById('books_automatic_transfers').hidden,true);assert.equal(f.w.document.getElementById('books_automatic_capture').hidden,true);assert.equal(f.calls.filter(c=>c[1]==='books-pairing/source-queue').length,before);
 }finally{f.dom.window.close();}
});
