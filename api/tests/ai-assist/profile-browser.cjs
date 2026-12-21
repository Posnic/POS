/* global HTMLAnchorElement, axe, document, window */
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {openTill}=require('./responsive-checkout.cjs');

module.exports=async function checkProfile(t,{url,token,branch,question,who,records,catalog,db,tea}){
  const prefix=tea?'ProfileCheck':'ProfileBill';
  const output=path.join(path.dirname(process.env.ASSIST_PROFILE_UI),prefix+'.json');
  const table=db.collection(tea?'items':'sales');
  const target=tea?{_id:tea}:{_id:records[1]._id};
  const field=tea?'available_quantity':'payment_pending';
  const change=value=>table.updateOne(target,{$set:{[field]:value}});
  const value=async()=>(await table.findOne(target))[field];
  const initial=await value();
  const browser=await require('puppeteer').launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
  t.after(()=>browser.close());
  const screens=[];
  for(const [width,height] of [[320,568],[390,844],[768,1024],[1440,900]]){
    const page=await browser.newPage();
    const errors=await openTill(page,url,{width,height,isMobile:width<1024,hasTouch:width<1024},
      {headers:{authorization:'Bearer '+token,'x-branch-id':String(branch),'content-type':'application/json'}});
    page.setDefaultTimeout(7000);
    await page.evaluate(()=>{
      const create=URL.createObjectURL.bind(URL);
      window.downloads=[];
      URL.createObjectURL=blob=>{
        if(blob.type.startsWith('text/csv'))window.downloads.push(blob.text());
        return create(blob);
      };
      const click=HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click=function(){
        if(!this.download)return click.call(this);
      };
    });
    const responses=[];
    page.on('response',res=>{if(res.url().endsWith('/reports/customer-profile'))responses.push(res.status());});
    await page.type('textarea[aria-label="Message AI Assist"]',question);
    await page.keyboard.press('Enter');
    const capture=async(stage,el)=>{
      const layout=await el.evaluate(async el=>{
        el.scrollIntoView({block:'center',behavior:'instant'});
        const card=Array.from(document.querySelectorAll('.assist-business-report')).at(-1);
        const actions=Array.from(document.querySelectorAll('.assist-profile-actions')).at(-1);
        const audit=await axe.run({include:[card,actions]},{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}});
        return {profile:actions.querySelector('a').hash,status:actions.querySelector('small').innerText,
          controls:Array.from(actions.querySelectorAll('a,button'),b=>[b.innerText,b.offsetHeight]),
          items:Array.from(card.querySelectorAll('a'),a=>a.hash),rows:Array.from(card.querySelectorAll('tbody tr'),r=>Array.from(r.cells,c=>c.innerText)),
          violations:audit.violations.map(v=>v.id),incomplete:audit.incomplete.map(v=>v.id),
          manualChecks:audit.incomplete.flatMap(v=>v.nodes.map(n=>({
            rule:v.id,target:n.target,reason:n.failureSummary,text:n.html.slice(0,240)
          }))),overflow:card.scrollWidth-card.clientWidth};
      });
      const {answer,period,customer_id,customer_profile,presentation}=await page.evaluate(()=>window.evidenceResult.json.data);
      const image=prefix+'-'+width+'-'+stage+'.png';
      await page.screenshot({path:path.join(path.dirname(output),image)});
      const downloads=await page.evaluate(()=>Promise.all(window.downloads));
      screens.push({width,height,stage,image,layout,answer,period,customer_id,customer_profile,presentation,
        downloads,responses:[...responses],observed:await value()});
      assert.equal(layout.profile,'#/customers/'+who);
      assert.equal(customer_id,String(who));
      assert.deepEqual(layout.violations,[]);
      assert.ok(layout.overflow<=1);
      assert.ok(layout.controls.length===2&&layout.controls.every(([,height])=>height>=44),JSON.stringify(layout.controls));
      if(customer_profile==='recommend')assert.deepEqual(layout.items,['#/items/'+tea]);
    };
    const exportReport=async(stage,count)=>{
      await page.waitForFunction(n=>document.querySelectorAll('.assist-profile-actions button').length===n,{},count);
      const actions=(await page.$$('.assist-profile-actions')).at(-1);
      const card=(await page.$$('.assist-business-report')).at(-1);
      await capture(stage,card);
      const button=await actions.$('button');
      await button.focus();await page.keyboard.press('Enter');
      await page.waitForFunction(el=>el.innerText.includes('CSV download started.'),{},actions);
      await capture(stage+'-csv',actions);
      assert.equal(screens.at(-1).downloads.length,count);
    };
    await exportReport(tea?'history':'statement',1);
    if(tea){
      const button=await page.waitForSelector('.assist-profile-switch button');
      if(width<1024)await button.tap();
      else {await button.focus();await page.keyboard.press('Enter');}
      await exportReport('recommend',2);
    }
    const actions=(await page.$$('.assist-profile-actions')).at(-1);
    try{
      await change(tea?0:40);
      await (await actions.$('button')).click();
      await page.waitForFunction(el=>el.innerText.includes('report changed'),{},actions);
      await capture('changed',actions);
      assert.deepEqual(responses,tea?[200,200,409]:[200,409]);
      assert.equal(screens.at(-1).downloads.length,tea?2:1);
    }finally{await change(initial);}
    assert.deepEqual(errors,[]);
    await page.close();
  }
  const products=catalog?.map(({_id,branch_id,name,itemid,available_quantity,item_status,track_inventory})=>
    ({_id,branch_id,name,itemid,available_quantity,item_status,track_inventory}));
  fs.writeFileSync(output,JSON.stringify({question,who,branch,records,products,screens},null,2));
};
