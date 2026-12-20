'use strict';
const assert=require('node:assert/strict');

module.exports=async({page,db,recorded,capture,compact,fixture,key,mode,press})=>{
    const kind=process.env.POSNIC_TEST_EXCHANGE_SETTLE;
    const lost=!!process.env.POSNIC_TEST_EXCHANGE_LOST;
    const reload=!!process.env.POSNIC_TEST_EXCHANGE_RELOAD;
    const [discount,difference,price,label]={
        refund:['25.01',1.01,34.99,'Give cash back'],even:['24',0,36,'Even exchange'],collect:['',24,60,'Collect cash']
    }[kind];
    const swap='#start-exchange',search='#exchange input[type=search]',match='#exchange .matches button';
    const action='#exchange .primary',back='#exchange footer button:first-child';
    const requests=[];
    page.on('request',r=>{
        const path=new URL(r.url()).pathname;
        if(path.includes('/modern/exchange-'))requests.push([path,JSON.parse(r.postData()).idempotencyKey]);
    });
    const catalog=await db.collection('items').findOne({name:'Cinnamon Roll'});
    const snapshot=()=>Promise.all(['sales','items','cashregister','stocklogs'].map(name=>
        db.collection(name).find({}).sort({_id:1}).toArray()));
    const initial=await snapshot();
    await capture('exchange-entry');
    await press(swap);
    await page.waitForSelector(search,{visible:true,timeout:7000});
    await key('Escape');
    await page.waitForSelector('#exchange:not([open])');
    assert.deepEqual(await snapshot(),initial);
    await press(swap);
    await page.waitForSelector(search,{visible:true,timeout:7000});
    await page.type(search,'Cinna');
    await page.waitForSelector(match,{visible:true,timeout:7000});
    await capture('exchange-match');
    await press(match);
    await page.waitForSelector('#exchange .replacements button');
    if(discount)await page.type('#exchange .reduction input',discount);
    await capture('exchange-basket');
    await press(action);
    const ready=()=>page.waitForSelector('#exchange .difference',{visible:true,timeout:7000});
    await ready();
    assert.ok((await page.$eval('#exchange .difference',el=>el.innerText)).includes(label));
    await press(back);
    assert.equal(await page.$eval('#exchange .reduction input',el=>el.value),discount);
    await press(action);
    await ready();
    if(compact){
        const contrast=require('./contrast.cjs');
        const names=await page.evaluate(()=>Object.keys(PosnicPro.themeManager.presets));
        for(const preset of [...names,'custom']){
            await page.evaluate(async name=>{
                document.documentElement.dir=name==='custom'?'rtl':'ltr';
                PosnicPro.themeManager.applyTheme({preset:name,overrides:name==='custom'?
                    {primaryColor:'#006455',bodyBg:'#edf5f1',fontSize:17}:{}});
                await document.fonts.ready;
            },preset);
            assert.ok(await contrast(page,action)>=4.5,preset);
            assert.ok(await page.$eval('#exchange',el=>el.scrollWidth<=el.clientWidth+1 &&
                [...el.querySelectorAll('footer button')].every(b=>b.offsetHeight>=44 && b.scrollWidth<=b.clientWidth+1)),preset);
            if(['dark','custom'].includes(preset))await capture('exchange-'+preset);
        }
        console.log('PASS exchange controls',names.length,'themes plus custom RTL');
        await page.evaluate(()=>{
            document.documentElement.dir='ltr';
            PosnicPro.themeManager.applyTheme({preset:'default'});
        });
    }
    await capture('exchange-review');
    assert.deepEqual(await snapshot(),initial);
    await press(action);
    if(['manager','card'].includes(mode)){
        const pin='#refund-approval input';
        await page.waitForSelector(pin,{visible:true,timeout:5000});
        await capture('exchange-manager');
        await page.type(pin,fixture.managerPin);
        await key('Enter');
        await page.waitForFunction(()=>document.querySelector('#refund-approval [role=alert]').innerText.includes('declined'));
        assert.equal(requests.length,0);
        if(mode==='card')await page.select('#refund-approval select','card');
        await page.type(pin,mode==='card'?fixture.managerCard:fixture.managerPin);
        await key('Enter');
    }
    if(lost){
        await page.waitForFunction(()=>document.querySelector('#exchange .primary').innerText==='Check exchange',{timeout:10000});
        await key('Escape');
        assert.ok(await page.$eval('#exchange',d=>d.open));
        await capture('exchange-unknown');
        const paid=await snapshot();
        if(reload){
            assert.equal(await page.evaluate(()=>window.dispatchEvent(new Event('beforeunload',{cancelable:true}))),true);
            await page.reload();
            await page.waitForFunction(()=>document.querySelector('#exchange[open] .primary')?.innerText==='Check exchange',{timeout:15000});
            await capture('exchange-recovered');
            assert.equal(requests.length,1);
        }
        await press(action);
        await page.waitForSelector('#exchange .primary[hidden]',{timeout:8000});
        assert.deepEqual(await snapshot(),paid);
    }
    await page.waitForFunction(()=>document.querySelector('#exchange-heading').innerText==='Exchange recorded',{timeout:10000});
    if(lost){
        assert.ok((await page.$eval('#exchange [role=alert]',el=>el.innerText)).includes('Already recorded'));
        assert.equal(await page.$eval('#exchange .difference bdi',el=>el.textContent),
            {collect:'Cash due from customer',refund:'Cash due to customer',even:'Even exchange'}[kind]);
    }
    await capture('exchange-saved');
    assert.equal(requests.length,lost?2:1);
    if(lost){
        assert.equal(requests[1][0],'/sales/modern/exchange-status');
        assert.equal(requests[0][1],requests[1][1]);
    }
    const [sales,items,registers,logs]=await snapshot();
    const original=sales.find(r=>String(r._id)===String(recorded._id));
    const replacement=sales.find(r=>r.exchange_origin);
    assert.equal(sales.length,2);
    assert.equal(original.items_return.length,1);
    assert.equal(original.items_return[0].returnArray.exchange.replacement_id,String(replacement._id));
    assert.equal(replacement.exchange_origin.sale_id,String(original._id));
    assert.equal(replacement.exchange_origin.difference,difference);
    assert.equal(replacement.sales_total,price);
    assert.equal(items.find(row=>row.name==='Cinnamon Roll').available_quantity,catalog.available_quantity-1);
    assert.equal(items.find(row=>row.name==='Croissant').available_quantity,99);
    assert.equal(logs.length,initial[3].length+2);
    assert.deepEqual(registers[0].register_sales.map(row=>row.register_amount),[36,price]);
    await press(back);
    if(reload){
        await page.waitForSelector('#exchange:not([open])');
        assert.ok(await page.$('#sale-cart .receipt-number'));
        await page.reload();
        await page.waitForSelector('#find-return');
        assert.equal(await page.$('#exchange[open]'),null);
        console.log('PASS reload recovery, one exchange confirmation, read-only status and cleared local journal');
        return;
    }
    await page.waitForFunction(()=>document.activeElement.matches('#saved-receipt > button:first-of-type') &&
        !!document.querySelector('#saved-receipt iframe'),{timeout:7000});
    await key('Escape');
    await page.waitForFunction(()=>document.activeElement.matches('#receipt-picker li button'),{timeout:7000});
    await capture('exchange-receipts');
    console.log('PASS UI exchange',kind,label,difference,'stock +1/-1, register',36,price,'one command, focus returned');
};
