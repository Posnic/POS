/* global $, CSSTransition, DOMPoint, HTMLAnchorElement, MouseEvent, PosnicPro, axe, document, getComputedStyle, innerHeight, innerWidth, location, prompts, requestAnimationFrame, sent, window */
'use strict';
const path=require('node:path'),assert=require('node:assert/strict');
const {test}=require('node:test');
const root=process.env.POS_TEST_ROOT || path.resolve(__dirname,'../../..');
const puppeteer=require(require.resolve('puppeteer',{paths:[path.join(root,'api')]}));
async function capture(element, name){
 if(process.env.ASSIST_CAPTURE_DIR) await element.screenshot({path:path.join(process.env.ASSIST_CAPTURE_DIR,name)});
}
// These rendering tests use saved replies. Only authorize exchanges actually
// returned in this page's test conversation, as the history endpoint does.
async function retainReportExchanges(page){
  await page.evaluate(()=>{
    const request=PosnicPro.request;
    const id='e'.repeat(24),exchanges=[];
    PosnicPro.request=(options,ok,...rest)=>{
      if(options.url==='ask-posnic/history/'+id+'?view=report_access')
        return ok({type:'success',data:{_id:id,exchanges:exchanges.slice()}});
      if(options.url!=='ask-posnic/ask')return request(options,ok,...rest);
      return request(options,response=>{
        const exchange='00000000-0000-4000-8000-'+String(exchanges.length+1).padStart(12,'0');
        exchanges.push(exchange);
        ok({...response,data:{...response.data,conversation_id:id,exchange_id:exchange}});
      },...rest);
    };
  });
}
async function presentationFixture(browser,viewport={width:860,height:840},mode='ask'){
  const page=await browser.newPage();page.setDefaultTimeout(3500);
  await page.setViewport(viewport);
  await page.goto('about:blank');
  const asset=(file)=>path.join(root,'frontend/static',file);
  if(process.env.ASSIST_THEME_WEB)await page.addStyleTag({path:asset('style/css/theme-variables.css')});
  await page.addStyleTag({path:asset('style/css/modules/ask-posnic.css')});
  await page.addScriptTag({path:asset('script/js/jquery.min.js')});
  await page.evaluate(mode=>{
    window.prompts=[];window.PosnicPro={i18n:{t:(k,v)=>v},local:{get:k=>k==='branch_id_set'?'test-outlet':null},request:(o,ok)=>{
      if(o.url==='ask-posnic/access'){
        if(o.type==='PUT'||o.method==='PUT')mode=JSON.parse(o.data).mode;
        return ok({type:'success',data:{cloud:true,mode,models:{},voice:false,reviewOperator:'d'.repeat(24),accessRevision:'a'.repeat(64)}});
      }
      if(o.url==='ask-posnic/access?check=revision')return ok({type:'success',data:{accessRevision:'a'.repeat(64)}});
      if(o.url==='ask-posnic/access?check=stock-ageing&branch=test-outlet'){
        return ok({type:'success',data:window.ageAccess});
      }
      if(o.url!=='ask-posnic/ask')return ok({type:'success',data:{}});
      const data=JSON.parse(o.data);window.prompts.push(data);
      ok({type:'success',data:window.reply});
    }};
  },mode);
  await page.addScriptTag({path:asset('script/js/core/ai-assist-widget.js')});
  await page.click('#ai-assist-launch');
  const panel='#ai-assist-chat',form='form[aria-label="Split payment"]';
  async function ask(q,reply){
   await page.evaluate(v=>{window.reply=v},reply);
   await page.type(panel+' textarea',q);await page.keyboard.press('Enter');
   await page.waitForFunction(q=>window.prompts.at(-1)?.question===q&&!document.querySelector('#ai-assist-chat form[aria-busy=true]'),{},q);
  }
  return {page,ask,panel,form,asset};
}

if(process.env.STOCK_CARD_WEB)test('adjustment cards withhold stale approvals and mismatched receipts',async t=>{
 const fs=require('node:fs'),dir=process.env.STOCK_CARD_WEB;
 const {managerReview,adjustment,recovered}=JSON.parse(fs.readFileSync(path.join(dir,'count.json.recovery.json'),'utf8'));
 const browser=await puppeteer.launch({executablePath:process.env.ASSIST_BROWSER_BIN,pipe:true});
 t.after(()=>browser.close());
 const runs=[];
 for(const width of [320,390,768,1440]){
  const {page,ask}=await presentationFixture(browser,{width,height:844});
  const snap=adjustment.stock_snapshot;
  await page.evaluate(({branch,recovered})=>{
   const original=PosnicPro.request;
   PosnicPro.local.get=k=>k==='branch_id_set'?branch:null;
   window.sent=[];
   PosnicPro.request=(o,ok,fail)=>{
    if(!o.url.startsWith('ask-posnic/physical-stock/'))return original(o,ok,fail);
    sent.push(o.url);
    ok({type:'success',data:{...recovered,stock_snapshot:{...recovered.stock_snapshot,after:0}}});
   };
  },{branch:snap.branch,recovered});
  for(const [i,patch] of [null,{version:2},{after:0},{quantity:-1},{branch:'other'},{sku:'other'}].entries()){
   await ask('Review '+i,{...adjustment,stock_snapshot:patch&&{...snap,...patch}});
  }
  assert.equal(await page.$('.assist-adjustment'),null);
  const card='.assist-adjustment:last-of-type';
  const snapCard=async state=>{
   const element=await page.$(card);
   const text=await element.evaluate(el=>el.innerText);
   const image=width+'-'+state+'.png';
   await element.screenshot({path:path.join(dir,image)});
   runs.push({width,state,text,image});
  };
  await ask('Manager review',managerReview);
  assert.equal(await page.$(card+' .assist-transfer-confirm'),null);
  assert.equal(await page.$eval(card+' a',a=>a.hash),'#/inventorycounts');
  await snapCard('manager');
  await ask('Confirm damage',adjustment);
  await page.focus(card+' .assist-transfer-confirm');
  await page.keyboard.press('Enter');
  await page.waitForFunction(c=>document.querySelector(c)?.innerText.includes('Status unverified'),{},card);
  await snapCard('mismatch');
  assert.doesNotMatch(runs.at(-1).text,/recorded|Stock log verified|Retry adjustment/);
  assert.deepEqual(await page.evaluate(()=>window.sent),['ask-posnic/physical-stock/'+adjustment.stock_review+'/confirm']);
  await page.close();
 }
 fs.writeFileSync(path.join(dir,'faults.json'),JSON.stringify(runs,null,2));
});

if(process.env.MOVE_STOCK_PROOF)test('stock transfer cards verify both branches, confirmations and cancellation against the API capture',async t=>{
 const fs=require('node:fs');
 const {question,review,first,cancelled,results}=JSON.parse(fs.readFileSync(process.env.MOVE_STOCK_PROOF,'utf8'));
 const browser=await puppeteer.launch({executablePath:process.env.ASSIST_BROWSER_BIN,pipe:true});
 t.after(()=>browser.close());
 const evidence=[];
 for(const width of [320,390,768,1440]){
  const {page,panel,ask}=await presentationFixture(browser,{width,height:844});
  const {source}=review.transfer_snapshot.plan;
  await page.evaluate(branch=>{
   const api=window.PosnicPro, original=api.request, old=api.local.get;
   window.outlet=branch;
   api.local.get=k=>k==='branch_id_set'?window.outlet:old(k);
   window.sent=[];
   api.request=(o,ok,fail)=>{
    if(!o.url.startsWith('ask-posnic/transfers/'))return original(o,ok,fail);
    sent.push({url:o.url,data:JSON.parse(o.data)});
    setTimeout(()=>ok({type:'success',data:window.decision}),25);
   };
  },source.branch);
  for(const patch of [{transfer_snapshot:null},{transfer_review:'bad'},{presentation:{...review.presentation,rows:[]}},
     {transfer_snapshot:{version:1,plan:{...review.transfer_snapshot.plan,quantity:25}}}]){
   await ask('Check '+await page.evaluate(()=>prompts.length),{...review,...patch});
  }
  assert.equal(await page.$$eval('.assist-transfer-confirm',buttons=>buttons.length),0);
  const card='.assist-transfer:last-of-type';
  const captureState=async state=>{
   const element=await page.$(card);
   const text=await element.evaluate(c=>{
    if(c.scrollWidth>c.clientWidth+1)throw Error('Overflow');
    return c.innerText;
   });
   await capture(element,'transfer-'+width+'-'+state+'.png');
   evidence.push({width,state,text});
  };
  for(const state of ['cancel','recorded','replay','mismatch','outlet']){
   const reply=state==='cancel'?first:review;
   const posted=results.find(r=>!r.replay);
   const decision={cancel:cancelled,recorded:posted,replay:results.find(r=>r.replay),
    mismatch:{...posted,plan:{...posted.plan,source:{...source,after:51}}},outlet:posted}[state];
   await page.evaluate(r=>{window.decision=r},decision);
   await ask(question+' '+state,reply);
   if(state==='recorded')await captureState('preview');
   const button=card+' button:'+(state==='cancel'?'last-child':'first-child');
   await page.focus(button);
   if(state==='outlet')await page.evaluate(()=>{window.outlet='changed'});
   await page.keyboard.press('Enter');
   await page.waitForFunction(c=>!document.querySelector(c+' button'),{},card);
   await captureState(state);
   const label={cancel:'Transfer cancelled',recorded:'Transfer recorded',replay:'Transfer already recorded',
    mismatch:'Transfer status unverified',outlet:'Outlet changed'}[state];
   assert.ok(evidence.at(-1).text.startsWith(label),evidence.at(-1).text);
   assert.equal(evidence.at(-1).text.includes('→'),['recorded','replay'].includes(state));
   assert.equal(await page.evaluate(()=>document.activeElement.getAttribute('role')),'status');
  }
  const sent=await page.evaluate(()=>window.sent);
  assert.deepEqual(sent,[{url:'ask-posnic/transfers/'+first.transfer_review+'/cancel',data:{}},
   ...Array(3).fill({url:'ask-posnic/transfers/'+review.transfer_review+'/confirm',data:{transfer_snapshot:review.transfer_snapshot}})]);
  await page.close();
 }
 if(process.env.ASSIST_CAPTURE_DIR)fs.writeFileSync(path.join(process.env.ASSIST_CAPTURE_DIR,'cards.json'),JSON.stringify(evidence,null,2));
});

test('gross profit calculation reconciles every currency before rendering a dashboard',async t=>{
 const {checkReportViews}=require('../../src/services/ai-assist-capability-contract');
 const browser=await puppeteer.launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN});
 t.after(()=>browser.close());
 const {page,ask,panel}=await presentationFixture(browser,{width:390,height:840});
 const view={version:1,title:'Daily sales',columns:['Day','Sales (KWD)','Transactions'],
   timeAxis:'day',currencyColumn:1,chartColumn:1,currencyDigits:3,currency:'KWD',
   rows:[['2026-01-01',42.125,1]],stats:[['Sales (KWD)','42.125'],['Transactions',1],['Average bill','42.125'],['Gross profit','-8.875']],
   profitBasis:{version:1,sales:'42.125',tax:'1.000',revenue:'41.125',cogs:'50.000'}};
 const packet={intent:'business_performance',answer:'Weekly dashboard',presentations:[view]};
 const cases=[
   v=>v.profitBasis.tax='0.999',v=>v.profitBasis.cogs='50.00',v=>v.profitBasis.sales='42.126',
   v=>v.profitBasis.revenue='41.124',v=>v.profitBasis.version=2,v=>v.stats[3][1]='8.875',
   v=>v.rows[0][1]=42.124,v=>v.rows[0][2]=2,v=>delete v.profitBasis,v=>v.currency='INR',
   v=>v.profitBasis.cogs=null,v=>v.profitBasis=null
 ];
 for(const [i,change] of cases.entries()){
   const bad=structuredClone(packet);
   change(bad.presentations[0]);
   if(i%2){bad.presentation=bad.presentations[0];delete bad.presentations;}
   assert.throws(()=>checkReportViews(bad),{code:'ASSIST_INVALID_REPORT'});
   await ask('Check dashboard '+i,bad);
 }
 assert.equal(await page.$$eval(panel+' .assist-answer',els=>els.filter(e=>e.textContent.includes('Some report sections')).length),cases.length);
 assert.equal(await page.$(panel+' .assist-business-report'),null);
 assert.doesNotMatch(await page.$eval(panel,n=>n.innerText),/Weekly dashboard/);
 checkReportViews(packet);
 await ask('Weekly review',packet);
 await page.click('.assist-gross-toggle');
 assert.deepEqual(await page.$$eval('.assist-gross-calculation strong',els=>els.map(e=>e.textContent)),
   ['42.125','1.000','41.125','50.000','-8.875']);
 await capture(await page.$('.assist-gross-calculation'),'loss.png');
 const missing=structuredClone(view);
 delete missing.profitBasis;
 missing.stats.pop();
 missing.warning='Gross profit unavailable. Check purchase cost.';
 const warning={...packet,presentations:[missing]};
 checkReportViews(warning);
 await ask('Review missing costs',warning);
 const card=(await page.$$('.assist-business-report')).at(-1);
 assert.equal(await card.$('.assist-gross-toggle'),null);
 assert.equal(await card.$eval('.assist-report-warning',e=>e.textContent),missing.warning);
});

test('pricing previews reconcile decimal increases and refuse inconsistent targets before display',async t=>{
 const {checkReportViews}=require('../../src/services/ai-assist-capability-contract');
 const browser=await puppeteer.launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN});
 t.after(()=>browser.close());
 const {page,ask,panel}=await presentationFixture(browser,{width:390,height:840});
 const errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 const row=['Tea','T','10','11.0000','9.09%','13.34','2.34','Review increase'];
 const view={version:1,title:'Pricing opportunities',layout:'priceComparison',paginate:true,
  columns:['Product','SKU','Cost (INR)','Current','Margin','Price at 25%','Increase','Status'],
  rows:[row],itemIds:['a'.repeat(24)],marginScenario:{digits:2,count:1,currency:'INR',fullNote:'Scenario only'}};
 const packet={intent:'margin_review',answer:'Unverified offer',bps:2500,pageHashes:['b'.repeat(64)],presentation:view};
 const bad=[{...packet,bps:3000},{...packet,pageHashes:[]},
  ...[{itemIds:[]},{valuation:{}},{marginScenario:{...view.marginScenario,digits:3}},
   ...[[3,'11.001'],[5,'16.00'],[6,'2.3'],[6,'2.35'],[7,'Above MRP']].map(([i,v])=>({rows:[row.map((x,j)=>j===i?v:x)]}))
  ].map(changes=>({...packet,presentation:{...view,...changes}}))];
 for(const [i,reply] of bad.entries()){
  assert.throws(()=>checkReportViews(reply),{code:'ASSIST_INVALID_REPORT'});
  await ask('Review prices '+i,reply);
 }
 assert.equal(await page.$$eval(panel+' .assist-business-report',cards=>cards.length),0);
 assert.equal(await page.$$eval(panel+' .assist-answer',els=>els.filter(e=>e.textContent.includes('Some report sections')).length),bad.length);
 assert.doesNotMatch(await page.$eval(panel,n=>n.innerText),/Unverified offer/);
 checkReportViews(packet);
 await ask('Review once more',{...packet,answer:'Verified scenario'});
 assert.match(await page.$eval(panel+' .assist-business-report',n=>n.innerText),/13\.34/);
 assert.deepEqual(errors,[]);
});

test('table controls sort high precision amounts, ties, zero and unavailable values without changing item links',async t=>{
 const browser=await puppeteer.launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN});
 t.after(()=>browser.close());
 const {page,ask}=await presentationFixture(browser,{width:390,height:840});
 const prices=['9007199254740992.0000000001','—','0','9007199254740992.0000000002','0.000000000000','1'];
 const view={version:1,title:'Stock valuation',layout:'visitHistory',paginate:true,
   columns:['Product','SKU','Category','Quantity','Unit cost (INR)','Cost (INR)','Retail (INR)','Status'],
   rows:prices.map((price,i)=>['Product '+i,'SKU'+i,'Goods','0',price,price==='—'?'—':'0.00','0.00','']),
   itemIds:prices.map((_,i)=>String(i+1).repeat(24)),
   sortControl:require('../../src/services/ai-assist-table-controls').sortControl('stock_valuation'),
   valuation:{digits:2,count:prices.length,currency:'INR',fullNote:'Current stock'}};
 await ask('Show stock valuation',{intent:'stock_valuation',answer:'Stock value',catalog_branch:'test-outlet',presentation:view});
 const links=()=>page.$$eval('.assist-catalog-table tbody tr',rows=>rows.map(tr=>tr.querySelector('a').getAttribute('href').split('/').at(-1)));
 await page.select('.assist-table-sort select','4');
 assert.deepEqual(await links(),[3,0,5,2,4,1].map(i=>view.itemIds[i]));
 await page.click('.assist-table-sort button');
 assert.deepEqual(await links(),[2,4,5,0,3,1].map(i=>view.itemIds[i]));
 assert.equal(await page.$('.assist-table-sort option[value="3"]'),null);
});

test('stock valuation enforces amount precision and item bindings before rendering or enabling actions',async t=>{
 const {checkReportViews}=require('../../src/services/ai-assist-capability-contract');
 const browser=await puppeteer.launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN});
 t.after(()=>browser.close());
 const {page,ask,panel}=await presentationFixture(browser,{width:390,height:840});
 const errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 const row=['Tea','T','Drinks','2','1.25','2.50','—','Check selling price'];
 const view={version:1,title:'Inventory value',layout:'visitHistory',paginate:true,
  columns:['Product','SKU','Category','Quantity','Unit cost (INR)','Cost (INR)','Retail (INR)','Status'],
  rows:[row,['Milk','M','Dairy','0','—','0.00','0.00','Included']],itemIds:['1'.repeat(24),'2'.repeat(24)],
  valuation:{digits:2,count:2,currency:'INR',fullNote:'Current stock'}};
 const packet=changes=>({intent:'stock_valuation',answer:'Unverified amount',catalog_branch:'test-outlet',
   presentation:{...view,...changes}});
 const malformed=[{sortControl:{version:2,columns:[]}},{sortControl:{version:1,columns:Array(8).fill('money')}},
   {sortControl:{...require('../../src/services/ai-assist-table-controls').sortControl('stock_valuation'),action:'save'}},
   {itemIds:null},{itemIds:view.itemIds.slice(1)},{itemIds:Array(2).fill(view.itemIds[0])},
  {itemIds:['unresolved',view.itemIds[1]]},...['2.5','2.500','-1.25',null,0,'1e9','',{},'NaN'].map(value=>
    ({rows:[[...row.slice(0,5),value,...row.slice(6)],view.rows[1]]})),
  ...[{digits:5},{digits:'2'},{count:3},{currency:'USD'},{fullNote:null}].map(changes=>
    ({valuation:{...view.valuation,...changes}}))];
 for(const [i,changes] of malformed.entries()){
  assert.throws(()=>checkReportViews(packet(changes)),{code:'ASSIST_INVALID_REPORT'});
  await ask('Check inventory '+i,packet(changes));
 }
 assert.equal(await page.$$eval(panel+' .assist-business-report,'+panel+' .assist-record-actions button',els=>els.length),0);
 assert.equal(await page.$$eval(panel+' .assist-answer',els=>els.filter(e=>e.textContent.includes('Some report sections')).length),malformed.length);
 assert.doesNotMatch(await page.$eval(panel,n=>n.innerText),/Unverified amount/);
 for(const digits of [0,1,2,3,4]){
  const value=(2).toFixed(digits);
  const valid=packet({rows:[[...row.slice(0,5),value,'—',row[7]],['Milk','M','Dairy','0','—',(0).toFixed(digits),(0).toFixed(digits),'Included']],
    valuation:{...view.valuation,digits}});
  valid.answer='Current stock';
  checkReportViews(valid);
  await ask('Refresh inventory '+digits,valid);
 }
 assert.equal(await page.$$eval(panel+' .assist-valuation',els=>els.length),5);
 assert.deepEqual(errors,[]);
});

function seriesFixture(axis,digits,currency='INR'){
 const label={day:'2026-04-01',hour:'12:00',weekday:'Wednesday'}[axis];
 return require('../../src/services/ask-posnic-trends.service').answer(
  [{label,amount:3,transactions:1,currency,digits}],axis,'month','UTC').presentation;
}

test('report units stay distinct in live replies, saved reports and CSV',async t=>{
 const {checkReportViews}=require('../../src/services/ai-assist-capability-contract');
 const {reportCapabilities}=require('../../src/services/ai-assist-report-capabilities');
 const view={version:1,title:'Sales by category',columns:['Category','Sales (KWD)','Share (%)','Units sold'],
  currency:'KWD',currencyColumn:1,percentageColumn:2,currencyDigits:3,chartColumn:1,rows:[['Tea',1.125,75,3],['Rice',0.375,25,1]]};
 const patches=[{percentageColumn:1},{currencyColumn:2},{percentageColumn:4},{currencyColumn:4},
  {currencyColumn:0},{percentageColumn:-1},{currencyColumn:'1'},{percentageColumn:1.5},
  {currencyDigits:-1},{currencyDigits:5},{currencyDigits:'3'},{columns:['Category','  ','Share (%)','Units sold']}];
 const reply={intent:'category_performance',answer:'Amounts verified',scope:{branch_id:'test-outlet'},presentation:view};
 const failures=patches.map(p=>({...reply,answer:'Invalid figures',presentation:{...view,...p}}));
 const browser=await puppeteer.launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN});
 t.after(()=>browser.close());
 const dir=process.env.REPORT_UNITS;
 const save=(key,data)=>{if(dir)require('node:fs').writeFileSync(path.join(dir,key+'.json'),JSON.stringify(data,null,2));};
 for(const width of [320,390,768,1440]){
  const {page,panel,ask}=await presentationFixture(browser,{width,height:800});
  await retainReportExchanges(page);
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  const state=()=>page.$eval(panel,el=>({
   withheld:[...el.querySelectorAll('.assist-answer')].filter(x=>x.textContent.includes('Some report sections')).length,
   leaked:el.textContent.includes('Invalid figures'),
   cells:[...el.querySelectorAll('.assist-business-report td')].map(x=>x.textContent),
   downloads:[...el.querySelectorAll('button')].filter(b=>b.textContent==='Download full CSV').length,
   overflow:el.scrollWidth-el.clientWidth
  }));
  const capture=async name=>{if(dir)await (await page.$(panel)).screenshot({path:path.join(dir,name+'-'+width+'.png')});};
  for(const [i,f] of failures.entries())await ask('Review report '+i,f);
  const rejected=await state();
  save('rejected-'+width,rejected);await capture('withheld');
  assert.deepEqual(rejected,{withheld:failures.length,leaked:false,cells:[],downloads:0,overflow:0});
  await ask('Show sales by category',reply);
  const showTable=()=>page.evaluate(()=>document.querySelector('.assist-business-report [data-display="table"]')?.click());
  await showTable();
  const restored=await state();
  assert.deepEqual(restored,{...rejected,cells:['Tea','1.125','75%','3','Rice','0.375','25%','1'],downloads:1});
  const paneOverflow=await page.$eval('.assist-business-report .assist-data-pane',el=>el.scrollWidth-el.clientWidth);
  assert.equal(paneOverflow,0);
  await page.$eval('.assist-business-report',el=>el.scrollIntoView({block:'center'}));
  await capture('correct');
  await page.evaluate(()=>{
   const create=URL.createObjectURL.bind(URL);
   URL.createObjectURL=b=>{b.text().then(s=>window.unitsCSV=s);return create(b)};
  });
  await page.$eval(panel+' button::-p-text(Download full CSV)',b=>b.click());
  await page.waitForFunction(()=>window.unitsCSV);
  const csv=await page.evaluate(()=>window.unitsCSV);
  assert.deepEqual(csv.replaceAll('"','').trim().split(/\r?\n/).slice(1),['KWD,Tea,1.125,75,3','KWD,Rice,0.375,25,1']);
  await page.evaluate(({failures,reply})=>{
   const prior=PosnicPro.request;
   PosnicPro.request=(o,ok,...args)=>{
    if(o.url==='ask-posnic/history?page=1')return ok({type:'success',data:[{id:'saved',title:'Saved report'}]});
    if(o.url==='ask-posnic/history/saved')return ok({type:'success',data:{_id:'saved',
      messages:[...failures,reply].map(payload=>({role:'assistant',payload}))}});
    return prior(o,ok,...args);
   };
  },{failures,reply});
  await page.click(panel+' [data-do=history]');
  await (await page.waitForSelector('[data-chat=saved]',{visible:true})).click();
  await page.waitForFunction(()=>!document.querySelector('.assist-question')&&document.querySelector('.assist-business-report'));
  await showTable();
  const history=await state();assert.deepEqual(history,restored);assert.deepEqual(errors,[]);
  save('units-'+width,{width,rejected,restored,history,csv,errors,paneOverflow});
  await page.close();
 }
 const registry=[];
 for(const [name,{intent}] of Object.entries(reportCapabilities)){
  const axis=reportCapabilities[name].seriesAxis;
  for(const digits of [0,2,3,4]){
   const sample={...view,currencyDigits:digits,rows:[['Tea',3,75,3],['Rice',1,25,1]]};
   if(axis)assert.throws(()=>checkReportViews({intent,presentation:sample}),{code:'ASSIST_INVALID_REPORT'});
   checkReportViews({intent,presentation:axis?seriesFixture(axis,digits):sample});
  }
  for(const {presentation} of failures){
   assert.throws(()=>checkReportViews({intent,presentation}),{code:'ASSIST_INVALID_REPORT'},name);
   assert.throws(()=>checkReportViews({intent,presentations:[view,presentation]}),{code:'ASSIST_INVALID_REPORT'},name);
  }
  registry.push({name,intent,accepted:4,rejected:failures.length*2});
 }
 save('matrix',{registry,reply,patches});
});

