/* global KeyboardEvent, axe, document, window */
'use strict';
// Exercise the shipped widget with an isolated catalog. No provider requests are made.
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../../..');
const puppeteer=require('puppeteer');
const output=process.env.ASSIST_EVIDENCE_DIR||fs.mkdtempSync(path.join(require('node:os').tmpdir(),'assist-picker-'));
fs.mkdirSync(output,{recursive:true});
const results=[];
(async()=>{
 const browser=await puppeteer.launch({headless:true,executablePath:process.env.ASSIST_BROWSER_BIN});
 try{
  for(const [width,height] of [[320,568],[667,320],[768,1024],[1440,900]]){
   const page=await browser.newPage();
   const row={width,height,browser:await browser.version(),errors:[],reviews:[],tasks:[]};
   results.push(row);
   page.on('pageerror',err=>row.errors.push(err.message));
   await page.setViewport({width,height,hasTouch:true});
   page.setDefaultTimeout(4500);
   await page.setRequestInterception(true);
   page.on('request',r=>r.respond({contentType:'text/html',body:'<!doctype html><html lang="en"><title>Shop</title><main>Shop</main></html>'}));
   await page.goto('http://localhost/');
   const asset=file=>path.join(root,'frontend/static',file);
   await page.addScriptTag({path:asset('script/js/jquery.min.js')});
   await page.addStyleTag({path:asset('style/css/modules/ask-posnic.css')});
   await page.addScriptTag({path:process.env.AXE_CORE_PATH||require.resolve('axe-core/axe.min.js')});
   await page.evaluate(blocked=>{
    if(blocked)Object.defineProperty(window,'sessionStorage',{get(){throw Error('Local storage unavailable');}});
    window.sent=[];
    const assigned=Array.from({length:24},(_,i)=>({id:String(i+1).padStart(32,'0'),label:'Catalog model '+i,provider:'bedrock'}));
    assigned[0].efforts=['low','medium','high'];
    assigned.push({id:'a'.repeat(32),label:'Atlas Mini',provider:'openai',efforts:['low','medium']});
    window.models={standardLabel:'Nova 2 Lite',standardEfforts:['low','medium'],assigned,canConfigure:true,
     shop:[{id:'shop-'+'b'.repeat(32),label:'Atlas Mini',provider:'openai'}]};
    window.PosnicPro={local:{get:k=>k==='branch_id_set'?'test':null},i18n:{t:(_,v)=>v},request:(obj,ok)=>{
     if(obj.url==='ask-posnic/ask'){
      const {question,assist_model,assist_effort}=JSON.parse(obj.data);
      window.sent.push({question,assist_model,assist_effort});
      return ok({type:'success',data:{answer:'Test response'}});
     }
     ok({type:'success',data:obj.url==='ask-posnic/access'?{cloud:true,mode:'ask',models:window.models}:[]});
    }};
   },width===320);
   row.storageBlocked=width===320;
   await page.addScriptTag({path:asset('script/js/core/ai-assist-widget.js')});
   const trigger='[data-picker=model]',search='.assist-picker input',button='.assist-picker button.assist-picker-row';
   const press=k=>page.keyboard.press(k), label=()=>page.$eval(trigger,e=>e.innerText);
   const review=async name=>{
    const state=await page.evaluate(async()=>{
     const panel=document.querySelector('#ai-assist-chat');
     const audit=await axe.run(panel,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']},resultTypes:['violations']});
     const focus=document.activeElement,b=focus.getBoundingClientRect();
     const menu=panel.querySelector('.assist-picker:not([hidden])')?.getBoundingClientRect();
     const gap=menu?panel.querySelector('.assist-tools').getBoundingClientRect().top-menu.bottom:null;
     return {gap,axe:axe.version,violations:audit.violations.map(v=>v.id),passes:audit.passes.length,
      visible:focus.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)),
      overflow:[panel,...panel.querySelectorAll('.assist-picker,.assist-picker-row,.assist-tools')].some(el=>el.scrollWidth>el.clientWidth+2)};
    });
    row.reviews.push({name,...state});
    await page.screenshot({path:path.join(output,'Model-'+width+'-'+name+'.png')});
    assert.ok(state.gap===null || state.gap>=4,JSON.stringify(state));
    assert.deepEqual(state.violations,[]);assert.ok(state.visible&&!state.overflow,JSON.stringify(state));
   };
   const task=async(name,fn)=>{
    await page.evaluate(()=>{window.steps=[];for(const type of ['click','input','keydown']){
     if(!window.tracking)document.addEventListener(type,e=>{
      if(e.type==='keydown'&&!['Enter','Escape','Tab','ArrowDown','ArrowUp'].includes(e.key)&&!(e.ctrlKey&&e.key==='a'))return;
      if(e.type==='click'&&!e.detail)return;
      window.steps.push(e.type==='keydown'?e.key:e.type);
     },true);
    }window.tracking=true;});
    const start=performance.now();
    await fn();
    const steps=await page.evaluate(()=>window.steps);
    row.tasks.push({name,elapsedMs:Math.round(performance.now()-start),steps,completed:true});
   };
   await page.waitForSelector('#ai-assist-launch');await page.click('#ai-assist-launch');
   await page.waitForSelector(trigger+':enabled');
   // An IME owns its navigation keys until text composition finishes.
   const compose=async selector=>{
    await page.focus(selector);
    const events=await page.evaluate(()=>['ArrowDown','Enter','Escape'].map(key=>{
     const target=document.activeElement;
     const allowed=target.dispatchEvent(new KeyboardEvent('keydown',{key,isComposing:true,bubbles:true,cancelable:true}));
     return {key,allowed,focused:document.activeElement===target,visible:!!target.getClientRects().length};
    }));
    row.composition.push({selector,events});
    assert.ok(events.every(e=>e.allowed&&e.focused&&e.visible),JSON.stringify({selector,events}));
   };
   row.composition=[];
   await compose('#ai-assist-chat textarea');
   await page.click(trigger);
   await compose(search);
   await press('Escape');
   await page.click('#ai-assist-chat header [data-do=history]');
   await compose('#assist-drawer input[type=search]');
   await press('Escape');
   assert.equal(await page.evaluate(()=>window.sent.length),0);
   await task('Disambiguate matching accounts',async()=>{
    await page.click(trigger);await page.keyboard.sendCharacter('mini openai');await press('Enter');
    await page.waitForFunction(()=>document.activeElement.matches('.assist-picker-row'));
    assert.equal(await label(),'Nova 2 Lite');
    assert.equal((await page.$$(button)).length,2);
   });
   await review('accounts');
   await task('Select shop account',async()=>{
    await press('ArrowDown');await press('Enter');assert.match(await label(),/^Shop · Atlas Mini/);
   });
   const send=async()=>{await page.click('#ai-assist-chat textarea');await page.keyboard.sendCharacter('Show sales today');await press('Enter');
    await page.waitForFunction(()=>!document.querySelector('#ai-assist-chat form[aria-busy=true]'));};
   await send();
   await task('Recover from empty search and select managed model',async()=>{
    await page.click(trigger);await page.keyboard.sendCharacter('unknown');await press('Enter');
    assert.equal((await page.$$(button)).length,0);
    assert.equal(await page.$eval('.assist-model-status',e=>e.textContent),'No matching models');
    await review('empty');
    await press('Escape');
    assert.ok(await page.$eval(search,e=>e===document.activeElement&&e.value===''));
    assert.equal((await page.$$(button)).length,27);
    await page.keyboard.sendCharacter('atlas-mini');
    assert.equal((await page.$$(button)).length,2);
    await press('ArrowDown');await press('Escape');
    assert.ok(await page.$eval(search,e=>e===document.activeElement&&e.value===''));
    assert.match(await label(),/^Shop · Atlas Mini/);
    await page.keyboard.sendCharacter('posnic atlas');await press('Enter');
    assert.match(await label(),/^Posnic · Atlas Mini/);
   });
   await task('Choose reasoning effort',async()=>{
    await page.click(trigger);
    assert.equal(await page.$eval('.assist-effort legend b',el=>el.textContent),'Atlas Mini');
    assert.ok(await page.$eval('.assist-picker-row[aria-pressed=true]',el=>{
     const b=el.getBoundingClientRect();
     return el.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2));
    }));
    await page.tap('.assist-effort button:last-of-type');
    assert.match(await label(),/medium$/);
   });
   await review('effort');
   await press('Escape');await send();
   await task('Inspect another model without committing it',async()=>{
    await page.click(trigger);await page.keyboard.sendCharacter('nova');
    assert.ok(await page.$eval('.assist-effort',el=>!el.offsetHeight));
    await press('ArrowDown');await press('Tab');
    assert.ok(await page.$eval('.assist-model-effort',el=>el===document.activeElement));
    await press('Enter');
    assert.deepEqual(await page.$$eval('.assist-effort-editor [role=group] button',els=>els.map(el=>el.textContent)),['Default','Low','Medium']);
    await review('choose');
    await press('ArrowDown');await press('Escape');
    assert.ok(await page.$eval('.assist-model-effort',el=>el===document.activeElement));
    assert.equal(await page.$eval(search,e=>e.value),'nova');
    assert.match(await label(),/^Posnic · Atlas Mini · medium$/);
    await press('Escape');await press('Escape');
   });
   await task('Choose a model and its effort together',async()=>{
    await page.click(trigger);await page.keyboard.sendCharacter('nova');await press('ArrowDown');
    await press('ArrowRight');await press('ArrowDown');await press('Enter');
    assert.equal(await label(),'Nova 2 Lite · low');
    assert.ok(await page.$eval(trigger,el=>el===document.activeElement));
    await send();
    await page.click(trigger);await page.keyboard.sendCharacter('atlas');
    assert.equal(await page.$$eval('.assist-model-effort',els=>els.length),1);
    await page.tap('.assist-model-effort');
    assert.equal(await page.$eval('.assist-effort-editor [aria-pressed=true]',e=>e.textContent),'Medium');
    await page.tap('.assist-effort-editor [aria-pressed=true]');
    assert.match(await label(),/^Posnic · Atlas Mini · medium$/);
    await send();
   });
   await task('Select high effort on a supported model',async()=>{
    await page.click(trigger);await page.keyboard.sendCharacter('catalog model 0');
    await page.tap('.assist-model-effort');
    await review('high');
    assert.ok(await page.$eval('.assist-effort-editor',box=>box.scrollHeight<=box.clientHeight+1));
    await page.tap('.assist-effort-editor [role=group] button:last-child');
    assert.equal(await label(),'Catalog model 0 · high');
    await send();
   });
   await task('Back out and reset the selected model to default',async()=>{
    await page.click(trigger);await page.keyboard.sendCharacter('catalog model 0');
    await page.tap('.assist-model-effort');
    await page.tap('.assist-effort-editor > button');
    assert.equal(await label(),'Catalog model 0 · high');
    assert.equal(await page.$eval(search,e=>e.value),'catalog model 0');
    await page.tap('.assist-model-effort');
    await page.tap('.assist-effort-editor [role=group] button:first-child');
    assert.equal(await label(),'Catalog model 0');
    await send();
   });
   await task('Reopen after catalog change',async()=>{
    await page.evaluate(()=>{window.models.assigned=[];window.models.defaultModel=window.models.shop[0].id;});
    await page.click('#ai-assist-chat [data-do=close]');await page.click('#ai-assist-launch');
    await page.waitForSelector(trigger+':enabled');assert.equal(await label(),'Atlas Mini');
   });
   await send();
   row.sent=await page.evaluate(()=>window.sent);
   assert.deepEqual(row.sent.map(r=>[r.assist_model,r.assist_effort]),[['shop-'+'b'.repeat(32),undefined],['a'.repeat(32),'medium'],['standard','low'],['a'.repeat(32),'medium'],['1'.padStart(32,'0'),'high'],['1'.padStart(32,'0'),undefined],['shop-'+'b'.repeat(32),undefined]]);
   assert.deepEqual(row.errors,[]);await page.close();
  }
 }finally{fs.writeFileSync(path.join(output,'Model-tasks.json'),JSON.stringify(results,null,2));await browser.close();}
 console.log('Passed all model selection tasks at four widths.');
})().catch(err=>{console.error(err);process.exitCode=1});
