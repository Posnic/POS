'use strict';
const assert=require('node:assert/strict');

module.exports=async({page,db,key,capture,verifyFloat,fixture,touch,sale,errors})=>{
    const split=!!process.env.POSNIC_TEST_SPLIT_EXCHANGE;
    const kind=split?'refund':process.env.POSNIC_TEST_CARD_EXCHANGE;
    const lost=!!process.env.POSNIC_TEST_EXCHANGE_LOST;
    const [count,price,label]={
        collect:[1,70,'Net card increase'],refund:[2,70,'Net card decrease'],even:[1,40,'No net card change']
    }[kind];
    const credit=count*40;
    const calls=[],external=[];
    page.on('request',r=>{
        const path=new URL(r.url()).pathname;
        if(path.includes('/modern/exchange-'))calls.push([path,JSON.parse(r.postData()).idempotencyKey]);
        if(/dojo|razorpay|payment-intents|terminal-session/.test(path))external.push(path);
    });
    const snapshot=()=>Promise.all(['sales','items','stocklogs','cashregister'].map(name=>
        db.collection(name).find({}).sort({_id:1}).toArray()));
    const before=await snapshot();
    const press=async selector=>{
        await page.waitForSelector(selector,{visible:true,timeout:6000});
        if(touch)await page.tap(selector);
        else{await page.focus(selector);await key('Enter');}
    };
    const next='#exchange footer .primary',back='#exchange footer button:first-child';
    const receipt=touch?'#receipt-status':'#sale-cart';
    await press(receipt+' .return-items');
    await page.waitForSelector('#refund .refund-line input',{visible:true});
    for(let i=0;i<count;i++)await press('#refund .refund-line button:last-child');
    await press('#start-exchange');
    if(split){
        await page.waitForSelector('#refund-cash',{visible:true,timeout:4000});
        await page.type('#refund-cash','15.25');
        await capture('refund-cash');
        await press('#refund .primary');
    }
    const allocate=async()=>{
        const input='#exchange-cash';
        await page.waitForSelector(input,{visible:true,timeout:5000});
        await page.type(input,'71');
        await press(next);
        assert.equal(await page.$eval(input,el=>el.getAttribute('aria-invalid')),'true');
        await page.$eval(input,el=>{el.value='';});
        await page.type(input,'40');
        await capture('payment-cash');
        await press(next);
    };
    const search='#exchange input[type=search]';
    await page.waitForSelector(search,{visible:true,timeout:5000});
    await page.type(search,kind==='even'?'Croissant':'Danish');
    await press('#exchange .matches button');
    await press(next);
    if(split)await allocate();
    const refund='#exchange-card-refund',payment='#exchange-card-payment';
    await page.waitForSelector(refund,{visible:true,timeout:6000});
    const check=async selector=>{
        if(touch)await page.tap(selector);
        else{await page.focus(selector);await key('Space');}
    };
    const disabled=()=>page.$eval(next,el=>el.disabled);
    const text=await page.$eval('#exchange .summary',el=>el.innerText);
    assert.ok(text.includes(label),text);
    if(split){
        for(const value of ['Collect cash','24.75','34.75','64.75','30.00'])assert.ok(text.includes(value),text);
    }else assert.ok(!text.includes('cash'));
    assert.ok(text.includes(credit.toFixed(2))&&text.includes(price.toFixed(2)));
    assert.equal(await disabled(),true);
    await check(refund);
    assert.equal(await disabled(),true);
    await capture('card-one');
    await press(back);
    if(split)await allocate();else await press(next);
    await page.waitForSelector(refund,{visible:true});
    assert.equal(await page.$eval(refund,el=>el.checked),false);
    await check(payment);
    assert.equal(await disabled(),true);
    await check(refund);
    assert.equal(await disabled(),false);
    assert.deepEqual(await snapshot(),before);
    assert.equal(calls.length,0);
    if(touch){
        const contrast=require('./contrast.cjs');
        const names=await page.evaluate(()=>Object.keys(PosnicPro.themeManager.presets));
        for(const preset of [...names,'custom']){
            await page.evaluate(async name=>{
                document.documentElement.dir=name==='custom'?'rtl':'ltr';
                PosnicPro.themeManager.applyTheme({preset:name,overrides:name==='custom'?
                    {primaryColor:'#006455',bodyBg:'#edf5f1',fontSize:17}:{}});
                await document.fonts.ready;
            },preset);
            assert.ok(await contrast(page,next)>=4.5,preset);
            assert.ok(await page.$eval('#exchange',el=>el.scrollWidth<=el.clientWidth+1 &&
                el.querySelector('footer').getBoundingClientRect().bottom<=innerHeight &&
                el.querySelector('.exchange-scroll').scrollWidth<=el.querySelector('.exchange-scroll').clientWidth+1 &&
                [...el.querySelectorAll('.exchange-terminal label,footer button')].every(b=>
                    b.offsetHeight>=44 && b.scrollWidth<=b.clientWidth+1)),preset);
            if(preset==='custom')assert.ok(await page.$$eval('.exchange-terminal p,.exchange-terminal span',
                nodes=>nodes.length===3 && nodes.every(el=>getComputedStyle(el).direction==='ltr')));
            if(['dark','custom'].includes(preset))await capture('card-'+preset);
        }
        console.log('PASS terminal controls',names.length,'presets and custom RTL');
        await page.evaluate(()=>{
            document.documentElement.dir='ltr';
            PosnicPro.themeManager.applyTheme({preset:'default'});
        });
    }
    await capture('card-both');
    await press(next);
    if(process.env.POSNIC_TEST_RETURN==='manager'){
        const pin='#refund-approval input';
        await page.waitForSelector(pin,{visible:true,timeout:5000});
        await page.type(pin,fixture.managerPin);
        await key('Enter');
        await page.waitForFunction(()=>document.querySelector('#refund-approval [role=alert]').innerText.includes('declined'));
        assert.equal(calls.length,0);
        await capture('card-declined');
        await page.type(pin,fixture.managerPin);
        await key('Enter');
    }
    if(lost){
        await page.waitForFunction(()=>document.querySelector('#exchange .primary').innerText==='Check exchange',{timeout:8000});
        await capture('card-unknown');
        await key('Escape');
        const paid=await snapshot();
        if(kind==='even'||split){
            await page.reload();
            await page.waitForFunction(()=>document.querySelector('#exchange[open] .primary')?.innerText==='Check exchange');
            const restored=await page.$eval('#exchange',el=>el.innerText);
            assert.ok(restored.includes(label)&&restored.includes('Do not repeat')&&!restored.includes('Collect cash'),restored);
            await capture('card-restored');
        }
        await press(next);
        await page.waitForSelector('#exchange .primary[hidden]',{timeout:7000});
        assert.deepEqual(await snapshot(),paid);
        assert.equal(calls[0][1],calls[1][1]);
        assert.equal(calls[1][0],'/sales/modern/exchange-status');
    }
    await page.waitForFunction(()=>document.querySelector('#exchange-heading').innerText==='Exchange recorded',{timeout:8500});
    assert.equal(calls.length,lost?2:1);
    assert.deepEqual(external,[]);
    if(!split||lost)assert.ok(await page.$eval('#exchange [role=alert]',el=>el.textContent.includes('Do not repeat')));
    await capture('card-saved');
    const [bills,items,logs,registers]=await snapshot();
    assert.equal(bills.length,2);
    const original=bills.find(row=>String(row._id)===String(sale._id));
    const replacement=bills.find(row=>row.exchange_origin);
    assert.equal(original.items_return_total,credit);
    assert.equal(original.items_return[0].returnArray.manual_refund_method,'Card');
    assert.equal(original.items_return[0].returnArray.exchange.completed,true);
    assert.equal(replacement.exchange_origin.completed,true);
    assert.equal(replacement.exchange_origin.difference,Math.abs(price-credit));
    if(split)assert.deepEqual(original.items_return[0].returnArray.refund_allocation,{Cash:15.25,Card:64.75});
    assert.equal(replacement.manual_card_amount,split?30:price);
    assert.deepEqual(replacement.multi_payment,split?{Cash:40,Card:30}:{Card:price});
    assert.equal(logs.length,before[2].length+2);
    assert.equal(items.find(row=>row.name==='Croissant').available_quantity,7+count-(kind==='even'?1:0));
    assert.equal(items.find(row=>row.name==='Danish Pastry').available_quantity,kind==='even'?10:9);
    assert.deepEqual(registers[0].register_sales.map(row=>row.multi_payment),split?
        [{Cash:34.75,Card:5.25},{Cash:40,Card:30}]:[{Card:120-credit},{Card:price}]);
    assert.equal((await verifyFloat(db,registers[0],split?99.75:25)).Card,split?35.25:120-credit+price);
    if(touch)assert.deepEqual(await page.evaluate(()=>electronAPI.preferences.get('test-drawer-events')),[String(sale._id),'pulse']);
    const linked=await page.evaluate(async id=>{
        const app=window.PosnicPro;
        return new Promise((resolve,reject)=>app.get({url:'sales/modern/receipt/'+id,
            data:{register_id:app.local.get('cash_register_id')}},result=>resolve(result.exchanges),reject));
    },String(replacement._id));
    assert.deepEqual(linked,{incomplete:false,links:[{kind:'original',number:sale.sales_id,id:String(sale._id)}]});
    assert.deepEqual(errors,[]);
    if(split)console.log('PASS split exchange: cash +24.75 card -34.75, drawer 99.75 card 35.25, no provider request');
    else console.log('PASS manual card exchange',kind,'verified refund',credit,'payment',price,'card tally',120-credit+price,'cash 25, no provider request');
};
