'use strict';
const assert=require('node:assert/strict');

module.exports=async({page,db,key,capture,mobileScan:touch,sale,buyer,fixture,errors})=>{
    const use=process.env.POSNIC_TEST_WALLET_PAYMENT!=='cash';
    const price=process.env.POSNIC_TEST_WALLET_PAYMENT==='less'?10:70;
    const balance=buyer.balance+sale.wallet_amount;
    const debit=use?Math.min(balance,price):0;
    const cash=price-debit;
    const snapshot=()=>Promise.all(['sales','transaction','customers','items','stocklogs','cashregister','wallet_checkouts']
        .map(name=>db.collection(name).find().sort({_id:1}).toArray()));
    const before=await snapshot();
    const calls=[];
    page.on('request',r=>{
        const path=new URL(r.url()).pathname;
        if(path.includes('/modern/exchange-'))calls.push([path,JSON.parse(r.postData()).idempotencyKey]);
    });
    const press=async(selector,button='Enter')=>{
        await page.waitForSelector(selector,{visible:true,timeout:6500});
        if(touch)await page.tap(selector);
        else{await page.focus(selector);await key(button);}
    };
    const next='#exchange .primary',back='#exchange footer button:first-child',choice='#exchange-use-wallet';
    await press((touch?'#receipt-status':'#sale-cart')+' .return-items');
    await press('#refund .refund-line button:last-child');
    await press('#start-exchange');
    const search='#exchange input[type=search]';
    await page.waitForSelector(search,{visible:true,timeout:6000});
    await page.type(search,'Danish');
    await press('#exchange .matches button');
    if(price===10)await page.type('#exchange .reduction input','60');
    assert.equal(await page.$eval(choice,el=>el.checked),false);
    assert.ok((await page.$eval('.exchange-wallet',el=>el.innerText)).includes(balance.toFixed(2)));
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
            assert.ok(await page.$eval('#exchange',el=>el.querySelector('.exchange-wallet').offsetHeight>=44 &&
                el.querySelector('footer').getBoundingClientRect().bottom<=innerHeight &&
                el.querySelector('.exchange-scroll').scrollWidth<=el.querySelector('.exchange-scroll').clientWidth+1),preset);
            if(preset==='custom')assert.equal(await page.$eval('.exchange-wallet span',el=>getComputedStyle(el).direction),'ltr');
            if(['dark','custom'].includes(preset))await capture('choice-'+preset);
        }
        console.log('PASS wallet controls',names.length,'presets and custom RTL');
        await page.evaluate(()=>{
            document.documentElement.dir='ltr';
            PosnicPro.themeManager.applyTheme({preset:'default'});
        });
    }
    await capture('choice');
    await press(next);
    await page.waitForSelector('#exchange .cash-change',{visible:true,timeout:6000});
    assert.match(await page.$eval('#exchange .summary',el=>el.innerText),/Wallet balance increases/);
    await capture('cash-review');
    if(use){
        await press(back);
        await press(choice,'Space');
        await press(next);
        await page.waitForSelector('#exchange .cash-change',{visible:true,timeout:6500});
    }
    const text=await page.$eval('#exchange .summary',el=>el.innerText);
    assert.ok(text.includes(debit>sale.wallet_amount?'Wallet balance decreases':
        debit===sale.wallet_amount?'No wallet balance change':'Wallet balance increases'),text);
    assert.ok(text.includes(Math.abs(cash-(40-sale.wallet_amount)).toFixed(2)),text);
    assert.equal(await page.$('#exchange-card-refund'),null);
    assert.deepEqual(await snapshot(),before);
    assert.equal(calls.length,0);
    await capture('wallet-review');
    await press(next);
    if(process.env.POSNIC_TEST_RETURN==='manager'){
        const pin='#refund-approval input';
        await page.waitForSelector(pin,{visible:true,timeout:5000});
        assert.match(await page.$eval('#refund-approval',el=>el.innerText),/Wallet/);
        await page.type(pin,fixture.managerPin);
        await key('Enter');
        await page.waitForFunction(()=>document.querySelector('#refund-approval [role=alert]').innerText.includes('declined'));
        assert.deepEqual(await snapshot(),before);
        await capture('declined');
        await page.type(pin,fixture.managerPin);
        await key('Enter');
    }
    if(process.env.POSNIC_TEST_EXCHANGE_LOST){
        await page.waitForFunction(()=>document.querySelector('#exchange .primary').innerText==='Check exchange',{timeout:9000});
        await capture('unknown');
        const paid=await snapshot();
        await page.reload();
        await page.waitForFunction(()=>document.querySelector('#exchange[open] .primary')?.innerText==='Check exchange',{timeout:10000});
        assert.match(await page.$eval('#exchange',el=>el.innerText),/original wallet/);
        await capture('restored');
        await press(next);
        await page.waitForSelector('#exchange .primary[hidden]',{timeout:6500});
        assert.deepEqual(await snapshot(),paid);
        assert.deepEqual(calls[1],['/sales/modern/exchange-status',calls[0][1]]);
    }
    await page.waitForFunction(()=>document.querySelector('#exchange-heading').innerText==='Exchange recorded',{timeout:8000});
    await capture('saved');
    const [bills,ledger,customers,items,logs,registers,claims]=await snapshot();
    assert.equal(calls.filter(([path])=>path.endsWith('exchange-confirm')).length,1);
    assert.equal(bills.length,2);
    const original=bills.find(row=>String(row._id)===String(sale._id));
    const replacement=bills.find(row=>row.exchange_origin);
    assert.equal(original.items_return[0].returnArray.exchange.completed,true);
    assert.equal(replacement.exchange_origin.completed,true);
    assert.equal(String(replacement.customer_id),String(buyer._id));
    assert.equal(replacement.customer_name,buyer.name);
    assert.deepEqual(replacement.multi_payment,{...(cash?{Cash:cash}:{}),...(debit?{Wallet:debit}:{})});
    assert.equal(customers.find(row=>String(row._id)===String(buyer._id)).balance,balance-debit);
    assert.deepEqual(ledger.filter(row=>String(row.sale_id)===String(original._id)&&row.type==='in').map(row=>row.amount),[sale.wallet_amount]);
    assert.deepEqual(ledger.filter(row=>String(row.sale_id)===String(replacement._id)).map(row=>[row.type,row.amount]),debit?[['out',debit]]:[]);
    assert.equal(claims.length,0);
    assert.equal(logs.length,before[4].length+2);
    assert.equal(items.find(row=>row.name==='Croissant').available_quantity,10);
    assert.equal(items.find(row=>row.name==='Danish Pastry').available_quantity,9);
    const Repository=require('../../../api/src/repositories/register.repository');
    assert.equal(new Repository()._expectedCashAtClose(registers[0]),25+cash);
    const linked=await page.evaluate(async id=>{
        const app=window.PosnicPro;
        return new Promise((resolve,reject)=>app.get({url:'sales/modern/receipt/'+id,
            data:{register_id:app.local.get('cash_register_id')}},result=>resolve(result.exchanges),reject));
    },String(replacement._id));
    assert.deepEqual(linked,{incomplete:false,links:[{kind:'original',number:sale.sales_id,id:String(sale._id)}]});
    assert.deepEqual(errors,[]);
    console.log('PASS original wallet credit',sale.wallet_amount,'debit',debit,'balance',balance-debit,'drawer',25+cash);
};
