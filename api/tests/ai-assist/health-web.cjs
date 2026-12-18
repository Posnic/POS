/* global HTMLAnchorElement, axe, document, window */
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {openTill}=require('./responsive-checkout.cjs');

module.exports=async function checkHealth(t,{url,token,branch,direct,report,db,purchase}){
  const output=process.env.HEALTH_WEB;
  const browser=await require('puppeteer').launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
  t.after(()=>browser.close());
  const screens=[];
  for(const [width,height] of [[320,568],[390,844],[768,1024],[1440,900]]){
    const page=await browser.newPage();
    const errors=await openTill(page,url,{width,height,isMobile:width<1024,hasTouch:width<1024},
      {headers:{authorization:'Bearer '+token,'x-branch-id':String(branch),'content-type':'application/json'}});
    page.setDefaultTimeout(6000);
    await page.evaluate(()=>{
      window.exports=[];
      URL.createObjectURL=blob=>{window.exports.push(blob);return 'blob:fixture'};
      HTMLAnchorElement.prototype.click=()=>{};
    });
    await page.type('textarea[aria-label="Message AI Assist"]',direct);
    await page.keyboard.press('Enter');
    await page.waitForFunction(()=>document.querySelectorAll('.assist-business-report').length===4);
    const response=await page.evaluate(()=>window.evidenceResult.json.data);
    assert.deepEqual(response.presentations.map(v=>v.rows),report.presentations.map(v=>v.rows));
    const summaries=await page.$$eval('.assist-business-report',cards=>cards.map(c=>c.querySelector('small').innerText));
    assert.deepEqual(summaries.map(s=>s.includes('Snapshot')), [false,false,true,true]);
    const cards=await page.$$('.assist-business-report');
    const capture=async(stage,el)=>{
      const layout=await el.evaluate(async node=>{
        node.scrollIntoView({block:'start',behavior:'instant'});
        const result=await axe.run(node,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}});
        return {overflow:node.scrollWidth-node.clientWidth,checks:result.passes.length,
          violations:result.violations.map(v=>[v.id,v.nodes.map(n=>n.target)])};
      });
      const image='HealthWeb-'+width+'-'+stage+'.png';
      await page.screenshot({path:path.join(path.dirname(output),image)});
      screens.push({width,height,stage,image,layout,summaries});
      fs.writeFileSync(output,JSON.stringify(screens,null,2));
      assert.deepEqual(layout.violations,[]);
      assert.ok(layout.overflow<=1);
    };
    await capture('performance',cards[0]);
    await capture('stock',cards[2]);
    await capture('balances',cards[3]);
    const action=await page.evaluateHandle(()=>[...document.querySelectorAll('#ai-assist-chat button')].find(n=>n.innerText==='Download full CSV'));
    const press=async()=>{await action.focus();await page.keyboard.press('Enter');};
    await press();
    await page.waitForFunction(()=>window.exports.length===1);
    const csv=await page.evaluate(()=>window.exports[0].text());
    assert.match(csv,/Current inventory/);
    assert.match(csv,/Receivables and payables/);
    assert.match(csv,/Net profit/);
    const supplies=db.collection('receivings');
    try{
      await supplies.updateOne({_id:purchase._id},{$set:{paid_amount:50}});
      await press();
      await page.waitForFunction(()=>document.querySelector('.assist-record-actions [data-error]') || window.exports.length>1);
      assert.equal(await action.evaluate(button=>button.disabled),false);
      assert.equal(await page.evaluate(()=>window.exports.length),1);
      const actions=await action.evaluateHandle(button=>button.parentElement);
      await capture('changed',actions);
      const status=await actions.evaluate(node=>node.innerText);
      assert.match(status,/figures changed/);
      Object.assign(screens.at(-1),{status,csv});
      fs.writeFileSync(output,JSON.stringify(screens,null,2));
    }finally{
      await supplies.updateOne({_id:purchase._id},{$set:{paid_amount:25}});
    }
    assert.deepEqual(errors,[]);
    await page.close();
  }
};
