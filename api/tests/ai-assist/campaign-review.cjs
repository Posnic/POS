/* global document, window, PosnicPro */
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');

module.exports=async function campaignReview(t,{url,token,branch,db,scope,rows,width,kind}){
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
  const html=fs.readFileSync(path.join(root,'modules/ask_posnic.html'),'utf8');
  await page.evaluate(html=>{
    document.body.innerHTML='<main id="ask_posnic_thread"></main>'+html;
  },html);
  for(const file of ['jquery.min.js','bootstrap.min.js'])await page.addScriptTag({path:path.join(root,'static/script/js',file)});
  await page.evaluate(({token,branch,kind})=>{
    window.calls=[];
    let draftId;
    const request=async(o,ok,fail)=>{
      const target=new URL('/api/'+o.url,window.location.origin);
      if(!(draftId && target.pathname==='/api/ask-posnic/actions/'+draftId) && !['/api/campaigns/audience-options','/api/ask-posnic/actions/draft','/api/ask-posnic/actions/confirm'].includes(target.pathname))
        throw Error('Unexpected campaign request');
      const res=await fetch(target,{headers:{authorization:'Bearer '+token,'x-branch-id':branch,'content-type':'application/json'},method:o.method,body:o.data});
      const json=await res.json();
      window.calls.push({path:target.pathname,status:res.status});
      if(!res.ok && fail)return fail({responseJSON:json});
      if(target.pathname.endsWith('/draft'))draftId=json.data.id;
      // A mismatched acknowledgement must lead to a scoped status read, not a duplicate POST.
      if(kind==='tier' && target.pathname.endsWith('/confirm'))json.data.id='000000000000000000000000';
      ok(json);
    };
    window.PosnicPro={request,get:(url,ok)=>request({url,method:'GET'},ok),i18n:{t:(k,v)=>v},alert:(type,message)=>{throw Error(message);}};
  },{token,branch:String(branch),kind});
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
  await page.evaluate(()=>PosnicPro.askposnic.prepareAction('campaign'));
  await page.waitForSelector('#ask_campaign_modal.show');
  await page.waitForFunction(()=>document.querySelector('#ask_campaign_modal').contains(document.activeElement));
  await page.type('#ask_campaign_name','Weekend tea');
  await page.select('#ask_campaign_channel','sms');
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
  for(const text of [audience,'SMS','Tea sale on Friday','Draft only'])assert.ok(review.includes(text),review);
  assert.equal((await rows()).length,0);
  await page.click('#ask_draft_confirm');
  await page.waitForFunction(()=>window.calls.some(c=>c.path.endsWith('/confirm')));
  if(kind==='tier')await page.waitForFunction(()=>window.calls.length===3);
  const calls=await page.evaluate(()=>window.calls);
  assert.deepEqual(calls.filter(c=>c.path.includes('actions')).map(c=>c.status),kind==='tier'?[201,200,200]:[201,200]);
  assert.equal(calls.filter(c=>c.path.endsWith('/confirm')).length,1);
  const docs=await rows();
  assert.equal(docs.length,1);
  const {status,sent_count,schedule_at,segment,channel}=docs[0];
  assert.equal(segment.type,kind);
  assert.equal(channel,'sms');
  assert.equal(status,'draft');
  assert.equal(sent_count,0);
  assert.equal(schedule_at,null);
  assert.deepEqual(errors,[]);
  fs.writeFileSync(path.join(dir,stem+'.json'),JSON.stringify({kind,width,form,review,calls,status,sent_count,schedule_at,segment,channel},null,2));
};
