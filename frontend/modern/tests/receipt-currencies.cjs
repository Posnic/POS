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
        discount: code === 'EUR' ? 3 : 0,
        customer_name:'Walk-in', customer_phone:'', sales_total:total, items_total:total, items_subtotal:total+(code === 'EUR' ? 3 : 0), number_of_items:1,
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
    if (process.argv.includes('--sale-details')) await inspectDetails(page, capture);
    assert.deepEqual(await snapshot(),before);
    if (process.argv.includes('--return-history')) await inspectReturnHistory(page, {db, capture});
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

async function inspectDetails(page, capture) {
    await page.evaluate(() => document.querySelector('#sale-summary-tab-line').closest('ul').querySelector('a').click());
    for (const [code, expected] of [['KWD','2.125'], ['JPY','500'], ['EUR','21.00']]) {
        await page.waitForSelector('#view_salereport a[href*="salereport/"]', {visible:true});
        const href = await page.evaluate(code => Array.from(document.querySelectorAll('#view_salereport a'))
            .find(link => link.textContent === 'QA-' + code)?.getAttribute('href'), code);
        assert.ok(href);
        const receipt = page.waitForResponse(response =>
            new URL(response.url()).pathname === '/sales/' + href.split('/').pop());
        const selector = '#view_salereport a[href="' + href + '"]';
        if (code === 'KWD') {
            await page.click(selector);
        } else {
            await page.focus(selector);
            await page.keyboard.press('Enter');
        }
        await page.waitForFunction(code => document.querySelector('#sales_view.show #sale_view_sales_id')?.textContent === 'QA-' + code, {}, code);
        await page.waitForFunction(() => document.activeElement.closest('#sales_view'));
        const {data} = await (await receipt).json();
        const documents = await page.evaluate(data => {
            const designer = PosnicPro.receiptDesigner;
            if (!data.receipt_designs) data.receipt_designs = designer.defaults(data);
            return ['58','80','a4'].map(format => {
                const template = document.createElement('template');
                template.innerHTML = designer.render(data, format, false);
                template.content.querySelectorAll('style').forEach(el => el.remove());
                return Array.from(template.content.querySelectorAll('.rd-total-row'), row =>
                    Array.from(row.children, el => el.textContent.trim()).join(' '));
            });
        }, data);
        for (const totals of documents) {
            assert.ok(totals.includes('Cash ' + code + ' ' + expected), JSON.stringify(totals));
            assert.ok(totals.includes('Total ' + code + ' ' + expected), JSON.stringify(totals));
        }
        console.log('STATE 58, 80 and A4 receipt totals and cash',code,expected);
        if (code === 'KWD') {
            const labels = await page.evaluate(async data => {
                const designer = PosnicPro.receiptDesigner;
                data.receipt_barcode = true;
                data.receipt_designs = designer.defaults(data);
                const bounds = [];
                for (const id of ['QA-KWD','QA-RECEIPT-2026-123456789']) {
                    const template = document.createElement('template');
                    template.innerHTML = designer.render({...data, sales_id:id},'58',false);
                    const img = new Image();
                    img.src = template.content.querySelector('.rd-block-barcode img').src;
                    await img.decode();
                    const canvas = document.createElement('canvas');
                    canvas.width = img.naturalWidth;
                    canvas.height = img.naturalHeight;
                    const ctx = canvas.getContext('2d');
                    ctx.drawImage(img,0,0);
                    const pixels = ctx.getImageData(0,10,canvas.width,1).data;
                    const bars = [];
                    for (let x=0;x<canvas.width;x++) if (pixels[x*4+3] && pixels[x*4]<100) bars.push(x);
                    bounds.push([canvas.width,bars[0],canvas.width-1-bars.at(-1)]);
                }
                return bounds;
            }, data);
            console.log('STATE barcode widths and quiet zones',JSON.stringify(labels));
            assert.ok(labels[0][0]<300 && labels[1][0]>300);
            for (const [,left,right] of labels) assert.ok(left>=20 && left===right);
        }
        for (const width of [1366,390,320]) {
            await page.setViewport({width,height:768});
            const view = await page.evaluate(async () => {
                await document.fonts.ready;
                const modal = document.querySelector('#sales_view');
                const total = modal.querySelector('#total_amount_view');
                const line = modal.querySelector('#viewsale_edit_print_view tbody td:last-child');
                const table = line.closest('.table-responsive');
                const read = el => el.innerText.trim().replace(/\s+/g, ' ');
                return {
                    title:modal.getAttribute('aria-labelledby'),
                    total:read(total.parentElement),
                    line:read(line),
                    paid:read(modal.querySelector('#sale_view_payment_mode')),
                    overflow:table.scrollWidth-table.clientWidth,
                    bounds:[line.getBoundingClientRect().left,line.getBoundingClientRect().right]
                };
            });
            console.log('STATE sale detail', width, JSON.stringify(view));
            if (code === 'KWD') await capture('sale-detail-' + width);
            assert.equal(view.title, 'salestitleText');
            assert.equal(view.total, code + ' ' + expected);
            assert.equal(view.line, view.total);
            assert.ok(view.paid.includes(view.total));
            assert.ok(view.overflow <= 1 && view.bounds[0] >= 0 && view.bounds[1] <= width + 1);
        }
        await page.keyboard.press('Escape');
        await page.waitForFunction(href => location.hash === '#/salereport' &&
            !document.querySelector('.modal-backdrop') && document.activeElement.getAttribute('href') === href,
            {timeout:10000}, href);
        console.log('STATE focus restored', code);
        await page.setViewport({width:1366,height:768});
    }
}

