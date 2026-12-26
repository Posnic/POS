'use strict';
const assert=require('node:assert/strict');

// Use the signed-in, disposable till only. The final request can race with
// another checkout even after all browser preview checks have succeeded.
module.exports=async function pointsSave(page,{db,origin}){
    assert.equal(new URL(page.url()).origin,origin);
    assert.ok(['localhost','127.0.0.1'].includes(new URL(origin).hostname));
    const branch=await db.collection('branches').findOne({branch_name:'Test Bakery'});
    const scope={branch_id:branch._id,license:branch.license};
    const members=db.collection('customers');
    const member=(await members.insertOne({...scope,name:'Test points save',is_deleted:false,loyalty:{points:20}})).insertedId;
    const rules=db.collection('loyalty_config');
    await rules.insertOne({...scope,enabled:true,redeem_points:2,redeem_value:1,max_redeem_percent:25});
    const item=await db.collection('items').findOne({...scope,name:'Croissant'});
    assert.ok(item);
    const post=(url,body)=>page.evaluate(({url,body})=>new Promise(resolve=>{
        const client=window.PosnicPro;
        const key=crypto.randomUUID();
        const register_id=client.local.get('cash_register_id');
        client.post({url,data:JSON.stringify({...body,...(register_id?{register_id}:{}),idempotencyKey:key}),
            idempotencyKey:key,timeout:15000,quietStatuses:[400,403,409,422]},
        data=>resolve({status:200,total:data.header?.salesTotalForDoc}),
        xhr=>resolve({status:xhr.status,reason:xhr.responseJSON?.unavailableAdjustment}));
    }),{url,body});
    const draft={customer_id:String(member),redeem_points:10,extra_discount:0,extra_discount_type:'price',
        items:[{item_id:String(item._id),item_quantity:1}]};
    const review=await post('sales/keyboard-preview',draft);
    assert.equal(review.total,35,JSON.stringify(review));
    const checkout={...draft,sales_total:35,loyalty_expected_value:5,payment_mode:'Cash',multi_payment:{Cash:35}};
    const refused=async body=>{
        const response=await post('sales',body);
        console.log('STATE points save',response.status,response.reason,await db.collection('sales').countDocuments());
        assert.equal(response.status,422);
        assert.equal(response.reason,'points');
        assert.equal(await db.collection('sales').countDocuments(),0);
        assert.equal(await db.collection('loyalty_ledger').countDocuments(),0);
        assert.equal(await db.collection('stocklogs').countDocuments(),0);
        assert.deepEqual(await db.collection('items').findOne({_id:item._id}),item);
    };
    await members.updateOne({_id:member},{$set:{'loyalty.points':3}});
    await refused(checkout);
    await refused({...checkout,sales_total:40,multi_payment:{Cash:40}});
    const classic={...checkout,sales_total:40,multi_payment:{Cash:40}};
    delete classic.loyalty_expected_value;
    await refused(classic);
    assert.equal((await members.findOne({_id:member})).loyalty.points,3);
    await members.updateOne({_id:member},{$set:{'loyalty.points':20}});
    await refused({...checkout,redeem_points:0});
    await refused({...checkout,loyalty_expected_value:7});
    await refused({...checkout,sales_total:36,multi_payment:{Cash:36}});
    await refused({...checkout,redeem_points:21,loyalty_expected_value:10});
    await rules.updateOne(scope,{$set:{redeem_value:2}});
    await refused({...checkout,sales_total:30,multi_payment:{Cash:30}});
    await rules.updateOne(scope,{$set:{enabled:false}});
    await refused(checkout);
    await rules.updateOne(scope,{$set:{enabled:true,redeem_value:1}});
    await members.updateOne({_id:member},{$set:{'loyalty.points':10}});
    const attempts=['a','b'].map(suffix=>({...checkout,billing_transaction_id:'points-save-'+String(member)+suffix}));
    const responses=await Promise.all(attempts.map(body=>post('sales',body)));
    console.log('STATE simultaneous redemptions',responses.map(row=>row.status),
        await db.collection('sales').countDocuments(),await db.collection('stocklogs').countDocuments(),
        (await members.findOne({_id:member})).loyalty.points);
    const winner=responses.findIndex(row=>row.status===200);
    assert.ok(winner>=0);
    assert.ok([409,422].includes(responses[1-winner].status));
    checkout.billing_transaction_id=attempts[winner].billing_transaction_id;
    const sale=await db.collection('sales').findOne({customer_id:member});
    assert.equal(sale.sales_total,35);
    assert.equal(sale.loyalty_redeem_points,10);
    assert.equal(sale.loyalty_redeem_value,5);
    const ledger=db.collection('loyalty_ledger');
    const entries=await ledger.find({sale_id:sale._id,customer_id:member}).toArray();
    assert.deepEqual(entries.filter(row=>row.type==='redeem').map(row=>row.points),[-10]);
    assert.equal(await db.collection('loyalty_checkouts').countDocuments({_id:member}),0);
    const after=(await members.findOne({_id:member})).loyalty;
    assert.equal(after.points,10+entries.reduce((sum,row)=>sum+row.points,0));
    assert.equal((await post('sales',checkout)).status,200);
    assert.deepEqual((await members.findOne({_id:member})).loyalty,after);
    assert.equal(await ledger.countDocuments({customer_id:member}),entries.length);
    assert.equal(await db.collection('stocklogs').countDocuments(),1);
    assert.equal(await db.collection('sales').countDocuments(),1);
    console.log('STATE exact points saved 10 for 5, total 35, one sale, redemption and stock log after retry');
};
