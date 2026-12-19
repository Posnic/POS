const assert = require('node:assert/strict');

exports.seed = async (db,mode)=>{
    await require('./barcode.cjs').seed(db,10);
    await db.collection('branches').updateOne({},{$set:{staff_shifts_enable:mode!=='--tip-parent-off-classic',staff_tips_enable:mode!=='--tip-off-classic'}});
};

exports.exercise = async ({page,db,tipCase,key,capture,writes,errors})=>{
    const collect=tipCase.includes('collect');
    console.log('Workforce settings',await page.evaluate(()=>['staff_shifts_enable','staff_tips_enable'].map(name=>window.PosnicPro.shiftWidget._setting(name,null))));
    await page.focus('#sales_new_item_name');
    await page.keyboard.type('5011397027414',{delay:65});
    await key('Enter');
    await page.waitForFunction(()=>Number(document.querySelector('#sales_new_items_table .cart-qty')?.value)===1);
    if (tipCase.includes('off')) {
        assert.equal(await page.$eval('#sale_tip_input',el=>el.offsetWidth),0);
        await capture('hidden');
        assert.equal(writes(),0);
        console.log('PASS',tipCase);
        return;
    }
    await page.waitForSelector('#sale_tip_input',{visible:true});
    assert.equal(await page.$eval('#sale_tip_in_total',el=>el.checked),false);
    await page.type('#sale_tip_input','5');
    await key('Tab');
    const toggle='label[for="sale_tip_in_total"]';
    await page.click(toggle);
    assert.equal(await page.$eval('#sales_new_grand_total',el=>Number(el.innerText)),45);
    await page.click(toggle);
    assert.equal(await page.$eval('#sales_new_grand_total',el=>Number(el.innerText)),40);
    if (collect) await page.click(toggle);
    assert.equal(await page.$eval('#sale_tip_in_total',el=>el.checked),collect);
    await capture('cart');
    const total=await page.$eval('#sales_new_grand_total',el=>el.innerText);
    await key('F9');
    await page.waitForFunction(()=>document.querySelector('#save_btn:enabled')?.offsetWidth && !window.jQuery(':animated').length && !document.body.innerText.includes('Loading print preview'));
    await page.waitForFunction(()=>document.querySelector('.tender-receipt-frame')?.contentDocument?.body?.innerText.includes('Croissant'));
    await capture('payment');
    const preview=await page.$eval('.tender-receipt-frame',frame=>frame.contentDocument.body.innerText);
    assert.equal((preview.match(/\bTip\b/g)||[]).length,collect?1:0);
    assert.ok(preview.includes(collect?'45.00':'40.00'));
    const cash=await page.$eval('#tendered_amount',el=>el.value);
    const tender=await page.$eval('#tendered_amount',el=>({
        labelled:el.labels.length>0,visible:el.clientWidth>0 && el.scrollWidth<=el.clientWidth,
        width:el.clientWidth,content:el.scrollWidth
    }));
    console.log('Tender field',tender);
    assert.ok(tender.labelled && tender.visible);
    console.log('Tip preview',JSON.stringify({total,cash,collect}));
    assert.equal(writes(),0);
    const reply=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales' && r.request().method()==='POST');
    await page.click('#save_btn');
    const response=await reply;
    console.log('Sale status',response.status());
    assert.equal(response.status(),200);
    await page.waitForSelector('.sale-done-primary',{visible:true});
    await capture('ready');
    const sales=await db.collection('sales').find().toArray();
    assert.equal(sales.length,1);
    const [sale]=sales;
    console.log('Tip saved',JSON.stringify({tip:sale.tip_amount,collect:sale.tip_in_total,status:sale.payment_status,
        total:sale.sales_total,paid:sale.partial_balance,pending:sale.payment_pending,tender:sale.multi_payment}));
    assert.equal(writes(),1);
    assert.equal(sale.tip_amount,5);
    assert.equal(sale.tip_in_total,collect);
    assert.equal(sale.sales_total,40);
    await checkReceipts(page,String(sale._id),collect);
    assert.equal(writes(),1);
    assert.equal(sale.partial_balance,40);
    assert.deepEqual(require('../../../api/src/helpers/sale-payment-summary').rows(sale),[{method:'Cash',amount:collect?45:40}]);
    assert.ok(sale.user_id);
    assert.equal(String(sale.branch_id),String((await db.collection('branches').findOne({}))._id));
    const ShiftRepository=require('../../../api/src/repositories/shift.repository');
    const {ObjectId}=require('../../../api/node_modules/mongodb');
    const scope={license:sale.license,branch_id:sale.branch_id,user_id:sale.user_id};
    await db.collection('shifts').insertOne({...scope,clock_in:sale.created_date,tips_declared:2});
    const report=branchId=>new ShiftRepository({licenseId:sale.license,branchId,getCollection:name=>db.collection(name)})
        .getShiftReport({user_id:String(sale.user_id),from:sale.created_date,to:sale.created_date});
    const result=await report(sale.branch_id);
    assert.equal(result.status,true);
    console.log('Shift tips',result.data.totals);
    assert.equal(result.data.totals.sale_tips,5);
    assert.equal(result.data.rows[0].tips_total,7);
    assert.equal((await report(new ObjectId())).data.totals.sale_tips,0);
    // Keep historical records in their own fixture collection so only one
    // real checkout is present in the sales ledger.
    const legacy={...scope,created_date:sale.created_date,user_id:String(sale.user_id),tip_amount:3};
    await db.collection('fixture_legacy_tips').insertMany([legacy,
        {...legacy,user_id:String(new ObjectId()),tip_amount:9},
        {...legacy,branch_id:new ObjectId(),tip_amount:9},
        {...legacy,license:new ObjectId(),tip_amount:9}]);
    const oldReport=await new ShiftRepository({licenseId:sale.license,branchId:sale.branch_id,
        getCollection:name=>db.collection(name==='sales'?'fixture_legacy_tips':name)})
        .getShiftReport({user_id:String(sale.user_id)});
    assert.equal(oldReport.data.totals.sale_tips,3);
    console.log('Legacy seller filter and branch isolation passed');
    assert.equal(await page.$eval('#sale_tip_input',el=>el.value),'');
    assert.equal(await page.$eval('#sale_tip_in_total',el=>el.checked),false);
    assert.equal(sale.payment_status,'Paid');
    assert.equal(sale.payment_pending,0);
    assert.equal(Number(cash),collect?45:40);
    assert.equal(Number(total),collect?45:40);
    assert.equal(await db.collection('stocklogs').countDocuments(),1);
    assert.equal((await db.collection('items').findOne({name:'Croissant'})).available_quantity,9);
    assert.deepEqual(errors,[]);
    console.log('PASS',tipCase);
};