async function inspectReturnHistory(page, {db, capture}) {
 const assert=require('node:assert/strict');

 const sales=db.collection('sales');
 for(const [code,price,digits] of [['KWD',2.125,3],['JPY',500,0]]){
    const sale=await sales.findOne({sales_id:'QA-'+code});
    const item={...sale.items[0],tax:0,tax_type:'exclusive',item_discount:0,item_discount_percentage:0};
    const event={returnArray:{returnId:'R-'+code,returnDate:new Date(),returnValue:[item],extraDiscount:0,roundOff:0,itemsTotalAmount:price}};
    await sales.updateOne({_id:sale._id},{$set:{items_return:[event],sale_process:'PartialReturn',items:[{...item,item_quantity:2,total_amount:price*2}],sales_total:price*2,items_total:price*2,items_subtotal:price*2}});
    const before=await sales.findOne({_id:sale._id});
    await page.evaluate(id=>{location.hash='#/sales/'+id+'/return'},String(sale._id));
    const summary = '#sale_return_view_list summary';
    await page.waitForFunction(code=>document.querySelector('#sale_return_view_list summary')?.innerText.includes('R-'+code),{timeout:15000},code);
    assert.ok(await page.$eval(summary,el=>el.querySelector('.lang_already_returned')?.textContent.trim()===
        PosnicPro.i18n.t('lang_already_returned','Already Returned')));
    await page.focus(summary);
    await page.keyboard.press('Enter');
    await page.waitForSelector('#table_return_item_length',{visible:true});
    const history=await page.$eval('#table_return_item_length',e=>e.innerText.replace(/\s+/g,' '));
    await page.$eval('#table_return_item_length', el => el.scrollIntoView({block:'center'}));
    await capture('prior-return-'+code);
    await page.focus(summary);
    await page.keyboard.press('Space');
    await page.waitForFunction(() => document.querySelector('#sale_return_view_list details')?.open === false, {timeout:5000});
    const originalPrice = await page.$eval('td[name="addSalesLineItemPrice"]', el => el.firstChild.textContent.trim());
    assert.equal(originalPrice, price.toFixed(digits));
    const choose = '#table_return_page button[data-t-aria-label="lang_decrease_quantity"]';
    const pending = '#sales_return_items_table';
    const lineTotal = pending + ' [id^="returnSalesLineTotal_"]';
    const amount = async selector => page.$eval(selector, el => el.textContent.trim());
    for (let attempt = 0; attempt < 2; attempt++) {
        await page.$eval(choose,el=>el.scrollIntoView({block:'center'}));
        if (attempt) {
            await page.focus(choose);
            await page.keyboard.press('Enter');
        } else {
            await page.click(choose);
        }
        await page.waitForSelector(lineTotal, {visible:true,timeout:5000});
        await page.$eval('#refund_grand_total',el=>el.scrollIntoView({block:'center'}));
        await capture('pending-'+code);
        if (!attempt) {
            for (const width of [1366,390,320]) {
                await page.setViewport({width,height:768});
                await page.$eval(summary,el=>window.scrollBy(0,el.getBoundingClientRect().top-250));
                await new Promise(resolve=>setTimeout(resolve,300));
                await capture('summary-'+code+'-'+width);
                const controls = await refundControls(page);
                if (code==='KWD' && width===320) await checkRefundPalettes(page,capture);
                console.log('STATE refund controls',width,JSON.stringify(controls));
                assert.ok(controls.some(b=>b.control==='return_button'));
                assert.ok(controls.some(b=>b.control==='lang_move_back_to_sale'));
                assert.ok(controls.every(b=>b.size>=44 && b.contrast>=4.5 && (!b.disabled || b.border==='dashed')));
                const ok = await page.evaluate(() => {
                    const row = document.querySelector('#table_return_page tr[id^="touch_row_"]');
                    const cells = [...row.cells].slice(0,8).map(c=>c.getBoundingClientRect()).filter(r=>r.width&&r.height);
                    const field = row.querySelector('input.cart-qty');
                    if (!field || field.scrollWidth > field.clientWidth + 1) return false;
                    const buttons = [...row.querySelectorAll('button.button_qty_check')].map(b=>b.getBoundingClientRect());
                    if (buttons.length !== 2 || buttons.some(r=>r.width<44 || r.height<44 || r.right>cells[1].right+1 || r.left<cells[1].left-1)) return false;
                    return cells.every((r,i)=> r.left>=-1 && r.right<=innerWidth+1 &&
                        cells.slice(i+1).every(t=>r.right<=t.left+1||r.left>=t.right-1||r.bottom<=t.top+1||r.top>=t.bottom-1));
                });
                assert.ok(ok, 'Sold item cells overlap or extend beyond '+width);
            }
            await page.setViewport({width:1366,height:768});
        }
        for (const selector of [lineTotal, '#refund_subtotal', '#refund_grand_total']) {
            assert.equal(await amount(selector),price.toFixed(digits),code+' '+selector);
        }
        assert.equal(await page.$eval('#refund_grand_total',el=>el.parentElement.querySelector('.display-currency').textContent),code);
        const cancel = pending+' button[onclick*="removeReturnLineRowItems"]';
        await page.$eval(cancel,el=>el.scrollIntoView({block:'center'}));
        if (attempt) {
            await page.focus(cancel);
            await page.keyboard.press('Space');
        } else {
            await page.click(cancel);
        }
        await page.waitForSelector(lineTotal, {hidden:true,timeout:5000});
        assert.equal(await amount('#refund_grand_total'),(0).toFixed(digits));
    }
    console.log('STATE prior return and two refund preview/cancel cycles',code,price.toFixed(digits));
    if(code==='KWD') await checkRefundFocus(page,capture);
    // Return All is a preview. Verify the two remaining units, then undo.
    await page.focus('#return_button');
    await page.keyboard.press('Enter');
    await page.waitForSelector(lineTotal,{visible:true,timeout:5000});
    const expectedAll = new Intl.NumberFormat('en-US',{
        minimumFractionDigits:digits,maximumFractionDigits:digits
    }).format(2*price);
    assert.equal(await amount('#refund_grand_total'),expectedAll);
    assert.ok(await page.$eval('#return_button',el=>el.disabled &&
        getComputedStyle(el).borderTopStyle==='dashed'));
    if(code==='KWD'){
        for(const width of [1366,390,320]){
            const info=await inspectReturnAction(page,capture,width);
            assert.equal(info.focus,'check_button');
            assert.ok(info.names.every(name=>name?.trim()) && new Set(info.names).size===2);
            assert.ok(info.clear>=4 && info.amountClear>=0 && info.height>=44 && parseFloat(info.outline)>=2);
            assert.ok(info.hit && info.readable);
            assert.equal(info.amount,expectedAll);
        }
        await page.setViewport({width:1366,height:768});
    }
    const undo = pending+' button[data-t-aria-label="lang_move_back_to_sale"]';
    await page.focus(undo);
    await page.keyboard.press('Space');
    await page.waitForSelector(lineTotal,{hidden:true,timeout:5000});
    assert.equal(await amount('#refund_grand_total'),(0).toFixed(digits));
    assert.ok(await page.$eval('#return_button',el=>!el.disabled &&
        getComputedStyle(el).borderTopStyle==='solid'));
    console.log('STATE Return All preview and undo',code,(2*price).toFixed(digits));
    assert.deepEqual(await sales.findOne({_id:sale._id}),before);
    assert.equal(history.split(code+' '+price.toFixed(digits)).length-1,4);
    assert.ok(!history.includes('JPY 500.00'));
 }
}

