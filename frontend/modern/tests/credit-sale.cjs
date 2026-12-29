const assert=require('node:assert/strict');

module.exports=async function creditSale(page,db,{product='Cro',name='Willow Books',snapshot,shiftId,onShift,restart}={}){
    const initial=await db.collection('sales').countDocuments();
    const press=k=>page.keyboard.press(k);
    const type=text=>page.keyboard.type(text,{delay:26});
    const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:6000});
    const capture=snapshot || (name=>process.env.BOARD && page.screenshot({path:process.env.BOARD+'/'+name+'.png'}));
    const tab=async selector=>{
        for(let i=0;i<25;i++){
            if(await page.evaluate(s=>document.activeElement.matches(s),selector))return;
            await press('Tab');
        }
        throw Error('Cannot reach '+selector);
    };
    const scan=async()=>{
        await press('F2');await type(product);await press('Enter');
        await wait('#kb-save:enabled');
    };
    const review=async()=>{
        await press('F9');await wait('#cash[open]');
    };
    const later=async()=>{
        await wait('#pay-later');await tab('#pay-later');await press('Enter');
        await wait('#credit-cash:focus');
    };
    const receipt=async(paid,due,label)=>{
        await tab('.sandbox-preview');await press('Enter');
        const slip='.sandbox-receipt[open]';
        await wait(slip+' section');
        const amounts=await page.$$eval(slip+' section dl:last-child dd',rows=>rows.map(
            row=>Number(row.textContent.replace(/[^0-9.]/g,''))));
        assert.deepEqual(amounts,[paid,due]);
        assert.equal(await page.$$eval(slip+' footer button',list=>list.length),2);
        await capture(label);
        await page.evaluate(()=>{
            window.originalCreditPrint=window.print;
            window.print=()=>{
                if(document.querySelector('.sandbox-receipt[data-verified-print]'))window.previewVerified=true;
            };
            window.previewVerified=false;
        });
        await tab(slip+' .primary');
        if(paid){
            await enabled(false);
            await press('Enter');
            await page.waitForFunction(()=>document.querySelector('.sandbox-receipt section').hidden);
            assert.equal(await page.evaluate(()=>window.previewVerified),false);
            await enabled(true);
            await press('Enter');await wait(slip+' section');
            assert.equal(await page.evaluate(()=>window.previewVerified),false);
        }
        await press('Enter');
        await page.waitForFunction(()=>window.previewVerified,{timeout:5000});
        await page.evaluate(()=>{
            window.print=window.originalCreditPrint;
            delete window.originalCreditPrint;
            delete window.previewVerified;
        });
        await press('Escape');await wait('#product-query:focus');
    };
    const branches=db.collection('branches'),customers=db.collection('customers'),sales=db.collection('sales');
    assert.equal(await customers.countDocuments({name}),0);
    const branch={branch_name:'Test Bakery'};
    const {currencyCode,currencyDigits}=require('../../../api/src/utils/currency').counterPolicy(await branches.findOne(branch));
    const enabled=async value=>assert.equal((await branches.updateOne(branch,{$set:{module_credit_enable:value}})).matchedCount,1);
    const hidden=async()=>assert.equal(await page.$eval('#pay-later',e=>e.hidden),true);
    await enabled(true);
    await scan();
    await review();await hidden();await press('Escape');
    await enabled(false);
    await press('F3');await wait('#new-name');await type(name);await press('Enter');
    await page.waitForFunction(()=>!document.querySelector('#customer-entry').open);
    const customer=await customers.findOne({name});
    assert.ok(customer);
    await wait('#kb-save:enabled');await review();await hidden();await press('Escape');
    if(shiftId || process.argv.includes('--shift-roundtrip'))
        assert.ok(await page.$eval('#take-payment',el=>el.hidden && el.disabled));
    await enabled(true);
    await customers.updateOne({name},{$set:{creditLimit:10,creditLimitUnit:{amount:10,currencyCode,currencyDigits}}});
    const hints=[],submissions=[];
    const track=req=>{
        if(req.url().endsWith('/keyboard-credit-minimum'))hints.push(req);
        if(new URL(req.url()).pathname==='/sales' && req.method()==='POST')submissions.push(req);
    };
    page.on('request',track);
    await scan();await review();
    assert.equal(hints.length,0,'Ordinary scans and cash review should not check credit');
    const stale=process.argv.includes('--stale-credit');
    const wrongUnit=process.argv.includes('--unit-credit');
    const conflicting=wrongUnit || process.argv.includes('--branch-credit');
    const ledgerRows=db.collection('transaction');
    let otherSale,localDebt;
    if(conflicting){
        const outlet=await branches.findOne(branch);
        const ObjectId=outlet._id.constructor;
        const common={license:outlet.license,customer_id:customer._id,currencyCode,currencyDigits};
        otherSale={...common,_id:new ObjectId(),branch_id:wrongUnit?outlet._id:new ObjectId(),
            currencyCode:wrongUnit?'USD':currencyCode,sale_process:'Add',
            payment_status:'Paid',payment_pending:0,sales_id:'OTHER-RECEIPT-001',_syncMeta:{src:'remote'}};
        localDebt={...common,_id:new ObjectId(),branch_id:outlet._id,sale_id:String(otherSale._id),pending:5};
        await sales.insertOne(otherSale);
        await ledgerRows.insertOne(localDebt);
    }
    try{
        const hintReply=page.waitForResponse(r=>r.url().endsWith('/keyboard-credit-minimum'),{timeout:8000});
        await later();
        const response=await hintReply;
        assert.equal(response.status(),200);
        const minimum=conflicting?75:70;
        assert.deepEqual(await response.json(),{data:{minimum:minimum*100}});
        await page.waitForFunction(value=>document.querySelector('#credit-help').textContent.includes(value),
            {timeout:5000},minimum+'.00');
        assert.equal(hints.length,1);
        assert.equal(submissions.length,0);
        assert.ok(await page.$('#credit-cash:focus'));
        assert.ok(await page.$eval('#confirm',e=>e.disabled));
        await capture('credit-before-entry');
        await type('0');await press('Enter');
        assert.ok(await page.$('#credit-cash:focus[aria-invalid=true]'));
        assert.equal(submissions.length,0);
        await page.keyboard.down('Control');await press('a');await page.keyboard.up('Control');
        if(stale){
            assert.ok(!conflicting);
            await type('70');await press('Enter');await wait('#confirm:focus');
            await customers.updateOne({_id:customer._id},{$set:{creditLimit:5,'creditLimitUnit.amount':5}});
            await press('Enter');
            await wait('#credit-cash:focus[aria-invalid=true]');
            assert.equal(submissions.length,1);
            assert.ok(await page.$eval('#credit-help',el=>el.textContent.includes('75.00')));
            await capture('credit-rechecked');
        }
        console.log('STATE credit minimum before entry',minimum,'server recheck',stale);
        assert.equal(await sales.countDocuments(),initial+Number(conflicting));
        await capture('minimum');
        if(conflicting){
            const minimum=await page.$eval('#credit-help',el=>el.textContent);
            assert.ok(minimum.includes('75.00'),minimum);
            await type('74');await press('Enter');
            assert.ok(await page.$('#credit-cash:focus[aria-invalid=true]'));
            assert.ok(await page.$('#confirm:disabled'));
            assert.equal(await sales.countDocuments(),initial+1);
            await capture('under-limit');
            await page.keyboard.down('Control');await press('a');await page.keyboard.up('Control');
        }
        await type('75');await press('Enter');await wait('#confirm:focus');
        await capture('partial');
        await press('Enter');await page.waitForFunction(()=>!document.querySelector('#cash').open);
        assert.equal(hints.length,1);
        assert.equal(submissions.length,stale?2:1);
        if(conflicting){
            assert.deepEqual(await sales.findOne({_id:otherSale._id}),otherSale);
            assert.deepEqual(await ledgerRows.findOne({_id:localDebt._id}),localDebt);
            assert.equal(await sales.countDocuments(),initial+2);
            console.log('STATE paid in',wrongUnit?'other currency':'other outlet','debt 5 retained, rejected 74, accepted 75 once');
        }
    }finally{
        page.off('request',track);
        if(conflicting){
            await sales.deleteOne({_id:otherSale._id,branch_id:otherSale.branch_id});
            await ledgerRows.deleteOne({_id:localDebt._id,branch_id:localDebt.branch_id});
        }
    }
    if(process.argv.includes('--credit-probes')){
        const payload=JSON.parse(hints[0].postData());
        const probe=change=>page.evaluate(data=>new Promise(resolve=>window.PosnicPro.post({
            url:'sales/keyboard-credit-minimum',data:JSON.stringify(data),timeout:8000,quietStatuses:[400,403,404,409]
        },()=>resolve(200),xhr=>resolve(xhr.status))),{...payload,...change});
        for(const change of [{expectedBranch:'other'},{expectedUser:'other'},{customer:'bad'},
            {currency:'XXX'},{digits:9},{total:-1},{total:0.1},{total:'100'}]){
            assert.equal(await probe(change),409,JSON.stringify(change));
        }
        await enabled(false);
        try{assert.equal(await probe({}),403);}finally{await enabled(true);}
        assert.equal(await sales.countDocuments(),initial+1);
        console.log('STATE rejected 8 invalid credit requests and disabled outlet');
    }
    const first=await sales.findOne({customer_id:customer._id});
    assert.equal(first.payment_status,'Partialy Paid');
    assert.equal(first.partial_balance,75);
    assert.equal(first.payment_pending,5);
    assert.equal(String(first.customer_id),String(customer._id));
    await receipt(75,5,'partial-slip');
    if(shiftId || process.argv.includes('--shift-roundtrip')){
        const writes=[];
        const watch=req=>{if(req.url().endsWith('/keyboard-credit-cash'))writes.push(req.method());};
        page.on('request',watch);
        await page.focus('.kb-extra summary');await press('Enter');
        await wait('#take-payment:enabled');await page.focus('#take-payment');await press('Enter');
        await wait('#bill-number:focus');
        await page.keyboard.down('Control');await press('a');await page.keyboard.up('Control');
        await type(first.sales_id);
        // Simulate a stale pending figure in this isolated shift. Refuse to
        // display a balance and allow retry without retyping the receipt.
        const registers=db.collection('cashregister');
        const original=await registers.findOne({register_status:'Opened'});
        assert.equal(original.register_sales.length,1);
        assert.equal(original.register_sales[0].register_pending,5);
        const setDue=async(from,to)=>assert.equal((await registers.updateOne(
            {_id:original._id,'register_sales.0.register_pending':from},
            {$set:{'register_sales.0.register_pending':to}})).modifiedCount,1);
        const refuseReview=async name=>{
            const refused=page.waitForResponse(r=>r.url().endsWith('/keyboard-credit-review'));
            await press('Enter');
            assert.equal((await refused).status(),409);
            await wait('#balance [role=alert]');
            await wait('#bill-number:focus');
            assert.equal(await page.$eval('#bill-number',el=>el.value),first.sales_id);
            assert.equal(await page.$eval('#balance h3',el=>el.checkVisibility()),false);
            assert.ok(await page.$eval('#balance [role=alert]',el=>el.textContent.trim().length>0));
            assert.deepEqual(writes,[]);
            await capture(name);
        };
        for(const due of [6,5.004]){
            await setDue(5,due);
            try{await refuseReview(due===6?'partial-conflict':'partial-drawer-precision');}
            finally{await setDue(due,5);}
        }
        const transactions=db.collection('transaction');
        const originalEntry=await transactions.findOne({customer_id:customer._id});
        assert.equal(String(originalEntry.sale_id),String(first._id));
        assert.equal(originalEntry.pending,5);
        for(const [name,change] of [['partial-currency',{currencyCode:'USD'}],['partial-precision',{pending:4.999}]]){
            const key={_id:originalEntry._id};
            assert.equal((await transactions.updateOne(key,{$set:change})).modifiedCount,1);
            try{await refuseReview(name);}
            finally{await transactions.replaceOne(key,originalEntry);}
        }
        assert.deepEqual(await transactions.findOne({_id:originalEntry._id}),originalEntry);
        console.log('STATE drawer and ledger disagreements blocked, receipt retained, no cash writes');
        await press('Enter');
        await wait('#balance h3:focus');
        assert.deepEqual(await page.$$eval('#balance dd',els=>els.map(el=>Number(el.textContent.replace(/[^0-9.]/g,'')))),[80,75,5]);
        assert.ok(await page.$('#balance-action[hidden]'));
        assert.ok(await page.$('#balance-notice:not([hidden])'));
        await capture('partial-review');
        await press('Enter');
        await tab('#balance-find');
        await press('Enter');
        await wait('#bill-number:focus');
        assert.equal(await page.$eval('#bill-number',el=>el.value),'');
        assert.equal(await page.$eval('#balance h3',el=>el.textContent),'');
        assert.ok(await page.$('#balance-find[hidden]'));
        await type('UNKNOWN');
        await press('Enter');
        await wait('#balance [role=alert]:not(:empty)');
        await wait('#bill-number:focus');
        assert.ok(await page.$eval('#bill-number',el=>el.selectionStart===0 && el.selectionEnd===el.value.length));
        await type(first.sales_id);
        await press('Enter');
        await wait('#balance h3:focus');
        assert.ok(await page.$('#balance-action[hidden]'));
        assert.ok(await page.$('#balance-amount[hidden]'));
        console.log('STATE keyboard switched receipts, replaced failed lookup and kept payment unavailable');
        await press('Escape');await wait('.kb-extra summary:focus');
        page.off('request',watch);
        assert.deepEqual(writes,[]);
        assert.deepEqual(await sales.findOne({_id:first._id}),first);
        await press('F2');
    }
    await customers.updateOne({name},{$set:{creditLimit:45,creditLimitUnit:{amount:45,currencyCode,currencyDigits}}});
    const nextSale=async(layout)=>{
        await scan();
        await page.keyboard.down('Alt');
        try{await press('c');}finally{await page.keyboard.up('Alt');}
        await wait('#customer-picker input');await type(name);
        await wait('#customer-picker div button');await press('Enter');
        await page.waitForFunction(()=>!document.querySelector('#customer-picker').open);
        await wait('#kb-save:enabled');
        if(!layout){await review();await later();return;}
        await page.select('.layout-choice',layout);
        await page.setViewport(layout==='grid'?{width:360,height:640}:{width:1024,height:768});
        if(await page.$eval('#open-cart',el=>el.offsetWidth>0))await page.tap('#open-cart');
        if(layout==='grid')await page.tap('#review');
        else await press('F9');
        await wait('#cash[open] #pay-later');
        await page.tap('#pay-later');
        await wait('#credit-cash:focus');
    };
    await nextSale();await type('0');
    await press('Enter');await wait('#confirm:focus');await capture('unpaid');
    await press('Enter');await page.waitForFunction(()=>!document.querySelector('#cash').open);
    const second=await sales.findOne({customer_id:customer._id,payment_status:'Unpaid'});
    assert.equal(second.partial_balance,0);
    assert.equal(second.payment_pending,40);
    assert.equal(String(second.customer_id),String(customer._id));
    assert.equal(await sales.countDocuments(),initial+2);
    const ledger=await db.collection('transaction').findOne({customer_id:customer._id});
    assert.equal(ledger.pending,5);
    assert.equal(String(ledger.sale_id),String(first._id));
    if(shiftId || process.argv.includes('--shift-roundtrip')){
        await page.focus('.kb-extra summary');
        await press('Enter');
        await wait('#take-payment:enabled');
        await page.focus('#take-payment');
        await press('Enter');
        await wait('#bill-number:focus');
        assert.equal(await page.$eval('#bill-number',el=>el.value),second.sales_id);
        await press('Escape');
        await wait('.kb-extra summary:focus');
        await press('F2');
    }
    await capture('recorded');
    await receipt(0,40,'unpaid-slip');
    if(shiftId || process.argv.includes('--shift-roundtrip')){
        const register=await db.collection('cashregister').findOne({register_status:'Opened'});
        if(shiftId)assert.equal(String(register._id),shiftId);
        assert.equal(register.register_sales.length,2);
        console.log('STATE credit postings',register.register_sales.map(
            line=>[line.register_amount,line.register_paymentmode]));
        await page.keyboard.down('Alt');
        try{await press('g');}finally{await page.keyboard.up('Alt');}
        await wait('#shift-details');
        const figures=await page.$$eval('#shift-summary dd',rows=>Object.fromEntries(
            rows.map(row=>[row.dataset.shift,Number(row.textContent.replace(/[^0-9.-]/g,''))])));
        await capture('shift-credit');
        assert.equal(figures.expected,175);
        assert.equal(figures.received,75);
        assert.equal(figures.pending,45);
        assert.equal(figures.sales,120);
        await press('Escape');await wait('#product-query:focus');
        if(onShift || process.argv.includes('--late-payment')){
            return require('./later-shift.cjs')(page,db,register,second,capture,onShift,product,restart);
        }
    }
    if(process.argv.includes('--credit-locales')){
        await customers.updateOne({_id:customer._id},{$set:{creditLimit:55,'creditLimitUnit.amount':55}});
        const {languages}=require('../../gulpfile.js/config.js');
        const selection=process.argv.find(arg=>arg.startsWith('--credit-packs='));
        const codes=selection?selection.slice('--credit-packs='.length).split(','):languages;
        assert.ok(codes.length && codes.every(code=>languages.includes(code)));
        const compact=process.argv.includes('--credit-compact');
        const longItem=compact && process.argv.includes('--credit-long-item');
        if(longItem){
            const title='Croissant au beurre · Almond and pistachio gift box · '+
                'வெண்ணெய் குரோசான் · فطيرة اللوز والفستق · Family pack · 12 × 80 g · '+
                'Assorted dark chocolate, vanilla and hazelnut fillings · 包装礼盒 · صندوق هدايا مشكل · BAK-401';
            const updated=await db.collection('items').updateOne({name:'Croissant'},{$set:{name:title}});
            assert.equal(updated.modifiedCount,1);
        }
        const failures=[];
        for(const [index,code] of codes.entries()){
            if(compact)await page.setViewport({width:1366,height:768});
            const pack=require('../../../languages/'+(code==='en'?'_english':code)+'.json');
            await page.evaluate(locale=>localStorage.setItem('language_code',locale),code);
            // Only discard the unsaved fixture basket after checking cancellation.
            let prompt;
            const discard=dialog=>{
                prompt=dialog.type();
                return prompt==='beforeunload'?dialog.accept():dialog.dismiss();
            };
            page.on('dialog',discard);
            try{await page.reload({waitUntil:'domcontentloaded',timeout:20000});}
            finally{page.off('dialog',discard);}
            if(index)assert.equal(prompt,'beforeunload',code);
            await page.waitForSelector('.layout-choice',{visible:true,timeout:20000});
            if(!await page.$('.keyboard-sale'))await page.select('.layout-choice','keyboard');
            await wait('#product-query');
            const layout=compact?(index%2?'modern':'grid'):undefined;
            await nextSale(layout);
            await page.waitForSelector('#credit-help bdi',{visible:true,timeout:6000});
            const state=()=>page.evaluate(locale=>{
                const text=selector=>document.querySelector(selector).textContent.trim();
                const amount=new Intl.NumberFormat(locale,{style:'currency',currency:'INR'}).format(30);
                const fits=['#cash','#pay-later','#confirm','#credit-help'].every(selector=>{
                    const el=document.querySelector(selector);
                    return el.scrollWidth<=el.clientWidth+1;
                });
                return {amount,full:text('#pay-later'),label:text('#credit-review label'),
                    hint:text('#credit-help'),action:text('#confirm'),fits};
            },code);
            assert.equal(await page.evaluate(()=>document.documentElement.lang),code);
            assert.ok(await page.$('#credit-cash:focus'));
            const info=await state();
            assert.equal(info.label,pack.lang_modern_cash_today,code);
            assert.equal(info.full,pack.lang_modern_pay_full,code);
            assert.equal(info.hint,pack.lang_modern_minimum+' · '+info.amount,code);
            assert.equal(info.action,pack.lang_modern_record_due,code);
            assert.ok(info.fits,code);
            await type('2');
            assert.equal((await state()).hint,pack.lang_modern_exceeded+' '+info.hint,code);
            assert.ok(await page.$('#confirm:disabled'));
            assert.ok((await state()).fits,code);
            await capture('minimum-'+code);
            await type('9');
            assert.ok(await page.$('#confirm:disabled'));
            await press('Backspace');await press('Backspace');await type('30');
            assert.ok(await page.$('#confirm:enabled'),code);
            assert.ok(await page.$('#credit-cash:focus'),code);
            assert.equal((await state()).action,pack.lang_modern_partial,code);
            assert.ok((await state()).fits,code);
            if(compact){
                for(const [width,height] of [[1024,768],[360,640],[320,568],[640,360]]){
                    await page.setViewport({width,height});
                    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
                    assert.equal(await page.$eval('#credit-cash:focus',el=>el.value),'30');
                    const clipped=await page.evaluate(()=>{
                        const cash=document.querySelector('#cash');
                        const problems=[];
                        const fields=['#credit-cash','#credit-help','#confirm','#cancel'];
                        const totals=cash.querySelectorAll('[data-tender]');
                        if(totals.length!==6)problems.push('missing totals');
                        for(const selector of [...fields,...totals]){
                            const el=typeof selector==='string'?cash.querySelector(selector):selector;
                            const rect=el.getBoundingClientRect();
                            const area=el.closest('dl, .tender-methods')?.getBoundingClientRect();
                            if((area && (rect.top<area.top-1 || rect.bottom>area.bottom+1)) ||
                                rect.left<0 || rect.right>innerWidth || rect.top<0 || rect.bottom>innerHeight ||
                                !el.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2)) ||
                                el.scrollWidth>el.clientWidth+1)problems.push(typeof selector==='string'?selector:el.textContent);
                        }
                        if(cash.scrollWidth>cash.clientWidth+1)problems.push('dialog');
                        return problems;
                    });
                    await capture('credit-'+code+'-'+width);
                    if(clipped.length)failures.push([code,layout,width,...clipped]);
                    console.log('STATE compact',code,layout,width,clipped.join(',')||'visible');
                }
                await page.setViewport({width:320,height:568});
                await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
                const pos=()=>page.$eval('#cash dl',el=>el.scrollTop);
                const atEnd=await pos();
                if(longItem)assert.ok(atEnd>1,'The long bill must actually scroll at 320px');
                if(atEnd>1){
                    await press('PageUp');
                    assert.ok((await pos())<atEnd);
                    for(let i=0;i<10 && (await pos())>0;i++)await press('PageUp');
                    assert.equal(await pos(),0);
                    if(longItem)await capture('bill-up-'+code);
                    for(let i=0;i<10 && (await pos())<atEnd;i++)await press('PageDown');
                    assert.equal(await pos(),atEnd);
                    assert.equal(await page.$eval('#credit-cash:focus',el=>el.value),'30');
                    console.log('STATE credit keyboard scrolling',code);
                }
                if(index===codes.length-1 && process.argv.includes('--credit-tap-save')){
                    assert.deepEqual(failures,[]);
                    await page.tap('#confirm');
                    await page.waitForFunction(()=>!document.querySelector('#cash').open,{timeout:10000});
                    assert.equal(await sales.countDocuments(),initial+3);
                    const saved=await sales.findOne({customer_id:customer._id,
                        _id:{$nin:[first._id,second._id]}});
                    assert.equal(saved.payment_status,'Partialy Paid');
                    assert.equal(saved.partial_balance,30);
                    assert.equal(saved.payment_pending,10);
                    const debt=await ledgerRows.findOne({customer_id:customer._id,sale_id:{$in:[saved._id,String(saved._id)]}});
                    assert.equal(debt.pending,10);
                    const drawer=await db.collection('cashregister').findOne({register_status:'Opened'});
                    assert.equal(drawer.register_sales.length,3);
                    assert.equal(drawer.register_sales[2].register_amount,30);
                    assert.equal(drawer.register_sales[2].register_paymentmode,'Cash');
                    await capture('saved-'+code);
                    console.log('STATE compact saved',code,layout,'one receipt 30 cash and 10 due');
                    return;
                }
                await page.tap('#cancel');
                await page.waitForFunction(()=>!document.querySelector('#cash').open,{timeout:3000});
            }else{
                await press('Escape');
                await wait('#product-query:focus');
            }
            assert.equal(await sales.countDocuments(),initial+2);
            console.log('STATE credit locale',code,'verified minimum, refusal, correction and cancel');
        }
        assert.deepEqual(failures,[]);
        return;
    }
    await nextSale();
    const help=text=>page.waitForFunction(value=>document.querySelector('#credit-help').textContent.includes(value),
        {timeout:5000},text);
    await help('No credit available');
    await type('0');await press('Enter');
    assert.ok(await page.$('#credit-cash:focus[aria-invalid=true]'));
    assert.ok(await page.$('#confirm:disabled'));
    await capture('no-room');
    const full=async()=>{await tab('#pay-later');await press('Enter');};
    await full();
    await customers.updateOne({_id:customer._id},{$set:{creditLimit:85,'creditLimitUnit.amount':85}});
    if(process.argv.includes('--credit-probes')){
        await enabled(false);
        try{
            await later();await help('Unavailable');
            assert.ok(await page.$('#credit-cash:focus'));
            await full();
        }finally{await enabled(true);}
        await page.evaluate(()=>{
            const client=window.PosnicPro,original=client.post;
            client.post=function(options,success,fail){
                if(options.url!=='sales/keyboard-credit-minimum')return original.call(this,options,success,fail);
                client.post=original;
                return original.call(this,options,result=>{window.releaseHint=()=>success(result);},fail);
            };
        });
        await later();await help('Loading');
        await page.waitForFunction(()=>typeof window.releaseHint==='function',{timeout:5000});
        await full();
        await page.evaluate(()=>window.releaseHint());
        assert.ok(await page.$('#cash[open] #credit-cash'));
        assert.equal(await page.$eval('#credit-cash',e=>e.getClientRects().length),0);
        console.log('STATE failed hint and delayed reply after changing payment handled');
    }
    await later();await help('Enter 0');
    // A branch change between review and confirmation must not save a receipt.
    await type('0');await press('Enter');await wait('#confirm:focus');
    await enabled(false);
    await press('Enter');await page.waitForFunction(()=>!document.querySelector('#cash').open);
    await wait('#kb-save:enabled');
    assert.equal(await page.$eval('#choose-customer',e=>e.textContent),name);
    assert.equal(await sales.countDocuments(),initial+2);
    console.log('STATE credit limit corrected, partial 75 due 5, unpaid 40, exactly two receipts');
};