test('report contract rejects incomplete primary and valuation views before summary, actions and history',async t=>{
 const {checkReportViews}=require('../../src/services/ai-assist-capability-contract');
 const {reportCapabilities}=require('../../src/services/ai-assist-report-capabilities');
 const table={version:1,title:'Value by product',columns:['Product','Value'],rows:[['Tea',0],['Rice',2]]};
 const part={...table,title:'Value by group',columns:['Group','Value'],rows:[['Food',2]],chartColumn:1};
 const valid={intent:'stock_valuation',answer:'Valuation ready',presentation:table,breakdown:part};
 const invalid=[null,{...table,version:2},{...table,title:''},{...table,rows:[['Tea']]},
  {...table,rows:[['Tea',{amount:4}]]},{...table,rows:'bad'},{...table,columns:['Item']},
  {...table,rows:Array(101).fill(['Tea',4])},{...table,chartColumn:3},{...table,stats:[['Value']]},
  {...table,paginate:1},{...table,note:3}];
 const records=[];
 for(const [name,{intent}] of Object.entries(reportCapabilities)){
  const axis=reportCapabilities[name].seriesAxis;
  const primary=axis?seriesFixture(axis,2):table;
  if(axis)assert.throws(()=>checkReportViews({intent,presentation:table}),{code:'ASSIST_INVALID_REPORT'});
  checkReportViews({intent,presentation:primary});
  checkReportViews({intent,presentations:[primary,axis?seriesFixture(axis,3,'KWD'):part]});
  for(const view of invalid)for(const packet of [{presentation:view},{presentations:[primary,view]}])
   assert.throws(()=>checkReportViews({intent,...packet}),{code:'ASSIST_INVALID_REPORT'},name);
  records.push({name,intent,accepted:2,rejected:invalid.length*2});
 }
 assert.ok(records.length>=128);
 const failures=invalid.flatMap(view=>[{...valid,presentation:view},{...valid,breakdown:view},
  {...valid,presentations:[table,part],breakdown:view}]).map(r=>({...r,summary:'Unverified summary',answer:'Unverified answer'}));
 failures.forEach(reply=>assert.throws(()=>checkReportViews(reply),{code:'ASSIST_INVALID_REPORT'}));
 const browser=await puppeteer.launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
 t.after(()=>browser.close());
 const runs=[];
 for(const width of process.env.ASSIST_SINGLE_WEB?[320,390,768,1440]:[390]){
  const {page,ask,panel}=await presentationFixture(browser,{width,height:width===320?640:860});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const state=()=>page.$eval(panel,el=>({
   withheld:Array.from(el.querySelectorAll('.assist-answer')).filter(a=>a.textContent.includes('Some report sections')).length,
   leak:el.textContent.includes('Unverified'),actions:el.querySelectorAll('.assist-record-actions button').length,
   cards:Array.from(el.querySelectorAll('.assist-business-report h3'),h=>h.innerText),
   overflow:el.scrollWidth-el.clientWidth
  }));
  for(const [i,reply] of failures.entries())await ask('Check section '+i,reply);
  const failed=await state();
  assert.deepEqual(failed,{withheld:failures.length,leak:false,actions:0,cards:[],overflow:0});
  const snap=async name=>{
   const file=name+'-'+width+'.png';
   if(process.env.ASSIST_SINGLE_WEB)await (await page.$(panel)).screenshot({path:path.join(process.env.ASSIST_SINGLE_WEB,file)});
   return file;
  };
  const rejected=await snap('withheld');
  await ask('Refresh valuation',valid);
  const restored=await state();
  assert.deepEqual(restored,{...failed,cards:[part.title,table.title]});
  const refreshed=await snap('refreshed');
  await page.evaluate(({failures,valid})=>{
   const prior=PosnicPro.request;
   PosnicPro.request=(o,ok,...args)=>{
    if(o.url==='ask-posnic/history?page=1')return ok({type:'success',data:[{id:'saved',title:'Saved report'}]});
    if(o.url==='ask-posnic/history/saved')return ok({type:'success',data:{_id:'saved',
      messages:[...failures,valid].map(payload=>({role:'assistant',payload}))}});
    return prior(o,ok,...args);
   };
  },{failures,valid});
  await page.click(panel+' [data-do=history]');
  await (await page.waitForSelector('[data-chat=saved]',{visible:true})).click();
  await page.waitForFunction(()=>!document.querySelector('.assist-question')&&document.querySelectorAll('.assist-business-report').length===2);
  const history=await state();
  assert.deepEqual(history,restored);
  assert.deepEqual(errors,[]);
  runs.push({width,failed,restored,history,rejected,refreshed});
  await page.close();
 }
 if(process.env.ASSIST_SINGLE_WEB)require('node:fs').writeFileSync(path.join(process.env.ASSIST_SINGLE_WEB,'single.json'),
  JSON.stringify({records,invalid,valid,runs},null,2));
});

test('grouped components reconcile before rendering, restoring or enabling a payment form',async t=>{
 const browser=await puppeteer.launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
 t.after(()=>browser.close());
 const {checkReportViews}=require('../../src/services/ai-assist-capability-contract');
 const chart={version:1,title:'Daily activity',columns:['Date','Transactions'],rows:[['2026-12-01',0],['2026-12-02',3]],timeAxis:'day',chartColumn:1};
 const table={version:1,title:'Outlet items',columns:['Product','Stock'],layout:'visitHistory',paginate:true,
  rows:Array.from({length:12},(_,i)=>['Pack '+i,i])};
 const empty={...table,title:'Unresolved orders',rows:[],note:'No rows to display.'};
 chart.stats=[['Transactions',3],['Quiet days',0]];
 const valid={intent:'comparison',answer:'Outlet review',presentations:[chart,table,empty]};
 const split={methods:['Cash','Card'],review:'abcdefabcdefabcdefabcdef:0',total:42.5,currency:'INR',digits:2};
 const malformed={
  'unsupported version':{...table,version:2},'missing title':{...table,title:' '},'short row':{...table,rows:[['Pack']]},
  'invalid column':{...table,columns:['Item',{}]},'nested object':{...table,rows:[['Pack',{count:15}]]},
  'unpaged overflow':{...table,paginate:false,rows:Array(101).fill(['Pack',1])},
  'missing section':null,'invalid empty message':{...empty,note:42},
  'missing metric':{...chart,stats:[['Transactions']]},'blank metric':{...chart,stats:[['Transactions',' ']]},
  'hidden metric':{...chart,stats:Array(9).fill(['Orders',1])},
  'invalid chart source':{...chart,chartColumn:2},'invalid pagination':{...table,paginate:'false'},
  'invalid note':{...table,note:{text:'not checked'}}
 };
 const bad=Object.entries(malformed).map(([reason,view])=>[reason,{presentations:[chart,view]}]);
 bad.push(['conflicting copies',{presentations:[chart],presentation:table}],['wrong container',{presentations:'untrusted'}],
  ['different supplier copies',{intent:'supplier_balances',presentations:[chart,table],presentation:table}],
  ['payment with reports',{split_amounts:split}],
  ['cash review with reports',{cash_review:{}}],
  ['payment with one report',{intent:'split_payment_amounts',presentation:table,presentations:undefined,split_amounts:split}]);
 const supplier={intent:'supplier_balances',presentation:table,presentations:[structuredClone(table),empty]};
 checkReportViews(supplier);
 checkReportViews(valid);
 const result={valid,split,failures:bad.map(([reason,patch])=>({reason,reply:{...valid,...patch,answer:'Unverified amount'}})),runs:[]};
 for(const theme of process.env.ASSIST_THEME_WEB?['light','dark']:['default'])
 for(const width of process.env.ASSIST_GROUP_WEB?[320,390,768,1440]:[390]){
  const {page,ask,panel,form}=await presentationFixture(browser,{width,height:width===320?568:840});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  if(process.env.ASSIST_THEME_WEB)await page.evaluate(value=>document.documentElement.dataset.theme=value,theme);
  const run={width,theme,rejections:[],captures:[],audits:[]};
  if(process.env.ASSIST_GROUP_WEB)await page.addScriptTag({path:process.env.AXE_CORE_PATH});
  const snap=async name=>{
   if(!process.env.ASSIST_GROUP_WEB)return;
   const file='group-'+(theme==='default'?'':theme+'-')+width+'-'+name+'.png';
   await (await page.$(panel)).screenshot({path:path.join(process.env.ASSIST_GROUP_WEB,file)});
   run.captures.push(file);
   const audit=await page.$eval(panel,async root=>{
    const scan=await axe.run(root,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}});
    const details=rules=>rules.map(rule=>({id:rule.id,nodes:rule.nodes.map(node=>node.target)}));
    return {version:axe.version,passed:scan.passes.map(rule=>rule.id),incomplete:details(scan.incomplete),violations:details(scan.violations)};
   });
   if(process.env.ASSIST_THEME_WEB){
    const targets=audit.incomplete.flatMap(rule=>rule.nodes).map(([selector])=>selector);
    const measured=await page.evaluate(require('./icon-contrast.cjs'),null,targets);
    audit.contrast=measured;
    audit.controls=[];
    const check=async(selector,part)=>{
     const [result]=await page.evaluate(require('./icon-contrast.cjs'),null,[panel+' '+selector],part);
     audit.controls.push({...result,part});
    };
    await check('> form > textarea','placeholder');
    await check('> form','border');
    await check('.assist-tools [type=submit]','fill');
    await check('.assist-tools [type=submit]','text');
    if(name==='filtered'){
     await check('.assist-open-report','border');
     await check('.assist-report-filter input','outline');
    }
    require('node:fs').writeFileSync(path.join(process.env.ASSIST_THEME_WEB,file+'.json'),JSON.stringify(audit));
    assert.equal(measured.length,targets.length);
    assert.deepEqual(audit.incomplete.filter(rule=>rule.id!=='color-contrast'),[]);
    for(const item of [...measured,...audit.controls]){
     const minimum=['border','fill','outline'].includes(item.part)?3:4.5;
     assert.ok(item.ratio>=minimum,JSON.stringify({width,theme,name,item}));
    }
   }
   run.audits.push({name,...audit});
   assert.deepEqual(audit.violations,[],name+' '+JSON.stringify(audit.violations));
  };
  const state=()=>page.evaluate(()=>{
   const panel=document.querySelector('#ai-assist-chat');
   return {cards:panel.querySelectorAll('.assist-business-report').length,
    forms:panel.querySelectorAll('.assist-split-payment').length,
    errors:Array.from(panel.querySelectorAll('.assist-answer')).filter(e=>e.innerText.includes('Some report sections')).length,
    leaked:panel.innerText.includes('Unverified amount'),overflow:panel.scrollWidth-panel.clientWidth};
  });
  for(const [reason,patch] of bad){
   const reply={...valid,...patch,answer:'Unverified amount'};
   assert.throws(()=>checkReportViews(reply),{statusCode:409,code:'ASSIST_INVALID_REPORT'},reason);
   await ask('Check '+reason,reply);
   const observed=await state();
   assert.deepEqual(observed,{cards:0,forms:0,errors:run.rejections.length+1,leaked:false,overflow:0},reason);
   run.rejections.push({reason,...observed});
  }
  const log=await page.$(panel+' [role=log]');
  await log.focus();
  await page.keyboard.press('Home');
  await page.waitForFunction(()=>document.querySelector('.assist-feed').scrollTop===0);
  assert.ok(await log.evaluate(el=>el===document.activeElement && el.scrollHeight>el.clientHeight),
    await log.evaluate(el=>JSON.stringify([document.activeElement.className,el.scrollHeight,el.clientHeight])));
  await page.keyboard.press('PageDown');
  await page.waitForFunction(()=>document.querySelector('.assist-feed').scrollTop>0);
  run.keyboard=await log.evaluate(el=>({focus:el===document.activeElement,tabIndex:el.tabIndex,scroll:el.scrollTop}));
  assert.ok(run.keyboard.focus && run.keyboard.tabIndex===0);
  await snap('rejected');
  await ask('Show the outlet review',valid);
  const cards=await page.$$('.assist-business-report');
  assert.equal(cards.length,3);
  run.metrics=await cards[0].$$eval('dl dd',nodes=>nodes.map(el=>el.innerText));
  assert.deepEqual(run.metrics,['3','0']);
  run.points=(await cards[0].$$('circle')).length;
  assert.equal(run.points,2);
  await cards[0].$eval('[data-display=table]',b=>b.click());
  run.days=await cards[0].$$eval('tbody tr',rows=>rows.map(r=>r.innerText));
  assert.deepEqual(run.days,['2026-12-01\t0','2026-12-02\t3']);
  assert.match(await cards[2].evaluate(el=>el.innerText),/No rows to display/);
  const input=await cards[1].$('input[type=search]');
  await input.type('Pack 11');
  run.filtered=await cards[1].$$eval('tbody tr',rows=>rows.map(r=>Array.from(r.cells,c=>c.textContent).join('\t')));
  assert.deepEqual(run.filtered,['Pack 11\t11']);
  await snap('filtered');
  await page.keyboard.press('Escape');
  await cards[1].$eval('[aria-label="Outlet items pages"] button:last-child',el=>el.click());
  run.last=await cards[1].$$eval('tbody tr',rows=>rows.map(r=>Array.from(r.cells,c=>c.textContent).join('\t')));
  assert.deepEqual(run.last,['Pack 10\t10','Pack 11\t11']);
  await snap('restored');
  await ask('Split payment',{answer:'Enter the amounts.',split_amounts:split});
  run.payments=[];
  for(const amount of ['21.50','22.50','23.50']){
   await page.$$eval(form+' input',(inputs,v)=>inputs.forEach((el,i)=>{el.value=i?v:'20';el.dispatchEvent(new Event('input',{bubbles:true}));}),amount);
   const enabled=await page.$eval(form+' button',el=>!el.disabled);
   assert.equal(enabled,amount==='22.50');
   run.payments.push({cash:'20',card:amount,enabled});
  }
  await snap('overpayment');
  await page.$$eval(form+' input',inputs=>{
   inputs[1].value='22.50';inputs[1].dispatchEvent(new Event('input',{bubbles:true}));inputs[1].focus();
   window.reply={answer:'Submitted for review.'};
  });
  await page.keyboard.press('Tab');
  assert.ok(await page.$eval(form+' button',el=>el===document.activeElement));
  await page.keyboard.press('Enter');
  await page.waitForFunction(()=>window.prompts.at(-1)?.question==='Split 20.00 Cash and 22.50 Card');
  run.submitted=await page.evaluate(()=>window.prompts.filter(p=>p.cart_review).map(p=>[p.question,p.cart_review]));
  assert.deepEqual(run.submitted,[['Split 20.00 Cash and 22.50 Card',split.review]]);
  await page.evaluate(({valid,corrupt})=>{
   const prior=window.PosnicPro.request;
   window.PosnicPro.request=(o,ok,...args)=>{
    if(o.url==='ask-posnic/history?page=1')return ok({type:'success',data:[{id:'prior',title:'Saved review'}]});
    if(o.url==='ask-posnic/history/prior')return ok({type:'success',data:{_id:'prior',messages:[
     {role:'user',payload:{question:'Show activity'}},{role:'assistant',payload:corrupt},
     {role:'user',payload:{question:'Try again'}},{role:'assistant',payload:valid}
    ]}});
    return prior(o,ok,...args);
   };
  },{valid,corrupt:{...valid,split_amounts:split,answer:'Unverified amount'}});
  await page.click(panel+' [data-do=history]');
  await (await page.waitForSelector('[data-chat=prior]',{visible:true})).click();
  await page.waitForFunction(()=>document.querySelectorAll('.assist-business-report').length===3&&!document.querySelector('.assist-split-payment'));
  run.history=await state();
  assert.deepEqual(run.history,{cards:3,forms:0,errors:1,leaked:false,overflow:0});
  await snap('history');
  assert.deepEqual(errors,[]);
  result.runs.push(run);
  await page.close();
 }
 if(process.env.ASSIST_GROUP_WEB)require('node:fs').writeFileSync(path.join(process.env.ASSIST_GROUP_WEB,'groups.json'),JSON.stringify(result,null,2));
});

if(process.env.ASSIST_ROUND_PROOF)test('signed receipt pricing separates rounding adjustments and blocks contradictory checkout figures',async t=>{
 const fs=require('node:fs');
 const {review,current,up,fractions,prompt}=JSON.parse(fs.readFileSync(process.env.ASSIST_ROUND_PROOF,'utf8'));
 const browser=await puppeteer.launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
 t.after(()=>browser.close());
 const checks=[];
 for(const width of [320,390,768,1440]){
  for(const [name,source,round,total] of [['Down',review,'−INR 0.09','INR 71.00'],['Fractions',fractions,'−INR 0.41','INR 3.00'],['Updated',current,'−INR 0.14','INR 72.00'],['Up',up,'+INR 0.11','INR 44.00']]){
   const {page,ask,panel}=await presentationFixture(browser,{width,height:800});
   await ask(name==='Up'?'Sell two CRISPS for cash':name==='Fractions'?'One each of ONE and TWO':prompt,source);
   await page.click(panel+' [data-review-items]');
   const area=await page.waitForSelector(panel+' .assist-receipt-totals');
   const values=await area.evaluate(el=>[...el.children].map(e=>e.textContent));
   assert.equal(values.at(-1),total);
   assert.equal(values[values.indexOf('Outlet rounding')+1],round);
   if(name==='Fractions')assert.deepEqual(values.slice(0,2),['Line rounding','−INR 0.01']);
   assert.equal(await page.$$eval(panel+' .assist-priced-lines td b',a=>a.length),source.receipt_summary.lines.length);
   const overflow=await area.evaluate(el=>el.scrollWidth-el.clientWidth);
   assert.ok(overflow<=1);
   await area.evaluate(el=>el.scrollIntoView({block:'center'}));
   await capture(await page.$(panel),name+'-'+width+'.png');
   checks.push({width,name,values,overflow});
   await page.close();
  }
  const {page,ask,panel}=await presentationFixture(browser,{width,height:800});
  const mutations=[{total:70},{tax:22},{rounding:0},{pricing_version:2},{line_adjustment:0.01},{rounding:-0.091},
    {discount_value:1},{rounding:-1.08,total:70},{lines:review.receipt_summary.lines.map(l=>({...l,line_total:null}))}];
  for(const [i,change] of mutations.entries()){
   await ask('Review basket '+i,{...review,receipt_summary:{...review.receipt_summary,...change}});
   assert.equal(await page.$$eval(panel+' .assist-unit-warning',els=>els.length),i+1);
   assert.equal(await page.$(panel+' .assist-cash-choices,'+panel+' .assist-sale-review'),null);
   if(!i)await capture(await page.$(panel),'Refused-'+width+'.png');
  }
  await ask(prompt,review);
  await page.waitForSelector(panel+' [data-review-items]');
  checks.push({width,name:'Refused',blocked:mutations.length,recovered:true});
  await page.close();
 }
 if(process.env.ASSIST_CAPTURE_DIR)fs.writeFileSync(path.join(process.env.ASSIST_CAPTURE_DIR,'rounding.json'),JSON.stringify(checks));
});

test('cash previews use reconciled line totals and fall back to unit prices for incomplete amounts',async t=>{
 const browser=await puppeteer.launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
 t.after(()=>browser.close());
 const {page,ask,panel}=await presentationFixture(browser,{width:320,height:640});
 const line={item_id:'tea',item_name:'Iced tea',qty:2,unit_price:10,line_total:21,line_tax:1};
 const bill={currency:'INR',customer:'Walk-in',currencyDigits:2,lines:[line],tax:1,total:18.9,subtotal:21,discount_percent:10,discount_value:2.1};
 for(const [index,change] of [{},{subtotal:23},{total:20},{lines:[{...line,line_tax:22}]},
    {lines:[{...line,line_total:21.001}]},{lines:[{...line,line_total:null}]},{discount_value:-1}].entries()){
  await ask('Show receipt '+index,{intent:'cash_sale_action',cash_review:'preview-'+index,answer:'Review receipt',receipt_summary:{...bill,...change}});
  const values=await page.$$eval(panel+' .assist-sale-review table',tables=>{
   const table=tables.at(-1);
   return [table.rows[0].cells[2].textContent,table.rows[1].cells[2].innerText,table.scrollWidth-table.clientWidth];
  });
  assert.deepEqual(values,index===0?['Line total','INR 21.00\nINR 10.00 each',0]:['Unit price','INR 10.00',0]);
 }
});

if(process.env.ASSIST_PACK_PROOF)test('review priced items and resume a partially entered cash payment without submitting',async t=>{
 const fs=require('node:fs');
 const {picked}=JSON.parse(fs.readFileSync(process.env.ASSIST_PACK_PROOF,'utf8'));
 const browser=await puppeteer.launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
 t.after(()=>browser.close());
 const checks=[];
 for(const width of [320,390,768,1440]){
  const {page,panel,ask}=await presentationFixture(browser,{width,height:width===320?590:840});
  await ask('Sell two Soda and three Water for cash',picked);
  const cash=panel+' .assist-cash-tender input',review=panel+' [data-review-items]',back=panel+' [data-back-to-cash]';
  await page.waitForSelector(cash,{visible:true});
  await page.type(cash,'60');
  await page.focus(review);
  await page.keyboard.press('Enter');
  await page.waitForSelector(back,{visible:true});
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const violations=[];
  if(process.env.AXE_CORE_PATH){
   await page.addScriptTag({path:process.env.AXE_CORE_PATH});
   violations.push(...await page.evaluate(async()=> (await window.axe.run(document.querySelector('.assist-taking-cash'))).violations.map(v=>v.id)));
   assert.deepEqual(violations,[]);
  }
  const state=await page.$eval(panel+' .assist-priced-lines',table=>{
   const r=table.getBoundingClientRect(),f=table.closest('.assist-feed').getBoundingClientRect();
   return {focus:document.activeElement===table,visible:r.top>=f.top-1&&r.bottom<=f.bottom+1,
    overflow:table.scrollWidth-table.clientWidth,prices:[...table.querySelectorAll('td b')].map(b=>b.textContent),
    unit:[...table.querySelectorAll('td:last-child small')].map(b=>b.textContent)};
  });
  assert.deepEqual(state,{focus:true,visible:true,overflow:0,prices:['INR 24.00','INR 45.00'],unit:['INR 12.00 each','INR 15.00 each']});
  await capture(await page.$(panel),'Items-'+width+'.png');
  for(let i=0;i<12 && !await page.$(back+':focus');i++)await page.keyboard.press('Tab');
  assert.ok(await page.$(back+':focus'));
  await page.keyboard.press('Enter');
  const resumed=await page.$eval(cash,e=>{
    const f=e.closest('.assist-feed').getBoundingClientRect(),r=e.getBoundingClientRect();
    return {focused:document.activeElement===e,value:e.value,visible:r.top>=f.top&&r.bottom<=f.bottom,requests:window.prompts.length};
  });
  assert.deepEqual(resumed,{focused:true,value:'60',visible:true,requests:1});
  await capture(await page.$(panel),'Short-'+width+'.png');
  await page.click(panel+' [data-exact-cash]');
  assert.equal(await page.$eval(cash,e=>e.value),'69.00');
  await page.click(review);
  await page.click(back);
  assert.equal(await page.$eval(cash,e=>e.value),'69.00');
  await capture(await page.$(panel),'Exact-'+width+'.png');
  checks.push({width,violations,state,resumed,exact:await page.$eval(cash,e=>e.value)});
  await page.close();
 }
 if(process.env.ASSIST_CAPTURE_DIR)fs.writeFileSync(path.join(process.env.ASSIST_CAPTURE_DIR,'payment.json'),JSON.stringify(checks));
});

if(process.env.ASSIST_PACK_PROOF)test('selling unit warnings preserve other basket lines on explicit replacement',async t=>{
 const fs=require('node:fs');
 const fixture=JSON.parse(fs.readFileSync(process.env.ASSIST_PACK_PROOF,'utf8'));
 const browser=await puppeteer.launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
 t.after(()=>browser.close());
 const results=[];
 for(const width of [320,390,768,1440]){
  const {page,ask,panel}=await presentationFixture(browser,{width,height:800});
  await ask(fixture.request,{answer:fixture.error.message,item_picker:fixture.error.item_picker});
  const group=await page.waitForSelector(panel+' .assist-item-choice',{visible:true,timeout:4000});
  const option=await group.waitForSelector('.assist-picker-item',{visible:true});
  assert.match(await option.evaluate(e=>e.textContent),/bottle/);
  assert.match(await group.evaluate(e=>e.textContent),/carton/);
  const overflow=await group.evaluate(e=>e.scrollWidth-e.clientWidth);
  assert.ok(overflow<=1);
  await capture(await page.$(panel),'Package-'+width+'.png');
  await page.evaluate(v=>window.reply=v,fixture.picked);
  await option.focus();
  await page.keyboard.press('Enter');
  await page.waitForSelector(panel+' .assist-selling-unit',{visible:true,timeout:4000});
  const sent=await page.evaluate(()=>window.prompts.at(-1).question);
  const p=fixture.error.item_picker;
  assert.ok(sent.includes('2 x '+p.choices[0].id) && sent.includes(p.lines[1]),sent);
  assert.equal(await page.$eval(panel+' .assist-selling-unit',e=>e.textContent),'bottle');
  await page.$eval(panel+' .assist-selling-unit',e=>e.closest('table').scrollIntoView({block:'start'}));
  await capture(await page.$(panel),'Basket-'+width+'.png');
  results.push({width,sent,overflow});
  await page.close();
 }
 if(process.env.ASSIST_CAPTURE_DIR)fs.writeFileSync(path.join(process.env.ASSIST_CAPTURE_DIR,'controls.json'),JSON.stringify(results));
});

if(process.env.ASSIST_RECEIPT_CHOICE_PROOF)test('receipt period buttons submit scoped read requests without replacing a draft',async t=>{
 const fs=require('node:fs');
 const fixture=JSON.parse(fs.readFileSync(process.env.ASSIST_RECEIPT_CHOICE_PROOF,'utf8'));
 const browser=await puppeteer.launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
 t.after(()=>browser.close());
 const results=[];
 for(const width of [320,390,768,1440]){
  const {page,ask,panel}=await presentationFixture(browser,{width,height:800});
  const selector=panel+' .assist-receipt-period';
  await page.evaluate(branch=>{window.branch=branch;PosnicPro.local.get=k=>k==='branch_id_set'?window.branch:null;},fixture.choice.pending_receipts.branch);
  for(const [index,{prompt,answer}] of fixture.trail.entries()){
   await page.$eval(panel+' textarea',e=>e.value='');
   await ask(fixture.question,fixture.choice);
   const group=await page.waitForSelector(selector,{visible:true});
   const buttons=await group.$$('button');
   assert.equal(buttons.length,3);
   const layout=await group.evaluate(e=>({overflow:e.scrollWidth-e.clientWidth,buttons:[...e.children].map(b=>{
    const r=b.getBoundingClientRect();
    return [b.textContent,r.width,r.height,getComputedStyle(b).borderTopWidth];
   })}));
   assert.ok(layout.overflow<=1 && layout.buttons.every(b=>b[1]>=44 && b[2]>=32 && parseFloat(b[3])>0),JSON.stringify(layout));
   if(index===0){
    await capture(await page.$(panel),'Receipt-period-'+width+'.png');
    if(process.env.AXE_CORE_PATH)await page.addScriptTag({path:process.env.AXE_CORE_PATH});
   }
   if(process.env.AXE_CORE_PATH){
    layout.violations=await group.evaluate(async e=>(await axe.run(e,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}})).violations.map(v=>v.id));
    assert.deepEqual(layout.violations,[]);
   }
   await page.type(panel+' textarea','draft text');
   const before=await page.evaluate(()=>window.prompts.length);
   await page.evaluate(data=>{window.reply=data;window.branch='changed';},answer);
   await buttons[index].evaluate(b=>b.click());
   assert.equal(await page.evaluate(()=>window.prompts.length),before);
   await page.evaluate(branch=>{window.branch=branch;},fixture.choice.pending_receipts.branch);
   await buttons[index].focus();
   await page.keyboard.press('Enter');
   await page.waitForFunction(q=>window.prompts.at(-1).question===q,{},prompt);
   const sent=await page.evaluate(()=>window.prompts.at(-1));
   assert.equal(sent.conversation_id,fixture.choice.conversation_id);
   assert.equal(await page.$eval(panel+' textarea',e=>e.value),'draft text');
   assert.equal(await page.evaluate(()=>window.prompts.length),before+1);
   await page.waitForFunction((p,title)=>document.querySelector(p).textContent.includes(title),{},panel,answer.recent_sales.heading);
   if(index===1)await capture(await page.$(panel),'Receipt-results-'+width+'.png');
   results.push({width,prompt,layout});
  }
  await page.$eval(panel+' textarea',e=>e.value='');
  await ask(fixture.question,{...fixture.choice,suggestions:['Delete sale',...fixture.choice.suggestions.slice(1)]});
  assert.equal(await page.$(selector),null);
  await page.close();
 }
 if(process.env.ASSIST_CAPTURE_DIR)fs.writeFileSync(path.join(process.env.ASSIST_CAPTURE_DIR,'controls.json'),JSON.stringify(results));
});

