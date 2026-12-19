// Run only in a fresh process with the local frontend assets already built.
const path = require('node:path');
const {randomBytes} = require('node:crypto');
const api = require('node:module').createRequire(require.resolve('../../../api/package.json'));
const {MongoMemoryServer} = api('mongodb-memory-server');
const mongoose = api('mongoose');
const {ObjectId} = api('mongodb');
const express = api('express');

exports.start = async function ({ loseReply = false, restricted = false } = {}) {
    process.env.NODE_ENV = 'test';
    for (const [key, length] of Object.entries({ JWT_SECRET:32, SESSION_SECRET:32, ENCRYPTION_KEY:16, ENCRYPTION_IV:8 }))
        process.env[key] = randomBytes(length).toString('hex');
    const mongo = await MongoMemoryServer.create();
    process.env.MONGODB_URI = mongo.getUri('new_sale_review');
    let server;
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
        const license = new ObjectId(), branch = new ObjectId(), user = new ObjectId(), category = new ObjectId();
        const password = randomBytes(16).toString('hex');
        await db.collection('branches').insertOne({ _id:branch, license, branch_name:'Test Bakery',
            sales_prefix:'T', cash_register_enable:false, register:[], first_run_decided:true,
            theme_settings:{preset:'github'}, currency:'INR', currency_symbol:'₹', stock_management:true });
        await db.collection('users').insertOne({ _id:user, license, branch_id:branch, username:'bakery',
            activate:true, usertype:restricted ? 'cashier' : 'owner', password:await api('bcryptjs').hash(password,10),
            branch_access:[{branch_id:branch, branch_name:'Test Bakery'}],
            access:{sales:{write:!restricted,read:true}, customer:{read:true}, pos:{discount_apply:!restricted}}, authVersion:1 });
        const customer = new ObjectId();
        await db.collection('customers').insertOne({ _id:customer, license, branch_id:branch, name:'Test customer' });
        await db.collection('categories').insertOne({ _id:category, license, category_name:'Food', name:'Food', status:'active' });
        for (const [name, price] of [['Croissant',40],['Cinnamon Roll',60],['Sourdough',85],['Danish Pastry',70]]) {
            await db.collection('items').insertOne({ license, branch_id:branch, category_id:category,
                category_name:'Food', branch_access:[{branch_id:branch}], name, item_name:name, selling_price:price,
                price, unit:'Pc', available_quantity:100, quantity:100, track_inventory:true, tax:0,
                tax_type:'exclusive', item_status:'active', status:'active',
                image:'/static/images/demo/bakery-' + name.toLowerCase().replaceAll(' ', '-') + '.webp' });
        }

        const app = api('./app');
        const sales = api('./src/routes/sales.routes');
        const controller = api('./src/controllers/sales.controller');
        // Test host only. These handlers run behind the application's sales router protection.
        function allowed(req) {
            return String(req.user?._id) === String(user) && controller.checkPermission('sales','write',req.user);
        }
        sales.get('/review/context', async (req,res) => {
            if (!allowed(req)) return res.sendStatus(403);
            const context = await controller.buildSaleContext(req);
            res.json({user:String(user), branch:String(context.branchId), shop:context.branchName, currency:'INR'});
        });
        sales.post('/review/total', async (req,res,next) => {
            try {
                if (!allowed(req)) return res.sendStatus(403);
                const context = await controller.buildSaleContext(req);
                const result = await api('./src/services/sale.service').previewSale(req.body, context);
                if (!result.status) return res.status(422).json({message:result.message});
                res.json(result.data);
            } catch (error) { next(error); }
        });
        const host = express();
        if (loseReply) {
            // Simulate a gateway losing only the first successful receipt.
            host.post('/sales', (_, res, next) => {
                const send = res.json.bind(res);
                res.json = result => {
                    if (loseReply && result.type === 'success') {
                        loseReply = false;
                        res.status(503);
                        return send({message:'Confirmation unavailable'});
                    }
                    return send(result);
                };
                next();
            });
        }
        host.get('/public/review.html', (_,res) => res.sendFile('review.html',{root:__dirname}));
        for (const file of ['layout.mjs','checkout.mjs','new-sale.mjs','sale.css','tests/review.mjs'])
            host.get('/review/' + file, (_,res) => res.sendFile(file,{root:path.resolve(__dirname,'..')}));
        for (const file of ['style/css/theme-variables.css','script/js/jquery.min.js','script/js/core/ajax.js','script/js/core/themeManager.js'])
            host.get('/review/' + file, (_,res) => res.sendFile(file,{root:path.resolve(__dirname,'../../static')}));
        host.use(app);
        server = host.listen(0,'127.0.0.1');
        await require('node:events').once(server,'listening');
        return { db, close, password, customer, branch, origin:'http://127.0.0.1:' + server.address().port };
    } catch (error) {
        await close();
        throw error;
    }
};
