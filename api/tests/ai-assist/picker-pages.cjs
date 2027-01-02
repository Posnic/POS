/* global document, window */
'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {openTill}=require('./responsive-checkout.cjs');

module.exports=async function pickerPages(t,{url,db,scope,branch,token}){
  const out=process.env.ASSIST_PICKER_WEB;
  const browser=await require('puppeteer').launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
  t.after(()=>browser.close());
  const {insertedId}=await db.collection('customers').insertOne({...scope,name:'Walk-in'});
  await db.collection('branches').updateOne({_id:branch},{$set:{default_customer:insertedId,cash_register_enable:false}});
  const runs=[];
  for(const [width,height] of [[320,568],[390,844],[768,1024],[1440,900]]){
    // All simulated tills share the same operator's minute quota.
    if(width===768) await new Promise(resolve=>setTimeout(resolve,61000));
    const page=await browser.newPage();
    const errors=await openTill(page,url,{width,height,isMobile:width<1024,hasTouch:width<1024},
      {headers:{authorization:'Bearer '+token,'x-branch-id':String(branch),'content-type':'application/json'}});
    page.setDefaultTimeout(6000);
    const query='Sell two Zinc supplement for cash';
    const input='.assist-item-choice input[type=search]';
    const pager='.assist-item-choice .assist-picker-pages';
    const option='.assist-item-choice .assist-picker-item';
    const steps=[];
    const capture=async name=>{
      const state=await page.evaluate(({option,pager})=>{
        const panel=document.querySelector('#ai-assist-chat');
        return {items:Array.from(document.querySelectorAll(option),x=>x.querySelector('small')?.textContent),
          rows:new Set(Array.from(document.querySelectorAll(pager+' button'),x=>x.offsetTop)).size,
          controls:Array.from(document.querySelectorAll(pager+' button'),x=>[x.innerText,x.offsetWidth,x.offsetHeight]),
          focused:document.activeElement.classList.contains('assist-picker-item'),
          overflow:panel.scrollWidth-panel.clientWidth};
      },{option,pager});
      const image='picker-'+width+'-'+name+'.png';
      await (await page.$('#ai-assist-chat')).screenshot({path:path.join(out,image)});
      steps.push({name,image,...state});
      assert.ok(state.overflow<=1);
      assert.ok(state.controls.every(([,w,h])=>w>=44&&h>=44));
      return state;
    };
    const go=async (label,n)=>{
      const target=await page.waitForFunction((pager,label)=>Array.from(document.querySelectorAll(pager+' button'))
        .find(b=>b.innerText===label),{},pager,label);
      await target.asElement().focus();
      await page.keyboard.press('Enter');
      await page.waitForFunction((pager,n)=>document.querySelector(pager+' span')?.innerText==='Page '+n,{},pager,n);
    };
    try {
      await page.type('textarea[aria-label="Message AI Assist"]',query);
      await page.keyboard.press('Enter');
      await page.waitForSelector(input,{visible:true});
      await page.focus(input);
      await page.keyboard.down('Control');await page.keyboard.press('a');await page.keyboard.up('Control');
      await page.type(input,'ViTa-817');
      await page.waitForSelector(pager+' span',{visible:true});
      const first=await capture('first');
      await go('Next',2);
      const second=await capture('second');
      assert.ok(second.focused);
      await page.$eval(pager,bar=>bar.scrollIntoView({block:'center',inline:'nearest'}));
      assert.equal((await capture('navigation')).rows,1);
      await go('Previous',1);
      assert.deepEqual((await capture('back')).items,first.items);
      await go('Next',2);
      // Fail one request after navigation. The next action must retry the
      // same cursor for an outage, or start over if the cursor went stale.
      const failures=[];
      let fault=503;
      await page.setRequestInterception(true);
      page.on('request',request=>{
        if (!request.url().endsWith('/cash-sales/search')) return request.continue();
        const {after}=JSON.parse(request.postData());
        failures.push(after||null);
        if (!fault) return request.continue();
        const status=fault;
        fault=0;
        return request.respond({status,contentType:'application/json',body:JSON.stringify({
          message:status===503?'Service temporarily unavailable.':'Catalog changed. Search again.'
        })});
      });
      const recover=async (label,expectedPage)=>{
        await page.focus(pager+' button:last-child');
        await page.keyboard.press('Enter');
        const button=await page.waitForSelector('.assist-picker-recovery button',{visible:true});
        const recovery=await button.evaluate(el=>[el.innerText,document.activeElement===el,el.offsetHeight]);
        assert.deepEqual(recovery.slice(0,2),[label,true]);
        assert.ok(recovery[2]>=44);
        await capture('recover-'+expectedPage);
        await page.keyboard.press('Enter');
        await page.waitForFunction((pager,n)=>document.querySelector(pager+' span')?.innerText==='Page '+n,{},pager,expectedPage);
      };
      await recover('Retry',3);
      assert.ok(failures[0]);
      assert.equal(failures[0],failures[1]);
      assert.deepEqual((await capture('retried')).items,['ZA-17','ZA-18']);
      await go('Previous',2);
      fault=409;
      await recover('Search again',1);
      assert.equal(failures[3],failures[0]);
      assert.equal(failures[4],null);
      assert.deepEqual((await capture('restarted')).items,first.items);
      await go('Next',2);
      await go('Next',3);
      const last=await capture('last');
      assert.ok(last.focused);
      assert.equal(new Set([...first.items,...second.items,...last.items]).size,18);
      assert.deepEqual(last.items,['ZA-17','ZA-18']);
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      await page.waitForSelector('.assist-cash-choices button',{visible:true});
      await capture('review');
      const answer=await page.evaluate(()=>window.evidenceResult.json.data);
      assert.ok(answer.cash_review);
      const selected=await db.collection('items').findOne({...scope,itemid:'ZA-18'});
      const {lines,total}=answer.receipt_summary;
      assert.equal(lines.length,1);
      assert.equal(String(lines[0].item_id),String(selected._id));
      assert.equal(lines[0].qty,2);
      assert.equal(total,100);
      assert.equal(await db.collection('sales').countDocuments(scope),0);
      assert.deepEqual(errors,[]);
      runs.push({width,height,query,steps,failures,sku:selected.itemid,qty:lines[0].qty,total,answer:answer.answer});
    } catch(error) {
      await page.screenshot({path:path.join(out,'error-'+width+'.png')});
      throw error;
    } finally {await page.close();}
  }
  fs.writeFileSync(path.join(out,'pages.json'),JSON.stringify(runs,null,2));
};
