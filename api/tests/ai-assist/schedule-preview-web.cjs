/* global PosnicPro, axe, document, location, window */
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {openTill}=require('./responsive-checkout.cjs');
const cases=[["10.1","Manage my inventory automatically.","replenishment"],
  ["10.3","Monitor my business and alert me about unusual activities.","business_alerts"],
  ["10.4","Automatically prepare purchase orders when stock is low.","replenishment"],
  ["10.5","Review my business every week and suggest improvements.","business_review"],
  ["10.6","Find opportunities to increase my profit without increasing expenses.","profit_opportunities"],
  ["10.7","Alert me whenever a product goes out of stock.","stockout_alert"],
  ["10.8","Notify me whenever daily sales decrease significantly.","sales_drop"],
  ["10.11","Notify me when supplier prices increase.","purchase_increases"],
  ["10.12","Monitor customer outstanding payments.","customer_balances"],
  ["10.13","Prepare payment reminders every Monday.","payment_reminders"],
  ["10.14","Automatically identify dead stock every month.","dormant_stock"],
  ["10.15","Recommend clearance promotions every week.","clearance_review"],
  ["10.19","Review branch performance every week.","branch_performance"],
  ["10.20","Perform a complete business health check every month.","business_health"]];

module.exports=async function checkSchedules(t,{url,token,branch,db}){
  const output=process.env.SCHEDULE_PREVIEW_WEB;
  const browser=await require('puppeteer').launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
  t.after(()=>browser.close());
  const screens=[];
  const count=()=>db.collection('ask_posnic_schedules').countDocuments({});
  assert.equal(await count(),0);
  for(const [width,height] of [[320,568],[390,844],[768,1024],[1440,900]]){
    if(width===768)await new Promise(resolve=>setTimeout(resolve,61000));
    for(const [key,question,report] of cases){
      const page=await browser.newPage();
      const errors=await openTill(page,url,{width,height,isMobile:width<1024,hasTouch:width<1024},
        {headers:{authorization:'Bearer '+token,'x-branch-id':String(branch),'content-type':'application/json'}});
      page.setDefaultTimeout(10000);
      await page.type('textarea[aria-label="Message AI Assist"]',question);
      await page.keyboard.press('Enter');
      await page.waitForFunction(()=>window.evidenceResult);
      const response=await page.evaluate(()=>window.evidenceResult.json.data);
      const draft=response.schedule_setup;
      assert.equal(draft?.report||response.intent,report,key+' '+response.answer);
      if(!draft)assert.deepEqual(response.presentations[0].rows[0].slice(0,5),['Cereal',2,1,-10,10]);
      const card=await page.waitForSelector(draft?'.assist-schedule':'.assist-business-report');
      const layout=await card.evaluate(async node=>{
        node.scrollIntoView({block:'start',behavior:'instant'});
        const result=await axe.run(node,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}});
        return {overflow:node.scrollWidth-node.clientWidth,checks:result.passes.length,text:node.innerText,
          violations:result.violations.map(v=>[v.id,v.nodes.map(n=>n.target)])};
      });
      const image='Automation-'+width+'-'+key+'.png';
      await page.screenshot({path:path.join(path.dirname(output),image)});
      await card.evaluate(node=>node.scrollIntoView({block:'end',behavior:'instant'}));
      await page.screenshot({path:path.join(path.dirname(output),image.replace('.png','-end.png'))});
      assert.deepEqual(layout.violations,[]);
      assert.ok(layout.overflow<=1);
      let blocked=false,opened=false;
      if(draft){
        assert.equal(draft.timezone,'Asia/Kolkata');
        assert.ok(layout.text.includes(response.schedule_preview.title));
        const link=await card.$('a');
        await page.evaluate(()=>{window.getLocal=PosnicPro.local.get;PosnicPro.local.get=()=> 'another-outlet';});
        await link.focus();
        await page.keyboard.press('Enter');
        blocked=await page.evaluate(()=>!PosnicPro.pendingAssistSchedule&&!location.hash&&document.querySelector('.assist-schedule [role=status]').innerText.includes('outlet changed'));
        assert.equal(blocked,true);
        await page.evaluate(()=>{PosnicPro.local.get=window.getLocal;});
        await link.focus();
        await page.keyboard.press('Enter');
        await page.waitForFunction(()=>location.hash==='#/settings/ai');
        const pending=await page.evaluate(()=>PosnicPro.pendingAssistSchedule);
        assert.deepEqual(pending,{...draft,schedule_request_id:response.schedule_request_id});
        opened=true;
      }
      assert.deepEqual(errors,[]);
      assert.equal(await count(),0);
      screens.push({key,width,height,question,report,image,layout,blocked,opened,answer:response.answer,preview:response.schedule_preview,
        frequency:draft?.frequency,weekday:draft?.weekday,threshold:draft?.decline_percent,private:draft?.account_email_only,schedules:0});
      await page.close();
    }
  }
  fs.writeFileSync(output,JSON.stringify(screens,null,2));
};
