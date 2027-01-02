/* global HTMLAnchorElement, PosnicPro, axe, document, getComputedStyle, window */
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {openTill}=require('./responsive-checkout.cjs');

module.exports=async function checkProfit(t,{url,token,branch,db,verified,actual,newBill,receipts,expenses,restrictions,runs}){
  const output=process.env.PROFIT_WEB;
  const browser=await require('puppeteer').launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
  t.after(()=>browser.close());
  const screens=[];
  for(const [width,height] of [[320,568],[390,844],[768,1024],[1440,900]]){
    for(const [key,question,reply] of verified.map(r=>[r.reply.intent,r.question,r.reply])){
    const page=await browser.newPage();
    const errors=await openTill(page,url,{width,height,isMobile:width<1024,hasTouch:width<1024},
      {headers:{authorization:'Bearer '+token,'x-branch-id':String(branch),'content-type':'application/json'}});
    page.setDefaultTimeout(15000);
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
    const views=reply.presentations||[reply.presentation];
    assert.equal(cards.length,views.length);
    const capture=async(stage,el)=>{
      const layout=await el.evaluate(async node=>{
        node.scrollIntoView({block:'start',behavior:'instant'});
        const result=await axe.run(node,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}});
        return {overflow:node.scrollWidth-node.clientWidth,checks:result.passes.length,
          stats:Array.from(node.querySelectorAll('dd'),dd=>dd.innerText),
          rows:Array.from(node.querySelectorAll('tbody tr'),r=>Array.from(r.cells,c=>c.textContent)),
          violations:result.violations.map(v=>[v.id,v.nodes.map(n=>n.target)])};
      });
      const image='ProfitBreakdown-'+width+'-'+stage+'.png';
      await page.screenshot({path:path.join(path.dirname(output),image)});
      screens.push({width,height,stage,image,layout,question,key});
      assert.deepEqual(layout.violations,[]);
      assert.ok(layout.overflow<=1);
      return layout;
    };
    for(const [i,card] of cards.entries()){
      const layout=await capture(key+i,card);
      assert.deepEqual(layout.rows,views[i].rows.map(row=>row.map(String)));
      const pane=await card.$('.assist-data-pane');
      const aligned=await pane.evaluate(node=>Array.from(node.querySelectorAll('tbody tr'),tr=>{
        const [label,amount]=tr.cells;
        const left=label.getBoundingClientRect(),right=amount.getBoundingClientRect();
        return left.right<=right.left+1 && Math.abs(left.top-right.top)<3 &&
          getComputedStyle(amount,'::before').content==='none' && amount.scrollWidth<=amount.clientWidth+1;
      }));
      assert.ok(aligned.length && aligned.every(Boolean),'Keep earnings labels and figures side by side');
      screens.at(-1).aligned=aligned;
      await capture(key+i+'-rows',pane);
      assert.deepEqual(layout.stats,views[i].stats.map(pair=>String(pair[1])));
    }
    const action=await page.evaluateHandle(()=>[...document.querySelectorAll('#ai-assist-chat button')].find(n=>n.innerText==='Download full CSV'));
    const press=async()=>{await action.focus();await page.keyboard.press('Enter');};
    await press();
    await page.waitForFunction(()=>window.exports.length===1);
    const csv=await page.evaluate(()=>window.exports[0].text());
    assert.match(csv,key==='gross_profit'?/Gross profit/:/Net profit/);
    // Replay malformed copies locally after the signed HTTP download. A
    // matching check string alone must never be enough to produce a file.
    const file=verified.find(v=>v.reply.intent===key).file;
    assert.ok(csv.includes('"-15.00"'));
    const amounts=csv.trim().split(/\r?\n/).slice(1).map(line=>line.split(',').slice(0,-3).map(s=>JSON.parse(s)));
    assert.deepEqual(amounts,file.rows.map(row=>row.map(String)));
    const rejected=[];
    for(const fault of ['precision','gross','bills','duplicate','omitted','stale','changed tax',...(key==='gross_profit'?[]:['net','expenses'])]){
      const changed=structuredClone(file),row=changed.rows[0];
      if(fault==='precision')row[4]+='0';
      if(fault==='gross')row[6]='0.00';
      if(fault==='bills')row[1]++;
      if(fault==='duplicate')changed.rows.push(row);
      if(fault==='omitted')changed.rows.pop();
      if(fault==='stale')changed.check='0'.repeat(64);
      if(fault==='changed tax')row[3]='25.01';
      if(fault==='net')row[8]='50.00';
      if(fault==='expenses')row[7]='Excluded by outlet';
      await page.evaluate(data=>{
        const original=PosnicPro.request;
        PosnicPro.request=(o,ok,...rest)=>{
          if(o.url!=='ask-posnic/reports/earnings')return original(o,ok,...rest);
          PosnicPro.request=original;
          ok({type:'success',data});
        };
      },changed);
      await press();
      await page.waitForFunction(()=>document.querySelector('.assist-record-actions [data-error]') || window.exports.length>1);
      const state=await action.evaluate(b=>({disabled:b.disabled,files:window.exports.length,error:b.parentElement.querySelector('[data-error]')?.textContent}));
      assert.deepEqual(state,{disabled:false,files:1,error:'The earnings figures could not be verified. Run the report again.'});
      rejected.push({fault,...state});
    }
    await capture(key+'-verification',await action.evaluateHandle(button=>button.parentElement));
    screens.at(-1).rejected=rejected;
    const sale=key==='current'?newBill:receipts[0];
    const sales=db.collection('sales');
    try{
      await sales.updateOne({_id:sale._id},{$inc:{total_companyprice:1}});
      await press();
      await page.waitForFunction(()=>document.querySelector('.assist-record-actions [data-error]') || window.exports.length>1);
      assert.equal(await action.evaluate(button=>button.disabled),false);
      assert.equal(await page.evaluate(()=>window.exports.length),1);
      const actions=await action.evaluateHandle(button=>button.parentElement);
      await capture(key+'-changed',actions);
      const status=await actions.evaluate(node=>node.innerText);
      assert.match(status,/Earnings changed/);
      Object.assign(screens.at(-1),{status,csv,scope:response.scope,response});
    }finally{
      await sales.updateOne({_id:sale._id},{$set:{total_companyprice:sale.total_companyprice}});
    }
    assert.deepEqual(errors,[]);
    await page.close();
    }
  }
  const posted=await db.collection('sales').find({_id:{$in:receipts.concat(newBill).map(r=>r._id)}}).toArray();
  const persisted=await db.collection('expenses').find({_id:{$in:expenses.map(r=>r._id)}}).toArray();
  assert.deepEqual(persisted,expenses);
  fs.writeFileSync(output,JSON.stringify({screens,posted,expenses,verified,actual,restrictions,runs,persisted},null,2));
};
