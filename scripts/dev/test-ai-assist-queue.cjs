'use strict';
const assert = require('node:assert/strict');
const {chromium} = require('playwright');

async function main() {
    const invitation = new URL(process.env.ASSIST_BETA_URL);
    assert.equal(invitation.hostname, '127.0.0.1');
    const browser = await chromium.launch({channel:process.env.BROWSER_CHANNEL || 'msedge'});
    let release;
    const held = new Promise(resolve => { release = resolve; });
    try {
        const context = await browser.newContext();
        const page = await context.newPage();
        await page.goto(invitation.href);
        const requests = [];
        let allowAccess;
        const accessGate = new Promise(resolve => { allowAccess = resolve; });
        await page.route('**/ask-posnic/access', async route => {
            await accessGate;
            await route.continue();
        });
        await page.route('**/ask-posnic/ask', async route => {
            requests.push(route.request().postDataJSON().question);
            await held;
            await route.fulfill({json:{type:'success',data:{answer:'Checked.'}}});
        });
        await page.getByRole('button',{name:'Open AI Assist'}).click();
        const composer = page.getByRole('textbox',{name:'Message AI Assist'});
        const queue = page.locator('.assist-queue');
        for (const question of ['Check orders','Check stock','Review price','Remove this']) {
            await composer.fill(question);
            await composer.press('Enter');
        }
        const row = text => queue.locator('.assist-queued-row').filter({hasText:text});
        await row('Check stock').waitFor();
        assert.deepEqual(requests, [], 'The first question waits for the outlet access response.');
        allowAccess();
        await row('Review price').getByLabel('Edit queued message').click();
        const field = queue.getByRole('textbox',{name:'Edit queued message'});
        await field.fill('Review current prices');
        await row('Remove this').getByLabel('Delete queued message').click();
        assert.equal(await field.inputValue(),'Review current prices');
        await field.dispatchEvent('keydown',{key:'Enter',isComposing:true});
        assert.equal(await field.isVisible(),true);
        await field.press('Enter');
        await row('Review current prices').getByLabel('Steer · send next').click();
        await composer.fill('Unsent draft');
        release();
        await page.locator('.assist-answer').nth(2).waitFor();
        assert.deepEqual(requests,['Check orders','Review current prices','Check stock']);
        assert.equal(await composer.inputValue(),'Unsent draft');
        let interrupt;
        const disconnected = new Promise(resolve => { interrupt = resolve; });
        await page.route('**/ask-posnic/ask',async route=>{
            const question=route.request().postDataJSON().question;
            requests.push(question);
            if(question==='Check latest bill'){
                await disconnected;
                await route.abort('connectionreset');
            }else await route.fulfill({json:{type:'success',data:{answer:'Queue resumed.'}}});
        });
        for(const question of ['Check latest bill','Print that receipt','Check new orders']){
            await composer.fill(question);
            await composer.press('Enter');
        }
        interrupt();
        const resume=queue.getByRole('button',{name:'Resume queue'});
        await resume.waitFor();
        await row('Print that receipt').getByLabel('Delete queued message').click();
        assert.equal(requests.at(-1),'Check latest bill');
        await resume.click();
        await page.getByText('Queue resumed.',{exact:true}).waitFor();
        assert.deepEqual(requests.slice(3),['Check latest bill','Check new orders']);
        await page.evaluate(()=>{PosnicPro.local.get=key=>localStorage.getItem(key);});
        const settings=await page.context().newPage();
        await settings.goto(invitation.href);
        let finish;
        const delayed=new Promise(resolve=>{finish=resolve;});
        await page.route('**/ask-posnic/ask',async route=>{
            requests.push(route.request().postDataJSON().question);
            await delayed;
            await route.fulfill({json:{type:'success',data:{answer:'Old chat answer.'}}});
        });
        for(const question of ['Check daily sales','Print that receipt']){
            await composer.fill(question);
            await composer.press('Enter');
        }
        await row('Print that receipt').waitFor();
        await settings.evaluate(()=>localStorage.setItem('general_settings','{"module_ai_assist_enable":false}'));
        await composer.waitFor({state:'hidden'});
        const received=page.waitForResponse(response=>response.url().endsWith('/ask-posnic/ask'));
        finish();
        await received;
        await settings.evaluate(()=>localStorage.setItem('general_settings','{"module_ai_assist_enable":true}'));
        await page.getByRole('button',{name:'Open AI Assist'}).click();
        assert.equal(await page.getByText('Old chat answer.',{exact:true}).count(),0);
        assert.equal(await queue.locator('.assist-queued-row').count(),0);
        assert.deepEqual(requests.slice(5),['Check daily sales']);
        const misheard='Send twelve missalid doses to table twenty one';
        const corrected='Send twelve masala dosas to table twenty one';
        const correctionRequests=[];
        await page.route('**/ask-posnic/ask',async route=>{
            const question=route.request().postDataJSON().question;
            correctionRequests.push(question);
            await route.fulfill(question===misheard
                ? {status:400,json:{type:'error',message:'Choose an exact menu item.'}}
                : {json:{type:'success',data:{answer:'Review table 21.'}}});
        });
        await composer.fill(misheard);await composer.press('Enter');
        await page.getByRole('button',{name:'Edit request',exact:true}).click();
        await composer.fill('A separate draft');
        const correction=page.getByRole('textbox',{name:'Correct request'});
        assert.equal(await correction.inputValue(),misheard);
        await correction.fill(corrected);
        assert.deepEqual(correctionRequests,[misheard]);
        await page.getByRole('button',{name:'Send correction'}).click();
        await page.getByText('Review table 21.',{exact:true}).waitFor();
        assert.deepEqual(correctionRequests,[misheard,corrected]);
        assert.equal(await composer.inputValue(),'A separate draft');
        console.log('POS queue preserved edits, paused after a lost response and resumed only the retained requests.');
    } finally { release(); await browser.close(); }
}
main().catch(error => {console.error(error);process.exitCode=1;});
