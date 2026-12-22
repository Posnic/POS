const assert = require('node:assert/strict');

exports.seed = async (db,mode)=>{
    if (mode==='--tip-coupon') await require('./coupon.cjs').seed(db,'--coupon-modern');
    else if (mode==='--tip-tax') await require('./charges.cjs').seed(db,'--charge-fixed');
    else await require('./barcode.cjs').seed(db,10);
    await db.collection('branches').updateOne({},{$set:{staff_shifts_enable:!mode.startsWith('--tip-parent-off'),staff_tips_enable:!['--tip-off','--tip-off-classic'].includes(mode)}});
};

exports.exercise = async ({page,db,tipCase,key,capture,writes,errors})=>{
    if (!tipCase.endsWith('-classic')) return modern({page,db,tipCase,key,capture,writes,errors});
    const collect=tipCase.includes('collect');
    console.log('Workforce settings',await page.evaluate(()=>['staff_shifts_enable','staff_tips_enable'].map(name=>window.PosnicPro.shiftWidget._setting(name,null))));
    await page.focus('#sales_new_item_name');
    await page.keyboard.type('5011397027414',{delay:65});
    await key('Enter');
    await page.waitForFunction(()=>Number(document.querySelector('#sales_new_items_table .cart-qty')?.value)===1);
    if (tipCase.endsWith('-off-classic')) {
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

async function modern({page,db,tipCase,key,capture,writes,errors}) {
    const touch=tipCase==='--tip-touch', retry=tipCase==='--tip-retry';
    const collect=tipCase!=='--tip-record';
    const zero=tipCase==='--tip-zero', tax=tipCase==='--tip-tax';
    const locale=process.env.POSNIC_TEST_TIP_LANG;
    const pack=locale && require('../../../languages/'+locale+'.json');
    const money=n=>new Intl.NumberFormat(locale||'en-IN',{style:'currency',currency:'INR'}).format(n);
    const total=n=>page.waitForFunction(value=>document.querySelector('output').textContent===value,{},money(n));
    const wrongDue=due=>page.evaluate(value=>{
        const post=PosnicPro.post;
        PosnicPro.post=function(params,done,fail) {
            if(params.url!=='sales/modern/total') return post.apply(this,arguments);
            PosnicPro.post=post;
            return post.call(this,params,result=>{
                result.tip.due=value;
                done(result);
            },fail);
        };
    },due);
    const activate=async selector=>{
        if (touch) return page.tap(selector);
        for (let i=0;i<55;i++) {
            if (await page.evaluate(s=>document.activeElement.matches(s),selector)) return key('Enter');
            await key('Tab');
        }
        assert.fail('Cannot reach '+selector);
    };
    await page.focus('#product-query');
    await page.keyboard.type('5011397027414');
    await key('Enter');
    await total(40);
    if (tipCase.endsWith('-off')) {
        assert.equal(await page.$('#staff-tip'),null);
        await capture('hidden');
        assert.equal(writes(),0);
        console.log('PASS',tipCase);
        return;
    }
    if (touch) {
        await page.setViewport({width:pack?320:390,height:768,hasTouch:true});
        await page.tap('#open-cart');
    }
    await activate('#staff-tip');
    await page.waitForSelector('#sale-tip[open]');
    assert.equal(await page.$eval('#tip-collect',el=>el.checked),false);
    if(pack) {
        assert.equal(await page.$eval('#tip-title',el=>el.textContent),pack.lang_tip_title);
        assert.equal(await page.$eval('#tip-hint',el=>el.textContent),pack.lang_unticked_the_tip_is_recorded_for_staff_but);
        if(touch && process.env.PROOF)await new Promise(resolve=>setTimeout(resolve,350));
        await capture('default');
        assert.ok(await page.evaluate(()=>[...document.querySelectorAll('#sale-tip,#sale-tip button,#tip-hint,#tip-amount')].every(el=>{
            const r=el.getBoundingClientRect();
            return r.left>=0 && r.right<=innerWidth+1 && el.scrollWidth<=el.clientWidth+1;
        })));
    }
    if (!touch) {
        await key('F1');
        await page.waitForSelector('#sale-tip .sale-keytip');
        await capture('hint');
        await key('Escape');
        await page.keyboard.type('-1');
        await key('Enter');
        await page.waitForSelector('#tip-amount[aria-invalid=true]');
        await capture('invalid');
        await key('Escape');
        await page.waitForFunction(()=>document.activeElement.id==='staff-tip');
    } else {
        await page.tap('.tip-picks button');
        assert.equal(await page.$eval('#tip-amount',el=>el.value),'10');
        await page.tap('#cancel-tip');
    }
    await activate('#staff-tip');
    await page.waitForSelector('#sale-tip[open]');
    assert.equal(await page.$eval('#tip-amount',el=>el.value),'');
    await page.type('#tip-amount',locale==='ar'?'٥':'5');
    if (collect) {
        if (touch) await page.tap('#tip-collect');
        else { await activateTab('#tip-collect'); await key('Space'); }
    }
    if(pack && collect)assert.equal(await page.$eval('#tip-hint',el=>el.textContent),pack.lang_tip_for_staff_tick_add_to_bill_to_collect);
    await capture('edit');
    if(tipCase==='--tip-collect')await wrongDue(41);
    await activate('#sale-tip .primary');
    if(tipCase==='--tip-collect'){
        await page.waitForFunction(()=>document.querySelector('[role=status]').textContent.includes('Check the staff tip'));
        assert.ok(await page.$eval('#review',el=>el.disabled));
        await key('F9');
        assert.equal(await page.$('#cash[open]'),null);
        assert.equal(writes(),0);
        await capture('under');
        await activate('#staff-tip');
        await activate('#sale-tip .primary');
    }
    await total(collect?45:40);
    await page.waitForFunction(v=>document.querySelector('#staff-tip').textContent.includes(v),{},money(5));
    if (tipCase==='--tip-collect') {
        await activate('#staff-tip');
        assert.equal(await page.$eval('#tip-amount',el=>el.value),'5');
        await activate('.tip-picks button');
        await activate('#sale-tip .primary');
        await total(50);
        await capture('changed');
        await activate('#staff-tip');
        await page.type('#tip-amount','5');
        await activate('#sale-tip .primary');
        await total(45);
    }
    if (tipCase==='--tip-coupon') {
        await activate('#coupon');
        await page.type('#coupon-code','BAKE10');
        await key('Enter');
        await page.waitForFunction(()=>document.querySelector('#coupon-result').textContent.includes('41.00'));
        await capture('coupon');
        await key('Enter');
        await total(41);
    }
    if (zero) {
        const field='.discount input';
        const select=()=>page.$eval(field,el=>{el.focus();el.select();});
        await select();
        await page.keyboard.type('10%');
        await total(41);
        await key('Backspace');
        await total(35);
        assert.equal(await page.$eval('.discount button',el=>el.getAttribute('aria-pressed')),'true');
        await capture('fixed');
        await page.click('.discount button:last-child');
        await total(41);
        await capture('percent');
        await select();
        await page.keyboard.type('101');
        await page.waitForSelector('.discount input[aria-invalid=true]');
        assert.equal(await page.$eval('#review',el=>el.disabled),true);
        await capture('over');
        await select();
        await page.keyboard.type('15');
        await total(39);
        assert.equal(await page.$eval('.discount button:last-child',el=>el.getAttribute('aria-pressed')),'true');
        // Delay delivery of one real quote while the operator corrects it.
        await page.evaluate(()=>{
            const post=PosnicPro.post;
            PosnicPro.post=function(params,done,fail) {
                if(params.url!=='sales/modern/total' || JSON.parse(params.data).extra_discount!==20)
                    return post.apply(this,arguments);
                PosnicPro.post=post;
                return post.call(this,params,res=>{ window.finishEarlierDiscount=()=>done(res); },fail);
            };
        });
        await select();
        await page.keyboard.type('20');
        await page.waitForFunction(()=>typeof window.finishEarlierDiscount==='function',{timeout:5000});
        await key('F9');
        assert.deepEqual(await page.evaluate(()=>[
            document.querySelector('#review').disabled,document.querySelector('#cash').open,
            document.querySelector('output').textContent
        ]),[true,false,'…']);
        await capture('pending');
        await select();
        await page.keyboard.type('25');
        await total(35);
        await page.evaluate(async()=>{
            window.finishEarlierDiscount();
            await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        });
        assert.equal(await page.$eval('output',el=>el.textContent),'₹35.00');
        assert.equal(writes(),0);
        await capture('corrected');
        await select();
        await key('Backspace');
        await total(45);
        console.log('PASS suffix removal, explicit percentage, invalid entry, payment guard, stale response and clearing');
        const previews=[];
        const track=request=>{
            if (request.method()!=='POST' || new URL(request.url()).pathname!=='/sales/modern/total') return;
            const {extra_discount,extra_discount_type}=JSON.parse(request.postData());
            previews.push([extra_discount,extra_discount_type]);
        };
        page.on('request',track);
        await page.type('.discount input','100%');
        await total(5);
        page.off('request',track);
        console.log('Full discount previews',JSON.stringify(previews));
        assert.deepEqual(previews,[[100,'percent']]);
        assert.equal(writes(),0);
    }
    if (tax) {
        await activate('#charges');
        await page.waitForSelector('#sale-charges .primary:enabled');
        await page.type('#charge-name','Delivery');
        await page.type('#charge-amount','10');
        await page.click('.charge-tax input');
        await activate('#charge-add');
        await page.waitForFunction(()=>document.querySelector('#charge-result').textContent.includes('56.00'));
        await activate('#sale-charges .primary');
        await total(56);
    }
    if(touch && pack) {
        await page.$eval('#review',el=>el.scrollIntoView({block:'end'}));
        assert.ok(await page.$eval('#review',el=>{
            const r=el.getBoundingClientRect();
            return r.bottom<=innerHeight+1 && el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
        }));
    }
    await capture('cart');
    const review=async()=>{
        if (touch) await page.tap('#review'); else await key('F9');
        await page.waitForSelector('#cash[open]');
    };
    await review();
    const breakdown=await page.$eval('#cash dl',el=>el.textContent);
    const title=pack?.lang_tip_title||'Staff tip';
    if (collect) assert.ok(breakdown.includes(title+money(5)),breakdown);
    else {
        assert.ok(!breakdown.includes(title));
        assert.equal(await page.$eval('#separate-tip',el=>el.innerText),title+' · '+(pack?.lang_already_paid||'Already paid')+' '+money(5));
    }
    await capture('payment');
    if(tipCase==='--tip-collect'){
        await wrongDue(46);
        await activate('#confirm');
        await page.waitForFunction(()=>document.querySelector('#cash [role=alert]').textContent.includes('Check the staff tip'));
        assert.equal(writes(),0);
        assert.equal(await db.collection('stocklogs').countDocuments(),0);
        await capture('over');
        console.log('PASS mismatched due 41 before review and 46 on confirmation blocked before writes');
    }
    assert.equal(writes(),0);
    if (tipCase==='--tip-offline') {
        await page.setOfflineMode(true);
        try {
            await activate('#confirm');
            await page.waitForFunction(()=>document.querySelector('#cash [role=alert]').textContent.includes('No payment submitted'));
            assert.equal(writes(),0);
            for (const name of ['sales','stocklogs']) assert.equal(await db.collection(name).countDocuments(),0);
            await capture('offline');
        } finally {
            await page.setOfflineMode(false);
        }
    }
    if (tipCase==='--tip-disabled') {
        await db.collection('branches').updateOne({},{$set:{staff_tips_enable:false}});
        await activate('#confirm');
        await page.waitForFunction(()=>document.querySelector('[role=status]').textContent.includes('disabled'));
        assert.equal(writes(),0);
        await capture('disabled');
        await activate('#staff-tip');
        await activate('#remove-tip');
        await total(40);
        await review();
    }
    await activate('#confirm');
    if (retry) {
        await page.waitForFunction(()=>document.querySelector('#confirm').textContent==='Retry same sale');
        await capture('interrupted');
        assert.equal(await db.collection('sales').countDocuments(),1);
        await activate('#confirm');
    }
    await page.waitForSelector('#classic:enabled');
    await capture('ready');
    assert.equal(writes(),retry?2:1);
    const sales=await db.collection('sales').find().toArray();
    assert.equal(sales.length,1);
    const [sale]=sales, base=zero?0:tax?51:tipCase==='--tip-coupon'?36:40;
    if (tipCase==='--tip-coupon') {
        assert.equal(sale.coupon_discount_value,4);
        assert.equal(await db.collection('coupon_redemptions').countDocuments(),1);
    }
    const added=collect && tipCase!=='--tip-disabled';
    assert.equal(sale.tip_amount,tipCase==='--tip-disabled'?0:5);
    assert.equal(sale.tip_in_total,added);
    assert.equal(sale.sales_total,base);
    assert.equal(sale.payment_pending,0);
    assert.equal(sale.payment_status,'Paid');
    assert.deepEqual(sale.multi_payment,{Cash:base+(added?5:0)});
    if (tax) assert.equal(sale.tax,1);
    assert.equal(await db.collection('stocklogs').countDocuments(),1);
    assert.equal((await db.collection('items').findOne({name:'Croissant'})).available_quantity,9);
    assert.equal(await page.$eval('#staff-tip',(el,label)=>el.hidden && el.textContent===label,pack?.lang_tip_title||'Add tip'),true);
    assert.deepEqual(errors,[]);
    console.log('PASS',tipCase,'sale',base,'tip',sale.tip_amount,'cash',sale.multi_payment.Cash,'stock 10 to 9');
    async function activateTab(selector) {
        for (let i=0;i<20;i++) {
            if (await page.evaluate(s=>document.activeElement.matches(s),selector)) return;
            await key('Tab');
        }
        assert.fail('Cannot reach '+selector);
    }
}
