'use strict';
const assert=require('node:assert/strict');

module.exports=async({page,db,key,capture,verifyFloat,fixture,touch,sale,errors,cardOnly})=>{
    assert.equal(String(sale.customer_id),String(fixture.customer));
    const trigger=(touch?'#receipt-status':'#sale-cart')+' .return-items';
    const next='#exchange footer .primary',swap='#start-exchange';
    const press=async(selector,button='Enter')=>{
        await page.waitForSelector(selector,{visible:true,timeout:7000});
        if(touch)await page.tap(selector);
        else{await page.focus(selector);await key(button);}
    };
    const owner={_id:fixture.customer};
    const customers=db.collection('customers');
    const account=await customers.findOne(owner);
    const ledger=db.collection('loyalty_ledger');
    const before=async()=>Promise.all(['sales','stocklogs','items','cashregister','transaction']
        .map(name=>db.collection(name).find({}).sort({_id:1}).toArray()));
    const start=await before();
    const entry=await ledger.insertOne({license:sale.license,branch_id:sale.branch_id,
        customer_id:fixture.customer,sale_id:sale._id,type:'earn',points:12});
    await press(trigger);
    const line='#refund .refund-line button:last-child';
    await page.waitForSelector(line,{visible:true,timeout:6000});
    assert.equal(await page.$(swap+':not([hidden])'),null);
    assert.match(await page.$eval('#refund',el=>el.innerText),/Check rewards/);
    await capture('rewards');
    await press('#refund footer button:first-child');
    await ledger.deleteOne({_id:entry.insertedId});
    await customers.updateOne(owner,{$set:{is_deleted:true}});
    await press(trigger);
    await page.waitForSelector(line,{visible:true,timeout:6000});
    assert.equal(await page.$(swap+':not([hidden])'),null);
    assert.match(await page.$eval('#refund',el=>el.innerText),/original customer account/);
    await capture('missing');
    await press('#refund footer button:first-child');
    await customers.replaceOne(owner,account);
    const calls=[];
    page.on('request',r=>{
        const path=new URL(r.url()).pathname;
        if(path.includes('/modern/exchange-'))calls.push(JSON.parse(r.postData()));
    });
    await press(trigger);
    await press(line);
    await press(swap);
    const search='#exchange input[type=search]';
    await page.waitForSelector(search,{visible:true,timeout:6000});
    assert.equal(await page.$eval('.exchange-buyer',el=>el.textContent),account.name);
    await page.type(search,'Danish');
    await press('#exchange .matches button');
    await capture('buyer');
    await press(next);
    await page.waitForSelector('#exchange .difference',{visible:true,timeout:6000});
    assert.equal(await page.$eval('.exchange-buyer',el=>el.textContent),account.name);
    assert.ok(await page.$eval('#exchange',el=>el.scrollWidth<=el.clientWidth+1));
    if(cardOnly){
        await press('#exchange-card-refund','Space');
        await press('#exchange-card-payment','Space');
    }
    assert.deepEqual(await before(),start);
    await capture('review');
    await press(next);
    await page.waitForFunction(()=>document.querySelector('#exchange-heading').innerText==='Exchange recorded',{timeout:8000});
    assert.equal(await page.$eval('.exchange-buyer',el=>el.textContent),account.name);
    await capture('recorded');
    assert.equal(calls.length,1);
    assert.equal(calls[0].customer_id,String(fixture.customer));
    for(const field of ['customer_name','customer_phone','customer_address','customer_email'])assert.equal(calls[0][field],undefined);
    const [bills,logs,items,registers,transactions]=await before();
    assert.equal(bills.length,2);
    const replacement=bills.find(row=>row.exchange_origin);
    assert.equal(replacement.customer_name,account.name);
    assert.equal(String(replacement.customer_id),String(fixture.customer));
    assert.equal(replacement.exchange_origin.completed,true);
    assert.equal(replacement.sales_total,70);
    assert.equal(logs.length,3);
    assert.equal(items.find(row=>row.name==='Croissant').available_quantity,8);
    assert.equal(items.find(row=>row.name==='Danish Pastry').available_quantity,9);
    assert.deepEqual(transactions,start[4]);
    assert.equal(await ledger.countDocuments({}),0);
    const report=await verifyFloat(db,registers[0],cardOnly?25:175);
    if(cardOnly)assert.equal(report.Card,150);
    assert.deepEqual(errors,[]);
    console.log('PASS original customer retained, no extra ledger movement, rewards and deleted account unavailable');
};
