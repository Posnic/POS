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
 window.calls=[];
 window.confirmations=[];
 window.confirm=text=>{window.confirmations.push(text);return true;};
 const id='611111111111111111111111',saved={_id:id,messages:[
   {role:'user',payload:{question:'Yesterday sales'}},{role:'assistant',payload:{answer:'Yesterday had two sales.'}}]};
 const pages=[{...saved,messages:[saved.messages[0],null]},{...saved,_id:'different'},saved];
 let attempts=0;
 window.PosnicPro={local:{get:k=>k==='branch_id_set'?'fixture':null},i18n:{t:(_,v)=>v},request:(obj,ok,fail)=>{
   window.calls.push({route:obj.url,body:obj.data,method:obj.method});
   const success=data=>ok({type:'success',data});
   if(obj.method==='DELETE')return success(null);
   if(obj.url==='ask-posnic/history/manage')return success({chats:[{id:window.missing?undefined:id,title:'Yesterday sales'}]});
   if(obj.url==='ask-posnic/access')return success({cloud:true,mode:'ask',models:{}});
   if(obj.url==='ask-posnic/history?page=1')return success({chats:[{_id:id,title:'Yesterday sales'}]});
   if(obj.url==='ask-posnic/history/'+id)return success(pages.shift()||saved);
   if(obj.url==='ask-posnic/ask')return success({conversation_id:'test',cash_review:'fixture',receipt_summary:{
     lines:[{item_name:'Tea',qty:1,unit_price:25}],customer:'Walk-in',total:25,currency:'INR',tax:0}});
   if(obj.url.includes('cash-sales/')){
     if(!attempts++)return fail({status:503});
     return success({sales_id:'622222222222222222222222',sale_number:'T-001',duplicate:true});
   }
   success([]);
 }};
 });
 await p.addScriptTag({path:path.join(root,'frontend/static/script/js/core/ai-assist-widget.js')});
 const composer='#ai-assist-chat form textarea',pick='button[data-chat]',drawer='#assist-drawer';
 const wait=fn=>p.waitForFunction(fn,{timeout:2500});
 const open=async()=>{
   await p.click('[data-do=history]');
   await p.waitForSelector(pick,{visible:true});
 };
 const snap=state=>p.screenshot({path:path.join(output,'History-'+width+'-'+state+'.png')});
 const settings=fs.readFileSync(path.join(root,'frontend/modules/settings_write.html'),'utf8');
 const fragment=settings.match(/<div class="assist-history-settings">[\s\S]+?<\/dialog><\/div>/)[0];
 await p.evaluate(html=>document.body.insertAdjacentHTML('beforeend',html),fragment);
 await p.click('#ai-assist-launch');
 await p.waitForSelector(composer,{visible:true});
 await open();
 for(let i=0;i<2;i++){
   await p.click(pick);
   await wait(()=>document.querySelector('.assist-history-status').innerText.includes('try again'));
   assert.equal(await p.$eval(drawer,el=>el.hidden),false);
   assert.equal(await p.$eval('.assist-feed',el=>el.innerText.includes('Yesterday sales')),false);
 }
 await snap('invalid');
 await p.click(pick);
 await wait(()=>document.querySelector('.assist-feed').innerText.includes('Yesterday had two sales.'));
 await p.type(composer,'Sell one Tea for cash');
 await open();
 await p.click(pick);
 assert.equal(await p.$eval(composer,el=>el.value),'Sell one Tea for cash');
 await p.click('#assist-drawer button');
 await p.focus(composer);await p.keyboard.press('Enter');
 const pay='.assist-cash-choices button[data-pending-change]';
 await p.waitForSelector(pay,{visible:true});
 await p.click(pay);
 await wait(()=>document.querySelector('.assist-cash-choices').innerText.includes('Retry checkout'));
 await open();
 await p.click(pick);
 await wait(()=>document.querySelector('#assist-drawer').hidden);
 assert.ok(await p.$eval(pay,b=>b===document.activeElement));
 await snap('retry');
 const manage=()=>p.evaluate(()=>document.querySelector('[data-manage-chats]').click());
 const close=()=>p.evaluate(()=>document.querySelector('[data-chat-manager]').close());
 await manage();
 await p.waitForSelector('[data-remove-chat]');
 await p.click('[data-clear-chats]');
 assert.match(await p.$eval('[data-chat-status]',s=>s.textContent),/Finish/);
 assert.equal(await p.evaluate(()=>window.confirmations.length),0);
 await close();
 await p.click(pay);
 await p.waitForSelector('.assist-sale-saved',{visible:true});
 await p.evaluate(()=>{window.missing=true;});
 await manage();
 await wait(()=>document.querySelector('[data-chat-status]').textContent.includes('Could not load'));
 assert.equal(await p.$$eval('[data-remove-chat]',els=>els.length),0);
 assert.ok(await p.$eval('[data-clear-chats]',el=>el.hidden));
 await close();
 await p.evaluate(()=>{window.missing=false;});
 await manage();
 await p.evaluate(()=>window.jQuery('[data-remove-chat]').removeData('chat'));
 await p.click('[data-remove-chat]');
 assert.match(await p.$eval('[data-chat-status]',s=>s.textContent),/Reload/);
 assert.equal(await p.evaluate(()=>window.confirmations.length),0);
 await close();
 await manage();
 await p.click('[data-remove-chat]');
 await wait(()=>document.querySelector('[data-chat-status]').textContent.includes('Chat deleted'));
 await close();
 const calls=await p.evaluate(()=>window.calls);
 assert.deepEqual(calls.filter(c=>c.method==='DELETE').map(c=>c.route),['ask-posnic/history/611111111111111111111111']);
 assert.equal(calls.filter(c=>c.method==='GET'&&c.route.endsWith('111111')).length,3);
 const confirms=calls.filter(c=>c.route.includes('cash-sales/'));
 assert.equal(confirms.length,2);
 assert.deepEqual(confirms[0],confirms[1]);
 assert.equal(await p.$$eval('.assist-sale-saved',els=>els.length),1);
 assert.deepEqual(row.errors,[]);
 results.push({...row,width,height,calls,receipt:await p.$eval('.assist-sale-saved',el=>el.innerText)});
 await p.close();
 }
 fs.writeFileSync(path.join(output,'HistoryRecovery.json'),JSON.stringify(results,null,2));
 }finally{await browser.close()}
})().catch(err=>{console.error(err);process.exitCode=1});
