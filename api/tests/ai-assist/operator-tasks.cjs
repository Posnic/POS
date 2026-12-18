/* global PosnicPro, axe, document, getComputedStyle, innerWidth, window */
'use strict';
const assert=require('node:assert/strict');
const path=require('node:path'), fs=require('node:fs');
const tasks={
  quotation:['Create a quotation for 2 x CLOVE','Approve quotation','Quotation saved.'],
  uncertain:['Create a quotation for 2 x CLOVE','Approve quotation','Save not verified'],
  purchase:['Buy 2 x CLOVE @ 8','Save purchase order draft','Purchase order draft saved.'],
  expense:['Record INR 250 as an electricity expense.','Record expense','Expense recorded'],
  expenseCancel:['Record INR 250 as an electricity expense.','Cancel','cancelled'],
  cash:['Sell 2 CLOVE for cash','Confirm cash received','Cash sale recorded'],
};
async function run({page,panel,dir,name,width,db,scope,sku}){
  const [question,action,success]=tasks[name];
  const id=name+'-'+width;
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);
  await page.addScriptTag({path:process.env.AXE_CORE_PATH});
  await page.evaluate(lose=>{
    document.documentElement.lang='en';
    document.title='Isolated till';
    if(lose){
      const send=PosnicPro.request;
      PosnicPro.request=(o,ok,fail)=>send(o,data=>{
        if(o.url==='ask-posnic/actions/confirm')return fail({status:504});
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
  result.before=await snapshot();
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
      const audit=await axe.run(root,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']},resultTypes:['violations','incomplete']});
      return {focus:active.getAttribute('aria-label')||active.innerText?.slice(0,50),
        inside:root.contains(active),visible:active.contains(document.elementFromPoint(bounds.x+bounds.width/2,bounds.y+bounds.height/2)),
        outline:style.outlineStyle,shadow:style.boxShadow,overflow:Math.max(0,root.scrollWidth-root.clientWidth,box.right-innerWidth),
        axe:axe.version,violations:audit.violations.map(v=>[v.id,v.nodes.map(n=>n.target)]),
        incomplete:audit.incomplete.map(v=>v.id),passes:audit.passes.length,
        motion:root.getAnimations({subtree:true}).filter(a=>a.playState==='running').length};
    });
    result.scans.push({stage,...data});
    await panel.screenshot({path:path.join(dir,id+'-'+stage+'.png')});
  }
  try{
    await press('Tab');await press('Enter');
    await page.waitForFunction(()=>document.activeElement.matches('#ai-assist-chat textarea'),{timeout:2500});
    await page.keyboard.type(question);
    await press('Enter');
    await page.waitForFunction(label=>[...document.querySelectorAll('#ai-assist-chat button:enabled')].some(b=>(b.getAttribute('aria-label')||b.innerText)===label),{timeout:3500},action);
    for(let n=0;n<16;n++){
      if(await page.evaluate(label=>(document.activeElement.getAttribute('aria-label')||document.activeElement.innerText)===label,action))break;
      await press('Shift+Tab');
    }
    const auditStart=performance.now();
    await inspect('review');
    result.reviewAuditMs=Math.round(performance.now()-auditStart);
    assert.equal(result.scans[0].focus,action);
    await press('Enter');
    await page.waitForFunction(text=>document.querySelector('#ai-assist-chat').innerText.toLowerCase().includes(text.toLowerCase()),{timeout:4000},success);
    result.elapsedMs=Math.round(performance.now()-start)-result.reviewAuditMs;
    await inspect('outcome');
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
      assert.ok((scan.outline!=='none' || scan.shadow!=='none') && scan.inside && scan.visible && scan.overflow<1 && scan.motion===0,JSON.stringify(scan));
      assert.deepEqual(scan.violations,[]);
    }
    result.passed=true;
  }finally{
    result.text??=await panel.evaluate(p=>p.innerText);
    result.requests=await page.evaluate(()=>window.events.map(e=>({route:e.route.split('/').map(x=>/^[a-f0-9]{24}$/i.test(x)?':id':x).join('/'),status:e.status,intent:e.response?.intent})));
    fs.writeFileSync(path.join(dir,id+'.json'),JSON.stringify(result,null,2));
  }
}
module.exports={run,tasks};
