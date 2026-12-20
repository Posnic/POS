const assert=require('node:assert/strict');

module.exports=async({page,db,touch,key,capture,sale,multiple})=>{
    const press=async selector=>{
        await page.waitForSelector(selector,{visible:true,timeout:6000});
        if(touch)return page.tap(selector);
        await page.focus(selector);
        await key('Enter');
    };
    const trigger=touch?'#receipt-status .return-items':'#sale-cart .return-items';
    const submit='#refund .primary';
    const wait=text=>page.waitForFunction(s=>document.querySelector('#refund').innerText.includes(s),{timeout:5000},text);
    const account=async()=>(await db.collection('customers').findOne({name:'Test customer'})).loyalty;
    assert.equal(sale.loyalty_award?.redeemed,5);
    await db.collection('loyalty_config').updateOne({enabled:true},{$set:{earn_amount:1,redeem_value:5}});
    const cases=multiple?[[38.33,2,4,26],[38.33,1,4,24],[38.34,2,3,21]]:[[35,5,3,18]];
    for(const [index,[cash,restored,removed,before]] of cases.entries()){
        await press(trigger);
        await page.waitForSelector('#refund .refund-line input',{visible:true,timeout:5000});
        if(touch)await press('#refund .refund-line button:last-child');
        else await key('ArrowUp');
        await press(submit);
        await wait('Points to give back');
        const check=async()=>{
            const values=await page.$$eval('#refund section bdi',els=>els.map(el=>el.innerText.trim()));
            assert.ok([String(restored),String(removed),'₹'+cash.toFixed(2)].every(v=>values.includes(v)),JSON.stringify(values));
            assert.ok(await page.$eval('#refund',el=>el.scrollWidth<=el.clientWidth+1));
        };
        await check();
        assert.equal((await account()).points,before);
        await capture('return-review-'+index);
        await press(submit);
        await wait('Refund recorded');
        await check();
        await capture('return-saved-'+index);
        const bill=await db.collection('sales').findOne({_id:sale._id});
        assert.equal(bill.items_return.length,index+1);
        const row=bill.items_return[index].returnArray;
        assert.equal(row.review_required,undefined);
        assert.equal(row.itemsTotalAmount,cash);
        assert.equal(row.points_restored,restored);
        assert.equal(row.points_reversed,removed);
        assert.equal((await account()).points,before+restored-removed);
        await press('#refund footer button:first-child');
    }
    const bill=await db.collection('sales').findOne({_id:sale._id});
    assert.equal(bill.items_return_total,sale.sales_total);
    const buyer=await account();
    assert.deepEqual([buyer.points,buyer.pointsEarned,buyer.pointsRedeemed],[20,0,0]);
    const entries=await db.collection('loyalty_ledger').find({sale_id:sale._id}).sort({date:1}).toArray();
    assert.deepEqual(entries.map(row=>row.points),multiple?[-5,11,2,-4,1,-4,2,-3]:[-5,3,5,-3]);
    assert.equal(await db.collection('loyalty_checkouts').countDocuments(),0);
    assert.equal((await db.collection('items').findOne({name:'Croissant'})).available_quantity,10);
    await press(trigger);
    await wait('Points given back');
    assert.equal(await page.$eval(submit,el=>el.hidden),true);
    await capture('return-history');
    console.log('PASS restored 5, balance 20, stock 10, cash refunded',bill.items_return_total);
};
