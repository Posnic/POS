'use strict';
const assert = require('node:assert/strict');

// Only run on the disposable shop created by sandbox.cjs.
module.exports = async function receiptCurrencies(page, {origin, db}) {
    assert.ok(['127.0.0.1', 'localhost'].includes(new URL(origin).hostname));
    assert.equal(new URL(page.url()).origin, origin);
    const branch = await db.collection('branches').findOne({branch_name:'Test Bakery'});
    const user = await db.collection('users').findOne({username:'bakery'});
    assert.ok(branch && user);
    const sales = db.collection('sales');
    assert.equal(await sales.countDocuments(), 0);
    const amounts = [['EUR',2,21],['JPY',0,500],['KWD',3,2.125]];
    const now = Date.now();
    await sales.insertMany(amounts.map(([code,digits,total], i) => ({
        license:branch.license, branch_id:branch._id, user_id:user._id, user_name:'Till',
        date:new Date(now-i), updated_date:new Date(now-i), created_date:new Date(now-i),
        sale_process:'Add', payment_status:'Paid', payment_mode:'Cash',
        sales_id:'QA-'+code, currencyCode:code, currencyDigits:digits,
        customer_name:'Walk-in', customer_phone:'', sales_total:total, items_total:total, number_of_items:1,
        items:[{item_name:'Tea', item_status:'instant', item_quantity:1, item_price:total, total_amount:total}]
    })));
    const snapshot = () => sales.find({}).sort({_id:1}).toArray();
    const before = await snapshot();
    if (user.usertype === 'cashier') {
        const statuses = await page.evaluate(async branch => {
            const date = new Date().toISOString().slice(0,10);
            const query = new URLSearchParams({branch, starting_date:date, ending_date:date, page:1, limit:5});
            return Promise.all(['salesReports','instantSalesReports','salesSummaryReports'].map(async route => {
                const result = await fetch('/sales/'+route+'?'+query);
                return result.status;
            }));
        }, String(branch._id));
        assert.deepEqual(statuses,[403,403,403]);
        console.log('STATE restricted cashier denied all three reports');
        assert.deepEqual(await snapshot(),before);
        return;
    }
    const capture = async name => {
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/'+name+'.png'});
    };
    const check = async (route, open, selector, name) => {
        const response = page.waitForResponse(r => new URL(r.url()).pathname === '/sales/'+route);
        await open();
        const result = await response;
        assert.equal(result.status(), 200);
        const {data} = await result.json();
        assert.equal(data.total, 3);
        assert.deepEqual(data.list.map(r=>r.currencyCode).sort(), ['EUR','JPY','KWD']);
        await page.waitForSelector(selector,{visible:true});
        const values = await page.$$eval(selector, cells => cells.map(el=>el.textContent.trim().replace(/\s+/g,' ')).sort());
        await capture(name);
        assert.deepEqual(values,['EUR 21.00','JPY 500','KWD 2.125']);
        console.log('STATE',name,values);
    };
    await check('salesReports',()=>page.evaluate(()=>{location.hash='#/salereport';}),
        '#view_salereport > tbody > tr:not(.explode) > td:last-child','currencies');
    await check('instantSalesReports',()=>page.click('#instant-tab-line'),
        '#view_instantreport > tbody > tr > td:last-child','quick-currencies');
    const dates = await page.evaluate(()=>[
        document.querySelector('#view_salereport .export-date').textContent,
        document.querySelector('#view_instantreport tbody tr td:nth-child(3)').textContent
    ]);
    assert.equal(dates[0], dates[1]);
    const summary = page.waitForResponse(r => new URL(r.url()).pathname === '/sales/salesSummaryReports');
    await page.click('#sale-summary-tab-line');
    assert.equal((await summary).status(), 200);
    await page.waitForSelector('#sale_summary_incltaxval bdi', {visible:true});
    const expected = ['EUR 21.00','JPY 500','KWD 2.125'];
    const visible = await page.$$eval('#sale_summary_incltaxval bdi', nodes => nodes.map(n => n.textContent));
    assert.deepEqual(visible,expected);
    const exported = await page.$$eval('#sales-summary-export tbody td:last-child', nodes => nodes.map(n => n.textContent));
    assert.deepEqual(exported.slice(0,3),expected);
    assert.ok(!exported.some(v=>v.includes('523.13')));
    await capture('summary-currencies');
    console.log('STATE summary and export',visible);
    assert.deepEqual(await snapshot(),before);
};
