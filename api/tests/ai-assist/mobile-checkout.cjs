/* global document, innerHeight, innerWidth, matchMedia, requestAnimationFrame, window */
'use strict';
// Run the exported mobile web client with an isolated login and bootstrap.
// All checkout requests use the suite's short-lived operator on loopback.
const path=require('node:path'),assert=require('node:assert/strict');
module.exports=async({url,branch,nativeFetch,token,onCancel,onShort,onRejected,onInterrupted,onSpreadsheet})=>{
  const browser=await require('puppeteer').launch({headless:true,executablePath:process.env.ASSIST_BROWSER_BIN});
  const refund=process.env.ASSIST_HANDSET_REFUND==='1';
  const reopen=refund&&process.env.ASSIST_REFUND_REOPEN==='1';
  let loseRefund=refund,loseFirstStatus=refund;
  const cart=process.env.ASSIST_HANDSET_CART==='1';
  const recover=process.env.ASSIST_HANDSET_RECOVERY==="1";
  let interrupt=recover;
  const picker=process.env.ASSIST_HANDSET_PICKER==='1';
  const buttons=process.env.ASSIST_HANDSET_BUTTONS==='1';
  const page=await browser.newPage(),trace=[],errors=[];
  await page.setViewport({width:buttons?768:390,height:buttons?1024:844,hasTouch:true,isMobile:true});
  const theme=process.env.ASSIST_HANDSET_THEME;
  if(theme)await page.emulateMediaFeatures([{name:'prefers-color-scheme',value:theme}]);
  page.setDefaultTimeout(7000);
  const shot=async stage=>{
    const name=onSpreadsheet?'Sheet-'+(buttons?'768':'390')+'-'+stage:(reopen?'HandsetResume-':refund?'HandsetRefund-':cart?'HandsetCart-':recover?'HandsetRecovery-':picker?'HandsetPicker-':'HandsetCheckout-')+(buttons?'tablet-':'')+stage;
    const file=path.join(process.env.ASSIST_HANDSET_DIR,name);
    if(process.env.AXE_CORE_PATH){
      if(!await page.evaluate(()=>Boolean(window.axe)))await page.addScriptTag({path:process.env.AXE_CORE_PATH});
      const report=await page.evaluate(async()=>{
        const result=await window.axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}});
        const summarize=list=>list.map(v=>({id:v.id,impact:v.impact,nodes:v.nodes.map(n=>({
          target:n.target,label:document.querySelector(n.target[0])?.getAttribute('aria-label'),
          text:document.querySelector(n.target[0])?.innerText?.slice(0,60),reason:n.failureSummary
        }))}));
        const theme=matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light';
        return {theme,engine:result.testEngine,passes:result.passes.map(v=>v.id),violations:summarize(result.violations),
          incomplete:summarize(result.incomplete),width:innerWidth,height:innerHeight,overflow:document.documentElement.scrollWidth-innerWidth};
      });
      report.icons=await page.evaluate(require('./icon-contrast.cjs'));
      require('node:fs').writeFileSync(file+'.audit.json',JSON.stringify(report,null,2));
      if(stage!=='failure' && process.env.ASSIST_NAV_CHECK==='1'){
        assert.deepEqual(report.violations,[],stage+' accessibility rules');
        assert.equal(report.overflow,0,stage+' horizontal overflow');
        if(theme){
          assert.equal(report.theme,theme);
          assert.ok(report.icons.length>0);
          for(const icon of report.icons)assert.ok(icon.ratio>=3,stage+' '+icon.label+' contrast '+icon.ratio);
        }
      }
    }
    await page.screenshot({path:file+'.png'});
  };
  page.on('pageerror',e=>errors.push(e.message));
  await page.setRequestInterception(true);
  page.on('request',async r=>{
    const u=new URL(r.url()),p=u.pathname;
    if(u.origin===url||u.protocol==='data:'||u.protocol==='blob:')return r.continue();
    if(u.origin!=='https://assist.example')return r.abort();
    const send=(data,status=200)=>r.respond({status,contentType:'application/json',headers:{
      'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'GET, POST, OPTIONS'
    },body:JSON.stringify(data)});
    if(r.method()==='OPTIONS')return send({});
    if(p.endsWith('/runtime-info'))return send({edition:'cloud',apiSchema:1,features:{mobilePosV1:true}});
    if(p.endsWith('/users/kioskMobileLogin'))return send({token:'handset-test'});
    if(p.endsWith('/mobile/v1/bootstrap'))return send({shop:{
      id:'shop1',branchId:String(branch),name:'Test outlet',branchName:'Test outlet',currency:'INR',staffId:'operator',
      staffName:'Test cashier',mode:'training',snapshotVersion:'1',offlineUntil:'2099-01-01T00:00:00.000Z',
      quickTaxBps:0,quickTaxInclusive:true,permissions:{sell:true,quickSale:true,customerWrite:true,itemWrite:true,
      priceOverride:true,manualUpi:true,voidLine:true,receiptPrint:true},upiAccounts:[],
      capabilities:{saleSync:true,devicePairing:false,tillPrint:false,terminal:false,aiAssist:true}
    },items:[]});
    if(!(onSpreadsheet&&/^\/api\/ask-posnic\/files\/(preview|[a-f0-9]{24}\/(confirm|recovery))$/.test(p))&&!/^\/api\/ask-posnic\/(access|ask|receipts\/[a-f0-9]{24}\/refund-(preview|confirm|status)|cash-sales\/(search|preview)|cash-sales\/[a-f0-9]{24}\/(cancel|confirm|status))$/.test(p))return send({},404);
    try{
      // Keep the initial status check offline as well, then recover
      // via Refresh or by reopening the chat without posting a second refund.
      if(loseFirstStatus&&p.endsWith('/refund-status')){
        loseFirstStatus=false;
        trace.push({path:p,body:JSON.parse(r.postData()),interruptedBeforeSend:true});
        return r.abort('failed');
      }
      const drop=interrupt&&p.endsWith('/confirm');
      if(drop)interrupt=false;
      if(buttons&&(drop||(reopen&&loseRefund&&p.endsWith('/refund-confirm')))){
        loseRefund=false;
        trace.push({path:p,body:JSON.parse(r.postData()),interruptedBeforeSend:true});
        return r.abort('failed');
      }
      const res=await nativeFetch(url+p,{method:r.method(),headers:{authorization:'Bearer '+token,
        'x-branch-id':String(branch),'content-type':'application/json'},body:r.postData()});
      const json=await res.json();
      if(!p.endsWith('/access'))trace.push({path:p,body:JSON.parse(r.postData()||'{}'),status:res.status,...(onSpreadsheet?{method:r.method(),code:json.code}:{}),data:json.data??(json.item_picker?{answer:json.message,item_picker:json.item_picker}:picker&&res.status===400?{answer:json.message}:null)});
      if(loseRefund&&!buttons&&res.ok&&p.endsWith('/refund-confirm')){
        loseRefund=false;
        trace.at(-1).lost=true;
        return r.abort('failed');
      }
      if(drop){trace.at(-1).lost=true;return r.abort('failed')}
      if(!res.ok&&!(picker&&res.status===400&&(json.item_picker||json.message?.includes("outlet price is"))))errors.push([p,res.status,json.message]);
      return send(json,res.status);
    }catch(e){errors.push(e.message);return send({},500)}
  });
  const press=async label=>{
    const button=await page.waitForFunction(label=>Array.from(document.querySelectorAll('[role=button],button'))
      .find(b=>b.offsetWidth && b.getAttribute('aria-disabled')!=='true' && (b.getAttribute('aria-label')===label || b.innerText.trim()===label)),{},label);
    await button.asElement().click();
  };
  const input=async(selector,value)=>{
    await page.waitForSelector(selector,{visible:true});
    await page.waitForFunction(s=>{const el=document.querySelector(s);return el&&!el.readOnly&&!el.disabled&&el.value===''}, {},selector);
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))));
    await page.focus(selector);
    await page.keyboard.sendCharacter(value);
    await page.waitForFunction((s,v)=>document.querySelector(s)?.value===v,{},selector,value);
  };
  const visibleReply=async text=>page.waitForFunction(value=>{
    const card=document.querySelector('[data-testid="assist-latest-turn"]');
    return card && Array.from(card.querySelectorAll('*')).some(n=>{
      if(n.childElementCount||!n.innerText?.includes(value))return false;
      const b=n.getBoundingClientRect();
      if(b.top<0||b.bottom>innerHeight||!b.width||!b.height)return false;
      return n.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2));
    });
  },{},text);
  const ask=async q=>{await input('[data-testid="assist-question"]',q);await press('Send')};
  const reviewTotal=async amount=>page.waitForFunction(value=>Array.from(document.querySelectorAll('[data-testid="assist-payment-review"]')).some(card=>card.innerText.split('\n').includes('INR '+value)),{},amount);
  const see=async s=>page.waitForFunction(s=>document.body.innerText.includes(s),{},s);
  try{
    await page.goto(url);
    await press('Connect a local or Community shop');
    await page.click('[data-testid="manual-server"]');
    await input('[data-testid="server-input"]','https://assist.example');
    await page.click('[data-testid="choose-server-next"]');
    await input('[aria-label="Username"]','cashier');
    await input('[aria-label="Password"]','fixture');
    await press('Sign in');
    await page.waitForSelector('[data-testid="open-ai-assist"]',{visible:true});
    const checkTabs=async(label,count)=>{
      const list='[role="tablist"][aria-label="'+label+'"]';
      await page.waitForSelector(list);
      const tabs=list+' [role="tab"]';
      const indices=await page.$$eval(tabs,nodes=>nodes.map(n=>n.tabIndex));
      assert.deepEqual(indices,Array.from({length:count},(_,i)=>i===0?0:-1));
      await page.focus(tabs);
      const actions=[];
      for(const [key,expected] of [['ArrowLeft',count-1],['ArrowRight',0],['End',count-1],['Home',0],['ArrowRight',1]]){
        await page.keyboard.press(key);
        const focused=await page.$$eval(tabs,nodes=>nodes.indexOf(document.activeElement));
        assert.equal(focused,expected,key+' in '+label);
        actions.push({key,focused});
      }
      return {label,indices,actions};
    };
    const keyboard=[];
    if(process.env.ASSIST_NAV_CHECK==='1'){
      keyboard.push(await checkTabs('Sell',2));
      await page.keyboard.press('Enter');
      await page.waitForFunction(()=>document.querySelectorAll('[role="tablist"][aria-label="Sell"] [role="tab"]')[1]?.getAttribute('aria-selected')==='true');
      await page.keyboard.press('Home');
      await page.keyboard.press('Enter');
      await page.waitForFunction(()=>document.querySelector('[role="tablist"][aria-label="Sell"] [role="tab"]')?.getAttribute('aria-selected')==='true');
      const fav='[data-testid="favourites-filter"]';
      assert.equal(await page.$eval(fav,n=>n.getAttribute('aria-pressed')),'false');
      await page.focus(fav);
      for(const state of ['true','false']){
        await page.keyboard.press('Space');
        await page.waitForFunction((s,v)=>document.querySelector(s)?.getAttribute('aria-pressed')===v,{},fav,state);
      }
      await shot('sell');
    }
    await page.click('[data-testid="open-ai-assist"]');
    if(onSpreadsheet){
      const expectedErrors=await onSpreadsheet({page,press,shot,trace});
      assert.deepEqual(errors,expectedErrors??[]);
      return trace;
    }
    if(refund){
      const panel='[data-testid="assist-refund"]';
      const capture=async stage=>{
        await page.$$eval(panel,nodes=>nodes.at(-1).scrollIntoView({block:'center'}));
        await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
        await shot(stage);
      };
      const waitAmount=async n=>page.waitForSelector('[aria-label="Confirm refund · INR '+n+'"]',{visible:true});
      const qty=async(i,v)=>{
        const s='[data-testid="refund-qty-'+i+'"]';
        await page.focus(s);
        await page.keyboard.down('Control');await page.keyboard.press('a');await page.keyboard.up('Control');
        await page.keyboard.sendCharacter(v);
        await page.waitForFunction((s,v)=>document.querySelector(s).value===v,{},s,v);
      };
      const requested=process.env.ASSIST_HANDSET_SELECTED==='1';
      await ask(requested?'Take back two Pepsi from the last sale':'i want full return last sales');
      await waitAmount(requested?'72.00':'301.50');
      await capture('review');
      await press('Edit · Quantity');
      if(requested){
        await page.waitForSelector('[data-testid="refund-qty-1"]');
        assert.deepEqual(await page.$$eval('[data-testid^="refund-qty-"]',els=>els.map(e=>e.value)),['2','0']);
      }
      await qty(0,'6');
      await see('Check quantities.');
      assert.equal(await page.$('[aria-label^="Confirm refund"]'),null);
      assert.ok(await page.$('[aria-label="Review refund"][aria-disabled="true"]'));
      await capture('range');
      if(buttons)await press('Cancel');
      else{
        await qty(0,'2');await qty(1,'0');
        await capture('selection');
        await press('Review refund');
        await waitAmount('72.00');
        await capture('partial');
      }
      await onShort();
      if(!buttons){
        await press('Confirm refund · INR 72.00');
        await see('Refund not verified.');
        await shot('interrupted');
        await onInterrupted();
        if(reopen){
          await press('Close');
          await page.waitForSelector('[data-testid="open-ai-assist"]',{visible:true});
          await page.click('[data-testid="open-ai-assist"]');
        }else await press('Refresh');
        await see('Refund recorded');
        await capture('recovered');
        await onRejected();
        await ask('refund the latest receipt in full');
        await waitAmount('229.50');
        await capture('remaining');
      }
      await press('Confirm refund · INR '+(buttons?'301.50':'229.50'));
      if(buttons&&reopen){
        await see('Refund not verified.');
        await shot('interrupted');
        await onInterrupted();
        await press('Close');
        await page.waitForSelector('[data-testid="open-ai-assist"]',{visible:true});
        await page.click('[data-testid="open-ai-assist"]');
        await see('Confirm refund · INR 301.50');
        assert.equal(await page.evaluate(()=>document.body.innerText.includes('Refund not verified.')),false);
        assert.equal(await page.evaluate(()=>document.body.innerText.split('Review refund').length),2);
        await capture('ready');
        await onRejected();
        await press('Confirm refund · INR 301.50');
      }
      await page.waitForFunction(n=>document.body.innerText.split('Refund recorded').length===n+1,{},buttons?1:2);
      await capture('saved');
      assert.deepEqual(errors,[]);
      return trace;
    }
    if(cart){
      const edit='[data-testid="assist-edit-cart"]',qty=n=>'[data-testid="assist-qty-'+n+'"]',discount='[data-testid="assist-discount"]';
      const replace=async(s,v)=>{
        await page.focus(s);
        await page.keyboard.down('Control');await page.keyboard.press('a');await page.keyboard.up('Control');
        await page.keyboard.sendCharacter(v);
        await page.waitForFunction((s,v)=>document.querySelector(s)?.value===v,{},s,v);
      };
      const add=async(name,code)=>{
        await press('Add item');
        await input('[data-testid="assist-item-search"]',code);
        await press(name+' · '+code);
      };
      if(process.env.ASSIST_HANDSET_MIXED==='1'){
        await ask(buttons?'Sell ५xPepsi and மூன்று Coke for cash':'Sell पाँच Pepsi and Coke × மூன்று for cash');
        await page.waitForSelector(edit);
        await reviewTotal('335.00');
        await shot('parsed');
        await page.click(edit);
        assert.equal(await page.$eval(qty(0),el=>el.value),'5');
        assert.equal(await page.$eval(qty(1),el=>el.value),'3');
      }else{
      await ask('Sell one OATS for cash');
      await page.waitForSelector(edit);
      await input('[data-testid="assist-tender"]','100');
      await page.click(edit);
      await press('Add item · Drink OATS');
      await press('Cancel');
      await page.waitForSelector(edit);
      assert.equal(trace.length,1);
      assert.equal(await page.$eval('[data-testid="assist-tender"]',e=>e.value),'100');
      await page.click(edit);
      await add('Pepsi','PEP');
      await press('Clear · Drink OATS');
      await replace(qty(0),'4');
      await press('Add item · Pepsi');
      await add('Coke','COK');
      await replace(qty(1),'4');
      await press('Remove one · Coke');
      }
      await replace(discount,'101');
      await see('0–100%');
      assert.equal(await page.$('[aria-label="Review cash sale"][aria-disabled="true"]')!==null,true);
      assert.equal(await page.$('[data-testid="assist-question"]'),null);
      await shot('invalid');
      await replace(discount,'10');
      await shot('edit');
      await press('Review cash sale');
      await reviewTotal('301.50');
      await see('Subtotal · INR 335.00');
      await see('Discount · 10% · −INR 33.50');
      const field='[data-testid="assist-tender"]';
      assert.equal(await page.$eval(field,el=>el.value),'');
      await input(field,'500');
      await see('Change · INR 198.50');
      if(process.env.ASSIST_HANDSET_INTERRUPT==='1'){
        await ask('Show sales today');
        await page.waitForSelector('[data-testid="assist-resume-sale"]');
        assert.equal(await page.$(field),null);
        assert.equal(await page.evaluate(()=>document.body.innerText.includes('Cash received')),false);
        const requests=trace.length;
        await ask('yes');
        await page.waitForFunction(()=>document.querySelector('[data-testid="assist-question"]').value==='');
        await see('Return to checkout to confirm payment.');
        assert.equal(trace.at(-1).data.intent,'recent_sales');
        if(process.env.ASSIST_NAV_CHECK==='1'){
          keyboard.push(await checkTabs('Posnic',3));
          assert.ok(await page.$('[data-testid="assist-resume-sale"]'));
          require('node:fs').writeFileSync(path.join(process.env.ASSIST_HANDSET_DIR,'navigation.json'),JSON.stringify(keyboard,null,2));
        }
        await shot('paused');
        await onInterrupted();
        assert.equal(trace.length,requests);
        if(process.env.ASSIST_HANDSET_CORRECT==='1'){
          await ask('Remove one Coke from this sale');
          await reviewTotal('261.00');
          assert.equal(await page.$eval(field,el=>el.value),'');
          await see('Discount · 10% · −INR 29.00');
          await visibleReply('INR 261.00');
          await shot('corrected');
          await onShort();
          await ask('Show sales yesterday');
          await page.waitForSelector('[data-testid="assist-resume-sale"]');
          await visibleReply('Cancel sale');
          await shot('cancel-choice');
          if(buttons)await ask('Please cancel this checkout.');
          else await press('Cancel sale');
          await see('Checkout cancelled.');
          assert.equal(await page.$('[data-testid="assist-resume-sale"]'),null);
          assert.equal(await page.$(field),null);
          await visibleReply('Checkout cancelled.');
          await shot('cancelled');
          assert.deepEqual(errors,[]);
          return trace;
        }
        await press('Resume sale');
        await see('Change · INR 198.50');
        assert.equal(await page.$eval(field,el=>el.value),'500');
        assert.equal(await page.$('[data-testid="assist-resume-sale"]'),null);
      }
      await onShort();
      await shot('review');
      await press('Cash received');
      await see('Sale saved');
      await see('Change · INR 198.50');
      await see('5 × INR 40.00');
      await see('3 × INR 45.00');
      await shot('paid');
      assert.deepEqual(errors,[]);
      return trace;
    }
    if(recover){
      await ask('Sell one OATS for cash');
      await reviewTotal('80.00');
      const amount='[data-testid="assist-tender"]';
      await input(amount,'100.50');
      await see('Change · INR 20.50');
      await shot('review');
      if(buttons)await press('Cash received');
      else await ask('Cash received!');
      const panel='[data-testid="assist-recovery"]';
      await page.waitForSelector(panel,{visible:true});
      await see('Refresh');
      assert.equal(await page.$(amount),null);
      assert.equal(await page.$('[data-testid="assist-question"]'),null);
      assert.equal(trace.length,2);
      await see("Do not charge again.");
      const checkActions=async(expected)=>{
        const actions=await page.$$eval(panel+' [role="button"]',nodes=>nodes.map(n=>{
          const {width,height}=n.getBoundingClientRect();
          return {label:n.getAttribute('aria-label'),width,height,tab:n.tabIndex};
        }));
        assert.deepEqual(actions.map(a=>a.label),['Close',expected]);
        assert.ok(actions.every(a=>a.width>=44 && a.height>=44 && a.tab===0),JSON.stringify(actions));
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth),false);
      };
      await checkActions('Refresh');
      await shot('interrupted');
      if(!buttons){
        const portrait=page.viewport();
        await page.setViewport({...portrait,width:640,height:360});
        await page.waitForFunction(()=>innerWidth===640);
        await page.focus(panel+' [aria-label="Close"]');
        await page.keyboard.press('Tab');
        await page.waitForFunction(()=>document.activeElement.getAttribute('aria-label')==='Refresh');
        await page.evaluate(()=>document.activeElement.scrollIntoView({block:'center'}));
        await page.waitForFunction(()=>{
          const b=document.activeElement.getBoundingClientRect();
          return document.activeElement.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2));
        });
        await checkActions('Refresh');
        await shot('landscape');
        await page.setViewport(portrait);
        await page.waitForFunction(()=>innerWidth===390);
      }
      await onInterrupted();
      await press('Close');
      await page.waitForSelector('[data-testid="open-ai-assist"]',{visible:true});
      await page.click('[data-testid="open-ai-assist"]');
      if(buttons){
        await see('Retry');
        await see('Sale not recorded.');
        await see('Drink OATS');
        await see('1 × INR 80.00');
        await checkActions('Retry');
        await shot('ready');
        assert.equal(trace.length,3);
        assert.equal(trace[2].data.state,'ready');
        await press('Retry');
      }
      await see('Sale saved');
      await see('Cash received · INR 100.50');
      await see('Change · INR 20.50');
      assert.equal(await page.$(panel),null);
      await page.waitForSelector('[data-testid="assist-sale-lines"]',{visible:true});
      await see('Drink OATS');
      await see('1 × INR 80.00');
      await see('Tax · INR 0.00');
      await shot('saved');
      await press('Close');
      await page.waitForSelector('[data-testid="open-ai-assist"]',{visible:true});
      await page.click('[data-testid="open-ai-assist"]');
      await page.waitForSelector('[data-testid="assist-question"]',{visible:true});
      assert.equal(await page.$(panel),null);
      assert.deepEqual(errors,[]);
      return trace;
    }
    if(picker){
      await ask('Sell one OATS for cash');
      await reviewTotal('80.00');
      const tender='[data-testid="assist-tender"]';
      await input(tender,'100.00');
      await see('Change · INR 20.00');
      const addition='Could you add two Diet Coke to my cart for 70 rupees?';
      await ask(addition);
      const selector='[data-testid="assist-item-search"]';
      await page.waitForSelector(selector);
      await see('COLA-2');
      await see('Selling price · INR 85');
      await see('Selling price · INR 70');
      assert.equal(await page.evaluate(()=>[...document.querySelectorAll('[role=button]')].some(b=>b.innerText.trim()==='Cash received')),false);
      await shot('choices');
      await press('Diet Coke Large · COLA-2');
      await see('The outlet price is ₹85.00');
      assert.equal(await page.$(tender),null);
      await page.evaluate(()=>document.querySelector('[aria-label="Resume sale"]').scrollIntoView({block:'center'}));
      await shot('price');
      await press('Resume sale');
      await page.waitForFunction(s=>document.querySelector(s)?.value==='100.00',{},tender);
      assert.equal(await page.$(selector),null);
      await see('Change · INR 20.00');
      await page.evaluate(s=>document.querySelector(s).scrollIntoView({block:'center'}),tender);
      await shot('restored');
      await onRejected();
      assert.equal(trace.length,3);
      await ask(addition);
      await page.waitForSelector(selector);
      await page.focus(selector);
      await page.keyboard.down('Control');await page.keyboard.press('a');await page.keyboard.up('Control');
      await page.keyboard.sendCharacter('COLA-1');
      await page.waitForFunction(()=>!document.body.innerText.includes('COLA-2')&&document.body.innerText.includes('COLA-1'));
      await see('Selling price · INR 70');
      await shot('search');
      await press('Diet Coke Small · COLA-1');
      await reviewTotal('220.00');
      assert.equal(await page.$(selector),null);
      await page.evaluate(()=>document.querySelector('[data-testid="assist-tender"]').scrollIntoView({block:'center'}));
      assert.equal(await page.$eval(tender,el=>el.value),'');
      await shot('review');
      await press('Cash received');
      await see('Sale saved');
      await shot('paid');
      await ask('make sales coke one for cash');
      await page.waitForSelector(selector);
      await page.evaluate(()=>document.querySelector('[data-testid="assist-item-search"]').scrollIntoView({block:'center'}));
      await see('Choose a suggested item');
      await shot('ambiguous');
      await press('Diet Coke Large · COLA-2');
      await reviewTotal('85.00');
      await press('Cancel');
      await see('Checkout cancelled.');
      await shot('cancel');
      assert.deepEqual(errors,[]);
      return trace;
    }
    for(const cancel of [true,false]){
      await ask('Sell one OATS for cash');
      const n=cancel?1:4;
      await reviewTotal('80.00');
      await ask('Add one OATS to the current cart');
      await reviewTotal('160.00');
      assert.equal(await page.evaluate(()=>[...document.querySelectorAll('[role=button]')].filter(b=>b.innerText.trim()==='Cash received').length),1);
      assert.equal(trace[n].body.cart_review,trace[n-1].data.cash_review+':0');
      await page.evaluate(()=>document.querySelector('[aria-label="Cancel"]')?.scrollIntoView({block:"center"}));
      if(!cancel){
        const field='[data-testid="assist-tender"]';
        await input(field,'159.999');
        await see('Enter a valid amount. Maximum decimal places: 2.');
        await page.keyboard.press('Backspace');
        await see('Cash received is less than the total. · INR 0.01');
        const disabled=await page.evaluate(()=>[...document.querySelectorAll('[role=button]')].find(b=>b.innerText.trim()==='Cash received').getAttribute('aria-disabled'));
        assert.equal(disabled,'true');
        await shot('short');
        await ask('Cash received!');
        await page.waitForFunction(()=>!document.querySelector('[data-testid="assist-question"]').value);
        await press('Exact amount');
        await page.waitForFunction(s=>document.querySelector(s).value==='160.00',{},field);
        assert.equal(trace.length,5);
        await onShort();
        await see('Change · INR 0.00');
        await page.focus(field);
        await page.keyboard.down('Control');await page.keyboard.press('a');await page.keyboard.up('Control');
        await page.keyboard.sendCharacter('200.50');
        await see('Change · INR 40.50');
        await page.evaluate(()=>document.querySelector('[aria-label="Cancel"]').scrollIntoView({block:'center'}));
      }
      await shot(cancel?'edit':'confirm');
      if(cancel){
        if(buttons) await ask('cancel');
        else await press('Cancel');
        await see('Checkout cancelled.');await onCancel();
      }
      else{
        if(buttons){
          await press('Not yet');
          await see('Waiting for payment.');
          assert.equal(trace.length,5);
          await shot('waiting');
          await press('Cash received');
        } else await ask('Cash received!');
        await see('Sale saved');
        await see('Cash received · INR 200.50');
        await see('Change · INR 40.50');
        assert.equal(trace[n+1].body.cash_received,'200.50');
      }
      assert.equal(trace[n+1].body.revision,1);
      await shot(cancel?'cancelled':'paid');
    }
    assert.deepEqual(errors,[]);
    return trace;
  }catch(error){
    await shot('failure');
    throw Error(JSON.stringify({errors,focus:await page.evaluate(()=>[document.activeElement.tagName,document.querySelector('[data-testid="assist-question"]')?.value]),text:(await page.evaluate(()=>document.body.innerText)).slice(-750),steps:trace.map(t=>[t.path,t.status])}),{cause:error});
  }finally{await browser.close()}
};
