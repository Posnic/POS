/* global $, axe, document, innerWidth, window */
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {openTill}=require('./responsive-checkout.cjs');

module.exports=async function checkWallet(t,{url,token,branch,customers,id,earned}){
  const output=earned?path.join(path.dirname(process.env.ASSIST_WALLET_UI),'WalletEarned.json'):process.env.ASSIST_WALLET_UI;
  const browser=await require('puppeteer').launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
  t.after(()=>browser.close());
  const screens=[];
  for(const [width,height] of [[320,568],[390,844],[768,1024],[1440,900]]){
    const page=await browser.newPage();
    const errors=await openTill(page,url,{width,height,isMobile:width<1024,hasTouch:width<1024},
      {headers:{authorization:'Bearer '+token,'x-branch-id':String(branch),'content-type':'application/json'}});
    const snapshot=()=>customers.findOne({_id:id},{projection:{name:1,loyalty:1,branch_id:1}});
    const change=points=>customers.updateOne({_id:id},{$set:{'loyalty.points':points}});
    const steps=earned?['Show loyalty points for New member']:['Show customer loyalty points','Asha Roy','0000','Phone ending in 4321','Refresh'];
    for(const [index,query] of steps.entries()){
      const prev=await page.evaluate(()=>{window.evidenceResult=null;return document.querySelectorAll('.assist-business-report').length});
      if(index===4)await change(0);
      const before=await snapshot();
      if(index===4){
        const button=await page.$('.assist-wallet-refresh');
        if(width<1024)await button.tap();
        else {await button.focus();await page.keyboard.press('Enter');}
      }else{
        await page.evaluate(q=>$('#ai-assist-chat form textarea').val(q).trigger('input').trigger('focus'),query);
        await page.keyboard.press('Enter');
      }
      await page.waitForFunction(i=>window.evidenceResult?.json?.data?.intent==='loyalty_points' &&
        (i<3||document.querySelectorAll('.assist-business-report').length===i-2 && document.querySelector('.assist-wallet-refresh')),{timeout:7000},earned?3:index);
      const {answer,presentation,customer_id,scope}=await page.evaluate(()=>window.evidenceResult.json.data);
      assert.doesNotMatch(answer,/999999|4321|1234/);
      let layout=null;
      if(!earned&&index<3){
        assert.equal(prev,0);
        assert.ok(!presentation&&!customer_id);
        assert.match(answer,index===0?/full name/:/last four digits/);
      }else{
        assert.equal(customer_id,String(id));
        assert.equal(presentation.stats[0][1],before.loyalty.points);
        layout=await page.evaluate(async()=>{
          const card=Array.from(document.querySelectorAll('.assist-business-report')).at(-1);
          const el=Array.from(document.querySelectorAll('.assist-wallet-actions')).at(-1);
          el.scrollIntoView({block:'end',behavior:'instant'});
          const audit=await axe.run({include:[card,el]},{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}});
          return {profile:el.querySelector('a').hash,refresh:document.querySelectorAll('.assist-wallet-refresh').length,display:card.innerText,
            passes:audit.passes.map(p=>p.id),violations:audit.violations.map(v=>v.id),incomplete:audit.incomplete.map(i=>i.id),
            actions:Array.from(el.children,b=>{const r=b.getBoundingClientRect();return {label:b.innerText,height:r.height,visible:r.left>=0&&r.right<=innerWidth&&b.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))}})};
        });
      }
      const capture=(earned?'WalletEarned-':'WalletReview-')+width+'-'+index+'.png';
      await page.screenshot({path:path.join(path.dirname(output),capture)});
      const after=await snapshot();
      assert.deepEqual(after,before);
      screens.push({width,height,index,query,scope,answer,presentation,customer_id,before,after,layout,capture});
      if(layout){
        assert.equal(layout.refresh,1);
        assert.equal(layout.profile,'#/customers/'+id);
        assert.deepEqual(layout.violations,[]);
        assert.ok(layout.actions.every(a=>a.visible&&a.height>=44),JSON.stringify(layout));
      }
    }
    if(!earned)await change(34);
    assert.deepEqual(errors,[]);
    await page.close();
  }
  fs.writeFileSync(output,JSON.stringify({screens,earned},null,2));
};
