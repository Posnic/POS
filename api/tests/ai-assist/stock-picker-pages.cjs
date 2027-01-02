/* global document */
'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {openTill}=require('./responsive-checkout.cjs');

module.exports=async function stockPickerPages(t,{url,branch,token,ids}){
  const out=process.env.ASSIST_STOCK_WEB;
  const browser=await require('puppeteer').launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
  t.after(()=>browser.close());
  const runs=[];
  for(const [width,height] of [[320,568],[390,844],[768,1024],[1440,900]]){
    const page=await browser.newPage();
    const errors=await openTill(page,url,{width,height,isMobile:width<1024,hasTouch:width<1024},
      {headers:{authorization:'Bearer '+token,'x-branch-id':String(branch),'content-type':'application/json'}});
    page.setDefaultTimeout(8000);
    const question='Record physical inventory counts.';
    const steps=[];
    const capture=async name=>{
      const image='stock-'+width+'-'+name+'.png';
      const panel=await page.$('#ai-assist-chat');
      await panel.screenshot({path:path.join(out,image)});
      const overflow=await panel.evaluate(el=>el.scrollWidth-el.clientWidth);
      assert.ok(overflow<=1);
      const controls=await panel.evaluate(el=>Array.from(el.querySelectorAll(
        '.assist-physical-form button,.assist-adjustment button'),b=>[b.innerText,b.offsetWidth,b.offsetHeight]));
      assert.ok(controls.every(([,w,h])=>w>=44&&h>=44),JSON.stringify(controls));
      steps.push({name,image,overflow,controls});
    };
    const input='.assist-physical-form input[type=search]';
    const pager='.assist-physical-form .assist-picker-pages';
    const qty='.assist-physical-form input[type=number]';
    try{
      await page.type('textarea[aria-label="Message AI Assist"]',question);
      await page.keyboard.press('Enter');
      await page.waitForSelector(input,{visible:true});
      await page.type(input,'rice2026');
      await page.waitForSelector(pager+' button',{visible:true});
      await page.click(pager+' button');
      await page.waitForFunction(selector=>document.querySelector(selector)?.innerText==='Page 2',{},pager+' span');
      await page.$eval(pager,el=>el.scrollIntoView({block:'center'}));
      await capture('second');
      await page.keyboard.press('Enter');
      await page.waitForFunction(selector=>document.activeElement===document.querySelector(selector),{},qty);
      assert.equal(await page.$eval(qty,el=>el.step),'1');
      await page.type(qty,'3');
      await capture('selected');
      const response=page.waitForResponse(r=>r.url().endsWith('/ask-posnic/ask'));
      await page.click('.assist-physical-form .assist-record-actions button');
      const {data}=await (await response).json();
      assert.equal(data.stock_snapshot?.itemId,ids[9],JSON.stringify(data));
      assert.equal(data.stock_snapshot.after,3000);
      await page.waitForSelector('.assist-adjustment .assist-transfer-confirm',{visible:true});
      await capture('review');
      await page.click('.assist-adjustment .assist-record-actions button:last-child');
      await page.waitForFunction(()=>document.querySelector('.assist-adjustment')?.innerText.includes('cancelled'));
      await capture('cancelled');
      assert.deepEqual(errors,[]);
      runs.push({width,height,steps,question,expected:ids[9],data});
    }catch(e){
      await page.screenshot({path:path.join(out,'error-'+width+'.png')});
      throw e;
    }finally{await page.close();}
  }
  fs.writeFileSync(path.join(out,'runs.json'),JSON.stringify(runs,null,2));
};
