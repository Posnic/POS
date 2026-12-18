/* global $, axe, document, innerWidth, window */
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {openTill}=require('./responsive-checkout.cjs');

module.exports=async function checkMatches(t,{url,token,branch,runs,refused,snapshot,before}){
  const output=process.env.ASSIST_MATCH_UI;
  const browser=await require('puppeteer').launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
  t.after(()=>browser.close());
  const screens=[];
  for(const [width,height] of [[320,568],[390,844],[768,1024],[1440,900]]){
    const page=await browser.newPage();
    const errors=await openTill(page,url,{width,height,isMobile:width<1024,hasTouch:width<1024},
      {headers:{authorization:'Bearer '+token,'x-branch-id':String(branch),'content-type':'application/json'}});
    const query=runs[0].question;
    await page.evaluate(q=>$('#ai-assist-chat form textarea').val(q).trigger('input').trigger('focus'),query);
    await page.keyboard.press('Enter');
    const periods=['Email or phone','Phone only','Email only','Email or phone'];
    for(const [index,period] of periods.entries()){
      await page.waitForFunction(i=>document.querySelectorAll('.assist-business-report').length===i+1 && document.querySelector('.assist-contact-filter button'),{timeout:8000},index);
      const choices=(await page.$$('.assist-contact-filter')).at(-1);
      await choices.evaluate(el=>el.scrollIntoView({block:'end',behavior:'instant'}));
      const {scope,intent,presentation,matchField,answer}=await page.evaluate(()=>window.evidenceResult.json.data);
      assert.equal(intent,'customer_matches');
      assert.equal(matchField,['both','phone','email','both'][index]);
      assert.deepEqual(presentation,runs[index%3].reply.presentation);
      const links=await page.evaluate(()=>Array.from(Array.from(document.querySelectorAll('.assist-business-report')).at(-1).querySelectorAll('a[href^="#/customers/"]'),a=>[a.innerText,a.hash]));
      assert.ok(links.length && links.every(([name,hash],i)=>name===presentation.rows[i][0] && hash==='#/customers/'+presentation.customerIds[i]),JSON.stringify(links));
      const pages=[];
      const card=(await page.$$('.assist-business-report')).at(-1);
      const next=await card.$('[aria-label="Possible duplicate customers pages"] button:last-child');
      for(let offset=0;offset<presentation.rows.length;offset+=10){
        if(offset){await next.focus();await page.keyboard.press('Enter');}
        const accounts=await card.evaluate(el=>{
          const anchors=Array.from(el.querySelectorAll('a[href^="#/customers/"]'));
          anchors[0].scrollIntoView({block:'center',behavior:'instant'});
          return anchors.map(a=>[a.innerText,a.hash]);
        });
        assert.deepEqual(accounts,presentation.customerIds.slice(offset,offset+10).map((id,i)=>[presentation.rows[i+offset][0],'#/customers/'+id]));
        const image='MatchUsers-'+width+'-'+index+'-'+offset+'.png';
        await page.screenshot({path:path.join(path.dirname(output),image)});
        pages.push({accounts,image});
      }
      await choices.evaluate(el=>el.scrollIntoView({block:'end',behavior:'instant'}));
      const layout=await choices.evaluate(async el=>{
        const card=Array.from(document.querySelectorAll('.assist-business-report')).at(-1);
        const audit=await axe.run({include:[card,el]},{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}});
        return {heading:el.querySelector('strong').innerText,passes:audit.passes.map(p=>p.id),violations:audit.violations.map(v=>v.id),incomplete:audit.incomplete.map(i=>i.id),
          buttons:Array.from(el.querySelectorAll('button'),b=>{
            const r=b.getBoundingClientRect();
            return {label:b.innerText,height:r.height,visible:r.left>=0&&r.right<=innerWidth&&b.scrollWidth<=b.clientWidth+1&&b.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))};
          })};
      });
      const capture='MatchUsers-'+width+'-'+index+'.png';
      await page.screenshot({path:path.join(path.dirname(output),capture)});
      assert.deepEqual(layout.violations,[]);
      assert.equal(layout.heading,'Matching contacts · '+period);
      assert.ok(layout.buttons.length===2 && layout.buttons.every(b=>b.visible&&b.height>=44&&b.label!==period),JSON.stringify(layout));
      screens.push({width,height,index,query:index?['','Find duplicate customers by phone','Find duplicate customers by email',query][index]:query,period,scope,answer,pages,presentation,layout,capture});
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
  const after=await snapshot();
  assert.deepEqual(after,before);
  fs.writeFileSync(output,JSON.stringify({before,after,refusal:refused.answer,screens},null,2));
};
