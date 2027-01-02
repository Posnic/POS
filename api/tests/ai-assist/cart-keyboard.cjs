/* global axe, document, innerHeight, window */
'use strict';
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict');
const puppeteer=require('puppeteer');
const root=path.resolve(__dirname,'../../..');
const axePath=process.env.AXE_CORE_PATH||require.resolve('axe-core/axe.min.js');
const dir=process.env.ASSIST_EVIDENCE_DIR;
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
  await p.evaluate(()=>{
    const tea={item_id:'000000000000000000000001',qty:1,item_name:'Tea',unit_price:10};
    const products=[{id:'000000000000000000000002',name:'Coke Original 330 ml',code:'C-330'},
      {id:'000000000000000000000003',name:'Coke Zero 500 ml',code:'Z-500'}];
    window.calls=[];
    window.PosnicPro={i18n:{t:(_,s)=>s},local:{get:k=>k==='branch_id_set'?'outlet':null},request:(o,ok,fail)=>{
      const data=JSON.parse(o.data||'{}');
      const respond=data=>ok({type:'success',data});
      window.calls.push(o.url);
      if(o.url==='ask-posnic/access')return respond({cloud:true,mode:'ask',voice:false,models:{}});
      if(o.url==='ask-posnic/ask')return respond({cash_review:'abcdefabcdefabcdefabcdef',
        receipt_summary:{lines:[tea],customer:'Walk-in',currency:'INR',tax:0,total:10,currencyDigits:2}});
      if(o.url==='ask-posnic/cash-sales/search'){
        if(data.query==='bad')return fail({status:503,responseJSON:{message:'Search unavailable'}});
        if(data.query==='slow'){window.late=()=>respond({choices:[products[1]]});return;}
        return respond({choices:products.filter(item=>item.name.toLowerCase().includes(data.query))});
      }
      return respond([]);
    }};
  });
  await p.addScriptTag({path:asset('script/js/core/ai-assist-widget.js')});
  await p.addScriptTag({path:axePath});
  const key=k=>p.keyboard.press(k);
  const scan=async name=>{
    const state=await p.evaluate(async()=>{
      const panel=document.querySelector('#ai-assist-chat');
      const a=await axe.run(panel,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']},resultTypes:['violations']});
      const el=document.activeElement,r=el.getBoundingClientRect();
      const message=panel.querySelector('.assist-item-options'),feed=panel.querySelector('.assist-feed').getBoundingClientRect();
      const box=message?.getBoundingClientRect();
      const errorVisible=!message?.innerText.includes('Search unavailable')||
        (box.bottom<=feed.bottom+1&&box.top>=feed.top&&
          [box.top+2,box.bottom-2].every(y=>message.contains(document.elementFromPoint(box.left+box.width/2,y))));
      const targets=[...panel.querySelectorAll('.assist-cart-editor .assist-item-options button')];
      if(targets.some(b=>b.getBoundingClientRect().height<44))throw Error('Cart result below 44 px');
      return {errorVisible,axe:axe.version,violations:a.violations.map(v=>[v.id,v.nodes.map(n=>n.target)]),
        focus:el.getAttribute('aria-label')||el.innerText,visible:el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)),
        overflow:panel.scrollWidth>panel.clientWidth+2||[...panel.querySelectorAll('.assist-cart-editor,.assist-item-options')].some(e=>e.scrollWidth>e.clientWidth+2)};
    });
    row.states.push({name,...state});
    if(dir)await p.screenshot({path:path.join(dir,'Cart-keys-'+width+'-'+name+'.png')});
  };
  await p.click('#ai-assist-launch');
  await p.type('#ai-assist-chat textarea','Sell one tea for cash');
  await key('Enter');
  const add='.assist-record-actions button:last-child',search='.assist-item-search input',opts='.assist-item-options button';
  await p.waitForSelector(add);
  // Simulate a keyboard that changes only the visual viewport, including a pan.
  const cash='.assist-cash-tender input';
  await p.focus(cash);
  await p.evaluate(()=>{
    const view=window.visualViewport;
    Object.defineProperties(view,{
      height:{value:Math.min(350,innerHeight-50),configurable:true},
      offsetTop:{value:20,configurable:true}
    });
    view.dispatchEvent(new Event('resize'));
  });
  await p.keyboard.type('5');
  row.keyboard=[];
  for(const expanded of [false,true]){
    if(expanded){await p.click('#ai-assist-chat [data-do=expand]');await p.focus(cash);}
    const geometry=await p.evaluate(()=>{
      const vv=window.visualViewport;
      vv.dispatchEvent(new Event('scroll'));
      const rect=selector=>document.querySelector('#ai-assist-chat '+selector).getBoundingClientRect();
      return {top:vv.offsetTop,bottom:vv.offsetTop+vv.height,header:rect('header').bottom,
        start:rect('.assist-cash-tender input').top,end:rect('.assist-cash-tender output').bottom,
        composer:rect('form').top,footer:rect('form').bottom};
    });
    row.keyboard.push(geometry);
    assert.ok(geometry.header<=geometry.start && geometry.end<=geometry.composer && geometry.footer<=geometry.bottom+1,JSON.stringify(geometry));
    await scan(expanded?'expanded-tender':'compact-tender');
  }
  await p.evaluate(()=>{
    const vv=window.visualViewport;
    delete vv.height;delete vv.offsetTop;
    vv.dispatchEvent(new Event('resize'));
  });
  assert.equal(await p.$('#ai-assist-chat.assist-reduced-viewport'),null);
  await p.click('#ai-assist-chat [data-do=expand]');
  await p.focus(cash);await key('Backspace');
  await p.focus(add);await key('Enter');
  await p.waitForSelector(search);
  const find=async text=>{
    await p.focus(search);await p.keyboard.down('Control');await key('a');await p.keyboard.up('Control');
    await p.keyboard.type(text);
  };
  await find('coke');await p.waitForSelector(opts);
  await key('Enter');
  assert.equal(await p.$$eval('.assist-cart-row',els=>els.length),1);
  await key('ArrowDown');await key('ArrowDown');
  await scan('search');
  assert.equal(await p.evaluate(()=>document.activeElement.innerText.includes('Coke Zero')),true);
  await key('Escape');
  assert.ok(await p.evaluate(s=>document.activeElement.matches(s),search));
  await key('ArrowUp');await key('Enter');
  await p.waitForSelector('.assist-cart-row:nth-child(2)');
  await scan('added');
  await find('bad');await p.waitForFunction(()=>document.querySelector('.assist-item-options').innerText.includes('unavailable'));
  await scan('failure');
  await find('slow');await p.waitForFunction(()=>!!window.late);
  await find('original');await p.waitForSelector(opts);await p.evaluate(()=>window.late());
  await key('Enter');
  await p.waitForSelector('.assist-cart-row:nth-child(3)');
  row.products=await p.$$eval('.assist-cart-item-name',els=>els.map(e=>e.innerText));
  assert.deepEqual(row.products,['Tea','Coke Zero 500 ml','Coke Original 330 ml']);
  await p.focus('.assist-cart-remove');await key('Enter');
  assert.ok(await p.evaluate(()=>document.activeElement.matches('.assist-cart-remove')));
  await key('Enter');await key('Enter');
  assert.ok(await p.evaluate(s=>document.activeElement.matches(s),search));
  await p.focus('.assist-cart-editor .assist-record-actions button:last-child');await key('Enter');
  assert.ok(await p.evaluate(s=>document.activeElement.matches(s),add));
  row.mutations=await p.evaluate(()=>window.calls.filter(c=>/confirm|approve|preview/.test(c)));
  assert.deepEqual(row.mutations,[]);
  await scan('cancel');
  console.log(width,JSON.stringify(row.states));
  await p.close();
 }
 }finally{await browser.close();if(dir)fs.writeFileSync(path.join(dir,'Cart-keys.json'),JSON.stringify(results,null,2));}
 for(const row of results){
  assert.deepEqual(row.errors,[]);
  for(const state of row.states){assert.deepEqual(state.violations,[]);assert.ok(state.errorVisible&&state.visible&&!state.overflow);}
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
