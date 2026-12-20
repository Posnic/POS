'use strict';
const assert=require('node:assert/strict');

module.exports=async({db,ledger,page,key,touch,activate,capture,check,enter,action,amount,receipt})=>{
    const pay='#pay-from-receipt',row='#receipt-picker li button';
    const lost=process.env.POSNIC_TEST_LINKED_PAYMENT==='lost';
    const requests=[];
    page.on('request',r=>{
        if(r.method()==='POST' && new URL(r.url()).pathname.endsWith('/balance-settle'))requests.push(JSON.parse(r.postData()).idempotencyKey);
    });
    async function preview(due,scene){
        await page.waitForFunction(()=>!!document.querySelector('#saved-receipt iframe') &&
            !document.querySelector('#saved-receipt .retry:not([hidden])'));
        const frame=await (await page.$('#saved-receipt iframe')).contentFrame();
        await frame.waitForSelector('.rd-totals');
        const text=await frame.evaluate(()=>document.body.innerText);
        assert.ok(text.includes(receipt)&&text.includes(due),text);
        assert.equal(await page.$eval(pay,b=>b.hidden),due==='0.00');
        await page.$eval('#saved-receipt',el=>{el.scrollTop=0;});
        if(scene==='linked' && touch){
            const contrast=require('./contrast.cjs');
            const names=await page.evaluate(()=>Object.keys(PosnicPro.themeManager.presets));
            for(const preset of [...names,'custom']){
                await page.evaluate(async name=>{
                    document.documentElement.dir=name==='custom'?'rtl':'ltr';
                    PosnicPro.themeManager.applyTheme({preset:name,overrides:name==='custom'?
                        {primaryColor:'#006455',bodyBg:'#edf5f1',fontSize:17}:{}});
                    await document.fonts.ready;
                },preset);
                assert.ok(await contrast(page,pay)>=4.5,preset);
                assert.ok(await page.$eval(pay,b=>b.offsetHeight>=44 && b.scrollWidth<=b.clientWidth+1 &&
                    b.closest('dialog').scrollWidth<=b.closest('dialog').clientWidth+1),preset);
                if(['dark','custom'].includes(preset))await capture('linked-'+preset);
            }
            console.log('PASS linked payment button',names.length,'themes plus RTL');
            await page.evaluate(()=>{
                document.documentElement.dir='ltr';
                PosnicPro.themeManager.applyTheme({preset:'default'});
            });
        }
        await capture(scene);
    }
    async function review(due){
        await activate(pay);
        await page.waitForSelector(amount,{visible:true,timeout:6000});
        assert.equal(await page.$eval(amount,el=>el.value),due);
        assert.ok((await page.$eval('#balance h3',el=>el.innerText)).includes(receipt));
        assert.equal(await page.$eval('#balance form',el=>el.hidden),true);
    }
    async function confirm(due,scene){
        await activate(action);
        if(lost && scene==='linked-partial'){
            await page.waitForFunction(()=>document.querySelector('#balance-action').innerText.includes('Check same payment'));
            await key('Escape');
            assert.ok(await page.$eval('#balance',el=>el.open));
            assert.ok(await page.$eval(amount,el=>el.disabled));
            await check(29.99,10.01,23.74,6.25,2);
            await capture('linked-unknown');
            await activate(action);
        }
        await page.waitForFunction(()=>!document.querySelector('#balance').open &&
            document.querySelector('#saved-receipt [role=alert]').innerText.includes('Cash'),{timeout:9000});
        await preview(due,scene);
    }
    if(touch)await activate('#open-cart');
    await activate('#find-receipt');
    await activate('#browse-receipts');
    await page.waitForSelector(row);
    await activate(row);
    await preview('17.90','linked');
    const transactions=db.collection('transaction');
    const original=await transactions.findOne({_id:ledger._id});
    try {
        await transactions.updateOne({_id:ledger._id},{$set:{pending:0}});
        await activate(pay);
        await page.waitForFunction(()=>document.querySelector('#balance-action').hidden &&
            !!document.querySelector('#balance [role=alert]').innerText);
        assert.equal(requests.length,0);
        await capture('linked-stale');
    } finally {
        await transactions.updateOne({_id:ledger._id},{$set:{pending:original.pending}});
    }
    await activate('#cancel-balance');
    await page.waitForFunction(()=>document.activeElement.matches('#saved-receipt > button:first-of-type'));
    await page.waitForSelector(pay,{visible:true});
    console.log('PASS stale ledger blocks review without settlement');
    await review('17.90');
    await capture('linked-review');
    await enter('0');
    assert.ok(await page.$eval(action,b=>b.disabled));
    await activate('#cancel-balance');
    await page.waitForSelector('#balance:not([open])');
    assert.ok(await page.$('#saved-receipt[open]'));
    assert.equal(requests.length,0);
    await check(22.1,17.9,15.85,6.25,1);
    await review('17.90');
    await page.$eval('#balance',dialog=>dialog.dispatchEvent(new Event('close')));
    await enter('7.89');
    await capture('linked-amount');
    await confirm('10.01','linked-partial');
    await check(29.99,10.01,23.74,6.25,2);
    await review('10.01');
    await confirm('0.00','linked-paid');
    await check(40,0,33.75,6.25,2);
    await key('Escape');
    await page.waitForFunction(()=>document.activeElement.matches('#receipt-picker li button') &&
        document.querySelector('#receipt-picker [role=status]').innerText.includes('Paid sales 1'));
    await capture('linked-row');
    assert.equal(requests.length,lost?3:2);
    assert.equal(new Set(requests).size,2);
    if(lost)assert.equal(requests[0],requests[1]);
    console.log('PASS payment from preview, cancel, 7.89 then 10.01, refreshed list and focus');
};
