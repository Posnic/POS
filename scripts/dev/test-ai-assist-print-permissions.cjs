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
        const mode=page.locator('button[data-picker="access"]');
        const labels={read:'Read only',ask:'Ask before changes',auto:'Auto-approve routine changes'};
        async function changeMode(value){
            await mode.click();
            const [response]=await Promise.all([
                page.waitForResponse(r=>r.request().method()==='PUT' && r.url().endsWith('/ask-posnic/access')),
                page.locator('.assist-picker-row').getByText(labels[value],{exact:true}).click()
            ]);
            assert.equal(response.status(),200);
        }
        const input=page.getByRole('textbox',{name:'Message AI Assist'});
        await input.fill('Could you add an item called Shared Counter Tea for 75 rupees?');
        await input.press('Enter');
        const approveItem=page.getByRole('button',{name:'Approve change',exact:true});
        await approveItem.waitFor();
        await changeMode('read');
        assert.equal(await approveItem.isDisabled(),true);
        await changeMode('ask');
        const api=new URL('/api/ask-posnic/',url);
        const competing=await page.request.post(api+'ask',{data:{question:'Add Shared Counter Tea Rs70'}});
        assert.equal(competing.status(),200);
        const other=(await competing.json()).data;
        const completed=await page.request.post(api+'reviews/'+other.proposal+'/confirm',{data:{}});
        assert.equal(completed.status(),200);
        await approveItem.click();
        await page.getByText(/Shared Counter Tea already exists.*INR 70/).waitFor();
        await page.getByRole('button',{name:'View item',exact:true}).click();
        await page.locator('.assist-item-details').filter({hasText:'Shared Counter Tea'}).getByText('70',{exact:true}).waitFor();
        await changeMode('auto');
        const intercepted=Promise.withResolvers(),release=Promise.withResolvers();
        const calls=[];
        await page.route('**/receipts/*/print',async route=>{
            const reply=await route.fetch();
            calls.push(route.request().postDataJSON().confirmed);
            if(calls.length===1){
                assert.equal((await reply.json()).data.confirmationRequired,false);
                intercepted.resolve();
                await release.promise;
            }
            await route.fulfill({response:reply});
        });
        await input.fill('What were total sales and the max transaction today?');
        await input.press('Enter');
        await page.getByText(/Receipt BETA-1042.*Total recorded sales for the same period were INR 4850.00 across 1 bill/).first().waitFor();
        await input.fill('Print that receipt');
        await input.press('Enter');
        const print=page.getByRole('button',{name:'Print receipt BETA-1042'});
        await print.waitFor();
        const timeout=setTimeout(()=>intercepted.reject(Error('Automatic print did not reach the receipt API.')),10000);
        try{await intercepted.promise;}finally{clearTimeout(timeout);}
        await changeMode('read');
        release.resolve();
        await page.waitForSelector('[data-pending-receipt]:disabled');
        assert.equal(await page.getByRole('dialog').count(),0);
        await changeMode('ask');
        await print.click();
        await page.getByRole('dialog').getByText('Receipt print request captured').waitFor();
        assert.deepEqual(calls,[false,true]);
        assert.equal(await page.getByRole('button',{name:'Print requested BETA-1042'}).isDisabled(),true);
        await page.getByRole('dialog').getByRole('button',{name:'Close'}).click();
        await input.fill('Change the receipt footer');
        await input.press('Enter');
        await page.getByText(/What should appear at the bottom of the receipt/).waitFor();
        await input.fill('"Thank you for shopping here"');
        await input.press('Enter');
        const apply=page.getByRole('button',{name:'Apply change',exact:true});
        await apply.waitFor();
        const saves=[];
        await page.route('**/ask-posnic/receipt-footer',async route=>{
            const response=await route.fetch();
            assert.equal(response.status(),200);
            saves.push(route.request().postDataJSON().footer);
            if(saves.length===1)await route.abort('connectionreset');
            else await route.fulfill({response});
        });
        await apply.click();
        const check=page.getByRole('button',{name:'Check setting',exact:true});
        await check.waitFor();
        await changeMode('read');
        await check.click();
        const verified=page.locator('.assist-setting-card').filter({hasText:'Current value'}).last();
        await verified.getByText('Thank you for shopping here',{exact:true}).waitFor();
        assert.deepEqual(saves,['Thank you for shopping here']);
        assert.equal(await apply.count(),0);
        await changeMode('ask');
        const savedMode=Promise.withResolvers(), showMode=Promise.withResolvers();
        await page.route('**/ask-posnic/access',async route=>{
            if(route.request().method()!=='PUT')return route.continue();
            const response=await route.fetch();
            savedMode.resolve();
            await showMode.promise;
            await route.fulfill({response});
        });
        const pendingMode=changeMode('read');
        await savedMode.promise;
        await page.getByRole('button',{name:'New chat',exact:true}).click();
        showMode.resolve();
        await pendingMode;
        // Simulate an older review response reaching the newly opened chat.
        await page.route('**/ask-posnic/ask',route=>route.fulfill({json:{type:'success',data:{
            answer:'Review Counter Coffee',proposal:'stale-review'
        }}}));
        await input.fill('Add Counter Coffee Rs45');
        await input.press('Enter');
        await approveItem.waitFor();
        assert.equal(await mode.textContent(),labels.read);
        assert.equal(await approveItem.isDisabled(),true);
    }finally{await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