test('verified empty purchase order reports explain the result at all panel widths',async t=>{
 const browser=await puppeteer.launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
 t.after(()=>browser.close());
 const {checkReportViews}=require('../../src/services/ai-assist-capability-contract');
 const example=process.env.EMPTY_ORDER_CAPTURE ? JSON.parse(require('node:fs').readFileSync(process.env.EMPTY_ORDER_CAPTURE,'utf8')) : {
   question:'Show outstanding purchase orders',
   empty:{intent:'outstanding_orders',answer:'No purchase orders are awaiting delivery in this outlet.',
     presentation:{version:1,title:'Outstanding purchase orders',columns:['Order','Status'],rows:[],orderIds:[]}}
 };
 checkReportViews(example.empty);
 for (const width of [320,390,768,1440]) {
   const {page,ask,panel}=await presentationFixture(browser,{width,height:760});
   await ask(example.question,example.empty);
   const card=await page.waitForSelector(panel+' .assist-business-report',{visible:true});
   const state=await card.evaluate(el=>({text:el.innerText,overflow:el.scrollWidth-el.clientWidth,
     controls:el.querySelectorAll('a,button,input').length}));
   assert.ok(state.text.includes(example.empty.presentation.note));
   assert.match(state.text,/No rows to display\.|Open Purchase orders/);
   assert.ok(state.overflow<=1);
   assert.equal(state.controls,0);
   await capture(await page.$(panel),'EmptyOrders-'+width+'.png');
   await page.close();
 }
});

test('Assist distinguishes resource denial, changed pairing and a late error from a prior login',async t=>{
 const browser=await puppeteer.launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
 t.after(()=>browser.close());
 const {page,ask,panel}=await presentationFixture(browser);
 await ask('Original question',{answer:'Original report'});
 await page.evaluate(()=>{
   window.alerts=[];
   PosnicPro.alert=(_,text)=>window.alerts.push(text);
   const send=PosnicPro.request;
   PosnicPro.request=(o,ok,fail)=>{
     if(o.url!=='ask-posnic/ask'||!window.pendingCode)return send(o,ok,fail);
     const code=window.pendingCode;
     window.pendingCode=null;
     window.finishDenied=()=>fail({status:403,responseJSON:{code,message:'Report permission required.'}});
   };
 });
 async function begin(code){
   await page.evaluate(code=>{window.pendingCode=code;window.finishDenied=null;},code);
   await page.type(panel+' textarea','Restricted report');
   await page.keyboard.press('Enter');
   await page.waitForFunction(()=>!!window.finishDenied);
 }
 async function finish(){
   return page.evaluate(async()=>{
     window.finishDenied();
     await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
     const root=document.querySelector('#ai-assist-chat');
     return {hidden:root.hidden,text:root.querySelector('.assist-feed').textContent,alerts:window.alerts};
   });
 }
 await begin('REPORT_FORBIDDEN');
 const report=await finish();
 assert.equal(report.hidden,false);
 assert.match(report.text,/Original report/);
 assert.match(report.text,/Report permission required/);
 assert.deepEqual(report.alerts,[]);
 await begin('ASSIST_OPERATOR_INACTIVE');
 await page.evaluate(()=>$(document).trigger('posnic:till-locked'));
 await page.click('#ai-assist-launch');
 await ask('Current user',{answer:'Current report'});
 const stale=await finish();
 assert.equal(stale.hidden,false);
 assert.match(stale.text,/Current report/);
 assert.doesNotMatch(stale.text,/Original report/);
 assert.deepEqual(stale.alerts,[]);
 await begin('ASSIST_PAIRING_CHANGED');
 const changed=await finish();
 assert.equal(changed.hidden,true);
 assert.equal(changed.text,'');
 assert.equal(changed.alerts.length,1);
 assert.match(changed.alerts[0],/Reconnect/);
});

for(const width of [320,768,1440])test('chart safeguards and signed currency scales at '+width,async t=>{
 const browser=await puppeteer.launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
 t.after(()=>browser.close());
 const {page,ask}=await presentationFixture(browser,{width,height:850,hasTouch:width<1024});
 const scope={outlet:'North',timezone:'UTC',from:'2026-05-01T00:00Z',to:'2026-05-31T23:59Z'};
 const common={version:1,currency:'KWD',currencyDigits:3,currencyColumn:1,chartColumn:1,columns:['Category','Sales (KWD)']};
 const errors=[],checks=[];
 page.on('pageerror',e=>errors.push(e.message));
 const show=async (title,fields)=>{
   await ask(title,{answer:title,scope,presentation:{...common,title,...fields}});
   const report=(await page.$$('.assist-business-report')).at(-1);
   assert.equal(await report.$eval('h3',el=>el.textContent),title);
   return report;
 };
 const rows=[['Refunds',-1.125],['Zero',0],['Products',3.375]];
 const card=await show('Monthly categories',{rows});
 assert.match(await card.$eval('small',el=>el.textContent),/North.*May.*2026.*UTC/);
 await card.$eval('[data-display="chart"]',el=>el.click());
 const scale=await card.$$eval('.assist-bar-row',bars=>bars.map(b=>{
   const fill=b.querySelector('.assist-bar-track i');
   return [b.querySelector('b').textContent,fill.style.width,fill.style.marginInlineStart];
 }));
 assert.deepEqual(scale,[['-1.125','25%','0%'],['0.000','0%','25%'],['3.375','75%','25%']]);
 const bar=(await card.$$('.assist-bar-row'))[0];
 await bar.focus();
 assert.match(await card.$eval('.assist-bar-detail',el=>el.textContent),/Refunds.*KWD.*-1.125/);
 await capture(card,'Scale-'+width+'.png');
 await page.keyboard.press('Enter');
 assert.match(await card.$eval('tbody tr.assist-selected-row',el=>el.textContent),/Refunds.*-1.125/);
 for(const [title,fields,selector] of [
   ['Absent measure',{rows:[['Missing',null],['Zero',0]]},'[data-display="chart"]'],
   ['Unsafe measure',{rows:[['Unsafe',1e308],['Negative',-1e308]]},'[data-display="chart"]'],
   ['Bad scatter',{rows:[['2026-05-01',1,2],['2026-05-02',2,-1],['2026-05-03',3,2]],timeAxis:'day',scatterColumn:2,columns:['Date','Revenue','Transactions']},'[data-display="scatter"]'],
   ['Negative area',{rows:[['2026-05-01',1],['2026-05-02',-2]],timeAxis:'day'},'[data-display="area"]'],
   ['Incorrect closing',{rows,waterfall:{start:0,end:10,unit:'KWD'}},'[data-display="waterfall"]'],
   ['Ranking mismatch',{rows:[['A',6],['B',4]],ranking:{count:2,start:0,total:11}},'[data-display="pareto"]'],
   ['Negative distribution',{rows,distribution:true},'.assist-stack-list'],
   ['Inverted funnel',{layout:'funnel',rows:[['Sent',4],['Paid',8]]},'.assist-funnel'],
   ['Incomplete group',{rows:[['Shop',1,null]],columns:['Place','Before','After'],chartColumn:null,groupColumns:[1,2]},'[data-display="grouped"]'],
 ]){
   const item=await show(title,fields);
   if(selector.startsWith('.') && await item.$('[data-display="chart"]'))await item.$eval('[data-display="chart"]',el=>el.click());
   assert.equal(Boolean(await item.$(selector)),false,title);
   if(await item.$('[data-display="table"]'))await item.$eval('[data-display="table"]',el=>el.click());
   assert.ok(await item.$('table'),title);
   const result=await item.evaluate(el=>({title:el.querySelector('h3').innerText,overflow:el.scrollWidth-el.clientWidth,table:el.querySelector('tbody').innerText}));
   assert.ok(result.overflow<=1,title);
   checks.push(result);
 }
 assert.deepEqual(errors,[]);
 if(process.env.ASSIST_CAPTURE_DIR)require('node:fs').writeFileSync(path.join(process.env.ASSIST_CAPTURE_DIR,'Scale-'+width+'.json'),JSON.stringify({width,scope,rows,scale,checks,errors},null,2));
});

if(process.env.CAPABILITY_PROOF)test('operator task directory filters current permissions and pages without invoking an action',async t=>{
 const data=JSON.parse(require('node:fs').readFileSync(process.env.CAPABILITY_PROOF,'utf8'));
 const browser=await puppeteer.launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN});
 t.after(()=>browser.close());
 for(const width of [320,390,768,1440]){
   const {page,ask}=await presentationFixture(browser,{width,height:width===320?640:850,hasTouch:width<768});
   const errors=[];page.on('pageerror',e=>errors.push(e.message));
   for(const kind of ['directory','readonly']){
     await ask('What can you do? '+kind,data[kind]);
     const card=(await page.$$('.assist-task-directory')).at(-1);
     const filter=await card.$('input[type=search]');
     const rows=()=>card.$$eval('tbody tr',els=>els.map(e=>e.innerText));
     const start=await rows();
     assert.equal(start.length,5);
     const types=await card.$$('.assist-task-types button');
     if(kind==='directory'){
       assert.equal(types.length,3);
       await types[2].click();
       assert.ok((await rows()).every(x=>x.startsWith('Report')));
       await types[1].click();
       assert.ok((await rows()).every(x=>!x.startsWith('Report')));
       await types[0].click();
       assert.deepEqual(await rows(),start);
     }else assert.equal(types.length,0);
     const next=await card.$('button::-p-text(Next)');
     await next.focus();
     await page.keyboard.press('Enter');
     assert.notDeepEqual(await rows(),start);
     await filter.focus();
     await page.keyboard.type('cash sale');
     const found=await rows();
     if(kind==='directory')assert.ok(found.some(x=>x.includes('Create a cash sale')));
     else assert.equal(found.length,0);
     await page.keyboard.press('Escape');
     assert.deepEqual(await rows(),start);
     await filter.focus();
     await page.keyboard.type('recorded sales');
     assert.ok((await rows()).some(x=>x.includes('Total recorded sales')));
     await page.keyboard.press('Escape');
     assert.ok(await card.evaluate(el=>[el,el.querySelector('.assist-data-pane')].every(e=>e.scrollWidth<=e.clientWidth+1)));
     await capture(card,'Tasks-'+width+'-'+kind+'.png');
   }
   assert.deepEqual(errors,[]);
   assert.equal(await page.evaluate(()=>window.prompts.length),2);
   await page.close();
 }
});

test('split tender replaces stale reviews, reconciles at submit and returns focus',async t=>{
 const browser=await puppeteer.launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
 t.after(()=>browser.close());
 const results=[];
 for(const [width,height,zoom] of [[320,640,1],[390,844,1],[768,960,2],[1440,900,1]]){
  const {page,ask,form,panel}=await presentationFixture(browser,{width,height,hasTouch:width<1024});
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  await page.click('[data-do=expand]');
  if(zoom!==1)await page.evaluate(scale=>document.documentElement.style.zoom=scale,zoom);
  const split={methods:['Cash','Card','Upi'],review:'abcdefabcdefabcdefabcdef:0',total:301.5,currency:'INR',digits:2};
  await ask('Divide payment',{split_amounts:split});
  await ask('Use a revised bill',{split_amounts:{...split,review:split.review.slice(0,-1)+'1'}});
  assert.equal((await page.$$(form)).length,1,'Only the latest review can take payment');
  const fields=await page.$$(form+' input');
  assert.equal(await fields[0].evaluate(e=>document.activeElement===e),true);
  await page.keyboard.type('101.49');await page.keyboard.press('Tab');await page.keyboard.type('200');
  const fill=form+' [data-allocate]';
  assert.match(await page.$eval(fill,e=>e.innerText),/0.01.*UPI/);
  await page.keyboard.press('Tab');await page.keyboard.press('Tab');
  assert.ok(await page.$eval(fill,e=>e===document.activeElement));
  await page.keyboard.press('Enter');
  assert.ok(await fields[2].evaluate(e=>e===document.activeElement && e.value==='0.01'));
  const name=await page.accessibility.snapshot({root:fields[2],interestingOnly:false});
  assert.equal(name.name,'UPI');assert.equal(name.description,'Remaining INR 0.00');
  const submit=form+' button[type=submit]';
  await page.keyboard.press('Tab');
  assert.ok(await page.$eval(submit,e=>e===document.activeElement));
  const bounds=await page.$eval(form,e=>{
   const b=e.getBoundingClientRect(),a=document.activeElement.getBoundingClientRect();
   return {width:e.clientWidth,scroll:e.scrollWidth,left:b.left,right:b.right,
    visible:document.elementFromPoint(a.x+a.width/2,a.y+a.height/2)===document.activeElement};
  });
  assert.ok(bounds.width>=bounds.scroll-1 && bounds.left>=-1 && bounds.right<=width+1 && bounds.visible,JSON.stringify(bounds));
  if(process.env.ASSIST_AXE_PATH){
   await page.addScriptTag({path:process.env.ASSIST_AXE_PATH});
   const findings=await page.$eval(form,async e=>(await axe.run(e,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}})).violations.map(v=>[v.id,v.nodes.map(n=>n.target)]));
   assert.deepEqual(findings,[]);
  }
  if(process.env.ASSIST_SPLIT_DIR)await page.screenshot({path:path.join(process.env.ASSIST_SPLIT_DIR,'SplitCheck-'+width+'.png')});
  await fields[2].evaluate(e=>e.value='0.02');
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(()=>window.prompts.length),2);
  assert.match(await page.$eval(form,e=>e.innerText),/Over by INR 0.01/);
  await fields[2].evaluate(e=>{e.value='0.01';e.dispatchEvent(new Event('input',{bubbles:true}));});
  await page.evaluate(()=>window.reply={answer:'Review this allocation.'});
  await page.focus(submit);
  await page.keyboard.press('Enter');
  await page.waitForFunction(()=>window.prompts.length===3);
  const sent=await page.evaluate(()=>window.prompts.at(-1));
  assert.equal(sent.question,'Split 101.49 Cash and 200.00 Card and 0.01 Upi');
  assert.equal(sent.cart_review,'abcdefabcdefabcdefabcdef:1');
  assert.ok(await page.$eval(panel+' textarea',e=>document.activeElement===e));
  for(const [index,total] of [0.02,42.505,1e18].entries()){
   await ask('Invalid bill '+index,{split_amounts:{...split,total}});
   assert.equal((await page.$$(form)).length,0);
  }
  const receipt={lines:[{item_name:'Tea',qty:1,unit_price:10}],currency:'INR',tax:0,total:10,currencyDigits:2};
  for(const [i,allocation] of [null,{},[5,5],{Cash:10},{Cash:9,Card:0.99},{Cash:9.001,Card:0.999},
    {Cash:9,Card:1.01},{Cash:5,cash:5},{Cash:-1,Card:11},{Cash:10,Card:0}].entries()){
   await ask('Invalid allocation '+i,{cash_review:'abcdefabcdefabcdefabcdef',receipt_summary:{...receipt,allocation}});
   assert.equal((await page.$$('.assist-cash-choices')).length,0);
  }
  await ask('Split again',{split_amounts:split});
  await ask('New receipt',{cash_review:'abcdefabcdefabcdefabcdef',receipt_summary:{lines:[{item_name:'Tea',qty:1,unit_price:10}],currency:'INR',tax:0,total:10,currencyDigits:2}});
  assert.equal((await page.$$(form)).length,0);
  assert.deepEqual(errors,[]);
  results.push({width,height,zoom,bounds,name:name.name,description:name.description,question:sent.question,review:sent.cart_review,axe:await page.evaluate(()=>window.axe?.version)});
  await page.close();
 }
 if(process.env.ASSIST_SPLIT_DIR)require('node:fs').writeFileSync(path.join(process.env.ASSIST_SPLIT_DIR,'SplitCheck.json'),JSON.stringify(results,null,2));
});

const calendarSales=require('../../src/services/ai-assist-monthly-sales');
function calendarSample(axis) {
 const week=axis==='week', zone=week?'America/New_York':'Asia/Kolkata';
 const range=week?{start_date:'2026-03-02T05:00:00.000Z',end_date:'2026-03-23T03:59:59.999Z'}:
    {start_date:'2025-12-31T18:30:00.000Z',end_date:'2026-04-10T07:00:00.000Z'};
 range.label=week?'March weeks':'January to April';
 const row={amount:12.45,transactions:1,currency:'INR',digits:2};
 const input=[{...row,label:week?'2026-03-02':'2026-01'},{...row,label:week?'2026-03-16':'2026-03'}];
 if(!week)input.push({...row,label:'2026-04',amount:50});
 const reply={intent:axis+'ly_sales',scope:{branch_id:'test-outlet',timezone:zone,from:range.start_date,to:range.end_date},
    ...calendarSales.answer(input,range,zone,axis)};
 return {input,range,zone,reply};
}
test('calendar reconciliation rejects corrupt aggregates and preserves genuine zeros',()=>{
 const {input,range,zone}=calendarSample('month');
 const answer=rows=>calendarSales.answer(rows,range,zone);
 for(const edit of [{amount:null},{amount:-1},{amount:1.567},{amount:NaN},{transactions:0},{digits:5},
    {transactions:Number.MAX_SAFE_INTEGER},{label:'2025-12'},{label:'2026-03'},{currency:null}])
    assert.throws(()=>answer([{...input[0],...edit},...input.slice(1)]),{statusCode:409});
 assert.deepEqual(answer([]).presentations,[]);
 assert.deepEqual(answer([{...input[0],amount:0}]).presentation.rows.slice(0,2),[['2026-01',0,1,'Full'],['2026-02',0,0,'Full']]);
});
test('calendar reconciliation across DST, partial months, keyboard and CSV',async t=>{
 const browser=await puppeteer.launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
 t.after(()=>browser.close());
 const folder=process.env.ASSIST_CALENDAR_DIR;
 const runs=[];
 for(const width of [320,390,768,1440]){
  const {page,ask,panel}=await presentationFixture(browser,{width,height:960,hasTouch:width<1024});
  await retainReportExchanges(page);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.click('[data-do=expand]');
  await page.evaluate(()=>{
   window.exports=[];
   URL.createObjectURL=b=>{window.exports.push(b);return 'blob:fixture'};
   HTMLAnchorElement.prototype.click=()=>{};
  });
  const cards=()=>page.$$eval('.assist-business-report',els=>els.length);
  const downloads=()=>page.$$eval('#ai-assist-chat button',els=>els.filter(e=>e.textContent.includes('Download full CSV')).length);
  for(const axis of ['month','week']){
   const {reply}=calendarSample(axis);
   const before=await cards(),prior=await downloads();
   await ask('Sales by '+axis,reply);
   assert.equal(await cards(),before+1,axis);
   assert.equal(await downloads(),prior+1);
   const card=(await page.$$('.assist-business-report')).at(-1);
   assert.ok(await card.evaluate(e=>e.scrollWidth<=e.clientWidth+1));
   const slider=await card.$('.assist-trend-nav button');
   assert.ok(slider,axis);
   await slider.focus();await page.keyboard.press('Home');await page.keyboard.press('ArrowRight');
   const selection=await card.$eval('.assist-trend-nav [role=status]',e=>e.innerText);
   assert.ok(selection.includes(reply.presentation.rows[1][0]),selection);
   if(folder)await page.screenshot({path:path.join(folder,'Calendar-'+width+'-'+axis+'.png')});
   await page.$eval(panel,e=>[...e.querySelectorAll('button')].filter(b=>b.textContent==='Download full CSV').at(-1).click());
   await page.waitForFunction(n=>window.exports.length>n,{},before);
   const csv=await page.evaluate(()=>window.exports.at(-1).text());
   for(const [label,value,count,status] of reply.presentation.rows)
    assert.ok(csv.replaceAll('"','').includes(['INR',label,value.toFixed(2),count,status].join(',')),csv);
   const bad={
    duplicate:v=>v.rows[0][0]=v.rows[1][0],omitted:v=>v.rows.splice(1,1),negative:v=>v.rows[0][1]=-1,
    missing:v=>v.rows[0][1]=null,precision:v=>v.rows[0][1]=12.451,orphan:v=>v.rows[1][1]=1,
    coverage:v=>v.rows[1][3]='Partial',peak:v=>v.stats[2][1]=v.rows[0][0],total:v=>v.stats[0][1]='0.00',
    bills:v=>v.stats[1][1]++,shift:(v,r)=>r.scope.timezone='UTC',mixed:(v,r)=>{r.presentations=[v,v];delete r.presentation}
   };
   for(const [name,edit] of Object.entries(bad)){
    const invalid=structuredClone(reply);
    edit(invalid.presentation,invalid);
    await ask(axis+' '+name,invalid);
    assert.equal(await cards(),before+1,name);
    assert.equal(await downloads(),prior+1,name);
   }
   const blocked=await page.evaluate(()=>document.body.innerText.split('Sales trend unavailable').length-1);
   assert.equal(blocked,(before+1)*Object.keys(bad).length);
   runs.push({width,axis,reply,selection,csv,rejected:Object.keys(bad)});
  }
  assert.deepEqual(errors,[]);
  if(folder)await page.screenshot({path:path.join(folder,'Calendar-'+width+'-blocked.png')});
  await page.close();
 }
 if(folder)require('node:fs').writeFileSync(path.join(folder,'RollCharts.json'),JSON.stringify(runs,null,2));
});

for(const width of [320,768,1440])test('chart selections resolve exact source rows at '+width,async t=>{
 const browser=await puppeteer.launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
 t.after(()=>browser.close());
 const {page,ask}=await presentationFixture(browser,{width,height:width===320?568:900,hasTouch:width<1024});
 const errors=[],records=[];
 if(process.env.ASSIST_AXE_PATH)await page.addScriptTag({path:process.env.ASSIST_AXE_PATH});
 async function audit(card){
  if(!process.env.ASSIST_AXE_PATH)return;
  const result=await card.evaluate(async node=>{
   const report=await axe.run(node,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}});
   return {version:axe.version,checks:report.passes.length,violations:report.violations.map(v=>[v.id,v.nodes.map(n=>n.target)])};
  });
  assert.deepEqual(result.violations,[]);
  return result;
 }
 page.on('pageerror',err=>errors.push(err.message));
 const common={version:1,currency:'INR',currencyDigits:2,chartColumn:1,columns:['Category','Sales']};
 const shares={...common,columns:['Method','Sales (INR)','Share (%)'],rows:[['Cash',60,60],['Card',40,40]],chartColumn:2,composition:true};
 const bridge={...common,rows:[['Revenue',100],['Cost',-20],['Cost',-10]],waterfall:{start:10,end:80,unit:'INR'}};
 const ranks={...common,rows:Array.from({length:12},(_,i)=>['Group '+(i+1),12-i]),ranking:{count:12,start:0,total:78}};
 const cases=[
  ['Donut',shares,'chart','.assist-share-keys button',1,1],
  ['Pie',shares,'pie','.assist-share-keys button',1,1],
  ['Comparison',{...common,chartColumn:null,groupColumns:[1,2],columns:['Branch','Past','Current'],rows:[['Shop',12,20],['Shop',-8,0]]},'grouped','.assist-grouped button',1,1],
  ['Conversion',{...common,layout:'funnel',columns:['Stage','Count'],rows:[['Quoted',10],['Approved',6],['Paid',0]]},'chart','.assist-funnel button',2,2],
  ['Stock',{...common,columns:['Age','Value'],distribution:true,rows:[['0-30 days',75],['Unknown',25]]},'chart','.assist-stack-list button',1,1],
  ['Profit',bridge,'waterfall','.assist-waterfall button',3,2],
  ['Opening',bridge,'waterfall','.assist-waterfall button',0,null],
  ['Closing',bridge,'waterfall','.assist-waterfall button',4,null],
  ['Rank',ranks,'pareto','.assist-pareto button',4,4],
  ['Remainder',ranks,'pareto','.assist-pareto button',10,null],
  ['Pages',{...ranks,ranking:null,paginate:true},'chart','.assist-bar-row',11,11]
 ];
 for(const [title,source,mode,selector,n,index] of cases){
  const view={...source,title};
  await ask(title,{answer:title,presentation:view});
  const card=(await page.$$('.assist-business-report')).at(-1);
  const toggle=which=>card.$eval('[data-display="'+which+'"]',b=>b.click());
  await toggle(mode);
  if(width<1024 && source===shares){
   const wheel=await card.$('.assist-donut,.assist-pie');
   const selected=()=>card.$eval('.assist-share-keys [aria-pressed="true"] span',el=>el.firstChild.textContent);
   async function point(side){
    await wheel.evaluate(el=>{
     el.scrollIntoView({block:'center',behavior:'instant'});
     return new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
    });
    const box=await wheel.boundingBox();
    return [box.x+box.width*side,box.y+box.height/2];
   }
   assert.equal(await selected(),'Cash');
   const [x,y]=await point(.1);
   await page.touchscreen.touchStart(x,y);
   try{
    await page.touchscreen.touchMove(x,y-42);
    // Hold the finger briefly so releasing it does not start a kinetic fling.
    await new Promise(done=>setTimeout(done,150));
   }finally{await page.touchscreen.touchEnd();}
   assert.equal(await selected(),'Cash',title+' scroll changed payment selection');
   await page.touchscreen.tap(...await point(.1));
   assert.equal(await selected(),'Card',title+' tap did not inspect payment');
   await page.touchscreen.tap(...await point(.9));
   assert.equal(await selected(),'Cash');
  }
  const option=(await card.$$(selector))[n];
  assert.ok(option,title);
  await option.evaluate(b=>b.scrollIntoView({block:'center'}));
  if(title==='Pages'||width===768)await option.focus();
  else if(width===320)await option.tap();
  else await option.click();
  const chartAudit=await audit(card);
  if(process.env.ASSIST_CAPTURE_DIR)await page.screenshot({path:path.join(process.env.ASSIST_CAPTURE_DIR,'Drill-'+width+'-'+title+'-chart.png')});
  const table=await card.$('[data-display="table"]');
  await table.focus();
  await page.keyboard.press('Enter');
  const result=await card.$$eval('tbody tr.assist-selected-row',rows=>rows.map(row=>({
    cells:Array.from(row.cells,c=>c.textContent),focus:document.activeElement===row,
    visible:row.contains(document.elementFromPoint(row.getBoundingClientRect().left+10,row.getBoundingClientRect().top+8))})));
  if(index===null)assert.deepEqual(result,[],title);
  else{
   assert.equal(result.length,1,title);
   assert.equal(result[0].focus,true,title);
   assert.equal(result[0].visible,true,title);
   assert.equal(result[0].cells[0],view.rows[index][0]);
   assert.equal(parseFloat(result[0].cells[1].replace(/[^0-9.-]/g,'')),view.rows[index][1]);
  }
  records.push({title,mode,n,index,view,result,chartAudit,tableAudit:await audit(card)});
  if(process.env.ASSIST_CAPTURE_DIR)await page.screenshot({path:path.join(process.env.ASSIST_CAPTURE_DIR,'Drill-'+width+'-'+title+'.png')});
 }
 assert.deepEqual(errors,[]);
 if(process.env.ASSIST_CAPTURE_DIR)require('node:fs').writeFileSync(path.join(process.env.ASSIST_CAPTURE_DIR,'Drill-'+width+'.json'),JSON.stringify(records,null,2));
});

