/* global HTMLAnchorElement, document, window */
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');

module.exports=async function ledgerUI(t,{url,token,branch,question,change,restore,verify,handsetFixture,nativeFetch}){
  const mobile=process.env.ASSIST_LEDGER_UI==='mobile';
  const dir=process.env.ASSIST_HANDSET_PROOF;
  const headers={authorization:'Bearer '+token,'x-branch-id':String(branch),'content-type':'application/json'};
  const browser=mobile?null:await require('puppeteer').launch({
    headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN
  });
  if(browser)t.after(()=>browser.close());
  for(const [width,height] of [[320,568],[390,844],mobile?[667,320]:[1440,900],[768,1024]]){
    await restore();
    const name=(mobile?'mobile':'web')+'-'+width;
    const checks=[];
    let page,save,downloads=0;
    if(mobile){
      const fixture=await handsetFixture(t,width,async(route,request,pathname)=>{
        const response=await nativeFetch(url+pathname+new URL(request.url()).search,{
          method:request.method(),body:request.postData()||undefined,headers
        });
        if(pathname.endsWith('/stock-movements/verify'))checks.push(response.status);
        await route.fulfill({status:response.status,json:await response.json()});
      },String(branch));
      page=fixture.page;
      await fixture.login();
      page.on('download',()=>downloads++);
      await page.getByTestId('assist-question').fill(question);
      await page.getByRole('button',{name:'Send',exact:true}).tap();
      const panel=page.getByTestId('assist-latest-turn').getByTestId('assist-report');
      const button=panel.getByTestId('report-export');
      await button.waitFor({timeout:10000});
      assert.match(await button.innerText(),/55/);
      save=async stale=>{
        if(stale){
          await button.tap();
          const error=panel.getByRole('alert');
          await error.waitFor({timeout:7000});
          await error.scrollIntoViewIfNeeded();
          assert.equal(await button.count(),0);
        }else{
          const [file]=await Promise.all([page.waitForEvent('download',{timeout:8000}),button.tap()]);
          verify(fs.readFileSync(await file.path(),'utf8'));
        }
      };
    }else{
      page=await browser.newPage();
      const errors=await require('./responsive-checkout.cjs').openTill(page,url,
        {width,height,isMobile:width<1024,hasTouch:width<1024},{headers});
      await page.evaluate(()=>{
        window.exports=[];
        URL.createObjectURL=blob=>{window.exports.push(blob);return 'blob:fixture';};
        HTMLAnchorElement.prototype.click=()=>{};
      });
      const input='textarea[aria-label="Message AI Assist"]';
      await page.type(input,question);
      await page.keyboard.press('Enter');
      const button=await page.waitForSelector('::-p-text(Download full CSV)',{timeout:8000});
      save=async stale=>{
        const response=page.waitForResponse(r=>r.url().endsWith('/stock-movements/verify'),{timeout:8000});
        await button.focus();
        await page.keyboard.press('Enter');
        checks.push((await response).status());
        await page.waitForFunction(()=>document.querySelector('.assist-record-actions [role=status]')?.innerText.includes('CSV download started') ||
          document.querySelector('.assist-record-actions [data-error=true]')?.innerText.includes('Stock movements changed'));
        downloads=await page.evaluate(()=>window.exports.length);
        verify(await page.evaluate(()=>window.exports[0].text()));
        if(stale)assert.deepEqual(errors,[]);
      };
    }
    await save(false);
    assert.equal(downloads,1);
    await page.screenshot({path:path.join(dir,name+'-saved.png')});
    await change();
    await save(true);
    assert.deepEqual(checks,[200,409]);
    assert.equal(downloads,1);
    await page.screenshot({path:path.join(dir,name+'-stale.png')});
    fs.writeFileSync(path.join(dir,name+'.json'),JSON.stringify({width,question,checks,downloads,verifiedRows:55}));
    await page.close();
  }
};
