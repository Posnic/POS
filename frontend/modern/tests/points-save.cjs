'use strict';
const assert=require('node:assert/strict');

// Use the signed-in, disposable till only. The final request can race with
// another checkout even after all browser preview checks have succeeded.
module.exports=async function pointsSave(page,{db,origin},recover=false){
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
        const key=body.idempotencyKey || crypto.randomUUID();
        const register_id=client.local.get('cash_register_id');
        client.post({url,data:JSON.stringify({...body,...(register_id?{register_id}:{}),idempotencyKey:key}),
            idempotencyKey:key,timeout:15000,quietStatuses:[400,403,409,422]},
        data=>resolve({status:200,total:data.header?.salesTotalForDoc,pending:data.data?.loyalty_pending,
            duplicate:data.data?.duplicate}),
        xhr=>resolve({status:xhr.status,reason:xhr.responseJSON?.unavailableAdjustment}));
    }),{url,body});
    const draft={customer_id:String(member),redeem_points:10,extra_discount:0,extra_discount_type:'price',
        items:[{item_id:String(item._id),item_quantity:1}]};
    const review=await post('sales/keyboard-preview',draft);
    assert.equal(review.total,35,JSON.stringify(review));
    const checkout={...draft,sales_total:35,loyalty_expected_value:5,payment_mode:'Cash',multi_payment:{Cash:35}};
    if(recover){
        assert.equal(db.databaseName,'new_sale_review');
        await rules.updateOne(scope,{$set:{earn_amount:10,earn_points:1,earn_rounding:'floor'}});
        const ledger=db.collection('loyalty_ledger');
        const proto=Object.getPrototypeOf(ledger);
        const insert=proto.insertOne;
        let interrupted=false;
        checkout.idempotencyKey=require('node:crypto').randomUUID();
        proto.insertOne=async function(row,...options){
            if(this.collectionName==='loyalty_ledger' && String(row.customer_id)===String(member) &&
               row.type==='earn' && !interrupted){
                interrupted=true;
                throw new Error('Synthetic interrupted earn posting');
            }
            return insert.call(this,row,...options);
        };
        try{
            const saved=await post('sales',checkout);
            assert.ok(interrupted);
            assert.equal(saved.status,200);
            assert.equal(saved.pending,true);
        }finally{proto.insertOne=insert;}
        const sale=await db.collection('sales').findOne({customer_id:member});
        const before=(await members.findOne({_id:member})).loyalty;
        assert.equal(String(before.lastRedemptionSale),String(sale._id));
        assert.equal(before.points,13);
        assert.equal(await ledger.countDocuments({sale_id:sale._id}),1);
        const pending=db.collection('loyalty_checkouts');
        assert.equal(await pending.countDocuments({sale_id:sale._id}),1);
        // A profile opened before checkout must not reset the wallet when saved.
        const contact=await page.evaluate(id=>new Promise(resolve=>window.PosnicPro.put({
            url:'customers/'+id,timeout:15000,data:JSON.stringify({
                name:'Updated points member',loyalty:{points:20,lastRedemptionSale:null}
            })},()=>resolve(200),xhr=>resolve(xhr.status))),String(member));
        assert.equal(contact,200);
        const updated=await members.findOne({_id:member});
        assert.equal(updated.name,'Updated points member');
        assert.deepEqual(updated.loyalty,before);
        console.log('STATE stale customer edit preserved balance and sale marker');
        await rules.updateOne(scope,{$set:{earn_points:100}});
        const mismatch=await post('sales',{...checkout,sales_total:34});
        assert.notEqual(mismatch.status,200);
        assert.equal(await pending.countDocuments({sale_id:sale._id}),1);
        const [retry,parallel]=await Promise.all([post('sales',checkout),post('sales',checkout)]);
        assert.equal(parallel.duplicate,true);
        assert.ok(!parallel.pending);
        console.log('STATE recovery response',retry.status,retry.duplicate,retry.pending);
        assert.equal(retry.duplicate,true);
        assert.ok(!retry.pending);
        assert.equal(await pending.countDocuments({sale_id:sale._id}),0);
        assert.deepEqual((await members.findOne({_id:member})).loyalty,before);
        const rows=await ledger.find({sale_id:sale._id}).toArray();
        assert.deepEqual(rows.map(row=>row.points).sort((a,b)=>a-b),[-10,3]);
        assert.equal(await db.collection('sales').countDocuments(),1);
        assert.equal(await db.collection('stocklogs').countDocuments(),1);
        console.log('STATE recovered original 3 earned after config change, one debit, balance 13, one sale and stock movement');
        return;
    }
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
