/* global HTMLAnchorElement, axe, document, window */
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {openTill}=require('./responsive-checkout.cjs');

module.exports=async function checkRegisters(t,{url,token,branch,db,cases,main,screens,output=process.env.REGISTER_WEB}){
  const browser=await require('puppeteer').launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
  t.after(()=>browser.close());
  for(const [width,height] of [[320,568],[390,844],[768,1024],[1440,900]]){
    for(const {question,reply,correctCount} of cases){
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
      // Keep the selected filter visible with the result on compact screens.
      if (correctCount && ['Differences','Unverified','Balanced'].includes(stage)) {
        const active=await page.$('[aria-label="Register results"] [aria-pressed="true"]');
        assert.equal(await active.evaluate(node=>node.innerText),stage);
        await active.evaluate(node=>node.scrollIntoView({block:'start',behavior:'instant'}));
      }
      const image='RegisterWeb-'+key+'-'+width+'-'+stage+'.png';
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
    if(key!=='cash_balance'){
      const group=await card.$('[aria-label="Register results"]');
      for(const button of await group.$$('button')){
        const label=await button.evaluate(el=>el.innerText);
        if(label==='All')continue;
        await button.focus();await page.keyboard.press('Enter');
        const filtered=await capture(label,pane);
        assert.deepEqual(filtered.rows,layout.rows.filter(r=>label==='Balanced'?r[3]==='Balanced':label==='Unverified'?['—','Check records'].includes(r[3]):/^(Short|Over)/.test(r[3])));
      }
    }
    const action=await page.evaluateHandle(()=>[...document.querySelectorAll('#ai-assist-chat button')].find(n=>n.innerText==='Download full CSV'));
    const press=async()=>{await action.focus();await page.keyboard.press('Enter');};
    await press();
    await page.waitForFunction(()=>window.exports.length===1);
    const csv=await page.evaluate(()=>window.exports[0].text());
    const store=db.collection('cashregister');
    if(correctCount)assert.match(csv,/Check records/);
    const delta=correctCount?main.closing_counted-main.countedAmount[0].value:1;
    const field=correctCount?'countedAmount.0.value':key==='cash_balance'?'opening_float':'closing_counted';
    try{
      await store.updateOne({_id:main._id},{$inc:{[field]:delta}});
      await press();
      await page.waitForFunction(()=>document.querySelector('.assist-record-actions [data-error]') || window.exports.length>1);
      assert.equal(await action.evaluate(button=>button.disabled),false);
      assert.equal(await page.evaluate(()=>window.exports.length),1);
      const actions=await action.evaluateHandle(button=>button.parentElement);
      await capture('changed',actions);
      const status=await actions.evaluate(node=>node.innerText);
      assert.match(status,/Register figures changed/);
      Object.assign(screens.at(-1),{status,csv,scope:response.scope});
    }finally{
      await store.updateOne({_id:main._id},{$inc:{[field]:-delta}});
    }
    assert.deepEqual(errors,[]);
    await page.close();
    }
  }
  fs.writeFileSync(output,JSON.stringify(screens,null,2));
};
