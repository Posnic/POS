/* global ImageData, HTMLAnchorElement, axe, document, window */
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {openTill}=require('./responsive-checkout.cjs');

// Supplement axe's incomplete checks without changing the card or its styles.
// Only measure visible text over a known solid background. Unsupported paints
// stay unresolved instead of being treated as black text on a white page.
function measureContrast(element) {
  const input=element.matches('input');
  element.scrollIntoView({block:'center',inline:'center',behavior:'instant'});
  const range=document.createRange();
  range.selectNodeContents(element);
  const rects=input?[element.getBoundingClientRect()]:Array.from(range.getClientRects()).filter(r=>r.width && r.height);
  const visible=rects.length>0 && rects.every(r=>[0.1,0.5,0.9].every(x=>
    [0.2,0.8].every(y=>element.contains(document.elementFromPoint(r.left+r.width*x,r.top+r.height*y)))));
  if(!visible)return {error:'Covered text',tag:element.tagName};
  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=1;
  const context=canvas.getContext('2d',{willReadFrequently:true});
  const pixel=()=>Array.from(context.getImageData(0,0,1,1).data);
  const layers=[];
  let opaque=false;
  for(let el=element;el;el=el.parentElement){
    const style=window.getComputedStyle(el);
    if(style.opacity!=='1' || style.filter!=='none' || style.mixBlendMode!=='normal')
      return {error:'Layer effects',tag:el.tagName,opacity:style.opacity};
    if(opaque)continue;
    if(style.backgroundImage!=='none')return {error:'Background image',tag:el.tagName};
    layers.unshift(style.backgroundColor);
    opaque=/^rgb\(/.test(style.backgroundColor);
  }
  for(const color of layers){
    context.fillStyle=color;
    context.fillRect(0,0,1,1);
  }
  const bg=pixel();
  if(bg[3]!==255)return {error:'Unknown background',layers};
  const sample=pseudo=>{
    const style=window.getComputedStyle(element,pseudo);
    context.putImageData(new ImageData(new Uint8ClampedArray(bg),1,1),0,0);
    context.globalAlpha=Number(style.opacity);
    context.fillStyle=style.color;
    context.fillRect(0,0,1,1);
    const fg=pixel();
    const luminance=rgb=>rgb.slice(0,3).reduce((total,channel,i)=>{
      const c=channel/255;
      return total+[0.2126,0.7152,0.0722][i]*(c<=0.04045?c/12.92:((c+0.055)/1.055)**2.4);
    },0);
    const [dark,light]=[luminance(bg),luminance(fg)].sort((a,b)=>a-b);
    return {kind:pseudo||'text',fg,bg,ratio:(light+0.05)/(dark+0.05)};
  };
  return {visible,samples:input?[sample('::placeholder'),sample(null)]:[sample(null)]};
}

// Exercise the same pass/fail rule against known paints on a separate page.
function passesContrast(result) {
  return result?.visible===true && result.samples.length>0 &&
    result.samples.every(({ratio})=>Number.isFinite(ratio) && ratio>=4.5);
}

async function contrastControls(browser) {
  const page=await browser.newPage();
  try {
    await page.setContent('<main style="background:white;color:black">Example</main><aside hidden></aside>');
    await page.addScriptTag({content:'window.measureProfileContrast = '+measureContrast.toString()});
    const results=await page.evaluate(()=>{
      const text=document.querySelector('main');
      const sample=()=>window.measureProfileContrast(text);
      const readable=sample();
      text.style.color='#aaa';
      const faint=sample();
      text.style.color='black';
      text.style.backgroundImage='linear-gradient(white,black)';
      const gradient=sample();
      text.style.backgroundImage='none';
      const cover=document.querySelector('aside');
      cover.hidden=false;
      cover.style.cssText='position:fixed;inset:0;background:white';
      return {readable,faint,gradient,covered:sample()};
    });
    assert.ok(passesContrast(results.readable));
    assert.equal(results.readable.samples[0].ratio,21);
    assert.ok(results.faint.visible && !passesContrast(results.faint));
    assert.equal(results.covered.error,'Covered text');
    assert.equal(results.gradient.error,'Background image');
    return results;
  } finally {
    await page.close();
  }
}

module.exports=async function checkProfile(t,{url,token,branch,question,who,records,catalog,db,tea}){
  const prefix=tea?'ProfileCheck':'ProfileBill';
  const output=path.join(path.dirname(process.env.ASSIST_PROFILE_UI),prefix+'.json');
  const table=db.collection(tea?'items':'sales');
  const target=tea?{_id:tea}:{_id:records[1]._id};
  const field=tea?'available_quantity':'payment_pending';
  const change=value=>table.updateOne(target,{$set:{[field]:value}});
  const value=async()=>(await table.findOne(target))[field];
  const initial=await value();
  const browser=await require('puppeteer').launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
  t.after(()=>browser.close());
  const controls=await contrastControls(browser);
  const screens=[],searchChecks=[];
  for(const [width,height] of [[320,568],[390,844],[768,1024],[1440,900]]){
    const page=await browser.newPage();
    const errors=await openTill(page,url,{width,height,isMobile:width<1024,hasTouch:width<1024},
      {headers:{authorization:'Bearer '+token,'x-branch-id':String(branch),'content-type':'application/json'}});
    page.setDefaultTimeout(7000);
    await page.evaluate(()=>{
      const create=URL.createObjectURL.bind(URL);
      window.downloads=[];
      URL.createObjectURL=blob=>{
        if(blob.type.startsWith('text/csv'))window.downloads.push(blob.text());
        return create(blob);
      };
      const click=HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click=function(){
        if(!this.download)return click.call(this);
      };
    });
    await page.addScriptTag({content:'window.measureProfileContrast = '+measureContrast.toString()});
    const responses=[];
    page.on('response',res=>{if(res.url().endsWith('/reports/customer-profile'))responses.push(res.status());});
    await page.type('textarea[aria-label="Message AI Assist"]',question);
    await page.keyboard.press('Enter');
    const capture=async(stage,el)=>{
      const layout=await el.evaluate(async el=>{
        el.scrollIntoView({block:'center',behavior:'instant'});
        const card=Array.from(document.querySelectorAll('.assist-business-report')).at(-1);
        const actions=Array.from(document.querySelectorAll('.assist-profile-actions')).at(-1);
        const audit=await axe.run({include:[card,actions]},{elementRef:true,runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}});
        const manualChecks=audit.incomplete.flatMap(v=>v.nodes.map(n=>({
          rule:v.id,target:n.target,reason:n.failureSummary,text:n.html.slice(0,240),
          measurement:v.id==='color-contrast' && n.element ? window.measureProfileContrast(n.element) : null
        })));
        el.scrollIntoView({block:'center',behavior:'instant'});
        return {profile:actions.querySelector('a').hash,status:actions.querySelector('small').innerText,
          controls:Array.from(actions.querySelectorAll('a,button'),b=>[b.innerText,b.offsetHeight]),
          items:Array.from(card.querySelectorAll('a'),a=>a.hash),rows:Array.from(card.querySelectorAll('tbody tr'),r=>Array.from(r.cells,c=>c.innerText)),
          violations:audit.violations.map(v=>v.id),incomplete:audit.incomplete.map(v=>v.id),
          manualChecks,overflow:card.scrollWidth-card.clientWidth};
      });
      const {answer,period,customer_id,customer_profile,presentation}=await page.evaluate(()=>window.evidenceResult.json.data);
      const image=prefix+'-'+width+'-'+stage+'.png';
      await page.screenshot({path:path.join(path.dirname(output),image)});
      const downloads=await page.evaluate(()=>Promise.all(window.downloads));
      screens.push({width,height,stage,image,layout,answer,period,customer_id,customer_profile,presentation,
        downloads,responses:[...responses],observed:await value()});
      assert.equal(layout.profile,'#/customers/'+who);
      assert.equal(customer_id,String(who));
      assert.deepEqual(layout.violations,[]);
      for(const check of layout.manualChecks){
        assert.equal(check.rule,'color-contrast',JSON.stringify(check));
        assert.ok(passesContrast(check.measurement),JSON.stringify(check));
      }
      assert.ok(layout.overflow<=1);
      assert.ok(layout.controls.length===2&&layout.controls.every(([,height])=>height>=44),JSON.stringify(layout.controls));
      if(customer_profile==='recommend')assert.deepEqual(layout.items,['#/items/'+tea]);
    };
    const exportReport=async(stage,count)=>{
      await page.waitForFunction(n=>document.querySelectorAll('.assist-profile-actions button').length===n,{},count);
      const actions=(await page.$$('.assist-profile-actions')).at(-1);
      const card=(await page.$$('.assist-business-report')).at(-1);
      await capture(stage,card);
      const search=await card.$('input[type=search]');
      if(search){
        await search.focus();
        await search.type(tea?'Tea':'1');
        const entered=await search.evaluate(input=>({
          value:input.value,measurement:window.measureProfileContrast(input)
        }));
        assert.equal(entered.value,tea?'Tea':'1');
        assert.ok(passesContrast(entered.measurement),JSON.stringify(entered));
        searchChecks.push({width,stage,...entered});
        await search.evaluate(input=>input.select());
        await page.keyboard.press('Backspace');
        await page.waitForFunction(node=>!node.value,{},search);
      }
      const button=await actions.$('button');
      await button.focus();await page.keyboard.press('Enter');
      await page.waitForFunction(el=>el.innerText.includes('CSV download started.'),{},actions);
      await capture(stage+'-csv',actions);
      assert.equal(screens.at(-1).downloads.length,count);
    };
    await exportReport(tea?'history':'statement',1);
    if(tea){
      const button=await page.waitForSelector('.assist-profile-switch button');
      if(width<1024)await button.tap();
      else {await button.focus();await page.keyboard.press('Enter');}
      await exportReport('recommend',2);
    }
    const actions=(await page.$$('.assist-profile-actions')).at(-1);
    try{
      await change(tea?0:40);
      await (await actions.$('button')).click();
      await page.waitForFunction(el=>el.innerText.includes('report changed'),{},actions);
      await capture('changed',actions);
      assert.deepEqual(responses,tea?[200,200,409]:[200,409]);
      assert.equal(screens.at(-1).downloads.length,tea?2:1);
    }finally{await change(initial);}
    assert.deepEqual(errors,[]);
    await page.close();
  }
  const products=catalog?.map(({_id,branch_id,name,itemid,available_quantity,item_status,track_inventory})=>
    ({_id,branch_id,name,itemid,available_quantity,item_status,track_inventory}));
  fs.writeFileSync(output,JSON.stringify({question,who,branch,records,products,screens,controls,searchChecks},null,2));
};
