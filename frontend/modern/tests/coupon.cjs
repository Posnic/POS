const assert = require('node:assert/strict');

const fullyDiscounted=mode=>mode.startsWith('--coupon-zero');
const buyerCase=mode=>['--coupon-buyer-classic','--coupon-buyer','--coupon-buyer-touch'].includes(mode);

exports.seed = async (db,mode)=>{
    if (mode.startsWith('--coupon-zero-charge')) await require('./charges.cjs').seed(db,'--charge-fixed');
    else await require('./barcode.cjs').seed(db,10);
    if (mode==='--coupon-off') {
        await db.collection('branches').updateOne({},{$unset:{module_marketing_enable:''}});
        return;
    }
    const {_id:branch_id,license}=await db.collection('branches').findOne({});
    await db.collection('branches').updateOne({_id:branch_id},{$set:{module_marketing_enable:true,custom_charges_enable:true}});
    const limited=buyerCase(mode);
    const {insertedId:coupon_id}=await db.collection('coupons').insertOne({
        license,branch_id,code:'BAKE10',type:'percent',value:fullyDiscounted(mode)?100:10,active:true,usage_limit:limited?0:1,
        times_used:limited?1:0,per_customer_limit:limited?1:0
    });
    if (mode==='--coupon-bound') await db.collection('customers').insertOne({license,branch_id,name:'Mira Patel'});
    if (limited) {
        const {insertedId:customer_id}=await db.collection('customers').insertOne({license,branch_id,name:'Mira Patel'});
        await db.collection('coupon_redemptions').insertOne({license,branch_id,customer_id,coupon_id,code:'BAKE10',discount:4,voided:false});
    }
};

