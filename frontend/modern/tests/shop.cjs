// Standalone test process only. Never connect to an existing shop.
const { createRequire } = require('node:module');
const api = createRequire(require.resolve('../../../api/package.json'));
const { MongoMemoryServer } = api('mongodb-memory-server');
const mongoose = api('mongoose');
const { ObjectId } = api('mongodb');

exports.open = async function () {
    const mongo = await MongoMemoryServer.create();
    process.env.MONGODB_URI = mongo.getUri('modern_test');
    async function close() {
        await mongoose.disconnect();
        await mongo.stop();
    }
    try {
        await mongoose.connect(process.env.MONGODB_URI);
        const db = mongoose.connection.db;
        const Base = api('./src/models/base.model');
        Base.database = db;
        Base.getDb = async () => db;
        const license = Base.license = new ObjectId();
        const branch_id = Base.currentBranch = new ObjectId();
        const user = Base.loggedUser = new ObjectId();
        const context = {
            licenseId: String(license), branchId: String(branch_id), userId: String(user),
            userName: 'Test cashier', salesPrefix: 'T', stockManagement: true,
            allowCounterPriceOverride: false, branchSettings: {}
        };
        await db.collection('branches').insertOne({ _id: branch_id, license, branch_name: 'Test Bakery', sales_prefix: 'T' });
        const customer = { _id: new ObjectId(), name: 'Test customer', license, branch_id };
        await db.collection('customers').insertOne(customer);
        const catalog = [];
        for (const [name, price] of [['Croissant',40], ['Cinnamon Roll',60], ['Sourdough',85], ['Danish Pastry',70]]) {
            const item = { _id: new ObjectId(), name, license, branch_id, selling_price: price, company_price: 10,
                available_quantity: 100, quantity: 100, track_inventory: true, unit: name==='Sourdough'?'kg':'Pc',item_weight_machine_based:name==='Sourdough',
                item_status: 'active', status: 1, tax: 0, tax_type: 'inclusive' };
            await db.collection('items').insertOne(item);
            catalog.push({ weighed:item.item_weight_machine_based, baseUnit:item.unit, id: String(item._id), name, price, sku: 'P' + catalog.length,
                image: '/static/images/demo/bakery-' + name.toLowerCase().replaceAll(' ', '-') + '.webp' });
        }
        const sales = api('./src/services/sale.service');
        function payload(draft) {
            return { ...draft, customer_name: draft.customer_id ? customer.name : 'Walk-In-Customer',
                items: draft.items.map(line => ({ ...line, sale_inline_item_price: catalog.find(p => p.id === line.item_id).price })) };
        }
        return {
            close, db, catalog, customers: [{ name: customer.name, id: String(customer._id) }],
            async preview(draft) {
                const result = await sales.previewSale(payload(draft), context);
                if (!result.status) throw Error(result.message);
                return result.data;
            },
            async pay(draft, total, idempotencyKey) {
                const result = await sales.processSale({ ...payload(draft), sales_total: total, idempotencyKey,
                    payment_mode: 'Cash', multi_payment: { Cash: total } }, '', 'Add', context);
                if (!result.status) throw Error(result.message);
            }
        };
    } catch (error) {
        await close();
        throw error;
    }
};
