'use strict';
const assert=require('node:assert/strict');

module.exports=async({page,db,key,capture,mobileScan:touch,sale,buyer,fixture,errors})=>{
    const use=process.env.POSNIC_TEST_WALLET_PAYMENT!=='cash';
    const price=process.env.POSNIC_TEST_WALLET_PAYMENT==='less'?10:70;
    const points=process.env.POSNIC_WALLET_POINTS;
    const rejected=points==='rejected'||!!process.env.POSNIC_REJECT_WALLET;
    const balance=buyer.balance+sale.wallet_amount;
    let debit=use?Math.min(balance,price):0;
    let cash=price-debit;
    let available=balance;
    const snapshot=()=>Promise.all(['sales','transaction','customers','items','stocklogs','cashregister','wallet_checkouts','loyalty_ledger','loyalty_checkouts']
        .map(name=>db.collection(name).find().sort({_id:1}).toArray()));
    const before=await snapshot();
    if(points){
        assert.equal(buyer.loyalty.points,24);
        assert.equal(sale.loyalty_award?.points,4);
    }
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
        if(points!=='early'){
            await press(next);
            await page.waitForSelector('#exchange .cash-change',{visible:true,timeout:6500});
        }
    }
    if(points!=='early'){
        const text=await page.$eval('#exchange .summary',el=>el.innerText);
        assert.ok(text.includes(debit>sale.wallet_amount?'Wallet balance decreases':
            debit===sale.wallet_amount?'No wallet balance change':'Wallet balance increases'),text);
        assert.ok(text.includes(Math.abs(cash-(40-sale.wallet_amount)).toFixed(2)),text);
        assert.equal(await page.$('#exchange-card-refund'),null);
        assert.deepEqual(await snapshot(),before);
        assert.equal(calls.length,0);
        if(points)assert.deepEqual(await page.$$eval('.exchange-points bdi:last-child',els=>els.map(el=>el.textContent)),['-4','+'+Math.floor(price/10)]);
        await capture('wallet-review');
    }
    if(points==='changed'||points==='early'){
        await db.collection('transaction').insertOne({customer_id:buyer._id,customer_name:buyer.name,
            license:buyer.license,branch_id:buyer.branch_id,type:'in',amount:5,pending:0,updated_date:new Date()});
        await db.collection('customers').updateOne({_id:buyer._id},{$inc:{balance:5}});
        available+=5;
        debit=Math.min(available,price);
        cash=price-debit;
        const changed=await snapshot();
        if(points==='changed')await page.evaluate(()=>{
            const dialog=document.querySelector('#exchange');
            const monitor=new MutationObserver(()=>{
                if(dialog.querySelector('.basket').hidden)return;
                dialog.dataset.refreshLocked=String(dialog.getAttribute('aria-busy')==='true'&&
                    dialog.querySelector('.primary').disabled&&dialog.querySelector('.basket').inert);
                monitor.disconnect();
            });
            monitor.observe(dialog.querySelector('.basket'),{attributes:true,attributeFilter:['hidden']});
        });
        await press(next);
        await page.waitForSelector('#exchange .basket:not([hidden])',{visible:true,timeout:6000});
        await page.waitForFunction(()=>document.querySelector('#exchange [role=alert]').textContent.includes('Wallet balance changed'),{timeout:5000});
        if(points==='changed')assert.equal(await page.$eval('#exchange',el=>el.dataset.refreshLocked),'true');
        await capture('changed');
        assert.deepEqual(await snapshot(),changed);
        assert.equal(await page.$eval(choice,el=>el.checked),false);
        assert.ok((await page.$eval('.exchange-wallet',el=>el.innerText)).includes(available.toFixed(2)));
        await press(choice,'Space');
        await press(next);
        await page.waitForSelector('#exchange .cash-change',{visible:true,timeout:6000});
        assert.ok((await page.$eval('#exchange .cash-change',el=>el.textContent)).includes(
            Math.abs(cash-(40-sale.wallet_amount)).toFixed(2)));
        await capture('revised');
    }
    if(rejected)await db.command({collMod:'sales',validator:{exchange_origin:{$exists:false}}});
    if(points==='interrupt')await db.command({collMod:'loyalty_ledger',validator:{type:{$ne:'earn'}}});
    await press(next);
    if(rejected){
        await page.waitForFunction(()=>document.querySelector('#exchange-heading').innerText==='Exchange needs review',{timeout:10000});
        await db.command({collMod:'sales',validator:{}});
        const frozen=await snapshot();
        console.log('Rejected replacement','sales',frozen[0].length,'wallet rows',frozen[1].length,
            'wallet balance',frozen[2].find(c=>String(c._id)===String(buyer._id)).balance,
            'wallet claims',frozen[6].length,'points claims',frozen[8].length);
        assert.equal(frozen[0].length,1);
        assert.equal(frozen[3].find(i=>i.name==='Danish Pastry').available_quantity,10);
        assert.equal(frozen[6].length,use?1:0);
        assert.equal(frozen[8].length,points?1:0);
        assert.equal(frozen[7].length,points?1:0);
        assert.equal(frozen[1].length,before[1].length+1);
        assert.equal(frozen[2].find(c=>String(c._id)===String(buyer._id)).balance,balance);
        assert.equal(await page.$eval(next,el=>el.innerText),'Keep return only');
        assert.equal(await page.$eval(back,el=>el.disabled),true);
        const amounts=await page.$eval('#exchange .summary',el=>el.innerText);
        assert.ok(amounts.includes('Wallet credit recorded')&&amounts.includes(sale.wallet_amount.toFixed(2)),amounts);
        assert.equal(amounts.includes('-4'),!!points);
        assert.ok(!amounts.includes('Replacement points'),amounts);
        if(sale.wallet_amount<40)assert.ok(amounts.includes('25.00'));
        await capture('review-required');
        async function status(){
            await page.reload();
            await page.waitForSelector('#exchange[open] .primary',{visible:true,timeout:10000});
            await press(next);
            await page.waitForFunction(()=>document.querySelector('#exchange-heading').innerText==='Exchange needs review',{timeout:8000});
        }
        await status();
        assert.equal(await page.$eval(next,el=>el.innerText),'Keep return only');
        assert.deepEqual(calls.slice(1),[['/sales/modern/exchange-status',calls[0][1]]]);
        assert.deepEqual(await snapshot(),frozen);
        await press(next);
        const pin='#refund-approval input';
        await page.waitForSelector(pin,{visible:true,timeout:6000});
        assert.match(await page.$eval('#refund-approval p',p=>p.innerText),/Wallet credit recorded/);
        await capture('manager');
        if(touch){
            await page.select('#refund-approval select','card');
            await db.command({collMod:'loyalty_ledger',validator:{type:{$ne:'reverse'}}});
        }
        await page.type(pin,touch?fixture.managerCard:fixture.managerPin);
        await key('Enter');
        if(touch){
            await page.waitForFunction(()=>document.querySelector('#exchange .primary').innerText==='Finish account update',{timeout:9000});
            await capture('paused');
            const paused=await snapshot();
            assert.equal(paused[2].find(c=>String(c._id)===String(buyer._id)).loyalty.points,20);
            assert.equal(paused[7].length,1);
            assert.equal(paused[6].length,1);
            assert.equal(paused[8].length,1);
            await db.command({collMod:'loyalty_ledger',validator:{}});
            await status();
            assert.deepEqual(await snapshot(),paused);
            assert.equal(await page.$eval(next,el=>el.innerText),'Finish account update');
            await capture('resumed');
            await press(next);
        }
        await page.waitForFunction(()=>document.querySelector('#exchange-heading').innerText==='Return kept. No replacement sale.',{timeout:8500});
        await capture('kept');
        const done=await snapshot();
        for(const i of [1,3,4,5])assert.deepEqual(done[i],frozen[i]);
        const customer=done[2].find(c=>String(c._id)===String(buyer._id));
        assert.equal(customer.balance,balance);
        if(points)assert.equal(customer.loyalty.points,20);
        assert.equal(done[6].length+done[8].length,0);
        assert.deepEqual(done[7].map(r=>r.points).sort((a,b)=>a-b),points?[-4,4]:[]);
        assert.equal(done[0].length,1);
        assert.equal(done[0][0].items_return[0].returnArray.exchange_resolution.outcome,'return_only');
        assert.equal(calls.filter(([path])=>path.endsWith('exchange-confirm')).length,1);
        assert.ok(calls.every(([,id])=>id===calls[0][1]));
        console.log('PASS retained wallet',balance,points?'points 20':'no points','no duplicate payment or stock movement');
        return;
    }
    if(points==='interrupt'){
        await page.waitForFunction(()=>document.querySelector('#exchange .primary').textContent==='Finish points update',{timeout:9000});
        await capture('pending');
        const paid=await snapshot();
        assert.equal(paid[0].length,2);
        assert.equal(paid[6].length,0);
        assert.equal(paid[8].length,1);
        await db.command({collMod:'loyalty_ledger',validator:{}});
        await page.reload();
        await page.waitForFunction(()=>document.querySelector('#exchange[open] .primary')?.innerText==='Check exchange',{timeout:10000});
        await press(next);
        await page.waitForFunction(()=>document.querySelector('#exchange .primary').textContent==='Finish points update',{timeout:6500});
        assert.equal(await page.$eval('#exchange .cash-change bdi',el=>el.textContent),'Net cash in');
        await capture('resumed');
        assert.deepEqual(await page.$$eval('.exchange-points bdi:last-child',els=>els.map(el=>el.textContent)),['-4','+7']);
        assert.deepEqual(await snapshot(),paid);
        await press(next);
        await page.waitForSelector('#exchange .primary[hidden]',{timeout:8500});
        const repaired=await snapshot();
        for(const index of [1,2,3,4,5,6])assert.deepEqual(repaired[index],paid[index]);
        assert.deepEqual(calls.slice(1),[['/sales/modern/exchange-status',calls[0][1]],['/sales/modern/exchange-points',calls[0][1]]]);
    }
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
    assert.equal(calls.filter(([path])=>path.endsWith('exchange-confirm')).length,points==='changed'?2:1);
    assert.equal(bills.length,2);
    const original=bills.find(row=>String(row._id)===String(sale._id));
    const replacement=bills.find(row=>row.exchange_origin);
    assert.equal(original.items_return[0].returnArray.exchange.completed,true);
    assert.equal(replacement.exchange_origin.completed,true);
    assert.equal(String(replacement.customer_id),String(buyer._id));
    assert.equal(replacement.customer_name,buyer.name);
    assert.deepEqual(replacement.multi_payment,{...(cash?{Cash:cash}:{}),...(debit?{Wallet:debit}:{})});
    const account=customers.find(row=>String(row._id)===String(buyer._id));
    assert.equal(account.balance,available-debit);
    if(points){
        const earned=Math.floor(price/10);
        assert.equal(account.loyalty.points,20+earned);
        assert.equal(account.loyalty.pointsEarned,earned);
        assert.equal(replacement.loyalty_award.points,earned);
        assert.deepEqual((await db.collection('loyalty_ledger').find().sort({date:1}).toArray()).map(entry=>entry.points),[4,-4,earned]);
        assert.equal(await db.collection('loyalty_checkouts').countDocuments(),0);
        console.log('PASS combined points',points,account.loyalty.points,'wallet',account.balance);
    }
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
    console.log('PASS original wallet credit',sale.wallet_amount,'debit',debit,'balance',available-debit,'drawer',25+cash);
};
