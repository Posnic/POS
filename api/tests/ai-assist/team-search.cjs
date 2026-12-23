/* global axe, window */
'use strict';
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict');
const puppeteer=require('puppeteer');
const root=path.resolve(__dirname,'../../..');
const axePath=process.env.AXE_CORE_PATH||require.resolve('axe-core/axe.min.js');
const dir=process.env.ASSIST_EVIDENCE_DIR;
// Replay the signed-in team report recorded by the full workflow run.
const {team:fresh}=JSON.parse(fs.readFileSync(path.join(dir,'StaffPrecision-repeat.json'),'utf8'));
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
  await p.type('#ai-assist-chat textarea','Compare sales across employees today');
  await p.keyboard.press('Enter');
  const selector='.assist-business-report',search=selector+' input[type=search]';
  const all=fresh.presentations.flatMap(v=>v.rows);
  assert(all.length>500 && all.at(-1)[0]==='Zoe');
  await p.waitForSelector(search);
  assert.equal((await p.$$(selector)).length,1);
  await p.focus(search);
  const inspect=async(name,expected)=>{
   const state=await p.$eval(selector,async e=>{
    const audit=await axe.run(e);
    return {rows:[...e.querySelectorAll('tbody tr')].map(r=>[...r.cells].map(c=>c.innerText)),
      range:e.querySelector('.assist-report-filter [role=status]').innerText,
      violations:audit.violations.map(v=>v.id),overflow:e.scrollWidth>e.clientWidth+2};
   });
   await p.screenshot({path:path.join(dir,'StaffSearch-'+width+'-'+name+'.png')});
   assert.deepEqual(state.rows,expected.map(r=>r.map(String)));
   assert.deepEqual(state.violations,[]);
   assert.equal(state.overflow,false);
   row.states.push({name,...state});
  };
  await inspect('initial',all.slice(0,10));
  await p.click(selector+' .assist-table-pages button:last-child');
  await inspect('next',all.slice(10,20));
  await p.type(search,'Zoe');
  await inspect('last',all.filter(r=>r[0]==='Zoe'));
  await p.keyboard.press('Escape');
  await p.type(search,'Mira KWD');
  await inspect('currency',all.filter(r=>r[0]==='Mira Rana'&&r[1].startsWith('KWD')));
  await p.keyboard.press('Escape');
  await inspect('reset',all.slice(0,10));
  assert.deepEqual(row.errors,[]);
  await p.close();
 }
 fs.writeFileSync(path.join(dir,'StaffSearch-browser.json'),JSON.stringify(results,null,2));
 console.log('Employee report search passed',results.map(r=>r.width));
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
