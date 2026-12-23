/* global HTMLAnchorElement, axe, document, window */
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {openTill}=require('./responsive-checkout.cjs');

module.exports=async function checkSettlement(t,{url,token,branch,entries,result,question}){
  const output=process.env.SETTLEMENT_WEB;
  const browser=await require('puppeteer').launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
  t.after(()=>browser.close());
  const screens=[];
  for(const [width,height] of [[320,568],[390,844],[768,1024],[1440,900]]){
    const key='settlement_review';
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
    await page.waitForSelector('.assist-settlements');
    const card=await page.$('.assist-settlements');
    const capture=async(stage,el)=>{
      const layout=await el.evaluate(async node=>{
        node.scrollIntoView({block:'start',behavior:'instant'});
        const result=await axe.run(node,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}});
        return {overflow:node.scrollWidth-node.clientWidth,checks:result.passes.length,
          stats:Array.from(node.querySelectorAll('dd'),dd=>dd.innerText),
          rows:Array.from(node.querySelectorAll('tbody tr'),r=>Array.from(r.cells,c=>c.textContent)),
          violations:result.violations.map(v=>[v.id,v.nodes.map(n=>n.target)])};
      });
      const image='SettlementWeb-'+width+'-'+stage+'.png';
      await page.screenshot({path:path.join(path.dirname(output),image)});
      screens.push({width,height,stage,image,layout,question,key});
      assert.deepEqual(layout.violations,[]);
      assert.ok(layout.overflow<=1);
      return layout;
    };
    const [choose,template,compare]=await card.$$('button');
    const press=async el=>{await el.focus();await page.keyboard.press('Enter');};
    await capture('form',card);
    await press(template);
    const header=await page.evaluate(()=>window.exports[0].text());
    assert.equal(header.trim(),'"receipt","method","currency","net","fee"');
    const upload=async text=>{
      const file=path.join(path.dirname(output),'SettlementWeb-'+width+'.csv');
      fs.writeFileSync(file,text);
      const [chooser]=await Promise.all([page.waitForFileChooser(),press(choose)]);
      await chooser.accept([file]);
    };
    await upload(header+'A1,Card,INR,98,25,1.75');
    const status='.assist-settlements [role=status]';
    await page.waitForFunction(sel=>document.querySelector(sel).innerText.includes('row 2'),{},status);
    assert.equal(await compare.evaluate(n=>n.disabled),true);
    const extra=await page.$eval(status,n=>n.innerText);
    assert.match(extra,/more columns/);
    await upload(header+'A1,Card,INR,98.25');
    await page.waitForFunction(sel=>document.querySelector(sel).innerText.includes('found 4'),{},status);
    assert.equal(await compare.evaluate(n=>n.disabled),true);
    await capture('invalid',card);
    screens.at(-1).extra=extra;
    screens.at(-1).error=await page.$eval(status,n=>n.innerText);
    await upload(header+entries.map(row=>row.join(',')).join('\r\n'));
    await page.waitForFunction(sel=>document.querySelector(sel).innerText.includes('ready for review'),{},status);
    await capture('ready',card);
    const [res]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/reports/settlements')),press(compare)]);
    const response=(await res.json()).data;
    assert.deepEqual(response,result);
    await page.waitForSelector('.assist-business-report:not(.assist-settlements) tbody');
    const panel=await page.$('.assist-business-report:not(.assist-settlements)');
    const layout=await capture('result',panel);
    assert.deepEqual(layout.stats,result.stats.map(pair=>String(pair[1])));
    assert.deepEqual(layout.rows,result.rows.slice(0,layout.rows.length));
    assert.ok(layout.rows.length);
    Object.assign(screens.at(-1),{response,header});
    const changePage=async label=>{
      const button=await panel.evaluateHandle((node,label)=>[...node.querySelectorAll('button')].find(el=>el.innerText===label),label);
      await press(button);
    };
    await changePage('Next');
    const last=await capture('last',panel);
    assert.deepEqual(layout.rows.concat(last.rows),result.rows);
    await changePage('Previous');
    assert.equal(await compare.evaluate(n=>n.disabled),true);
    assert.deepEqual(errors,[]);
    await page.close();
  }
  return screens;
};