test('inventory ageing checks cost bands before displaying figures or exporting',async()=>{
 const browser=await puppeteer.launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
 const fs=require('node:fs');
 const source=process.env.ASSIST_BAND_SOURCE?JSON.parse(fs.readFileSync(process.env.ASSIST_BAND_SOURCE)).result:
  {intent:'stock_ageing',answer:'Estimated stock age',scope:{outlet:'Test outlet'},presentation:{version:1,title:'Inventory ageing · FIFO estimate',currency:'INR',currencyDigits:2,currencyColumn:1,chartColumn:1,distribution:true,
 columns:['Age','Cost (INR)','Products'],
 rows:[['0-30 days',40,1],['31-60 days',5.17,2],['61-90 days',5.17,2],['91-180 days',5.16,2],['181+ days',40,1],['Unknown age',30,3]],
 stats:[['Included value','INR 125.50'],['Products',5],['Over 180 days','INR 40.00'],['Unknown age','INR 30.00']]}};
 source.scope.branch_id='test-outlet';
 const records=[];
 try{
  const {page,ask,panel}=await presentationFixture(browser,{width:390,height:850});
  await page.evaluate(()=>{
   document.body.style.cssText='font:15px system-ui';
   window.exports=[];
   URL.createObjectURL=b=>{window.exports.push(b);return 'blob:fixture'};
   HTMLAnchorElement.prototype.click=()=>{};
  });
  const count=()=>page.$$eval('#ai-assist-chat button',nodes=>nodes.filter(n=>n.innerText==='Download full CSV').length);
  const shot=async name=>{if(process.env.ASSIST_BAND_DIR)await (await page.$(panel)).screenshot({path:path.join(process.env.ASSIST_BAND_DIR,'Band-'+name+'.png')});};
  const failures={
   rounding:v=>v.rows[2][1]=5.171, total:v=>v.rows[1][1]=5.18,missing:v=>v.rows.pop(),
   negative:v=>v.rows[3][1]=-5.16,duplicate:v=>v.rows[4][0]='Unknown age',
   products:v=>v.stats[1][1]=99,unknown:v=>v.stats[3][1]='INR 0.00',fraction:v=>v.rows[4][2]=0.5,
   currency:v=>v.currency='USD',empty:v=>v.rows[2][2]=0,precision:v=>v.currencyDigits=5
  };
  const threshold=(v,first,second,summary=second)=>{
   v.rows=[[first,42.33,2],[second,41.17,2],['Unknown age',10,1]];
   v.stats=[['Included value','INR 93.50'],['Products',3],[summary,'INR 41.17'],['Unknown age','INR 10.00']];
  };
  Object.assign(failures,{
   overlap:v=>threshold(v,'Up to 90 days','At least 90 days'),
   gap:v=>threshold(v,'Under 90 days','Over 90 days'),
   mismatch:v=>threshold(v,'Up to 90 days','Over 91 days'),
   summary:v=>threshold(v,'Under 90 days','At least 90 days','Over 90 days'),
   zeroDays:v=>threshold(v,'Up to 0 days','Over 0 days'),
   cutoffTotal:v=>{threshold(v,'Up to 90 days','Over 90 days');v.rows[0][1]=42.34;},
  });
  for(const [name,mutate] of Object.entries(failures)){
   const reply=structuredClone(source);
   mutate(reply.presentation);
   await ask('Ageing check '+name,reply);
   const errors=await page.$eval(panel,n=>n.innerText.match(/Inventory ageing unavailable/g)?.length);
   assert.equal(errors,records.length+1,name);
   assert.equal(await count(),0);
   assert.equal(await page.$('.assist-business-report'),null);
   records.push({name,input:reply.presentation,errors});
   if(name==='total')await shot('refused');
  }
  await ask('Show inventory ageing by stock value',source);
  assert.equal(await count(),1);
  const card='.assist-business-report';
  const buttons=card+' .assist-stack-list button';
  assert.equal(await page.$$eval(buttons,b=>b.length),6);
  await page.$eval(card+' .assist-open-report',b=>b.click());
  const dialog=await page.waitForSelector('dialog.assist-report-workspace[open]',{visible:true});
  const layout=await dialog.$$eval('.assist-stack-list button',nodes=>nodes.map(b=>({height:b.offsetHeight,overflow:b.scrollWidth-b.clientWidth})));
  assert.equal(layout.length,6);
  assert.ok(layout.every(b=>b.height>=44 && b.overflow<=1));
  if(process.env.ASSIST_BAND_DIR)await captureBand();
  async function captureBand(){
   await dialog.screenshot({path:path.join(process.env.ASSIST_BAND_DIR,'Band-overview.png')});
  }
  await dialog.$eval('.assist-report-back',b=>b.click());
  await page.waitForSelector('dialog.assist-report-workspace[open]',{hidden:true});
  await page.$eval(buttons,b=>b.focus());
  await page.keyboard.press('End');
  await shot('chart');
  await page.click(card+' [data-display=table]');
  const selected=await page.$eval('.assist-selected-row',r=>Array.from(r.cells,c=>c.textContent));
  assert.equal(selected[0],'Unknown age');
  await shot('table');
  const exportAge=async access=>page.$eval(panel,(n,data)=>{
    window.ageAccess=data;
    [...n.querySelectorAll('button')].find(b=>b.textContent==='Download full CSV').click();
  },access);
  const granted={branch_id:'test-outlet',accessRevision:'a'.repeat(64)};
  for(const invalid of [{},{...granted,branch_id:'other'},{...granted,accessRevision:'b'.repeat(64)}]){
    await exportAge(invalid);
    await page.waitForSelector('.assist-record-actions [data-error=true]');
    assert.equal(await page.evaluate(()=>window.exports.length),0);
  }
  await exportAge(granted);
  await page.waitForFunction(()=>window.exports.length===1);
  const csv=await page.evaluate(()=>window.exports[0].text());
  const lines=csv.trim().replaceAll('"','').split(/\r?\n/);
  assert.deepEqual(lines,[source.presentation.columns.join(','),...source.presentation.rows.map(([a,v,n])=>[a,v.toFixed(2),n].join(','))]);
  const zero=structuredClone(source);
  zero.answer='Zero cost';zero.presentation.chartColumn=null;
  for(const row of zero.presentation.rows)row[1]=0;
  for(const i of [0,2,3])zero.presentation.stats[i][1]='INR 0.00';
  await ask('Show zero cost inventory',zero);
  const last=(await page.$$(card)).at(-1);
  assert.equal(await last.$$eval('tbody tr',rs=>rs.length),6);
  assert.equal(await last.$('.assist-stack'),null);
  const small=structuredClone(source);
  small.answer='Concentrated stock';
  small.presentation.rows.forEach((r,i)=>r[1]=i===0?999.99:i===5?0.01:0);
  small.presentation.stats[0][1]='INR 1000.00';
  small.presentation.stats[2][1]='INR 0.00';
  small.presentation.stats[3][1]='INR 0.01';
  await ask('Inventory with a small remainder',small);
  const labels=await (await page.$$(card)).at(-1).$$eval('.assist-stack-list small',ns=>ns.map(n=>n.innerText));
  assert.equal(labels[0],'>99.9%');assert.equal(labels[5],'<0.1%');
  if(process.env.ASSIST_BAND_DIR)fs.writeFileSync(path.join(process.env.ASSIST_BAND_DIR,'Band-results.json'),JSON.stringify({records,selected,csv,labels,layout},null,2));
 }finally{await browser.close();}
});

test('metric inspection keeps the table page, selected source and keyboard focus together',async()=>{
 const browser=await puppeteer.launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
 try{
  for(const width of [320,768,1440]){
   const {page,ask}=await presentationFixture(browser,{width,height:width===320?640:850});
   const rows=Array.from({length:24},(_,i)=>[String(i).padStart(2,'0')+':00',i===0?-10:i===1?0:25,i+1]);
   const view={version:1,title:'Hourly results',columns:['Hour','Revenue','Bills'],chartColumn:1,
     stats:[['Revenue','540.00'],['Bills',300]],timeAxis:'hour',currencyDigits:2,rows,paginate:true};
   await ask('Hourly revenue and bills',{answer:'Hourly results',presentation:view});
   const card=await page.waitForSelector('.assist-business-report');
   const tab=async name=>card.$eval('[data-display="'+name+'"]',b=>b.click());
   await tab('table');
   const sliders=await card.$$('.assist-spark input');
   assert.equal(sliders.length,2);
   const samples=[];
   for(const [slider,key,i] of [[0,'Home',0],[0,'ArrowRight',1],[1,'End',23],[1,'ArrowLeft',22]]){
    await sliders[slider].focus();
    await page.keyboard.press(key);
    const snap=await card.evaluate(root=>({
      focus:[...root.querySelectorAll('.assist-spark input')].indexOf(document.activeElement),
      values:[...root.querySelectorAll('.assist-spark input')].map(e=>e.getAttribute('aria-valuetext')),
      selected:[...root.querySelectorAll('tbody tr.assist-selected-row')].map(r=>[...r.cells].map(c=>c.textContent)),
      first:root.querySelector('tbody tr td').textContent
    }));
    assert.deepEqual(snap.selected,[rows[i].map(String)]);
    assert.equal(snap.focus,slider);
    assert.deepEqual(snap.values,[rows[i][0]+' · '+rows[i][1].toFixed(2),rows[i][0]+' · '+rows[i][2]]);
    assert.equal(snap.first,rows[Math.floor(i/10)*10][0]);
    samples.push({slider,key,i,...snap});
   }
   await capture(await page.$('#ai-assist-chat'),'Metric-'+width+'.png');
   await tab('chart');
   const status=await card.$eval('.assist-trend-nav [role=status]',e=>e.innerText);
   assert.ok(status.includes('22:00'));
   await card.$eval('.assist-metric-row',el=>el.focus());
   await page.keyboard.press('Enter');
   const target=await card.$eval('tr.assist-selected-row',row=>({
     focus:document.activeElement===row,current:row.getAttribute('aria-current'),values:[...row.cells].map(c=>c.textContent)
   }));
   assert.deepEqual(target,{focus:true,current:'true',values:rows[22].map(String)});
   await capture(await page.$('#ai-assist-chat'),'Metric-row-'+width+'.png');
   if(process.env.ASSIST_CAPTURE_DIR)require('node:fs').writeFileSync(path.join(process.env.ASSIST_CAPTURE_DIR,'Metric-'+width+'.json'),JSON.stringify({width,view,samples,status,target},null,2));
   await page.close();
  }
 }finally{await browser.close();}
});

test('scatter picker separates overlapping observations across dates, values and table pages',async t=>{
 const browser=await puppeteer.launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
 t.after(()=>browser.close());
 for(const width of [320,390,768,1440]){
  const {page,ask}=await presentationFixture(browser,{width,height:width===320?640:850,hasTouch:true});
  const rows=Array.from({length:21},(_,i)=>['2026-04-'+String(i+1).padStart(2,'0'),i*10,i+1]);
  for(const i of [0,9,20])rows[i].splice(1,2,75,4);
  for(const i of [3,14])rows[i].splice(1,2,75,6);
  rows[5].splice(1,2,85,4);
  await ask('Compare revenue and bill counts',{answer:'Daily revenue',presentation:{
   version:1,title:'April sales',columns:['Date','Revenue (INR)','Bills'],currency:'INR',currencyColumn:1,currencyDigits:2,
   timeAxis:'day',chartColumn:1,scatterColumn:2,rows,paginate:true}});
  const report=await page.$('.assist-business-report');
  const tab=mode=>report.$eval('[data-display="'+mode+'"]',b=>b.click());
  await tab('scatter');
  const picker=await report.$('.assist-overlap select');
  assert.ok(picker,'A direct period selector is required for coincident points');
  const groups=await picker.evaluate(el=>Array.from(el.querySelectorAll('optgroup'),g=>({
    label:g.label,dates:Array.from(g.children,o=>o.textContent)
  })));
  assert.deepEqual(groups.map(g=>g.dates),[[0,9,20],[3,14]].map(group=>group.map(i=>rows[i][0])));
  assert.match(groups[0].label,/75\.00.*4/);
  assert.match(groups[1].label,/75\.00.*6/);
  await picker.focus();
  await page.keyboard.press('End');
  assert.equal(await picker.evaluate(el=>el.value),'14');
  await (await report.$('[aria-label="Next data point"]')).tap();
  assert.equal(await picker.evaluate(el=>el.value),'');
  await (await report.$('[aria-label="Previous data point"]')).tap();
  assert.equal(await picker.evaluate(el=>el.value),'14');
  await picker.select('20');
  const readout=await report.$eval('.assist-trend-nav [role=status]',el=>el.innerText);
  assert.match(readout,/2026-04-21.*75\.00.*Bills.*4/s);
  assert.ok(await report.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await picker.evaluate(el=>el.scrollIntoView({block:'center'}));
  await capture(await page.$('#ai-assist-chat'),'Overlap-'+width+'.png');
  let audit;
  if(process.env.ASSIST_AXE_PATH){
   await page.addScriptTag({path:process.env.ASSIST_AXE_PATH});
   audit=await report.evaluate(async el=>{
    const scan=await axe.run(el,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}});
    return {version:scan.testEngine.version,passed:scan.passes.length,review:scan.incomplete.map(v=>({rule:v.id,targets:v.nodes.map(n=>n.target)})),violations:scan.violations.map(v=>v.id)};
   });
   assert.deepEqual(audit.violations,[]);
  }
  await (await report.$('[data-display=table]')).tap();
  await report.waitForSelector('tr[aria-current=true]');
  const selected=await report.$eval('tr[aria-current=true]',tr=>Array.from(tr.cells,c=>c.textContent));
  assert.deepEqual(selected,[rows[20][0],'75.00','4']);
  await capture(await page.$('#ai-assist-chat'),'Overlap-'+width+'-table.png');
  await tab('scatter');
  assert.equal(await report.$eval('.assist-overlap select',el=>el.value),'20');
  await report.$eval('.assist-trend-nav button',el=>el.click());
  assert.equal(await report.$eval('.assist-overlap select',el=>el.value),'');
  await tab('chart');
  assert.equal(await report.$('.assist-overlap'),null);
  if(process.env.ASSIST_CAPTURE_DIR)require('node:fs').writeFileSync(path.join(process.env.ASSIST_CAPTURE_DIR,'Overlap-'+width+'.json'),JSON.stringify({width,rows,groups,readout,selected,audit},null,2));
  await page.close();
 }
});

test('chart to table keeps the inspected period across pages, tied points and gaps',async()=>{
 const browser=await puppeteer.launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
 try{
  for(const width of [320,390,768,1440]){
   const {page,ask}=await presentationFixture(browser,{width,height:width===320?568:850});
   const rows=Array.from({length:18},(_,i)=>['2026-03-'+String(i+(i<9?1:2)).padStart(2,'0'),i===12?110:i*10,i===12?12:i+1]);
   const view={version:1,title:'Daily revenue',columns:['Date','Revenue','Bills'],timeAxis:'day',chartColumn:1,scatterColumn:2,rows,paginate:true};
   await ask('Daily revenue',{answer:'Revenue',presentation:view});
   const report=(await page.$$('.assist-business-report')).at(-1);
   const tab=async name=>{await report.$eval('[data-display="'+name+'"]',el=>el.focus());await page.keyboard.press('Enter');};
   const samples=[];
   for(const [mode,position] of [['chart',11],['area',0],['scatter',12]]){
    await tab(mode);
    if(mode==='scatter')assert.match(await report.evaluate(r=>r.innerText),/points overlap/);
    await report.$eval('.assist-trend-nav button',el=>el.focus());
    await page.keyboard.press('Home');
    for(let i=0;i<position;i++)await page.keyboard.press('ArrowRight');
    const text=await report.$eval('.assist-trend-nav [role=status]',el=>el.innerText);
    assert.ok(text.includes(rows[position][0]),text);
    await tab('table');
    const selected=await report.evaluate(root=>{
      const row=root.querySelector('.assist-selected-row');
      if(!row)return null;
      const box=row.getBoundingClientRect();
      return {values:Array.from(row.cells,c=>c.textContent),focused:document.activeElement===row,
        visible:box.top>=0 && box.bottom<=innerHeight && box.left>=0 && box.right<=innerWidth};
    });
    assert.ok(selected,'Missing selected row for '+mode);
    assert.deepEqual(selected.values,rows[position].map(String));
    assert.ok(selected.focused && selected.visible,JSON.stringify(selected));
    samples.push({mode,position,text,selected});
    await capture(await page.$('#ai-assist-chat'),'Period-'+width+'-'+mode+'.png');
   }
   await tab('chart');
   await report.$eval('.assist-trend svg',el=>{
    const p=new DOMPoint(160,60).matrixTransform(el.getScreenCTM());
    el.dispatchEvent(new MouseEvent('click',{clientX:p.x,clientY:p.y,bubbles:true}));
   });
   const gap=await report.$eval('.assist-trend-nav [role=status]',el=>el.innerText);
   assert.match(gap,/2026-03-10.*No recorded data/s);
   await tab('table');
   assert.equal(await report.$('.assist-selected-row'),null);
   await report.$eval('.assist-open-report',b=>b.click());
   const dialog=await page.waitForSelector('dialog.assist-report-workspace[open]',{visible:true});
   await dialog.$eval('[data-display=chart]',b=>b.click());
   await dialog.$eval('.assist-trend-nav button',el=>el.focus());
   await page.keyboard.press('End');
   await dialog.$eval('[data-display=table]',b=>b.click());
   await page.waitForFunction(()=>{
    const n=document.querySelector('dialog[open] .assist-selected-row');
    if(!n || document.activeElement!==n)return false;
    const r=n.getBoundingClientRect();
    return [r.top+3,r.bottom-3].every(y=>n.contains(document.elementFromPoint(r.left+r.width/2,y)));
   });
   const focused=await dialog.$eval('.assist-selected-row',r=>Array.from(r.cells,c=>c.textContent));
   assert.deepEqual(focused,rows.at(-1).map(String));
   samples.push({mode:'expanded',position:17,selected:{values:focused,focused:true,visible:true}});
   await capture(dialog,'Period-'+width+'-expanded.png');
   if(process.env.ASSIST_CAPTURE_DIR)require('node:fs').writeFileSync(path.join(process.env.ASSIST_CAPTURE_DIR,'Period-'+width+'.json'),JSON.stringify({width,rows,samples,gap},null,2));
   await page.close();
  }
 }finally{await browser.close();}
});

test('profit checks reject matching errors in both periods and missing source amounts',()=>{
 const {explain}=require(path.join(root,'api/src/services/ai-assist-profit-drivers'));
 const prior={currency:{currencyDigits:2,currencyCode:'INR'},revenue:70,cogs:50,expenses:5,pl_includes_cashbook:true,net_profit:15,gross_profit:20,bills:1};
 const current={...prior,revenue:60,expenses:20,net_profit:-10,gross_profit:10};
 assert.equal(explain(prior,current,false).presentations[1].rows.at(-1)[3],-25);
 for(const gross of [false,true]){
  const field=gross?'gross_profit':'net_profit';
  const shifted=p=>({...p,[field]:p[field]+1});
  assert.throws(()=>explain(shifted(prior),shifted(current),gross),{statusCode:409});
  for(const revenue of [undefined,null,70.001,Infinity])
   assert.throws(()=>explain({...prior,revenue},current,gross),{statusCode:409});
 }
});

if(process.env.PROFIT_MATRIX)for(const width of [320,390,768,1440])test('profit chart and export reconcile both periods at '+width,async()=>{
 const fs=require('node:fs');
 const data=JSON.parse(fs.readFileSync(process.env.PROFIT_MATRIX,'utf8'));
 const browser=await puppeteer.launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN});
 try{
  const {page,ask,panel}=await presentationFixture(browser);
  await retainReportExchanges(page);
  await page.setViewport({width,height:width===320?568:850});
  const cards=panel+' .assist-business-report';
  const send=async(label,reply)=>ask(label,{...reply,scope:{...reply.scope,branch_id:'test-outlet'}});
  await send(data.question,data.mixed);
  const items=await page.$$(cards);
  assert.equal(items.length,4);
  const results=[];
  for(const [i,expected] of [[0,'230.00'],[2,'7.000']]){
   const chart=items[i],table=items[i+1];
   await chart.$eval('[data-display="waterfall"]',b=>b.click());
   const detail=await chart.$eval('.assist-waterfall',host=>{
    Array.from(host.querySelectorAll('button')).at(-1).click();
    return host.querySelector('output').textContent;
   });
   assert.ok(detail.includes(expected),detail);
   await table.$eval('[data-display="grouped"]',b=>b.click());
   const change=await table.$eval('.assist-grouped',host=>{
    Array.from(host.querySelectorAll('button')).at(-1).click();
    return host.querySelector('.assist-group-status').textContent;
   });
   assert.ok(change.includes(i?'Up 3.679 KWD':'Down 170.00 INR'),change);
   results.push({detail,change});
   for(const [card,type,target,output] of [
    [chart,'Bridge','.assist-waterfall button:last-child','.assist-waterfall output'],
    [table,'Compare','.assist-grouped button:last-of-type','.assist-group-status']
   ]){
    await card.$eval('.assist-open-report',b=>b.click());
    const dialog=await page.waitForSelector('dialog.assist-report-workspace[open]',{visible:true});
    await dialog.$eval(target,b=>b.scrollIntoView({block:'center',behavior:'instant'}));
    await page.click('dialog[open] '+target);
    assert.equal(await dialog.$eval(output,n=>n.textContent),type==='Bridge'?detail:change);
    await page.waitForFunction(selector=>{
     const body=document.querySelector('dialog[open] .assist-report-body');
     const rect=body.querySelector(selector).getBoundingClientRect(),area=body.getBoundingClientRect();
     return rect.top>=area.top-1 && rect.bottom<=area.bottom+1 && body.scrollWidth<=body.clientWidth+1;
    },{},output);
    if(process.env.ASSIST_CAPTURE_DIR)await page.screenshot({path:path.join(process.env.ASSIST_CAPTURE_DIR,type+'-'+width+'-'+i+'.png')});
    await page.click('dialog[open] .assist-report-back');
    await page.waitForSelector('dialog.assist-report-workspace[open]',{hidden:true});
   }
   await table.$eval('[data-display="table"]',b=>b.click());
   assert.equal(await table.$$eval('tbody tr',rows=>rows.length),4);
  }
  const downloads=()=>page.$$eval(panel+' button',bs=>bs.filter(b=>b.textContent==='Download full CSV').length);
  assert.equal(await downloads(),1);
  await page.evaluate(()=>{
   const create=URL.createObjectURL.bind(URL);
   URL.createObjectURL=blob=>{blob.text().then(value=>window.profitCSV=value);return create(blob);};
  });
  await page.$eval(panel+' button::-p-text(Download full CSV)',b=>b.click());
  await page.waitForFunction(()=>window.profitCSV);
  const csv=await page.evaluate(()=>window.profitCSV);
  assert.equal(csv.trim().split('\n').length,9);
  assert.ok(csv.includes('"INR","Net profit","400","230","-170"') && csv.includes('"KWD","Net profit","3.321","7","3.679"'));
  for(const name of ['opposite','excluded','missing'])await send(name,data[name]);
  assert.equal((await page.$$(cards)).length,12);
  assert.equal(await downloads(),3);
  const cases={
   'incorrect balance':([chart])=>chart.waterfall.end++,
   'conflicting costs':([,table])=>table.rows[1][1]++,
   'offset balances':([chart,table])=>{
     chart.waterfall.start++;chart.waterfall.end++;
     chart.stats[0][1]='401.00';chart.stats[1][1]='231.00';
     table.rows.at(-1)[1]++;table.rows.at(-1)[2]++;
   },
   'inverted impact':([,table])=>table.rows[1][3]*=-1,
   'changed currency':([,table])=>table.currency='EUR',
   'incomplete comparison':views=>views.pop(),
   'lost precision':views=>views[3].currencyDigits=2,
   'mismatched label':([chart])=>chart.rows[1][0]='Sales',
   'wrong headline':([chart])=>chart.stats[2][1]='100.00',
   'wrong profit metric':(_,reply)=>reply.comparison_metric='gross_profit',
   'incorrect expense policy':(_,reply)=>reply.includes_cash_book=false,
   'mislabeled cost':([chart,table])=>chart.rows[1][0]=table.rows[1][0]='Wages',
   'missing margin':([chart])=>chart.stats.pop(),
   'changed margin':([chart])=>chart.stats[3][1]='40.00% → 90.00%',
   'wrong margin basis':([chart])=>chart.stats[3][0]='Gross margin',
   'swapped balances':([chart])=>chart.stats[0][0]='Current net profit',
   'unverified extra metric':([chart])=>chart.stats.push(['Bonus', '90%']),
   'reversed columns':([,table])=>table.columns=['Component','Current','Previous','Impact'],
   'currency in heading':([chart])=>chart.columns[1]='Profit impact (USD)',
   'empty amount':([,table])=>table.rows[0][2]=null,
   'duplicate currency':views=>views.push(...views.slice(0,2)),
   'overlapping dates':(_,reply)=>reply.scope.previous_to=reply.scope.from
  };
  const rejected=[];
  for(const [label,mutate] of Object.entries(cases)){
   const bad=structuredClone(data.mixed);
   mutate(bad.presentations,bad);
   bad.answer='Unverified earnings';
   await send(label,bad);
   assert.equal((await page.$$(cards)).length,12,label);
   assert.equal(await downloads(),3,label);
   const text=await page.$eval(panel,n=>n.innerText);
   assert.ok(!text.includes(bad.answer) && text.split('Profit comparison unavailable').length===rejected.length+2,label);
   rejected.push(label);
  }
  if(process.env.ASSIST_CAPTURE_DIR)fs.writeFileSync(path.join(process.env.ASSIST_CAPTURE_DIR,'Result-'+width+'.json'),JSON.stringify({width,results,csv,rejected},null,2));
 }finally{await browser.close();}
});

