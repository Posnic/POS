/* global document, innerWidth */
'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const {openTill}=require('./responsive-checkout.cjs');

module.exports=async function checkProductRatios(t,{url,token,branch,question,margin,profit}){
  const output=process.env.PRODUCT_RATIO_WEB;
  const browser=await require('puppeteer').launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN});
  t.after(()=>browser.close());
  const screens=[];
  for(const [width,height] of [[320,568],[768,1024],[1440,900]]){
    for(const [measure,prompt,expected] of [
      ['margin','Rank products by gross margin',margin],
      ['profit','Which products have the highest gross profit?',profit]
    ]){
      const page=await browser.newPage();
      page.setDefaultTimeout(12000);
      const errors=await openTill(page,url,{width,height,isMobile:width<1024,hasTouch:width<1024},
        {headers:{authorization:'Bearer '+token,'x-branch-id':String(branch),'content-type':'application/json'}});
      const requests=[];
      page.on('request',req=>{
        if(req.url().endsWith('/ask-posnic/ask'))requests.push(JSON.parse(req.postData()).question);
      });
      const input='textarea[aria-label="Message AI Assist"]';
      await page.type(input,question);
      await page.keyboard.press('Enter');
      await page.waitForFunction(text=>Array.from(document.querySelectorAll('.assist-record-actions button'))
        .some(b=>b.textContent===text),{},prompt);
      const choice=await page.evaluateHandle(text=>Array.from(document.querySelectorAll('.assist-record-actions button'))
        .find(b=>b.textContent===text),prompt);
      await choice.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
      const fits=await choice.evaluate(el=>{
        const rect=el.getBoundingClientRect();
        return rect.left>=0 && rect.right<=innerWidth && el.scrollWidth<=el.clientWidth+1 &&
          el.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2));
      });
      assert.ok(fits,width+' '+measure);
      if(measure==='margin')await page.screenshot({path:path.join(output,width+'-choice.png')});
      if(width<1024)await choice.tap();
      else {await choice.focus();await page.keyboard.press('Enter');}
      await page.waitForFunction((selector,text)=>document.querySelector(selector).value===text,{},input,prompt);
      assert.deepEqual(requests,[question]);
      await page.focus(input);
      await page.keyboard.press('Enter');
      await page.waitForSelector('.assist-ranking-download button');
      const card=await page.waitForSelector('.assist-business-report');
      await card.evaluate(el=>el.scrollIntoView({block:'start',behavior:'instant'}));
      await card.$eval('[data-display="chart"]',el=>el.click());
      const bars=await card.$$eval('.assist-bar-row',nodes=>nodes.map(n=>n.innerText));
      assert.deepEqual(bars,expected.map(([name,,,,amount])=>
        name+'\n'+(measure==='margin'?amount+'%':amount.toFixed(2))));
      assert.deepEqual(requests,[question,prompt]);
      assert.deepEqual(errors,[]);
      await page.screenshot({path:path.join(output,width+'-'+measure+'.png')});
      screens.push({width,height,measure,requests,bars,fits});
      fs.writeFileSync(path.join(output,'screens.json'),JSON.stringify(screens,null,2));
      await page.close();
    }
  }
};
