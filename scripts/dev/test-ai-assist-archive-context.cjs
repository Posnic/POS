'use strict';
const assert=require('node:assert/strict');
const {chromium}=require('playwright');

async function main(){
    const url=new URL(process.env.ASSIST_BETA_URL);
    assert.equal(url.hostname,'127.0.0.1');
    const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'msedge'});
    try{
        const page=await browser.newPage({locale:'en-IN',timezoneId:'Asia/Kolkata',extraHTTPHeaders:{'x-forwarded-for':'203.0.113.27'}});
        await page.goto(url.href);
        await page.getByRole('button',{name:'Open AI Assist'}).click();
        const input=page.getByRole('textbox',{name:'Message AI Assist'});
        await input.fill('How do I import items?');
        const [answer]=await Promise.all([
            page.waitForResponse(r=>r.url().endsWith('/ask-posnic/ask')),
            input.press('Enter')
        ]);
        const exchange=(await answer.json()).data.exchange_id;
        assert.ok(exchange);
        const archive=new URL('/api/ask-posnic/archive',url);
        let entry;
        for(let attempt=0;attempt<50&&!entry;attempt++){
            const response=await page.request.get(archive.href);
            assert.equal(response.status(),200);
            entry=(await response.json()).rows.find(r=>r._id===exchange);
            if(!entry)await new Promise(resolve=>setTimeout(resolve,200));
        }
        assert.ok(entry,'POS outbox did not deliver this exchange');
        assert.equal(entry.context.operatorName,'Beta owner');
        assert.equal(entry.context.outletCountry,'India');
        assert.equal(entry.context.shopMode,'Retail');
        assert.equal(entry.context.browser,'Edge');
        assert.equal(entry.context.clientType,'Web POS');
        assert.equal(entry.context.locale,'en-IN');
        assert.ok(['Asia/Kolkata','Asia/Calcutta'].includes(entry.context.timezone));
        assert.ok(entry.context.peerIp);
        assert.equal(entry.context.clientIp,entry.context.peerIp);
        assert.notEqual(entry.context.clientIp,'203.0.113.27');
        assert.ok(entry.relayIp);
        await page.goto(new URL('/ask-posnic.html#chats',url).href);
        const row=page.locator('#archive-rows > details').filter({hasText:entry.conversation}).first();
        await row.locator('summary').first().click();
        await row.getByText('Customer and device details',{exact:true}).click();
        const fields=row.locator('.assist-context');
        await fields.getByText('India',{exact:true}).waitFor();
        await fields.getByText('Web POS',{exact:true}).waitFor();
        await fields.getByText('Retail',{exact:true}).waitFor();
        assert.match(await fields.innerText(),/Peer IP seen by POS/);
        assert.match(await fields.innerText(),/Relay IP seen by website/);
        await page.getByLabel('Find by').selectOption('conversation');
        const search=page.getByLabel('Search for',{exact:true});
        await search.fill(entry.conversation);
        await page.getByLabel('Feedback',{exact:true}).selectOption('unrated');
        // Exercise a failed second page using a deterministic continuation cursor.
        // The ordinary search, scope and successful retry still use the beta API.
        const filteredArchive=u=>u.pathname==='/api/ask-posnic/archive'&&u.searchParams.get('value')===entry.conversation;
        let failedUrl;
        await page.route(filteredArchive,async route=>{
            const requested=new URL(route.request().url());
            if(!requested.searchParams.has('before')){
                const response=await route.fetch();
                return route.fulfill({response,json:{...await response.json(),more:true}});
            }
            if(!failedUrl){
                failedUrl=requested.href;
                return route.fulfill({status:503,json:{error:'The chat archive is temporarily unavailable.'}});
            }
            assert.equal(requested.href,failedUrl);
            return route.continue();
        });
        await Promise.all([
            page.waitForResponse(r=>r.url().includes('rating=unrated') && r.status()===200),
            page.getByRole('button',{name:'Search chats'}).click()
        ]);
        await row.waitFor();
        await page.locator('#archive-more').click();
        await page.getByText('Page 2 unavailable',{exact:true}).waitFor();
        assert.equal(await search.inputValue(),entry.conversation);
        assert.equal(await page.getByLabel('Feedback',{exact:true}).inputValue(),'unrated');
        await page.getByRole('button',{name:'Retry this page'}).click();
        await page.getByText('Page 2 · 0 exchanges',{exact:true}).waitFor();
        await page.unroute(filteredArchive);
        await page.locator('#archive-prev').click();
        await row.waitFor();
        await search.fill('absent-conversation-id');
        await search.press('Enter');
        await page.getByText('No archived exchanges.',{exact:true}).waitFor();
        await page.getByRole('button',{name:'Reset',exact:true}).click();
        await row.waitFor();
        await page.getByRole('link',{name:'Feedback insights',exact:true}).click();
        await page.getByLabel('Edition',{exact:true}).selectOption(entry.reportedEdition);
        await page.getByLabel('Shop mode',{exact:true}).selectOption('Retail');
        await page.getByRole('button',{name:'Review questions and issues'}).click();
        const group=page.locator('#archive-summary details').filter({hasText:'How do I import items?'}).first();
        await group.locator('summary').click();
        const [drilldown]=await Promise.all([
            page.waitForResponse(r=>r.url().includes('/archive?')&&new URL(r.url()).searchParams.get('shopMode')==='Retail'),
            group.getByRole('button',{name:'Review matching exchanges'}).click(),
        ]);
        assert.equal(drilldown.status(),200);
        await row.waitFor();
        assert.match(await page.locator('#archive-group').innerText(),/Frequently asked questions/);
        assert.ok((await page.locator('#archive-group').innerText()).includes(entry.reportedEdition));
        await row.locator('summary').first().click();
        await row.getByRole('button',{name:'Open conversation transcript'}).click();
        await row.getByRole('heading',{name:'Conversation transcript'}).waitFor();
        await page.getByRole('button',{name:'Reset',exact:true}).click();
        assert.equal(await page.locator('#archive-group').isVisible(),false);
        for(const [platform,version,os,label] of [['android','35','Android','Android API level 35'],['ios','18.2','iOS','iOS 18.2']]){
            const response=await page.request.post(new URL('/api/ask-posnic/ask',url).href,{
                data:{question:'How do I import items?',client:{surface:'mobile',platform,platformVersion:version}},
                headers:{'user-agent':'Posnic handset fixture'}
            });
            assert.equal(response.status(),200);
            const id=(await response.json()).data.exchange_id;
            await page.waitForFunction(async exchange=>{
                const r=await fetch('/api/ask-posnic/archive?field=exchange&value='+encodeURIComponent(exchange));
                return r.ok && (await r.json()).rows.length===1;
            },id);
            const archived=await page.request.get(archive.href+'?field=exchange&value='+id);
            const context=(await archived.json()).rows[0].context;
            assert.equal(context.clientType,'Mobile app');
            assert.equal(context.os,os);
            assert.equal(context.platformVersion,label);
            assert.equal(context.browser,undefined);
        }
        for(const [field,value,property] of [['os','Android','os'],['client','Mobile app','clientType'],['country','India','outletCountry'],
            ['clientIp',entry.context.clientIp,'clientIp'],['peerIp',entry.context.peerIp,'peerIp'],['relayIp',entry.relayIp,'relayIp']]){
            await page.getByLabel('Find by').selectOption(field);
            await search.fill(value);
            const [filtered]=await Promise.all([
                page.waitForResponse(r=>r.url().includes('/archive?')&&new URL(r.url()).searchParams.get('field')===field),
                page.getByRole('button',{name:'Search chats'}).click()
            ]);
            const matches=(await filtered.json()).rows;
            assert.ok(matches.length>0 && matches.every(r=>(field==='relayIp'?r[property]:r.context[property])===value));
        }
        const conversation=require('node:crypto').randomBytes(12).toString('hex');
        const question='Sell two Coke 300 ml at INR 17 each for cash';
        const rejected=await page.request.post(new URL('/api/ask-posnic/ask',url).href,{
            data:{question,conversation_id:conversation}
        });
        assert.equal(rejected.status(),400);
        const {message}=await rejected.json();
        assert.match(message,/quoted ₹17.00.*outlet price is ₹70.00/);
        const lookup=archive.href+'?field=conversation&value='+conversation;
        await page.waitForFunction(async endpoint=>{
            const result=await fetch(endpoint);
            return result.ok && (await result.json()).rows.some(row=>row.outcome==='error');
        },lookup);
        const [failure]=(await (await page.request.get(lookup)).json()).rows;
        assert.equal(failure.question,question);
        assert.equal(failure.answer,message);
        assert.ok(!failure.feedback);
        assert.equal(failure.reportedOperator,entry.reportedOperator);
        await page.getByLabel('Find by').selectOption('conversation');
        await search.fill(conversation);
        await page.getByRole('button',{name:'Search chats'}).click();
        const failedRow=page.locator('#archive-rows > details').filter({hasText:conversation});
        await failedRow.locator('summary').first().click();
        await failedRow.getByText(message,{exact:true}).waitFor();
        await failedRow.getByText('No rating given',{exact:true}).waitFor();
        await failedRow.getByText('Review as a test case',{exact:true}).click();
        await failedRow.getByRole('button',{name:'Save test case'}).waitFor();
        console.log('Verified browser → POS → archive → staff view for the new exchange.');
    }finally{await browser.close()}
}
main().catch(error=>{console.error(error);process.exitCode=1});
