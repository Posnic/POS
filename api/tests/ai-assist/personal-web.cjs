/* global axe, document, window */
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {openTill}=require('./responsive-checkout.cjs');

module.exports=async function checkPersonal(t,{url,token,branch,question,expected,read,before}){
  const output=process.env.PERSONAL_PROOF;
  const browser=await require('puppeteer').launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
  t.after(()=>browser.close());
  const screens=[];
  for(const [width,height] of [[320,568],[390,844],[768,1024],[1440,900]]){
    const key=expected.catalog_kind;
    const page=await browser.newPage();
    const errors=await openTill(page,url,{width,height,isMobile:width<1024,hasTouch:width<1024},
      {headers:{authorization:'Bearer '+token,'x-branch-id':String(branch),'content-type':'application/json'}});
    page.setDefaultTimeout(15000);
    const capture=async(stage,el)=>{
      const layout=await el.evaluate(async node=>{
        node.scrollIntoView({block:'start',behavior:'instant'});
        const result=await axe.run(node,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}});
        return {overflow:node.scrollWidth-node.clientWidth,checks:result.passes.length,
          controls:Array.from(node.querySelectorAll('button'),el=>[el.innerText,el.disabled,el.getBoundingClientRect().height]),
          stats:Array.from(node.querySelectorAll('dd'),dd=>dd.innerText),
          rows:Array.from(node.querySelectorAll('tbody tr'),r=>Array.from(r.cells,c=>c.textContent)),
          violations:result.violations.map(v=>[v.id,v.nodes.map(n=>n.target)])};
      });
      const image='PersonalWeb-'+width+'-'+stage+'.png';
      await page.screenshot({path:path.join(path.dirname(output),image)});
      screens.push({width,height,stage,image,layout,question,key});
      assert.deepEqual(layout.violations,[]);
      assert.ok(layout.overflow<=1);
      return layout;
    };
    const start=async()=>{
      await page.type('textarea[aria-label="Message AI Assist"]',question);
      await page.keyboard.press('Enter');
      return page.waitForSelector('.assist-price-setup');
    };
    const first=await start();
    await capture('initial',first);
    const cancel=await first.$('button[type=button]');
    await cancel.click();
    await page.waitForSelector('.assist-price-setup',{hidden:true,timeout:2000});
    const form=await start();
    await (await form.$('input[type=text]')).type('Rina Shah');
    await (await form.$('input[type=number]')).type('100');
    await (await form.$('button[type=submit]')).click();
    assert.equal(await form.$eval('input[type=number]',n=>n.validity.rangeOverflow),true);
    await form.$eval('input[type=number]',n=>n.value='');
    await (await form.$('input[type=number]')).type('12');
    await capture('form',form);
    await page.keyboard.press('Enter');
    await page.waitForSelector('.assist-catalog-decision [data-discard-review]');
    const response=await page.evaluate(()=>window.evidenceResult.json.data);
    assert.deepEqual(response.presentation.rows,expected.presentation.rows);
    assert.equal(response.catalog_kind,key);
    const card=await page.$('.assist-business-report');
    const actions=await page.$('.assist-catalog-decision');
    const layout=await capture(key+'-review',card);
    assert.deepEqual(layout.rows,response.presentation.rows.map(row=>row.map(String)));
    const controls=await capture(key+'-actions',actions);
    const approve=width===1440;
    const button=await actions.evaluateHandle((node,approve)=>Array.from(node.querySelectorAll('button')).find(btn=>approve?btn.innerText==='Create price list':btn.hasAttribute('data-discard-review')),approve);
    const suffix=approve?'confirm':'cancel';
    await button.focus();
    const [res]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/reviews/'+response.proposal+'/'+suffix)),page.keyboard.press('Enter')]);
    const result=(await res.json()).data;
    if(approve)assert.equal(result.intent,'catalog_saved');
    else{
      assert.equal(result.state,'cancelled');
      assert.deepEqual(await read(),before);
    }
    await page.waitForFunction(text=>document.querySelector('#ai-assist-chat').innerText.includes(text),{},result.answer);
    const feed=await page.$('.assist-feed');
    await capture(key+'-'+suffix,feed);
    Object.assign(screens.at(-1),{response,result});
    assert.deepEqual(errors,[]);
    await page.close();
  }
  return screens;
};
