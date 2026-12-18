/* global $, axe, document, innerWidth, window */
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {openTill}=require('./responsive-checkout.cjs');

module.exports=async function checkInactive(t,{url,token,branch,accounts,receipts,runs}){
  const output=process.env.ASSIST_INACTIVE_UI;
  const browser=await require('puppeteer').launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
  t.after(()=>browser.close());
  const screens=[];
  for(const [width,height] of [[320,568],[390,844],[768,1024],[1440,900]]){
    const page=await browser.newPage();
    const errors=await openTill(page,url,{width,height,isMobile:width<1024,hasTouch:width<1024},
      {headers:{authorization:'Bearer '+token,'x-branch-id':String(branch),'content-type':'application/json'}});
    const query=runs[width===320||width===768?0:1].question;
    await page.evaluate(q=>$('#ai-assist-chat form textarea').val(q).trigger('input').trigger('focus'),query);
    await page.keyboard.press('Enter');
    const periods=['3 months','90 days','6 months','30 days','3 months'];
    for(const [index,period] of periods.entries()){
      await page.waitForFunction(i=>document.querySelectorAll('.assist-business-report').length===i+1 && document.querySelector('.assist-inactivity button'),{timeout:8000},index);
      const choices=(await page.$$('.assist-inactivity')).at(-1);
      await choices.evaluate(el=>el.scrollIntoView({block:'end',behavior:'instant'}));
      const {scope,intent,presentation,inactivity_window,answer}=await page.evaluate(()=>window.evidenceResult.json.data);
      assert.equal(intent,'lapsed_customers');
      assert.equal(inactivity_window,period);
      const layout=await choices.evaluate(async el=>{
        const card=Array.from(document.querySelectorAll('.assist-business-report')).at(-1);
        const audit=await axe.run({include:[card,el]},{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}});
        return {heading:el.querySelector('strong').innerText,passes:audit.passes.map(p=>p.id),violations:audit.violations.map(v=>v.id),incomplete:audit.incomplete.map(i=>i.id),
          buttons:Array.from(el.querySelectorAll('button'),b=>{
            const r=b.getBoundingClientRect();
            return {label:b.innerText,height:r.height,visible:r.left>=0&&r.right<=innerWidth&&b.scrollWidth<=b.clientWidth+1&&b.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))};
          })};
      });
      const capture='Inactive-'+width+'-'+index+'.png';
      await page.screenshot({path:path.join(path.dirname(output),capture)});
      assert.deepEqual(layout.violations,[]);
      assert.equal(layout.heading,'No purchases in the last '+period);
      assert.ok(layout.buttons.length===3 && layout.buttons.every(b=>b.visible&&b.height>=44&&b.label!==period),JSON.stringify(layout));
      screens.push({width,height,index,query:index?'Show inactive customers for '+period:query,period,scope,answer,rows:presentation.rows,layout,capture});
      if(index+1<periods.length){
        const buttons=await choices.$$('button');
        const button=buttons[layout.buttons.findIndex(b=>b.label===periods[index+1])];
        if(width<1024)await button.tap();
        else {await button.focus();await page.keyboard.press('Enter');}
      }
    }
    assert.deepEqual(errors,[]);
    await page.close();
  }
  fs.writeFileSync(output,JSON.stringify({accounts,receipts,screens},null,2));
};
