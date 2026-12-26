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
        sales_id:'QA-'+code, currencyCode:code,
        ...(code==='EUR'?{currencyDigits:digits,currency_digits:4}:{currency_digits:digits}),
        discount: code === 'EUR' ? 3 : 0,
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
    const amountsFor = selector => page.$$eval(selector + ' bdi', nodes => nodes.map(n => n.textContent));
    assert.deepEqual(await amountsFor('#sale_summary_discounts'), ['EUR 3.00','JPY 0','KWD 0.000']);
    assert.deepEqual(await amountsFor('#sale_summary_netsale'),expected);
    assert.deepEqual(await amountsFor('#sale_summary_profit'),expected);
    const exported = await page.$$eval('#sales-summary-export tbody td:last-child', nodes => nodes.map(n => n.textContent));
    assert.deepEqual(exported.slice(0,3),expected);
    assert.deepEqual(exported.slice(6,9),expected);
    assert.ok(exported.includes('EUR 3.00'));
    assert.ok(!exported.includes('EUR 18.00'));
    assert.ok(!exported.some(v=>v.includes('523.13')));
    await capture('summary-currencies');
    console.log('STATE summary and export',visible);
    if (process.argv.includes('--summary-layout')) await inspectSummary(page, capture);
    assert.deepEqual(await snapshot(),before);
};

