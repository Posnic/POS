/* global document, window, PosnicPro */
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');

module.exports=async function campaignReview(t,{url,token,branch,db,scope,rows,width,kind,channels,history,grant}){
  const root=path.resolve(__dirname,'../../../frontend');
  const dir=process.env.ASSIST_CAMPAIGN_PROOF;
  const browser=await require('puppeteer').launch({headless:true,pipe:true,executablePath:process.env.ASSIST_BROWSER_BIN});
  t.after(()=>browser.close());
  const page=await browser.newPage(),errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.setDefaultTimeout(9000);
  await page.setViewport({width,height:width===320?640:820});
  await page.goto(url+'/review-widget');
  await page.addStyleTag({path:path.join(root,'static/style/css/bootstrap.min.css')});
  const build=fs.readFileSync(path.join(root,'gulpfile.js/html.js'),'utf8');
  const mark=require('node:vm').runInNewContext('('+build.slice(build.indexOf('function markTranslatable('),build.indexOf('function langReplace('))+')');
  const html=mark(fs.readFileSync(path.join(root,'modules/ask_posnic.html'),'utf8'));
  const settings=fs.readFileSync(path.join(root,'modules/settings_write.html'),'utf8');
  const sidebar=fs.readFileSync(path.join(root,'layouts/sidebar.html'),'utf8');
  const moduleVisible=kind!=='all',canList=history && moduleVisible;
  await page.evaluate(({html,settings,sidebar,moduleVisible})=>{
    document.body.innerHTML=html;
    const parse=text=>new window.DOMParser().parseFromString(text,'text/html');
    const pill=parse(settings).getElementById('v-pills-messagingmodule-tab');
    const entry=parse(sidebar).getElementById('manage_li_messagingmodule');
    document.body.append(entry,pill);
    if(!moduleVisible)entry.style.display=pill.style.display='none';
  },{html,settings,sidebar,moduleVisible});
  for(const file of ['jquery.min.js','bootstrap.min.js'])await page.addScriptTag({path:path.join(root,'static/script/js',file)});
  await page.evaluate(({token,branch,kind,channels,history})=>{
    window.calls=[];
    let draftId,campaignScope;
    const request=async(o,ok,fail)=>{
      const target=new URL('/api/'+o.url,window.location.origin);
      if(!(draftId && target.pathname==='/api/ask-posnic/actions/'+draftId) && !['/api/loyalty/config','/api/campaigns','/api/ask-posnic/access','/api/campaigns/audience-options','/api/ask-posnic/actions/draft','/api/ask-posnic/actions/confirm'].includes(target.pathname))
        throw Error('Unexpected campaign request');
      const res=await fetch(target,{headers:{authorization:'Bearer '+token,'x-branch-id':branch,'content-type':'application/json'},method:o.method,body:o.data});
      const json=await res.json();
      if(res.ok && target.pathname.endsWith('/access') && target.search==='?check=campaign')campaignScope=json.data.scope;
      window.calls.push({path:target.pathname,status:res.status,...(target.pathname.endsWith('/draft')?
        {scopeMatched:!!campaignScope && JSON.parse(o.data).campaignScope===campaignScope}:{})});
      if(!res.ok && fail)return fail({responseJSON:json});
      if(window.holdAccess && target.pathname.endsWith('/access')){
        window.holdAccess=false;
        window.deliverAccess=()=>ok(json);
        return;
      }
      if(target.pathname.endsWith('/draft'))draftId=json.data.id;
      // A mismatched acknowledgement must lead to a scoped status read, not a duplicate POST.
      if((kind==='tier' || kind==='lapsed') && target.pathname.endsWith('/confirm') ||
        (kind==='lapsed' && target.pathname==='/api/ask-posnic/actions/'+draftId))json.data.id='000000000000000000000000';
      ok(json);
    };
    window.PosnicPro={request,local:{get:()=>null},userACL:{messaging:{read:true,send_bulk:true,view_history:history,
      send_sms:channels.includes('sms'),send_whatsapp:channels.includes('whatsapp')}},get:(url,ok)=>request({url,method:'GET'},ok),i18n:{t:(k,v)=>v},alert:(type,message)=>{throw Error(message);}};
  },{token,branch:String(branch),kind,channels,history});
  for(const file of ['messaging.js','campaigns.js','message-centre.js'])
    await page.addScriptTag({path:path.join(root,'static/script/js/modules/js',file)});
  await page.addScriptTag({path:path.join(root,'static/script/js/modules/js/ask_posnic.js')});
  const stem='campaign-'+width+'-'+kind;
  const capture=async (id,stage)=>{
    const state=await page.$eval(id,node=>({text:node.innerText,
      overflow:[...node.querySelectorAll('.modal-content,.modal-body')].some(el=>el.scrollWidth>el.clientWidth+1),
      focus:node.contains(document.activeElement)}));
    await page.screenshot({path:path.join(dir,stem+'-'+stage+'.png')});
    assert.equal(state.overflow,false);
    assert.ok(state.focus);
    return state.text;
  };
  const chosen=kind==='customers'||kind==='category';
  if(chosen){
    const col=db.collection(kind==='customers'?'customers':'customer_category');
    const {insertedIds}=await col.insertMany([0,1].map(()=>({...scope,name:'Tea Club '+width})));
    t.after(()=>col.deleteMany({_id:{$in:Object.values(insertedIds)}}));
  }
  const open=async()=>{
    await page.evaluate(()=>PosnicPro.askposnic.prepareAction('campaign'));
    await page.waitForSelector('#ask_campaign_modal.show');
    await page.waitForFunction(()=>document.querySelector('#ask_campaign_modal').contains(document.activeElement));
  };
  const close=async()=>{
    await page.click('#ask_campaign_modal .close');
    await page.waitForSelector('#ask_campaign_modal',{hidden:true});
    await page.waitForSelector('.modal-backdrop',{hidden:true});
  };
  if(kind==='customers'){
    await grant(true,false,true);
    await page.evaluate(()=>{window.holdAccess=true;});
    await open();
    await page.waitForFunction(()=>!!window.deliverAccess);
    assert.ok(await page.$eval('#ask_campaign_fields',el=>el.disabled));
    await close();
    await grant(false,true,true);
    await open();
    await page.waitForSelector('#ask_campaign_access.text-danger');
    assert.ok(await page.$eval('#ask_campaign_form button[type=submit]',el=>el.disabled));
    assert.match(await capture('#ask_campaign_modal','denied'),/unavailable/);
    await close();
    await grant(true,true,false);
  }
  await open();
  await page.waitForSelector('#ask_campaign_channel:enabled');
  if(kind==='customers')await page.evaluate(()=>window.deliverAccess());
  if(kind==='min_points'){
    // Switch packs after binding the form, then exercise a dynamically selected criterion.
    const core=fs.readFileSync(path.join(root,'static/script/js/core/PosnicPro.js'),'utf8');
    const start=core.indexOf('PosnicPro.i18n = {');
    const end=core.indexOf('PosnicPro.i18n.load().then(function () { PosnicPro.i18n.apply(); });',start);
    assert.ok(start>0 && end>start);
    await page.addScriptTag({content:core.slice(start,end)});
    const pack=JSON.parse(fs.readFileSync(path.join(root,'../languages/es.json'),'utf8'));
    await page.evaluate(dict=>{
      PosnicPro.i18n._dict=dict;
      PosnicPro.i18n.apply(document.querySelector('#ask_campaign_form'));
    },pack);
    await page.select('#ask_campaign_audience','min_points');
    await page.type('#ask_campaign_value','75');
    const localized=await page.evaluate(()=>[
      document.querySelector('#ask_campaign_channel option:checked').textContent,
      document.querySelector('#ask_campaign_audience option:checked').textContent,
      document.querySelector('#ask_campaign_label').textContent,
      PosnicPro.askposnic.campaignAudience({segment:{type:'min_points',min_points:75}}),
      PosnicPro.askposnic.campaignAudience({segment:{type:'lapsed',lapsed_days:45}})
    ]);
    assert.deepEqual(localized,['Elige un canal','Mínimo de puntos de fidelidad','Puntos mínimos','Al menos 75 puntos de fidelidad',
      'Sin compras en los últimos 45 días, incluidos los clientes que nunca han comprado']);
    assert.match(await capture('#ask_campaign_modal','spanish'),/Guardar un borrador no programa ni envía mensajes/);
    await page.evaluate(dict=>{
      PosnicPro.i18n._dict=dict;
      PosnicPro.i18n.apply(document.querySelector('#ask_campaign_form'));
    },JSON.parse(fs.readFileSync(path.join(root,'../languages/_english.json'),'utf8')));
    assert.equal(await page.$eval('#ask_campaign_label',el=>el.textContent),'Minimum points');
    assert.equal(await page.$eval('#ask_campaign_value',el=>el.value),'75');
    await page.select('#ask_campaign_audience','');
  }
  await page.type('#ask_campaign_name','Weekend tea');
  await capture('#ask_campaign_modal','channels');
  const options=await page.$$eval('#ask_campaign_channel option',els=>els.map(e=>e.value).filter(Boolean).sort());
  assert.deepEqual(options,channels);
  const channelChoice=channels[0];
  assert.equal(await page.$eval('#ask_campaign_channel',el=>el.value),channels.length===1?channelChoice:'');
  if(channels.length>1)await page.select('#ask_campaign_channel',channelChoice);
  await page.select('#ask_campaign_audience',kind);
  if(chosen){
    await page.type('#ask_campaign_search','Tea Club '+width);
    await page.waitForSelector('#ask_campaign_matches input');
    await page.waitForFunction(()=>document.querySelectorAll('#ask_campaign_matches input').length===2);
    const labels=await page.$$eval('#ask_campaign_matches label',els=>els.map(el=>el.innerText));
    assert.notEqual(labels[0],labels[1]);
    await page.click('#ask_campaign_matches input');
  }else if(kind!=='all')await page.type('#ask_campaign_value',kind==='tier'?'Gold':'30');
  await page.type('#ask_campaign_message','Tea sale on Friday');
  const form=await capture('#ask_campaign_modal','form');
  await page.click('#ask_campaign_form button[type=submit]');
  await page.waitForFunction(()=>document.querySelector('#ask_draft_modal').contains(document.activeElement));
  const review=await capture('#ask_draft_modal','review');
  const audience=chosen?'Tea Club '+width:kind==='all'?'All customers':kind==='tier'?'Gold':'30';
  for(const text of [audience,channelChoice==='sms'?'SMS':'WhatsApp','Tea sale on Friday','Draft only'])assert.ok(review.includes(text),review);
  assert.equal((await rows()).length,0);
  await page.click('#ask_draft_confirm');
  await page.waitForFunction(()=>window.calls.some(c=>c.path.endsWith('/confirm')));
  if(kind==='tier'||kind==='lapsed')await page.waitForFunction(()=>window.calls.filter(c=>c.path.includes('actions')).length===3);
  await page.waitForSelector('#ask_campaign_outcome',{visible:true,timeout:3500});
  const outcome=await capture('#ask_draft_modal','outcome');
  if(kind==='lapsed'){
    assert.match(outcome,/Campaign status unknown/);
    assert.doesNotMatch(outcome,/draft saved|Nothing was sent/);
  }else{
    assert.match(outcome,/Campaign draft saved/);
    assert.match(outcome,/Nothing was sent or scheduled/);
  }
  assert.equal(await page.$$eval('#ask_campaign_outcome a',els=>els.length),canList?1:0);
  if(canList){
    assert.equal(await page.$eval('#ask_campaign_outcome a',el=>el.getAttribute('href')),'#/settings/messagingmodule');
    assert.match(outcome,/Customer messages/);
  }else assert.match(outcome,/history access/i);
  assert.equal(await page.$eval('#ask_draft_confirm',el=>el.disabled && !el.offsetWidth),true);
  await page.click(canList?'#ask_campaign_outcome a':'#ask_campaign_outcome [data-dismiss]');
  await page.waitForSelector('#ask_draft_modal',{hidden:true});
  let destination;
  if(canList){
    assert.equal(await page.evaluate(()=>window.location.hash),'#/settings/messagingmodule');
    // Mount the actual destination panels without booting unrelated settings or provider connections.
    await page.evaluate(html=>{
      const doc=new window.DOMParser().parseFromString(html,'text/html');
      for(const id of ['mkt-sub-campaigns','messaging_body'])document.body.append(doc.getElementById(id));
      PosnicPro.messaging.load();
    },settings);
    await page.waitForSelector('#campaigns_table_body tr:has(.campaign-edit)',{visible:true});
    const row=await page.$('#campaigns_table_body tr:has(.campaign-edit)');
    await row.evaluate(el=>el.closest('tr').scrollIntoView({block:'center'}));
    destination=await page.$eval('#campaigns_table_body',el=>el.innerText);
    assert.match(destination,/Weekend tea/);
    assert.match(destination,/draft/i);
    assert.match(destination,/0 sent/);
    await page.screenshot({path:path.join(dir,stem+'-destination.png')});
  }
  const calls=await page.evaluate(()=>window.calls);
  assert.deepEqual(calls.filter(c=>c.path.includes('actions')).map(c=>c.status),['tier','lapsed'].includes(kind)?[201,200,200]:[201,200]);
  assert.equal(calls.filter(c=>c.path.endsWith('/confirm')).length,1);
  const docs=await rows();
  assert.equal(docs.length,1);
  if(canList)assert.equal(await page.$eval('#campaigns_table_body .campaign-edit',el=>el.dataset.id),String(docs[0]._id));
  else assert.ok(!calls.some(c=>c.path==='/api/campaigns'));
  const {status,sent_count,schedule_at,segment,channel}=docs[0];
  assert.equal(segment.type,kind);
  assert.ok(calls.find(c=>c.path.endsWith('/draft')).scopeMatched);
  assert.equal(channel,channelChoice);
  assert.equal(status,'draft');
  assert.equal(sent_count,0);
  assert.equal(schedule_at,null);
  assert.deepEqual(errors,[]);
  fs.writeFileSync(path.join(dir,stem+'.json'),JSON.stringify({kind,width,options,form,review,outcome,history,moduleVisible,canList,destination,calls,status,sent_count,schedule_at,segment,channel},null,2));
};
