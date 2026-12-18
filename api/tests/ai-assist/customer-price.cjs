/* global axe, document, window */
'use strict';
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict');
const puppeteer=require('puppeteer');
const root=path.resolve(__dirname,'../../..');
const axePath=process.env.AXE_CORE_PATH||require.resolve('axe-core/axe.min.js');
const dir=process.env.ASSIST_EVIDENCE_DIR;
// Replay the credit checkout workflow captured with PERSONAL_CHAT_PROOF.
const proof=JSON.parse(fs.readFileSync(path.join(dir,'CustomerChat-repriced.json'),'utf8'));
const results=[];
(async()=>{
 const browser=await puppeteer.launch({headless:process.env.ASSIST_BROWSER_BIN ? true : 'shell',executablePath:process.env.ASSIST_BROWSER_BIN||undefined,pipe:true});
 try{
 for(const [scenario,customer,amount] of [['personal','Rina Shah','110.00'],['grouped','Nina Shah','118.75']])for(const [width,height] of [[320,568],[667,320],[768,1024],[1440,900]]){
  const p=await browser.newPage();
  const row={scenario,width,height,states:[],errors:[],browser:await browser.version()};
  results.push(row);
  p.on('pageerror',e=>row.errors.push(e.message));
  p.setDefaultTimeout(5000);
  await p.setViewport({width,height});
  await p.setContent('<!doctype html><html lang="en"><title>Checkout</title><body><main>Shop</main></body></html>');
  const asset=name=>path.join(root,'frontend/static',name);
  await p.addStyleTag({path:asset('style/css/modules/ask-posnic.css')});
  await p.addScriptTag({path:asset('script/js/jquery.min.js')});
  await p.evaluate(({reply,proof,width})=>{
    window.calls=[];
    window.PosnicPro={i18n:{t:(_,s)=>s},local:{get:k=>k==='branch_id_set'?'outlet':null},request:(o,ok,fail)=>{
      if(o.url.includes('/cash-sales/')){
        const body=JSON.parse(o.data);
        const kind=o.url.split('/').pop();
        window.calls.push({kind,body});
        if(kind==='preview'){
          if(width===320 && window.calls.length===2)return fail({status:503,responseJSON:{message:'Offline'}});
          return ok({type:'success',data:body.revision===0?proof.refreshed:proof.current});
        }
        if(kind==='confirm'){
          if(body.revision===2)return ok({type:'success',data:proof.paid});
          return fail({status:400,responseJSON:body.revision===0?proof.rejected:proof.secondRejection});
        }
      }
      const data=o.url==='ask-posnic/access'?{cloud:true,mode:'ask',voice:false,models:{}}:o.url==='ask-posnic/ask'?reply:[];
      ok({type:'success',data});
    }};
  },{reply:proof[scenario],proof,width});
  await p.addScriptTag({path:asset('script/js/core/ai-assist-widget.js')});
  await p.addScriptTag({path:axePath});
  await p.click('#ai-assist-launch');
  await p.type('#ai-assist-chat textarea','Sell one Test pack on credit to customer '+customer);
  await p.keyboard.press('Enter');
  const card=await p.waitForSelector('.assist-sale-review');
  await card.evaluate(e=>e.scrollIntoView({block:'start'}));
  row.totalVisible=await card.evaluate(e=>{
    const rect=e.querySelector('.assist-receipt-totals strong:last-child').getBoundingClientRect();
    const feed=e.closest('.assist-feed').getBoundingClientRect();
    return rect.top>=feed.top&&rect.bottom<=feed.bottom;
  });
  await p.screenshot({path:path.join(dir,'CustomerChat-'+scenario+'-'+width+'.png')});
  assert.equal(await card.$('.assist-cash-tender input'),null);
  const state=await card.evaluate(async e=>{
    const audit=await axe.run(e);
    return {text:e.innerText,violations:audit.violations.map(v=>v.id),overflow:[e,...e.querySelectorAll('table,.assist-receipt-totals,button')].some(x=>x.scrollWidth>x.clientWidth+2)};
  });
  row.states.push(state);
  for(const text of [customer,'Customer price','INR '+amount,'Amount owed'])assert(state.text.includes(text),state.text);
  assert.equal(state.overflow,false);
  assert.deepEqual(state.violations,[]);
  if(scenario==='personal'){
    const submit='.assist-cash-choices [data-pending-change]';
    for(const revision of [0,1]){
      await p.click(submit);
      if(width===320 && revision===0){
        const retry=await p.waitForSelector('p[role=status] button.assist-inline-action');
        assert.equal(await retry.evaluate(el=>el.innerText),'Refresh sale');
        await retry.click();
      }
      await p.waitForSelector('.assist-price-update');
      const change=revision===0?'INR 110.00 → INR 100.00':'INR 100.00 → INR 110.00';
      await p.waitForFunction(s=>document.querySelector('.assist-price-update')?.innerText.includes(s),{},change);
      const audit=await p.evaluate(async()=>{
        const el=document.querySelector('.assist-price-update');
        const findings=await axe.run(el.closest('.assist-sale-review'));
        const feed=el.closest('.assist-feed').getBoundingClientRect();
        const button=document.querySelector('.assist-cash-choices [data-pending-change]').getBoundingClientRect();
        const paired=el.getBoundingClientRect().top>=feed.top && button.bottom<=feed.bottom;
        return {paired,text:el.innerText,overflow:el.scrollWidth>el.clientWidth,violations:findings.violations.map(v=>v.id),calls:window.calls};
      });
      row.states.push(audit);
      assert.equal(audit.calls.filter(x=>x.kind==='confirm').length,revision+1);
      if(height>=568)assert.equal(audit.paired,true,JSON.stringify(audit));
      assert.equal(audit.overflow,false);
      assert.deepEqual(audit.violations,[]);
      await p.screenshot({path:path.join(dir,'Repriced-'+width+'-'+revision+'.png')});
    }
    await p.click(submit);
    await p.waitForSelector('.assist-sale-saved');
    row.calls=await p.evaluate(()=>window.calls);
    assert.deepEqual(row.calls.filter(x=>x.kind==='confirm').map(x=>x.body),[0,1,2].map(revision=>({revision})));
    for(const x of row.calls.filter(x=>x.kind==='preview'))assert.equal(x.body.review_id,proof.personal.cash_review);
  }
  assert.deepEqual(row.errors,[]);
  await p.close();
 }
 fs.writeFileSync(path.join(dir,'Repriced-browser.json'),JSON.stringify(results,null,2));
 console.log('Verified credit prices at',results.map(r=>r.width));
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
