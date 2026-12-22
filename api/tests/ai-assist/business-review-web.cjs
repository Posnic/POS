/* global axe, document, window */
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {openTill}=require('./responsive-checkout.cjs');

module.exports=async function checkReview(t,{url,token,branch,report,annual,recommendation}){
  const output=process.env.BUSINESS_WEB;
  const browser=await require('puppeteer').launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
  t.after(()=>browser.close());
  const screens=[];
  for(const [width,height] of [[320,568],[390,844],[768,1024],[1440,900]]){
    const page=await browser.newPage();
    const errors=await openTill(page,url,{width,height,isMobile:width<1024,hasTouch:width<1024},
      {headers:{authorization:'Bearer '+token,'x-branch-id':String(branch),'content-type':'application/json'}});
    page.setDefaultTimeout(6000);
    const cases=[['monthly','Generate a monthly business performance report.',report],
      ['annual',"Compare this year's performance with last year.",annual],
      ['actions','Recommend actions to improve business performance last month',recommendation]];
    for(const [index,[name,question,reply]] of cases.entries()){
      await page.type('textarea[aria-label="Message AI Assist"]',question);
      await page.keyboard.press('Enter');
      await page.waitForFunction(i=>document.querySelectorAll('[data-display=waterfall]').length===i+1,{},index);
      const switcher=(await page.$$('[data-display=waterfall]')).at(-1);
      await switcher.focus();
      await page.keyboard.press('Enter');
      await page.waitForFunction(i=>document.querySelectorAll('.assist-waterfall').length===i+1,{},index);
      const data=await page.evaluate(()=>window.evidenceResult.json.data);
      const [view,chart]=data.presentations;
      assert.deepEqual(view.rows,reply.presentations[0].rows);
      assert.equal(data.answer,reply.answer);
      const [table,bridge]=(await page.$$('.assist-business-report')).slice(-2);
      const measure=await table.evaluate(el=>({
        rows:Array.from(el.querySelectorAll('tbody tr'),tr=>Array.from(tr.cells,c=>c.textContent)),
        highlights:Array.from(el.querySelectorAll('tr.assist-profit-total'),tr=>tr.cells[0].innerText),
        changes:Array.from(el.querySelectorAll('.assist-metric-change'),e=>e.textContent)
      }));
      assert.deepEqual(measure.rows,view.rows);
      assert.deepEqual(measure.highlights,['Gross profit','Net profit']);
      if(name!=='annual')assert.deepEqual(measure.changes,['Up 300.00','Down 100.00','Up 1','Down 350.00']);
      const details=[];
      for(const button of await bridge.$$('.assist-waterfall button')){
        await button.focus();
        await page.keyboard.press('Enter');
        details.push(await bridge.$eval('output',el=>el.textContent));
      }
      assert.equal(details.length,chart.rows.length+2);
      assert.equal(new Set(details).size,details.length);
      for(const [stage,card,selector] of [['metrics',table,'dl'],['figures',table,'.assist-performance-table'],['profit',table,'tbody tr:last-child'],['drivers',bridge,'.assist-waterfall']]){
        const layout=await card.evaluate(async(el,selector)=>{
          const target=el.querySelector(selector);
          target.scrollIntoView({block:selector.includes('last-child')?'end':'start',behavior:'instant'});
          const audit=await axe.run(el,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}});
          const heads=Array.from(el.querySelectorAll('th'),th=>th.getBoundingClientRect().height);
          const splitAmounts=Array.from(el.querySelectorAll('.assist-performance-table td:not(:first-child)')).filter(td=>{
            const range=document.createRange();
            range.selectNodeContents(td);
            return range.getClientRects().length>1;
          }).map(td=>td.textContent);
          return {heads,splitAmounts,overflow:Math.max(el.scrollWidth-el.clientWidth,target.scrollWidth-target.clientWidth),
            violations:audit.violations.map(v=>[v.id,v.nodes.map(n=>n.target)]),checks:audit.passes.length};
        },selector);
        const image='BusinessWeb-'+name+'-'+width+'-'+stage+'.png';
        await page.screenshot({path:path.join(path.dirname(output),image)});
        screens.push({name,question,width,height,stage,image,layout,measure,details});
        fs.writeFileSync(output,JSON.stringify(screens,null,2));
        assert.deepEqual(layout.violations,[]);
        assert.deepEqual(layout.splitAmounts,[]);
        assert.ok(layout.overflow<=1);
      }
    }
    assert.deepEqual(errors,[]);
    await page.close();
  }
};
