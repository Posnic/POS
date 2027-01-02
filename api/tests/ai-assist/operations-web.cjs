/* global HTMLAnchorElement, axe, document, window */
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {openTill}=require('./responsive-checkout.cjs');

module.exports=async function checkOperations(t,{url,token,branch,cases}){
  const output=process.env.OPS_WEB;
  const browser=await require('puppeteer').launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
  t.after(()=>browser.close());
  const screens=[];
  for(const [width,height] of [[320,568],[390,844],[768,1024],[1440,900]]){
    for(const [key,{question,reply}] of Object.entries(cases)){
    const page=await browser.newPage();
    const errors=await openTill(page,url,{width,height,isMobile:width<1024,hasTouch:width<1024},
      {headers:{authorization:'Bearer '+token,'x-branch-id':String(branch),'content-type':'application/json'}});
    page.setDefaultTimeout(15000);
    if(process.env.AXE_CORE_PATH)await page.addScriptTag({path:process.env.AXE_CORE_PATH});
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
      const image='Operations-'+width+'-'+stage+'.png';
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
    if(width===320 && ['9.3','9.12','9.13'].includes(key)){
      const lines=await pane.$$eval('tbody tr td:nth-child(2)',cells=>cells.map(cell=>{
        const range=document.createRange();
        range.selectNodeContents(cell);
        return range.getClientRects().length;
      }));
      assert.ok(lines.length>0 && lines.every(n=>n===1),JSON.stringify(lines));
    }
    const displayed=[...table.rows];
    for(let i=2;displayed.length<reply.presentation.rows.length;i++){
      assert.ok(i<=8);
      const next=await card.evaluateHandle(n=>[...n.querySelectorAll('button')].find(b=>b.innerText==='Next'));
      await next.focus();
      await page.keyboard.press('Enter');
      const layout=await capture(key+'-page'+i,pane);
      displayed.push(...layout.rows);
    }
    assert.deepEqual(displayed,reply.presentation.rows.map(row=>row.map(v=>String(v??''))));
    if(reply.intent==='stock_movements' && reply.stock_direction==='outliers'){
      const checked=page.waitForResponse(r=>r.url().endsWith('/reports/stock-movements/verify'));
      await page.evaluate(()=>[...document.querySelectorAll('#ai-assist-chat button')].find(b=>b.textContent==='Download full CSV').click());
      assert.equal((await checked).status(),200);
      await page.waitForFunction(()=>window.exports.length===1);
      const csv=await page.evaluate(()=>window.exports[0].text());
      assert.deepEqual(csv.trim().replaceAll('"','').split(/\r?\n/),
        [reply.presentation.columns,...reply.presentation.rows].map(row=>row.join(',')));
      screens.at(-1).csv=csv;
    }
    assert.deepEqual(errors,[]);
    screens.at(-1).response=response;
    await page.close();
    }
  }
  return screens;
};
