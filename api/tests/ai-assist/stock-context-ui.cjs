/* global document */
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');

module.exports=async function stockContext(t,{url,token,branch,steps,handsetFixture,nativeFetch}){
  const mobile=process.env.ASSIST_TRANSFER_SURFACE==='mobile';
  const output=process.env.ASSIST_HANDSET_PROOF;
  const headers={authorization:'Bearer '+token,'x-branch-id':String(branch),'content-type':'application/json'};
  const browser=mobile?null:await require('puppeteer').launch({
    headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN
  });
  if(browser)t.after(()=>browser.close());
  for(const size of process.env.ASSIST_TRANSFER_LAYOUTS.split(',')){
    const [width,height]=size.split('x').map(Number);
    const name=(mobile?'mobile':'web')+'-'+width;
    const proof=[];
    let page,errors=[];
    if(mobile){
      const fixture=await handsetFixture(t,width,async(route,request,pathname)=>{
        const response=await nativeFetch(url+pathname+new URL(request.url()).search,{
          method:request.method(),body:request.postData()||undefined,headers
        });
        await route.fulfill({status:response.status,json:await response.json()});
      },String(branch));
      page=fixture.page;
      await fixture.login();
    }else{
      page=await browser.newPage();
      errors=await require('./responsive-checkout.cjs').openTill(page,url,
        {width,height,isMobile:width<1024,hasTouch:width<1024},{headers});
    }
    page.setDefaultTimeout(10000);
    let conversation;
    const input='textarea[aria-label="Message AI Assist"]';
    for(const [index,step] of steps.entries()){
      const reply=page.waitForResponse(r=>r.url().endsWith('/ask-posnic/ask') && r.request().method()==='POST');
      if(mobile){
        await page.getByTestId('assist-question').fill(step.question);
        await page.getByRole('button',{name:'Send',exact:true}).tap();
      }else{
        await page.type(input,step.question);
        await page.keyboard.press('Enter');
      }
      const response=await reply;
      assert.equal(response.status(),200,name+' '+step.question);
      const answer=(await response.json()).data;
      conversation??=answer.conversation_id;
      assert.equal(answer.conversation_id,conversation);
      assert.equal(answer.answer,step.answer,step.question);
      const rows=answer.presentation?.rows||[];
      assert.deepEqual(rows.map(r=>r.slice(1,6)).sort(),step.wanted);
      if(mobile){
        const latest=page.getByTestId('assist-latest-turn');
        await latest.getByText(step.answer,{exact:false}).first().waitFor();
        const table=latest.getByTestId('report-table-row');
        if(rows.length)await table.first().waitFor();
        const rendered=await table.allInnerTexts();
        assert.equal(rendered.length,rows.length);
        for(const [i,row] of rows.entries())
          for(const value of row.slice(1))assert.ok(rendered[i].includes(String(value)),rendered[i]);
      }else{
        await page.waitForFunction(text=>document.querySelector('#ai-assist-chat').textContent.includes(text),{},step.answer);
        if(rows.length){
          const actual=await page.$$eval('.assist-business-report',cards=>Array.from(cards.at(-1).querySelectorAll('tbody tr'),r=>Array.from(r.cells,c=>c.textContent)));
          assert.deepEqual(actual,rows.map(r=>r.map(String)));
        }
      }
      const shot=[2,9,10,11].includes(index)?name+'-'+index+'.png':null;
      if(shot)await page.screenshot({path:path.join(output,shot)});
      proof.push({question:step.question,answer:answer.answer,rows,shot});
    }
    assert.deepEqual(errors,[]);
    fs.writeFileSync(path.join(output,name+'.json'),JSON.stringify(proof,null,2));
    await page.close();
  }
};