async function refundControls(page,state) {
    return page.evaluate(async state=>{
        if(state){
            PosnicPro.themeManager.applyTheme(state);
            await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
            const buttons=document.querySelectorAll('#edit_style_button .btn, #paymentdisplay #return_button, #table_return_page button, #table_sale_page button');
            await Promise.allSettled([...buttons].flatMap(b=>b.getAnimations({subtree:true}))
                .filter(a=>a instanceof CSSTransition).map(a=>a.finished));
        }
        const luminance = value => value.match(/[0-9.]+/g).slice(0,3).reduce((sum,n,i)=>{
            const v=Number(n)/255;
            return sum+[.2126,.7152,.0722][i]*(v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
        },0);
        const field=document.querySelector('#sales_coupon_code');
        const hint=getComputedStyle(field,'::placeholder');
        const fill=getComputedStyle(field.closest('.sales-coupon-box')).backgroundColor;
        const background=luminance(fill);
        const couponContrast=Math.min(...[getComputedStyle(field).color,hint.color].map(color=>{
            const text=luminance(color);
            return (Math.max(text,background)+.05)/(Math.min(text,background)+.05);
        }));
        if(!field.offsetWidth || !field.placeholder || Number(hint.opacity)!==1 || couponContrast<4.5)
            throw Error('Coupon contrast '+couponContrast+' on '+fill+' for '+state?.preset);
        return [...document.querySelectorAll('#edit_style_button .btn, #return_button, #table_sale_page td > button[data-t-aria-label], #table_return_page td > button[data-t-aria-label]')]
            .filter(b=>b.getClientRects().length).map(b=>{
                const style=getComputedStyle(b);
                const rect=b.getBoundingClientRect();
                const ink=luminance(getComputedStyle(b.querySelector('i,lang') || b).color);
                const paper=luminance(style.backgroundColor);
                return {paper:style.backgroundColor,control:b.id || b.getAttribute('data-t-aria-label'),disabled:b.disabled,
                    contrast:(Math.max(ink,paper)+.05)/(Math.min(ink,paper)+.05),
                    size:Math.min(rect.width,rect.height),border:style.borderTopStyle};
            });
    },state);
}

async function checkRefundPalettes(page,capture) {
    const original=await page.evaluate(()=>PosnicPro.themeManager.getCurrentSettings());
    const presets=await page.evaluate(()=>Object.keys(PosnicPro.themeManager.presets));
    assert.ok(presets.length);
    const custom={preset:'custom',overrides:{cardBg:'#fff9ed',textPrimary:'#22352b',primaryColor:'#285843'}};
    const ratios={};
    try {
        for(const state of [...presets.map(preset=>({preset,overrides:{}})),custom]){
            const result=await refundControls(page,state);
            assert.ok(result.length>=3);
            ratios[state.preset]=Math.min(...result.map(b=>b.contrast));
            assert.ok(ratios[state.preset]>=4.5,JSON.stringify({state,result}));
            if(state===custom) assert.ok(result.every(b=>b.paper===(b.control==='check_button'?'rgb(34, 53, 43)':'rgb(255, 249, 237)')));
            if(state===custom || state.preset==='dark') await capture('refund-'+state.preset);
        }
        console.log('STATE refund palettes',JSON.stringify(ratios));
    } finally {
        await page.evaluate(state=>PosnicPro.themeManager.applyTheme(state),original);
    }
}

async function checkRefundFocus(page,capture) {
    await page.setViewport({width:320,height:768});
    const input='#sales_coupon_code';
    await page.focus(input);
    await page.keyboard.type('QA42');
    assert.ok(await page.$eval(input,el=>el.value==='QA42' &&
        parseFloat(getComputedStyle(el.closest('.sales-coupon-box')).outlineWidth)>=2));
    for(let i=0;i<4;i++) await page.keyboard.press('Backspace');
    assert.equal(await page.$eval(input,el=>el.value),'');
    const selector='#return_button';
    await page.$eval(selector,el=>el.scrollIntoView({block:'center'}));
    await page.focus(selector);
    await page.keyboard.down('Shift');
    await page.keyboard.press('Tab');
    await page.keyboard.up('Shift');
    const start=await page.$eval(selector,el=>{
        const bar=document.querySelector('#posnic_demo_bar');
        const edge=bar?.getBoundingClientRect().top ?? innerHeight;
        window.scrollBy(0,el.getBoundingClientRect().top-edge+8);
        return {previous:document.activeElement!==el,bar:innerHeight-edge};
    });
    assert.ok(start.previous);
    await page.keyboard.press('Tab');
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    const state=await page.$eval(selector,el=>{
        const r=el.getBoundingClientRect();
        const edge=document.querySelector('#posnic_demo_bar')?.getBoundingClientRect().top ?? innerHeight;
        return {focused:el===document.activeElement, clearance:edge-r.bottom,
            hit:el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))};
    });
    console.log('STATE narrow Return All',JSON.stringify({...start,...state}));
    await capture('refund-focus-320');
    assert.ok(state.focused && state.hit && state.clearance>=4);
    await page.setViewport({width:1366,height:768});
}