if(process.env.FUNNEL_INPUT)for(const width of [320,390,768,1440])test('quote conversion preserves rare shares and rejects inconsistent exports at '+width,async()=>{
 const fs=require('node:fs'),data=JSON.parse(fs.readFileSync(process.env.FUNNEL_INPUT,'utf8'));
 const browser=await puppeteer.launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN});
 try{
  const touch=width<768,dir=process.env.FUNNEL_OUTPUT;
  const {page,ask,panel}=await presentationFixture(browser,{width,height:width===320?568:850,hasTouch:touch});
  const send=(q,r)=>ask(q,{...r,scope:{...r.scope,branch_id:'test-outlet'}});
  const buttons=panel+' .assist-funnel button',download=panel+' button::-p-text(Download full CSV)';
  const downloads=()=>page.$$eval(panel+' button',bs=>bs.filter(b=>b.textContent==='Download full CSV').length);
  const click=async sel=>{
   const b=await page.waitForSelector(sel,{visible:true});
   await b.evaluate(n=>n.scrollIntoView({block:'center',behavior:'instant'}));
   if(touch)await b.tap();else await b.click();
  };
  await send(data.question,data.report);
  const labels=await page.$$eval(buttons,bs=>bs.map(b=>b.querySelector('small').textContent));
  assert.deepEqual(labels,['100.0%','99.98%','99.98%','0.02%']);
  await click(panel+' .assist-open-report');
  const modal='dialog[open] ';
  await click(modal+'.assist-funnel button:last-child');
  const note=await page.$eval(modal+'.assist-funnel-note',n=>n.textContent);
  assert.match(note,/1 of 4999 .*0\.02%/);
  const bars=await page.$$eval(modal+'.assist-funnel button',bs=>bs.map(b=>parseFloat(b.querySelector('i').style.width)));
  assert.deepEqual(bars,[100,99.98,99.98,0.02]);
  const captureView=async name=>{
   const fits=await page.$eval('dialog[open] .assist-report-body',body=>body.scrollWidth<=body.clientWidth+1);
   assert.ok(fits);
   if(dir)await page.screenshot({path:path.join(dir,name+'-'+width+'.png')});
  };
  await captureView('Chart');
  await page.focus(modal+'.assist-funnel button:last-child');
  await page.keyboard.press('Home');
  assert.equal(await page.$eval(modal+'.assist-funnel button:first-child',b=>b.getAttribute('aria-pressed')),'true');
  await page.keyboard.press('End');
  assert.equal(await page.$eval(modal+'.assist-funnel-note',n=>n.textContent),note);
  await click(modal+'[data-display="table"]');
  const table=await page.$$eval(modal+'tbody tr',rs=>rs.map(r=>Array.from(r.cells,c=>c.textContent)));
  assert.deepEqual(table,data.report.presentation.rows.map(row=>row.map(String)));
  await captureView('Table');
  await click(modal+'.assist-report-back');
  await page.evaluate(()=>{
   const make=URL.createObjectURL.bind(URL);
   URL.createObjectURL=blob=>{blob.text().then(text=>window.funnelCSV=text);return make(blob);};
  });
  await click(download);
  await page.waitForFunction(()=>window.funnelCSV);
  const csv=await page.evaluate(()=>window.funnelCSV);
  assert.deepEqual(csv.trim().split(/\r?\n/),[data.report.presentation.columns,...table].map(row=>'"'+row.join('","')+'"'));
  await send('No later stages',data.empty);
  const zero=(await page.$$(buttons)).at(-1);
  await zero.evaluate(b=>b.click());
  const empty=await page.$$eval('.assist-funnel-note',ns=>ns.at(-1).textContent);
  assert.match(empty,/No records in the previous stage/);
  await send('Too many quotes',data.over);
  assert.equal(await downloads(),2);
  const badCases={
   'swapped stage meanings':v=>[v.rows[2][0],v.rows[3][0]]=[v.rows[3][0],v.rows[2][0]],
   'swapped rates':v=>[v.stats[0][0],v.stats[1][0]]=[v.stats[1][0],v.stats[0][0]],
   'wrong measure':v=>v.columns[1]='Paid invoices',
   'misleading title':v=>v.title='Cash receipts',
   'currency on a count':v=>v.currencyDigits=2,
   'increasing stages':v=>v.rows[2][1]=5000,
   'missing stage':v=>v.rows.splice(1,1),
   'negative paid':v=>v.rows[3][1]=-1,
   'rounded to zero':v=>v.rows[3][2]='0.0%',
   'wrong summary':v=>v.stats[0][1]='100.0%',
   'fractional count':v=>v.rows[3][1]=1.1,
   'duplicated stage':v=>v.rows[1]=v.rows[2],
   'absent counts':v=>v.rows=null
  };
  const rejected=[];
  for(const [name,alter] of Object.entries(badCases)){
   const reply=structuredClone(data.report);
   alter(reply.presentation);
   reply.answer='Unverified conversion';
   await send(name,reply);
   assert.equal(await downloads(),2,name);
   assert.equal((await page.$$(buttons)).length,4,name);
   assert.equal((await page.$$(panel+' .assist-business-report')).length,2,name);
   const rendered=await page.$eval(panel,n=>n.innerText);
   assert.ok(!rendered.includes(reply.answer) && rendered.split('Quote conversion unavailable').length===rejected.length+2,name);
   rejected.push(name);
  }
  if(dir)fs.writeFileSync(path.join(dir,'Result-'+width+'.json'),JSON.stringify({width,labels,bars,note,table,csv,empty,rejected},null,2));
 }finally{await browser.close();}
});

test('catalogue widgets withhold approval and rows for incomplete batch reviews',async()=>{
  const browser=await puppeteer.launch({headless:true,executablePath:process.env.ASSIST_BROWSER_BIN});
  try{
    const {page,ask,panel}=await presentationFixture(browser);
    const row=['Tea','T1','30.00','31.50'];
    for(const [batch_size,rows] of [[2,[row]],[1,[row.slice(0,3)]],[1,[[...row.slice(0,3),null]]],[1,[row]]]){
      await ask('Review prices '+batch_size+' '+String(rows[0][3]),{answer:'Preview',proposal:'0123456789abcdef01234567',
        catalog_kind:'category_prices',catalog_branch:'test-outlet',batch_size,
        presentation:{version:1,title:'Prices',layout:'visitHistory',paginate:true,
          columns:['Product','SKU','Current','Proposed'],rows}});
      const valid=batch_size===1 && rows[0]===row;
      assert.equal((await page.$$(panel+' .assist-business-report')).length,valid?1:0);
      assert.equal((await page.$$(panel+' [data-pending-change]')).length,valid?1:0);
      if(!valid)assert.match(await page.$eval(panel,n=>n.innerText),/full product list could not be displayed/);
    }
  }finally{await browser.close();}
});

function catalogReply(edit=true){
  return {intent:'catalog_name_review',catalog_branch:'test-outlet',link:'#/items',answer:'One result',
    presentation:{version:1,title:'Review items',columns:['Current name','SKU','Reason'],
      rows:[['Tea','TEA','Extra or irregular spacing']],itemIds:['123456789012345678901234'],itemEditor:edit}};
}

test('catalog action controls reject mismatched records and stale account access',async t=>{
  const browser=await puppeteer.launch({headless:true,executablePath:process.env.ASSIST_BROWSER_BIN});
  t.after(()=>browser.close());
  const {page,ask,panel}=await presentationFixture(browser);
  const cases={
    'different outlet':r=>r.catalog_branch='other',
    'duplicate identity':r=>{r.presentation.rows.push(['More tea','TEA2','Spacing']);r.presentation.itemIds.push(r.presentation.itemIds[0]);},
    'missing mapping':r=>r.presentation.itemIds=[],
    'invalid mapping':r=>r.presentation.itemIds[0]='malformed',
    'different version':r=>r.presentation.version=2,
    'different fields':r=>r.presentation.columns[1]='Cost',
    'ambiguous views':r=>r.presentations=[r.presentation],
    'unexpected action':r=>r.presentation.orderIds=r.presentation.itemIds,
    'unexpected approval':r=>r.proposal=r.presentation.itemIds[0],
    'unexpected printer':r=>r.receipt_print={id:r.presentation.itemIds[0]},
    'missing SKU':r=>r.presentation.rows[0][1]=null,
    'incorrect action type':r=>r.presentation.itemEditor='yes',
  };
  for(const [label,change] of Object.entries(cases)){
    const r=catalogReply();change(r);
    await ask(label,r);
    assert.equal(await page.$$eval(panel+' .assist-business-report',els=>els.length),0,label);
    assert.doesNotMatch(await page.$eval(panel,n=>n.innerText),/One result|Download full CSV|Edit item/);
  }
  const injected=catalogReply();
  injected.intent='other_report';
  await ask('Other report',injected);
  const editSelector=panel+' a[href$="/edit"]';
  assert.equal(await page.$(editSelector),null);
  await ask('Names',catalogReply());
  assert.equal((await page.$$(editSelector)).length,1);
  await page.click(panel+' [data-picker=access]');
  await page.click(panel+' .assist-picker-row');
  await page.waitForSelector(editSelector,{hidden:true});
  const read=await presentationFixture(browser,undefined,'read');
  await read.ask('Names',catalogReply());
  assert.equal(await read.page.$(editSelector),null);
  assert.ok(await read.page.$(panel+' .assist-business-report'));
  await read.page.close();
  await page.bringToFront();
  await page.evaluate(reply=>{
    const old=window.PosnicPro.request;
    window.PosnicPro.request=(o,ok,...args)=>{
      if(o.url==='ask-posnic/history?page=1')return ok({type:'success',data:[{id:'prior',title:'Old review'}]});
      if(o.url==='ask-posnic/history/prior')return ok({type:'success',data:{_id:'prior',messages:[
        {role:'user',payload:{question:'Review names'}},{role:'assistant',payload:reply}
      ]}});
      return old(o,ok,...args);
    };
  },catalogReply());
  await page.click(panel+' [data-picker=access]');
  await page.click(panel+' .assist-picker-row:nth-child(2)');
  await page.waitForFunction(()=>document.querySelector('[data-picker=access]').innerText.includes('Ask before changes'));
  await page.click(panel+' [data-do=history]');
  await (await page.waitForSelector('[data-chat=prior]',{visible:true})).click();
  await page.waitForFunction(()=>!document.querySelector('#ai-assist-chat a[href$="/edit"]') &&
    document.querySelectorAll('#ai-assist-chat .assist-business-report').length===1);
  assert.ok(await page.$(panel+' a[href="#/items/123456789012345678901234"]'));
  if(process.env.CATALOG_GUARD_DIR)require('node:fs').writeFileSync(path.join(process.env.CATALOG_GUARD_DIR,'controls.json'),
    JSON.stringify({rejected:Object.keys(cases),editLinks:{other:0,live:1,read:0,history:0}}));
});

test('full-screen product reports hand off view and edit navigation to the POS',async()=>{
  const browser=await puppeteer.launch({headless:true,executablePath:process.env.ASSIST_BROWSER_BIN});
  try{
    const id='123456789012345678901234';
    for(const edit of [false,true]){
      const {page,ask,panel}=await presentationFixture(browser);
      await ask('Review product names',catalogReply(edit));
      await page.click('.assist-open-report');
      const href='#/items/'+id+(edit?'/edit':'');
      const link='dialog[open] a[href="'+href+'"]';
      assert.equal(await page.$$eval('dialog[open] a',els=>els.length),edit?2:1);
      await page.focus(link);
      await page.keyboard.press('Enter');
      await page.waitForFunction(hash=>location.hash===hash,{},href);
      assert.equal(await page.$('dialog[open]'),null,'The dialog still covers the destination');
      assert.ok(await page.$eval(panel,n=>n.hidden));
      await page.close();
    }
  }finally{await browser.close();}
});

test('customer reports distinguish customers from transactions without clipping the table', async () => {
  const b = await puppeteer.launch({ headless: true, executablePath: process.env.ASSIST_BROWSER_BIN });
  try {
    const data = process.env.CALENDAR_VISITS_INPUT
      ? require(path.resolve(process.env.CALENDAR_VISITS_INPUT))
      : {
          question: 'Show regular shoppers last month',
          reply: {
            answer: 'One returning shopper.',
            presentation: {
              version: 1,
              title: 'Returning customers',
              stats: [['Customers', 1], ['From', '2026-11-01'], ['Through', '2026-11-30']],
              layout: 'visitHistory',
              columns: ['Customer', 'Last purchase', 'Shopping days', 'Bills'],
              rows: [['Two days', '2026-11-30', 2, 2]],
            },
          },
          repeat: {
            answer: 'Repeat customers for last month · 2.',
            presentation: {
              version: 1,
              title: 'Customer purchase segments',
              layout: 'customerSegments',
              columns: ['Segment', 'Customers', 'Transactions', 'Sales (outlet currency)'],
              rows: [
                ['Repeat-purchase customers', 2, 4, 0],
                ['One-purchase customers', 2, 2, 0],
              ],
              chartColumn: 1,
            },
          },
        };
    for (const expanded of [false, true]) {
      const prefix = expanded ? 'Calendar-full-' : 'Calendar-';
      for (const width of [390, 768, 1280])
        for (const [id, question, label] of [
          ['reply', data.question, 'Two days'],
          ['repeat', 'How many repeat shoppers last month?', 'Repeat-purchase customers'],
        ]) {
          const { page, panel, ask } = await presentationFixture(b);
          await page.setViewport({ width, height: 900 });
          if (expanded) await page.click(panel + ' [data-do=expand]');
          await ask(question, data[id]);
          await page.waitForFunction(
            (panel, word) => document.querySelector(panel).innerText.includes(word),
            {},
            panel,
            label,
          );
          const p = await page.$(panel);
          const check = await p.evaluate((n) => ({
            fits: n.scrollWidth <= n.clientWidth + 1,
            visible: n.innerText.includes('Customers'),
            table: n.querySelector('table')?.innerText,
          }));
          assert.ok(check.fits && check.visible, JSON.stringify({ width, id, expanded, check }));
          assert.ok(
            await p.evaluate((n) =>
              [...n.querySelectorAll('.assist-data-pane')].every((d) => d.scrollWidth <= d.clientWidth + 1),
            ),
          );
          await capture(p, prefix + id + '-' + width + '.png');
          if (id === 'repeat') {
            await page.evaluate(() =>
              Array.from(document.querySelectorAll('#ai-assist-chat button'))
                .find((b) => b.innerText === 'Table')
                .click(),
            );
            assert.ok(
              await p.evaluate((n) =>
                [...n.querySelectorAll('.assist-data-pane')].every((d) => d.scrollWidth <= d.clientWidth + 1),
              ),
            );
            const text = await p.evaluate((n) => n.querySelector('table').innerText);
            assert.ok(
              text.includes('Customers') &&
                text.includes('Transactions') &&
                text.includes('Repeat-purchase customers'),
            );
            await capture(p, prefix + 'table-' + width + '.png');
          }
          await page.close();
        }
    }
  } finally {
    await b.close();
  }
});

if (process.env.ASSIST_BASKET_REPLAY) {
  test('signed basket responses fit phone, tablet and desktop in expanded chat', async () => {
    const dir = path.resolve(process.env.ASSIST_BASKET_REPLAY);
    const stock = require(path.join(dir, 'Weighed-mixed.json'));
    const data = require(path.join(dir, 'Weighed-basket.json'));
    const browser = await puppeteer.launch({headless:true, executablePath:process.env.ASSIST_BROWSER_BIN});
    try {
      for (const width of [390, 768, 1280]) {
        for (const [name, question, reply] of [
          ['mixed', stock.q, stock.reply],
          ['options', 'Recommend alternatives for 2 Orange fizz 1 litre', stock.alternate],
          ['check', data.question, data.check],
          ['estimate', 'How much for 0.1 Loose Rice and 0.2 RICE-KG?', data.estimate],
          ['depleted', data.question, data.depleted],
        ]) {
          const {page, panel, ask} = await presentationFixture(browser);
          await page.setViewport({width, height:1000});
          await page.click(panel+' [data-do=expand]');
          await ask(question, reply);
          const views = reply.presentations || [reply.presentation];
          await page.waitForFunction(n => document.querySelectorAll('.assist-data-pane table').length === n, {}, views.length);
          const panes = await page.$$('.assist-data-pane');
          assert.equal(panes.length, views.length);
          for (const [i,pane] of panes.entries()) {
            const actual = await pane.evaluate(node => ({
              fits:node.scrollWidth<=node.clientWidth+1 && node.scrollHeight<=node.clientHeight+1,
              cells:Array.from(node.querySelectorAll('tbody tr'), row=>Array.from(row.cells, cell=>cell.textContent.trim()))
            }));
            assert.ok(actual.fits, width+'px '+name);
            assert.deepEqual(actual.cells, views[i].rows.map(row=>row.map(String)));
          }
          await capture(await page.$(panel),'Weighed-'+name+'-'+width+'.png');
          await page.close();
        }
      }
    } finally {await browser.close()}
  });
}
test('payment chart checks individual amounts before plotting and keeps the source table',async()=>{
 const browser=await puppeteer.launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
 try{
  const {page,ask}=await presentationFixture(browser);
  const view={version:1,title:'Payment breakdown',columns:['Tender','Sales (KWD)','Share (%)'],
    currency:'KWD',currencyDigits:3,currencyColumn:1,percentageColumn:2,chartColumn:2,composition:true};
  const results=[];
  for(const [name,rows] of Object.entries({
   single:[['Cash','2.500',100]],
   swapped:[['Cash','90.000',10],['Card','10.000',90]],
   precise:[['Cash','1.0001',50],['Card','1.000',50]],
   negative:[['Cash','-5.000',50],['Card','5.000',50]],
   missing:[['Cash',null,50],['Card','5.000',50]],
   zero:[['Cash','0.000',50],['Card','0.000',50]],
   equal:[['Cash','0.015',33.33],['Card','0.015',33.33],['UPI','0.015',33.33]],
   small:[['Cash','0.001',0],['Card','99.999',100]]
  })){
   await ask(name,{answer:'Report',presentation:{...view,rows}});
   const card=(await page.$$('.assist-business-report')).at(-1);
   const chart=await card.$('[data-display="chart"]');
   const valid=['equal','small'].includes(name);
   assert.equal(Boolean(chart),valid,name);
   if(valid){
    await chart.evaluate(b=>b.click());
    const wheel=await card.$('.assist-donut');
    assert.ok(wheel);
    const stops=await wheel.evaluate(e=>e.style.background);
    if(name==='small'){
     assert.match(stops,/0\.001%/);
     assert.deepEqual(await card.$$eval('.assist-share-keys b',nodes=>nodes.map(n=>n.textContent)),['<0.01%','>99.99%']);
    }
    await card.$eval('[data-display="table"]',b=>b.click());
   }else if(name==='single'){
    assert.equal(await card.$('.assist-report-warning'),null);
    assert.deepEqual(await card.$$eval('tbody td',cells=>cells.map(c=>c.textContent)),['Cash','2.500','100%']);
   }else{
    assert.match(await card.$eval('[role="status"]',s=>s.innerText),/verify/i);
   }
   const table=await card.$$eval('tbody tr',trs=>trs.map(r=>[...r.cells].map(c=>c.innerText)));
   assert.deepEqual(table.map(r=>r[0]),rows.map(r=>r[0]));
   if(name==='small')assert.deepEqual(table.map(row=>row[2]),['<0.01%','>99.99%']);
   results.push({name,rows,table,chart:Boolean(chart)});
   if(name==='swapped')await capture(card,'PaymentGuard.png');
  }
  if(process.env.ASSIST_CAPTURE_DIR)require('node:fs').writeFileSync(path.join(process.env.ASSIST_CAPTURE_DIR,'PaymentGuard.json'),JSON.stringify(results,null,2));
 }finally{await browser.close()}
});
test('purchase review displays the signed draft amount before saving',async()=>{
 const browser=await puppeteer.launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
 try{
  const {page,ask,panel}=await presentationFixture(browser);
  await page.evaluate(()=>{
   document.body.style.cssText='font:15px system-ui';
   const original=PosnicPro.request;
   window.actions=[];
   PosnicPro.request=(o,ok)=>{
    if(!o.url.includes('actions/'))return original(o,ok);
    window.actions.push(o.url);
    if(o.url.endsWith('/draft')){
      const id='a'.repeat(24),type='purchase_order',expires=Date.now()+600000;
      const payload={skipped_without_supplier:[],orders:[{supplier_name:'Bulk Foods',order_total_cents:302,line_totals_cents:[101,101,100],
        items:[1.005,1.005,1.004].map((qty_ordered,i)=>({item_id:String(i+1).repeat(24),item_name:['Rice','Wheat','Barley'][i],unit:'kg',qty_ordered,unit_cost:1}))}]};
      const body={type,expires,draft_id:id,user_id:'d'.repeat(24),branch_id:'test-outlet',payload};
      const token=window.btoa(JSON.stringify(body)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'')+'.'+'x'.repeat(43);
      return ok({type:'success',data:{id,type,payload,token,expires_at:new Date(expires).toISOString()}});
    }
    return ok({type:'success',data:{id:'a'.repeat(24),type:'purchase_order',status:'completed',output:{purchase_orders:[{id:'123456789012345678901234',po_id:'PO-001'}]}}});
   };
  });
  await ask('Prepare the replenishment order',{answer:'Review your quantities.',scope:{branch_id:'test-outlet'},
   action:{type:'purchase_order',source:'low_stock'}});
  await page.click(panel+' [data-pending-change]');
  await page.waitForSelector('.assist-business-report dd');
  assert.equal(await page.$eval('.assist-business-report dd',el=>el.innerText),'3.02');
  assert.deepEqual(await page.$$eval('.assist-business-report tbody tr',rows=>rows.map(r=>[r.cells[1].innerText,r.cells[3].innerText])),
    [['1.005 kg','1.01'],['1.005 kg','1.01'],['1.004 kg','1.00']]);
  assert.deepEqual(await page.evaluate(()=>window.actions),['ask-posnic/actions/draft']);
  if(process.env.ASSIST_ORDER_SCREEN)await (await page.$(panel)).screenshot({path:process.env.ASSIST_ORDER_SCREEN});
  await page.click(panel+' [data-pending-change]');
  await page.waitForSelector('a[href="#/purchaseorders/123456789012345678901234"]');
  assert.deepEqual(await page.evaluate(()=>window.actions),['ask-posnic/actions/draft','ask-posnic/actions/confirm']);
 }finally{await browser.close()}
});

for(const width of [320,768,1440])test('trend inspection distinguishes omitted periods from recorded zero at '+width,async()=>{
 const browser=await puppeteer.launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
 try{
  const {page,ask}=await presentationFixture(browser,{width,height:960,hasTouch:true});
  const errors=[],records=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.evaluate(()=>{document.body.style.cssText='font:15px system-ui';});
  await page.click('[data-do=expand]');
  const trends=require('../../src/services/ask-posnic-trends.service');
  for(const [unit,labels,missing] of [
   ['day',['2024-02-27','2024-02-28','2024-03-01'],'2024-02-29'],
   ['hour',['08:00','09:00','11:00'],'10:00'],
   ['week',['2025-12-15','2025-12-22','2026-01-05'],'2025-12-29'],
   ['month',['2025-11','2025-12','2026-02'],'2026-01']
  ]){
   const source=labels.map((label,i)=>({label,amount:[24,0,90][i],transactions:i+1,currency:'INR',digits:2}));
   const prompt='Show sales by '+unit;
   const result=trends.answer(source,unit,'selected_period','UTC');
   await ask(prompt,result);
   const report=(await page.$$('.assist-business-report')).at(-1);
   const output=()=>report.$eval('.assist-trend-nav [role=status]',e=>e.innerText);
   async function inspect(fraction,touch){
    await report.evaluate(el=>el.scrollIntoView({block:'center'}));
    const pos=await report.$eval('.assist-trend svg',(svg,f)=>new DOMPoint(8+304*f,64).matrixTransform(svg.getScreenCTM()).toJSON(),fraction);
    if(touch)await page.touchscreen.tap(pos.x,pos.y);
    else await page.mouse.move(pos.x,pos.y);
   }
   await inspect(1/3,false);
   const zero=await output();
   assert.ok(zero.includes(labels[1])&&zero.includes('0.00'),zero);
   await inspect(2/3,true);
   const absent=await output();
   assert.equal(absent,missing+' · No recorded data');
   assert.equal(await report.$('.assist-trend circle.selected'),null);
   for(const mode of ['area','table','chart']){
    await (await report.$('[data-display="'+mode+'"]')).click();
    if(mode==='table'){
     assert.equal(await report.$$eval('tbody tr',rows=>rows.length),source.length);
     continue;
    }
    assert.equal(await output(),absent);
    const x=await report.$eval('.assist-missing-period',line=>line.x1.baseVal.value);
    assert.ok(Math.abs(x-(8+304*2/3))<0.01);
   }
   if(process.env.ASSIST_CAPTURE_DIR)await capture(report,'Inspect-'+width+'-'+unit+'.png');
   const prev=await report.$('[aria-label="Previous data point"]');
   await prev.focus();
   await page.keyboard.press('ArrowLeft');
   assert.equal(await output(),zero);
   assert.equal(await report.$('.assist-missing-period'),null);
   await page.mouse.move(0,0);
   await inspect(2/3,false);
   assert.equal(await output(),absent);
   await page.keyboard.press('ArrowRight');
   const next=await output();
   assert.ok(next.includes(labels[2])&&next.includes('90.00'),next);
   records.push({prompt,source,result,zero,absent,next});
  }
  assert.deepEqual(errors,[]);
  if(process.env.ASSIST_CAPTURE_DIR)require('node:fs').writeFileSync(path.join(process.env.ASSIST_CAPTURE_DIR,'Inspect-'+width+'.json'),JSON.stringify(records,null,2));
 }finally{await browser.close();}
});