exports.exercise = async ({page,db,couponCase,key,capture,errors,writes,classicScan,mobileScan})=>{
    if (!classicScan) return modern({page,db,couponCase,key,capture,errors,writes,touch:mobileScan});
    await page.focus('#sales_new_item_name');
    await page.keyboard.type('5011397027414',{delay:65});
    await key('Enter');
    await page.waitForFunction(()=>Number(document.querySelector('#sales_new_items_table .cart-qty')?.value)===1);
    await page.waitForSelector('#sales_coupon_code',{visible:true});
    if (process.env.CHECK_COUPON_THEMES) {
        const shortcut=async id=>{
            const viewport=page.viewport();
            if (process.env.CHECK_COUPON_NARROW) await page.setViewport({...viewport,width:360,height:740});
            await page.focus('#sales_new_item_name');
            await page.keyboard.down('Alt');
            try { await key('7'); } finally { await page.keyboard.up('Alt'); }
            await page.waitForFunction(id=>{
                const el=document.activeElement,r=el.getBoundingClientRect();
                return el.id===id && el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
            },{},id);
            if (process.env.CHECK_COUPON_NARROW) await page.setViewport(viewport);
        };
        await shortcut('sales_coupon_code');
        const check=require('./coupon-themes.cjs');
        await check(page,capture,'classic','entry');
        await page.type('#sales_coupon_code','NOTVALID');
        await key('Enter');
        await page.waitForSelector('#sales_coupon_code[aria-invalid=true]');
        await check(page,capture,'classic','invalid');
        await page.$eval('#sales_coupon_code',el=>el.select());
        await page.keyboard.type('BAKE10');
        // Hold the real preview response while the cashier corrects a code.
        await page.evaluate(()=>{
            const post=PosnicPro.post;
            window.checks=0;
            PosnicPro.post=function(params,done,fail){
                if (params.url!=='coupons/validate') return post.apply(this,arguments);
                window.checks++;
                return post.call(this,params,value=>{
                    window.finishCoupon=()=>{PosnicPro.post=post; done(value);};
                },fail);
            };
        });
        await key('Enter');
        await key('Enter');
        await page.waitForFunction(()=>typeof window.finishCoupon==='function');
        assert.equal(await page.evaluate(()=>window.checks),1);
        assert.ok(await page.$eval('#sales_coupon_status',el=>el.textContent.trim()));
        await page.keyboard.press('Backspace');
        assert.deepEqual(await page.evaluate(()=>{
            window.finishCoupon();
            return [PosnicPro.coupons.codeForPayload(),document.querySelector('#sales_coupon_code').value,
                Number(document.querySelector('#sales_new_grand_total').textContent)];
        }),['','BAKE1',40]);
        await page.keyboard.type('0');
        await key('Enter');
        await page.waitForSelector('#sales_coupon_clear',{visible:true});
        assert.equal(await page.evaluate(()=>document.activeElement.id),'sales_coupon_clear');
        await shortcut('sales_coupon_clear');
        assert.equal(await page.$eval('#sales_new_grand_total',el=>Number(el.textContent)),36);
        await check(page,capture,'classic','applied');
        await key('Enter');
        await page.waitForSelector('#sales_coupon_code',{visible:true});
        assert.equal(await page.evaluate(()=>document.activeElement.id),'sales_coupon_code');
        assert.equal(await page.$eval('#sales_new_grand_total',el=>Number(el.textContent)),40);
        assert.equal(await db.collection('coupon_redemptions').countDocuments(),0);
        console.log('PASS Classic keyboard retry, duplicate and late validation, remove and restore 40');
    }
    await page.type('#sales_coupon_code','BAKE10');
    const limited=buyerCase(couponCase);
    const zero=fullyDiscounted(couponCase);
    const charged=couponCase==='--coupon-zero-charge-classic';
    const due=charged?11:zero?0:36;
    const saving=charged?30:40-due;
    await page.click('#sales_coupon_apply');
    if (limited) {
        await page.waitForFunction(()=>document.querySelector('#sales_coupon_status').textContent.includes('registered customer'));
        await capture('identify');
        for (const name of ['Mira Patel','Test customer']) {
            await page.keyboard.down('Alt');
            await key('c');
            await page.keyboard.up('Alt');
            await page.waitForSelector('#sales_new_customer_name',{visible:true});
            await page.click('#sales_new_customer_name',{clickCount:3});
            await page.keyboard.type(name.slice(0,4),{delay:70});
            await page.waitForFunction(name=>[...document.querySelectorAll('#sales_customer_results .autocomplete-suggestion')].some(el=>el.innerText.includes(name)),{},name);
            await page.click('#sales_customer_results .autocomplete-suggestion');
            await page.waitForFunction(name=>document.querySelector('#sales_new_customer_name').value===name,{},name);
            await page.click('#sales_coupon_apply');
            if (name==='Mira Patel') {
                await page.waitForFunction(()=>document.querySelector('#sales_coupon_status').textContent.includes('already used'));
                await capture('limit');
                assert.equal(writes(),0);
            }
        }
    }
    await page.waitForSelector('#sales_coupon_applied',{visible:true});
    assert.match(await page.$eval('#sales_coupon_applied',el=>el.innerText),zero?/40.*BAKE10/:/4.*BAKE10/);
    assert.equal(await db.collection('coupon_redemptions').countDocuments(),limited?1:0);
    await capture('applied');
    if (charged) {
        const images=new Map();
        page.on('response',response=>{
            const path=new URL(response.url()).pathname;
            if (['/public/img/clear.png','/public/img/loading.gif'].includes(path)) images.set(path,response.status());
        });
        const editDiscount=async amount=>{
            await page.click('#sale_add_discount');
            await page.waitForFunction(()=>document.activeElement.matches('.editable-input input'));
            await page.click('.editable-input input',{clickCount:3});
            await page.keyboard.type(String(amount));
            await key('Enter');
            await page.waitForFunction(value=>parseFloat(document.querySelector('#extraDisc').textContent)===value,{},amount);
        };
        const expectSavings=async amount=>{
            await page.waitForFunction(value=>
                document.querySelector('#sales_coupon_discount')?.innerText===String(value) &&
                parseFloat(document.querySelector('#discount_sale_amount').innerText)===value,{timeout:4000},amount);
        };
        await editDiscount(10);
        if (await page.$eval('#percentIcon',el=>!el.classList.contains('d-none'))) await page.click('#percentIcon');
        await expectSavings(30);
        await capture('capped');
        await page.click('#rupeeIcon');
        await expectSavings(36);
        await capture('percent');
        await page.click('#percentIcon');
        await editDiscount(0);
        await expectSavings(40);
        await capture('restored');
        await editDiscount(10);
        await expectSavings(30);
        console.log('Discount editor images',Object.fromEntries(images));
        assert.equal(images.size,2);
        for (const status of images.values()) assert.ok([200,304].includes(status));
        assert.equal(await db.collection('sales').countDocuments(),0);
        await page.click('#sale_add_charge');
        await page.type('#sale_charge_entry .sc-name','Delivery');
        await page.type('#sale_charge_entry .sc-amt','10');
        await key('Enter');
        await page.waitForSelector('.sale-charge-tax',{visible:true});
        await page.click('.sale-charge-tax');
        await capture('combined');
    }
    const openPayment=async ()=>{
        await key('F9');
        await page.waitForFunction(()=>{
            const b=document.querySelector('#save_btn');
            if (!b || b.disabled || window.jQuery(':animated').length ||
                document.body.innerText.includes('Loading print preview') ||
                document.getAnimations().some(a=>a.effect?.target?.contains(b) && a.playState==='running')) return false;
            const r=b.getBoundingClientRect();
            return b.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
        });
    };
    await openPayment();
    await capture('payment');
    if (couponCase==='--coupon-stale') {
        await db.collection('coupons').updateOne({code:'BAKE10'},{$set:{active:false}});
        const reply=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales' && r.request().method()==='POST');
        await page.click('#save_btn');
        const response=await reply;
        assert.equal(response.status(),400);
        assert.match(await response.text(),/Coupon no longer available/);
        await page.waitForFunction(()=>document.body.innerText.includes('Coupon no longer available') &&
            !window.jQuery(':animated').length);
        await capture('rejected');
        for (const name of ['sales','stocklogs','coupon_redemptions']) assert.equal(await db.collection(name).countDocuments(),0);
        assert.equal((await db.collection('items').findOne({name:'Croissant'})).available_quantity,10);
        assert.equal(writes(),1);
        await page.click('.cancel-save-hide-show .infobar-tender-close');
        await page.waitForFunction(()=>{
            const clear=document.querySelector('#sales_coupon_clear');
            const r=clear.getBoundingClientRect();
            return clear.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
        });
        await page.click('#sales_coupon_clear');
        await page.waitForSelector('#sales_coupon_code',{visible:true});
        assert.equal(await page.$eval('#sales_new_items_table .cart-qty',el=>Number(el.value)),1);
        await openPayment();
        await capture('corrected');
        await page.click('#save_btn');
        await page.waitForSelector('.sale-done-primary',{visible:true});
        const sales=await db.collection('sales').find().toArray();
        assert.equal(writes(),2);
        assert.equal(sales.length,1);
        assert.equal(sales[0].sales_total,40);
        assert.equal(sales[0].payment_status,'Paid');
        assert.equal(await db.collection('coupon_redemptions').countDocuments(),0);
        assert.equal(await db.collection('stocklogs').countDocuments(),1);
        assert.equal((await db.collection('items').findOne({name:'Croissant'})).available_quantity,9);
        assert.deepEqual(errors,[]);
        await capture('ready');
        console.log('PASS disabled offer refused, cart retained, cleared coupon and paid 40 once, stock 10 to 9');
        return;
    }
    const lost=couponCase==='--coupon-lost';
    if (lost) {
        const reply=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales' && r.request().method()==='POST');
        await page.click('#save_btn');
        assert.equal((await reply).status(),503);
        await page.waitForSelector('#save_btn:enabled',{visible:true});
        assert.equal(await db.collection('sales').countDocuments(),1);
        assert.equal(await db.collection('coupon_redemptions').countDocuments(),1);
        await capture('interrupted');
    }
    await page.click('#save_btn');
    await page.waitForSelector('.sale-done-primary',{visible:true});
    await capture('ready');
    assert.equal(writes(),lost?2:1);
    const sales=await db.collection('sales').find().toArray();
    assert.equal(sales.length,1);
    const [sale]=sales;
    if (!due) console.log('Zero total',JSON.stringify({status:sale.payment_status,mode:sale.payment_mode,
        tender:sale.multi_payment,total:sale.sales_total,paid:sale.partial_balance,pending:sale.payment_pending}));
    if (charged) {
        assert.equal(sale.tax,1);
        assert.equal(sale.charges[0].tax_amount,1);
        assert.equal(sale.sale_extra_discount,10);
    }
    if (!due) {
        assert.equal(sale.partial_balance,0);
        assert.equal(sale.payment_pending,0);
    }
    assert.equal(sale.sales_total,due);
    assert.equal(sale.payment_status,'Paid');
    assert.equal(sale.coupon_code,'BAKE10');
    assert.equal(sale.coupon_discount_value,saving);
    const coupon=await db.collection('coupons').findOne({code:'BAKE10'});
    const uses=await db.collection('coupon_redemptions').find({sale_id:sale._id}).toArray();
    assert.equal(uses.length,1);
    assert.equal(coupon.times_used,limited?2:1);
    if (limited) {
        const customer=await db.collection('customers').findOne({name:'Test customer'});
        assert.equal(String(sale.customer_id),String(customer._id));
        assert.equal(String(uses[0].customer_id),String(customer._id));
    }
    assert.equal(uses[0].discount,saving);
    assert.equal(uses[0].voided,false);
    assert.equal(String(uses[0].sale_id),String(sale._id));
    assert.equal(String(uses[0].coupon_id),String(coupon._id));
    assert.equal(String(uses[0].license),String(coupon.license));
    assert.equal(String(uses[0].branch_id),String(coupon.branch_id));
    assert.equal(await db.collection('stocklogs').countDocuments(),1);
    assert.equal((await db.collection('items').findOne({name:'Croissant'})).available_quantity,9);
    assert.deepEqual(errors,[]);
    console.log('PASS Classic 40 coupon',saving,'paid',due,'once, one linked branch redemption, stock 10 to 9');
};

