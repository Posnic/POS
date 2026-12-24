const path=require('node:path'), fs=require('node:fs'),assert=require('node:assert/strict');
const root=process.cwd(), puppeteer=require(path.join(root,'api/node_modules/puppeteer'));
const output=process.env.ASSIST_EVIDENCE_DIR || fs.mkdtempSync(path.join(require('node:os').tmpdir(),'widget-access-'));
fs.mkdirSync(output,{recursive:true});
const results=[];
(async()=>{
 const browser=await puppeteer.launch({headless:true,executablePath:process.env.ASSIST_BROWSER_BIN,pipe:true});
 try{
 for(const [width,height] of [[320,568],[667,320],[768,1024],[1440,900]]){
 const p=await browser.newPage();
 await p.setViewport({width,height});
 p.setDefaultTimeout(4000);
 await p.setRequestInterception(true);
 p.on('request',r=>r.respond({contentType:'text/html',body:'<!doctype html><html lang="en"><title>Widget check</title><body><main><button id="outside">New sale</button></main></body></html>'}));
 await p.goto('http://localhost/');
 const row={browser:await browser.version(),errors:[]};
 p.on('pageerror',e=>row.errors.push(e.message));
 await p.addScriptTag({path:path.join(root,'frontend/static/script/js/jquery.min.js')});
 await p.addStyleTag({path:path.join(root,'frontend/static/style/css/modules/ask-posnic.css')});
 await p.evaluate(()=>{
 window.PosnicPro={local:{get:k=>k==='branch_id_set'?'fixture':null},i18n:{t:(_,v)=>v},request:(obj,ok,fail)=>{
 const access={cloud:true,mode:'ask',voice:true,models:{standardLabel:'Nova 2 Lite',standardEfforts:['low','medium','high'],canConfigure:true,assigned:[...Array.from({length:250},(_,i)=>({id:'catalog-'+i,label:'Catalog '+i,provider:'openai'})),{id:'first',label:'Model one',provider:'openai'},{id:'second',label:'Model two',provider:'anthropic'}]}};
 if(obj.url.startsWith('ask-posnic/history')){
   window.historyRequests.push(obj.url);
   return ok({type:'success',data:window.testPages.shift()});
 }
 if(obj.url==='ask-posnic/ask')return fail({status:503,responseJSON:{message:'Report temporarily unavailable'}});
 ok({type:'success',data:obj.url==='ask-posnic/access'?access:[]});
 }};
 });
 await p.addScriptTag({path:path.join(root,'frontend/static/script/js/core/ai-assist-widget.js')});
 const key=k=>p.keyboard.press(k);
 const focus=selector=>p.evaluate(s=>document.activeElement.matches(s),selector);
 const trigger='[data-picker=model]',search='.assist-picker input[type=search]';
 await p.waitForSelector('#ai-assist-launch');
 await p.focus('#ai-assist-launch');await key('Enter');
 await p.waitForSelector(trigger+':enabled');await p.focus(trigger);await key('Enter');
 assert.ok(await focus(search));
 await p.keyboard.type('model');
 await key('Enter');
 assert.ok(await focus('button.assist-picker-row'));
 const name=()=>p.evaluate(()=>document.activeElement.querySelector('b')?.innerText);
 assert.equal(await name(),'Model one');
 await key('End');
 assert.equal(await name(),'Model two');
 await key('Home');
 assert.equal(await name(),'Model one');
 await key('Tab');
 assert.ok(await focus('a.assist-picker-row'));
 await p.keyboard.down('Shift');await key('Tab');await p.keyboard.up('Shift');
 assert.equal(await name(),'Model one');
 await key('Escape');
 assert.ok(await focus(trigger));
 await key('Enter');
 await p.keyboard.type('anthropic');
 await key('ArrowDown');
 assert.equal(await name(),'Model two');
 await key('Enter');
 assert.ok(await focus(trigger));
 assert.match(await p.$eval(trigger,t=>t.textContent),/Model two/);
 await key('Enter');
 await p.keyboard.type('nonexistent');
 await key('Enter');
 assert.ok(await focus(search));
 await key('Tab');
 assert.ok(await focus('a.assist-picker-row'));
 await key('Escape');
 assert.ok(await focus(trigger));
 await key('Enter');
 await key('ArrowUp');
 assert.equal(await name(),'Model two');
 const rect=await p.evaluate(()=>{
   const active=document.activeElement, bounds=active.getBoundingClientRect();
   const panel=document.querySelector('#ai-assist-chat');
   return {visible:active.contains(document.elementFromPoint(bounds.left+10,bounds.top+bounds.height/2)),
     overflow:panel.scrollWidth-panel.clientWidth,selection:active.getAttribute('aria-pressed')};
 });
 assert.ok(rect.visible&&rect.overflow<=1&&rect.selection==='true',JSON.stringify(rect));
 await p.screenshot({path:path.join(output,'ModelKeys-'+width+'.png')});
 await key('Escape');
 assert.ok(await focus(trigger));
 assert.deepEqual(row.errors,[]);
 const count=await p.$$eval('button.assist-picker-row',els=>els.length);
 assert.equal(count,0);
 await key('Enter');
 const choices=await p.$$eval('button.assist-picker-row',els=>els.length);
 assert.equal(choices,253);
 await key('Home');
 assert.ok(await focus(search));
 await key('Tab');
 assert.equal(await name(),'Model two');
 await key('Tab');
 assert.ok(await focus('a.assist-picker-row'));
 await key('Escape');
 await p.evaluate(()=>{
   window.historyRequests=[];
   window.testPages=[
    [{_id:'first',messages:[{role:'user',payload:{question:'First bill'}}]}],
    {chats:[{id:'one',title:'Bill A'}],next:'cursor'},
    {chats:[null]},
    {chats:[{id:'two',title:'Bill B'}],next:null}
   ];
 });
 await p.focus('[data-do=history]');await key('Enter');
 await p.waitForSelector('[data-chat=first]');
 await p.type('.assist-search input','bill');
 await p.waitForSelector('[data-chat=one]');
 await p.click('.assist-history-more');
 await p.waitForFunction(()=>document.querySelector('.assist-history-more')?.innerText==='Try again');
 assert.ok(await p.$('[data-chat=one]'));
 await p.click('.assist-history-more');
 await p.waitForSelector('[data-chat=two]');
 assert.ok(await p.$('[data-chat=one]'));
 const history=await p.evaluate(()=>window.historyRequests);
 assert.equal(history.length,4);
 assert.match(history[2],/before=cursor/);
 assert.equal(history[3],history[2]);
 assert.deepEqual(row.errors,[]);
 results.push({width,height,browser:row.browser,...rect,choices,history});
 await p.close();
 }
 fs.writeFileSync(path.join(output,'ModelKeys.json'),JSON.stringify(results,null,2));
 console.log(results);
 }finally{await browser.close()}
})().catch(err=>{console.error(err);process.exitCode=1});
