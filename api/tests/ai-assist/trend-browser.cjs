/* global axe, document, window */
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {openTill}=require('./responsive-checkout.cjs');

module.exports=async function checkSpending(t,{url,token,branch,runs,accounts,receipts}){
  const output=process.env.ASSIST_TRENDS_UI;
  const browser=await require('puppeteer').launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
  t.after(()=>browser.close());
  const screens=[];
  for(const [width,height] of [[320,568],[390,844],[768,1024],[1440,900]]){
    const page=await browser.newPage();
    const errors=await openTill(page,url,{width,height,isMobile:width<1024,hasTouch:width<1024},
      {headers:{authorization:'Bearer '+token,'x-branch-id':String(branch),'content-type':'application/json'}});
    page.setDefaultTimeout(6000);
    for(const [index,{question,reply}] of runs.entries()){
      await page.type('textarea[aria-label="Message AI Assist"]',question);
      await page.keyboard.press('Enter');
      await page.waitForFunction(i=>document.querySelectorAll('.assist-comparison').length===i+1,{},index);
      const card=(await page.$$('.assist-business-report')).at(-1);
      const data=await page.evaluate(()=>window.evidenceResult.json.data);
      assert.deepEqual(data.presentation,reply.presentation);
      const capture=async(stage,pattern='',currency='',name='')=>{
        const expected=reply.presentation.rows.flatMap((row,i)=>
          (!pattern||row[5]===pattern)&&(!currency||row[1]===currency)&&(!name||row[0]===name)
            ?[[row[0],'#/customers/'+reply.customer_ids[i]]]:[]);
        const layout=await card.evaluate(async(el,stage)=>{
          const summary=el.querySelector('.assist-comparison');
          const links=Array.from(el.querySelectorAll('a[href^="#/customers/"]'));
          (stage==='profiles'?links[0]:stage==='controls'?el.querySelector('.assist-report-filter'):summary).scrollIntoView({block:'center',behavior:'instant'});
          const audit=await axe.run(el,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}});
          return {links:links.map(a=>[a.innerText,a.hash]),summary:summary.innerText,
            charts:Array.from(summary.querySelectorAll('section'),section=>({
              heading:section.querySelector('strong').innerText,
              amounts:Array.from(section.querySelectorAll('b'),b=>b.innerText),
              bars:Array.from(section.querySelectorAll('.assist-sales-track span'),b=>b.style.width)
            })),
            overflow:el.scrollWidth-el.clientWidth,violations:audit.violations.map(v=>[v.id,v.nodes.map(n=>n.target)]),
            passes:audit.passes.map(v=>v.id),incomplete:audit.incomplete.map(v=>[v.id,v.nodes.map(n=>n.target)]),
            selects:Array.from(el.querySelectorAll('[data-trend]'),s=>[s.value,s.offsetHeight]),
            rows:Array.from(el.querySelectorAll('tbody tr'),tr=>Array.from(tr.cells,c=>c.innerText))};
        },stage);
        const image='Spending-'+width+'-'+index+'-'+stage+'.png';
        await page.screenshot({path:path.join(path.dirname(output),image)});
        screens.push({width,height,index,stage,pattern,currency,name,image,layout});
        fs.writeFileSync(output,JSON.stringify({accounts,receipts,runs,screens},null,2));
        assert.deepEqual(layout.links,expected);
        assert.deepEqual(layout.violations,[]);
        assert.ok(layout.overflow<=1);
      };
      await capture('all');
      await capture('controls');
      const code=await card.$('[data-trend=code]'),pattern=await card.$('[data-trend=pattern]');
      await code.select('KWD');
      await capture('currency','','KWD');
      await pattern.select('No purchases');
      await capture('empty','No purchases','KWD');
      await code.select('');
      await capture('lost','No purchases');
      await pattern.select('Lower');
      const search=await card.$('input[type=search]');
      await search.type('Lee');
      await capture('profiles','Lower','','Lee');
      await search.focus();
      await page.keyboard.down('Control');await page.keyboard.press('a');await page.keyboard.up('Control');
      await page.keyboard.press('Backspace');
      await pattern.select('');
      await capture('reset');
    }
    assert.deepEqual(errors,[]);
    await page.close();
  }
};
