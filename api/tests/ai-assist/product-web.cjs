/* global HTMLAnchorElement, axe, window */
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {openTill}=require('./responsive-checkout.cjs');

module.exports=async function checkProducts(t,{url,token,branch,question,reply}){
  const output=process.env.PRODUCT_WEB;
  const browser=await require('puppeteer').launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
  t.after(()=>browser.close());
  const screens=[];
  for(const [width,height] of [[320,568],[390,844],[768,1024],[1440,900]]){
    const key='product_profit';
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
    await page.waitForSelector('.assist-business-report');
    const cards=await page.$$('.assist-business-report');
    const views=reply.presentations;
    assert.equal(cards.length,views.length);
    const capture=async(stage,el)=>{
      const layout=await el.evaluate(async node=>{
        node.scrollIntoView({block:'start',behavior:'instant'});
        const result=await axe.run(node,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}});
        return {overflow:node.scrollWidth-node.clientWidth,checks:result.passes.length,
          amounts:Array.from(node.querySelectorAll('.assist-bar-row b'),n=>n.innerText),
          stats:Array.from(node.querySelectorAll('dd'),dd=>dd.innerText),
          rows:Array.from(node.querySelectorAll('tbody tr'),r=>Array.from(r.cells,c=>c.textContent)),
          violations:result.violations.map(v=>[v.id,v.nodes.map(n=>n.target)])};
      });
      const image='ProductWeb-'+width+'-'+stage+'.png';
      await page.screenshot({path:path.join(path.dirname(output),image)});
      screens.push({width,height,stage,image,layout,question,key});
      assert.deepEqual(layout.violations,[]);
      assert.ok(layout.overflow<=1);
      return layout;
    };
    for(const [i,card] of cards.entries()){
      const layout=await capture(key+i,card);
      assert.deepEqual(layout.amounts,views[i].rows.map(row=>row[4].toFixed(views[i].currencyDigits)));
      const button=await card.$('[data-display="table"]');
      if(button){await button.focus();await page.keyboard.press('Enter');}
      const pane=await card.$('.assist-data-pane');
      const rows=await capture(key+i+'-rows',pane);
      assert.deepEqual(rows.rows,views[i].rows.map(row=>row.map((v,j)=>j<2?String(v):v.toFixed(views[i].currencyDigits))));
      assert.deepEqual(layout.stats,(views[i].stats||[]).map(pair=>String(pair[1])));
    }
    assert.deepEqual(errors,[]);
    await page.close();
  }
  return screens;
};
