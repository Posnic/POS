// Run in a fresh process. All collections belong to this disposable database.
const assert = require('node:assert/strict');
const api = require('node:module').createRequire(require.resolve('../../../api/package.json'));
const { MongoMemoryServer } = api('mongodb-memory-server');
const { MongoClient, ObjectId } = api('mongodb');
const Base = api('./src/models/base.model');
const CouponService = api('./src/services/coupon.service');
const { reserveCoupon } = api('./src/services/coupon-checkout');

async function run() {
    const mongo = await MongoMemoryServer.create();
    const client = new MongoClient(mongo.getUri());
    try {
        await client.connect();
        const db = client.db('issuer');
        Base.getDb = async () => db;
        const license = Base.license = new ObjectId();
        const branch = new ObjectId(), other = new ObjectId(), customer = new ObjectId();
        const service = new CouponService();
        const offers = db.collection('coupons'), uses = db.collection('coupon_redemptions');
        const take = (code, location=branch) => reserveCoupon(db, service, code, location);
        async function seed(code, fields={}) {
            await offers.insertOne({
                license, branch_id:branch, code, active:true, type:'fixed', value:4,
                times_used:0, usage_limit:1, ...fields
            });
        }
        async function bind(claim, code) {
            const sale = {license, branch_id:branch, coupon_code:code, coupon_discount_value:4, sales_total:36};
            await claim.bind(sale,{customerId:customer, billTotal:36, discount:4});
            return sale;
        }
        await seed('EXPIRE');
        assert.equal(await take('EXPIRE',other),null);
        const old = await take('EXPIRE');
        assert.equal((await service.list(branch)).data[0].checkout,undefined);
        const {_id} = await offers.findOne({code:'EXPIRE'});
        assert.equal((await service.remove(_id)).status,false);
        assert.equal((await service.save(_id,{code:'EXPIRE',value:8},{branchId:branch})).status,false);
        await offers.updateOne({_id},{$set:{'checkout.expires':new Date(0)}});
        const fresh = await take('EXPIRE');
        await assert.rejects(bind(old,'EXPIRE'),/checkout changed/);
        await old.release();
        const proposed = await bind(fresh,'EXPIRE');
        await fresh.insertFailed(Error('lost acknowledgement'));
        await fresh.release();
        assert.equal(String((await offers.findOne({_id})).checkout.sale_id),String(proposed._id));
        assert.equal(await uses.countDocuments(),0);
        await fresh.insertFailed({code:11000});
        assert.equal((await offers.findOne({_id})).checkout,undefined);
        console.log('PASS branch, hidden claim, edit and removal guards, stale owner and insert outcomes');

        await seed('LAST',{branch_id:null,usage_limit:0,per_customer_limit:1});
        const claim = await take('LAST');
        const sale = await bind(claim,'LAST');
        await db.collection('sales').insertOne(sale);
        const token = claim.boundOffer.checkout.token;
        const original = Base.getDb;
        // Drop only the counter write. The first upsert must be durable.
        Base.getDb = async () => ({collection(name){
            return name==='coupons' ? {updateOne:async()=>{throw Error('counter unavailable');}} : db.collection(name);
        }});
        try {
            await assert.rejects(claim.finish(),/counter unavailable/);
        } finally {
            Base.getDb = original;
        }
        assert.equal(await uses.countDocuments({_id:token}),1);
        assert.equal((await offers.findOne({code:'LAST'})).times_used,0);
        const recovered = await take('LAST',other);
        await claim.finish();
        assert.equal(await uses.countDocuments({sale_id:sale._id}),1);
        assert.equal((await offers.findOne({code:'LAST'})).times_used,1);
        const eligible = new ObjectId();
        const people = db.collection('customers');
        await people.insertMany([
            {_id:customer,license,branch_id:branch,name:'Returning customer'},
            {_id:eligible,license,branch_id:other,name:'Walkinshaw'}
        ]);
        const check=(customerId,branchId=other)=>service.validate('LAST',{billTotal:40,customerId,branchId});
        const {MESSAGES}=api('./src/constants/coupon.constants');
        assert.equal((await check(customer,branch)).message,MESSAGES.PER_CUSTOMER_LIMIT);
        assert.equal((await check(customer)).message,MESSAGES.NO_CUSTOMER);
        assert.equal((await check(eligible)).valid,true);
        for (const values of [{name:'Walk-in Customer'},{is_deleted:true},{license:new ObjectId()}]) {
            const {insertedId}=await people.insertOne({license,branch_id:other,name:'Account',...values});
            assert.equal((await check(insertedId)).message,MESSAGES.NO_CUSTOMER);
        }
        assert.equal((await check(new ObjectId())).message,MESSAGES.NO_CUSTOMER);
        await recovered.release();
        await Promise.all([service.reverse(sale._id),service.reverse(sale._id)]);
        assert.equal((await offers.findOne({code:'LAST'})).times_used,0);
        assert.equal((await uses.findOne({_id:token})).voided,true);
        console.log('PASS ledger before counter, duplicate finish, global offer customer cap and concurrent reversal');

        await seed('VOID');
        const cancelled = await take('VOID');
        const voidSale = await bind(cancelled,'VOID');
        await db.collection('sales').insertOne({...voidSale,status:'cancelled'});
        await cancelled.finish();
        assert.equal((await offers.findOne({code:'VOID'})).checkout,undefined);
        assert.equal(await uses.countDocuments({sale_id:voidSale._id,voided:false}),0);
        console.log('PASS cancelled sale never spends its coupon');

        await seed('CROSS');
        const racing = await take('CROSS');
        const crossing = await bind(racing,'CROSS');
        await db.collection('sales').insertOne(crossing);
        // Finish after reversal reads the pending sale but before it voids the row.
        Base.getDb = async () => ({collection(name){
            if (name !== 'coupons') return db.collection(name);
            return {
                async findOne(filter) {
                    const pending = await offers.findOne(filter);
                    Base.getDb = original;
                    await racing.finish();
                    return pending;
                },
                updateOne: (...args) => offers.updateOne(...args)
            };
        }});
        try {
            await service.reverse(crossing._id);
        } finally {
            Base.getDb = original;
        }
        assert.equal((await offers.findOne({code:'CROSS'})).times_used,0);
        assert.equal((await uses.findOne({sale_id:crossing._id})).voided,true);
        console.log('PASS cancellation overlaps final counter write');

        await seed('ISOLATED');
        const held = await take('ISOLATED');
        const mismatch = await bind(held,'ISOLATED');
        await db.collection('sales').insertOne({...mismatch,branch_id:other});
        await assert.rejects(held.finish(),/reconciliation/);
        assert.ok((await offers.findOne({code:'ISOLATED'})).checkout.sale_id);
        assert.equal(await uses.countDocuments({sale_id:mismatch._id}),0);
        console.log('PASS foreign sale does not settle a reservation');
    } finally {
        await client.close();
        await mongo.stop();
    }
}
run().then(()=>process.exit(0),e=>{console.error(e);process.exit(1)});
