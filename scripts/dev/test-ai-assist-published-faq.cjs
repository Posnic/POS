'use strict';
const assert = require('node:assert/strict');
const {chromium} = require('playwright');

async function main(){
  const invitation=new URL(process.env.ASSIST_BETA_URL);
  assert.equal(invitation.hostname,'127.0.0.1');
  const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'msedge'});
  try {
    const page=await browser.newPage();
    await page.goto(invitation.href);
    const client=page.request;
    async function request(method,path,body){
      const response=await client.fetch(invitation.origin+path,{method,data:body});
      assert.ok(response.ok(),path+' returned '+response.status());
      return response.json();
    }
    const library='/api/ask-posnic/knowledge';
    const question='How do I import the winter catalogue?';
    const draft=await request('POST',library,{title:question,kind:'faq',visibility:'customer',content:'Start with the Winter A item template.'});
    await page.getByRole('button',{name:'Open AI Assist'}).click();
    const input=page.getByRole('textbox',{name:'Message AI Assist'});
    async function ask(prompt=question.toUpperCase().replace('?','')){
      const index=await page.locator('.assist-answer').count();
      await input.fill(prompt);
      const [response]=await Promise.all([
        page.waitForResponse(r=>r.url().endsWith('/ask-posnic/ask')),input.press('Enter')
      ]);
      const answer=(await response.json()).data;
      assert.equal(await page.locator('.assist-answer').nth(index).innerText(),answer.answer);
      return answer;
    }
    assert.doesNotMatch((await ask()).answer,/Winter A/);
    const status=(id,value)=>request('PATCH',library+'/'+id+'/status',{status:value});
    await status(draft._id,'published');
    const first=await ask();assert.equal(first.answer,draft.content);assert.equal(first.mode,'exact_faq');
    const revised=await request('POST',library+'/'+draft._id+'/revise',{content:'Start with the Winter B item template.'});
    const parallel=await Promise.all([draft,revised,draft,revised].map((parent,index)=>
      request('POST',library+'/'+parent._id+'/revise',{content:'Alternate draft '+index})));
    assert.deepEqual(parallel.map(row=>row.version).sort((a,b)=>a-b),[3,4,5,6]);
    assert.equal((await ask()).answer,draft.content);
    await status(revised._id,'published');
    await request('POST','/beta/edition',{cloud:false});
    const next=await ask();assert.equal(next.answer,revised.content);assert.equal(next.citations[0].revision,'2');
    assert.equal(next.tool,undefined);assert.equal(next.cloud_offer,'signup');
    const paraphrased=await ask('How can I import the winter catalogue?');
    assert.equal(paraphrased.answer,revised.content);assert.equal(paraphrased.mode,'exact_faq');
    assert.equal(paraphrased.tool,undefined);assert.equal(paraphrased.cloud_offer,'signup');
    await status(revised._id,'retired');
    assert.doesNotMatch((await ask()).answer,/Winter [AB]/);
    const guide=await request('POST',library,{title:'Amber crate procedure',kind:'markdown',
      visibility:'customer',content:'For amber crate reconciliation, scan the amber tag at the receiving counter.'});
    const query='How does amber crate reconciliation work?';
    assert.doesNotMatch((await ask(query)).answer,/scan the amber tag/i);
    await status(guide._id,'published');
    const result=await ask(query);
    assert.match(result.answer,/scan the amber tag/i);
    assert.ok(result.citations.some(c=>c.central && c.title===guide.title));
    await status(guide._id,'retired');
    assert.doesNotMatch((await ask(query)).answer,/scan the amber tag/i);
    console.log('Verified FAQ draft, publication, revision and retirement through customer chat in both editions.');
  }finally{await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
