// Run only in a fresh process with the local frontend assets already built.
const path = require('node:path');
const {randomBytes} = require('node:crypto');
const api = require('node:module').createRequire(require.resolve('../../../api/package.json'));
const {MongoMemoryServer} = api('mongodb-memory-server');
const mongoose = api('mongoose');
const {ObjectId} = api('mongodb');
const express = api('express');

exports.start = async function ({
    modernSource = false, historyPeer = false, invoiceEmail = false, invoiceCharges = false, invoice = false, limitedQuotes = false, quotation = false, interruptBalanceSave = false, deleteSales = false, discountCap = 0, loseCustomerReply = false, loseReply = false, restricted = false, pausePayment = false, cash = true, stock = 100, manageEmail = false
} = {}) {
    process.env.NODE_ENV = 'test';
    for (const [key, length] of Object.entries({ JWT_SECRET:32, SESSION_SECRET:32, ENCRYPTION_KEY:16, ENCRYPTION_IV:8 }))
        process.env[key] = randomBytes(length).toString('hex');
    const mongo = await MongoMemoryServer.create({instance:{launchTimeout:60000}});
    process.env.MONGODB_URI = mongo.getUri('new_sale_review');
    let server, lostHoldAck = false;
    async function close() {
        server?.closeAllConnections();
        if (server) await new Promise(resolve => server.close(resolve));
        await api('./src/models/base.model').closeConnection();
        await mongoose.disconnect();
        await mongo.stop();
    }
    try {
        await mongoose.connect(process.env.MONGODB_URI);
        const db = mongoose.connection.db;
        // Two independent test tills share the synthetic outlet, never the database or session.
        const license = new ObjectId(historyPeer ? process.env.TEST_HISTORY_LICENSE : undefined);
        const branch = new ObjectId(historyPeer ? process.env.TEST_HISTORY_BRANCH : undefined);
        const user = new ObjectId(), category = new ObjectId();
        const password = randomBytes(16).toString('hex');
        await db.collection('branches').insertOne({ _id:branch, license, branch_name:'Test Bakery',
            ...(invoiceCharges ? {custom_charges_enable:true,quick_sale_enable:true,module_tax_enable:true} : {}),
            ...(quotation || invoice ? {quotes_enable:quotation,invoices_enable:invoice,module_demo_data_enable:false} : {}),
            sales_prefix:'T', cash_register_enable:false, balance_view:true, register:[], first_run_decided:true,
            theme_settings:{preset:'github'}, currency:'INR', currency_symbol:'₹', stock_management:true });
        const refundManager=['manager','card'].includes(process.env.POSNIC_TEST_RETURN);
        await db.collection('users').insertOne({ _id:user, license, branch_id:branch, username:'bakery',
            activate:true, usertype:limitedQuotes || restricted || discountCap || refundManager ? 'cashier' : 'owner', password:await api('bcryptjs').hash(password,10),
            branch_access:[{branch_id:branch, branch_name:'Test Bakery'}],
            access:{...(invoiceEmail ? {branch:{write:true},messaging:{send_email:true,send_whatsapp:true}} : {}),sales:{write:!restricted,read:true,...(deleteSales ? {delete:true} : {})}, customer:{read:!limitedQuotes}, pos:{...(deleteSales?{void_sale:true}:{}),...(refundManager?{refund:false,reprint_receipt:true,no_sale_open_drawer:true}:{}),discount_apply:!restricted, discount_max_percent:discountCap},
                ...(manageEmail ? {messaging:{manage_settings:true,read:true}} : {})}, authVersion:1 });
        await db.collection('payment_method').insertOne({license,branch_id:branch,payment_field:'Cash',enabled:cash});
        const customer = new ObjectId();
        await db.collection('customers').insertOne({ _id:customer, license, branch_id:branch, name:'Test customer' });
        await db.collection('categories').insertOne({ _id:category, license, category_name:'Food', name:'Food', status:'active' });
        for (const [name, price] of [['Croissant',40],['Cinnamon Roll',60],['Sourdough',85],['Danish Pastry',70]]) {
            await db.collection('items').insertOne({ license, branch_id:branch, category_id:category,
                category_name:'Food', branch_access:[{branch_id:branch}], name, item_name:name, selling_price:price,
                price, unit:'Pc', available_quantity:stock, quantity:stock, track_inventory:true, tax:0,
                tax_type:'exclusive', item_status:'active', status:'active',
                image:'/static/images/demo/bakery-' + name.toLowerCase().replaceAll(' ', '-') + '.webp' });
        }

        process.env.POSNIC_MODERN_REVIEW_BRANCH = String(branch);
        if(process.env.CHECK_WORKSPACE_ENTRY==='signup'){
            const InstallService=api('./src/services/install.service');
            const install=new InstallService();
            install.repository.getCollection=async name=>db.collection(name);
            await install._updateUserBranchAccess({register_companyname:'Test Bakery'},user,license,branch);
        }
        const app = api('./app');
        const managerPin = String(require('node:crypto').randomInt(100000,1000000));
        const managerCard = randomBytes(8).toString('hex');
        if (discountCap || refundManager || process.env.POSNIC_TEST_EXCHANGE_STOP==='insert' || process.env.POSNIC_WALLET_POINTS==='rejected' || process.env.POSNIC_REJECT_WALLET) {
            const id = new ObjectId();
            await db.collection('users').insertOne({_id:id,license,activate:true,username:'Manager fixture',
                usertype:'manager',branch_access:[{branch_id:branch}],access:{pos:{discount_apply:true,refund:true}}});
            const service = api('./src/services/authorization.service');
            const pin = await service.setManagerPin({userId:id,pin:managerPin,license});
            const card = await service.setRfid({userId:id,cardUid:managerCard,license});
            if (!pin.status || !card.status) throw Error('Manager fixture unavailable');
        }
        if (['restart','drawer'].includes(process.env.CHECK_SPLIT_CORRECTION)) {
            // Isolated process. Interrupt after the real receipt update.
            const proto=Object.getPrototypeOf(db.collection('cashregister'));
            const original=proto.updateOne;
            proto.updateOne=async function(filter,update,...args){
                if(this.collectionName==='cashregister' && update.$inc?.payment_correction_revision){
                    proto.updateOne=original;
                    console.log('Interrupted before drawer projection');
                    throw Object.assign(Error('Simulated interruption'),{status:409});
                }
                return original.call(this,filter,update,...args);
            };
        }
        const staleHold=process.env.CHECK_SALE_CONFIRMATION==='stale-hold';
        if (staleHold || process.env.CHECK_SALE_CONFIRMATION==='closed') {
            // Isolated test process. Close the real synthetic drawer between
            // the sale write and its register projection.
            const proto=api('./src/repositories/register.repository').prototype;
            const method=staleHold?'updateSaleRegisterEntry':'addSaleRegisterEntry';
            const project=proto[method];
            proto[method]=async function(options){
                proto[method]=project;
                const shift=await db.collection('cashregister').updateOne({
                    _id:new ObjectId(options.registerId),register_status:'Opened'
                },{$set:{register_status:'Closed'}});
                console.log('Simulated closed register after sale write',shift.modifiedCount);
                return project.call(this,options);
            };
        }
        if (interruptBalanceSave) {
            // Test process only. Interrupt after the real Mongo save, before
            // either projection is written. Do not mock the recovery code.
            const repository=api('./src/repositories/sale.repository');
            const original=repository.save;
            repository.save=async function(doc){
                const result=await original.call(this,doc);
                if(doc.balance_collection_id){
                    repository.save=original;
                    const shift=await db.collection('cashregister').findOne({});
                    const ledger=await db.collection('transaction').findOne({sale_id:doc._id,type:'out'});
                    console.log('Interrupted after sale save',doc.payment_pending,ledger.pending,
                        shift.register_sales[0].multi_payment.Cash);
                    throw Error('Simulated interruption after sale save');
                }
                return result;
            };
        }
        const host = express();
        let resume;
        const paymentStarted = new Promise(resolve => {
            if (pausePayment) host.post('/sales', (_, __, next) => {
                resume = next;
                resolve();
            });
        });
        if (loseCustomerReply) {
            host.post('/sales/modern/customer', (_,res,next)=>{
                const send=res.json.bind(res);
                res.json=result=>{
                    if (loseCustomerReply && res.statusCode===201) {
                        loseCustomerReply=false;
                        res.status(503);
                        return send({message:'Customer confirmation unavailable'});
                    }
                    return send(result);
                };
                next();
            });
        }
        if (['lost','reload','restart'].includes(process.env.POSNIC_TEST_RETURN)) loseReply='refund';
        if(process.env.POSNIC_TEST_EXCHANGE_LOST)loseReply='exchange';
        if(process.env.POSNIC_TEST_KEEP_LOST)loseReply='retain';
        let skipFirstBalance=process.env.POSNIC_TEST_LINKED_PAYMENT==='lost';
        if(skipFirstBalance)loseReply='balance';
        if (process.env.POSNIC_TEST_CLEAR_BATCH === 'interrupt') {
            const collection = api('mongodb').Collection.prototype;
            const write = collection.bulkWrite;
            collection.bulkWrite = async function(operations, ...args) {
                const result = await write.call(this, operations, ...args);
                if (this.collectionName==='settings' && result.upsertedCount===500 &&
                    operations[0].updateOne?.update?.$setOnInsert?.kind==='parked_sale_clearance') {
                    collection.bulkWrite=write;
                    console.log('Interrupted after 500 committed clearance markers');
                    throw new Error('Fixture lost batch acknowledgement');
                }
                return result;
            };
        }
        if (process.env.POSNIC_TEST_CANCEL_HOLD === 'interrupt') {
            const collection = api('mongodb').Collection.prototype;
            const update = collection.findOneAndUpdate;
            collection.findOneAndUpdate = async function (filter, ...args) {
                const row = await update.call(this,filter,...args);
                if (this.collectionName==='items' && row &&
                    Object.keys(filter).some(k=>k.startsWith('extension_stock_effects.cancel_hold_'))) {
                    collection.findOneAndUpdate=update;
                    console.log('Fixture interrupted cancellation after restoring stock');
                    throw new Error('Stock acknowledgement lost');
                }
                return row;
            };
        }
        if (process.env.POSNIC_TEST_CANCEL_HOLD === 'unsent') {
            let attempts=0;
            host.post('/sales/modern/hold-cancel',(_,res,next)=>{
                // The first confirmed request fails before the sale is touched.
                // The harness first checks two invalid commands.
                if(++attempts===3){
                    return res.status(503).json({message:'Temporarily unavailable'});
                }
                next();
            });
        }
        if (process.env.POSNIC_TEST_CANCEL_HOLD === 'lost') {
            let first=true;
            host.post('/sales/modern/hold-cancel',(_,res,next)=>{
                const send=res.json.bind(res);
                res.json=answer=>{
                    if(first && answer.cancelled){
                        first=false;
                        res.status(503);
                        return send({message:'Confirmation unavailable'});
                    }
                    return send(answer);
                };
                next();
            });
        }
        if (process.env.POSNIC_TEST_HOLD_ACK === 'release') {
            loseReply = false;
            const collection = api('mongodb').Collection.prototype;
            const update = collection.updateOne;
            collection.updateOne = async function (filter, change, ...rest) {
                const result = await update.call(this, filter, change, ...rest);
                if (this.collectionName === 'items' && change.$inc?.available_quantity === 1 &&
                    Object.keys(filter).some(k=>k.startsWith('extension_stock_effects.hold_')) && result.matchedCount) {
                    collection.updateOne = update;
                    lostHoldAck = true;
                    console.log('Fixture lost confirmation after restoring the first item');
                    throw new Error('Release confirmation lost');
                }
                return result;
            };
        }
        if (process.env.POSNIC_TEST_HOLD_ACK === 'stock') {
            // Stop after the item write but before processSale sees the result.
            loseReply = false;
            const items = api('./src/repositories/item.repository').prototype;
            const deduct = items.deductStockIfAvailable;
            items.deductStockIfAvailable = async function (...args) {
                const result = await deduct.apply(this,args);
                if (result) {
                    items.deductStockIfAvailable = deduct;
                    lostHoldAck = true;
                    console.log('Fixture interrupted after deduction',result.available_quantity);
                    throw new Error('Stock acknowledgement lost');
                }
                return result;
            };
        }
        if(['closed','linked','linked-closed'].includes(process.env.CHECK_SALE_CONFIRMATION))loseReply='sale';
        if(process.env.CHECK_SPLIT_CORRECTION==='lost')loseReply='payment-method';
        if (loseReply) {
            // Simulate a gateway losing only the first successful receipt.
            host.post(loseReply==='payment-method'?'/sales/modern/payment-correction/:id':loseReply==='retain'?'/sales/modern/exchange-return-only':loseReply==='exchange'?'/sales/modern/exchange-confirm':loseReply==='retail'?'/sales/modern/retail-confirm':loseReply==='invoice'?'/sales/modern/invoice-draft':loseReply==='draft'?'/sales/modern/quotation-invoice':loseReply==='quotation'?'/sales/modern/quotation':loseReply==='refund'?'/sales/modern/return-record':loseReply==='balance'?'/sales/modern/balance-settle':loseReply==='count'?'/registers/registerCountedAmount':loseReply==='clear'?'/sales/parked/clear':loseReply==='settle'?'/sales/modern/hold-settle':['/sales','/sales/hold'], (_, res, next) => {
                const send = res.json.bind(res);
                res.json = result => {
                    if (loseReply && (['retail','payment-method'].includes(loseReply)?result.saved:['quotation','invoice'].includes(loseReply) ? result.number : result.type === 'success')) {
                        if(skipFirstBalance){
                            skipFirstBalance=false;
                            return send(result);
                        }
                        if(loseReply==='sale'||loseReply==='settle')console.log('First reply, register review',!!result.data?.register_review_required);
                        loseReply = false;
                        res.status(503);
                        return send({message:'Confirmation unavailable'});
                    }
                    return send(result);
                };
                next();
            });
        }
        if (process.env.POSNIC_TEST_HOLD_ACK === 'lost') {
            // Lose the insert acknowledgement below the HTTP layer. The real
            // sale and its original stock deduction are already in MongoDB.
            const sales = api('./src/repositories/sale.repository');
            const create = sales.create.bind(sales);
            sales.create = async (...args) => {
                const saved = await create(...args);
                if (saved.sale_process === 'Hold') {
                    sales.create = create;
                    lostHoldAck = true;
                    console.log('Fixture lost acknowledgement for committed hold');
                    throw Object.assign(new Error('Insert acknowledgement lost'), { name: 'MongoNetworkError' });
                }
                return saved;
            };
        }
        if(modernSource)host.use('/public/script/modern',express.static(require('node:path').resolve(__dirname,'..')));
        host.use(app);
        server = host.listen(0,'127.0.0.1');
        await require('node:events').once(server,'listening');
        return { db, close: async () => {
            await close();
            if (process.env.POSNIC_TEST_HOLD_ACK && !lostHoldAck)
                throw new Error('Expected the selected hold interruption');
        }, password, managerPin, managerCard, customer, branch, paymentStarted, resume:() => resume(),
            origin:'http://127.0.0.1:' + server.address().port };
    } catch (error) {
        await close();
        throw error;
    }
};
