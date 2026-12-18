/* global DataTransfer, document, window */
'use strict';
// Run from the POS root with AXE_CORE_PATH pointing to axe-core 4.14.1 axe.min.js.
// Isolated widget fixture. No real provider, user, or shop requests are made.
const path=require('node:path'), fs=require('node:fs'),assert=require('node:assert/strict');
const root=process.cwd(), puppeteer=require('puppeteer');
const axe=process.env.AXE_CORE_PATH || require.resolve('axe-core/axe.min.js');
const output=process.env.ASSIST_EVIDENCE_DIR || fs.mkdtempSync(path.join(require('node:os').tmpdir(),'attachment-access-'));
fs.mkdirSync(output,{recursive:true});
const results=[];
(async()=>{
 const browser=await puppeteer.launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN || undefined});
 try{
 const paper=await browser.newPage();
 await paper.setContent('<h1>Lotus Market</h1><p>Invoice 500</p>');
 const pdf=Array.from(await paper.pdf());
 await paper.close();
 for(const [width,height] of [[320,568],[375,667],[390,844],[414,896],[568,320],[844,390],[768,1024],
   [1024,768],[1280,720],[1440,900],[1920,1080]]){
 const p=await browser.newPage();
 await p.setViewport({width,height,hasTouch:width<=1024});
 p.setDefaultTimeout(4000);
 await p.setRequestInterception(true);
 p.on('request',r=>r.respond({contentType:'text/html',body:'<!doctype html><html lang="en"><title>Widget check</title><body><main><button id="outside">New sale</button></main></body></html>'}));
 await p.goto('http://localhost/');
 const theme=width===320||width===844||width===1024||width===1440?'dark':'light';
 await p.addStyleTag({path:path.join(root,'frontend/static/style/css/theme-variables.css')});
 await p.evaluate(theme=>{document.documentElement.dataset.theme=theme;},theme);
 const row={theme,browser:await browser.version(),width,height,errors:[],states:[],checks:{}};
 results.push(row);
 p.on('pageerror',e=>row.errors.push(e.message));
 await p.addScriptTag({path:path.join(root,'frontend/static/script/js/jquery.min.js')});
 await p.addStyleTag({path:path.join(root,'frontend/static/style/css/modules/ask-posnic.css')});
 await p.evaluate(()=>{
 window.PosnicPro={local:{get:k=>k==='branch_id_set'?'fixture':null},i18n:{t:(_,v)=>v},request:(obj,ok,fail)=>{
 const access={cloud:true,mode:'ask',voice:true,models:{standardLabel:'Nova 2 Lite',standardEfforts:['low','medium','high'],canConfigure:true,assigned:[{id:'first',label:'Model one',provider:'openai'},{id:'second',label:'Model two',provider:'anthropic'}]}};
 if(obj.url==='ask-posnic/ask')return fail({status:503,responseJSON:{message:'Report temporarily unavailable'}});
 ok({type:'success',data:obj.url==='ask-posnic/access'?access:[]});
 }};
 });
 await p.addScriptTag({path:path.join(root,'frontend/static/script/js/core/ai-assist-widget.js')});
 await p.addScriptTag({path:axe});row.axe=await p.evaluate(()=>axe.version);
 const key=k=>p.keyboard.press(k);
 const focus=selector=>p.evaluate(s=>document.activeElement.matches(s),selector);
 await p.waitForSelector('#ai-assist-launch');
 await p.focus('#ai-assist-launch');await key('Enter');
 await p.waitForSelector('[data-do=attach]:enabled');
 async function attach(name,type,invalid=false){
    await p.evaluate(async(name,type,invalid,pdf)=>{
      const canvas=document.createElement('canvas');
      const ctx=canvas.getContext('2d');
      ctx.fillStyle='#d9e9ff';ctx.fillRect(0,0,300,150);ctx.fillStyle='#17324d';ctx.font='32px sans-serif';ctx.fillText('Lotus Market',35,85);
      const blob=invalid?'invalid':pdf?new Uint8Array(pdf):await new Promise(cb=>canvas.toBlob(cb));
      const dt=new DataTransfer();
      dt.items.add(new File([blob],name,{type}));
      const chooser=document.querySelector('#ai-assist-chat form input[type=file]');
      chooser.files=dt.files;chooser.dispatchEvent(new Event('change',{bubbles:true}));
    },name,type,invalid,type==='application/pdf'?pdf:null);
 }
 const tab='.assist-file-tabs [role=tab]',active=tab+'[aria-selected=true]';
 async function inspect(name){
   const state=await p.evaluate(async()=>{
     const card=document.querySelector('.assist-local-file');
     const violations=(await axe.run(card)).violations.map(v=>[v.id,v.nodes.map(n=>n.target)]);
     const shown=[...card.querySelectorAll('[role=tabpanel]')].filter(e=>e.getClientRects().length);
     return {violations,panels:shown.map(e=>e.id),selected:card.querySelector('[aria-selected=true]').getAttribute('aria-controls'),
       overflow:[card,...card.querySelectorAll('button,select,input,.assist-file-tabs')].filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+2).map(e=>e.outerHTML.slice(0,90))};
   });
   row.states.push({name,...state});
   await p.screenshot({path:path.join(output,'Attachment-'+width+'-'+name+'.png')});
   assert.deepEqual(state.panels,[state.selected]);
   assert.deepEqual(state.overflow,[]);
   assert.deepEqual(state.violations,[]);
 }
 await attach('Lotus-Market-delivery.png','image/png');
 await p.waitForSelector('.assist-photo');
 row.checks.headerVisible=await p.evaluate(()=>{
   const bounds=document.querySelector('.assist-feed').getBoundingClientRect();
   const header=document.querySelector('.assist-file-header').getBoundingClientRect();
   return header.top>=bounds.top && header.bottom<=bounds.bottom;
 });
 assert(row.checks.headerVisible);
 await p.focus(active);
 await inspect('scan');
 await key('ArrowRight');
 assert(await focus(active));
 await key('Tab');
 assert(await focus('.assist-photo input'));
 await p.keyboard.type('SODA-500');
 await inspect('photo');
 await p.focus(active);await key('End');
 await inspect('draft');
 assert.equal(await p.$$eval('.assist-file-panel:not([hidden]) button',els=>els.length),3);
 await key('ArrowRight');assert(await focus(tab+':first-child'));
 await key('ArrowLeft');assert(await focus(tab+':last-child'));
 await key('Home');await key('ArrowRight');
 assert.equal(await p.$eval('.assist-photo input',el=>el.value),'SODA-500');
 await p.click('.assist-file-header button');assert(await focus('#ai-assist-chat textarea'));
 await attach('unreadable.png','image/png',true);
 await p.waitForFunction(()=>document.body.innerText.includes('This image could not be opened'));
 assert.equal(await p.$$('.assist-local-file').then(cards=>cards.length),0);
 await p.screenshot({path:path.join(output,'Attachment-'+width+'-error.png')});
 await attach('Invoice.pdf','application/pdf');
 await p.waitForSelector('.assist-file-scanner input');
 await p.focus(active);
 await inspect('pdf');
 await key('End');await key('Home');
 assert.equal(await p.$eval('.assist-file-scanner input',e=>e.value),'1');
 assert.deepEqual(row.errors,[]);
 row.checks={...row.checks,keyboard:true,retainedItem:true,removed:true,invalidImageRecovered:true,pdfControls:true};
 await p.close();
 }
 }finally{await browser.close();}
 fs.writeFileSync(path.join(output,'Attachment-workspace.json'),JSON.stringify(results,null,2));
 console.log('Attachment navigation and accessibility passed',results.map(x=>x.width));
})().catch(e=>{console.error(e);process.exitCode=1});
