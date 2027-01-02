/* global axe, window */
'use strict';
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict');
const puppeteer=require('puppeteer');
const root=path.resolve(__dirname,'../../..');
const axePath=process.env.AXE_CORE_PATH||require.resolve('axe-core/axe.min.js');
const dir=process.env.ASSIST_EVIDENCE_DIR;
// Replay the reviewed API response produced by the bundle workflow with OFFER_PROOF.
const {fresh}=JSON.parse(fs.readFileSync(path.join(dir,'Offer-recovery.json'),'utf8'));
const results=[];
(async()=>{
 const browser=await puppeteer.launch({headless:process.env.ASSIST_BROWSER_BIN ? true : 'shell',executablePath:process.env.ASSIST_BROWSER_BIN||undefined,pipe:true});
 try{
 for(const [width,height] of [[320,568],[667,320],[768,1024],[1440,900]]){
  const p=await browser.newPage();
  const row={width,height,states:[],errors:[],browser:await browser.version()};
  results.push(row);
  p.on('pageerror',e=>row.errors.push(e.message));
  p.setDefaultTimeout(5000);
  await p.setViewport({width,height});
  await p.setContent('<!doctype html><html lang="en"><title>Checkout</title><body><main>Shop</main></body></html>');
  const asset=name=>path.join(root,'frontend/static',name);
  await p.addStyleTag({path:asset('style/css/modules/ask-posnic.css')});
  await p.addScriptTag({path:asset('script/js/jquery.min.js')});
  await p.evaluate(reply=>{
    window.PosnicPro={i18n:{t:(_,s)=>s},local:{get:k=>k==='branch_id_set'?'outlet':null},request:(o,ok)=>{
      const data=o.url==='ask-posnic/access'?{cloud:true,mode:'ask',voice:false,models:{}}:o.url==='ask-posnic/ask'?reply:[];
      ok({type:'success',data});
    }};
  },fresh);
  await p.addScriptTag({path:asset('script/js/core/ai-assist-widget.js')});
  await p.addScriptTag({path:axePath});
  await p.click('#ai-assist-launch');
  await p.type('#ai-assist-chat textarea','Sell two bundles Picnic for cash');
  await p.keyboard.press('Enter');
  const card=await p.waitForSelector('.assist-sale-review');
  await card.evaluate(e=>e.scrollIntoView({block:'start'}));
  row.totalVisible=await card.evaluate(e=>{
    const rect=e.querySelector('.assist-receipt-totals strong:last-child').getBoundingClientRect();
    const feed=e.closest('.assist-feed').getBoundingClientRect();
    return rect.top>=feed.top&&rect.bottom<=feed.bottom;
  });
  await p.screenshot({path:path.join(dir,'OfferDetail-'+width+'-review.png')});
  if(height>=568)assert(row.totalVisible);
  await p.type('.assist-cash-tender input','120');
  await p.screenshot({path:path.join(dir,'OfferDetail-'+width+'-cash.png')});
  const state=await card.evaluate(async e=>{
    const audit=await axe.run(e);
    return {text:e.innerText,violations:audit.violations.map(v=>v.id),overflow:[e,...e.querySelectorAll('table,.assist-receipt-totals,button')].some(x=>x.scrollWidth>x.clientWidth+2)};
  });
  row.states.push(state);
  for(const text of ['2 × Picnic','INR 120.00','Discount (10%)','−INR 12.00','INR 108.00','Change due · INR 12.00'])assert(state.text.includes(text),state.text);
  assert.equal(state.overflow,false);
  assert.deepEqual(state.violations,[]);
  assert.deepEqual(row.errors,[]);
  await p.close();
 }
 fs.writeFileSync(path.join(dir,'OfferDetail-browser.json'),JSON.stringify(results,null,2));
 console.log('Verified bundle review and cash tender at',results.map(r=>r.width));
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
