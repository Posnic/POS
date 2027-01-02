/* global DOMParser, document, getComputedStyle, requestAnimationFrame, window */
'use strict';
// Run from the POS root with AXE_CORE_PATH pointing to axe-core 4.14.1 axe.min.js.
// Isolated widget fixture. No real provider, user, or shop requests are made.
const path=require('node:path'), fs=require('node:fs'),assert=require('node:assert/strict');
const root=process.cwd(), puppeteer=require(path.join(root,'api/node_modules/puppeteer'));
const axe=process.env.AXE_CORE_PATH || require.resolve('axe-core/axe.min.js');
const output=process.env.ASSIST_EVIDENCE_DIR || fs.mkdtempSync(path.join(require('node:os').tmpdir(),'widget-access-'));
fs.mkdirSync(output,{recursive:true});
const results=[];
(async()=>{
 const browser=await puppeteer.launch({headless:'shell',pipe:true});
 try{
 for(const [width,height] of [[320,568],[667,320],[768,1024],[1440,900]]){
 const p=await browser.newPage();
 await p.setViewport({width,height});
 p.setDefaultTimeout(4000);
 await p.setRequestInterception(true);
 p.on('request',r=>r.respond({contentType:'text/html',body:'<!doctype html><html lang="en"><title>Widget check</title><body><main><button id="outside">New sale</button></main></body></html>'}));
 await p.goto('http://localhost/');
 const row={browser:await browser.version(),width,height,errors:[],states:[],checks:{}};
 results.push(row);
 p.on('pageerror',e=>row.errors.push(e.message));
 await p.addScriptTag({path:path.join(root,'frontend/static/script/js/jquery.min.js')});
 await p.addStyleTag({path:path.join(root,'frontend/static/style/css/modules/ask-posnic.css')});
 await p.evaluate(()=>{
 window.PosnicPro={local:{get:k=>k==='branch_id_set'?'fixture':null},i18n:{t:(_,v)=>v},request:(obj,ok,fail)=>{
 const access={cloud:true,mode:'ask',voice:true,models:{standardLabel:'Nova 2 Lite',standardEfforts:['low','medium','high'],canConfigure:true,assigned:[{id:'first',label:'GPT-5.4 mini',provider:'openai'},{id:'22222222222222222222222222222222',label:'Model two',provider:'anthropic',efforts:['low','medium','high']}]}};
 if(obj.url==='ask-posnic/ask'){
   window.sentQuestion=JSON.parse(obj.data);
   return fail({status:503,responseJSON:{message:'Report temporarily unavailable'}});
 }
 ok({type:'success',data:obj.url==='ask-posnic/access'?access:[]});
 }};
 });
 await p.addScriptTag({path:path.join(root,'frontend/static/script/js/core/ai-assist-widget.js')});
 await p.addScriptTag({path:axe});row.axe=await p.evaluate(()=>axe.version);
 const key=k=>p.keyboard.press(k);
 const focus=selector=>p.evaluate(s=>document.activeElement.matches(s),selector);
 const scan=async name=>{
 const data=await p.evaluate(async()=>{
 const panel=document.querySelector('#ai-assist-chat');
 const a=await axe.run(panel,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']},resultTypes:['violations','incomplete']});
 return {incomplete:a.incomplete.map(v=>({id:v.id,nodes:v.nodes.map(n=>({target:n.target,reason:n.failureSummary}))})),violations:a.violations.map(v=>[v.id,v.nodes.map(n=>n.target.join(' '))]),passes:a.passes.length,
 overflow:[panel,...panel.querySelectorAll('header,form,.assist-picker,.assist-tools,.assist-picker-row')].filter(el=>el.clientWidth&&el.scrollWidth>el.clientWidth+2).map(e=>e.className||e.tagName)};
 });
 row.states.push({name,...data});
 await p.screenshot({path:path.join(output,'Access-'+width+'-'+name+'.png')});
 };
 await p.waitForSelector('#ai-assist-launch');
 await p.focus('#ai-assist-launch');await key('Enter');
 await p.waitForSelector('[data-picker=model]:enabled');
 row.checks.open=await focus('textarea');
 row.checks.labels=await p.evaluate(()=>[...document.querySelectorAll('#ai-assist-chat .assist-picker-trigger')].every(button=>
  button.clientWidth>0 && button.scrollWidth<=button.clientWidth+1 && button.scrollHeight<=button.clientHeight+1));
 await p.click('[data-picker=model]');
 await scan('floating');
 // A rotation must keep the search input focused and every result reachable.
 const rotate=async(w,h)=>{
   await p.setViewport({width:w,height:h});
   await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
   const layout=await p.evaluate(()=>{
     const panel=document.querySelector('#ai-assist-chat');
     const menu=panel.querySelector('.assist-picker');
     const rect=menu.getBoundingClientRect();
     const first=menu.querySelector('button.assist-picker-row');
     const last=Array.from(menu.querySelectorAll('button.assist-picker-row')).at(-1);
     return {search:document.activeElement.matches('.assist-picker input'),
       gap:panel.querySelector('.assist-tools').getBoundingClientRect().top-rect.bottom,
       header:rect.top-panel.querySelector('header').getBoundingClientRect().bottom,
       overflow:menu.scrollWidth-menu.clientWidth,
       edges:[rect.top,rect.bottom,first.getBoundingClientRect().top,last.getBoundingClientRect().bottom,last.clientHeight],
       rowsVisible:first.getBoundingClientRect().top>=rect.top && last.getBoundingClientRect().bottom<=rect.bottom};
   });
   row.rotation.push({width:w,height:h,...layout});
   return layout.search && layout.gap>=4 && layout.header>=0 && layout.overflow<=1 && layout.rowsVisible;
 };
 row.rotation=[];
 const rotated=await rotate(width===667?320:667,width===667?568:320);
 row.checks.rotation=await rotate(width,height) && rotated;
 row.checks.floating=await p.evaluate(()=>{
 const popup=document.querySelector('.assist-picker').getBoundingClientRect(),panel=document.querySelector('#ai-assist-chat').getBoundingClientRect();
 return popup.top>=panel.top&&popup.bottom<=panel.bottom&&popup.left>=panel.left&&popup.right<=panel.right;
 });
 await key('Escape');
 await p.click('[data-do=expand]');
 await scan('expanded');
 await p.focus('[data-picker=model]');await key('Enter');
 await scan('models');
 // In Windows contrast themes selection and keyboard focus must remain distinct.
 const session=await p.createCDPSession();
 await session.send('Emulation.setEmulatedMedia',{features:[{name:'forced-colors',value:'active'}]});
 await key('ArrowUp');
 row.checks.contrastTheme=await p.evaluate(()=>{
  const selected=document.querySelector('.assist-picker-row[aria-pressed=true]');
  const focused=document.activeElement;
  const border=window.getComputedStyle(selected), ring=window.getComputedStyle(focused);
  return window.matchMedia('(forced-colors: active)').matches && selected!==focused &&
    border.borderInlineStartStyle==='solid' && parseFloat(border.borderInlineStartWidth)>=4 &&
    ring.outlineStyle==='solid' && parseFloat(ring.outlineWidth)>=2;
 });
 await p.screenshot({path:path.join(output,'Access-'+width+'-contrast.png')});
 await session.send('Emulation.setEmulatedMedia',{features:[]});
 await session.detach();
 row.checks.lastModel=await p.evaluate(()=>document.activeElement.innerText.includes('Model two'));
 await key('ArrowRight');
 await scan('reasoning');
 const onLevel=level=>p.evaluate(value=>document.activeElement.matches('.assist-effort-editor [role=group] button')&&
   document.activeElement.innerText===value,level);
 row.checks.defaultEffort=await onLevel('Default');
 await key('ArrowDown');await key('ArrowDown');
 row.checks.mediumFocus=await onLevel('Medium');
 await key('ArrowLeft');
 row.checks.restoreModelRow=await focus('.assist-picker-row');
 await key('ArrowRight');
 row.checks.discardEffort=await onLevel('Default');
 await key('ArrowUp');
 row.checks.wrapEffort=await onLevel('High');
 await key('Enter');
 row.checks.appliedEffort=await focus('[data-picker=model]');
 await key('Enter');
 await key('Escape');
 row.checks.restore=await focus('[data-picker=model]');
 await key('Enter');
 // Compact names should work without merging version digits or unrelated fields.
 for(const [query,count] of [['gpt5.4mini',1],['open ai gpt5.4',1],['gpt54',0],['miniopenai',0],['nova2',1]]){
   await p.type('.assist-picker input',query);
   const found=await p.evaluate(()=>Array.from(document.querySelectorAll('.assist-picker button.assist-picker-row'),b=>b.querySelector('b').textContent));
   row.checks[query]=found.length===count&&(!count||found[0]===(query==='nova2'?'Nova 2 Lite':'GPT-5.4 mini'));
   await key('Escape');
 }
 await p.type('.assist-picker input','zzzz');
 await scan('empty');
 row.checks.noMatches=await p.evaluate(()=>!!document.querySelector('.assist-picker [role=status]'));
 await key('Escape');
 await p.click('[data-picker=access]');
 await scan('approval');
 row.checks.approvalSelection=await p.evaluate(()=>{
   const rows=Array.from(document.querySelectorAll('.assist-picker button.assist-picker-row'));
   const current=rows.filter(b=>b.getAttribute('aria-pressed')==='true');
   const mark=current[0]?.querySelector(':scope > svg');
   return current.length===1 && current[0]===document.activeElement && !!mark &&
     rows.every(b=>b.getBoundingClientRect().height>=44 &&
       b.querySelector('.assist-choice-icon svg').innerHTML!==mark.innerHTML &&
       b.querySelectorAll(':scope > svg').length===Number(b===current[0]));
 });
 await key('End');
 row.checks.approvalFocus=await p.evaluate(()=>{
   const b=document.activeElement,style=getComputedStyle(b);
   return b.matches('.assist-picker-row[aria-pressed=false]') && style.outlineStyle==='solid' &&
     parseFloat(style.outlineWidth)>=2 && document.querySelector('.assist-picker [aria-pressed=true]')!==null;
 });
 await p.screenshot({path:path.join(output,'Access-'+width+'-approval-focus.png')});
 await key('Escape');
 await p.focus('[data-do=history]');await key('Enter');
 await scan('history');
 await p.keyboard.down('Shift');await key('Tab');await p.keyboard.up('Shift');
 row.checks.drawerFocus=await focus('#assist-drawer *');
 await p.click('#assist-drawer button');
 row.checks.closeDrawer=await focus('textarea');
 await p.focus('[data-do=history]');
 await p.keyboard.down('Shift');await key('Tab');await p.keyboard.up('Shift');
 row.checks.expandedFocus=await focus('#ai-assist-chat *');
 await p.focus('#ai-assist-chat textarea');
 await p.keyboard.type('Show sales today');
 await key('Enter');
 await p.waitForFunction(()=>document.querySelector('.assist-feed').innerText.includes('Report temporarily unavailable'));
 row.checks.modelPayload=await p.evaluate(()=>window.sentQuestion?.assist_model==='22222222222222222222222222222222'&&
   window.sentQuestion.assist_effort==='high'&&window.sentQuestion.question==='Show sales today');
 await scan('failure');
 await p.click('.assist-correction button');
 row.checks.retry=await p.evaluate(()=>document.activeElement.matches('.assist-correction textarea')&&document.activeElement.value==='Show sales today');
 await scan('edit');
 row.checks.actionsVisible=await p.evaluate(()=>[...document.querySelectorAll('.assist-edit-actions button')].every(b=>{const r=b.getBoundingClientRect();return b.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));}));
 await p.click('.assist-edit-actions button:last-child');
 row.checks.cancel=await focus('.assist-correction button');
 await p.focus('#ai-assist-chat textarea');await key('Escape');
 row.checks.exitFull=await focus('[data-do=expand]');
 await key('Escape');row.checks.close=await focus('#ai-assist-launch');
 // Exercise the same module buttons used in inventory counts and settings.
 for(const [module,closeWith] of [['inventoryCounts','Escape'],['settings_write','button']]){
   const html=fs.readFileSync(path.join(root,'frontend/modules',module+'.html'),'utf8');
   await p.evaluate(source=>{
     const button=new DOMParser().parseFromString(source,'text/html').querySelector('button[data-open-assist]');
     button.style.display='';
     document.querySelector('main').append(button);
     button.focus();
   },html);
   await key('Enter');
   await p.waitForSelector('[data-picker=model]:enabled');
   row.checks[module+'Opened']=await focus('#ai-assist-chat textarea');
   if(closeWith==='Escape')await key('Escape');
   else{
     await p.focus('[data-do=close]');
     await key('Enter');
   }
   row.checks[module+'Return']=await focus('button[data-open-assist]');
   await p.screenshot({path:path.join(output,'Access-'+width+'-'+module+'-return.png')});
   await p.focus('button[data-open-assist]');await key('Enter');
   await p.waitForSelector('[data-picker=model]:enabled');
   await p.evaluate(remove=>{
     const entry=document.querySelector('button[data-open-assist]');
     if(remove)entry.remove();else entry.disabled=true;
   },module==='inventoryCounts');
   await key('Escape');
   row.checks[module+'Fallback']=await focus('#ai-assist-launch');
   if(module==='settings_write'){
     await p.evaluate(()=>{document.querySelector('button[data-open-assist]').disabled=false;});
     await p.focus('button[data-open-assist]');await key('Enter');
     await p.waitForSelector('[data-picker=model]:enabled');
     await p.evaluate(()=>{document.querySelector('button[data-open-assist]').hidden=true;});
     await key('Escape');
     row.checks.hiddenFallback=await focus('#ai-assist-launch');
   }
   await p.evaluate(()=>document.querySelector('button[data-open-assist]')?.remove());
 }
 // The schedule shortcut disables its opener during the access check.
 // A stale schedule should request a refresh without preparing any orders.
 await p.evaluate(()=>{
   const review=document.createElement('button');
   review.dataset.reviewReplenishment='';
   review.dataset.outlet='fixture';
   review.textContent='Review replenishment';
   document.querySelector('main').append(review);
   review.focus();
 });
 await key('Enter');
 await p.waitForFunction(()=>document.querySelector('.assist-feed').innerText.includes('Refresh schedules') &&
   !document.querySelector('[data-review-replenishment]').disabled);
 await p.focus('[data-do=expand]');await key('Enter');
 await key('Escape');
 row.checks.reviewExitFull=await focus('[data-do=expand]');
 await key('Escape');
 row.checks.reviewReturn=await focus('[data-review-replenishment]');
 await p.screenshot({path:path.join(output,'Access-'+width+'-review-return.png')});
 await p.focus('#ai-assist-launch');await key('Enter');
 await p.waitForSelector('[data-picker=model]:enabled');
 await key('Escape');
 row.checks.noStaleOpener=await focus('#ai-assist-launch');
 console.log(width,JSON.stringify(row.checks),JSON.stringify(row.states.filter(x=>x.violations.length||x.overflow.length)));
 await p.close();
 }
 } finally{await browser.close();fs.writeFileSync(path.join(output,'Access-check.json'),JSON.stringify(results,null,2));}
 for(const r of results){assert.equal(r.states.length,9);assert.deepEqual(r.errors,[]);assert.ok(Object.values(r.checks).every(Boolean));for(const s of r.states){assert.equal(s.violations.length+s.overflow.length,0);assert.deepEqual(s.incomplete,[]);}}
})().catch(e=>{console.error(e);process.exitCode=1});
