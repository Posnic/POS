// Simulated previews and writes. Exercise the real payment dialog and keyboard handlers.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const run = require('./language-page.cjs');

run(async (page, packs, errors) => {
  const retry=process.argv.includes('--retry');
  const small=process.argv.includes('--small');
  await page.setViewport(small ? {width:320,height:568} : {width:390,height:740});
  await page.evaluate(() => { location.hash='layout=keyboard'; });
  await page.addScriptTag({content: fs.readFileSync('frontend/modern/till-keys.js','utf8')});
  const press = key => page.keyboard.press(key);
  const wait = selector => page.waitForSelector(selector,{visible:true,timeout:5000});
  for (const locale of packs) {
    await page.evaluate(async (locale,retry) => {
      const {checkoutText,direction} = await import('./language.mjs');
      const {mountSale} = await import('./new-sale.mjs');
      document.documentElement.dir=direction(locale);
      document.documentElement.lang=locale;
      const product={id:'b'.repeat(24),sku:'P0',price:200,name:'Coffee beans',stock:100};
      const local={get:()=>null};
      window.posts=[];
      window.requests=[];
      window.unmountSale=mountSale(document.querySelector('main'),{
        t:await checkoutText(locale,local,''),locale,currency:'INR',digits:2,
        shop:'Willow Café',registerName:'Till 01',catalog:[product],classic(){},
        customers:[{id:'a'.repeat(24),name:'Lea'}],
        bindings:window.createTillKeys(['F2','F3','F4','Alt+C','Alt+Y','Alt+5','Alt+8','F6','F9'],local),
        preview:async draft=>({
          items:[{name:product.name,unitPrice:200,quantity:1,total:200}],
          header:{salesTotalForDoc:200},manualMethods:['Card','UPI'],walletReview:!!draft.customer_id,
          ...(draft.review_wallet?{wallet:{available:250,amount:200,remaining:0,currency:'INR',digits:2}}:{}),
        }),
        pay:async (draft,total,key,items,approval,merchandise,wallet,credit,allocation)=>{
          window.requests.push(JSON.stringify({key,draft,total,allocation}));
          if(retry && window.requests.length===1)throw Object.assign(Error('Missing reply'),{uncertain:true});
          window.posts.push({total,cash:'cash_received' in draft,wallet:!!wallet,allocation:allocation||null});
          return {_id:'e'.repeat(24),sales_id:'T-101'};
        },
      });
      const customer=document.querySelector('main select:not(.layout-choice)');
      customer.selectedIndex=1;
      customer.dispatchEvent(new Event('change'));
      document.querySelector('.shelf button').click();
    },locale,retry);
    await page.waitForSelector('#review:enabled',{timeout:5000});
    await press('F9');
    await wait('#use-wallet:enabled:not([aria-busy])');
    const check=async method=>{
      await wait('#excluded-cash');
      const result=await page.evaluate(async ()=>{
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        const dialog=document.querySelector('#cash');
        const visible=['#excluded-cash','#confirm','#cancel',document.querySelector('#split-panel').hidden?'#use-wallet':'#split-panel input'].every(selector=>{
          const el=dialog.querySelector(selector),r=el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
        });
        return {
          text:dialog.querySelector('#excluded-cash').innerText,
          fits:visible && dialog.scrollWidth<=dialog.clientWidth+1,
          described:dialog.querySelector('#confirm').getAttribute('aria-describedby')==='excluded-cash',
        };
      });
      assert.ok(result.described && result.text.includes(require('../../../languages/'+locale+'.json').lang_not_applied),locale);
      if(!result.fits) errors.push({method,locale});
      if(process.env.BOARD && (!result.fits || ['ar','de','ta'].includes(locale)))
        await page.screenshot({path:path.join(process.env.BOARD,locale+'-'+method+'.png')});
    };
    await page.focus('#use-wallet');
    await press('Enter');
    assert.ok(await page.$('#excluded-cash[hidden]'),locale);
    await page.focus('#use-wallet');
    await press('Enter');
    await wait('#cash-given:focus');
    await page.keyboard.type('500');
    await page.focus('#use-wallet');
    await press('Enter');
    await check('wallet');
    await page.focus('#use-wallet');
    await press('Enter');
    assert.ok(await page.$('#excluded-cash[hidden]'),locale);
    assert.equal(await page.$eval('#cash-given',el=>el.value),'500');
    await page.focus('#split-toggle');
    await press('Enter');
    // Switch back to cash, then restore the other tenders without retyping them.
    await press('Tab');
    await page.keyboard.type('25');
    await page.keyboard.down('Shift');
    await press('Tab');
    await press('Tab');
    await page.keyboard.up('Shift');
    assert.ok(await page.$('#split-toggle:focus'),locale);
    await press('Enter');
    const paused=await page.evaluate(async ()=>{
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      const dialog=document.querySelector('#cash');
      const notice=dialog.querySelector('#split-excluded');
      const confirm=dialog.querySelector('#confirm');
      const visible=el=>{
        const r=el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
      };
      return {
        described:!!notice && confirm.getAttribute('aria-describedby')===notice.id,
        text:notice?.innerText || '',
        fits:!!notice && [notice,confirm,dialog.querySelector('#cash-given'),dialog.querySelector('#split-toggle')].every(visible)
          && dialog.scrollWidth<=dialog.clientWidth+1,
        cash:dialog.querySelector('#cash-given').value,
      };
    });
    const words=require('../../../languages/'+locale+'.json');
    assert.equal(paused.cash,'500');
    assert.ok(paused.described && paused.text.includes(words.lang_not_applied) &&
      paused.text.includes(words.lang_upi || 'UPI'),locale+' missing excluded payment');
    if(process.env.BOARD && (!paused.fits || ['ar','ta','de'].includes(locale)))
      await page.screenshot({path:path.join(process.env.BOARD,locale+'-cash.png')});
    if(!paused.fits) errors.push({locale,method:'cash'});
    await press('Enter');
    assert.ok(await page.$('#split-excluded[hidden]'));
    const resumed=await page.evaluate(()=>[document.activeElement.value,document.activeElement.selectionStart,
      document.activeElement.selectionEnd]);
    assert.deepEqual(resumed,['25',0,2],locale);
    await press('Backspace');
    await page.keyboard.down('Shift');
    await press('Tab');
    await page.keyboard.up('Shift');
    await page.keyboard.type('200');
    await check('card');
    await press('Enter');
    await wait('#confirm:focus');
    await press('Enter');
    if(retry){
      await wait('#cash[data-retrying] #confirm:focus');
      assert.equal(await page.$eval('#cash-alert',el=>el.innerText),words.lang_modern_sale_unknown,locale);
      assert.equal(await page.$eval('#confirm',el=>el.innerText),words.lang_modern_retry_sale,locale);
      assert.ok(words.lang_modern_no_collection && words.lang_modern_no_collection!==words.lang_modern_sale_unknown,locale);
      const missed=await page.evaluate(async ()=>{
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        const dialog=document.querySelector('#cash');
        const issues=['#cash-alert','#confirm','dl dd:last-of-type','dl dt:last-of-type'].filter(selector=>{
          const el=dialog.querySelector(selector),r=el.getBoundingClientRect();
          return !el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
        });
        if(dialog.querySelector('#excluded-cash').offsetHeight)issues.push('unsubmitted cash');
        if(dialog.querySelector('.tender-methods').offsetHeight)issues.push('payment controls');
        if(dialog.querySelector('#confirm').getAttribute('aria-describedby')!=='cash-alert')issues.push('description');
        return issues;
      });
      if(missed.length)errors.push({locale,missed});
      if(process.env.BOARD && (missed.length || ['ar','de','ta'].includes(locale)))
        await page.screenshot({path:path.join(process.env.BOARD,locale+'-retry.png')});
      await press('Escape');
      await wait('#cash[data-retrying] #confirm:focus');
      await press('Enter');
    }
    await wait('#product-query:focus');
    if(retry){
      const requests=await page.evaluate(()=>window.requests);
      assert.equal(requests.length,2);
      assert.ok(JSON.parse(requests[0]).key);
      assert.equal(requests[1],requests[0],locale);
    }
    assert.deepEqual(await page.evaluate(()=>window.posts),[{total:200,cash:false,wallet:false,allocation:{Card:200}}],locale);
    assert.ok(await page.evaluate(()=>window.unmountSale()),locale);
  }
  assert.deepEqual(errors,[]);
  console.log('PASS',packs.length,'wallet corrections and fully non-cash sales after cash entry');
}).catch(error=>{console.error(error);process.exitCode=1;});