async function checkReceipts(page,id,collect) {
    const jobs=await page.evaluate(async id=>{
        const app=window.PosnicPro;
        const sale=await new Promise((resolve,reject)=>app.get('sales/'+id,response=>{
            if (response?.type==='success') resolve(response.data);
            else reject(new Error('Could not reload saved receipt'));
        },reject));
        const jobs=[];
        const oldHost=window.electronAPI;
        const oldSettings=app.printSettings;
        const formats=['58','80','a4'];
        try {
            window.electronAPI={printer:{print:async (doc,opts)=>{
                const body=new DOMParser().parseFromString(doc,'text/html').body;
                const lines=Array.from(body.querySelectorAll('.rd-total-row'),row=>row.textContent);
                jobs.push({paper:opts.pageSize,total:opts.receiptLog.total,lines});
                return {success:true};
            }}};
            app.printSettings={ready:async()=>{},get:()=>formats.map(pageSize=>({name:'Test',pageSize,copies:1}))};
            for (let i=0;i<2;i++) {
                await app.receiptDesigner.printSale(sale,'standard',false,{preserveWorkspace:true});
            }
        } finally {
            app.printSettings=oldSettings;
            if (oldHost) window.electronAPI=oldHost;
            else delete window.electronAPI;
        }
        return jobs;
    },id);
    console.log('Saved reprints',JSON.stringify(jobs));
    assert.deepEqual(jobs.map(job=>job.paper),['58mm','80mm','a4','58mm','80mm','a4']);
    for (const job of jobs) {
        assert.equal(Number(job.total),collect?45:40);
        assert.deepEqual(job.lines.filter(line=>line.includes('Tip')),collect?['Tip 5.00']:[]);
        assert.deepEqual(job.lines.filter(line=>/^total\b/i.test(line.trim())).map(line=>line.toUpperCase()),
            [collect?'TOTAL 45.00':'TOTAL 40.00']);
        assert.deepEqual(job.lines.filter(line=>line.includes('Cash')),[collect?'Cash 45.00':'Cash 40.00']);
    }
}
