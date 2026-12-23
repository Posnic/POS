'use strict';
const assert=require('node:assert/strict');
const {chromium}=require('playwright');

async function main(){
    const url=new URL(process.env.ASSIST_BETA_URL);
    assert.equal(url.hostname,'127.0.0.1');
    const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'msedge'});
    try{
        const page=await browser.newPage();
        await page.goto(url.href);
        await page.getByRole('button',{name:'Open AI Assist'}).click();
        const input=page.getByRole('textbox',{name:'Message AI Assist'});
        await input.fill('How do I import items?');
        await input.press('Enter');
        await page.getByRole('button',{name:'Not helpful',exact:true}).click();
        await page.getByLabel('What went wrong').selectOption('incomplete');
        await page.getByLabel('Optional feedback').fill('Please explain the SKU column.');
        await page.getByRole('button',{name:'Send feedback'}).click();
        await page.getByText('Feedback saved',{exact:true}).waitFor();
        await page.getByRole('button',{name:'New chat',exact:true}).click();
        await page.getByRole('button',{name:'Chat history',exact:true}).click();
        await page.locator('#assist-drawer').getByRole('button',{name:'How do I import items?',exact:true}).first().click();
        const savedVote=page.getByRole('button',{name:'Not helpful',exact:true});
        await page.getByText('Feedback saved',{exact:true}).waitFor();
        assert.equal(await savedVote.getAttribute('aria-pressed'),'true');
        assert.equal(await savedVote.isDisabled(),true);
        await page.getByRole('button',{name:'Close chat'}).click();
        await page.getByRole('link',{name:'Settings',exact:true}).click();
        await page.getByRole('button',{name:'Contact support'}).click();
        await page.getByLabel('Reply email').fill('fixture@example.invalid');
        const detail='Review the import instructions '+Date.now();
        await page.getByLabel('Describe the issue').fill(detail);
        const send=page.getByRole('button',{name:'Send to Posnic Support'});
        const submit=async()=>{
            const [response]=await Promise.all([
                page.waitForResponse(r=>r.url().endsWith('/ask-posnic/support')),
                send.click()
            ]);
            return response;
        };
        let response=await submit();
        if(response.status()===429){
            // The shared fixture preserves the website's 20-second submission limit.
            await new Promise(resolve=>setTimeout(resolve,20500));
            response=await submit();
        }
        assert.equal(response.status(),200);
        const status=page.getByText(/Support request saved\. Reference/);
        await status.waitFor();
        const reference=(await status.innerText()).trim().split(' ').at(-1);
        await page.getByRole('link',{name:'Support desk'}).click();
        const lookup=page.getByLabel('Ticket reference');
        const legacy=page.locator('a.ticket').filter({hasText:'operator@example.invalid'}).first();
        const olderRef=(await legacy.getAttribute('href')).slice(-6);
        async function findReference(value){
            await lookup.fill(value.toLowerCase());
            const [response]=await Promise.all([
                page.waitForResponse(r=>r.url().includes('/api/support-desk?')&&new URL(r.url()).searchParams.get('reference')===value.toUpperCase()),
                page.getByRole('button',{name:'Find',exact:true}).click()
            ]);
            assert.equal(response.status(),200);
            const {rows}=await response.json();
            assert.ok(rows.length && rows.every(r=>r._id.toUpperCase().endsWith(value.toUpperCase())));
        }
        await findReference(olderRef);
        await findReference(reference);
        await page.locator('a.ticket').filter({hasText:'fixture@example.invalid'}).first().click();
        assert.equal(new URL(page.url()).hash.slice(-6).toUpperCase(),reference);
        await page.getByText(detail,{exact:true}).waitFor();
        await page.getByLabel('Update type').selectOption('reply');
        const reply='Please review the SKU in column two. Ticket '+reference;
        await page.getByLabel('Message',{exact:true}).fill(reply);
        await page.getByRole('button',{name:'Send email',exact:true}).click();
        const sent=page.locator('article.reply').filter({hasText:reply});
        await sent.getByText(/Accepted by mail provider/).waitFor();
        const mailbox=await page.request.get(new URL('/beta/mail',url).href);
        const copies=(await mailbox.json()).filter(mail=>mail.text===reply);
        assert.equal(copies.length,1);
        assert.ok(copies[0].messageId);
        await sent.getByText('Email message ID · '+copies[0].messageId,{exact:true}).waitFor();
        const unknown='Fixture reply with a lost acknowledgement';
        await page.getByLabel('Update type').selectOption('reply');
        await page.getByLabel('Message',{exact:true}).fill(unknown);
        await page.getByRole('button',{name:'Send email',exact:true}).click();
        const unresolved=page.locator('article.reply').filter({hasText:unknown});
        await unresolved.getByText('Record provider result',{exact:true}).click();
        const captured=await page.request.get(new URL('/beta/mail',url).href);
        const accepted=(await captured.json()).find(mail=>mail.text===unknown);
        assert.ok(accepted?.messageId);
        await unresolved.getByLabel('Provider result',{exact:true}).selectOption('accepted');
        await unresolved.getByLabel('Provider log reference').fill(accepted.messageId);
        await page.getByLabel('Message',{exact:true}).fill('Staff draft retained during verification');
        await unresolved.getByRole('button',{name:'Save delivery result'}).click();
        await unresolved.getByText(/Provider accepted · verified by beta@example.invalid/).waitFor();
        await unresolved.getByText(/Accepted by mail provider/).waitFor();
        assert.equal(await page.getByLabel('Message',{exact:true}).inputValue(),'Staff draft retained during verification');
        const after=await page.request.get(new URL('/beta/mail',url).href);
        assert.equal((await after.json()).filter(mail=>mail.text===unknown).length,1);
        await page.getByLabel('Update type').selectOption('incoming');
        await page.getByLabel('Sender email').fill('fixture@example.invalid');
        await page.getByLabel('Original Message-ID').fill('<'+reference+'@example.invalid>');
        await page.getByLabel('Message',{exact:true}).fill('The corrected SKU worked.');
        await page.getByRole('button',{name:'Record email',exact:true}).click();
        const incoming=page.locator('article.reply').filter({hasText:'The corrected SKU worked.'});
        await incoming.getByText('Email from customer',{exact:true}).waitFor();
        assert.match(await incoming.innerText(),/From fixture@example.invalid/);
        const link=page.getByRole('link',{name:'Open archived chat and feedback'});
        await link.waitFor();
        const ticketKey=new URL(page.url()).hash.slice(1);
        for(let i=1;i<=26;i++){
            const result=await page.request.post(url.origin+'/api/support-desk/'+ticketKey+'/messages',{
                data:{kind:'note',text:'Pagination fixture '+i,requestId:require('node:crypto').randomUUID()}
            });
            assert.equal(result.status(),200);
        }
        await page.reload();
        await page.getByText('Pagination fixture 26',{exact:true}).waitFor();
        assert.equal(await page.getByText('Pagination fixture 1',{exact:true}).count(),0);
        await page.getByLabel('Message',{exact:true}).fill('Unsent staff draft');
        await page.getByRole('button',{name:'Load older updates'}).click();
        await page.getByText('Pagination fixture 1',{exact:true}).waitFor();
        assert.equal(await page.getByLabel('Message',{exact:true}).inputValue(),'Unsent staff draft');
        assert.equal(await page.locator('.thread article.note').count(),26);
        const archiveUrl=new URL(await link.getAttribute('href'),url);
        const exchange=archiveUrl.searchParams.get('exchange');
        // Feedback travels through the POS outbox independently of the support ticket.
        await page.waitForFunction(async id=>{
            const response=await fetch('/api/ask-posnic/archive?field=exchange&value='+encodeURIComponent(id));
            return response.ok && (await response.json()).rows[0]?.feedback?.rating==='not_helpful';
        },exchange,{timeout:75000,polling:500});
        await link.click();
        const thread=page.locator('#archive-rows article');
        await thread.getByText('Please explain the SKU column.',{exact:true}).waitFor();
        await thread.getByText('Reason: Missing a step',{exact:true}).waitFor();
        await thread.getByText('How do I import items?',{exact:true}).waitFor();
        await thread.getByText('Sources for this answer',{exact:true}).click();
        await thread.getByText('How do I import items? · Revision 1',{exact:true}).waitFor();
        const evaluation=thread.locator('details').filter({has:page.locator('summary',{hasText:'Review as a test case'})}).first();
        await evaluation.locator('summary').click();
        await evaluation.getByText('Original response intent · guided_help',{exact:true}).waitFor();
        assert.equal(await evaluation.getByRole('combobox',{name:'Replay edition'}).inputValue(),'Cloud');
        await evaluation.getByLabel('Test question',{exact:true}).fill('How do I import items?');
        await evaluation.getByLabel('Expected intent',{exact:true}).fill('guided_help');
        const phrase=evaluation.getByLabel('Expected phrase in the answer');
        await phrase.fill('missing example column');
        await evaluation.getByRole('button',{name:'Check published answer'}).click();
        await evaluation.getByText('Expected phrase missing from published knowledge',{exact:true}).waitFor();
        await phrase.fill('download the sample file');
        await evaluation.getByRole('button',{name:'Check published answer'}).click();
        await evaluation.getByText('Expected phrase found in published knowledge',{exact:true}).waitFor();
        await evaluation.getByLabel('Expected Cloud offer').selectOption('none');
        await evaluation.getByLabel('Expected proposed action').selectOption('none');
        await evaluation.getByRole('button',{name:'Save test case'}).click();
        await evaluation.getByText('Test case saved',{exact:true}).waitFor();
        await page.getByLabel('Test case',{exact:true}).selectOption('saved');
        await page.getByRole('button',{name:'Search chats',exact:true}).click();
        const reviewed=page.locator('#archive-rows > details').filter({hasText:exchange});
        await reviewed.locator(':scope > summary').click();
        await reviewed.getByText(/Test case updated by beta@example.invalid/).waitFor();
        await page.getByRole('combobox',{name:'Export edition'}).selectOption('Cloud');
        const download=page.getByRole('link',{name:'Download reviewed test cases'});
        const shopMode=page.getByRole('combobox',{name:'Export shop mode'});
        await shopMode.selectOption('Restaurant');
        const otherShop=await page.request.get(new URL(await download.getAttribute('href'),url).href);
        assert.deepEqual(await otherShop.json(),[]);
        await shopMode.selectOption('Retail');
        const exported=await page.request.get(new URL(await download.getAttribute('href'),url).href);
        assert.match(exported.headers()['content-disposition'],/assist-evaluations-cloud-retail\.json/);
        const cases=await exported.json();
        assert.deepEqual(Object.keys(cases.find(entry=>entry.expected==='download the sample file')).sort(),['edition','expected','expectedAction','expectedOffer','intent','prompt','shopMode']);
        assert.equal(cases[0].expectedAction,'none');
        assert.equal(cases[0].expectedOffer,'none');
        assert.equal(cases[0].edition,'Cloud');
        assert.equal(cases[0].shopMode,'Retail');
        if(process.env.ASSIST_BETA_CASE_EXPORT)
            await require('node:fs/promises').writeFile(process.env.ASSIST_BETA_CASE_EXPORT,JSON.stringify(cases),{flag:'wx'});
        await page.getByLabel('Test case',{exact:true}).selectOption('none');
        await page.getByRole('button',{name:'Search chats',exact:true}).click();
        await page.getByText('No archived exchanges.',{exact:true}).waitFor();
        await page.getByLabel('Find by').selectOption('text');
        await page.getByLabel('Search for',{exact:true}).fill('"SKU column"');
        await page.getByLabel('Feedback',{exact:true}).selectOption('not_helpful');
        await page.getByLabel('Test case',{exact:true}).selectOption('saved');
        await page.getByRole('button',{name:'Search chats',exact:true}).click();
        const found=page.locator('#archive-rows > details').filter({hasText:exchange});
        await found.locator('summary').first().click();
        await found.getByText('Please explain the SKU column.',{exact:true}).waitFor();
        await page.getByRole('link',{name:'Feedback insights',exact:true}).click();
        const archived=await page.request.get(new URL('/api/ask-posnic/archive?field=exchange&value='+encodeURIComponent(exchange),url).href);
        const topic=(await archived.json()).rows[0].topic;
        const guide=page.locator('#archive-summary details').filter({has:page.locator('summary',{hasText:'How do I import items? · Revision 1'})});
        await guide.locator('summary').click();
        await guide.getByRole('button',{name:'Review matching exchanges'}).click();
        await page.locator('#archive-rows > details').filter({hasText:exchange}).first().waitFor();
        assert.match(await page.locator('#archive-group').innerText(),/Revision 1/);
        await page.getByRole('link',{name:'Feedback insights',exact:true}).click();
        const group=page.locator('#archive-summary details').filter({has:page.locator('summary',{hasText:topic+' · '})});
        await group.locator('summary').click();
        await group.getByRole('button',{name:'Read negative feedback'}).click();
        await page.locator('#archive-rows > details').filter({hasText:exchange}).first().waitFor();
        assert.equal(await page.getByLabel('Feedback',{exact:true}).inputValue(),'not_helpful');
        await page.getByRole('link',{name:'Feedback insights',exact:true}).click();
        await Promise.all([
            page.waitForResponse(r=>r.url().includes('/archive/insights?')&&new URL(r.url()).searchParams.get('reason')==='incomplete'),
            page.getByRole('button',{name:/^Missing a step · \d+$/}).click()
        ]);
        assert.equal(await page.getByLabel('Operator feedback',{exact:true}).inputValue(),'incomplete');
        await group.locator('summary').click();
        await group.getByRole('button',{name:'Review matching exchanges'}).click();
        await page.locator('#archive-rows > details').filter({hasText:exchange}).first().waitFor();
        assert.match(await page.locator('#archive-group').innerText(),/Missing a step/);
        assert.equal(await page.getByLabel('Feedback',{exact:true}).isDisabled(),true);
        await page.getByRole('link',{name:'Archive controls',exact:true}).click();
        const [impactResponse]=await Promise.all([
            page.waitForResponse(r=>r.url().endsWith('/archive/clear-preview')),
            page.getByRole('button',{name:'Clear central archive…'}).click()
        ]);
        const impact=await impactResponse.json();
        assert.ok(impact.negative>=1);
        await page.getByText(new RegExp(impact.negative+' negative votes and '+impact.evaluations+' saved evaluation cases')).waitFor();
        assert.equal(await page.getByRole('button',{name:'Permanently clear these exchanges'}).isDisabled(),true);
        await page.goto(new URL('/support-desk.html',url).href);
        await page.getByText('Create ticket from email',{exact:true}).click();
        await page.getByLabel('Sender email').fill('sample@example.invalid');
        await page.getByLabel('Original Message-ID').fill('<new-desk-case@example.invalid>');
        await page.getByLabel('Subject',{exact:true}).fill('Sample mailbox enquiry');
        await page.getByLabel('Received message').fill('Which columns go in an item CSV?');
        await page.getByRole('button',{name:'Create ticket',exact:true}).click();
        await page.getByRole('heading',{name:'Sample mailbox enquiry'}).waitFor();
        const updateType=page.getByLabel('Update type'),message=page.getByLabel('Message',{exact:true});
        await message.fill('Private staff observations');
        await page.getByRole('button',{name:'Assign to me'}).click();
        await page.getByText('Assigned to beta@example.invalid',{exact:true}).waitFor();
        assert.equal(await message.inputValue(),'Private staff observations');
        await updateType.selectOption('reply');
        assert.equal(await message.inputValue(),'');
        await message.fill('Your CSV can include an item code.');
        const state=page.getByLabel('Ticket status');
        await state.selectOption('Waiting for customer');
        await page.locator('#state:enabled').waitFor();
        assert.equal(await state.inputValue(),'Waiting for customer');
        await updateType.selectOption('incoming');
        assert.equal(await message.inputValue(),'');
        await updateType.selectOption('note');
        assert.equal(await message.inputValue(),'Private staff observations');
        await updateType.selectOption('reply');
        assert.equal(await message.inputValue(),'Your CSV can include an item code.');
        const submissions=[];
        const messageRoute='**/api/support-desk/email/*/messages';
        await page.route(messageRoute,async route=>{
            submissions.push(route.request().postDataJSON());
            if(submissions.length===1)await route.fetch();
            if(submissions.length<=2)return route.abort('connectionreset');
            await route.continue();
        });
        async function lostSubmission(label){
            const button=page.getByRole('button',{name:label,exact:true});
            await Promise.all([page.waitForEvent('requestfailed',req=>req.url().endsWith('/messages')),button.click()]);
            await button.and(page.locator(':enabled')).waitFor();
        }
        await lostSubmission('Send email');
        await updateType.selectOption('note');
        await lostSubmission('Save internal note');
        await updateType.selectOption('reply');
        await page.getByRole('button',{name:'Send email',exact:true}).click();
        await page.getByText(/sample@example.invalid · Accepted by mail provider/).waitFor();
        assert.equal(submissions.length,3);
        assert.equal(submissions[0].requestId,submissions[2].requestId);
        assert.notEqual(submissions[1].requestId,submissions[2].requestId);
        await page.unroute(messageRoute);
        await updateType.selectOption('incoming');
        await page.getByLabel('Sender email').fill('sample@example.invalid');
        await page.getByLabel('Original Message-ID').fill('<follow-up-desk-case@example.invalid>');
        await message.fill('The item code worked. Thank you.');
        await page.getByRole('button',{name:'Record email',exact:true}).click();
        await page.getByText('The item code worked. Thank you.',{exact:true}).waitFor();
        assert.equal(await page.getByText('Private staff observations',{exact:true}).count(),0);
        await page.getByRole('button',{name:'View customer tickets'}).click();
        await page.getByText('Customer history · All inboxes',{exact:true}).waitFor();
        await page.locator('a.ticket').filter({hasText:'Sample mailbox enquiry'}).click();
        await page.getByRole('heading',{name:'Sample mailbox enquiry'}).waitFor();
        console.log('Verified a rated chat through the shared Support desk to the archived exchange.');
    }finally{await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
