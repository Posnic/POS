'use strict';
const assert=require('node:assert/strict');

// Pass a fixture only for an isolated synthetic shop. Omit it for navigation-only checks.
module.exports=async function paymentEditor(page,fixture){
    assert.ok(['localhost','127.0.0.1'].includes(new URL(page.url()).hostname));
    const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:15000});
    const snap=async name=>{
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/'+name+'.png'});
    };
    const press=k=>page.keyboard.press(k);
    const panel='#infobar-settings-sidebar-payment';
    const input='#payment_value';
    const add='a[href="#/settings/payment/new"]';
    const edit='#view_payment a[id^=setting_payment_edit_]';
    const value=()=>page.$eval(input,e=>e.value);
    const tax=()=>page.$eval('#tax-heading',e=>e.textContent);
    const navigate=async()=>{
        await wait('#core_settings_tabs');
        const link='a[href="#core-tab-payments"]';
        if(await page.$eval(link,a=>a.offsetWidth))await page.click(link);
        else{
            await page.click('.core-tabs-more .dropdown-toggle');
            await wait('.core-tabs-more-menu a');
            const index=await page.evaluate(s=>[...document.querySelectorAll('.core-tabs-more-menu a')]
                .findIndex(a=>a.textContent===document.querySelector(s).textContent.trim()),link);
            assert.ok(index>=0);
            await (await page.$$('.core-tabs-more-menu a'))[index].click();
        }
        await wait('a[href="#pay-sub-modes"]');
        await page.click('a[href="#pay-sub-modes"]');
        await wait(edit);
    };
    await page.waitForFunction(()=>location.hash==='#/dashboard');
    await page.evaluate(()=>{location.hash='#/settings/general';});
    await navigate();
    const original=await tax();
    const method=await page.$eval(edit,a=>a.dataset.paymentvalue);
    await page.click(edit);
    await wait(panel+'.sidebarshow '+input+':focus');
    assert.equal(await tax(),original);
    assert.equal(await value(),method);
    await page.keyboard.sendCharacter('draft');
    await page.click('.payment_edit_reset');
    await wait(input+':focus');
    assert.equal(await value(),method);
    await page.keyboard.sendCharacter('draft');
    await press('Escape');
    await wait(edit+':focus');
    assert.equal(await page.evaluate(()=>location.hash),'#/settings/general');
    console.log('STATE edit reset and escape preserved Payments and tax');
    await wait(add);
    await page.click(add);
    await wait(panel+'.sidebarshow '+input+':focus');
    assert.equal(await value(),'');
    assert.equal(await page.$eval('#payment_add_form .payment_id',e=>e.value),'');
    await press('Enter');
    await wait('#payment-method-error');
    assert.equal(await page.$eval(input,e=>e.getAttribute('aria-describedby')),'payment-method-error');
    assert.doesNotMatch(await page.$eval('#payment_add_form',e=>e.innerText),/amount/i);
    await snap('method-validation');
    await page.click('#payment_reset');
    await wait(input+':focus');
    if(!fixture){
        await press('Escape');
        await wait(add+':focus');
        console.log('STATE clean add, validation, clear and focus return');
        return;
    }
    // A delayed save or service failure must leave the next draft intact.
    await page.evaluate(()=>{
        window.methodPost=PosnicPro.post;
        window.methodCalls=0;
        PosnicPro.post=(params,ok,fail)=>{window.methodCalls++;window.methodFail=fail;};
    });
    try{
        await page.keyboard.sendCharacter('Pending');
        await press('Enter');
        await wait('#payment_add_form[aria-busy="true"]');
        await page.evaluate(()=>window.$('#payment_add_form').trigger('submit'));
        assert.equal(await page.evaluate(()=>window.methodCalls),1);
        await page.keyboard.sendCharacter(' 2');
        await page.evaluate(()=>window.methodFail({responseText:'Offline'}));
        assert.equal(await value(),'Pending 2');
        await wait('#payment_add_form button[type=submit]:enabled');
    }finally{
        await page.evaluate(()=>{
            PosnicPro.post=window.methodPost;
            delete window.methodPost;
            delete window.methodCalls;
            delete window.methodFail;
        });
    }
    await page.click('#payment_reset');
    await wait(input+':focus');
    const db=fixture.db.collection('payment_method');
    const count=await db.countDocuments();
    const submit=async(name,path)=>{
        const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/setting/'+path);
        await page.keyboard.sendCharacter(name);
        await press('Enter');
        const result=await response;
        console.log('STATE',path,result.status());
        assert.equal(result.status(),200);
    };
    await submit('QA tender','addPaymentData');
    const created=edit+'[data-paymentvalue="QA tender"]';
    await wait(created);
    await wait(input+':focus');
    assert.equal(await value(),'');
    assert.equal(await db.countDocuments(),count+1);
    await press('Escape');
    await wait(add+':focus');
    await page.click(created);
    await wait(input+':focus');
    assert.equal(await value(),'QA tender');
    await submit('QA revised','editPaymentForm');
    await wait(edit+'[data-paymentvalue="QA revised"]:focus');
    assert.equal(await page.$(panel+'.sidebarshow'),null);
    assert.equal(await tax(),original);
    assert.equal(await db.countDocuments(),count+1);
    assert.equal(await db.countDocuments({payment_value:'QA revised'}),1);
    await snap('method-updated');
    console.log('STATE one new method, update, focus and tax preserved');
};
