// Run only in a fresh process with the local frontend assets already built.
const {randomBytes} = require('node:crypto');
const api = require('node:module').createRequire(require.resolve('../../../api/package.json'));
const {MongoMemoryServer, MongoMemoryReplSet} = api('mongodb-memory-server');
const mongoose = api('mongoose');
const {ObjectId} = api('mongodb');


exports.start = async function ({restricted=false}={}) {
    process.env.DEMO_MODE="true";
    process.env.NODE_ENV = 'test';
    for (const [key, length] of Object.entries({ JWT_SECRET:32, SESSION_SECRET:32, ENCRYPTION_KEY:16, ENCRYPTION_IV:8 }))
        process.env[key] = randomBytes(length).toString('hex');
    const walletRemoval = process.argv.includes('--wallet-sale-removal');
    const mongo = process.argv.includes('--wallet-returns')
        ? await MongoMemoryReplSet.create({replSet:{count:1}})
        : await MongoMemoryServer.create({instance:{launchTimeout:60000}});
    process.env.MONGODB_URI = mongo.getUri('new_sale_review');
    let server,packages,release;
    async function close() {
        server?.closeAllConnections();
        if (server) await new Promise(resolve => server.close(resolve));
        await api('./src/models/base.model').closeConnection();
        await mongoose.disconnect();
        await mongo.stop();
        await release?.();
        if(packages){
            packages.dispose();
            console.log('Removed synthetic basket packages',packages.bytes);
        }
    }
    try {
        await mongoose.connect(process.env.MONGODB_URI);
        const db = mongoose.connection.db;
        const writeOnly=process.argv.includes('--write-only');
        const noReprint=process.argv.includes('--no-reprint');
        const license=new ObjectId(), branch=new ObjectId(), user=new ObjectId();
        const password=randomBytes(10).toString('hex');
        await db.collection('branches').insertOne({_id:branch,license,branch_name:'Test Bakery',sales_prefix:'T',
            ...(process.argv.includes('--quick-sale') && {quick_sale_enable:true,quick_sale_name:'Service',
                sales_save_quick_items:process.argv.includes('--save-named')}),
            ...(walletRemoval?{allow_sale_hard_delete:true,module_recyclebin_enable:true,time_zone:'UTC'}:{}),
            enable_multi_payment:process.argv.includes('--checkout') || process.argv.includes('--large-split'),module_demo_data_enable:true,cash_register_enable:false,theme_settings:{preset:'github'},first_run_decided:true,currency:'₹',stock_management:true});
        await db.collection('users').insertOne({_id:user,license,branch_id:branch,username:'bakery',activate:true,
            usertype:restricted||writeOnly||noReprint||process.argv.includes('--quick-sale-denied')||process.argv.includes('--basket-no-access')||process.argv.includes('--no-customers')?'cashier':walletRemoval?'super_admin':'owner',password:await api('bcryptjs').hash(password,10),
            branch_access:[{branch_id:branch,branch_name:'Test Bakery'}],access:{sales:{write:!restricted,read:!writeOnly,...(walletRemoval&&!restricted&&!writeOnly?{delete:true}:{})},
                ...(noReprint?{pos:{reprint_receipt:false}}:{}),
                ...(process.argv.includes('--quick-sale-denied')?{pos:{quick_sale:false}}:{}),
                ...(!restricted && !writeOnly && process.argv.includes('--sale-tools') && process.argv.includes('--quick-stock-owner')
                    ? {item:{read:true,write:true}} : {}),...(process.argv.includes('--catalog-display')?{plan:{read:!restricted}}:{})},authVersion:1});
        await db.collection('payment_method').insertOne({license,branch_id:branch,payment_field:'Cash',enabled:true});
        await db.collection('payment_method').insertOne({license,branch_id:branch,payment_field:'Card',enabled:true});
        if(process.argv.includes('--upi') || process.argv.includes('--large-split')){
            await db.collection('branches').updateOne({_id:branch},{$set:{country:'IN'}});
            await db.collection('payment_method').insertOne({license,branch_id:branch,payment_field:'UPI',enabled:true});
        }
        const stock=200, category=new ObjectId();
        await db.collection('categories').insertOne({ _id:category, license, category_name:'Food', name:'Food', status:'active' });
        const menu=[['Croissant',40],['Cinnamon Roll',60],['Sourdough',85],['Danish Pastry',70]];
        const withPhoto=menu.length;
        if(process.argv.includes('--find-return'))menu.push(['Espresso',45],['Tea',40],['Latte',90],
            ['Mango shake',75],['Lemon tart',60],['Apple juice',70],['Guava juice',80],['Orange juice',65]);
        if(process.argv.includes('--dining-entry'))menu.push(['Espresso',45],['Flat white',75],['Green tea',40],
            ['Iced latte',90],['Orange juice',65],['Toast',40],['Water',20],['抹茶',75]);
        for (const [index,[name, price]] of menu.entries()) {
            await db.collection('items').insertOne({ license, branch_id:branch, category_id:category,
                category_name:'Food', branch_access:[{branch_id:branch}], name, itemid:name.slice(0,3), item_name:name, selling_price:price,
                price, unit:'Pc', available_quantity:stock, quantity:stock, track_inventory:true, tax:0,
                ...(process.argv.includes('--find-return') && name==='Orange juice' &&
                    {barcode_id:'009511',barcodes:['009511','001258','0012390814259']}),
                ...(process.argv.includes('--find-return') && name==='Apple juice' && {barcode_id:'0012589'}),
                ...(process.argv.includes('--basket-fields') && index===0 && {barcodes:['8123000001199']}),
                tax_type:'exclusive', item_status:'regular', demo_pack:'training', status:'active',
                image:index>=withPhoto?'item.svg':'/static/images/demo/bakery-' + name.toLowerCase().replaceAll(' ', '-') + '.webp' });
        }

        // The sale grid must not offer disabled or cross-scope records.
        for(const hidden of [{item_status:'instant'},{item_status:'inactive'},{item_status:'draft'},
            {del_status:1},{available_for_sale:false},{license:new ObjectId()},
            {branch_access:[{branch_id:new ObjectId()}]}]){
            await db.collection('items').insertOne({license,branch_access:[{branch_id:branch}],
                name:'Unavailable',selling_price:25,item_status:'regular',...hidden});
        }
        const app=api('./app');
        if(process.argv.includes('--basket-fields')){
            packages=require('./basket-packages.cjs')();
            const result=await api('./src/services/extension-package-loader').initializeInstalledExtensions({
                root:packages.root,publicKey:packages.publicKey
            });
            release=result.release;
            const assert=require('node:assert/strict');
            assert.deepEqual(result.failures,[]);
            assert.deepEqual(result.loaded.sort(),packages.rows.map(row=>row.extensionId));
            const rows=packages.rows.map(row=>({...row,license,branch_id:branch,enabled:true}));
            await db.collection('extension_installations').insertMany([
                ...rows,{...rows[0],branch_id:new ObjectId()},{...rows[1],license:new ObjectId()}
            ]);
        }
        server=app.listen(0,'127.0.0.1');
        await require('node:events').once(server,'listening');
        return {db,password,close,server,origin:'http://127.0.0.1:'+server.address().port};
    }catch(error){await close();throw error;}
};

// Only the isolated in-process shop is affected. Keep the fault active
// through the response, including when the UI resolves on request dispatch.
exports.withDrawerConflict = async function (submit) {
    const drawer = api('./src/services/invoice-register');
    const publish = drawer.publish;
    try {
        drawer.publish = async () => {
            throw Object.assign(new Error('Synthetic drawer conflict'), {statusCode:409});
        };
        return await submit();
    } finally {
        drawer.publish = publish;
    }
};
