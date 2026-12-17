'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const puppeteer=require('puppeteer');
const {openTill}=require('./responsive-checkout.cjs');
module.exports=async function({url,token,branch,expected}){
  const browser=await puppeteer.launch({headless:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
  const dir=process.env.ASSIST_HISTORY_DIR;
  fs.mkdirSync(dir,{recursive:true});
  try{
    for(const [width,height] of [[320,568],[568,320],[768,1024],[1440,900]]){
      const page=await browser.newPage();
      page.setDefaultTimeout(5500);
      const errors=await openTill(page,url,{width,height,isMobile:width<768},{headers:{authorization:'Bearer '+token,'x-branch-id':String(branch)}});
      const file=name=>path.join(dir,'ChatDrawer-'+width+'-'+name);
      const audits={};
      const photo=async name=>{
        await page.screenshot({path:file(name+'.png')});
        if(process.env.AXE_CORE_PATH){
          audits[name]=await page.evaluate(async()=>{
            const audit=await axe.run('#assist-drawer',{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa']}});
            return {version:axe.version,passes:audit.passes.map(x=>x.id),incomplete:audit.incomplete.map(x=>({id:x.id,nodes:x.nodes.map(n=>[n.target,n.html,n.failureSummary])})),
              violations:audit.violations.map(v=>[v.id,v.nodes.slice(0,2).map(n=>n.target)])};
          });
          assert.deepEqual(audits[name].violations,[]);
        }
      };
      const rows='.assist-history [data-chat]',more='.assist-history-more',search='.assist-search input';
      const wait=n=>page.waitForFunction((s,n)=>document.querySelectorAll(s).length===n,{},rows,n);
      const results=()=>page.$$eval(rows,buttons=>buttons.map(b=>b.dataset.chat));
      const focus=()=>page.evaluate(()=>document.activeElement.dataset.chat);
      const failOnce=async()=>{
        let fail=true;
        await page.setRequestInterception(true);
        page.on('request',r=>{
          if(fail&&r.url().includes('history?page=1&before=')){
            fail=false;
            return r.respond({status:503,contentType:'application/json',body:JSON.stringify({message:'History temporarily unavailable.'})});
          }
          return r.continue();
        });
      };
      await page.click('header [data-do=history]');
      await wait(20);
      assert.deepEqual(await results(),expected.slice(0,20));
      await photo('recent');
      await failOnce();
      await page.click(more);
      await page.waitForFunction(()=>document.activeElement.textContent==='Try again').catch(async e=>{
        await photo('failure');
        throw new Error(JSON.stringify([errors,await page.$eval('.assist-history-status',s=>s.textContent),e.message]));
      });
      assert.deepEqual(await results(),expected.slice(0,20));
      await photo('retry');
      await page.keyboard.press('Enter');
      await wait(40);
      assert.equal(await focus(),expected[20]);
      await page.click(more);
      await wait(43);
      assert.deepEqual(await results(),expected);
      assert.equal(await focus(),expected[40]);
      assert.equal(await page.$(more),null);
      await page.focus(search);
      await page.keyboard.type('unmatched iced coffee');
      await page.waitForFunction(()=>document.querySelector('.assist-history-status').textContent==='No matching chats.');
      assert.equal((await results()).length,0);
      await photo('empty');
      // A scanner may see the composer behind the overlay. Verify each text
      // line is actually on top and measure its own opaque rendered colors.
      const hint=await page.$eval('.assist-history-hint',el=>{
        const range=document.createRange();
        range.selectNodeContents(el);
        const visible=Array.from(range.getClientRects()).map(r=>
          [r.left+1,r.left+r.width/2,r.right-1].every(x=>document.elementFromPoint(x,r.top+r.height/2)===el));
        const style=getComputedStyle(el);
        const luminance=color=>{
          const rgb=color.match(/^rgb\((\d+), (\d+), (\d+)\)$/);
          if(!rgb)throw Error('Expected opaque computed color');
          const [r,g,b]=rgb.slice(1).map(n=>n/255).map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4);
          return .2126*r+.7152*g+.0722*b;
        };
        const values=[style.color,style.backgroundColor].map(luminance).sort((a,b)=>a-b);
        return {visible,color:style.color,background:style.backgroundColor,contrast:(values[1]+.05)/(values[0]+.05)};
      });
      assert.ok(hint.visible.length>0&&hint.visible.every(Boolean)&&hint.contrast>=4.5,JSON.stringify(hint));
      await page.keyboard.press('Enter');
      assert.equal(await page.$eval(search,s=>s.value),'unmatched iced coffee');
      await page.keyboard.press('ArrowDown');
      assert.equal(await page.evaluate(()=>document.activeElement.textContent),'Clear search');
      await page.keyboard.press('Enter');
      await wait(20);
      assert.equal(await page.evaluate(()=>document.activeElement.type),'search');
      await page.keyboard.press('Escape');
      await page.waitForSelector('#assist-drawer',{hidden:true});
      await page.click('header [data-do=history]');
      await wait(20);
      await page.type(search,'peppermint');
      await page.waitForSelector(more+':enabled');
      assert.equal((await results()).length,20);
      await page.click(more);
      await page.waitForSelector(more+':enabled');
      assert.equal((await results()).length,40);
      await page.click(more);
      await page.waitForFunction(()=>!document.querySelector('.assist-history-more'));
      assert.equal((await results()).length,43);
      assert.equal(await page.$$eval('.assist-history mark',marks=>marks.filter(m=>m.textContent==='peppermint').length),43);
      await page.focus(search);
      await page.keyboard.press('ArrowDown');
      const selected=await focus();
      assert.equal(selected,expected[0]);
      const question=await page.evaluate(()=>document.activeElement.getAttribute('aria-label'));
      assert.equal(question,'Which bill contains peppermint 6?');
      await photo('matches');
      const bounds=await page.$eval('.assist-history',list=>[list.clientWidth,list.scrollWidth,list.clientHeight]);
      assert.ok(bounds[0]>=bounds[1]&&bounds[2]>50,JSON.stringify(bounds));
      await page.keyboard.press('Enter');
      await page.waitForSelector('#assist-drawer',{hidden:true});
      await page.waitForFunction(q=>document.querySelector('#ai-assist-chat').innerText.includes(q),{},question);
      assert.deepEqual(errors,[]);
      fs.writeFileSync(file('result.json'),JSON.stringify({width,height,bounds,selected,question,hint,records:expected.length,errors,audits},null,2));
      await page.close();
    }
  }finally{await browser.close()}
};
