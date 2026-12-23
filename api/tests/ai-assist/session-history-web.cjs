/* global document */
'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const puppeteer=require('puppeteer');
const {openTill}=require('./responsive-checkout.cjs');
module.exports=async function({url,token,branch,result,current}){
  const dir=process.env.ASSIST_SESSION_WEB;
  fs.mkdirSync(dir,{recursive:true});
  const browser=await puppeteer.launch({headless:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
  try{
    for(const [width,height] of [[320,568],[568,320],[768,1024],[1440,900]]){
      const page=await browser.newPage();
      page.setDefaultTimeout(6000);
      const errors=await openTill(page,url,{width,height,isMobile:width<768},{headers:{authorization:'Bearer '+token,'x-branch-id':String(branch)}});
      const checks=[];
      for(const [mode,answer] of [['current',current],['restricted',result],['reopened',current]]){
        await page.click('header [data-do=history]');
        const selector='.assist-history [data-chat="'+answer.conversation_id+'"]';
        await page.waitForSelector(selector,{visible:true});
        await page.click(selector);
        await page.waitForSelector('#assist-drawer',{hidden:true});
        const expected=mode==='restricted'?'unavailable with your current permissions':'One-purchase customers';
        await page.waitForFunction(text=>document.querySelector('#ai-assist-chat').innerText.includes(text),{},expected);
        const state=await page.$eval('#ai-assist-chat',el=>({text:el.innerText,overflow:el.scrollWidth-el.clientWidth}));
        assert.ok(state.overflow<=1);
        assert.doesNotMatch(state.text,/375\.00|Repeat-purchase customers/);
        if(mode==='restricted')assert.doesNotMatch(state.text,/125\.00|One-purchase customers/);
        if(mode!=='restricted'){
          assert.match(state.text,/Current session only/);
          assert.ok(state.text.includes(current.answer.split('\n')[0]));
          assert.doesNotMatch(state.text,/Repeat customers for this year/i);
        }
        checks.push({mode,...state});
        await page.screenshot({path:path.join(dir,width+'-'+mode+'.png')});
      }
      assert.deepEqual(errors,[]);
      fs.writeFileSync(path.join(dir,width+'.json'),JSON.stringify({width,height,checks,errors},null,2));
      await page.close();
    }
  }finally{await browser.close()}
};
