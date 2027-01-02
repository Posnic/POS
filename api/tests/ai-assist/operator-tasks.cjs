/* global Node, chrome, innerHeight, PosnicPro, axe, document, getComputedStyle, innerWidth, window */
'use strict';
const assert=require('node:assert/strict');
const path=require('node:path'), fs=require('node:fs');
const {PNG}=require('pngjs');
const {contrast}=require('./handset-contrast.cjs');

// Compare identical focused frames with and without the outline. A solid
// outline can still disappear when a primary action uses white text.
async function focusPixels(page,frame,geometry){
  const sheet=await page.addStyleTag({content:'#ai-assist-chat :focus {outline-color:transparent!important}'});
  try{
    const on=PNG.sync.read(frame), off=PNG.sync.read(await page.screenshot());
    const scale=on.width/await page.evaluate(()=>innerWidth);
    let pixels=0;
    const {left,start,width,height}=geometry;
    for(let y=Math.max(0,Math.floor((start-6)*scale));y<Math.min(on.height,(start+height+6)*scale);y++){
      for(let x=Math.max(0,Math.floor((left-6)*scale));x<Math.min(on.width,(left+width+6)*scale);x++){
        const i=(y*on.width+x)*4;
        if(contrast(on.data.subarray(i,i+3),off.data.subarray(i,i+3))>=3)pixels++;
      }
    }
    return {pixels,minimum:Math.ceil(2*(width+height)*scale*scale)};
  }finally{
    await sheet.evaluate(node=>node.remove());
    await sheet.dispose();
  }
}
const tasks={
  quotation:['Create a quotation for 2 x CLOVE','Approve quotation','Quotation saved.'],
  quotationDismiss:['Create a quotation for 2 x CLOVE','Cancel','Review cancelled.'],
  purchaseDismiss:['Buy 2 x CLOVE @ 8','Cancel','Review cancelled.'],
  uncertain:['Create a quotation for 2 x CLOVE','Approve quotation','Save not verified'],
  purchase:['Buy 2 x CLOVE @ 8','Save purchase order draft','Purchase order draft saved.'],
  expense:['Record INR 250 as an electricity expense.','Record expense','Expense recorded'],
  expenseCancel:['Record INR 250 as an electricity expense.','Cancel','cancelled'],
  cash:['Sell 2 CLOVE for cash','Confirm cash received','Cash sale recorded'],
};
// Exercise Chromium page zoom in a fresh browser profile. Changing just the
// device scale factor leaves the CSS viewport and reflow behaviour unchanged.
function pageZoom(dir,width){
  const extension=fs.mkdtempSync(path.resolve(dir,'zoom-'));
  fs.writeFileSync(path.join(extension,'manifest.json'),JSON.stringify({
    name:'Page zoom fixture',manifest_version:3,version:'1.0',background:{service_worker:'worker.js'}
  }));
  fs.writeFileSync(path.join(extension,'worker.js'),'chrome.runtime.onInstalled.addListener(()=>{});');
  return {extension,async apply(browser,page){
    const worker=await (await browser.waitForTarget(t=>t.type()==='service_worker',{timeout:5000})).worker();
    const factor=1280/width;
    const actual=await worker.evaluate(async value=>{
      const [tab]=await chrome.tabs.query({active:true});
      await chrome.tabs.setZoom(tab.id,value);
      return chrome.tabs.getZoom(tab.id);
    },factor);
    assert.ok(Math.abs(actual-factor)<0.001);
    await page.waitForFunction(w=>innerWidth===w&&innerHeight===w*0.75,{},width);
    await page.evaluate(value=>{window.testPageZoom=value;},actual);
  }};
}
async function run({page,panel,dir,name,width,db,scope,sku,audit}){
  const [question,action,success]=tasks[name];
  const id=name+'-'+width;
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);
  if(!process.env.ASSIST_AXE_PATH)await page.addScriptTag({path:process.env.AXE_CORE_PATH});
  await page.evaluate(lose=>{
    document.documentElement.lang='en';
    document.title='Isolated till';
    if(lose){
      const send=PosnicPro.request;
      let firstCheck=true;
      PosnicPro.request=(o,ok,fail)=>send(o,data=>{
        if(o.url==='ask-posnic/actions/confirm')return fail({status:504});
        if(firstCheck&&/^ask-posnic\/actions\/[a-f0-9]{24}$/.test(o.url)){
          firstCheck=false;
          return fail({status:504});
        }
        ok(data);
      },fail);
    }
  },name==='uncertain');
  const result={id,question,action,width,errors,keys:[],scans:[],lostResponse:name==='uncertain'};
  const snapshot=async()=>({
    stock:(await db.collection('items').findOne({_id:sku})).available_quantity,
    quotes:await db.collection('quotes').countDocuments(scope),
    orders:await db.collection('purchase_orders').countDocuments(scope),
    expenses:await db.collection('expenses').countDocuments(scope),
    sales:await db.collection('sales').countDocuments(scope),
  });
  result.viewport=await page.evaluate(()=>({width:innerWidth,height:innerHeight,zoom:window.testPageZoom}));
  result.before=await snapshot();
  const collection=name==='purchase'?'purchase_orders':['quotation','uncertain'].includes(name)?'quotes':null;
  const recordIds=async()=> (await db.collection(collection).find(scope,{projection:{_id:1}}).toArray()).map(row=>String(row._id));
  const existing=new Set(collection?await recordIds():[]);
  const start=performance.now();
  async function press(key){
    result.keys.push(key);
    if(key==='Shift+Tab')await page.keyboard.down('Shift');
    await page.keyboard.press(key==='Shift+Tab'?'Tab':key);
    if(key==='Shift+Tab')await page.keyboard.up('Shift');
  }
  async function inspect(stage){
    const data=await page.evaluate(async()=>{
      const root=document.querySelector('#ai-assist-chat');
      const active=document.activeElement;
      const bounds=active.getBoundingClientRect();
      const box=root.getBoundingClientRect();
      const style=getComputedStyle(active);
      const feed=root.querySelector('.assist-feed').getBoundingClientRect();
      const geometry={left:bounds.left,start:bounds.top,end:bounds.bottom,feedTop:feed.top,feedBottom:feed.bottom,
        width:bounds.width,height:bounds.height,complete:!active.closest('.assist-feed')||
        (bounds.top>=feed.top-1&&bounds.bottom<=feed.bottom+1)};
      const audit=await axe.run(root,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']},resultTypes:['violations','incomplete']});
      return {geometry,focus:active.getAttribute('aria-label')||active.innerText?.slice(0,50),
        inside:root.contains(active),visible:active.contains(document.elementFromPoint(bounds.x+bounds.width/2,bounds.y+bounds.height/2)),
        outline:style.outlineStyle,shadow:style.boxShadow,overflow:Math.max(0,root.scrollWidth-root.clientWidth,box.right-innerWidth),
        axe:axe.version,violations:audit.violations.map(v=>[v.id,v.nodes.map(n=>n.target)]),
        incomplete:audit.incomplete.map(v=>v.id),passes:audit.passes.length,
        motion:root.getAnimations({subtree:true}).filter(a=>a.playState==='running').length};
    });
    result.scans.push({stage,...data});
    const frame=await page.screenshot({path:path.join(dir,id+'-'+stage+'.png')});
    if(stage==='review'){
      const ring=await focusPixels(page,frame,data.geometry);
      result.scans.at(-1).ring=ring;
      assert.ok(ring.pixels>=ring.minimum,JSON.stringify(ring));
    }
    await audit(name+'-'+stage);
  }
  try{
    await press('Tab');await press('Enter');
    await page.waitForFunction(()=>document.activeElement.matches('#ai-assist-chat textarea'),{timeout:2500});
    await page.keyboard.type(question);
    await press('Enter');
    await page.waitForFunction(label=>[...document.querySelectorAll('#ai-assist-chat button:enabled')].some(b=>(b.getAttribute('aria-label')||b.innerText)===label),{timeout:3500},action);
    for(let n=0;n<16;n++){
      if(await page.evaluate(label=>(document.activeElement.getAttribute('aria-label')||document.activeElement.innerText)===label,action))break;
      // Cash entry can receive focus ahead of the approval button. Follow
      // the document order from the actual starting control in either case.
      const forward=await page.evaluate(label=>{
        const target=[...document.querySelectorAll('#ai-assist-chat button:enabled')]
          .find(b=>(b.getAttribute('aria-label')||b.innerText)===label);
        return Boolean(document.activeElement.compareDocumentPosition(target)&Node.DOCUMENT_POSITION_FOLLOWING);
      },action);
      await press(forward?'Tab':'Shift+Tab');
    }
    const auditStart=performance.now();
    await inspect('review');
    if(process.env.ASSIST_REVIEW_THEMES && ['quotation','purchase','cash'].includes(name)){
      await require('./checkout-contrast.cjs')(page,panel,width,name,process.env.ASSIST_REVIEW_THEMES);
    }
    result.reviewAuditMs=Math.round(performance.now()-auditStart);
    assert.equal(result.scans[0].focus,action);
    if(name.endsWith('Dismiss')){
      assert.ok(result.scans[0].geometry.height>=44);
      assert.equal(await panel.$$eval('[data-pending-change]',buttons=>buttons.length),1);
    }
    if(name.endsWith('Dismiss') && width===768){
      result.lostCancellationResponse=true;
      await page.evaluate(()=>{
        const send=PosnicPro.request;
        PosnicPro.request=(o,ok,fail)=>send(o,data=>o.url.endsWith('/cancel')?fail({status:504}):ok(data),fail);
      });
    }
    await press('Enter');
    await page.waitForFunction(text=>document.querySelector('#ai-assist-chat').innerText.toLowerCase().includes(text.toLowerCase()),{timeout:4000},success);
    result.elapsedMs=Math.round(performance.now()-start)-result.reviewAuditMs;
    await inspect('outcome');
    if(name.endsWith('Dismiss')){
      result.confirmations=await page.evaluate(()=>window.events.filter(e=>e.route==='ask-posnic/actions/confirm').length);
      assert.equal(result.confirmations,0);
      const attempts=await page.evaluate(()=>window.events.filter(e=>e.route.endsWith('/cancel')).map(e=>e.route));
      assert.equal(attempts.length,1);
      const id=attempts[0].split('/')[2];
      const review=await db.collection('ask_posnic_action_drafts').findOne({_id:new (require('mongodb').ObjectId)(id)});
      result.cancellation={status:review.status,type:review.type,confirmed:Boolean(review.confirmed_at),
        audits:await db.collection('ask_posnic_audit').countDocuments({event:'action_cancelled','detail.draft_id':id})};
      assert.deepEqual(result.cancellation,{status:'cancelled',type:name==='purchaseDismiss'?'purchase_order':'sale_draft',confirmed:false,audits:1});
      if(result.lostCancellationResponse)
        assert.equal(await page.evaluate(id=>window.events.filter(e=>e.route==='ask-posnic/actions/'+id).length,id),1);
      assert.equal(await panel.$$eval('[data-pending-change],.assist-dismiss-draft',buttons=>buttons.length),0);
    }
    if(name==='uncertain'){
      assert.equal(await panel.$$eval('.assist-dismiss-draft',buttons=>buttons.length),0);
      assert.ok(!await page.evaluate(()=>document.querySelector('#ai-assist-chat').innerText.includes('Quotation saved.')));
      await press('Tab');
      await page.waitForFunction(()=>document.activeElement.matches('[data-check-draft]'),{timeout:2000});
      await inspect('check');
      await press('Enter');
      await page.waitForFunction(()=>document.querySelector('#ai-assist-chat').innerText.includes('Quotation saved.'));
      await inspect('recovered');
      const calls=await page.evaluate(()=>window.events.map(e=>e.route));
      assert.equal(calls.filter(route=>route==='ask-posnic/actions/confirm').length,1);
      assert.equal(calls.filter(route=>/^ask-posnic\/actions\/[a-f0-9]{24}$/.test(route)).length,2);
    }
    if(['quotation','purchase','expense','uncertain'].includes(name)){
      result.record=await page.$eval('.assist-decision-result + :is(.assist-record-actions,.assist-purchase-approval) a',link=>{
        const box=link.getBoundingClientRect(),feed=link.closest('.assist-feed').getBoundingClientRect();
        return {label:link.innerText,href:link.getAttribute('href'),height:box.height,
          visible:box.top>=feed.top-1 && box.bottom<=feed.bottom+1 && link.contains(document.elementFromPoint(box.left+box.width/2,box.top+box.height/2))};
      });
      assert.ok(result.record.visible && result.record.height>=44,JSON.stringify(result.record));
      assert.match(result.record.href,name==='expense'?/^#\/expenses$/:name==='purchase'?/^#\/purchaseorders\/[a-f0-9]{24}$/:/^#\/quotes\/[a-f0-9]{24}$/);
      if(collection){
        const created=(await recordIds()).filter(id=>!existing.has(id));
        assert.deepEqual(created,[result.record.href.split('/').pop()]);
        result.record.newDocument=true;
      }
    }
    result.after=await snapshot();
    const expected={...result.before};
    if(name==='cash'){expected.sales++;expected.stock-=2;}
    if(name==='expense')expected.expenses++;
    if(name==='quotation'||name==='uncertain')expected.quotes++;
    if(name==='purchase')expected.orders++;
    assert.deepEqual(result.after,expected);
    result.text=await panel.evaluate(p=>p.innerText);
    await press('Escape');
    result.returned=await page.evaluate(()=>document.activeElement.id==='ai-assist-launch');
    assert.ok(result.returned);
    assert.deepEqual(errors,[]);
    for(const scan of result.scans){
      assert.ok((scan.outline!=='none' || scan.shadow!=='none') && scan.inside && scan.visible && scan.geometry.complete && scan.overflow<1 && scan.motion===0,JSON.stringify(scan));
      assert.deepEqual(scan.violations,[]);
    }
    result.passed=true;
  }finally{
    result.text??=await panel.evaluate(p=>p.innerText);
    result.requests=await page.evaluate(()=>window.events.map(e=>({route:e.route.split('/').map(x=>/^[a-f0-9]{24}$/i.test(x)?':id':x).join('/'),status:e.status,intent:e.response?.intent})));
    fs.writeFileSync(path.join(dir,id+'.json'),JSON.stringify(result,null,2));
  }
}
module.exports={run,tasks,pageZoom};
