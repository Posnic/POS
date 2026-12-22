/* global HTMLAnchorElement, axe, document, window */
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {openTill}=require('./responsive-checkout.cjs');

module.exports=async function checkHealth({url,token,branch,direct,report,db,purchase,owner,width,screens}){
  const output=process.env.HEALTH_WEB;
  const browser=await require('puppeteer').launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
  const height={320:568,390:844,768:1024,1440:900}[width];
  try{
    const page=await browser.newPage();
    const errors=await openTill(page,url,{width,height,isMobile:width<1024,hasTouch:width<1024},
      {headers:{authorization:'Bearer '+token,'x-branch-id':String(branch),'content-type':'application/json'}});
    page.setDefaultTimeout(6000);
    await page.evaluate(()=>{
      window.exports=[];
      URL.createObjectURL=blob=>{window.exports.push(blob);return 'blob:fixture'};
      HTMLAnchorElement.prototype.click=()=>{};
    });
    const users=db.collection('users');
    let summaries=[];
    const capture=async(stage,el)=>{
      const layout=await el.evaluate(async node=>{
        node.scrollIntoView({block:'start',behavior:'instant'});
        const result=await axe.run(node,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}});
        return {overflow:node.scrollWidth-node.clientWidth,checks:result.passes.length,
          violations:result.violations.map(v=>[v.id,v.nodes.map(n=>n.target)])};
      });
      const image='HealthWeb-'+width+'-'+stage+'.png';
      await page.screenshot({path:path.join(path.dirname(output),image)});
      screens.push({width,height,stage,image,layout,summaries});
      fs.writeFileSync(output,JSON.stringify(screens,null,2));
      assert.deepEqual(layout.violations,[]);
      assert.ok(layout.overflow<=1);
    };
    const verifyDownloads=async cases=>{
      for(const [kind,question,expected] of cases){
        const count=await page.evaluate(()=>window.exports.length);
        await page.type('textarea[aria-label="Message AI Assist"]',question);
        await page.keyboard.press('Enter');
        await page.waitForFunction(()=>[...document.querySelectorAll('#ai-assist-chat button')].some(n=>n.innerText==='Download full CSV'));
        if(kind==='monthly')assert.equal(await page.$$eval('.assist-business-report',nodes=>nodes.length),2);
        const review=await page.evaluateHandle(()=>[...document.querySelectorAll('#ai-assist-chat button')].find(n=>n.innerText==='Download full CSV'));
        await review.focus();
        await page.keyboard.press('Enter');
        await page.waitForFunction(n=>window.exports.length===n+1,{},count);
        assert.match(await page.evaluate(()=>window.exports.at(-1).text()),expected);
        try{
          await users.updateOne({_id:owner},{$set:{'access.sales.session_filter':true}});
          await review.focus();
          await page.keyboard.press('Enter');
          await page.waitForFunction(n=>window.exports.length>n+1 || !document.querySelector('.assist-business-report'),{},count);
          assert.equal(await page.evaluate(()=>window.exports.length),count+1,'Restricted '+kind+' report must not download');
          assert.equal(await page.evaluate(()=>document.activeElement.getAttribute('role')),'alert');
          await capture(kind+'-denied',await page.$('.assist-feed'));
        }finally{
          await users.updateOne({_id:owner},{$unset:{'access.sales.session_filter':1}});
        }
      }
    };
    if(!direct){
      await verifyDownloads([
        ['monthly-sales','Analyse sales trends for the last six months.',/Month.*Sales.*Bills/],
        ['weekly-sales','Show weekly sales for the last three weeks',/Week starting.*Sales.*Bills/],
      ]);
      assert.deepEqual(errors,[]);
      await page.close();
      return;
    }
    await page.type('textarea[aria-label="Message AI Assist"]',direct);
    await page.keyboard.press('Enter');
    await page.waitForFunction(()=>document.querySelectorAll('.assist-business-report').length===4);
    const response=await page.evaluate(()=>window.evidenceResult.json.data);
    assert.deepEqual(response.presentations.map(v=>v.rows),report.presentations.map(v=>v.rows));
    summaries=await page.$$eval('.assist-business-report',cards=>cards.map(c=>c.querySelector('small').innerText));
    assert.deepEqual(summaries.map(s=>s.includes('Snapshot')), [false,false,true,true]);
    const cards=await page.$$('.assist-business-report');
    await capture('performance',cards[0]);
    await capture('stock',cards[2]);
    await capture('balances',cards[3]);
    const action=await page.evaluateHandle(()=>[...document.querySelectorAll('#ai-assist-chat button')].find(n=>n.innerText==='Download full CSV'));
    const press=async()=>{await action.focus();await page.keyboard.press('Enter');};
    await press();
    await page.waitForFunction(()=>window.exports.length===1);
    const csv=await page.evaluate(()=>window.exports[0].text());
    assert.match(csv,/Current inventory/);
    assert.match(csv,/Receivables and payables/);
    assert.match(csv,/Net profit/);
    const supplies=db.collection('receivings');
    try{
      await supplies.updateOne({_id:purchase._id},{$set:{paid_amount:50}});
      await press();
      await page.waitForFunction(()=>document.querySelector('.assist-record-actions [data-error]') || window.exports.length>1);
      assert.equal(await action.evaluate(button=>button.disabled),false);
      assert.equal(await page.evaluate(()=>window.exports.length),1);
      const actions=await action.evaluateHandle(button=>button.parentElement);
      await capture('changed',actions);
      const status=await actions.evaluate(node=>node.innerText);
      assert.match(status,/figures changed/);
      Object.assign(screens.at(-1),{status,csv});
      fs.writeFileSync(output,JSON.stringify(screens,null,2));
    }finally{
      await supplies.updateOne({_id:purchase._id},{$set:{paid_amount:25}});
    }
    // Keep the real API request and change only its synthetic response.
    await page.evaluate(()=>{
      window.jQuery.ajaxPrefilter(params=>{
        const route=new URL(params.url,window.location.href).pathname;
        if(!['/api/ask-posnic/ask','/api/ask-posnic/reports/business-health'].includes(route))return;
        if(route.endsWith('/ask') && !window.badSection)return;
        params.dataFilter=raw=>{
          const body=JSON.parse(raw);
          const views=body.data.tables||body.data.presentations;
          const stock=views.find(v=>v.title==='Current inventory');
          if(window.badSection==='balances'){
            const accounts=views.find(v=>v.columns[0]==='Age');
            accounts.rows[0][3]='40.01';
          }else stock.rows[1][1]='USD 500.00';
          return JSON.stringify(body);
        };
      });
    });
    await press();
    await page.waitForFunction(()=>window.exports.length>1 ||
      document.querySelector('.assist-record-actions [data-error]')?.textContent.includes('Run the health report again'));
    assert.equal(await page.evaluate(()=>window.exports.length),1,'Changed export must not download');
    await capture('different-export',await action.evaluateHandle(button=>button.parentElement));
    for(const section of ['stock','balances']){
      await page.evaluate(value=>{window.badSection=value;},section);
      await page.type('textarea[aria-label="Message AI Assist"]',direct);
      await page.keyboard.press('Enter');
      await page.waitForFunction(count=>document.querySelectorAll('.assist-business-report').length>4 ||
        [...document.querySelectorAll('.assist-answer')].filter(n=>n.innerText.includes('Some report sections could not be verified')).length===count,
        {},section==='stock'?1:2);
      assert.equal((await page.$$('.assist-business-report')).length,4);
      assert.equal(await page.$$eval('#ai-assist-chat button',buttons=>buttons.filter(b=>b.innerText==='Download full CSV').length),1);
      await capture('inconsistent-'+section,(await page.$$('.assist-answer')).at(-1));
    }
    await page.evaluate(()=>{window.badSection=null;});
    try{
      await users.updateOne({_id:owner},{$set:{'access.item.read':false}});
      await page.type('textarea[aria-label="Message AI Assist"]','How do I record a cash sale?');
      await page.keyboard.press('Enter');
      await page.waitForFunction(()=>document.querySelectorAll('.assist-business-report').length===0);
      const state=await page.evaluate(question=>{
        const feed=document.querySelector('.assist-feed');
        return {question:feed.innerText.includes(question),amount:feed.innerText.includes('250.00'),
          controls:[...feed.querySelectorAll('button')].some(button=>button.innerText==='Download full CSV'),
          downloads:window.exports.length};
      },direct);
      assert.deepEqual(state,{question:true,amount:false,controls:false,downloads:1});
      const notice=await page.waitForSelector('.assist-feed [role="alert"][data-error]',{visible:true});
      assert.match(await notice.evaluate(node=>node.innerText),/Report access is required/);
      await notice.evaluate(node=>node.scrollIntoView({block:'center',behavior:'instant'}));
      await capture('permission-changed',await page.$('.assist-feed'));
      Object.assign(screens.at(-1),{state});
      fs.writeFileSync(output,JSON.stringify(screens,null,2));
    }finally{
      await users.updateOne({_id:owner},{$set:{'access.item.read':true}});
    }
    // A refused download must retire earlier copies immediately, even
    // when the operator never submits another question.
    for(const count of [4,8]){
      await page.type('textarea[aria-label="Message AI Assist"]',direct);
      await page.keyboard.press('Enter');
      await page.waitForFunction(n=>document.querySelectorAll('.assist-business-report').length===n,{},count);
    }
    const latest=await page.evaluateHandle(()=>[...document.querySelectorAll('#ai-assist-chat button')].filter(n=>n.innerText==='Download full CSV').at(-1));
    try{
      await users.updateOne({_id:owner},{$set:{'access.item.read':false}});
      const denied=page.waitForResponse(r=>r.url().endsWith('/reports/business-health'));
      await latest.focus();
      await page.keyboard.press('Enter');
      assert.equal((await denied).status(),403);
      await page.waitForFunction(()=>!document.querySelector('.assist-business-report'));
      assert.equal(await page.evaluate(()=>window.exports.length),1);
      assert.equal(await page.$$eval('#ai-assist-chat button',buttons=>buttons.filter(b=>b.innerText==='Download full CSV').length),0);
      assert.equal(await page.evaluate(()=>document.activeElement.getAttribute('role')),'alert');
      await capture('export-denied',await page.$('.assist-feed'));
    }finally{
      await users.updateOne({_id:owner},{$set:{'access.item.read':true}});
    }
    await verifyDownloads([
      ['profit','Explain why my revenue increased but profit decreased last month.',/Previous start UTC/],
      ['monthly','Generate a monthly business performance report.',/Net profit/],
      ['quotes','Show quote conversion funnel today',/Quotes created/],
    ]);
    assert.deepEqual(errors,[]);
    await page.close();
  }finally{
    await browser.close();
  }
};