test('forecast chart table and export share one verified month and range',async()=>{
 const service=require('../../src/services/ai-assist-sales-forecast');
 const range=service.range('UTC',new Date('2026-12-15T00:00Z'));
 const rows=Array.from({length:12},(_,i)=>({
   label:new Date(Date.UTC(2025,11+i,1)).toISOString().slice(0,7),
   amount:10*new Date(Date.UTC(2025,12+i,0)).getUTCDate()+(i===11?8:0),
   transactions:3,currency:'INR',digits:2
 }));
 const payload={...service.answer(rows,range,'UTC'),intent:'sales_forecast',period:range.target,scope:{branch_id:'test-outlet',outlet:'Test outlet'}};
 const errors=[],results=[];
 const browser=await puppeteer.launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
 try {
  const {page,ask,panel}=await presentationFixture(browser);
  await retainReportExchanges(page);
  page.on('pageerror',e=>errors.push(e.message));
  await page.evaluate(()=>{
   document.body.style.cssText='font:15px system-ui';
   window.exports=[];
   URL.createObjectURL=b=>{window.exports.push(b);return 'blob:fixture'};
   HTMLAnchorElement.prototype.click=()=>{};
  });
  const card='.assist-business-report';
  const downloads=()=>page.$$eval('#ai-assist-chat button',nodes=>nodes.filter(n=>n.innerText==='Download full CSV').length);
  await ask('Forecast sales next month',payload);
  assert.equal(await downloads(),1);
  assert.match(await page.$eval(card+' .assist-trend-nav',el=>el.innerText),/2027-01 forecast.*312.73.*304.73.*320.73/s);
  const snapshot=async phase=>{
   if(!process.env.ASSIST_FORECAST_CHECK)return;
   await new Promise(resolve=>setTimeout(resolve,400));
   await (await page.$(panel)).screenshot({path:path.join(path.dirname(process.env.ASSIST_FORECAST_CHECK),'OutlookGuard-'+phase+'.png')});
  };
  const positions=()=>page.$$eval(card+' dl > div',nodes=>nodes.map(n=>n.offsetTop));
  const compact=await positions();
  assert.equal(new Set(compact).size,2);
  await page.click('[data-do=expand]');
  await page.waitForFunction(()=>new Set([...document.querySelectorAll('.assist-business-report dl > div')].map(n=>n.offsetTop)).size===1);
  await page.$eval('.assist-trend',el=>el.scrollIntoView({block:'center'}));
  await snapshot('chart');
  const omitted=await page.$eval(card+' .assist-trend svg',svg=>new DOMPoint(8+304*12/13,64).matrixTransform(svg.getScreenCTM()).toJSON());
  await page.mouse.move(omitted.x,omitted.y);
  const selected=()=>page.$eval(card+' .assist-trend-nav [role=status]',e=>e.innerText);
  assert.equal(await selected(),'2026-12 · Unfinished month omitted');
  await capture(await page.$(card),'Inspect-forecast.png');
  await page.focus(card+' [aria-label="Next data point"]');
  await page.keyboard.press('ArrowRight');
  assert.match(await selected(),/2027-01 forecast.*312.73.*304.73.*320.73/s);
  await page.click(card+' [data-display=table]');
  assert.equal(await page.$$eval(card+' tbody tr',nodes=>nodes.length),12);
  assert.equal(await page.$(card+' .assist-selected-row'),null,'Forecast has no recorded row');
  assert.match(await page.$eval(card,el=>el.innerText),/2027-01 forecast INR 312.73.*304.73 to 320.73/);
  await page.evaluate(()=>[...document.querySelectorAll('#ai-assist-chat button')].find(n=>n.innerText==='Download full CSV').click());
  await page.waitForFunction(()=>window.exports.length===1);
  const csv=await page.evaluate(()=>window.exports[0].text());
  const lines=csv.trim().split(/\r?\n/);
  assert.equal(lines.length,14);
  assert.ok(lines.slice(1,-1).every(line=>line.endsWith(',"","","","","","'+payload.presentation.warning+'"')));
  assert.match(lines.at(-1),/^"INR","","","","","2027-01","312\.73","1\.00","304\.73","320\.73","Planning estimate only\..*"$/);
  const message='Forecast unavailable because the report data is inconsistent. Run the report again.';
  for(const [name,alter] of Object.entries({
    'plausible wrong range':v=>v.projection.high='321.00',
    'wrong error':v=>v.stats[1][1]='1.01',
    'wrong history count':v=>v.stats[2][1]=9,
    'wrong duration':v=>v.stats[3][1]=30,
    'wrong prior estimate':v=>v.rows[5][3]='302.00',
    'altered net receipts':v=>v.rows[11][1]+=1,
    'conflicting currency label':v=>v.currency='USD',
    'duplicated currency':(v,r)=>{r.presentations=[v,structuredClone(v)];delete r.presentation},
    'ambiguous presentation':(v,r)=>r.presentations=[],
    'incorrect intent':(v,r)=>r.intent='daily_sales',
    'empty range':v=>v.projection.low=null,
    'blank amount':v=>v.projection.value=' ',
    'reversed bounds':v=>v.projection.high='0.00',
    'wrong month':v=>v.projection.month='2026-12',
    'stale export':(v,r)=>r.period='2027-02',
    'different estimate':v=>v.stats[0][1]='190.00',
    'missing statistics':v=>delete v.stats,
    'missing projection':v=>delete v.projection,
    'missing history':v=>v.rows.splice(4,1),
    'missing actual':v=>v.rows[0][1]=null,
    'mixed currencies':(v,r)=>{r.presentations=[v,{...v,currency:'USD',projection:{...v.projection,low:'-1'}}];delete r.presentation}
  })){
   const reply=structuredClone(payload);
   reply.answer='UNVERIFIED '+name;
   alter(reply.presentation,reply);
   await ask('Check '+name,reply);
   const text=await page.$eval(panel,el=>el.innerText);
   assert.equal(text.split(message).length,results.length+2,name);
   assert.ok(!text.includes('UNVERIFIED'),name);
   assert.equal(await downloads(),1,name);
   assert.equal((await page.$$(card)).length,1,name);
   if(!results.length)await snapshot('withheld');
   results.push(name);
  }
  assert.deepEqual(errors,[]);
  if(process.env.ASSIST_FORECAST_CHECK)require('node:fs').writeFileSync(process.env.ASSIST_FORECAST_CHECK,
    JSON.stringify({rows,forecast:payload.presentation.projection,csv,withheld:results,errors,compact,expanded:await positions()},null,2));
 }finally{await browser.close()}
});
test('sales CSV rejects malformed pages and stale amounts and keeps the PDF action usable',async t=>{
  const browser=await puppeteer.launch({headless:true,args:['--no-sandbox']});
  t.after(()=>browser.close());
  const {page,ask}=await presentationFixture(browser);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.evaluate(()=>{
    window.files=[];
    window.salesPages=[];
    const request=PosnicPro.request;
    PosnicPro.request=(o,ok,fail)=>{
      if(o.url!=='ask-posnic/reports/sales')return request(o,ok,fail);
      return ok({type:'success',data:window.salesPages.shift()});
    };
    PosnicPro.get=(o,ok)=>ok(new Blob(['%PDF-1.7'],{type:'application/pdf'}));
    PosnicPro.reportExport={_download:()=>window.files.push('PDF')};
    URL.createObjectURL=blob=>{window.files.push('CSV');return 'blob:test'};
    HTMLAnchorElement.prototype.click=()=>{};
  });
  const rows=[1,2].map(i=>({_id:String(i).padStart(24,'0'),sales_id:'B'+i,amount:1.01,
    date:'2026-12-10T11:00:00.000Z',currencyCode:'INR',items:[]}));
  const report={intent:'sales',answer:'Two receipts',scope:{branch_id:'test-outlet',from:'2026-12-10T00:00:00.000Z',to:'2026-12-10T23:59:59.999Z'},
    sales_export:{empty:false,totals:[{currency:'INR',digits:2,bills:2,amount:'2.02'}]},
    sales_summary:{day:'2026-12-10',amount:'INR 2.02',bills:2,average:'INR 1.01',highest:'INR 1.01'}};
  await ask('Sales today',report);
  const group='.assist-sales-downloads';
  const click=async(selector)=>{
    await page.$eval(group+' '+selector,b=>b.click());
    await page.waitForFunction(s=>!document.querySelector(s).hasAttribute('aria-busy'),{},group);
    return page.$eval(group+' [role=status]',s=>({error:s.dataset.error,message:s.textContent}));
  };
  const valid={rows,after:null,timezone:'UTC',currency:'INR'};
  for(const mutate of [
    p=>p.rows.pop(), p=>p.rows[1]._id=p.rows[0]._id, p=>p.rows.reverse(),
    p=>p.after=p.rows[1]._id, p=>p.rows[0].currencyCode='USD',p=>p.rows[0].amount=null,
    p=>p.rows[1].amount=1.001,p=>p.rows[1].amount=1.02,p=>p.rows=null,
  ]){
    const payload=structuredClone(valid);
    mutate(payload);
    await page.evaluate(v=>window.salesPages=[v],payload);
    const status=await click('button:last-child');
    assert.equal(status.error,'true');
    assert.match(status.message,/Sales changed/);
    assert.deepEqual(await page.evaluate(()=>window.files),[]);
  }
  const pdf=await click('.assist-day-pdf');
  assert.equal(pdf.error,undefined);
  assert.match(pdf.message,/PDF downloaded/);
  await page.evaluate(v=>window.salesPages=[v],valid);
  const csv=await click('button:last-child');
  assert.equal(csv.error,undefined);
  assert.match(csv.message,/CSV download started/);
  assert.deepEqual(await page.evaluate(()=>window.files),['PDF','CSV']);
  assert.deepEqual(errors,[]);
});

test('sales charts verify dates, currency precision, counts and averages before displaying a report', async t => {
  const browser=await puppeteer.launch({headless:true,args:['--no-sandbox']});
  t.after(()=>browser.close());
  const trends=require(path.join(root,'api/src/services/ask-posnic-trends.service'));
  const report={intent:'daily_sales',...trends.answer([
    {label:'2026-02-27',amount:2,transactions:1,currency:'INR',digits:2},
    {label:'2026-03-01',amount:3.35,transactions:1,currency:'INR',digits:2},
  ],'day','week','Asia/Kolkata')};
  const card='.assist-business-report';
  const {page,ask}=await presentationFixture(browser);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await ask('Daily trend',report);
  assert.equal(await page.$$eval(card+' .assist-trend circle',es=>es.length),2);
  const cases={
    'invalid date':v=>v.rows[0][0]='2026-02-29',
    'duplicate date':v=>v.rows[0][0]=v.rows[1][0],
    'reversed series':v=>v.rows.reverse(),
    'missing receipt amount':v=>v.rows[1][1]=null,
    'extra decimal places':v=>v.rows[1][1]=3.351,
    'fractional bills':v=>v.rows[1][2]=1.1,
    'incorrect bill count':v=>v.stats[1][1]=3,
    'incorrect total':v=>v.stats[0][1]='6.00',
    'incorrect average':v=>v.stats[2][1]='2.67',
  };
  for(const [name,mutate] of Object.entries(cases)){
    const invalid=structuredClone(report);
    mutate(invalid.presentation);
    await ask(name,invalid);
    assert.equal(await page.$$eval(card,es=>es.length),1,name);
  }
  assert.equal(await page.evaluate(()=>document.body.innerText.split('Sales trend unavailable').length-1),Object.keys(cases).length);
  for(const interval of ['hour','weekday']){
    const data=trends.answer((interval==='hour'?['01:00','23:00']:['Monday','Sunday']).map(label=>({
      label,amount:0,transactions:1,currency:'JPY',digits:0,
    })),interval,'week','UTC');
    await ask(interval,{...data,intent:interval==='hour'?'hourly_sales':'weekday_sales'});
  }
  assert.equal(await page.$$eval(card,es=>es.length),3);
  assert.deepEqual(errors,[]);
  if(process.env.TREND_CAPTURE){
    const fs=require('node:fs');
    const evidence=JSON.parse(fs.readFileSync(process.env.TREND_CAPTURE+'.json','utf8'));
    for(const width of [320,390,768,1440]){
      const ui=await presentationFixture(browser,{width,height:900});
      await ui.ask(evidence.questions[1],evidence.daily);
      const cards=await ui.page.$$(card);
      assert.equal(cards.length,3);
      for(const [index,item] of cards.entries()){
        const shown=await item.$$eval('dd',els=>els.map(el=>el.innerText));
        assert.deepEqual(shown,evidence.daily.presentations[index].stats.map(pair=>String(pair[1])));
        await item.$eval('[data-display="table"]',b=>b.click());
        assert.equal(await item.$$eval('tbody tr',els=>els.length),1);
        assert.ok(await item.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
        assert.ok(await item.$eval('.assist-data-pane',el=>el.scrollWidth<=el.clientWidth+1));
        await ui.page.click('[data-do="expand"]');
        await item.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
        assert.ok(await item.evaluate(el=>{
          const feed=el.closest('.assist-feed').getBoundingClientRect(), box=el.getBoundingClientRect();
          return box.top>=feed.top-1 && box.bottom<=feed.bottom+1;
        }));
        await item.screenshot({path:process.env.TREND_CAPTURE+'-'+width+'-'+index+'.png'});
        await ui.page.click('[data-do="expand"]');
      }
      await ui.page.close();
    }
  }
});

test('report and split-payment controls handle complete, missing and malformed presentation data',async()=>{
 const browser=await puppeteer.launch({headless:'shell',pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
 try {
  const {page,ask,panel,form,asset}=await presentationFixture(browser);
  const report={version:1,title:'Daily transactions',columns:['Date','Transactions'],rows:[['2026-12-01',0],['2026-12-02',3]],timeAxis:'day',chartColumn:1};
  await ask('Daily transactions',{answer:'Two days of transactions.',presentation:report});
  const card='.assist-business-report';
  assert.equal(await page.$$eval(card+' circle',els=>els.length),2);
  await page.click(card+' button[data-display="table"][aria-pressed=false]');
  assert.deepEqual(await page.$$eval(card+' tbody tr',rows=>rows.map(r=>r.innerText)),['2026-12-01\t0','2026-12-02\t3']);
  await ask('Incomplete daily data',{answer:'One daily value is unavailable.',presentation:{...report,rows:[['2026-12-01',0],['2026-12-02',null]]}});
  const partial=await page.$$(card);
  assert.equal(partial.length,2);assert.match(await partial[1].evaluate(e=>e.innerText),/Unavailable/i);
  assert.equal(await partial[1].$$eval('button',els=>els.length),0);
  await capture(partial[1],'Presentation-missing-value.png');
  await ask('Malformed order report',{intent:'outstanding_orders',link:'#/purchaseorders',scope:{branch_id:'test-outlet'},answer:'Purchase orders are available.',presentation:{...report,rows:undefined}});
  assert.equal(await page.$$eval(card,els=>els.length),2);
  assert.equal(await page.$$eval('a[href="#/purchaseorders"]',els=>els.length),1);
  const reminders={version:1,title:'Reminder drafts',layout:'visitHistory',draftColumn:2,paginate:true,
    columns:['Customer','Balance','Draft'],rows:Array.from({length:11},(_,i)=>['Customer '+i,'INR '+i,'Draft '+i])};
  reminders.perBill=false;
  reminders.customerIds=reminders.rows.map((_,i)=>String(i).padStart(24,'0'));
  reminders.draftChecks=reminders.rows.map((_,i)=>String(i).padStart(64,'0'));
  await page.evaluate(view=>{
    const original=window.PosnicPro.request;
    window.PosnicPro.request=(o,ok,fail)=>{
      if(o.url!=='ask-posnic/reports/payment-reminders/verify')return original(o,ok,fail);
      const {signature}=JSON.parse(o.data);
      const i=view.draftChecks.indexOf(signature);
      ok({type:'success',data:{signature,customerId:view.customerIds[i],row:view.rows[i]}});
    };
  },reminders);
  await ask('Review reminders',{answer:'Check drafts.',scope:{branch_id:'test-outlet'},presentation:reminders});
  const pages='[aria-label="Reminder drafts pages"]';
  const search='input[aria-label="Search Reminder drafts"]';
  await page.click(pages+' button:last-child');
  assert.equal(await page.$$eval('.assist-draft-text',cells=>cells.length),1);
  await page.type(search,'missing');
  assert.equal(await page.$$eval('.assist-draft-text',cells=>cells.length),0);
  await page.keyboard.press('Escape');
  assert.equal(await page.$$eval('.assist-draft-text',cells=>cells.length),10);
  await page.type(search,'INR 10');
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async v=>{window.copied=v;}}}));
  await page.click('.assist-draft-text button');
  assert.equal(await page.evaluate(()=>window.copied),'Draft 10');
  await page.evaluate(()=>{window.copied=null;window.PosnicPro.local.get=()=> 'another-outlet';});
  await page.click('.assist-draft-text button');
  assert.equal(await page.evaluate(()=>window.copied),null);
  await page.evaluate(()=>{window.PosnicPro.local.get=k=>k==='branch_id_set'?'test-outlet':null;});
  const bill={lines:[{item_name:'Tea',qty:1,unit_price:42.5}],customer:'Walk-in',currency:'INR',tax:0,total:42.5,currencyDigits:2};
  await ask('Review cash receipt',{cash_review:'abcdefabcdefabcdefabcdef',receipt_summary:bill});
  assert.equal(await page.$$eval('.assist-cash-choices',els=>els.length),1);
  const cashInput='.assist-cash-tender input',confirmCash='button[aria-label="Confirm cash received"]';
  assert.equal(await page.$eval(confirmCash,b=>b.disabled),false,'untouched cash defaults to exact');
  for(const [value,allowed,output] of [
   ['42.499',false,/decimal places/],['43.000',false,/decimal places/],
   ['1e2',false,/decimal places/],['42.49',false,/Balance due.*0.01/],
   ['42.50',true,/Change due.*0.00/],['50',true,/Change due.*7.50/],['',false,/Enter the amount received or choose Exact cash/]
  ]){
   await page.$eval(cashInput,(input,v)=>{input.value=v;input.dispatchEvent(new Event('input',{bubbles:true}));},value);
   assert.equal(await page.$eval(confirmCash,b=>!b.disabled),allowed,value);
   assert.match(await page.$eval('.assist-cash-tender output',e=>e.textContent),output);
   const cash=await page.accessibility.snapshot({root:await page.$(cashInput),interestingOnly:false});
   assert.equal(cash.name,'Cash received · INR');
   assert.match(cash.description || '',output);
  }
  for(const [i,patch] of [{lines:[]},{lines:[null]},{total:null},{currencyDigits:125}].entries()){
   await ask('Incomplete cash receipt '+i,{cash_review:'abcdefabcdefabcdefabcdef',receipt_summary:{...bill,...patch}});
   assert.equal(await page.$$eval('.assist-cash-choices',els=>els.length),0);
  }
  const split={methods:['Cash','Card'],review:'abcdefabcdefabcdefabcdef:0',total:42.5,currency:'INR',digits:2};
  for(const [i,patch] of [{methods:[]},{methods:['Cash','Cash']},{digits:125},{total:null},{review:''}].entries()){
   await ask('Incomplete payment '+i,{answer:'Review payment details.',split_amounts:{...split,...patch}});
   assert.equal(await page.$$eval(form,els=>els.length),0);
  }
  await ask('Split payment',{answer:'Enter the amounts.',split_amounts:split});
  const fields=await page.$$(form+' input');
  assert.equal(fields.length,2);
  await fields[0].focus();
  await page.keyboard.type('42.50');
  await page.keyboard.press('Tab');
  assert.ok(await fields[1].evaluate(input=>input===document.activeElement));
  await capture(await page.$(form),'Tender-missing.png');
  assert.match(await page.$eval(form+' [role=status]',el=>el.textContent),/Card.*greater than zero/i);
  const missing=await page.accessibility.snapshot({root:fields[1],interestingOnly:false});
  assert.equal(missing.name,'Card');
  assert.match(missing.description,/greater than zero/i);
  assert.equal(await fields[1].evaluate(el=>el.getAttribute('aria-invalid')),'true');
  await page.keyboard.type('2');
  assert.equal(await fields[1].evaluate(el=>el.getAttribute('aria-invalid')),'false');
  assert.match(await page.$eval(form+' [role=status]',el=>el.textContent),/Over by INR 2.00/);
  assert.equal(await page.$eval(form+' button',el=>el.disabled),true);
  for (const [first,second] of [['20.004','22.496'],['2e1','22.50'],['20.000','22.50']]){
   await page.$$eval(form+' input',(inputs,values)=>inputs.forEach((el,i)=>{el.value=values[i];el.dispatchEvent(new Event('input',{bubbles:true}));}),[first,second]);
   assert.equal(await page.$eval(form+' button',b=>b.disabled),true,first);
   assert.match(await page.$eval(form+' [role=status]',s=>s.innerText),/Cash.*2 decimal places/i);
  }
  await page.$$eval(form+' input',inputs=>inputs.forEach(el=>{el.value='';el.dispatchEvent(new Event('input',{bubbles:true}));}));
  await fields[0].type('20');await fields[1].type('21.50');
  assert.match(await page.$eval(form,e=>e.innerText),/Remaining INR 1.00/);
  assert.equal(await page.$eval(form+' button',e=>e.disabled),true);
  await fields[1].focus();await page.keyboard.down('Control');await page.keyboard.press('a');await page.keyboard.up('Control');await page.keyboard.press('Backspace');await fields[1].type('22.50');
  assert.equal(await page.$eval(form+' button',e=>e.disabled),false);
  const corrected=await page.accessibility.snapshot({root:fields[1],interestingOnly:false});
  assert.equal(corrected.description,'Remaining INR 0.00');
  await capture(await page.$(form),'Presentation-split-form.png');
  await page.evaluate(()=>{window.reply={answer:'Split submitted for review.'}});
  await page.keyboard.press('Tab');
  assert.ok(await page.$eval(form+' button',el=>el===document.activeElement));
  await page.keyboard.press('Enter');
  await page.waitForFunction(()=>window.prompts.at(-1)?.question==='Split 20.00 Cash and 22.50 Card');
  assert.equal(await page.evaluate(()=>window.prompts.at(-1).cart_review),split.review);
  const transcript=await page.$eval(panel,e=>e.innerText);
  assert.doesNotMatch(transcript,/TypeError|Cannot read|\.map is not|NaN|Invalid count value/);
  await capture(await page.$(panel),'Presentation-controls.png');
  const trends=require(path.join(root,'api/src/services/ask-posnic-trends.service'));
  const daily=trends.answer([1,2,3,5,6,7].map((day,i)=>({
    label:'2026-12-0'+day,amount:[1410,1820,1210,1610,0,2104.5][i],transactions:i+1,currency:'INR',digits:2
  })),'day','this_week','Asia/Kolkata');
  await ask('Show daily sales this week',daily);
  const trend=(await page.$$(card)).at(-1);
  const readout=()=>trend.$eval('.assist-trend-nav [role=status]',e=>e.innerText);
  assert.equal(await trend.$$eval('polyline',lines=>lines.length),2);
  assert.match(await readout(),/2026-12-07.*2,104\.50.*Transactions · 6/s);
  const previous=await trend.$('[aria-label="Previous data point"]');
  await previous.click();
  assert.match(await readout(),/2026-12-06.*0\.00/s);
  await page.keyboard.press('Home');
  assert.equal(await previous.evaluate(el=>el.getAttribute('aria-disabled')),'true');
  await page.keyboard.press('ArrowRight');
  assert.match(await readout(),/2026-12-02.*1,820\.00/s);
  await (await trend.$('[aria-label="Next data point"]')).click();
  assert.match(await readout(),/2026-12-03/);
  const first=await trend.$eval('circle:first-of-type',el=>{
   const p=new DOMPoint(el.cx.baseVal.value,el.cy.baseVal.value).matrixTransform(el.getScreenCTM());
   return {x:p.x,y:p.y};
  });
  await page.touchscreen.tap(first.x,first.y);
  assert.match(await readout(),/2026-12-01/);
  await previous.focus();
  await page.keyboard.press('End');
  await page.click('[data-do=expand]');
  for(const width of [390,768,1280]){
   await page.setViewport({width,height:1200});
   await trend.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
   await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
   assert.ok(await trend.evaluate(el=>[el,...el.querySelectorAll('.assist-data-pane,.assist-trend,.assist-trend-nav')].every(n=>n.scrollWidth<=n.clientWidth+1)));
   await capture(trend,'Trend-daily-'+width+'.png');
  }
  async function switchView(mode){
   const toggle=await trend.$('[data-display="'+mode+'"]');
   await toggle.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
   await toggle.click();
   assert.equal(await toggle.evaluate(el=>el.getAttribute('aria-pressed')),'true');
  }
  await previous.click();
  await switchView('area');
  assert.match(await readout(),/2026-12-06.*0\.00/s);
  const bands=await trend.$$eval('polygon',nodes=>nodes.map(node=>Array.from(node.points,p=>[p.x,p.y])));
  assert.equal(bands.length,2);
  for(const [i,shape] of bands.entries()){
   assert.equal(shape.length,5);
   assert.deepEqual(shape[0],[shape[1][0],128]);
   assert.deepEqual(shape.at(-1),[shape.at(-2)[0],128]);
   for(const [j,[x,y]] of shape.slice(1,-1).entries()){
    assert.ok(Math.abs(x-(8+304*(i*4+j)/6))<0.001);
    assert.ok(Math.abs(y-(128-120*daily.presentation.rows[i*3+j][1]/2104.5))<0.001);
   }
  }
  assert.ok(bands[0].at(-1)[0]<bands[1][0][0]);
  await switchView('scatter');
  assert.equal(await trend.$('polygon, polyline'),null);
  const dots=await trend.$$eval('circle',nodes=>nodes.map(dot=>[dot.cx.baseVal.value,dot.cy.baseVal.value]));
  assert.equal(dots.length,6);
  for(const [i,[x,y]] of dots.entries()){
   assert.ok(Math.abs(x-(8+304*(i+1)/6))<0.001);
   assert.ok(Math.abs(y-(128-120*daily.presentation.rows[i][1]/2104.5))<0.001);
  }
  assert.match(await readout(),/2026-12-06/);
  await switchView('table');
  assert.deepEqual(await trend.$$eval('tbody tr',rs=>rs.map(r=>r.cells[0].textContent)),daily.presentation.rows.map(r=>r[0]));
  await switchView('chart');
  assert.equal(await trend.$('polygon'),null);
  assert.match(await readout(),/2026-12-06/);
  await ask('Hourly sales',{answer:'Hours',presentation:{...report,timeAxis:'hour',rows:[['07:00',0],['10:00',0]]}});
  const hourly=(await page.$$(card)).at(-1);
  assert.equal(await hourly.$('[data-display="area"]'),null);
  assert.equal(await hourly.$$eval('polyline',lines=>lines.length),0);
  assert.match(await hourly.evaluate(el=>el.innerText),/omitted hours/);
  const monthly={...report,currency:'INR',timeAxis:'month',rows:[['2026-10',100],['2026-11',120]],
   projection:{month:'2027-01',value:'111.00',low:'103.00',high:'119.00'}};
  const priorCards=(await page.$$(card)).length;
  await ask('Sales outlook',{answer:'Forecast',presentation:monthly});
  assert.equal((await page.$$(card)).length,priorCards);
  const outlook=require('../../src/services/ai-assist-sales-forecast');
  const months=outlook.range('UTC',new Date('2026-12-15T00:00Z'));
  const sales=[300,310,310,300,310,308].map((amount,i)=>({
   label:new Date(Date.UTC(2026,5+i,1)).toISOString().slice(0,7),
   amount,transactions:1,currency:'INR',digits:2
  }));
  await ask('Sales outlook',{...outlook.answer(sales,months,'UTC'),intent:'sales_forecast',period:months.target});
  const forecast=(await page.$$(card)).at(-1);
  assert.equal(await forecast.$$eval('.assist-trend circle',nodes=>nodes.length),6);
  assert.equal(await forecast.$$eval('.assist-trend path',nodes=>nodes.length),2);
  assert.equal(await forecast.$('[data-display="area"]'),null);
  const point=()=>forecast.$eval('.assist-trend-nav',el=>el.innerText);
  assert.match(await point(),/2027-01 forecast.*304\.73.*320\.73/s);
  await forecast.$eval('.assist-trend-nav button',el=>el.focus());
  await page.keyboard.press('ArrowLeft');
  assert.match(await point(),/2026-11.*308/s);
  await page.keyboard.press('End');
  assert.match(await point(),/2027-01 forecast/);
  await ask('Invalid date',{answer:'Invalid date',presentation:{...report,rows:[['2026-02-30',1],['2026-03-05',2]]}});
  assert.equal(await (await page.$$(card)).at(-1).$('.assist-trend'),null);
  assert.equal(await (await page.$$(card)).at(-1).$('[data-display="area"]'),null);
  await ask('Loss',{answer:'Loss',presentation:{...report,timeAxis:'month',rows:[['2026-02',-12],['2026-03',20]]}});
  const loss=(await page.$$(card)).at(-1);
  assert.equal(await loss.$('[data-display="area"]'),null);
  assert.equal(await loss.$$eval('polyline',lines=>lines.length),1);
  const pair={...report,timeAxis:'month',columns:['Month','Sales','Bills'],scatterColumn:2};
  for(const counts of [[1,1,1],[0,1,-1],[1,2,null],[1,1.5,2]]){
   await ask('Counts '+counts.join('/'),{answer:'Series',presentation:{...pair,rows:counts.map((n,i)=>['2026-0'+(i+1),20*i,n])}});
   assert.equal(await (await page.$$(card)).at(-1).$('[data-display="scatter"]'),null);
  }
  await ask('Overlapping periods',{answer:'Series',presentation:{...pair,rows:[['2026-01',20,1],['2026-02',40,1],['2026-03',40,1],['2026-04',10,2]]}});
  const overlap=(await page.$$(card)).at(-1);
  await overlap.$eval('[data-display="scatter"]',b=>b.click());
  assert.match(await overlap.evaluate(el=>el.innerText),/points overlap/);
  await overlap.$eval('circle',el=>{
   const p=new DOMPoint(el.cx.baseVal.value,el.cy.baseVal.value).matrixTransform(el.getScreenCTM());
   el.dispatchEvent(new MouseEvent('click',{clientX:p.x,clientY:p.y,bubbles:true}));
  });
  const selected=()=>overlap.$eval('.assist-trend-nav',el=>el.innerText);
  assert.match(await selected(),/2026-01/);
  for(const month of ['2026-02','2026-03']){
   await overlap.$eval('[aria-label="Next data point"]',b=>b.click());
   assert.ok((await selected()).includes(month));
  }
  const series={version:1,title:'Daily revenue',columns:['Date','Revenue'],chartColumn:1,
   stats:[['Revenue','5.00']],timeAxis:'day',currencyDigits:2,
   rows:[['2026-12-01',-5],['2026-12-02',0],['2026-12-03',10]]};
  await ask('Daily net revenue',{answer:'Revenue',presentation:series});
  const dailyCard=(await page.$$(card)).at(-1);
  assert.deepEqual(await dailyCard.$eval('.assist-spark polyline',p=>Array.from(p.points,x=>Math.round(x.y))),[32,23,4]);
  await dailyCard.$eval('[data-display="table"]',el=>el.click());
  const range=await dailyCard.$('.assist-spark input');
  await range.focus();
  await page.keyboard.press('Home');
  await dailyCard.$eval('[data-display="chart"]',el=>el.click());
  assert.equal(await dailyCard.$eval('.assist-trend-nav [role=status]',el=>el.firstChild.textContent),'2026-12-01');
  for(const [i,fields] of [
   {rows:[...series.rows.slice(0,2),['2026-12-04',10]]},
   {rows:[series.rows[0],series.rows[1],['2026-12-03',null]]},
   {rows:series.rows.map(([day])=>[day,0])},
   {rows:series.rows.map(([day,v])=>[day,v,'Partial']),columns:['Date','Revenue','Period']},
   {rows:[series.rows[0],series.rows[0],series.rows[2]]}
  ].entries()){
   await ask('Daily report '+i,{answer:'Revenue',presentation:{...series,...fields}});
   assert.equal(await (await page.$$(card)).at(-1).$('.assist-spark'),null);
  }
  const mix={version:1,title:'Payment breakdown',columns:['Method','Sales (INR)','Share (%)'],
   rows:[['Cash',60,60],['Card',40,40]],currency:'INR',chartColumn:2,composition:true};
  await ask('Payment distribution',{answer:'Payment share',presentation:mix});
  const payment=(await page.$$(card)).at(-1);
  await payment.$eval('[data-display="chart"]',b=>b.click());
  assert.ok(await payment.$('.assist-donut'));
  await payment.$eval('[data-display="pie"]',b=>b.click());
  const wheel=await payment.$('.assist-pie');
  await wheel.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
  const bounds=await wheel.boundingBox();
  await page.mouse.move(bounds.x+10,bounds.y+bounds.height/2);
  const share=()=>payment.$eval('.assist-share-status',el=>el.textContent);
  assert.equal(await share(),'Card · 40% · 40 INR');
  await payment.$eval('.assist-share-keys button',b=>b.focus());
  assert.equal(await share(),'Cash · 60% · 60 INR');
  await page.touchscreen.tap(bounds.x+10,bounds.y+bounds.height/2);
  assert.equal(await share(),'Card · 40% · 40 INR');
  await capture(payment,'Payment-pie.png');
  await payment.$eval('[data-display="chart"]',b=>b.click());
  await capture(payment,'Payment-donut.png');
  await payment.$eval('[data-display="table"]',b=>b.click());
  assert.equal(await payment.$$eval('tbody tr',rs=>rs.length),2);
  for(const n of [null,-1,20,101]){
   await ask('Incomplete payment distribution '+n,{answer:'Payment share',presentation:{...mix,rows:[mix.rows[0],['Card',40,n]]}});
   assert.equal(await (await page.$$(card)).at(-1).$('[data-display="pie"],.assist-donut'),null);
  }
  const grouped={version:1,title:'Results',groupColumns:[1,2],columns:['Measure','Previous','Current'],
   rows:[['Profit',-10,30],['Other',0,0]],currency:'KWD',currencyDigits:3};
  await ask('Compare periods',{answer:'Comparison',presentation:grouped});
  const comparison=(await page.$$(card)).at(-1);
  await comparison.$eval('[data-display="grouped"]',b=>b.click());
  const geometry=await comparison.$$eval('.assist-group-track',tracks=>tracks.map(el=>{
   const bar=el.querySelector('i');
   return [bar.style.left,bar.style.width,el.querySelector('b').style.left];
  }));
  assert.deepEqual(geometry,[['0%','25%','25%'],['25%','75%','25%'],['25%','0%','25%'],['25%','0%','25%']]);
  assert.match(await comparison.$eval('.assist-group-status',el=>el.textContent),/Up 40\.000 KWD/);
  await comparison.$eval('.assist-grouped button:last-of-type',b=>b.click());
  assert.match(await comparison.$eval('.assist-group-status',el=>el.textContent),/Unchanged/);
  for(const [i,fields] of [{groupColumns:[1,1]},{groupColumns:[1,4]},{currencyDigits:6},{rows:[['Loss',null,5]]}].entries()){
   await ask('Invalid series '+i,{answer:'Table only',presentation:{...grouped,...fields}});
   const latest=(await page.$$(card)).at(-1);
   assert.equal(await latest.$('[data-display="grouped"]'),null);
   assert.ok(await latest.$('table'));
  }
 }finally{await browser.close()}
});