async function inspectReturnAction(page,capture,width){
    await page.setViewport({width,height:768});
    await page.focus('#closeSaleButton');
    await page.$eval('#check_button',el=>{
        const edge=document.querySelector('#posnic_demo_bar')?.getBoundingClientRect().top ?? innerHeight;
        window.scrollBy(0,el.getBoundingClientRect().top-edge+8);
    });
    await page.keyboard.press('Tab');
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    const info=await page.evaluate(()=>{
        const bar=document.querySelector('#posnic_demo_bar')?.getBoundingClientRect().top ?? innerHeight;
        const button=document.querySelector('#check_button');
        const r=button.getBoundingClientRect();
        const total=document.querySelector('#refund_grand_total');
        const t=total.getBoundingClientRect();
        const hit=(el,rect)=>el.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2));
        const names=['saveQuoteButton','saveInvoiceButton'].map(id=>document.getElementById(id).getAttribute('aria-label'));
        return {focus:document.activeElement.id,names,clear:bar-r.bottom,amountClear:bar-t.bottom,
            hit:hit(button,r),readable:hit(total,t),outline:getComputedStyle(button).outlineWidth,
            height:r.height,amount:total.textContent.trim()};
    });
    console.log('STATE return action',width,JSON.stringify(info));
    await capture('return-action-'+width);
    return info;
}
