/* global HTMLAnchorElement, window, document, axe, requestAnimationFrame */
'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const {openTill}=require('./responsive-checkout.cjs');

module.exports=async function checkMargins(t,{url,token,branch,question,results,download,resolveContrast}){
  const output=process.env.MARGIN_CHART_WEB;
  const browser=await require('puppeteer').launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN});
  t.after(()=>browser.close());
  const screens=[];
  for(const [width,height] of [[320,568],[390,844],[768,1024],[1440,900]]){
    const page=await browser.newPage();
    const errors=await openTill(page,url,{width,height,isMobile:width<1024,hasTouch:width<1024},
      {headers:{authorization:'Bearer '+token,'x-branch-id':String(branch),'content-type':'application/json'}});
    page.setDefaultTimeout(10000);
    await page.evaluate(()=>{
      window.files=[];
      URL.createObjectURL=blob=>{window.files.push(blob);return 'blob:fixture';};
      HTMLAnchorElement.prototype.click=()=>{};
    });
    await page.type('textarea[aria-label="Message AI Assist"]',question);
    await page.keyboard.press('Enter');
    await page.waitForSelector('.assist-ranking-download button');
    const cards=await page.$$('.assist-business-report');
    assert.equal(cards.length,3);
    for(const card of cards){
      const code=await card.evaluate(el=>el.innerText.match(/\b(INR|KWD|JPY)\b/)?.[1]);
      const result=results.find(row=>row.code===code);
      assert.ok(result,code);
      const capture=async stage=>{
        const image=code+'-'+width+'-'+stage+'.png';
        await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
        await page.screenshot({path:path.join(output,image)});
        const bounds=await card.evaluate(el=>{
          const feed=el.closest('.assist-feed').getBoundingClientRect();
          const target=document.activeElement.getBoundingClientRect();
          const tip=el.querySelector('.assist-bar-detail')?.getBoundingClientRect();
          return {focusFits:target.top>=feed.top-1 && target.bottom<=feed.bottom+1,
            detailFits:!tip || (tip.top>=feed.top-1 && tip.bottom<=feed.bottom+1),overflow:el.scrollWidth-el.clientWidth,
            pane:el.querySelector('.assist-data-pane').scrollWidth-el.querySelector('.assist-data-pane').clientWidth};});
        const audit=process.env.AXE_CORE_PATH?await card.evaluate(async el=>{
          const scan=await axe.run(el,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}});
          return {version:scan.testEngine.version,passed:scan.passes.length,violations:scan.violations.map(v=>v.id),
            incomplete:scan.incomplete.map(v=>v.id),
            review:scan.incomplete.flatMap(rule=>rule.nodes.map(node=>({rule:rule.id,target:node.target})))};
        }):null;
        if(audit)await resolveContrast(page,audit);
        screens.push({code,width,stage,image,...bounds,audit});
        fs.writeFileSync(path.join(output,'screens.json'),JSON.stringify(screens,null,2));
        if(audit){
          assert.deepEqual(audit.violations,[]);
          assert.deepEqual(audit.incomplete.filter(rule=>rule!=='color-contrast'),[]);
          for(const entry of audit.review){
            const check=audit.inView.find(row=>row.selector===entry.target[0]);
            assert.ok(check.passed && !check.unresolved.length && !check.violations.length,JSON.stringify(check));
          }
        }
        assert.ok(bounds.overflow<=1 && bounds.pane<=1 && bounds.focusFits && bounds.detailFits,JSON.stringify(bounds));
      };
      await card.evaluate(el=>el.scrollIntoView({block:'start',behavior:'instant'}));
      await card.$eval('[data-display="chart"]',el=>el.click());
      const bars=await card.$$('.assist-bar-row');
      assert.equal(bars.length,2);
      await bars[0].focus();
      await page.keyboard.press('Tab');
      await capture('chart');
      assert.deepEqual(await card.$$eval('.assist-bar-row b',nodes=>nodes.map(n=>n.innerText)),['1.01%','-1.01%']);
      assert.equal(await bars[1].evaluate(el=>el.classList.contains('is-negative')),true);
      assert.match(await card.$eval('.assist-bar-detail',el=>el.innerText),/Below.*-1\.01%/);
      await page.keyboard.press('Enter');
      await capture('table');
      const rows=await card.$$eval('tbody tr',nodes=>nodes.map(row=>Array.from(row.cells,c=>c.textContent)));
      assert.deepEqual(rows,result.expected.map(([label,qty,revenue,cost,margin])=>[label,String(qty),
        ...[revenue,cost].map(n=>n.toLocaleString('en-US',{minimumFractionDigits:result.digits,maximumFractionDigits:result.digits})),margin+'%']));
      assert.ok(await card.evaluate(el=>el.querySelectorAll('tbody tr')[1].contains(document.activeElement)));
      await card.$eval('[data-display="chart"]',el=>el.click());
      const first=await card.$('.assist-bar-row');
      if(width<1024)await first.tap();
      else await first.click();
      await card.waitForSelector('tbody tr.assist-selected-row');
      assert.equal(await card.$eval('tr.assist-selected-row td',el=>el.textContent),'Above');
    }
    const button=await page.evaluateHandle(()=>[...document.querySelectorAll('.assist-ranking-download button')]
      .find(el=>el.innerText==='Download full CSV'));
    await button.focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(()=>window.files.length===1);
    const csv=await page.evaluate(()=>window.files[0].text());
    fs.writeFileSync(path.join(output,width+'.csv'),csv);
    const rows=csv.trim().split(/\r?\n/).map(line=>line.split(',').map(cell=>JSON.parse(cell)));
    assert.deepEqual(rows,[download.columns,...download.rows.map(row=>row.map(String))]);
    assert.deepEqual(errors,[]);
    await page.close();
  }
};
