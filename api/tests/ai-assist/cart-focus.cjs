/* global axe, document, getComputedStyle, requestAnimationFrame, window */
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {openTill}=require('./responsive-checkout.cjs');

module.exports=async function checkCart(t,{url,token,branch,scope,pepsi,db}){
  const output=process.env.ASSIST_EDIT_FOCUS;
  const browser=await require('puppeteer').launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
  t.after(()=>browser.close());
  const screens=[];
  for(const [width,height] of [[320,568],[390,844],[667,320],[768,1024],[1440,900]]){
    const page=await browser.newPage();
    const errors=await openTill(page,url,{width,height,isMobile:width<1024,hasTouch:width<1024},
      {headers:{authorization:'Bearer '+token,'x-branch-id':String(branch),'content-type':'application/json'}});
    page.setDefaultTimeout(5500);
    const snapshot=async()=>({sales:await db.collection('sales').countDocuments(scope),
      item:await db.collection('items').findOne({_id:pepsi},{projection:{available_quantity:1,selling_price:1,name:1}})});
    const before=await snapshot();
    const query='Sell three Pepsi for cash';
    const key=k=>page.keyboard.press(k);
    const trigger=async label=>{
      const handle=await page.waitForFunction(label=>Array.from(document.querySelectorAll('.assist-feed button')).find(b=>b.offsetHeight && b.innerText.trim()===label),{},label);
      await handle.asElement().focus();await key('Enter');
    };
    const record={width,height,query,before,steps:[],attempts:[],responses:[]};
    page.on('response',res=>{
      if(res.url().endsWith('/cash-sales/preview'))record.responses.push(res.status());
    });
    screens.push(record);
    async function capture(stage,selector){
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
      const result=await page.evaluate(async selector=>{
        const el=document.activeElement,r=el.getBoundingClientRect(),feed=document.querySelector('.assist-feed');
        const audit=await axe.run('#ai-assist-chat',{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}});
        const targets=Array.from(feed.querySelectorAll('.assist-cart-row button'),b=>{
          const box=b.getBoundingClientRect();
          const style=getComputedStyle(b);
          return {label:b.getAttribute('aria-label'),width:box.width,height:box.height,enabled:!b.disabled,
            foreground:style.color,background:style.backgroundColor,opacity:style.opacity};
        });
        return {targets,focus:el.matches(selector),active:el.tagName,visible:el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)),
          overflow:feed.scrollWidth-feed.clientWidth,qty:feed.querySelector('.assist-cart-stepper input')?.value,
          status:feed.querySelector('.assist-cart-editor [role=alert]')?.innerText,
          text:feed.innerText,violations:audit.violations.map(v=>[v.id,v.nodes.map(n=>n.target)]),incomplete:audit.incomplete.map(v=>[v.id,v.nodes.map(n=>n.target)])};
      },selector);
      const selectors=new Set(result.incomplete.filter(([rule])=>rule==='color-contrast')
        .flatMap(([,targets])=>targets.map(target=>target[0])));
      if(stage!=='reviewed'){
        selectors.add('.assist-cart-footer button:first-child');
        selectors.add('.assist-cart-footer button:last-child');
      }
      result.contrast=await page.evaluate(require('./icon-contrast.cjs'),null,[...selectors]);
      assert.equal(result.contrast.length,selectors.size);
      for(const check of result.contrast)assert.ok(check.disabled||check.ratio>=4.5,JSON.stringify(check));
      const image='CartFocus-'+width+'-'+stage+'.png';
      await page.screenshot({path:path.join(path.dirname(output),image)});
      record.steps.push({stage,image,...result});
      fs.writeFileSync(output,JSON.stringify(screens,null,2));
      assert.ok(result.focus&&result.visible&&result.overflow<=1,JSON.stringify(result));
      assert.deepEqual(result.violations,[]);
      if(stage!=='reviewed')assert.ok(result.targets.length===3 && result.targets.every(t=>t.width>=44&&t.height>=44));
    }
    await page.type('textarea[aria-label="Message AI Assist"]',query);
    await key('Enter');
    await page.waitForSelector('.assist-cash-choices button',{visible:true});
    record.answer=await page.evaluate(()=>window.evidenceResult.json.data.answer);
    await trigger('Edit');
    const qty='.assist-cart-stepper input';
    await capture('open',qty);
    await page.keyboard.down('Shift');await key('Tab');await page.keyboard.up('Shift');
    await key('Enter');await key('Enter');
    await page.waitForFunction(()=>document.querySelector('.assist-draft-total strong')?.innerText.includes('40.00'));
    await capture('minimum',qty);
    await key('ArrowUp');
    await page.waitForFunction(()=>document.querySelector('.assist-draft-total strong')?.innerText.includes('80.00'));
    await page.setRequestInterception(true);
    page.on('request',req=>{
      if(!req.url().endsWith('/cash-sales/preview'))return req.continue();
      const {lines_text,revision}=JSON.parse(req.postData());
      record.attempts.push({lines_text,revision});
      if(record.attempts.length===1)return req.respond({status:503,contentType:'application/json',body:JSON.stringify({message:'Review temporarily unavailable'})});
      return req.continue();
    });
    await trigger('Review changes');
    await page.waitForSelector('.assist-cart-editor [role=alert]',{visible:true});
    await capture('retry','.assist-cart-editor [role=alert]');
    await key('Tab');
    await capture('resume','.assist-cart-editor .assist-record-actions button:first-child');
    await key('Enter');
    await page.waitForFunction(()=>!document.querySelector('.assist-cart-editor')&&document.querySelector('.assist-sale-review')?.innerText.includes('80.00'));
    await capture('reviewed','.assist-sale-review strong');
    assert.deepEqual(record.responses.slice(-2),[503,200]);
    assert.equal(record.attempts.length,2);
    assert.deepEqual(record.attempts[0],record.attempts[1]);
    assert.deepEqual(errors,[]);
    record.after=await snapshot();
    assert.deepEqual(record.after,before);
    await page.close();
  }
  fs.writeFileSync(output,JSON.stringify(screens,null,2));
};
