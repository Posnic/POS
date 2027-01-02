/* global $, DOMPoint, HTMLAnchorElement, axe, document, window */
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {openTill}=require('./responsive-checkout.cjs');

module.exports=async function checkForecast(t,{url,token,branch,question,mixed}){
  const output=process.env.OUTLOOK_WEB;
  const browser=await require('puppeteer').launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
  t.after(()=>browser.close());
  const screens=[];
  for(const [width,height] of [[320,568],[390,844],[768,1024],[1440,900]]){
    const page=await browser.newPage();
    const errors=await openTill(page,url,{width,height,isMobile:width<1024,hasTouch:width<1024},
      {headers:{authorization:'Bearer '+token,'x-branch-id':String(branch),'content-type':'application/json'}});
    page.setDefaultTimeout(6000);
    await page.evaluate(()=>{
      window.exports=[];
      URL.createObjectURL=blob=>{window.exports.push(blob);return 'blob:fixture'};
      HTMLAnchorElement.prototype.click=()=>{};
    });
    await page.type('textarea[aria-label="Message AI Assist"]',question);
    await page.keyboard.press('Enter');
    await page.waitForFunction(()=>document.querySelectorAll('.assist-backtest').length===2);
    const response=await page.evaluate(()=>window.evidenceResult.json.data);
    assert.deepEqual(response.presentations,mixed.presentations);
    const cards=await page.$$('.assist-business-report');
    for(const [i,card] of cards.entries()){
      const view=mixed.presentations[i],code=view.currency;
      const prev=await card.$('[aria-label="Previous data point"]');
      const inspect=()=>card.$eval('.assist-trend-nav [role=status]',el=>el.innerText);
      const readouts=[await inspect()];
      const capture=async(stage,selector)=>{
        const layout=await card.evaluate(async(el,selector)=>{
          const target=el.querySelector(selector);
          target.scrollIntoView({block:'center',behavior:'instant'});
          const audit=await axe.run(el,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}});
          return {overflow:Math.max(el.scrollWidth-el.clientWidth,target.scrollWidth-target.clientWidth),
            points:el.querySelector('.assist-backtest')?.getAttribute('points'),
            violations:audit.violations.map(v=>[v.id,v.nodes.map(n=>n.target)]),checks:audit.passes.length};
        },selector);
        const image='OutlookWeb-'+code+'-'+width+'-'+stage+'.png';
        await page.screenshot({path:path.join(path.dirname(output),image)});
        screens.push({code,width,height,stage,image,layout,readouts});
        fs.writeFileSync(output,JSON.stringify({screens},null,2));
        assert.deepEqual(layout.violations,[]);
        assert.ok(layout.overflow<=1);
      };
      await capture('plot','.assist-trend');
      await capture('range','.assist-trend-nav');
      const timeline=await card.waitForSelector('.assist-timeline');
      await timeline.focus();
      await page.keyboard.press('End');
      await page.keyboard.press('ArrowLeft');
      const gap=await timeline.evaluate(el=>el.getAttribute('aria-valuetext'));
      const unfinished=require('moment-timezone').utc(view.projection.month,'YYYY-MM').subtract(1,'month').format('YYYY-MM');
      assert.equal(gap,unfinished+' · Unfinished month omitted');
      assert.equal(await inspect(),gap);
      await page.keyboard.press('ArrowLeft');
      assert.ok((await inspect()).includes(view.rows.at(-1)[0]));
      await page.keyboard.press('End');
      assert.equal(await inspect(),readouts[0]);
      screens.at(-1).keyboardGap=gap;
      const toggle=await card.$('.assist-forecast-toggle');
      assert.ok(toggle,'Forecast calculations must be inspectable');
      const detail='.assist-forecast-basis';
      const expanded=()=>toggle.evaluate(b=>b.getAttribute('aria-expanded'));
      assert.equal(await expanded(),'false');
      if(width<1024)await toggle.tap();
      else {await toggle.focus();await page.keyboard.press('Enter');}
      assert.equal(await expanded(),'true');
      const checks=[];
      async function verify(position){
        const basis=await card.$eval(detail,el=>({
          heading:el.querySelector('strong')?.textContent,body:el.innerText,
          rows:[...el.querySelectorAll('.assist-basis-line')].map(r=>Array.from(r.children,c=>c.innerText)),
          amount:el.querySelector('output')?.innerText
        }));
        checks.push(basis);
        if(position<4){
          assert.deepEqual(basis.rows,[]);
          assert.match(basis.body,/Earlier estimate unavailable/);
          return;
        }
        const future=position===view.rows.length;
        const month=future?view.projection.month:view.rows[position][0];
        assert.ok(basis.heading.includes(month));
        const moment=require('moment-timezone');
        const days=m=>moment.utc(m,'YYYY-MM').daysInMonth();
        const samples=view.rows.slice(future?-3:position-4,future?undefined:position-1);
        const money=n=>code+' '+n.toFixed(view.currencyDigits);
        assert.deepEqual(basis.rows,samples.map(([m,sales])=>[m,days(m)+' days',money(sales)]));
        const sum=samples.reduce((total,r)=>total+r[1],0);
        const count=samples.reduce((total,r)=>total+days(r[0]),0);
        const expected=money(sum*days(month)/count);
        assert.equal(basis.amount,expected);
        assert.equal(expected,code+' '+(future?view.projection.value:view.rows[position][3]));
        assert.ok(basis.body.includes(moment.utc(month,'YYYY-MM').subtract(1,'month').format('YYYY-MM')));
      }
      await verify(view.rows.length);
      await capture('calculation',detail);
      screens.at(-1).checks=checks;
      screens.at(-1).source=view;
      await card.$eval('.assist-trend svg',svg=>svg.scrollIntoView({block:'center',behavior:'instant'}));
      const point=await card.$eval('.assist-trend svg',svg=>{
        const bounds=svg.getScreenCTM();
        return [8+304*12/13,312].map(x=>{
          const p=new DOMPoint(x,68).matrixTransform(bounds);
          return [p.x,p.y];
        });
      });
      const pointer=async xy=>width<1024?page.touchscreen.tap(...xy):page.mouse.move(...xy);
      await pointer(point[0]);
      const omitted=await card.$eval(detail,e=>e.innerText);
      assert.match(omitted,/unfinished month is excluded/i);
      assert.equal(await card.$(detail+' output'),null);
      await pointer(point[1]);
      await verify(view.rows.length);
      screens.at(-1).omitted=omitted;
      await prev.focus();
      for(let n=0;n<view.rows.length;n++){
        await page.keyboard.press('ArrowLeft');
        readouts.push(await inspect());
        await verify(view.rows.length-1-n);
        if(n===0)await capture('comparison','.assist-trend-nav');
      }
      assert.match(readouts.at(-1),/Earlier estimate unavailable/);
      await page.keyboard.press('End');
      assert.equal(await inspect(),readouts[0]);
      await verify(view.rows.length);
      await toggle.focus();await page.keyboard.press('Space');
      assert.equal(await expanded(),'false');
      assert.equal(await card.$eval(detail,el=>el.hidden),true);
      const table=await card.$('[data-display=table]');
      await table.focus();await page.keyboard.press('Enter');
      const actual=await card.$$eval('tbody tr',rs=>rs.map(r=>Array.from(r.cells,c=>c.textContent)));
      assert.deepEqual(actual,view.rows.map(([month,sales,bills,estimate])=>[month,sales.toFixed(view.currencyDigits),String(bills),estimate]));
      await capture('table','table');
      screens.at(-1).actual=actual;
    }
    await page.evaluate(()=>[...document.querySelectorAll('#ai-assist-chat button')].find(n=>n.innerText==='Download full CSV').click());
    await page.waitForFunction(()=>window.exports.length===1);
    const csv=await page.evaluate(()=>window.exports[0].text());
    const parse=line=>line.slice(1,-1).split('","');
    const [header,...lines]=csv.trim().split(/\r?\n/).map(parse);
    assert.equal(lines.length,26);
    assert.equal(header.length,11);
    assert.equal(header.at(-1),'Coverage');
    for(const view of mixed.presentations){
      const byCode=lines.filter(row=>row[0]===view.currency);
      assert.equal(byCode.length,view.rows.length+1);
      const {month,value,low,high}=view.projection;
      assert.deepEqual(byCode.at(-1),[view.currency,'','','','',month,value,view.stats[1][1],low,high,view.warning]);
      assert.deepEqual(byCode.slice(0,-1),view.rows.map(([m,amount,count,estimate])=>
        [view.currency,m,amount.toFixed(view.currencyDigits),String(count),estimate,'','','','','',view.warning]));
      assert.equal(byCode.reduce((sum,row)=>sum+Number(row[6]),0),Number(value));
    }
    for(const screen of screens.filter(s=>s.width===width && s.stage==='table'))screen.csv=csv;
    fs.writeFileSync(output,JSON.stringify({screens},null,2));
    assert.deepEqual(errors,[]);
    await page.close();
  }
  const failures=[];
  for(const kind of ['missing amount','missing month','altered estimate','altered range','wrong currency precision','altered bill count']){
    const page=await browser.newPage();
    const errors=await openTill(page,url,{width:390,height:844,isMobile:true,hasTouch:true},
      {headers:{authorization:'Bearer '+token,'x-branch-id':String(branch),'content-type':'application/json'}});
    await page.evaluate(kind=>{
      $.ajaxPrefilter(params=>{
        if(!params.url.endsWith('/ask'))return;
        params.dataFilter=raw=>{
          const json=JSON.parse(raw),v=json.data.presentations[1];
          if(kind==='missing amount')v.rows.at(-1)[1]=null;
          if(kind==='missing month')v.rows.splice(7,1);
          if(kind==='altered estimate')v.rows.at(-1)[3]='0.000';
          if(kind==='altered range')v.projection.high='0.000';
          if(kind==='wrong currency precision')v.currencyDigits=0;
          if(kind==='altered bill count')v.rows.at(-1)[2]=0;
          window.badForecast=v;
          return JSON.stringify(json);
        };
      });
    },kind);
    await page.type('textarea[aria-label="Message AI Assist"]',question);
    await page.keyboard.press('Enter');
    await page.waitForFunction(()=>window.badForecast && document.body.innerText.includes('Forecast unavailable'),{timeout:5000});
    const outcome=await page.$eval('#ai-assist-chat',chat=>({
      source:window.badForecast,message:chat.innerText,
      charts:chat.querySelectorAll('.assist-trend,.assist-forecast-toggle,.assist-business-report').length,
      download:[...chat.querySelectorAll('button')].some(b=>b.innerText.includes('CSV'))
    }));
    assert.equal(outcome.charts,0);
    assert.equal(outcome.download,false);
    assert.deepEqual(errors,[]);
    const image='Rejected-'+failures.length+'.png';
    await page.screenshot({path:path.join(path.dirname(output),image)});
    failures.push({kind,image,...outcome,errors});
    await page.close();
  }
  fs.writeFileSync(output,JSON.stringify({screens,failures},null,2));
};
