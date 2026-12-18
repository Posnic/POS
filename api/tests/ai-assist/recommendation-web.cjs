/* global HTMLAnchorElement, axe, document, window */
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {openTill}=require('./responsive-checkout.cjs');

module.exports=async function checkRecommendations(t,{url,token,branch,question,reply,products,first}){
  const output=process.env.REC_WEB;
  const browser=await require('puppeteer').launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
  t.after(()=>browser.close());
  const screens=[];
  for(const [width,height] of [[320,568],[390,844],[768,1024],[1440,900]]){
    const key=reply.intent;
    const page=await browser.newPage();
    const errors=await openTill(page,url,{width,height,isMobile:width<1024,hasTouch:width<1024},
      {headers:{authorization:'Bearer '+token,'x-branch-id':String(branch),'content-type':'application/json'}});
    page.setDefaultTimeout(15000);
    await page.evaluate(()=>{
      window.exports=[];
      URL.createObjectURL=blob=>{window.exports.push(blob);return 'blob:fixture'};
      HTMLAnchorElement.prototype.click=()=>{};
    });
    await page.type('textarea[aria-label="Message AI Assist"]',question);
    await page.keyboard.press('Enter');
    const card=await page.waitForSelector('.assist-business-report');
    const response=await page.evaluate(()=>window.evidenceResult.json.data);
    assert.deepEqual(response.presentation.rows,reply.presentation.rows);
    const capture=async(stage,el)=>{
      const layout=await el.evaluate(async node=>{
        node.scrollIntoView({block:'start',behavior:'instant'});
        const result=await axe.run(node,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}});
        return {overflow:node.scrollWidth-node.clientWidth,checks:result.passes.length,
          stats:Array.from(node.querySelectorAll('dd'),dd=>dd.innerText),
          rows:Array.from(node.querySelectorAll('tbody tr'),r=>Array.from(r.cells,c=>c.textContent)),
          violations:result.violations.map(v=>[v.id,v.nodes.map(n=>n.target)])};
      });
      const image='Recommendations-'+width+'-'+stage+'.png';
      await page.screenshot({path:path.join(path.dirname(output),image)});
      screens.push({width,height,stage,image,layout,question,key});
      assert.deepEqual(layout.violations,[]);
      assert.ok(layout.overflow<=1);
      return layout;
    };
    const layout=await capture(key+'-report',card);
    const tab=await card.$('[data-display=table]');
    if(tab)await tab.click();
    const pane=await card.$('.assist-data-pane');
    const table=await capture(key+'-rows',pane);
    screens.at(-1).response=response;
    const displayed=[...table.rows];
    for(let i=2;displayed.length<reply.presentation.rows.length;i++){
      assert.ok(i<=6);
      const next=await card.evaluateHandle(n=>[...n.querySelectorAll('button')].find(b=>b.innerText==='Next'));
      await next.focus();
      await page.keyboard.press('Enter');
      const layout=await capture(key+'-page'+i,pane);
      displayed.push(...layout.rows);
    }
    assert.deepEqual(displayed,reply.presentation.rows.map(row=>row.map(String)));
    if(first){
    const action=await page.evaluateHandle(()=>[...document.querySelectorAll('#ai-assist-chat button')].find(n=>n.innerText==='Download full CSV'));
    const press=async()=>{await action.focus();await page.keyboard.press('Enter');};
    await press();
    await page.waitForFunction(()=>window.exports.length===1);
    const csv=await page.evaluate(()=>window.exports[0].text());
    const before=await products.findOne({_id:first});
    try{
      await products.updateOne({_id:first},{$set:{company_price:11}});
      await press();
      await page.waitForFunction(()=>document.querySelector('.assist-record-actions [data-error]')||window.exports.length>1);
      assert.equal(await page.evaluate(()=>window.exports.length),1);
      const actions=await action.evaluateHandle(button=>button.parentElement);
      await capture(key+'-changed',actions);
      const status=await actions.evaluate(node=>node.innerText);
      assert.match(status,/Prices changed/);
      Object.assign(screens.at(-1),{status,csv});
    }finally{
      await products.updateOne({_id:first},{$set:{company_price:before.company_price}});
    }
    }
    assert.deepEqual(errors,[]);
    await page.close();
  }
  return screens;
};