if(process.env.TRAFFIC_PROOF) test('hour matrix keeps weekday figures accessible and exports only reconciled counts',async()=>{
 const fs=require('node:fs');
 const {hours,requests}=JSON.parse(fs.readFileSync(process.env.TRAFFIC_PROOF,'utf8'));
 const browser=await puppeteer.launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
 const logs=[];
 try{
  for(const width of [320,375,390,414,768,1024,1280,1440,1920]){
   const {page,ask}=await presentationFixture(browser,{width,height:1040,hasTouch:true});
   const errors=[];page.on('pageerror',err=>errors.push(err.message));
   await page.evaluate(outlet=>{
    window.active=outlet;
    PosnicPro.local.get=k=>k==='branch_id_set'?window.active:null;
    const original=URL.createObjectURL.bind(URL);
    URL.createObjectURL=b=>{b.text().then(csv=>window.csv=csv);return original(b);};
    document.addEventListener('click',e=>{if(e.target.matches('a[download]'))e.preventDefault()});
   },hours.scope.branch_id);
   await ask(requests[1],hours);
   const card=await page.$('.assist-business-report');
   const scans=[];
   if(process.env.ASSIST_AXE_PATH)await page.addScriptTag({path:process.env.ASSIST_AXE_PATH});
   async function scan(element,name){
    if(!process.env.ASSIST_AXE_PATH)return;
    const audit=await element.evaluate(async el=>{
     await Promise.allSettled(el.getAnimations({subtree:true}).filter(a=>a instanceof CSSTransition).map(a=>a.finished));
     const result=await axe.run(el,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa','best-practice']}});
     return {version:axe.version,passed:result.passes.map(x=>x.id),incomplete:result.incomplete.map(x=>x.id),violations:result.violations.map(x=>[x.id,x.nodes[0]?.failureSummary])};
    });
    scans.push({name,...audit});
    assert.deepEqual(audit.violations,[],name);
   }
   const floating=await card.$eval('.assist-hour-scroll',el=>el.scrollWidth-el.clientWidth);
   assert.ok(floating<=1,'floating overflow '+floating);
   await page.setViewport({width,height:1450,hasTouch:true});
   await page.click('[data-do=expand]');
   await card.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
   await capture(card,'Hours-'+width+'.png');
   await scan(card,'heatmap');
   const fit=await card.$eval('.assist-data-pane',el=>({
    overflow:el.scrollWidth-el.clientWidth,
    minimum:Math.min(...[...el.querySelectorAll('td button')].map(b=>b.getBoundingClientRect().width)),
    cells:[...el.querySelectorAll('tbody tr')].map(tr=>[...tr.querySelectorAll('td')].map(td=>td.innerText))
   }));
   assert.ok(fit.overflow<=1&&fit.minimum>=24,JSON.stringify(fit));
   const cell=await card.$('.assist-hour-map button[aria-label^="Monday"]');
   await cell.hover();
   assert.match(await card.$eval('.assist-hour-map [role=status]',el=>el.innerText),/Monday · 00:00/);
   await cell.tap();
   await cell.focus();
   await page.keyboard.press('ArrowRight');
   const next=await page.evaluate(()=>document.activeElement.getAttribute('aria-label'));
   assert.match(next,/Thursday · 00:00/);
   await page.keyboard.press('End');
   assert.match(await card.$eval('.assist-hour-map [role=status]',el=>el.innerText),/Sunday · 23:00/);
   await (await card.$('[data-display="weekdays"]')).tap();
   const detail=await card.$$eval('.assist-hour-details tbody tr',rows=>rows.map(r=>Array.from(r.cells,c=>c.innerText)));
   assert.deepEqual(detail,[['00:00','Monday','1'],['00:00','Thursday','1'],['08:00','Monday','1'],['08:00','Tuesday','1'],['23:00','Sunday','1']]);
   await capture(card,'Details-'+width+'.png');
   await scan(card,'weekdays');
   const download=await card.$('.assist-hour-export button');
   await page.evaluate(()=>window.active='changed');
   await download.click();
   assert.match(await card.$eval('.assist-hour-export small',el=>el.innerText),/Switch to the report outlet/);
   assert.equal(await page.evaluate(()=>window.csv),undefined);
   await page.evaluate(id=>window.active=id,hours.scope.branch_id);
   await download.click();
   await page.waitForFunction(()=>window.csv);
   const csv=await page.evaluate(()=>window.csv);
   assert.equal(csv.trim().split('\n').length,6);
   const rejected=[];
   let dense;
   if(width===320||width===1280){
    const all=structuredClone(hours);
    all.presentation.rows=Array.from({length:24},(_,i)=>[String(i).padStart(2,'0')+':00',7*(i+1)]);
    all.presentation.weekdayCounts=all.presentation.rows.map((_,i)=>Array(7).fill(i+1));
    all.presentation.stats=[['Checkouts',2100],['Peak hourly total',168],['Busiest hours','23:00']];
    await ask('All trading hours',all);
    const full=(await page.$$('.assist-business-report')).at(-1);
    await (await full.$('.assist-hour-map button')).focus();
    await page.keyboard.press('End');
    await page.keyboard.press('ArrowUp');
    dense=await full.$eval('.assist-hour-map',root=>{
      const node=document.activeElement,box=node.getBoundingClientRect();
      const status=root.querySelector('[role=status]');
      const title=status.getBoundingClientRect();
      const pane=root.querySelector('.assist-hour-scroll').getBoundingClientRect();
      const head=root.querySelector('thead').getBoundingClientRect();
      return {total:root.querySelectorAll('button').length,tabStops:[...root.querySelectorAll('button')].filter(b=>b.tabIndex===0).length,
       text:status.innerText,focused:node.getAttribute('aria-label'),visible:head.top>=pane.top-1&&title.bottom<=head.top+1&&box.top>=head.bottom&&box.bottom<=pane.bottom+1&&root.querySelector('.assist-hour-scroll').scrollWidth<=pane.width+1};
    });
    assert.deepEqual(dense,{total:168,tabStops:1,text:'Sunday · 22:00 · 23 checkouts',focused:'Sunday · 22:00 · 23 checkouts',visible:true});
    const colorCell=await full.$('.assist-hour-map td button[aria-label^="Monday · 21:00"]');
    await colorCell.hover();
    dense.hover=await colorCell.evaluate(el=>[getComputedStyle(el).backgroundColor,getComputedStyle(el).color]);
    assert.deepEqual(dense.hover,['rgb(18, 60, 120)','rgb(255, 255, 255)']);
    await capture(full,'Dense-'+width+'.png');
    await scan(full,'all-hours');
    const big=structuredClone(hours);
    big.presentation.rows[0][1]=12346;
    big.presentation.weekdayCounts[0][0]=12345;
    big.presentation.stats=[['Checkouts',12349],['Peak hourly total',12346],['Busiest hours','00:00']];
    await ask('Large hourly count',big);
    const huge=(await page.$$('.assist-business-report')).at(-1);
    const large=await huge.$('.assist-hour-map button[aria-label*="12345"]');
    await large.tap();
    assert.match(await huge.$eval('.assist-hour-map [role=status]',el=>el.innerText),/12345/);
    assert.ok(await huge.$eval('.assist-data-pane',el=>el.scrollWidth<=el.clientWidth+1));
    await capture(huge,'Large-'+width+'.png');
    for(const [label,mutate] of [
      ['duplicate hour',v=>v.rows[1][0]='00:00'],
      ['incorrect total',v=>v.stats[0][1]++],
      ['fraction',v=>v.weekdayCounts[0][0]=0.5],
      ['wrong peak',v=>v.stats[1][1]=8],
      ['missing weekday',v=>v.weekdayCounts[0].pop()],
      ['mismatched hour',v=>v.weekdayCounts[1][1]=3],
      ['out of order',v=>{v.rows.reverse();v.weekdayCounts.reverse()}]
    ]){
     const bad=structuredClone(hours);mutate(bad.presentation);
     const n=(await page.$$('.assist-business-report')).length;
     await ask(label,bad);
     const cards=await page.$$('.assist-business-report');
     assert.equal(cards.length,n+1);
     assert.equal(await cards.at(-1).$('.assist-hour-map,.assist-hour-export,[data-display="weekdays"]'),null,label);
     rejected.push(label);
    }
   }
   assert.deepEqual(errors,[]);
   logs.push({width,floating,fit,next,detail,csv,rejected,errors,dense,scans});
   await page.close();
  }
  if(process.env.ASSIST_CAPTURE_DIR)fs.writeFileSync(path.join(process.env.ASSIST_CAPTURE_DIR,'Hours.json'),JSON.stringify(logs,null,2));
 }finally{await browser.close()}
});

test('daily calendar exposes gaps, zero bills, real dates and all pages across workspace widths',async()=>{
 const fs=require('node:fs');
 const browser=await puppeteer.launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
 try{
  const page=await browser.newPage();
  page.setDefaultTimeout(12000);
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.setViewport({width:768,height:1200,hasTouch:true});
  await page.setContent('<!doctype html><html lang="en"><title>Daily sales</title><body style="font:15px system-ui"></body></html>');
  const asset=file=>path.join(root,'frontend/static',file);
  await page.addStyleTag({path:asset('style/css/modules/ask-posnic.css')});
  await page.addScriptTag({path:asset('script/js/jquery.min.js')});
  const range={start_date:'2024-01-31T00:00:00Z',end_date:'2024-03-05T23:59:59Z'};
  const days=Array.from({length:35},(_,i)=>({label:new Date(Date.parse(range.start_date)+i*86400000).toISOString().slice(0,10),
    amount:i===0?0:i===29?30.25:i+1,transactions:i===29?2:1,currency:'INR',digits:2})).filter((_,i)=>i!==10);
  const trends=require(path.join(root,'api/src/services/ask-posnic-trends.service'));
  const {question,reply}=process.env.CALENDAR_PROOF?JSON.parse(fs.readFileSync(process.env.CALENDAR_PROOF,'utf8')):
    {question:'Sales calendar',reply:trends.answer(days,'day','custom','UTC',range,'Sales calendar')};
  await page.evaluate(response=>{
    window.reply=response;
    window.activeOutlet=response.scope?.branch_id || 'outlet';
    const original=URL.createObjectURL.bind(URL);
    URL.createObjectURL=blob=>{blob.text().then(text=>window.exported=text);return original(blob);};
    document.addEventListener('click',event=>{if(event.target.matches('a[download]'))event.preventDefault();});
    window.PosnicPro={i18n:{t:(_,v)=>v},local:{get:k=>k==='branch_id_set'?window.activeOutlet:null},request:(o,ok)=>{
      const data=o.url==='ask-posnic/access'?{cloud:true,mode:'ask',models:{},voice:false}:o.url==='ask-posnic/ask'?window.reply:{};
      ok({type:'success',data});
    }};
  },reply);
  await page.addScriptTag({path:asset('script/js/core/ai-assist-widget.js')});
  await page.click('#ai-assist-launch');
  await page.type('#ai-assist-chat textarea',question);
  await page.keyboard.press('Enter');
  await page.waitForSelector('.assist-calendar');
  const card=await page.$('.assist-business-report');
  const month=()=>card.$eval('.assist-month-nav strong',el=>el.textContent);
  const output=()=>card.$eval('output',el=>el.textContent);
  await page.click('[data-do=expand]');
  assert.match(await output(),/2024-03-05/);
  await card.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  await capture(card,'Calendar-open.png');
  await (await card.$('[aria-label="Previous month"]')).click();
  assert.match(await output(),/2024-02-29.*30\.25.*Transactions 2/);
  const snapshots=[];
  for(const width of [320,375,390,414,768,1024,1280,1440,1920]){
    await page.setViewport({width,height:1200,hasTouch:true});
    await card.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const layout=await card.evaluate(el=>{
      const buttons=[...el.querySelectorAll('.assist-month-days button')];
      return {width:innerWidth,count:buttons.length,minimum:Math.min(...buttons.map(b=>b.getBoundingClientRect().width)),
        overflow:[el,...el.querySelectorAll('.assist-calendar,.assist-month-days,.assist-data-pane')].some(x=>x.scrollWidth>x.clientWidth+1),
        days:buttons.map(b=>[b.getAttribute('aria-label'),b.dataset.level])};
    });
    assert.equal(layout.count,29);
    assert.ok(!layout.overflow && layout.minimum>=24,JSON.stringify({...layout,days:undefined}));
    const high=await card.$('.assist-month-days button[data-level="high"]');
    await high.hover();
    layout.hover=await high.evaluate(el=>[getComputedStyle(el).backgroundColor,getComputedStyle(el).color]);
    assert.deepEqual(layout.hover,['rgb(32, 84, 168)','rgb(255, 255, 255)']);
    await page.mouse.move(0,0);
    snapshots.push(layout);
    await capture(card,'Calendar-'+width+'.png');
  }
  const crossChecks=[];
  const mode=async name=>(await card.$('[data-display="'+name+'"]')).click();
  for(const width of [320,375,390,414,768,1024,1280,1440,1920]){
    await page.setViewport({width,height:1200,hasTouch:true});
    await mode('chart');
    assert.match(await card.$eval('.assist-trend-nav [role=status]',el=>el.innerText),/2024-02-29/);
    await (await card.$('[aria-label="Previous data point"]')).tap();
    await mode('scatter');
    assert.match(await card.$eval('.assist-trend-nav [role=status]',el=>el.innerText),/2024-02-28/);
    await mode('area');
    assert.match(await card.$eval('.assist-trend-nav [role=status]',el=>el.innerText),/2024-02-28/);
    await mode('calendar');
    assert.match(await output(),/2024-02-28/);
    await (await card.$('.assist-month-days [aria-pressed=true]')).focus();
    await page.keyboard.press('ArrowRight');
    assert.match(await output(),/2024-02-29/);
    const go=await card.$('.assist-inspect-date');
    await go.focus();
    await page.keyboard.press('Enter');
    const row=await card.$eval('tbody .assist-selected-row',el=>({
      cells:Array.from(el.cells,c=>c.innerText),focus:el===document.activeElement,
      headerVisible:el.closest('table').querySelector('thead').getBoundingClientRect().top>=el.closest('.assist-data-pane').getBoundingClientRect().top-1,
      width:innerWidth,overflow:el.closest('.assist-business-report').scrollWidth-el.closest('.assist-business-report').clientWidth
    }));
    assert.ok(row.focus&&row.headerVisible&&row.overflow<=1,JSON.stringify(row));
    assert.deepEqual(row.cells,['2024-02-29','30.25','2']);
    crossChecks.push(row);
    await capture(card,'Inspected-'+width+'.png');
    await mode('calendar');
    assert.match(await output(),/2024-02-29/);
  }
  const gap=await card.$('[data-level="gap"]');
  await gap.tap();
  assert.match(await output(),/2024-02-10.*No recorded data/);
  assert.equal(await card.$eval('.assist-inspect-date',el=>el.disabled),true);
  await mode('chart');
  const missing=await card.$eval('.assist-trend-nav [role=status]',el=>el.innerText);
  assert.match(missing,/2024-02-10.*No recorded data/);
  await capture(card,'Selected-gap.png');
  await (await card.$('[aria-label="Next data point"]')).click();
  assert.match(await card.$eval('.assist-trend-nav [role=status]',el=>el.innerText),/2024-02-11/);
  await mode('calendar');
  const gapAgain=await card.$('[data-level="gap"]');
  await gapAgain.focus();
  await page.keyboard.press('Home');
  assert.match(await output(),/2024-01-31.*0\.00.*Transactions 1/);
  assert.equal(await month(),await page.evaluate(()=>new Intl.DateTimeFormat(undefined,{month:'long',year:'numeric',timeZone:'UTC'}).format(new Date('2024-01-31'))));
  await page.keyboard.press('ArrowRight');
  assert.match(await output(),/2024-02-01/);
  await page.keyboard.press('End');
  assert.match(await output(),/2024-03-05/);
  await (await card.$('.assist-display-options button:last-child')).click();
  const table=[];
  const previous=await card.$('.assist-record-actions button:first-child');
  for(let i=0;i<3&&!await previous.evaluate(el=>el.disabled);i++)await previous.click();
  assert.ok(await previous.evaluate(el=>el.disabled));
  for(let i=0;i<4;i++){
    table.push(...await card.$$eval('tbody tr',rows=>rows.map(r=>r.cells[0].textContent)));
    if(i<3)await (await card.$('.assist-record-actions button:last-child')).click();
  }
  assert.deepEqual(table,days.map(d=>d.label));
  const view=(reply.presentations||[reply.presentation])[0];
  let csv;
  if(process.env.CALENDAR_PROOF){
    const download=await card.$('.assist-calendar-export button');
    await page.evaluate(()=>window.activeOutlet='other');
    await download.click();
    assert.match(await card.$eval('.assist-calendar-export small',el=>el.innerText),/Switch to the report outlet/);
    assert.equal(await page.evaluate(()=>window.exported),undefined);
    await page.evaluate(()=>window.activeOutlet=window.reply.scope.branch_id);
    await download.click();
    await page.waitForFunction(()=>window.exported);
    csv=await page.evaluate(()=>window.exported);
    assert.equal(csv.trim().split('\n').length,35);
    assert.match(csv,/"2024-02-29","30.25","2"/);
    assert.doesNotMatch(csv,/USD|2024-02-10/);
  }
  for(const [i,rows] of [[['2024-02-30',20,1]],[['2024-02-10',2,1],['2024-02-10',3,1]],[['2024-02-10',null,1]],[['2024-02-10',-5,1]]].entries()){
    await page.evaluate(data=>{window.reply=data;},{answer:'Check calendar data',presentation:{...view,rows,paginate:false}});
    const n=await page.$$eval('.assist-business-report',els=>els.length);
    await page.type('#ai-assist-chat textarea','Report '+i);
    await page.keyboard.press('Enter');
    await page.waitForFunction(count=>document.querySelectorAll('.assist-business-report').length>count,{},n);
    const report=(await page.$$('.assist-business-report')).at(-1);
    if(i<3)assert.equal(await report.$('.assist-calendar'),null);
    else{
      await (await report.$('[aria-label="Previous month"]')).click();
      assert.ok(await report.$('[data-level="negative"]'));
    }
  }
  assert.deepEqual(errors,[]);
  if(process.env.ASSIST_CAPTURE_DIR)fs.writeFileSync(path.join(process.env.ASSIST_CAPTURE_DIR,'Calendar-layouts.json'),JSON.stringify({snapshots,table,csv,errors,crossChecks,missing},null,2));
 }finally{await browser.close();}
});

test('purchase budget verifies line amounts, currency precision and controls before rendering',async()=>{
 const browser=await puppeteer.launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
 try{
  const {page,ask}=await presentationFixture(browser);
  await retainReportExchanges(page);
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  const base={intent:'purchase_budget',answer:'Proposed spending',link:'#/purchaseorders',
   scope:{branch_id:'test-outlet',budget:{currency:'INR',limit:5000,fast:false}},
   budget_review:{version:1,snapshot:'a'.repeat(64),products:['a','b'].map(id=>({id:id.repeat(24),supplier:'Market'}))},
   presentation:{version:1,title:'Purchase plan',layout:'stockPlanning',paginate:true,currency:'INR',currencyDigits:2,
    columns:['Item','Need','Buy','Unit cost','Spend','Status'],
    rows:[['Tea',2,2,'10.50','21.00','Covered'],['Milk',3,1,'20.00','20.00','Partial']],
    stats:[['Budget','50.00'],['Estimated spend','41.00'],['Unallocated','9.00'],['Fully covered','1 / 2']]}};
  for(const [name,change] of Object.entries({
   wrongScope:r=>r.scope.branch_id='other',
   duplicate:r=>r.budget_review.products[1].id='a'.repeat(24),
   overBudget:r=>{r.scope.budget.limit=4000;r.presentation.stats[0][1]='40.00'},
   invalidCost:r=>r.presentation.rows[0][3]='—',
   unsafe:r=>r.presentation.rows[0][1]=Number.MAX_SAFE_INTEGER,
   spend:r=>r.presentation.rows[1][4]='21.00',
   precision:r=>r.presentation.currencyDigits=3,
   currency:r=>r.presentation.currency='USD',
   remaining:r=>r.presentation.stats[2][1]='8.00',
   status:r=>r.presentation.rows[1][5]='Covered',
   coverage:r=>r.presentation.stats[3][1]='2 / 2',
   estimate:r=>r.presentation.stats[1][1]='40.00',
   shifted:r=>r.presentation.columns.reverse(),
   missing:r=>delete r.presentation,
   mixed:r=>r.stock_review={},
   unrelated:r=>r.intent='monthly_sales'
  })){
   const r=structuredClone(base);change(r);
   await ask(name,r);
   assert.equal(await page.$('.assist-budget,.assist-business-report,.assist-record-actions'),null,name);
   assert.equal(await page.$eval('.assist-feed',el=>el.innerText.includes('Proposed spending')),false,name);
  }
  for(const [code,digits] of [['JPY',0],['KWD',3]]){
   const r=structuredClone(base);delete r.budget_review;
   const v=r.presentation;
   v.currency=r.scope.budget.currency=code;v.currencyDigits=digits;
   r.scope.budget.limit=50*10**digits;
   v.rows=[['Tea',2,2,(10).toFixed(digits),(20).toFixed(digits),'Covered'],['Milk',1,0,'—',(0).toFixed(digits),'Check cost']];
   v.stats.slice(0,3).forEach((s,i)=>s[1]=[50,20,30][i].toFixed(digits));
   await ask(code,r);
   assert.equal(await page.$('.assist-budget'),null);
   assert.equal((await page.$$('.assist-business-report')).length,code==='JPY'?1:2);
  }
  await ask('adjust',base);
  assert.ok(await page.$('.assist-budget'));
  assert.deepEqual(errors,[]);
 }finally{await browser.close()}
});

test('purchase exports reject missing contracts, malformed views and a mismatched server readback',async()=>{
 const browser=await puppeteer.launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
 try{
  const {page,ask}=await presentationFixture(browser);
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  const view={version:1,title:'Delivery checks',columns:['Order','Supplier'],rows:[['A1','North']]};
  const base={intent:'order_match',answer:'One order.',scope:{branch_id:'test-outlet'},presentation:view};
  const purchase_export={check:'a'.repeat(64),window:'',repeat:false};
  const buttons=()=>page.$$eval('.assist-record-actions button',nodes=>nodes.filter(n=>n.textContent==='Download review CSV').length);
  await ask('Saved order report',base);
  assert.equal(await buttons(),0);
  for(const [i,patch] of [{version:99},{rows:[['A1']]},{rows:[[{},'North']]},{rows:[]}].entries()){
   await ask('Invalid review '+i,{...base,purchase_export,presentation:{...view,...patch}});
   assert.equal(await buttons(),0);
  }
  await page.evaluate(view=>{
   const original=PosnicPro.request;
   window.downloads=0;
   URL.createObjectURL=()=>{window.downloads++;return 'blob:fixture';};
   PosnicPro.request=(o,ok,fail)=>{
    if(o.url!=='ask-posnic/reports/purchase-review')return original(o,ok,fail);
    ok({type:'success',data:{check:JSON.parse(o.data).check,views:[{...view,rows:[['A1','Different supplier']]}]}});
   };
  },view);
  await ask('Current order report',{...base,purchase_export});
  assert.equal(await buttons(),1);
  await page.evaluate(()=>[...document.querySelectorAll('.assist-record-actions button')].find(b=>b.textContent==='Download review CSV').click());
  await page.waitForSelector('.assist-record-actions [data-error=true]');
  assert.equal(await page.evaluate(()=>window.downloads),0);
  assert.match(await page.$eval('.assist-record-actions [data-error=true]',el=>el.innerText),/could not be verified/);
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});
test('draft approvals withhold uncertain outcomes and route the operator to the correct records',async()=>{
 const browser=await puppeteer.launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
 const id='a'.repeat(24),record='b'.repeat(24),other='c'.repeat(24);
 const cases=[
  ['quotation','Approve quotation',{intent:'sale_draft_action',quotation_draft_id:id},
   {type:'sale_draft',output:{quotation:{id:record,quote_id:'Q-009'}}},'#/quotes','Quotation saved.'],
  ['order','Save purchase order draft',{intent:'purchase_line',purchase_action_id:id,purchase_order_count:1,purchase_review:'preview'},
   {type:'purchase_order',output:{purchase_orders:[{id:record,po_id:'PO-010'}]}},'#/purchaseorders','Purchase order draft saved.'],
  ['return','Confirm supplier return',{intent:'purchase_return_review',purchase_action_id:id,purchase_return_token:'preview',link:'#/receivings/'+record+'/return'},
   {type:'purchase_return',output:{purchase_id:record,return_id:other}},'#/receivings','Supplier return recorded.'],
 ];
 const results=[];
 try{
  for(const [name,label,review,completion,href,success] of cases){
   for(const fault of ['valid','empty','different draft','different type','pending','missing record','network','mixed controls','read only',
     ...(name==='return'?['changed credit','changed receipt','wrong quantity','wrong total','wrong operator','expired review']:[]),
     ...(name==='quotation'?['missing envelope','wrong outlet','changed amount','wrong total','wrong tax']:[]),
     ...(name==='order'?['recovered','wrong recovery','missing step','missing resume flag','duplicate records','duplicate numbers','wrong operator','wrong draft ID','expired review','missing envelope','wrong outlet','wrong total','wrong line','wrong quantity','wrong count','resumed subset']:[])]){
    const width=fault==='valid'?768:fault==='missing record'?320:fault==='read only'?1280:440;
    const {page,ask,panel}=await presentationFixture(browser,{width,height:800},fault==='read only'?'read':'ask');
    const errors=[];
    page.on('pageerror',err=>errors.push(err.message));
    const saved={...completion,id,status:'completed'};
    if(fault==='different draft')saved.id=other;
    if(fault==='different type')saved.type='campaign';
    if(fault==='pending')saved.status='executing';
    if(fault==='missing record')saved.output=name==='order'?{purchase_orders:[]}:name==='return'?{purchase_id:other,return_id:record}:{quotation:{quote_id:'Q-009'}};
    if(fault==='duplicate numbers')saved.output={purchase_orders:[...completion.output.purchase_orders,{id:other,po_id:'PO-010 '}]};
    if(fault==='duplicate records')saved.output={purchase_orders:[...completion.output.purchase_orders,...completion.output.purchase_orders]};
    await page.evaluate(({saved,fault,id,other})=>{
     document.body.style.cssText='font:15px system-ui';
     const original=PosnicPro.request;
     window.attempts=0;
     const recovery=['recovered','wrong recovery','missing step','missing resume flag'].includes(fault);
     PosnicPro.request=(o,ok,fail)=>{
       if(o.url==='ask-posnic/actions/'+id && recovery){
         // Completed action status includes an ordered, non-resumable list of saved steps.
         const data={id:fault==='wrong recovery'?other:id,type:'purchase_order',status:'completed',
           remaining:0,expected:1,resumable:false,saved:saved.output.purchase_orders.map((row,step)=>({...row,step}))};
         if(fault==='missing step')delete data.saved[0].step;
         if(fault==='missing resume flag')delete data.resumable;
         return ok({type:'success',data});
       }
       if(o.url!=='ask-posnic/actions/confirm')return original(o,ok,fail);
       window.attempts++;
       if(fault==='network'||recovery)return fail({status:504});
       ok({type:'success',data:fault==='empty'?{}:saved});
     };
    },{saved,fault,id,other});
    const payload={...review,answer:'Review the '+name+' before confirming.'};
    if(name==='return'){
      const presentation={version:1,title:'Return purchase GRN-3',columns:['Item','Return quantity','Return amount'],
        stats:[['Total return credit',fault==='wrong total'?'1.00':'8.00']],rows:[['Tea',fault==='wrong quantity'?3:2,'8.00']]};
      const envelope={type:'purchase_return',draft_id:id,user_id:fault==='wrong operator'?other:'d'.repeat(24),
        branch_id:'test-outlet',expires:fault==='expired review'?1:Date.now()+600000,
        payload:{id:fault==='changed receipt'?other:record,lines:[{item_id:other,return_quantity:2}],
          expected:{digits:2,credits:[800],split:null},review:{answer:payload.answer,presentation}}};
      payload.purchase_return_token=Buffer.from(JSON.stringify(envelope)).toString('base64url')+'.'+'x'.repeat(43);
      if(fault==='changed credit')presentation.rows[0][2]='9.00';
      payload.presentation=presentation;
    }
    if(name==='quotation'){
      // Exercise the public review envelope. Only the isolated API test signs
      // and verifies a real draft. The browser fixture checks displayed data.
      const expires=Date.now()+600000;
      const quote={customer_name:'Walk-in',total:fault==='wrong total'?85:84,tax_total:fault==='wrong tax'?3:4,
        lines:[{item_id:other,item_name:'Tea',qty:2,unit_price:40,tax_type:'exclusive',tax_value:5}]};
      const envelope={type:'sale_draft',draft_id:id,user_id:'d'.repeat(24),payload:quote,branch_id:fault==='wrong outlet'?'different':'test-outlet',expires};
      payload.sale_review=fault==='missing envelope'?'preview':Buffer.from(JSON.stringify(envelope)).toString('base64url')+'.'+'s'.repeat(43);
      if(fault==='changed amount')quote.lines[0].unit_price=42;
      payload.quotation_review={id,type:envelope.type,payload:quote,expires_at:new Date(expires).toISOString()};
    }
    const multiple=['duplicate records','duplicate numbers'].includes(fault);
    if(name==='order'){
      const orders=['Hill Farm','City Drinks'].slice(0,multiple?2:1).map(supplier_name=>({
        supplier_name,order_total_cents:fault==='wrong total'?300:302,
        line_totals_cents:fault==='wrong line'?[100,102]:[101,201],
        items:[{item_id:record,item_name:'Rice',qty_ordered:fault==='wrong quantity'?3:1.005,unit_cost:1},
          {item_id:other,item_name:'Tea',qty_ordered:2,unit_cost:1.005}]
      }));
      const envelope={draft_id:fault==='wrong draft ID'?other:id,user_id:fault==='wrong operator'?other:'d'.repeat(24),
        branch_id:fault==='wrong outlet'?'elsewhere':'test-outlet',expires:fault==='expired review'?1:Date.now()+600000,
        type:'purchase_order',payload:{orders},...(fault==='resumed subset'?{resume_steps:[1]}:{})};
      payload.purchase_order_count=fault==='wrong count'?2:orders.length;
      payload.purchase_review=fault==='missing envelope'?'preview':Buffer.from(JSON.stringify(envelope)).toString('base64url')+'.'+'s'.repeat(43);
      payload.answer='Stale supplier and wrong total 9999';
    }
    if(fault==='mixed controls')payload.setting_review={route:'receipt-auto-print',payload:{enabled:true}};
    await ask('Prepare a '+name,payload);
    const invalid=['changed credit','changed receipt','mixed controls','missing envelope','wrong outlet','changed amount','wrong total','wrong tax','wrong operator','wrong draft ID','expired review','wrong line','wrong quantity','wrong count','resumed subset'].includes(fault);
    if(name==='order' && !invalid){
      assert.doesNotMatch(await page.$eval(panel,el=>el.innerText),/Stale supplier/);
      assert.match(await page.$eval('.assist-supplier-review',el=>el.innerText),/Hill Farm[\s\S]*3[.]02[\s\S]*Rice[\s\S]*1[.]01[\s\S]*Tea[\s\S]*2[.]01/);
    }
    if(name==='quotation' && !invalid)
      assert.match(await page.$eval('.assist-quotation-preview',el=>el.innerText),/84.00 including 4.00 tax/);
    if(invalid){
      assert.equal((await page.$$(panel+' [data-pending-change], [data-pending-setting]')).length,0);
      assert.match(await page.$eval(panel,x=>x.innerText),/could not verify this review/);
    }else if(fault==='read only'){
      const control=await page.waitForSelector(panel+' [data-pending-change]');
      assert.ok(await control.evaluate(x=>x.disabled));
      await control.evaluate(x=>x.click());
      assert.ok(!await page.$eval(panel,(x,text)=>x.innerText.includes(text),success));
    }else{
      const button=await page.waitForSelector(panel+' [data-pending-change]');
      assert.equal(await button.evaluate(x=>x.innerText),multiple?'Save 2 purchase order drafts':label);
      await button.evaluate(x=>{ x.click(); x.click(); });
      if(fault==='recovered'){
        await page.waitForSelector('a[href="#/purchaseorders/'+record+'"]');
        assert.equal(await page.$('.assist-draft-warning'),null);
      }else if(fault==='valid'){
        await page.waitForFunction(text=>document.querySelector('#ai-assist-chat').innerText.includes(text),{},success);
        assert.equal(await page.$('.assist-draft-warning'),null);
      }else{
        const warning=await page.waitForSelector('.assist-draft-warning');
        assert.equal(await warning.$eval('a',el=>el.getAttribute('href')),href);
        assert.ok(await warning.evaluate(el=>el===document.activeElement && el.scrollWidth<=el.clientWidth+1));
        assert.ok(!await page.$eval(panel,(x,text)=>x.innerText.includes(text),success));
      }
      assert.equal((await page.$$(panel+' [data-pending-change]')).length,0);
    }
    const attempts=await page.evaluate(()=>window.attempts);
    assert.equal(attempts,invalid||fault==='read only'?0:1);
    assert.deepEqual(errors,[]);
    const file='Draft-'+name+'-'+fault.replaceAll(' ','-')+'.png';
    await capture(await page.$(panel),file);
    results.push({name,fault,width,attempts,file,text:await page.$eval(panel,x=>x.innerText)});
    await page.close();
   }
  }
  if(process.env.ASSIST_CAPTURE_DIR)require('node:fs').writeFileSync(path.join(process.env.ASSIST_CAPTURE_DIR,'drafts.json'),JSON.stringify(results,null,2));
 }finally{await browser.close();}
});

test('average bill points use the source period and open the correct receipt aggregate',async t=>{
 const browser=await puppeteer.launch({pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN});
 t.after(()=>browser.close());
 const trends=require(path.join(root,'api/src/services/ask-posnic-trends.service'));
 const results=[];
 for(const [width,digits,currency] of [[320,0,'JPY'],[390,2,'INR'],[768,3,'KWD'],[1440,4,'CLF']]){
  const {page,ask}=await presentationFixture(browser,{width,height:920});
  const failures=[];
  page.on('pageerror',e=>failures.push(e.message));
  const factor=10**digits;
  for(const interval of ['day','hour']){
   const labels=interval==='day'?['2026-04-01','2026-04-02','2026-04-03']:['09:00','10:00','11:00'];
   const source=labels.map((label,i)=>({label,amount:[201,0,451][i]/factor,transactions:[2,1,3][i],digits,currency}));
   const intent=interval==='day'?'daily_sales':'hourly_sales';
   const report={intent,...trends.answer(source,interval,'week','UTC')};
   const question='Show sales by '+interval;
   await ask(question,report);
   const card=(await page.$$('.assist-business-report')).at(-1);
   const slider=await card.$('.assist-spark input[aria-label="Average bill by '+interval+'"]');
   assert.ok(slider,interval);
   const samples=[];
   for(const [key,index,amount] of [['Home',0,101],['ArrowRight',1,0],['End',2,150]]){
    await slider.focus();
    await page.keyboard.press(key);
    const readout=await slider.evaluate(el=>el.getAttribute('aria-valuetext'));
    assert.equal(readout,labels[index]+' · '+(amount/factor).toFixed(digits));
    assert.equal(await card.$$eval('.assist-spark input',els=>els.every(e=>e.value===els[0].value)),true);
    samples.push(readout);
   }
   assert.equal(report.presentation.stats[2][1],(109/factor).toFixed(digits));
   await slider.focus();
   await page.keyboard.press('Home');
   await slider.evaluate(el=>el.parentNode.querySelector('button').focus());
   await page.keyboard.press('Enter');
   const selected=await card.$eval('tr.assist-selected-row',tr=>tr.cells[0].textContent);
   assert.equal(selected,labels[0]);
   assert.ok(await card.evaluate(e=>e.scrollWidth<=e.clientWidth+1));
   results.push({width,question,intent,source,headline:report.presentation.stats[2][1],samples,selected});
   if(process.env.ASSIST_CAPTURE_DIR){
    await card.evaluate(e=>e.scrollIntoView({block:'start'}));
    await capture(await page.$('#ai-assist-chat'),'Average-'+interval+'-'+width+'.png');
   }
   const gap=structuredClone(source);
   gap[2].label=interval==='day'?'2026-04-05':'13:00';
   await ask('After a gap',{intent,...trends.answer(gap,interval,'week','UTC')});
   assert.equal(await (await page.$$('.assist-business-report')).at(-1).$('.assist-spark'),null);
   const broken=structuredClone(report);
   broken.presentation.stats[2][1]='999';
   const before=(await page.$$('.assist-business-report')).length;
   await ask('Check again',broken);
   assert.equal((await page.$$('.assist-business-report')).length,before);
  }
  assert.deepEqual(failures,[]);
  await page.close();
 }
 if(process.env.ASSIST_CAPTURE_DIR)require('node:fs').writeFileSync(path.join(process.env.ASSIST_CAPTURE_DIR,'averages.json'),JSON.stringify(results,null,2));
});

test('sparse sales charts preserve missing dates across measures and open the original row',async t=>{
  const browser=await puppeteer.launch({pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN});
  t.after(()=>browser.close());
  const trends=require(path.join(root,'api/src/services/ask-posnic-trends.service'));
  const results=[];
  for(const [width,interval] of [[320,'day'],[390,'hour'],[768,'day'],[1440,'hour']]){
    const {page,ask}=await presentationFixture(browser,{width,height:900});
    const ticks=interval==='day'?['2026-04-01','2026-04-02','2026-04-05']:['09:00','10:00','13:00'];
    const rows=ticks.map((label,i)=>({label,amount:[45.01,30,85][i],transactions:[2,1,4][i],digits:2,currency:'INR'}));
    const report={intent:interval==='day'?'daily_sales':'hourly_sales',...trends.answer(rows,interval,'week','UTC')};
    const question='Show sales by '+interval;
    await ask(question,report);
    const card=await page.waitForSelector('.assist-business-report');
    const read=()=>card.$eval('.assist-trend-nav [role=status]',el=>el.textContent);
    const picker=await card.$('.assist-chart-measure select');
    const row={width,question,available:!!picker,initial:await read()};
    results.push(row);
    if(!picker)continue;
    const set=async value=>{
      await picker.focus();
      await picker.select(value);
      assert.ok(await picker.evaluate(el=>el===document.activeElement));
      return read();
    };
    const timeline=await card.$('.assist-timeline');
    await timeline.focus();
    await page.keyboard.press('ArrowLeft');
    row.gap=await read();
    row.afterChange=await set('average');
    assert.match(row.gap,/No recorded data/);
    assert.equal(row.gap,row.afterChange);
    await card.$eval('.assist-timeline',el=>el.focus());
    await page.keyboard.press('Home');
    row.average=await read();
    assert.ok(row.average.includes('22.51'));
    row.count=await set('bills');
    assert.equal(await card.$eval('.assist-trend-nav strong',el=>el.textContent),'2');
    await card.$eval('[data-display=table]',el=>el.click());
    row.table=await card.$eval('tr.assist-selected-row',tr=>tr.cells[0].textContent);
    assert.equal(row.table,ticks[0]);
    await page.close();
  }
  if(process.env.ASSIST_MEASURE_CHECK)require('fs').writeFileSync(process.env.ASSIST_MEASURE_CHECK,JSON.stringify(results,null,2));
  assert.ok(results.every(r=>r.available));
});

if(process.env.ASSIST_CHART_TRIAL)test('chart geometry from captured API series agrees with all three selected measures',async t=>{
  const fs=require('fs'),dir=process.env.ASSIST_CHART_TRIAL;
  const cases=JSON.parse(fs.readFileSync(path.join(dir,'inputs.json'))).cases;
  const records=fs.readFileSync(path.join(dir,'records.jsonl'),'utf8').trim().split('\n').map(s=>JSON.parse(s));
  const browser=await puppeteer.launch({pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN});
  t.after(()=>browser.close());
  const log=path.join(dir,'geometry.jsonl');
  fs.writeFileSync(log,'',{flag:'wx'});
  for(const c of cases){
    const {page,ask}=await presentationFixture(browser,{width:c.width,height:980});
    const {report,seal,id}=records[c.id-1];
    assert.equal(id,c.id);
    await ask(c.question,report);
    const card=await page.waitForSelector('.assist-business-report');
    const samples={};
    for(const measure of ['sales','bills','average']){
      await card.$eval('.assist-chart-measure select',(el,value)=>{
        el.value=value;
        el.dispatchEvent(new Event('change',{bubbles:true}));
      },measure);
      samples[measure]=await card.evaluate(el=>{
        const svg=el.querySelector('.assist-trend svg');
        const points=shape=>Array.from(shape.points,p=>[p.x,p.y]);
        return {title:svg.getAttribute('aria-label'),overflow:el.scrollWidth-el.clientWidth,
          dots:[...svg.querySelectorAll('circle')].map(d=>[d.cx.baseVal.value,d.cy.baseVal.value,d.textContent]),
          lines:[...svg.querySelectorAll('polyline')].map(points),
          selected:el.querySelector('.assist-trend-nav strong').innerText};
      });
    }
    // A chat card can extend above the scrollport. Use the actual full-screen
    // report so the image includes the selector, chart and current reading.
    await card.$eval('.assist-open-report',b=>b.click());
    await page.waitForSelector('dialog.assist-report-workspace[open]',{visible:true});
    await card.$eval('.assist-chart-measure',el=>el.scrollIntoView({block:'start',behavior:'instant'}));
    const visible=await card.evaluate(el=>{
      const picker=el.querySelector('.assist-chart-measure select');
      const footer=el.querySelector('.assist-trend-nav');
      const shown=node=>{
        const r=node.getBoundingClientRect();
        return r.width>0 && r.height>0 && node.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
      };
      return picker.value==='average' && shown(picker) && shown(footer);
    });
    assert.ok(visible,'Chart and measure selector must both be visible at '+c.width);
    const file='plot-'+id+'.png';
    await page.screenshot({path:path.join(dir,file)});
    await card.$eval('[data-display=table]',b=>b.click());
    const table=await card.$$eval('tbody tr',rows=>rows.map(tr=>[...tr.cells].map(c=>c.innerText)));
    fs.appendFileSync(log,JSON.stringify({id,seal,samples,table,file})+'\n');
    await page.close();
  }
});

test('comparison controls follow selected dates and category ranks without losing source rows',async t=>{
  const browser=await puppeteer.launch({pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN});
  t.after(()=>browser.close());
  const trends=require(path.join(root,'api/src/services/ask-posnic-trends.service'));
  const results=[];
  for(const [width,axis] of [[320,'day'],[390,'hour'],[768,'day'],[1440,'hour']]){
    const {page,ask}=await presentationFixture(browser,{width,height:960});
    const rows=[0,2,5].map((n,i)=>({label:axis==='day'?'2026-04-0'+(n+1):'1'+n+':00',amount:[0,25.25,30.30][i],transactions:i+1,digits:2,currency:'INR'}));
    const report={intent:axis==='day'?'daily_sales':'hourly_sales',...trends.answer(rows,axis,'week','UTC')};
    const question='Show sales by '+axis;
    await ask(question,report);
    const card=await page.waitForSelector('.assist-business-report');
    const modes=await card.$$eval('[data-display]',els=>els.map(e=>e.dataset.display));
    const result={width,question,modes};
    results.push(result);
    if(!modes.includes('compare'))continue;
    const open=async()=>{
      await card.$eval('[data-display=compare]',b=>b.focus());
      await page.keyboard.press('Enter');
    };
    await open();
    const answer=()=>card.$eval('.assist-pair-result',el=>el.innerText);
    result.initial=await answer();
    assert.match(result.initial,/5\.05/);
    assert.match(result.initial,/20\.00%/);
    const selectors=await card.$$('.assist-pair select');
    await selectors[0].select('0');
    result.zero=await answer();
    assert.doesNotMatch(result.zero,/%|NaN|Infinity/);
    await card.$eval('.assist-pair-swap',b=>b.click());
    result.swapped=await answer();
    assert.match(result.swapped,/100\.00%/);
    await card.$eval('.assist-pair-source',b=>b.click());
    result.selected=await card.$eval('tr.assist-selected-row',tr=>tr.cells[0].textContent);
    assert.equal(result.selected,rows[2].label);
    await open();
    assert.equal(await answer(),result.swapped);
    for(const [title,options] of [['Incomplete',{warning:'Partial'}],['Duplicates',{rows:[['Tea',20],['Tea',10]]}],['Invalid',{ranking:{count:2,total:29,start:0}}]]){
      const view={version:1,title,currency:'INR',currencyDigits:2,currencyColumn:1,chartColumn:1,columns:['Category','Sales (INR)'],
        rows:[['Tea',20],['Bread',10]],ranking:{count:2,total:30,start:0},...options};
      await ask(title,{intent:'category_performance',answer:title,presentation:view});
      assert.equal(await (await page.$$('.assist-business-report')).at(-1).$('[data-display=compare]'),null);
    }
    await page.close();
  }
  if(process.env.ASSIST_PAIR_CHECK)require('fs').writeFileSync(process.env.ASSIST_PAIR_CHECK,JSON.stringify(results,null,2));
  assert.ok(results.every(r=>r.modes.includes('compare')));
});

if(process.env.ASSIST_PAIR_TRIAL)test('pair controls from captured API reports retain row identity',async t=>{
  const fs=require('fs'),dir=process.env.ASSIST_PAIR_TRIAL;
  const cases=JSON.parse(fs.readFileSync(path.join(dir,'inputs.json'))).cases;
  const records=fs.readFileSync(path.join(dir,'records.jsonl'),'utf8').trim().split('\n').map(s=>JSON.parse(s));
  const browser=await puppeteer.launch({pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN});
  t.after(()=>browser.close());
  const log=path.join(dir,'pairs.jsonl');
  fs.writeFileSync(log,'',{flag:'wx'});
  for(const c of cases){
    const {page,ask}=await presentationFixture(browser,{width:c.width,height:980});
    const {report,seal,id}=records[c.id-1];
    assert.equal(id,c.id);
    await ask(c.question,report);
    const card=await page.waitForSelector('.assist-business-report');

    const indices=c.pair.map(tick=>{
      const label=c.axis==='category'?c.sales.find(b=>b.tick===tick).name:c.axis==='hour'?String(tick).padStart(2,'0')+':00':new Date(Date.parse(c.start)+tick*86400000).toISOString().slice(0,10);
      return report.presentation.rows.findIndex(r=>r[0]===label);
    });
    assert.ok(indices.every(i=>i>=0));
    await card.$eval('.assist-open-report',b=>b.click());
    await page.waitForSelector('dialog.assist-report-workspace[open]',{visible:true});
    const open=()=>card.$eval('[data-display=compare]',b=>b.click());
    const swap=()=>card.$eval('.assist-pair-swap',b=>b.click());
    await open();
    const selectors=await card.$$('.assist-pair select');
    if(await selectors[1].evaluate(e=>Number(e.value))===indices[0])await swap();
    for(const [side,i] of indices.entries())await selectors[side].select(String(i));
    const read=()=>card.evaluate(el=>({labels:[...el.querySelectorAll('.assist-pair select')].map(s=>s.selectedOptions[0].textContent),
      amounts:[...el.querySelectorAll('.assist-pair-source')].map(b=>b.textContent),result:[...el.querySelector('.assist-pair-result').children].map(e=>e.textContent),overflow:el.scrollWidth-el.clientWidth}));
    const selected=await read();
    const visible=await card.evaluate(el=>{
      const bounds=el.getBoundingClientRect();
      return [...el.querySelectorAll('.assist-pair :is(select,button,.assist-pair-name,.assist-pair-result)')].every(node=>{
        const rect=node.getBoundingClientRect();
        return rect.width>0 && rect.left>=Math.max(0,bounds.left)-1 && rect.right<=Math.min(innerWidth,bounds.right)+1 &&
          (node.matches('select') || node.scrollWidth<=node.clientWidth+1);
      });
    });
    assert.ok(visible,'Clipped comparison '+id);
    await card.$eval('.assist-pair',el=>el.scrollIntoView({block:'center',behavior:'instant'}));
    const file='pair-'+id+'.png';
    await page.screenshot({path:path.join(dir,file)});
    await swap();
    const swapped=await read();
    async function row(){
      await card.$eval('.assist-pair-source',b=>b.click());
      return card.$eval('tr.assist-selected-row',tr=>[...tr.cells].map(c=>c.textContent));
    }
    const tableB=await row();
    await open();
    const restored=await read();
    await swap();
    const tableA=await row();
    fs.appendFileSync(log,JSON.stringify({id,seal,file,visible,selected,swapped,restored,tableA,tableB})+'\n');
    await page.close();
  }
});

test('fractional stock ledger displays the smallest movement without scientific notation',async t=>{
  const browser=await puppeteer.launch({executablePath:process.env.ASSIST_BROWSER_BIN,pipe:true});
  t.after(()=>browser.close());
  for(const width of [320,768,1440]){
    const {page,ask,panel}=await presentationFixture(browser,{width,height:844});
    const reply={intent:'stock_movements',answer:'Stock movements for Herb',presentation:{
      version:1,title:'Stock movements',columns:['Outlet time','Item','Movement','Before','After','Change'],
      rows:[['12/12/26, 14:20','Herb','Transfer Out',2e-9,1e-9,-1e-9]],
      stats:[['Opening balance',2e-9],['Closing balance',1e-9],['Net change',-1e-9]],
    }};
    await ask('Show stock movements for Herb',reply);
    const card=await page.waitForSelector(panel+' .assist-business-report');
    const read=selector=>card.$$eval(selector,els=>els.map(el=>el.textContent.trim()));
    const amounts=['0.000000002','0.000000001','-0.000000001'];
    assert.deepEqual(await read('dd'),amounts);
    assert.deepEqual((await read('tbody td')).slice(-3),amounts);
    assert.ok(await page.$eval(panel,el=>el.scrollWidth<=el.clientWidth+1));
    assert.ok(await card.$eval('.assist-data-pane',el=>el.scrollWidth<=el.clientWidth+1));
    await capture(await page.$(panel),'ledger-'+width+'.png');
    await card.$eval('.assist-open-report',button=>button.click());
    const dialog=await page.waitForSelector('dialog[open] .assist-report-body',{visible:true});
    assert.deepEqual(await dialog.$$eval('tbody td',cells=>cells.map(el=>el.textContent.trim()).slice(-3)),amounts);
    assert.ok(await dialog.$eval('.assist-data-pane',el=>el.scrollWidth<=el.clientWidth+1));
    await capture(await page.$('dialog[open]'),'ledger-full-'+width+'.png');
    await page.click('dialog[open] .assist-report-back');
    await page.waitForSelector('dialog[open]',{hidden:true});
    assert.deepEqual(await read('dd'),amounts);
    await page.close();
  }
});
