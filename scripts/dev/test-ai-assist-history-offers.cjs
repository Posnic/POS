'use strict';
const assert = require('node:assert/strict');
const {chromium} = require('playwright');

async function main() {
  const invitation = new URL(process.env.ASSIST_BETA_URL);
  assert.equal(invitation.hostname, '127.0.0.1');
  const browser = await chromium.launch({channel:process.env.BROWSER_CHANNEL || 'msedge'});
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(invitation.href);
    async function post(path, data) {
      const response = await page.request.post(invitation.origin + path, {data});
      assert.ok(response.ok(), path+' returned '+response.status());
      return response.json();
    }
    await post('/beta/edition', {cloud:false});
    const prompt = 'Add History Test Cola Rs70';
    const original = (await post('/api/ask-posnic/ask', {question:prompt})).data;
    assert.equal(original.cloud_offer, 'signup');
    let resetAfter;
    for (let index=0; index<20; index++) {
      const seed=await page.request.post(invitation.origin+'/api/ask-posnic/ask',{data:{question:'How do I import items?'}});
      assert.equal(seed.status(),200);
      resetAfter=Number(seed.headers()['ratelimit-reset']);
    }
    // The history fixture creates a full page of chats within a single operator's rate window.
    assert.ok(resetAfter>=0 && resetAfter<=60);
    await new Promise(resolve=>setTimeout(resolve,(resetAfter+1)*1000));
    async function reopen() {
      await page.reload();
      await page.getByRole('button',{name:'Open AI Assist'}).click();
      await page.getByRole('button',{name:'Chat history',exact:true}).click();
      const drawer = page.locator('#assist-drawer');
      await drawer.getByRole('button',{name:'How do I import items?',exact:true}).first().waitFor();
      const match = drawer.getByRole('button',{name:prompt,exact:true});
      assert.equal(await match.count(),0);
      const [search] = await Promise.all([
        page.waitForResponse(r=>r.url().includes('/history/manage?q=')),
        drawer.getByRole('searchbox').fill('history test cola'),
      ]);
      assert.equal(search.status(),200,'History search response');
      await match.click();
      await page.getByText(original.answer,{exact:true}).waitFor();
    }
    const offer = page.locator('.assist-cloud-offer');
    await reopen();
    const attachments=page.getByRole('group',{name:'File attachments'});
    const microphone=page.getByRole('group',{name:'Voice input'});
    await attachments.hover();
    await attachments.getByRole('tooltip').filter({hasText:'Attach files and photos with Posnic Cloud'}).waitFor();
    await page.getByRole('textbox',{name:'Message AI Assist'}).focus();
    await page.keyboard.press('Tab');
    assert.equal(await attachments.evaluate(node=>document.activeElement===node),true);
    await page.mouse.move(0,0);
    assert.equal(await attachments.getByRole('tooltip').isVisible(),true);
    await page.keyboard.press('Escape');
    assert.equal(await attachments.getByRole('tooltip').count(),0);
    assert.equal(await page.getByRole('button',{name:'Add a file or photo'}).isDisabled(),true);
    await microphone.focus();
    await microphone.getByRole('tooltip').waitFor();
    assert.equal(await page.getByRole('button',{name:'Dictate'}).isDisabled(),true);
    assert.equal(new URL(await offer.getAttribute('href')).pathname,'/signup.html');
    await page.getByRole('button',{name:'New chat',exact:true}).click();
    const input=page.getByRole('textbox',{name:'Message AI Assist'});
    await input.fill('What was my profit today?');
    await input.press('Enter');
    await page.getByText(/With Posnic Cloud, you can run live shop reports/).waitFor();
    assert.equal(new URL(await offer.getAttribute('href')).pathname,'/signup.html');
    await post('/beta/edition', {cloud:false,expired:true});
    await reopen();
    const renewal = new URL(await offer.getAttribute('href'));
    await microphone.focus();
    assert.match(await microphone.getByRole('tooltip').innerText(),/Renew Posnic Cloud/);
    assert.equal(renewal.pathname,'/account.html');
    assert.equal(renewal.hash,'#subscription');
    const expired=(await post('/api/ask-posnic/ask',{question:'Show my top 2 receipts today'})).data;
    assert.equal(expired.cloud_offer,'renew');
    await post('/beta/edition', {cloud:true});
    await page.waitForFunction(async id=>{
      const r=await fetch('/api/ask-posnic/archive?offer=renew&edition=Expired&field=exchange&value='+encodeURIComponent(id));
      return r.ok && (await r.json()).rows[0]?.reportedEdition==='Expired';
    },expired.exchange_id,{timeout:75000,polling:500});
    const staff=await page.context().newPage();
    await staff.goto(invitation.origin+'/ask-posnic.html#insights');
    const signup=await staff.request.get(invitation.origin+'/api/ask-posnic/archive?offer=signup&field=exchange&value='+original.exchange_id);
    assert.deepEqual((await signup.json()).rows.map(row=>row.cloudOffer),['signup']);
    await staff.getByLabel('Cloud offer',{exact:true}).selectOption('renew');
    await staff.getByRole('button',{name:'Review questions and issues'}).click();
    await staff.getByText('Signup offers returned · 0 | Renewal offers returned · 1',{exact:true}).waitFor();
    const renewalGroup=staff.locator('#archive-summary details').filter({hasText:'Show my top 2 receipts today'}).first();
    await renewalGroup.locator('summary').click();
    await renewalGroup.getByRole('button',{name:'Review matching exchanges'}).click();
    await staff.locator('#archive-rows > details').filter({hasText:expired.exchange_id}).waitFor();
    await staff.close();
    const [activeAccess]=await Promise.all([
      page.waitForResponse(r=>r.url().endsWith('/ask-posnic/access')&&r.status()===200),
      reopen(),
    ]);
    assert.equal(await offer.count(),0);
    await page.getByRole('button',{name:'Close chat'}).click();
    const accessRoute='**/ask-posnic/access';
    await page.route(accessRoute,route=>route.fulfill({status:503,json:{message:'Access service unavailable'}}));
    await page.getByRole('button',{name:'Open AI Assist'}).click();
    await page.getByText('Access service unavailable',{exact:true}).waitFor();
    assert.equal(await page.getByRole('button',{name:'Add a file or photo'}).isDisabled(),true);
    await attachments.focus();
    assert.match(await attachments.getByRole('tooltip').innerText(),/Reopen AI Assist/);
    await page.unroute(accessRoute);
    const verifiedAccess=await activeAccess.json();
    assert.equal(verifiedAccess.data.cloud,true);
    await page.route(accessRoute,route=>route.fulfill({json:verifiedAccess}),{times:1});
    await page.getByRole('button',{name:'Close chat'}).click();
    await page.getByRole('button',{name:'Open AI Assist'}).click();
    await page.locator('#ai-assist-chat [data-do=attach]:enabled').waitFor();
    await page.getByRole('button',{name:'New chat',exact:true}).click();
    const salePrompt='Sell one Lime Soda for cash';
    await input.fill(salePrompt);
    await input.press('Enter');
    await page.getByRole('button',{name:'Confirm cash received'}).waitFor();
    // Use the shipped French labels for the next review, as on a translated till.
    const fr=require('../../languages/fr.json');
    await page.evaluate(labels=>{
      window.originalAssistWording=PosnicPro.i18n;
      PosnicPro.i18n={...PosnicPro.i18n,t:(key,english)=>labels[key]||english};
    },{lang_yes:fr.lang_yes,lang_no:fr.lang_no,lang_cancel:fr.lang_cancel});
    await input.fill('cancel');await input.press('Enter');
    await page.getByText('Checkout cancelled.',{exact:true}).waitFor();
    await input.fill(salePrompt);await input.press('Enter');
    await page.getByRole('button',{name:fr.lang_no}).click();
    await page.getByText(/Waiting for cash/).waitFor();
    await input.fill(fr.lang_yes.toUpperCase()+'!');
    const [confirmed]=await Promise.all([
      page.waitForResponse(r=>/\/cash-sales\/[a-f\d]{24}\/confirm$/.test(r.url())),
      input.press('Enter')
    ]);
    const saved=(await confirmed.json()).data;
    await page.evaluate(()=>{PosnicPro.i18n=window.originalAssistWording;delete window.originalAssistWording;});
    await page.getByText(/Cash sale recorded\. Receipt/).waitFor();
    await page.getByRole('button',{name:'New chat',exact:true}).click();
    await page.getByRole('button',{name:'Chat history',exact:true}).click();
    await page.locator('#assist-drawer').getByRole('button',{name:salePrompt,exact:true}).click();
    await page.locator('.assist-sale-review').filter({has:page.locator('.assist-sale-saved')}).locator('table').waitFor();
    assert.equal(await page.locator('.assist-record-actions a').first().getAttribute('href'),'#/sales/'+saved.sales_id);
    assert.equal(await page.getByRole('link',{name:'Download PDF'}).getAttribute('href'),'#/sales/'+saved.sales_id+'/pdf');
    await input.fill('print');
    await input.press('Enter');
    await page.getByRole('button',{name:'Print receipt '+saved.sale_number,exact:true}).click();
    await page.getByRole('dialog').getByText('Local beta · Sale '+saved.sales_id,{exact:true}).waitFor();
    await page.getByRole('dialog').getByRole('button',{name:'Close'}).click();
    // The seeded shop has a large existing bill plus the smaller cash sale above.
    const ranking='Show my top 2 receipts today';
    async function askFromChat(question){
      await input.fill(question);
      const [response]=await Promise.all([
        page.waitForResponse(r=>r.url().endsWith('/ask-posnic/ask') && r.request().method()==='POST'),
        input.press('Enter'),
      ]);
      assert.equal(response.status(),200);
      return (await response.json()).data;
    }
    const list=await askFromChat(ranking);
    assert.deepEqual(list.metrics.map(row=>row.label),['BETA-1042',saved.sale_number]);
    const printed=[];
    page.on('request',request=>{
      if(/\/receipts\/[a-f\d]{24}\/print$/.test(request.url()))
        printed.push({id:request.url().split('/').at(-2),confirmed:request.postDataJSON().confirmed});
    });
    const second=await askFromChat('Print the second one');
    assert.equal(second.receipt_print.id,saved.sales_id);
    const approve=page.getByRole('button',{name:'Print receipt '+saved.sale_number,exact:true}).last();
    await approve.waitFor();
    assert.deepEqual(printed,[]);
    await approve.click();
    await page.getByRole('dialog').getByText('Local beta · Sale '+saved.sales_id,{exact:true}).waitFor();
    await page.getByRole('dialog').getByRole('button',{name:'Close'}).click();
    const mode=page.getByRole('combobox',{name:'AI Assist access'});
    await Promise.all([
      page.waitForResponse(r=>r.url().endsWith('/ask-posnic/access') && r.request().method()==='PUT'),
      mode.selectOption('auto'),
    ]);
    await askFromChat(ranking);
    await askFromChat('Print the first receipt');
    await page.getByRole('dialog').getByText('Local beta · Sale '+list.ranked_receipts[0],{exact:true}).waitFor();
    assert.deepEqual(printed,[{id:saved.sales_id,confirmed:true},{id:list.ranked_receipts[0],confirmed:false}]);
    await page.getByRole('dialog').getByRole('button',{name:'Close'}).click();
    await Promise.all([
      page.waitForResponse(r=>r.url().endsWith('/ask-posnic/access') && r.request().method()==='PUT'),
      mode.selectOption('ask'),
    ]);
    const createPrompt='Add History Lookup Tea Rs50';
    const create=(await post('/api/ask-posnic/ask',{question:createPrompt})).data;
    await post('/api/ask-posnic/reviews/'+create.proposal+'/confirm',{});
    const edit=(await post('/api/ask-posnic/ask',{question:'Edit History Lookup Tea to Rs75'})).data;
    await post('/api/ask-posnic/reviews/'+edit.proposal+'/confirm',{});
    await page.getByRole('button',{name:'Chat history',exact:true}).click();
    await page.locator('#assist-drawer').getByRole('button',{name:createPrompt,exact:true}).click();
    const [itemDetail]=await Promise.all([
      page.waitForResponse(r=>/\/ask-posnic\/catalog\/[a-f\d]{24}$/.test(r.url())),
      page.getByRole('button',{name:'View item',exact:true}).click()
    ]);
    assert.equal(itemDetail.status(),200);
    assert.equal(Number((await itemDetail.json()).data.selling_price),75);
    await page.locator('.assist-item-details').filter({hasText:'History Lookup Tea'}).getByText('75',{exact:true}).waitFor();
    console.log('Verified search past the first 20 chats and current subscription offers in reopened POS history.');
  } finally { await browser.close(); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
