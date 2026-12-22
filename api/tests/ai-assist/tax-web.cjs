/* global HTMLAnchorElement, axe, document, window */
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {openTill}=require('./responsive-checkout.cjs');

module.exports=async function checkGST(t,{url,token,branch,db,question,reply,purchase}){
  const screens=[];
  const output=process.env.TAX_WEB;
  const browser=await require('puppeteer').launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
  t.after(()=>browser.close());
  for(const [width,height] of [[320,568],[390,844],[768,1024],[1440,900]]){

    const key=reply.intent;
    const page=await browser.newPage();
    const errors=await openTill(page,url,{width,height,isMobile:width<1024,hasTouch:width<1024},
      {headers:{authorization:'Bearer '+token,'x-branch-id':String(branch),'content-type':'application/json'}});
    page.setDefaultTimeout(6000);
    await page.evaluate(()=>{
      window.exports=[];
      URL.createObjectURL=blob=>{window.exports.push(blob);return 'blob:fixture'};
      HTMLAnchorElement.prototype.click=()=>{};
    });
    await page.type('textarea[aria-label="Message AI Assist"]',question);
    await page.keyboard.press('Enter');
    await page.waitForFunction(()=>[...document.querySelectorAll('#ai-assist-chat button')].some(n=>n.innerText==='Download full CSV'));
    const response=await page.evaluate(()=>window.evidenceResult.json.data);
    assert.deepEqual(response.metrics,reply.metrics);
    const cards=await page.$$('.assist-business-report');
    const capture=async(stage,el)=>{
      const layout=await el.evaluate(async node=>{
        node.scrollIntoView({block:'start',behavior:'instant'});
        const result=await axe.run(node,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}});
        return {overflow:node.scrollWidth-node.clientWidth,checks:result.passes.length,
          stats:Array.from(node.querySelectorAll('dd'),dd=>dd.innerText),
          rows:Array.from(node.querySelectorAll('tbody tr'),r=>Array.from(r.cells,c=>c.textContent)),
          violations:result.violations.map(v=>[v.id,v.nodes.map(n=>n.target)])};
      });
      const image='TaxWeb-'+width+'-'+stage+'.png';
      await page.screenshot({path:path.join(path.dirname(output),image)});
      screens.push({width,height,stage,image,layout,question,key});
      assert.deepEqual(layout.violations,[]);
      assert.ok(layout.overflow<=1);
      return layout;
    };
    const card=cards[0];
    const layout=await capture('report',card);
    assert.deepEqual(layout.rows,reply.presentation.rows);
    const pane=await card.$('.assist-data-pane');
    await capture('rows',pane);
    const search=await card.$('input[type=search]');
    await search.type('sgst');
    assert.deepEqual((await capture('filtered',pane)).rows,[layout.rows[2]]);
    await search.focus();
    await page.keyboard.press('Escape');
    assert.deepEqual(await card.$$eval('tbody tr',rr=>rr.map(r=>Array.from(r.cells,c=>c.textContent))),layout.rows);
    const link=await page.$eval('.assist-record-actions a',el=>el.getAttribute('href'));
    assert.ok(link.endsWith('#/taxpayable'),link);
    const action=await page.evaluateHandle(()=>[...document.querySelectorAll('#ai-assist-chat button')].find(n=>n.innerText==='Download full CSV'));
    const press=async()=>{await action.focus();await page.keyboard.press('Enter');};
    await press();
    await page.waitForFunction(()=>window.exports.length===1);
    const csv=await page.evaluate(()=>window.exports[0].text());
    const store=db.collection('receivings');
    const field='items.0.sgst_tax';
    try{
      await store.updateOne({_id:purchase._id},{$inc:{[field]:1}});
      await press();
      await page.waitForFunction(()=>document.querySelector('.assist-record-actions [data-error]') || window.exports.length>1);
      assert.equal(await action.evaluate(button=>button.disabled),false);
      assert.equal(await page.evaluate(()=>window.exports.length),1);
      const actions=await action.evaluateHandle(button=>button.parentElement);
      await capture('changed',actions);
      const status=await actions.evaluate(node=>node.innerText);
      assert.match(status,/Tax figures changed/);
      Object.assign(screens.at(-1),{status,csv,scope:response.scope,link,response});
    }finally{
      await store.updateOne({_id:purchase._id},{$inc:{[field]:-1}});
    }
    assert.deepEqual(errors,[]);
    await page.close();
  }
  fs.writeFileSync(output,JSON.stringify(screens,null,2));
};
