/* global $, PosnicPro, document, events, fault, location, successes, window */
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {openTill}=require('./responsive-checkout.cjs');

module.exports=async function checkLimit(t,{url,token,branch,db,owner,license}){
  const output=process.env.SCHEDULE_LIMIT_WEB;
  const browser=await require('puppeteer').launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
  t.after(()=>browser.close());
  const asset=file=>path.resolve(__dirname,'../../../frontend/static',file);
  const template=fs.readFileSync(asset('../modules/settings_write.html'),'utf8');
  const section=template.match(/<section id="ask-settings-schedules"[\s\S]*?<\/section>/)[0];
  const col=db.collection('ask_posnic_schedules');
  const question='Manage my inventory automatically with a budget of ₹100 at 8:30 am';
  const cases=[];
  for(const [width,height] of [[320,568],[390,844],[768,1024],[1440,900]]){
    // Keep each batch below the real per-operator request limit.
    if(width===768)await new Promise(resolve=>setTimeout(resolve,61000));
    const page=await browser.newPage();
    const headers={authorization:'Bearer '+token,'x-branch-id':String(branch),'content-type':'application/json'};
    const errors=await openTill(page,url,{width,height,isMobile:width<1024,hasTouch:width<1024},{headers});
    page.setDefaultTimeout(8000);
    await page.type('textarea[aria-label="Message AI Assist"]',question);
    await page.keyboard.press('Enter');
    await page.waitForSelector('.assist-schedule a');
    const answer=await page.evaluate(()=>window.evidenceResult.json.data.answer);
    assert.match(answer,/INR 100\.00/);
    await page.click('.assist-schedule a');
    await page.waitForFunction(()=>location.hash==='#/settings/ai');
    const dir=path.dirname(output);
    const images=[];
    const capture=async stage=>{
      const name='ScheduleCap-'+width+'-'+stage+'.png';
      await page.screenshot({path:path.join(dir,name)});
      images.push(name);
    };
    await page.evaluate(({section,headers})=>{
      document.body.innerHTML='<main id="v-pills-ai" class="p-3">'+section+'</main>';
      document.querySelector('section').hidden=false;
      window.events=[];
      window.successes=[];
      window.fault='';
      PosnicPro.alert=(kind,message)=>{if(kind==='success')successes.push(message);};
      PosnicPro.get=(url,ok)=>PosnicPro.request({url},ok);
      PosnicPro.request=async(o,ok,fail)=>{
        if(!o.url.startsWith('ask-posnic/schedules'))throw Error('Unexpected API route');
        const r=await fetch('/api/'+o.url,{method:o.method||'GET',headers,body:o.data});
        const result=await r.json();
        const body=o.data?JSON.parse(o.data):{};
        events.push({route:o.url,status:r.status,method:o.method||'GET',limit:body.proposal_limit,request:body.request_id,fault});
        if(!r.ok)return fail?.({responseJSON:result});
        if(o.url.endsWith('?mine=1')&&fault)result.data.forEach(row=>row.proposal_limit=fault);
        ok(result);
      };
    },{section,headers});
    for(const file of ['bootstrap.min','modules/ask-posnic'])await page.addStyleTag({path:asset('style/css/'+file+'.css')});
    await page.addScriptTag({path:asset('script/js/modules/js/ask_posnic.js')});
    const fields=await page.evaluate(scope=>{
      const settings=PosnicPro.askposnic;
      settings.scope=scope;
      settings.bind();
      settings.openScheduleDraft(PosnicPro.pendingAssistSchedule);
      return ['report','proposal_limit','time','timezone'].map(k=>$('#ask_schedule_'+k).val());
    },[license,branch,owner].join(':'));
    assert.deepEqual(fields,['replenishment','INR 100.00','08:30','Asia/Kolkata']);
    assert.equal(await col.countDocuments({}),0);
    await capture('review');
    const submit=async()=>{
      await page.click('#ask_schedule_editor [type=submit]');
      await page.waitForFunction(()=>!document.querySelector('#ask_schedule_editor').open||!$('#ask_schedule_error').prop('hidden'));
      return page.evaluate(()=>({open:document.querySelector('#ask_schedule_editor').open,error:$('#ask_schedule_error').text(),successes:successes.length}));
    };
    const access=write=>db.collection('users').updateOne({_id:owner},{$set:{'access.receiving.write':write}});
    await access(false);
    const denied=await submit();
    assert.equal(denied.open,true);
    assert.equal(denied.successes,0);
    assert.equal(await col.countDocuments({}),0);
    await capture('denied');
    await access(true);
    const failures=[];
    for(const wrong of ['USD 100.00','INR 100.01']){
      await page.evaluate(wrong=>window.fault=wrong,wrong);
      const result=await submit();
      assert.equal(result.open,true);
      assert.equal(result.successes,0);
      assert.match(result.error,/unconfirmed/i);
      assert.equal(await col.countDocuments({}),1);
      failures.push(result);
    }
    await capture('mismatch');
    await page.evaluate(()=>window.fault='');
    const saved=await submit();
    assert.equal(saved.open,false,JSON.stringify(saved));
    assert.equal(saved.successes,1);
    await page.waitForSelector('.assist-schedule-row');
    const row=await col.findOne({});
    assert.equal(row.proposal_limit,'INR 100.00');
    assert.equal(row.destination,'review@example.invalid');
    assert.equal(row.hour,8);
    assert.equal(row.minute,30);
    assert.equal(row.timezone,'Asia/Kolkata');
    assert.equal(await col.countDocuments({}),1);
    await capture('verified');
    const edit=async()=>{
      const selector='.assist-schedule-row button[aria-label^="Edit"]';
      await page.waitForSelector(selector);
      await page.click(selector);
    };
    await edit();
    const change=async amount=>page.$eval('#ask_schedule_proposal_limit',(el,value)=>{el.value=value;},amount);
    await change('075.5');
    const edited=await submit();
    assert.equal(edited.successes,2,JSON.stringify(edited));
    const after=await col.findOne({_id:row._id});
    assert.equal(after.proposal_limit,'INR 75.50');
    await page.waitForFunction(()=>document.querySelector('.assist-schedule-row').innerText.includes('INR 75.50'));
    await capture('edited');
    await edit();
    await change('');
    const removed=await submit();
    assert.equal(removed.successes,3,JSON.stringify(removed));
    assert.equal((await col.findOne({_id:row._id})).proposal_limit,undefined);
    await page.waitForFunction(()=>!$('#ask_posnic_schedule_form').data('editing'));
    const cleared=await page.evaluate(async()=>{
      const dialog=document.getElementById('ask_schedule_editor');
      const form=$('#ask_posnic_schedule_form');
      const closed=new Promise(resolve=>dialog.addEventListener('close',resolve,{once:true}));
      dialog.showModal();
      $('#ask_schedule_report').val('sales').trigger('change');
      $('#ask_schedule_destination').val('previous@example.invalid');
      form.data('schedule-request','old-request').data('schedule-input','old-input');
      document.getElementById('ask_schedule_cancel').click();
      await closed;
      return !$('#ask_schedule_destination').val() && !form.data('schedule-request') &&
        !form.data('schedule-input') && !form.data('schedule-scope');
    });
    assert.equal(cleared,true);
    const calls=await page.evaluate(()=>events);
    const writes=calls.filter(c=>c.method==='POST');
    assert.equal(writes[0].status,403);
    assert.equal(writes.length,6);
    assert.equal(new Set(writes.slice(0,4).map(r=>r.request)).size,1);
    assert.equal(await col.countDocuments({}),1);
    assert.deepEqual(errors,[]);
    cases.push({question,width,height,answer,fields,denied,failures,saved,edited,removed,calls,images,
      original:row.proposal_limit,updated:after.proposal_limit,recipient:row.destination,count:1,cleared:true,cancelClearsRecipient:cleared});
    await page.close();
    await col.deleteOne({_id:row._id});
  }
  fs.writeFileSync(output,JSON.stringify(cases,null,2));
};
