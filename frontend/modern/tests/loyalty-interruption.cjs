const assert=require('node:assert/strict');
const stages=['--after-sale','--after-debit','--after-wallet','--after-earn'];

// Only installed in the disposable loopback worker after its fixture checks.
// Exit after real writes, without running the controller's finally block.
exports.interrupt=(api,stage)=>{
    assert.ok(stages.includes(stage));
    const stop=()=>process.exit(78);
    if(stage==='--after-sale') {
        api('./src/controllers/sales.controller').applyLoyaltyEarn=stop;
    } else if(stage==='--after-wallet') {
        const collection=api('mongodb').Collection.prototype;
        const update=collection.updateOne;
        collection.updateOne=async function(filter,delta,...args) {
            const reply=await update.call(this,filter,delta,...args);
            if(this.collectionName==='customers' && delta.$inc?.['loyalty.pointsRedeemed']>0) stop();
            return reply;
        };
    } else {
        const service=api('./src/services/loyalty.service').prototype;
        const write=service._entry;
        service._entry=async function(db,entry){
            const result=await write.call(this,db,entry);
            if(entry.type===(stage==='--after-debit'?'redeem':'earn')) stop();
            return result;
        };
    }
};

exports.exercise=async ({page,capture,child,shop,failure,restart})=>{
    const {db,customer}=shop;
    async function snapshot(name){
        const sales=await db.collection('sales').find({}).toArray();
        const entries=await db.collection('loyalty_ledger').find({}).toArray();
        const wallet=(await db.collection('customers').findOne({_id:customer})).loyalty;
        const pending=await db.collection('loyalty_checkouts').countDocuments();
        const stock=await db.collection('stocklogs').countDocuments();
        console.log(name,JSON.stringify({sales:sales.length,cash:sales[0]?.partial_balance,stock,
            balance:wallet.points,ledger:entries.map(r=>r.points),pending}));
        assert.equal(sales.length,1);
        assert.equal(sales[0].sales_total,20);
        assert.equal(sales[0].partial_balance,20);
        assert.equal(sales[0].payment_status,'Paid');
        assert.equal(stock,1);
        assert.equal((await db.collection('items').findOne({name:'Croissant'})).available_quantity,9);
        for(const entry of entries)assert.equal(String(entry.sale_id),String(sales[0]._id));
        return {entries,wallet,pending};
    }
    const exit=require('node:events').once(child,'exit');
    await page.click('#save_btn');
    assert.equal((await exit)[0],78);
    // The initial click can return before validation disables Save.
    await page.waitForFunction(()=>!window.PosnicPro.sales.submissionInProgress &&
        document.querySelector('#save_btn:enabled')?.offsetWidth>0);
    await snapshot('Interrupted');
    await capture('interrupted');
    // The branch changed its rules while the original receipt was missing.
    await db.collection('loyalty_config').updateOne({},{$set:{earn_points:8,redeem_value:0.5}});
    await restart();
    const retry=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales' && r.request().method()==='POST');
    await page.click('#save_btn');
    const response=await retry.catch(async error=>{
        await capture('retry-timeout');
        throw error;
    });
    console.log('Retry HTTP',response.status());
    const {entries,wallet,pending}=await snapshot('Recovered');
    await capture('retry');
    assert.equal(response.status(),200);
    assert.equal(wallet.points,2);
    assert.equal(wallet.pointsRedeemed,20);
    assert.equal(wallet.pointsEarned,2);
    assert.deepEqual(entries.map(r=>r.points),[-20,2]);
    assert.deepEqual(entries.map(r=>r.balance_after),[0,2]);
    assert.equal(pending,0);
    await page.waitForSelector('.sale-done-primary',{visible:true});
    const outcome=await page.$eval('#sale-loyalty-result',el=>({
        counts:Array.from(el.querySelectorAll('dd'),dd=>dd.textContent),
        visible:!!el.offsetWidth && el.scrollWidth<=el.clientWidth,
    }));
    assert.deepEqual(outcome,{counts:['20','2','2'],visible:true});
    await capture('ready');
    console.log('PASS',failure);
};
