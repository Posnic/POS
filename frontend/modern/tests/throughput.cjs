// Run each layout separately, using an identical fresh shop and local assets.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const puppeteer = require('../../../api/node_modules/puppeteer');
const [layout, platform, size, mode] = process.argv.slice(2);
assert.ok(['modern','classic'].includes(layout) && ['chrome','electron'].includes(platform) &&
    ['1024','1366'].includes(size) && (!mode || mode === 'smoke' || mode === 'register'));
const register = mode === 'register';
const modern = layout === 'modern';
const name = [platform,layout,size,mode].filter(Boolean).join('-');
const proof = file => path.join(process.env.PROOF, name + file);
assert.ok(!fs.existsSync(proof('.json')), 'Choose a fresh evidence directory');
const now = () => Math.round(performance.now());

async function run() {
    const stock = 250;
    const fixture = await require('./application.cjs').start({stock});
    const {origin, db} = fixture;
    let browser, page;
    try {
        if (register) {
            const {ObjectId} = require('../../../api/node_modules/mongodb');
            await db.collection('branches').updateOne({_id:fixture.branch},{$set:{
                cash_register_enable:true,register:[{register_id:new ObjectId(),register_name:'Bakery till'}]
            }});
        }
        browser = await puppeteer.launch(platform === 'chrome' ? {headless:true} : {
            executablePath:require('electron'), headless:false, ignoreDefaultArgs:true,
            args:[path.join(__dirname,'window.cjs'),'--remote-debugging-port=0'],waitForInitialPage:false
        });
        page = await (await browser.waitForTarget(t => t.type() === 'page')).page();
        page.setDefaultTimeout(30000);
        await page.setViewport({width:Number(size),height:768});
        const calls = [], errors = [], samples = [];
        let phase = 'login';
        page.on('pageerror',e => errors.push([phase,e.message]));
        await page.setRequestInterception(true);
        page.on('request', req => {
            const url = new URL(req.url());
            if (url.origin !== origin && !['blob:','data:'].includes(url.protocol)) return req.abort();
            if (['xhr','fetch'].includes(req.resourceType())) calls.push([phase,req.method(),url.pathname]);
            req.continue();
        });
        page.on('response', res => {
            if (res.status() >= 400) errors.push([phase,res.status(),new URL(res.url()).pathname]);
        });
        const key = k => page.keyboard.press(k);
        const visible = selector => page.waitForSelector(selector,{visible:true});
        const shot = suffix => page.screenshot({path:proof('-'+suffix+'.png')});
        await page.goto(origin+'/public/login.html');
        // Match the till preference written when Classic settings are saved.
        // A fresh profile otherwise shows Save directly and does not bind F9.
        await page.evaluate(() => localStorage.setItem('balance_view','true'));
        await visible('#username');
        await page.type('#username','bakery');
        await page.type('#password',fixture.password);
        await page.click('#login_button');
        if (register) {
            await visible('#open_register_log');
            await page.click('#opening_float',{clickCount:3});
            await page.keyboard.type('25');
            const opened = page.waitForResponse(r=>new URL(r.url()).pathname==='/registers/registerAdd');
            await page.click('#open_register_log');
            assert.equal((await opened).status(),200);
        }
        await page.waitForFunction(() => location.pathname.endsWith('dashboard.html') && localStorage.getItem('branch_id_set'));
        await page.waitForFunction(() => document.readyState === 'complete' &&
            window.jQuery?.isReady && window.jQuery.active === 0);
        phase = 'classic-open';
        const classicStart = now();
        await page.evaluate(() => { location.hash='/sales/new'; });
        await visible('#modern-checkout');
        await page.waitForFunction(() => window.jQuery.active === 0);
        if (!modern) await visible('#sales_new .change-pay-text');
        const classicOpen = now()-classicStart;
        let switchMs;
        if (modern) {
            phase = 'modern-open';
            const switchStart = now();
            await page.click('#modern-checkout');
            await visible('.search input');
            switchMs = now()-switchStart;
        }
        const phone=!modern && mode==='smoke' && process.env.POSNIC_TEST_PHONE_CART;
        if(phone){
            await page.evaluate(code=>PosnicPro.i18n.change(code),phone);
            await page.waitForFunction(()=>window.jQuery.active===0);
            await page.setViewport({width:320,height:640});
            await page.evaluate(()=>document.fonts.ready.then(()=>true));
            await shot('empty');
            await require('./phone-cart.cjs').cart(page,shot,false);
        }
        const row = modern ? '.lines > div' : '#sales_new_items_tbody tr[id^=touch_row_]';
        async function sale() {
            const start = now(), before = calls.length;
            const search = modern ? '.search input' : '#sales_new_item_name';
            if (phone) await page.$eval(search,el=>el.scrollIntoView({block:'center'}));
            await page.click(search);
            await page.waitForFunction(s => document.activeElement === document.querySelector(s),{},search);
            await page.keyboard.type('cro',{delay:140});
            const entered = now();
            await page.waitForFunction(s => document.querySelector(s).value==='cro',{},search);
            // A partial-query result can still be visible while Classic is
            // replacing the list. Only the selected suggestion accepts Enter.
            await visible(modern ? '[aria-label^="Croissant "]' : '.autocomplete-suggestion.autocomplete-selected');
            await key('Enter');
            await visible(row);
            const added = now();
            assert.match(await page.$eval(row, el => el.innerText),/Croissant/i);
            if (modern) await visible('#review:enabled');
            if (phase === 'warmup') await shot('cart');
            if(phone && phase==='warmup'){
                await require('./phone-cart.cjs').cart(page,shot,true);
                const change=async (action,qty)=>{
                    const button='#sales_new_items_table '+action+' .button_qty_check';
                    if(qty===2)await page.tap(button);
                    else {
                        await page.focus(button);
                        await key('Space');
                    }
                    await page.waitForFunction(n=>Number(document.querySelector('#sales_new_items_table .cart-qty').value)===n &&
                        Number(document.querySelector('#sales_new_grand_total').textContent)===n*40,{timeout:5000},qty);
                };
                await change('.input-group-append',2);
                await shot('double');
                await change('.input-group-prepend',1);
                console.log('PASS tap plus and keyboard minus, amount 40 to 80 to 40');
                await page.$eval('#paymentdisplay',el=>el.scrollIntoView({block:'center'}));
                await shot('totals');
            }
            if (!phone && !modern && mode === 'smoke' && phase === 'warmup') {
                const failures = [];
                for (const width of [992,1024,1152,1280,1299,1300,1366,1499,1500]) {
                    await page.setViewport({width,height:768});
                    await page.evaluate(()=>document.fonts.ready.then(()=>true));
                    const bounds = await page.evaluate(require('./checkout-bounds.cjs'));
                    fs.writeFileSync(proof('-'+width+'-bounds.json'),JSON.stringify(bounds,null,2));
                    for (const b of bounds) {
                        if (b.clipped>1 || b.overflow>1) failures.push([width,b.id||b.selector,b.clipped,b.overflow]);
                    }
                    for (const selector of ['#sales_new_item_name','#sales_new_customer_name','#pay_total_hide',
                        '#sales_new .change-pay-text','#sales_new_items_table .cart-qty']) {
                        if (!bounds.some(b=>b.selector===selector && b.bottom<=768)) failures.push([width,selector]);
                    }
                    const actions = bounds.filter(b=>b.selector.endsWith('.sale-line-act'));
                    if (actions.length!==2 || actions.some(b=>b.width<44 || b.height<44 || b.bottom>768)) {
                        failures.push([width,'edit and delete targets']);
                    }
                    await shot('width-'+width);
                }
                await page.setViewport({width:Number(size),height:768});
                assert.deepEqual(failures, [], 'Classic cart geometry '+JSON.stringify(failures));
            }
            if (phone && phase==='warmup') await page.click('#sales_new .change-pay-text');
            else await key('F9');
            await visible(modern ? '#cash[open] #confirm' : '#infobar-settings-sidebar-tender-details.sidebarview #save_btn');
            if (!modern) {
                if(phone){
                    await page.waitForFunction(()=>!document.querySelector('#infobar-settings-sidebar-tender-details').getAnimations().some(a=>a.playState==='running'));
                    await require('./phone-cart.cjs').receipt(page);
                    const titleTop=await page.$eval('#infobar-settings-sidebar-tender-details',panel=>{
                        panel.scrollTo({top:0,behavior:'instant'});
                        return panel.querySelector('.card-header').getBoundingClientRect().top-
                            panel.querySelector('.infobar-settings-sidebar-head').getBoundingClientRect().bottom;
                    });
                    assert.ok(titleTop>=0,'Cash denominations hidden behind drawer header '+titleTop);
                    await shot(phase+'-tender');
                    const receiptVisible=await page.$eval('#tender_receipt_preview',preview=>{
                        const card=preview.closest('.card');
                        card.scrollIntoView({block:'start',behavior:'instant'});
                        const head=preview.closest('.infobar-settings-sidebar').querySelector('.infobar-settings-sidebar-head');
                        return card.querySelector('.card-header').getBoundingClientRect().top>=head.getBoundingClientRect().bottom-1 &&
                            preview.querySelector('iframe').getBoundingClientRect().bottom<=innerHeight+1;
                    });
                    assert.ok(receiptVisible,'Receipt title and paper fit below the drawer header');
                    await shot(phase+'-receipt');
                    const tender=await page.evaluate(require('./checkout-bounds.cjs'),true);
                    fs.writeFileSync(proof('-'+phase+'-tender.json'),JSON.stringify(tender,null,2));
                    await page.$eval('#save_btn',el=>el.scrollIntoView({block:'center',behavior:'instant'}));
                    await require('./phone-cart.cjs').receipt(page);
                }
                // The sidebar can be visible while still sliding into place.
                await page.waitForFunction(() => {
                    const panel = document.querySelector('#infobar-settings-sidebar-tender-details');
                    const save = panel.querySelector('#save_btn');
                    const rect = save.getBoundingClientRect();
                    return !save.disabled && !panel.getAnimations().some(a=>a.playState==='running') &&
                        save.contains(document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2));
                });
                if (!phone && mode === 'smoke') {
                    const tender = await page.evaluate(require('./checkout-bounds.cjs'),true);
                    fs.writeFileSync(proof('-'+phase+'-tender.json'),JSON.stringify(tender,null,2));
                    for (const selector of ['#Partial_amount','#payment_id .btn-payment-mode','#save_btn']) {
                        assert.ok(tender.some(b=>b.selector===selector && b.bottom<=768),selector);
                    }
                    assert.ok(tender.some(b=>b.id.startsWith('denom-btn-')));
                    assert.deepEqual(tender.filter(b=>b.overflow>1 || b.clipped>1 || b.verticalOverflow>1 ||
                        b.top<0 || b.bottom>768),[]);
                }
            }
            if (phase === 'warmup') await shot('payment');
            const pay = now();
            const [response] = await Promise.all([
                page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/sales'),
                page.click(modern ? '#confirm' : '#save_btn')
            ]);
            assert.equal(response.status(),200);
            if (!modern) {
                await visible('.sale-done-primary');
                await page.click('.sale-done-primary');
            }
            await page.waitForFunction((row,modern,search) => !document.querySelector(row) &&
                document.activeElement === document.querySelector(search) &&
                (modern ? document.querySelector('[role=status]').textContent.includes('recorded') :
                    !document.querySelector('#infobar-settings-sidebar-tender-details.sidebarview') &&
                    !PosnicPro.sales.submissionInProgress && !document.querySelector('#sales_new_item_name').value),{},row,modern,search);
            const ready = now();
            return {searchMs:added-start,afterTypingMs:added-entered,paymentMs:ready-pay,cycleMs:ready-start,requests:calls.length-before};
        }
        phase = 'warmup';
        await sale();
        await shot('ready');
        phase = 'timed';
        const start = now();
        do {
            const sample = await sale();
            sample.endMs = now()-start;
            samples.push(sample);
            console.log(name,samples.length,sample.endMs);
        } while (mode !== 'smoke' && now()-start < 60000);
        phase = 'audit';
        const sales = await db.collection('sales').find().toArray();
        const logs = await db.collection('stocklogs').find().toArray();
        const item = await db.collection('items').findOne({name:'Croissant'});
        assert.equal(sales.length,samples.length+1);
        assert.equal(logs.length,sales.length);
        assert.equal(item.available_quantity,stock-sales.length);
        for (const s of sales) {
            assert.equal(String(s.branch_id),String(fixture.branch));
            assert.equal(s.payment_status,'Paid');
            assert.equal(Number(s.sales_total),40);
            // Classic can store a single cash tender without a split map.
            // The register groups these by payment_mode and sales_total.
            if (s.multi_payment && Object.keys(s.multi_payment).length)
                assert.deepEqual(s.multi_payment,{Cash:40});
            else assert.equal(s.payment_mode,'Cash');
            assert.equal(s.items.length,1);
            assert.equal(s.items[0].item_name,'Croissant');
        }
        const balances = logs.map(l => {
            assert.equal(String(l.view_item_id),String(item._id));
            assert.equal(Number(l.item_quantity),1);
            assert.equal(Number(l.opening_balance)-Number(l.closing_balance),1);
            return Number(l.closing_balance);
        });
        assert.deepEqual(balances.sort((a,b)=>b-a),sales.map((_,i)=>stock-1-i));
        let drawer;
        if (register) {
            const shifts = await db.collection('cashregister').find().toArray();
            assert.equal(shifts.length,1);
            const [session] = shifts;
            assert.equal(session.opening_float,25);
            assert.deepEqual(session.register_sales.map(r=>String(r.sales_id)).sort(),sales.map(s=>String(s._id)).sort());
            for (const s of sales) assert.equal(String(s.cashregister_id),String(session._id));
            for (const r of session.register_sales) assert.equal(r.register_amount,40);
            drawer = 25+40*sales.length;
            await require('./hold.cjs').verifyFloat(db,session,drawer);
            assert.deepEqual(errors.filter(([phase])=>phase==='timed'),[]);
        }
        const completed = samples.filter(s=>s.endMs<=60000);
        const stats = {};
        for (const field of ['searchMs','afterTypingMs','paymentMs','cycleMs','requests']) {
            const sorted = completed.map(s=>s[field]).sort((a,b)=>a-b);
            stats[field] = [0.5,0.95].map(p=>sorted[Math.ceil(sorted.length*p)-1]);
        }
        const result = {name,version:await browser.version(),classicOpen,switchMs,completed:completed.length,
            tenders:sales.map(s=>({mode:s.payment_mode,split:s.multi_payment,paid:s.paid_amount})),
            reconciledIncludingWarmup:sales.length,drawer,stats,errors,calls,samples};
        fs.writeFileSync(proof('.json'),JSON.stringify(result,null,2));
        console.log('PASS',name,completed.length,stats);
    } catch (err) {
        if (page) {
            await page.screenshot({path:proof('-failure.png')}).catch(()=>{});
            console.error(await page.evaluate(()=>[document.activeElement.id,document.activeElement.className,
                document.querySelector('.search input,#sales_new_item_name')?.value,localStorage.getItem('balance_view')]).catch(()=>null));
            console.error(await page.evaluate(()=>document.body.innerText.slice(-650)).catch(()=>null));
        }
        throw err;
    } finally {
        await browser?.close();
        await fixture.close();
    }
}
run().then(()=>process.exit(0),e=>{console.error(e);process.exit(1);});