async function modern({page,db,couponCase:mode,key,capture,errors,writes,touch}) {
    const bound=mode==='--coupon-bound';
    const race=mode==='--coupon-race';
    const zero=fullyDiscounted(mode), charged=mode==='--coupon-zero-charge';
    const lost=['--coupon-zero-retry','--coupon-retry'].includes(mode), changed=race || ['--coupon-zero-changed','--coupon-changed'].includes(mode), disabled=mode==='--coupon-disabled';
    const locale=process.env.POSNIC_TEST_COUPON_LANG;
    const pack=locale && require('../../../languages/'+locale+'.json');
    const money=new Intl.NumberFormat(locale || 'en',{style:'currency',currency:'INR'}).format;
    const total=n=>page.waitForFunction(value=>document.querySelector('output').textContent===value,{},money(n));
    const activate=async selector=>{
        if (touch) return page.tap(selector);
        for (let i=0;i<50;i++) {
            if (await page.evaluate(s=>document.activeElement.matches(s),selector)) return key('Enter');
            await key('Tab');
        }
        assert.fail('Cannot reach '+selector);
    };
    await page.focus('#product-query');
    await page.keyboard.type('5011397027414');
    await key('Enter');
    await total(40);
    if (mode==='--coupon-off') {
        assert.equal(await page.$('#coupon'),null);
        await capture('off');
        assert.equal(writes(),0);
        console.log('PASS coupons hidden with marketing unset');
        return;
    }
    if (touch) {
        await page.setViewport({width:390,height:768,hasTouch:true});
        await page.tap('#open-cart');
    }
    if (process.env.CHECK_CART) {
        const v=page.viewport();
        await page.setViewport({...v,width:360,height:740});
        const click=s=>touch?page.tap(s):page.click(s);
        const inspect=async stage=>{
            const layout=await page.evaluate(async ()=>{
                await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
                const visible=selector=>{
                    const el=document.querySelector(selector),r=el.getBoundingClientRect();
                    return r.top>=0 && r.bottom<=innerHeight && r.left>=0 && r.right<=innerWidth &&
                        el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
                };
                const cart=document.querySelector('#sale-cart'),lines=cart.querySelector('.lines');
                return {
                    cartOverflow:cart.scrollHeight-cart.clientHeight,
                    itemOverflow:lines.scrollHeight-lines.clientHeight,
                    hidden:['.cart-heading h1','#back-products','.lines b','.lines [role=spinbutton]',
                        '#coupon','output','#review'].filter(s=>!visible(s)),
                    focus:document.activeElement.id
                };
            });
            console.log('Cart layout',stage,JSON.stringify(layout));
            await capture(stage);
            assert.deepEqual(layout,{cartOverflow:0,itemOverflow:0,hidden:[],focus:stage==='dismiss'?'coupon':'back-products'});
        };
        if (await page.$eval('#open-cart',el=>el.offsetWidth>0)) await click('#open-cart');
        await inspect('cart');
        await click('#coupon');
        await page.waitForSelector('#sale-coupon[open]');
        await key('Escape');
        await inspect('dismiss');
        await click('#back-products');
        await page.waitForSelector('#product-query',{visible:true});
        await click('#open-cart');
        await inspect('reopen');
        await page.setViewport(v);
    }
    const chord=async keyName=>{
        await page.keyboard.down('Alt');
        await key(keyName);
        await page.keyboard.up('Alt');
    };
    if (mode==='--coupon-buyer') {
        await key('F1');
        await page.waitForFunction(()=>[...document.querySelectorAll('.sale-keytip')].some(el=>el.textContent==='Alt+7'));
        await capture('tips');
        await key('Escape');
        await chord('7');
        await page.waitForSelector('#sale-coupon[open]');
        await key('Escape');
        await chord('/');
        await page.waitForSelector('#sale-guide[open]');
        await activate('#edit-keys');
        // Hold and document shortcuts may sit between coupon and payment.
        // Traverse the live list and verify every keyboard step.
        const order=await page.$$eval('#key-action option',options=>options.map(o=>o.value));
        const couponIndex=order.indexOf('Alt+7');
        assert.ok(couponIndex>=0 && couponIndex<order.length-1);
        console.log('Shortcut order',order.join(', '));
        await key('End');
        assert.equal(await page.$eval('#key-action',el=>el.value),order.at(-1));
        for(let i=order.length-2;i>=couponIndex;i--){
            await key('ArrowUp');
            assert.equal(await page.$eval('#key-action',el=>el.value),order[i]);
        }
        assert.equal(await page.$eval('#key-action',el=>el.value),'Alt+7');
        await key('Tab');
        await chord('j');
        await activate('#key-save');
        await page.waitForFunction(()=>document.querySelector('#coupon').getAttribute('aria-keyshortcuts')==='Alt+J');
        await capture('remapped');
        await key('Escape');
        await chord('7');
        assert.equal(await page.$('#sale-coupon[open]'),null);
    }
    const open=async ()=>{
        if (mode==='--coupon-buyer') await chord('j');
        else await activate('#coupon');
        await page.waitForSelector('#sale-coupon[open]');
        assert.equal(await page.evaluate(()=>document.activeElement.id),'coupon-code');
    };
    await open();
    if (pack) {
        await page.setViewport({...page.viewport(),width:320,height:700});
        await capture('entry-local');
        assert.equal(await page.$eval('#coupon-title',el=>el.textContent),pack.lang_coupon);
        await activate('#sale-coupon .primary');
        await page.waitForSelector('#coupon-code[aria-invalid=true]');
        assert.equal(await page.$eval('#coupon-result',el=>el.textContent),pack.lang_a_coupon_code_is_required);
        await capture('required-local');
    }
    if (process.env.CHECK_COUPON_THEMES) await require('./coupon-themes.cjs')(page,capture,'modern','entry');
    await page.type('#coupon-code','NOTVALID');
    await activate('#sale-coupon .primary');
    await page.waitForSelector('#coupon-code[aria-invalid=true]');
    if (process.env.CHECK_COUPON_THEMES) await require('./coupon-themes.cjs')(page,capture,'modern','invalid');
    await capture('invalid');
    if (pack) assert.ok(await page.$eval('#coupon-result',el=>el.textContent.includes(document.querySelector('#coupon-title').textContent)));
    await key('Escape');
    await page.waitForSelector('#sale-coupon:not([open])');
    if (pack) {
        assert.equal(await page.evaluate(()=>document.activeElement.id),'coupon');
        await capture('returned-local');
    }
    await total(40);
    await open();
    if (mode==='--coupon-modern') await page.evaluate(()=>{
        const alert=PosnicPro.alert;
        window.couponAlerts=0;
        PosnicPro.alert=function(type,message){
            if (message==='Coupon check unavailable.') window.couponAlerts++;
            return alert.apply(this,arguments);
        };
        window.restoreCouponAlert=()=>{PosnicPro.alert=alert;};
    });
    await page.type('#coupon-code','bake10');
    await activate('#sale-coupon .primary');
    const limited=buyerCase(mode);
    const pick=async name=>{
        await page.waitForSelector('#customer-picker[open]');
        if (name!=='Walk-in') await page.type('#customer-picker input',name);
        const target='#customer-picker [aria-label="'+name+'"]';
        await page.waitForSelector(target,{visible:true});
        await activate(target);
        await page.waitForSelector('#customer-picker:not([open])');
        assert.equal(await page.$eval('#choose-customer',el=>el.textContent),name);
    };
    if (limited) {
        await page.waitForSelector('#coupon-customer',{visible:true,timeout:5000});
        assert.equal(await page.evaluate(()=>document.activeElement.id),'coupon-customer');
        await capture('identify');
        await activate('#coupon-customer');
        await page.waitForSelector('#customer-picker[open]');
        await key('Escape');
        await page.waitForSelector('#customer-picker:not([open])');
        assert.equal(await page.$eval('#coupon-code',el=>el.value),'bake10');
        await activate('#coupon-customer');
        await pick('Mira Patel');
        await page.waitForFunction(()=>document.querySelector('#coupon-result').textContent.includes('coupon limit'));
        assert.equal(await page.$eval('#coupon-name',el=>el.textContent),'Mira Patel');
        assert.equal(await page.$$eval('#sale-coupon .primary:not([hidden])',els=>els.length),1);
        await capture('limit');
        await activate('#coupon-customer');
        await pick('Test customer');
    }
    if (mode==='--coupon-modern') {
        await page.waitForFunction(()=>document.querySelector('#coupon-result').textContent.includes('unavailable'));
        await capture('retry');
        assert.equal(await page.evaluate(()=>{
            window.restoreCouponAlert();
            return window.couponAlerts;
        }),0,'The dialog handles preview errors without a duplicate global alert');
        assert.equal(writes(),0);
        await activate('#sale-coupon .primary');
    }
    await page.waitForFunction(text=>document.querySelector('#coupon-result').textContent.includes(text),{},zero?(pack?.lang_modern_no_payment_due || 'No payment due'):money(36));
    if (pack) {
        assert.equal(await page.$eval('#sale-coupon button[type=submit]',el=>el.textContent),pack.lang_apply_discount);
        assert.deepEqual(await page.$$eval('#coupon-result bdi',els=>els.map(el=>el.textContent)),zero?[money(40)]:[money(4),money(36)]);
        assert.ok(await page.$eval('#sale-coupon',el=>el.scrollWidth<=el.clientWidth));
        console.log('PASS localized coupon entry, required message, amounts and action',locale);
    }
    if (limited) assert.equal(await page.$eval('#coupon-name',el=>el.textContent),'Test customer');
    await capture('checked');
    await activate('#sale-coupon .primary');
    await total(zero?0:36);
    await page.waitForSelector('#review:enabled');
    await capture('applied');
    if (process.env.CHECK_COUPON_THEMES) {
        await require('./coupon-themes.cjs')(page,capture,'modern','applied');
        await open();
        await activate('#remove-coupon');
        await total(40);
        assert.equal(await db.collection('coupon_redemptions').countDocuments(),0);
        await open();
        await page.type('#coupon-code','bake10');
        await activate('#sale-coupon .primary');
        await page.waitForFunction(()=>document.querySelector('#coupon-result').textContent.includes('36.00'));
        await activate('#sale-coupon .primary');
        await total(36);
        console.log('PASS Modern removal and reapplication');
    }
    if (limited) {
        for (const [name,reason] of [['Mira Patel','coupon limit'],['Walk-in','saved customer']]) {
            await activate('#choose-customer');
            await pick(name);
            await page.waitForFunction(reason=>document.querySelector('[role=status]').textContent.includes(reason),{},reason);
            assert.equal(await page.$eval('#review',el=>el.disabled),true);
            assert.equal(await page.$eval('output',el=>el.textContent),'—');
            assert.equal(await db.collection('sales').countDocuments(),0);
            await capture(name==='Walk-in'?'anonymous':'blocked');
        }
        await activate('#choose-customer');
        await pick('Test customer');
        await total(36);
    }
    assert.equal(await db.collection('coupon_redemptions').countDocuments(),limited?1:0);
    assert.equal(writes(),0);
    const review=async ()=>{
        if (touch) await page.tap('#review');
        else await key('F9');
        await page.waitForSelector('#cash[open]');
    };
    await review();
    assert.ok((await page.$eval('#cash dl',el=>el.textContent)).includes((pack?.lang_coupon || 'Coupon')+' BAKE10'));
    assert.equal(await page.$eval('#cash dl dt bdi',el=>el.textContent),'BAKE10');
    await capture('payment');
    if (zero) {
        assert.equal(await page.$eval('#cash-title',e=>e.textContent),pack?.lang_modern_no_payment_due || 'No payment due');
        assert.equal(await page.$eval('#confirm',e=>e.textContent),pack?.lang_finish || 'Complete sale');
        assert.ok((await page.$eval('#cash dl',e=>e.textContent)).includes((pack?.lang_balance_due_2 || 'Total due')+money(0)));
        await key('Escape');
        await page.waitForSelector('#cash:not([open])');
        assert.equal(writes(),0);
        if (charged) {
            await page.type('.discount input','10');
            await page.waitForFunction(()=>document.querySelector('#coupon .coupon-saving')?.textContent.includes('30.00'));
            await activate('#charges');
            await page.waitForSelector('#sale-charges .primary:enabled');
            await page.type('#charge-name','Delivery');
            await page.type('#charge-amount','10');
            await page.click('.charge-tax input');
            await activate('#charge-add');
            await page.waitForFunction(()=>document.querySelector('#charge-result').textContent.includes('11.00'));
            await capture('charge');
            await activate('#sale-charges .primary');
            await total(11);
        }
        await review();
        if (charged) {
            assert.equal(await page.$eval('#confirm',e=>e.textContent),'Confirm cash');
            assert.match(await page.$eval('#cash dl',e=>e.textContent),/10\.00.*30\.00.*Delivery.*VAT.*1\.00.*11\.00/);
            await capture('combined');
        }
    }
    if (bound) {
        await activate('#confirm');
        await page.waitForSelector('#cash:not([open])');
        await page.waitForFunction(()=>document.querySelector('[role=status]').textContent.includes('saved customer'));
        await capture('restricted');
        assert.equal(writes(),1);
        for (const name of ['sales','stocklogs','coupon_redemptions'])
            assert.equal(await db.collection(name).countDocuments(),0);
        assert.equal((await db.collection('coupons').findOne({code:'BAKE10'})).checkout,undefined);
        await activate('#choose-customer');
        await pick('Mira Patel');
        await page.waitForFunction(()=>document.querySelector('[role=status]').textContent.includes('different customer'));
        assert.equal(await page.$eval('#review',el=>el.disabled),true);
        assert.doesNotMatch(await page.$eval('[role=status]',el=>el.textContent),/Test customer/);
        await capture('wrong');
        await activate('#choose-customer');
        await pick('Test customer');
        await total(36);
        await review();
        await capture('corrected');
    }
    if (mode==='--coupon-offline') {
        await page.setOfflineMode(true);
        try {
            await activate('#confirm');
            await page.waitForFunction(()=>document.querySelector('#cash [role=alert]')?.textContent.includes('No payment submitted'));
            assert.equal(writes(),0);
            for (const collection of ['sales','stocklogs','coupon_redemptions']) {
                assert.equal(await db.collection(collection).countDocuments(),0);
            }
            await capture('offline');
        } finally {
            await page.setOfflineMode(false);
        }
    }
    if (changed || disabled) {
        if (!race) await db.collection('coupons').updateOne({code:'BAKE10'},{$set:changed?{value:20}:{active:false}});
        await activate('#confirm');
        await page.waitForSelector('#cash:not([open])');
        await page.waitForFunction(()=>document.querySelector('[role=status]').textContent.length>0);
        assert.equal(writes(),race?1:0);
        assert.equal(await db.collection('sales').countDocuments(),0);
        assert.equal(await db.collection('coupon_redemptions').countDocuments(),0);
        await capture('changed');
        if (disabled) {
            assert.equal(await page.$eval('#review',el=>el.disabled),true);
            await open();
            await activate('#remove-coupon');
            await total(40);
        } else await total(32);
        await review();
        if (zero) assert.equal(await page.$eval('#confirm',e=>e.textContent),'Confirm cash');
        await capture('corrected');
    }
    await activate('#confirm');
    if (lost) {
        await page.waitForFunction(()=>document.querySelector('#confirm').textContent==='Retry same sale');
        if (zero) {
            assert.match(await page.$eval('#cash [role=alert]',e=>e.textContent),/Sale status unknown/);
            assert.equal(await db.collection('sales').countDocuments(),1);
        }
        await capture('interrupted');
        await activate('#confirm');
    }
    await page.waitForSelector('#classic:enabled');
    await capture('ready');
    assert.equal(writes(),lost || race || bound?2:1);
    const sales=await db.collection('sales').find().toArray();
    const due=disabled?40:changed?32:charged?11:zero?0:36;
    const saving=charged?30:40-due;
    if (charged) {
        assert.equal(sales[0].tax,1);
        assert.equal(sales[0].charges[0].tax_amount,1);
        assert.equal(sales[0].charges[0].amount,10);
    }
    if (!due) {
        assert.equal(sales[0].partial_balance,0);
        assert.equal(sales[0].payment_pending,0);
        assert.ok((await page.$eval('#receipt-status',e=>e.textContent)).includes(
            (pack?.lang_modern_recorded || 'Sale recorded')+' · '+(pack?.lang_modern_no_payment_due || 'No payment due')));
    }
    assert.equal(sales.length,1);
    assert.equal(sales[0].sales_total,due);
    assert.equal(sales[0].payment_status,'Paid');
    assert.deepEqual(sales[0].multi_payment,{Cash:due});
    assert.equal(sales[0].coupon_discount_value,saving);
    const uses=await db.collection('coupon_redemptions').find().toArray();
    assert.equal(uses.length,disabled?0:limited?2:1);
    if (!disabled) {
        const use=uses.find(row=>String(row.sale_id)===String(sales[0]._id));
        assert.equal(use.discount,saving);
        if (limited || bound) {
            const customer=await db.collection('customers').findOne({name:'Test customer'});
            assert.equal(String(sales[0].customer_id),String(customer._id));
            assert.equal(String(use.customer_id),String(customer._id));
            assert.equal(await page.$eval('#choose-customer',el=>el.textContent),'Walk-in');
        }
        assert.equal((await db.collection('coupons').findOne({code:'BAKE10'})).times_used,limited?2:1);
    }
    assert.equal(await db.collection('stocklogs').countDocuments(),1);
    assert.equal((await db.collection('items').findOne({name:'Croissant'})).available_quantity,9);
    assert.deepEqual(errors,[]);
    console.log('PASS',mode,'paid',due,'redemptions',uses.length,'stock 10 to 9');
}