// Stress only the disposable browser fixture after verifying the actual receipt data.
async function inspectSummary(page, capture) {
    for (const width of [1366,1024,390,320]) {
        await page.setViewport({width,height:768});
        const result = await page.evaluate(async width=>{
            await document.fonts.ready;
            const pane = document.querySelector('#sale-summary-line');
            const lines = Array.from(pane.querySelectorAll('.avatar-group bdi:first-child')).filter(el=>el.offsetWidth);
            const tops = lines.map(el=>Math.round(el.getBoundingClientRect().top));
            const overflow = [...pane.querySelectorAll('.card.bg-primary-rgba, .avatar-group h5')].filter(el=>el.scrollWidth>el.clientWidth+1).length;
            const root = document.querySelector('#salereport_new');
            const title = root.querySelector('.row_filter .page-title').getBoundingClientRect();
            const period = root.querySelector('.report-period').getBoundingClientRect();
            const overlap = title.bottom > period.top && title.top < period.bottom &&
                title.left < period.right && title.right > period.left;
            const tabs = [...root.querySelectorAll('#defaultTabLine .nav-link')];
            const inView = tabs.length===3 && tabs.every(el=>{
                const rect=el.getBoundingClientRect();
                const label=el.querySelector('lang');
                const readable = !label || label.getBoundingClientRect().height <= parseFloat(getComputedStyle(el).lineHeight)*2+1;
                return readable && rect.width>0 && rect.left>=0 && rect.right<=width+1 && el.scrollWidth<=el.clientWidth+1;
            });
            const tabRows = new Set(tabs.map(el=>Math.round(el.getBoundingClientRect().top))).size;
            const launcher = document.querySelector('#ai-assist-launch:not([hidden])');
            const clear = !launcher || !launcher.offsetWidth || [...pane.querySelectorAll('.avatar-group bdi')].every(el=>
                el.getBoundingClientRect().right <= launcher.getBoundingClientRect().left);
            const height = pane.querySelector('.card.bg-primary-rgba').getBoundingClientRect().height;
            return {width, tops, overflow, tabRows, clear, height, scroll:pane.scrollWidth-pane.clientWidth, overlap, inView};
        },width);
        console.log('STATE grid', JSON.stringify(result));
        await capture('aligned-'+width);
        assert.equal(result.overlap,false);
        assert.equal(result.inView,true);
        assert.equal(result.overflow,0);
        assert.ok(result.scroll<=1);
        if (width <= 390) {
            assert.equal(result.tabRows,1);
            assert.ok(result.clear, 'Floating launcher must leave the amounts visible');
            assert.ok(result.height < 140, 'A three-currency metric must fit in the compact row');
        }
        if (width === 320) {
            const tabs = '#salereport_new .report-group-tabs a.nav-link';
            // Every eligible destination must be reachable. An arbitrary minimum
            // would miss a tab silently disappearing on a narrow till.
            const navigation = await page.$$eval(tabs, links => {
                const settings = JSON.parse(PosnicPro.local.get('general_settings') || '{}');
                const expected = ['quickreport', 'salereport', 'returnreport', 'pendingreport'];
                if (settings.cash_register_enable !== false) expected.push('registerreport');
                if (PosnicPro.local.get('table_options') === 'enable') expected.push('kotreport');
                if (settings.module_channels_enable !== false) expected.push('kioskreport');
                return {expected, shown:links.map(link => link.hash.slice(2))};
            });
            console.log('STATE report routes', navigation.shown.join(','));
            assert.deepEqual(navigation.shown, navigation.expected);
            const count = navigation.shown.length;
            // Replay a late branch-settings refresh without writing to the shop.
            const refreshed = await page.evaluate(() => {
                const raw = PosnicPro.local.get('general_settings');
                const settings = JSON.parse(raw || '{}');
                const header = document.querySelector('#salereport_new .breadcrumbbar');
                const active = () => header.querySelector('.report-group-tabs a.active');
                const register = () => !!header.querySelector('a[href="#/registerreport"]');
                const apply = enabled => {
                    PosnicPro.local.set('general_settings', JSON.stringify({...settings,cash_register_enable:enabled}));
                    PosnicPro.settings.applyModuleNav();
                };
                try {
                    active().focus();
                    apply(true);
                    const added = register() && document.activeElement === active();
                    const original = active();
                    apply(true);
                    const retained = original === active();
                    apply(false);
                    return added && retained && !register() && document.activeElement === active();
                } finally {
                    PosnicPro.local.set('general_settings',raw);
                    PosnicPro.settings.applyModuleNav();
                }
            });
            assert.ok(refreshed, 'Late register settings must update navigation without losing focus');
            await page.focus(tabs);
            for (const step of [1, -1]) {
                if (step < 0) await page.keyboard.down('Shift');
                try {
                    for (let i = 1; i < count; i++) {
                        await page.keyboard.press('Tab');
                        const index = step > 0 ? i : count - 1 - i;
                        const visible = await page.$$eval(tabs, (links, index) => {
                            const link = links[index];
                            const rect = link.getBoundingClientRect();
                            const style = getComputedStyle(link);
                            return document.activeElement === link && rect.left >= -1 && rect.right <= innerWidth + 1 &&
                                style.outlineStyle === 'solid' && parseFloat(style.outlineWidth) >= 2;
                        }, index);
                        assert.ok(visible, 'Report tab ' + index + ' must be focused and fully visible');
                        if (step > 0 && i === 2) await capture('narrow-report-focus');
                    }
                } finally {
                    if (step < 0) await page.keyboard.up('Shift');
                }
            }
            console.log('STATE narrow report tabs reachable in both directions', count);
        }
        if(width===1366)assert.equal(new Set(result.tops).size,2);
    }
    await page.evaluate(()=>{
        const pane = document.querySelector('#sale-summary-line');
        pane.dir='rtl';
        pane.querySelector('.kanban-tag h5').textContent='إجمالي المبيعات بما في ذلك الضريبة';
        pane.querySelector('#sale_summary_incltaxval bdi').textContent='KWD 12,345,678,901.234';
    });
    await capture('summary-rtl');
    assert.ok(await page.evaluate(()=>{
        const pane=document.querySelector('#sale-summary-line');
        return pane.scrollWidth<=pane.clientWidth+1 && Array.from(pane.querySelectorAll('.card,.avatar-group h5'))
            .every(el=>el.scrollWidth<=el.clientWidth+1);
    }));
}
