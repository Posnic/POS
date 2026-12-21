const assert=require('node:assert/strict');

function languagePack(mode) {
    const language=/^--wallet-debt-(?:replica|retry|balance-split)-(?:touch-)?(ta|ar)$/.exec(mode)?.[1];
    return language && require('../../../languages/'+language+'.json');
}

const opening=mode=>mode.includes('full')?60:15;
exports.seed=async(db,mode)=>{
    await require('./barcode.cjs').seed(db,10);
    if (process.env.CHECK_HANDOFF_ITEMS) {
        await db.collection('users').updateOne({username:'bakery'},{$set:{
            'access.item':{read:true,write:process.env.CHECK_HANDOFF_ITEMS==='1'},
            ...(process.env.CHECK_HANDOFF_PRINT==='1' || process.env.CHECK_THEME_KEYS==='1'?
                {'access.branch':{read:true,write:true}}:{}),
            ...(process.env.CHECK_THEME_KEYS==='restricted'?{usertype:'cashier','access.branch':{read:false,write:false}}:{}),
            ...(process.env.CHECK_HANDOFF_RECEIVING==='1'?{'access.receiving':{read:true,write:true}}:{})
        }});
    }
    const customer=await db.collection('customers').findOne({name:'Test customer'});
    const amount=opening(mode);
    if(process.env.POSNIC_WALLET_POINTS){
        await db.collection('customers').updateOne({_id:customer._id},{$set:{'loyalty.points':20}});
        await db.collection('loyalty_config').insertOne({license:customer.license,branch_id:customer.branch_id,
            enabled:true,earn_points:1,earn_amount:10});
    }
    if(mode.startsWith('--wallet-debt-replica')){
        // This is the post-sync state verified in bharat-sync.integration.cjs.
        await db.collection('sales').insertOne({
            license:customer.license,branch_id:customer.branch_id,customer_id:customer._id,
            customer_name:customer.name,sales_id:'BILL-REMOTE',sale_process:'Add',sales_total:40,
            payment_status:'Partialy Paid',partial_check:'true',partial_balance:12,payment_pending:28,
            updated_date:new Date(),date:new Date()
        });
        await db.collection('users').updateOne({username:'bakery'},{$set:{'access.branch':{read:true,write:true}}});
    }
    if(mode.includes('-seller-')){
        const team=require('../../../api/src/services/sales-team');
        const scope=team.scope(customer.license,customer.branch_id);
        await db.collection('branches').updateOne({_id:customer.branch_id},{$set:{sales_team_enable:true}});
        await team.change(db,scope,{action:'person',revision:0,name:'Meena',code:'S014'},customer._id);
        await team.change(db,scope,{action:'rules',revision:1,mode:'required'},customer._id);
    }
    if(mode==='--wallet-debt-collect'){
        const template=require('node:fs').readFileSync(require.resolve('../../../api/src/json/print_standard_html.txt'),'utf8');
        await db.collection('branches').updateOne({_id:customer.branch_id},
            {$set:{print_width:'80',thermal_body_print:template}});
    }
    if(mode==='--wallet-split' || mode.startsWith('--wallet-debt-balance-split')){
        await db.collection('branches').updateOne({_id:customer.branch_id},{$set:{enable_multi_payment:true}});
        await db.collection('payment_method').insertOne({
            license:customer.license,branch_id:customer.branch_id,payment_field:'Card',payment_value:'Card',enabled:true
        });
    }
    await db.collection('customers').updateOne({_id:customer._id},{$set:{partial_balance:true,balance:amount,creditLimit:mode==='--wallet-debt-replica-full'?28:mode.startsWith('--wallet-debt-replica')||mode==='--wallet-debt-unpaid'||mode.startsWith('--wallet-debt-balance')||mode.startsWith('--wallet-debt-collect')?40:mode==='--wallet-limit-classic'?19:20}});
    await db.collection('transaction').insertOne({customer_id:customer._id,customer_name:customer.name,
        license:customer.license,branch_id:customer.branch_id,type:'in',amount,pending:0,updated_date:new Date()});
};

async function checkRefundSummary(page,db,sale,capture){
    const writes=[];
    page.on('request',request=>{
        if(new URL(request.url()).pathname==='/sales/modern/return-record')writes.push(request.method());
    });
    const openCart=!await page.$eval('#find-return',el=>!!el.offsetWidth);
    if(openCart)await page.click('#open-cart');
    await page.click('#find-return');
    await page.type('#refund-number',sale.sales_id);
    await page.keyboard.press('Enter');
    const arabic=await page.evaluate(()=>document.documentElement.dir==='rtl');
    const pack=arabic?require('../../../languages/ar.json'):null;
    await page.waitForFunction(message=>document.querySelector('#refund p').innerText.includes(message),
        {},pack?.lang_modern_return_due||'Sales history');
    await capture('return-summary');
    assert.ok(await page.$eval('#refund h2 bdi',el=>{
        const range=document.createRange();
        range.selectNodeContents(el);
        return range.getClientRects().length===1 && getComputedStyle(el).direction==='ltr';
    }),'The receipt reference stays together');
    const text=await page.$eval('#refund section',el=>el.innerText);
    const due=pack?.lang_balance_due_2||'Balance due';
    assert.ok(text.includes(pack?.lang_sale_total||'Sale total')&&text.includes('40.00'),text);
    if(sale.payment_pending){
        assert.ok(text.includes(due)&&text.includes(sale.payment_pending.toFixed(2)),text);
    }else assert.ok(!text.includes(due));
    for(const [method,value] of Object.entries(sale.multi_payment||{})){
        const label=pack?.['lang_'+method.toLowerCase()]||method;
        if(value>0)assert.ok(text.includes(label)&&text.includes(value.toFixed(2)),text);
    }
    assert.ok(await page.$eval('#refund section',el=>el.scrollWidth<=el.clientWidth+1&&
        el.scrollHeight<=el.clientHeight+1),'Payment amounts visible together');
    assert.equal(await page.$('#refund input'),null);
    assert.equal(await page.$eval('#refund .primary',el=>el.hidden),true);
    await page.keyboard.press('Enter');
    await page.waitForSelector('#refund',{hidden:true,timeout:3000});
    if(openCart)await page.click('#back-products');
    assert.deepEqual(writes,[]);
    assert.deepEqual(await db.collection('sales').findOne({_id:sale._id}),sale);
    assert.equal(await db.collection('stocklogs').countDocuments(),1);
    console.log('PASS read-only return payment summary',text.replace(/\s+/g,' '));
}

async function holdLookup(page,term){
    await page.evaluate(term=>{
        const get=PosnicPro.get;
        PosnicPro.get=function(params,done,fail){
            if(params.url!=='items/getOnlineItemsAjaxList' || params.data.query!==term)
                return get.apply(this,arguments);
            PosnicPro.get=get;
            return get.call(this,params,response=>{
                window.resumeLookup=()=>{
                    delete window.resumeLookup;
                    done(response);
                };
            },fail);
        };
    },term);
    await page.keyboard.type(term,{delay:95});
    await page.waitForFunction(()=>typeof window.resumeLookup==='function',{timeout:6000});
}

async function interruptedPick(page,capture){
    await page.focus('#product-query');
    await holdLookup(page,'Croiss');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');
    assert.equal(await page.$eval('#product-query',el=>el.value),'');
    await page.keyboard.type('Sourd',{delay:95});
    await page.waitForFunction(()=>document.querySelector('.shelf button')?.innerText.includes('Sourdough'),{timeout:6000});
    await page.keyboard.press('Enter');
    await page.waitForFunction(()=>document.querySelector('output').textContent.endsWith('85.00'),{timeout:6000});
    await page.evaluate(()=>window.resumeLookup());
    await capture('modern-picked');
    const state=await page.evaluate(()=>({
        names:[...document.querySelectorAll('.lines .line-heading b')].map(el=>el.textContent),
        qty:document.querySelector('.lines [role=spinbutton]')?.getAttribute('aria-valuenow'),
        total:document.querySelector('output').textContent.trim(),
        focus:document.activeElement.id,query:document.querySelector('#product-query').value
    }));
    console.log('Modern interrupted pick',JSON.stringify(state));
    assert.deepEqual(state.names,['Sourdough']);
    assert.equal(state.qty,'1');
    assert.match(state.total,/85\.00$/);
    assert.equal(state.focus,'product-query');
    assert.equal(state.query,'');
    await page.click('.lines button[aria-label="Decrease Sourdough"]');
    await page.waitForFunction(()=>!document.querySelector('.lines > div') &&
        document.querySelector('output').textContent.endsWith('0.00'),{timeout:4000});
    assert.equal(await page.evaluate(()=>document.activeElement.id),'product-query','Modern focus after removal');
}

exports.exercise=async options=>{
    const {page,db,walletCase,capture,writes,errors,classicScan}=options;
    const debt=['--wallet-credit-classic','--wallet-limit-classic'].includes(walletCase)?20:0;
    const limit=walletCase==='--wallet-limit-classic';
    const start=opening(walletCase),wallet=limit?0:Math.min(40,start);
    try {
        if(classicScan){
            if(process.env.CHECK_COMPLETION==='1') await require('./completion.cjs').start(page,capture);
            if(walletCase.includes('multi'))await page.evaluate(()=>PosnicPro.local.set('enable_multi_payment','enable'));
            await require('./loyalty.cjs').review({...options,loyaltyCase:'--loyalty-off-classic'});
            const state=()=>page.evaluate(()=>Object.fromEntries(['wallet_balance','Partial_amount','sales_new_customer_partial_balance','customer_current_balance','tendered_amount'].map(id=>{
                const el=document.getElementById(id);
                return [id,[el.value,el.checked,el.disabled]];
            })));
            console.log('Before',JSON.stringify(await state()));
            await page.waitForSelector('label[for=wallet_balance]',{visible:true,timeout:5000});
            if(!limit){
                await page.click('label[for=wallet_balance]');
                await page.waitForFunction(()=>document.querySelector('#wallet_balance').checked);
            }
            if(debt){
                await page.click('#Partial_amount',{clickCount:3});
                await page.keyboard.type('20');
                await page.waitForFunction(v=>Number(document.querySelector('#tendered_amount').value)===v,{},20-wallet);
            }
            if(debt)await page.waitForFunction(v=>Number(document.querySelector('.balanceDue').textContent)===v,{},debt);
            assert.equal(await page.$eval('#tendered_payment',el=>Number(el.textContent)),40-wallet-debt);
            assert.equal(await page.$eval('#tendered_amount',el=>Number(el.value)),40-wallet-debt);
            if(walletCase.includes('multi')){
                const amounts=await page.$$eval('.payment-amount-input',els=>els.map(el=>Number(el.value)));
                console.log('Tenders',amounts);
                assert.ok(amounts.length);
                assert.equal(amounts.reduce((a,b)=>a+b,0),40-wallet);
            }
            if(process.env.CHECK_TENDER==='1') await require('./tender.cjs')(options);
            await capture('wallet');
            console.log('After',JSON.stringify(await state()));
            await page.evaluate(()=>{
                const notify=PosnicPro.alert;
                window.completionNotices=[];
                PosnicPro.alert=function(type,message){
                    if(type==='success' && $('#newsalespage').is(':visible')) window.completionNotices.push(message);
                    return notify.apply(this,arguments);
                };
            });
            const reply=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales' && r.request().method()==='POST');
            await page.click('#save_btn');
            const response=await reply;
            console.log('HTTP',response.status());
            if(walletCase==='--wallet-limit-classic'){
                console.log('Saved sales',await db.collection('sales').countDocuments());
                assert.equal(response.status(),400);
                assert.match((await response.json()).message,/Credit limit exceeded/);
                for(const name of ['sales','stocklogs','wallet_checkouts'])
                    assert.equal(await db.collection(name).countDocuments(),0);
                assert.equal(await db.collection('transaction').countDocuments(),1);
                assert.equal((await db.collection('customers').findOne({name:'Test customer'})).balance,15);
                await page.waitForFunction(()=>[...document.querySelectorAll('.jq-toast-single')].some(el=>
                    el.textContent.includes('Credit limit exceeded') && Number(getComputedStyle(el).opacity)===1 &&
                    el.getBoundingClientRect().width>0));
                await capture('limit');
                console.log('PASS server price enforced before stock');
                return;
            }
            assert.equal(response.status(),200);
            await page.waitForSelector('.sale-done-primary',{visible:true});
            await capture('sale-complete');
            assert.deepEqual(await page.evaluate(()=>window.completionNotices),[],
                'The visible sale completion card must not also announce a success toast');
        } else {
            if(process.env.CHECK_HANDOFF_PICK==='1') await interruptedPick(page,capture);
            await modern(options,wallet);
            if(walletCase.startsWith('--wallet-debt'))return;
            if(['--wallet-stale','--wallet-race'].includes(walletCase)) return;
        }
        await capture('result');
        const sales=await db.collection('sales').find().toArray();
        const sale=sales[0];
        const buyer=await db.collection('customers').findOne({name:'Test customer'});
        const entries=await db.collection('transaction').find({type:'out'}).toArray();
        const stock=await db.collection('stocklogs').countDocuments();
        console.log('Saved',JSON.stringify({sales:sales.length,stock,wallet:sale?.wallet_amount,
            cash:sale?.multi_payment,status:sale?.payment_status,paid:sale?.partial_balance,
            due:sale?.payment_pending,balance:buyer.balance,ledger:entries.map(e=>[e.amount,e.pending])}));
        assert.equal(sales.length,1);
        assert.equal(stock,1);
        assert.equal(writes(),walletCase==='--wallet-retry'?2:1);
        assert.equal(sale.sales_total,40);
        assert.equal(sale.wallet_amount,wallet);
        assert.equal(sale.multi_payment.Wallet,wallet);
        assert.equal(await db.collection('wallet_checkouts').countDocuments(),0);
        assert.equal((await db.collection('items').findOne({name:'Croissant'})).available_quantity,9);
        assert.equal(sale.payment_status,debt?'Partialy Paid':'Paid');
        assert.equal(sale.payment_pending,debt);
        if(walletCase==='--wallet-split' && await page.evaluate(()=>!!window.electronAPI)){
            assert.deepEqual(await page.evaluate(()=>electronAPI.preferences.get('test-drawer-events')),[String(sale._id),'pulse']);
            console.log('PASS split wallet, card and cash opens once');
        }
        if(walletCase==='--wallet-split')assert.deepEqual(sale.multi_payment,{Cash:5,Card:20,Wallet:15});
        else assert.equal(sale.multi_payment?.Cash||0,40-wallet-debt);
        assert.equal(buyer.balance,start-wallet);
        assert.equal(entries.length,1);
        assert.equal(String(entries[0].sale_id),String(sale._id));
        assert.equal(entries[0].amount,wallet);
        assert.equal(entries[0].pending,debt);
        if(classicScan && process.env.CHECK_COMPLETION==='1') await require('./completion.cjs').check(page,capture,sale,db);
        if(classicScan && process.env.CHECK_COMPLETION==='classic'){
            assert.ok(await page.$eval('#newsalespage',panel=>{
                const group=panel.querySelector('.sale-done-print');
                const bounds=group.getBoundingClientRect();
                return !document.body.classList.contains('posnic-workspace') && bounds.width>0 &&
                    !document.querySelector('#render_amount').offsetWidth &&
                    [...group.querySelectorAll('.btn')].every(button=>{
                        const r=button.getBoundingClientRect();
                        return r.left>=bounds.left-1 && r.right<=bounds.right+1 && r.width>0;
                    });
            }),'Classic keeps all three receipt actions inside the panel');
        }
        if(process.env.POSNIC_TEST_EXCHANGE_SETTLE==='wallet')
            return require('./wallet-exchange.cjs')({...options,sale,buyer,errors});
        if(['--wallet-full','--wallet-part','--wallet-touch'].includes(walletCase))
            await require('./wallet-return.cjs')({...options,sale,buyer});
        if(walletCase==='--wallet-split'){
            await page.setViewport({width:390,height:768});
            await checkRefundSummary(page,db,sale,capture);
        }
        assert.deepEqual(errors,[]);
        console.log('PASS',walletCase);
    }catch(error){
        await capture('failure').catch(()=>{});
        throw error;
    }
};

async function modern({page,db,walletCase:mode,capture,key,mobileScan:touch,writes},wallet){
    const activate=async selector=>{
        if(touch)return page.tap(selector);
        for(let i=0;i<55;i++){
            if(await page.evaluate(s=>document.activeElement.matches(s),selector))return key('Enter');
            await key('Tab');
        }
        assert.fail('Unreachable '+selector);
    };
    await page.focus('#product-query');
    if(process.env.CHECK_RECEIPT_LANGUAGE==='1'){
        await require('./receipt-language.cjs')({page,capture,key,touch,pack:languagePack(mode)});
    }
    if(process.env.CHECK_HEADER==='1'){
        await require('./header.cjs')({page,capture,key,touch,pack:languagePack(mode)});
    }
    if(process.env.CHECK_SEARCH_GUIDE==='1'){
        await require('./search-guide.cjs')({page,capture,key,touch,pack:languagePack(mode)});
    }
    const pendingSearch=process.env.CHECK_PENDING_SEARCH;
    if(pendingSearch==='1' || pendingSearch==='direct'){
        const direct=pendingSearch==='direct';
        for(const interruption of direct?['none']:['escape','window','keyboard']){
            await page.evaluate(()=>{
                const get=PosnicPro.get;
                PosnicPro.get=function(params,done,fail){
                    if(params.url!=='items/getOnlineItemsAjaxList' || params.data.query!=='Croiss')
                        return get.apply(this,arguments);
                    PosnicPro.get=get;
                    return get.call(this,params,response=>{
                        window.releaseMatch=()=>done(response);
                    },fail);
                };
            });
            await page.keyboard.type('Croiss');
            await page.waitForFunction(()=>!!window.releaseMatch);
            await key('Enter');
            if(interruption==='keyboard'){
                await key('Tab');
                assert.equal(await page.$eval('#product-query',el=>el===document.activeElement),false);
                await page.keyboard.down('Shift');
                await key('Tab');
                await page.keyboard.up('Shift');
                assert.equal(await page.$eval('#product-query',el=>el===document.activeElement),true);
            }else if(interruption==='window'){
                // Synthetic blur keeps this test away from the user's desktop.
                await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
            }else if(interruption==='escape'){
                await key('Escape');
            }
            await page.evaluate(()=>{window.releaseMatch();delete window.releaseMatch;});
            if(direct){
                await page.waitForSelector('#review:enabled');
                await capture('pending-direct');
                break;
            }
            await page.waitForFunction(()=>document.querySelector('.shelf button') || !document.querySelector('#review').disabled);
            await capture('pending-'+interruption);
            const state=await page.evaluate(()=>({
                term:document.querySelector('#product-query').value,
                choices:document.querySelectorAll('.shelf button').length,
                empty:document.querySelector('#review').disabled
            }));
            console.log('After interruption',interruption,state);
            if(interruption==='escape'){
                assert.equal(state.term,'');
                assert.ok(state.choices>1 && state.empty);
            }else{
                assert.deepEqual(state,{term:'Croiss',choices:1,empty:true});
            }
            if(interruption==='window') await key('Escape');
        }
        if(!direct) await key('Enter');
    }else{
        await page.keyboard.type('5011397027414');
        await key('Enter');
    }
    await page.waitForSelector('#review:enabled');
    if(touch){
        await page.setViewport({width:390,height:768,hasTouch:true});
        await page.tap('#open-cart');
    }
    await activate('#choose-customer');
    await page.type('#customer-picker input','Test');
    const target='#customer-picker [aria-label="Test customer"]';
    await page.waitForSelector(target,{visible:true});
    await activate(target);
    await page.waitForSelector('#review:enabled');
    if(mode.startsWith('--wallet-debt')){
        assert.equal(await page.$eval('#review',el=>el.textContent),languagePack(mode)?.lang_modern_review_options || 'Review payment options');
        await capture('options');
    }
    if(mode.includes('-seller-')){
        await page.waitForFunction(()=>document.querySelector('#seller-selection select')?.options.length===2);
        if(mode.endsWith('touch'))await page.setViewport({width:320,height:768,hasTouch:true});
        await activate('#review');
        await page.waitForSelector('#seller-selection dialog[open]');
        if(mode.endsWith('touch')){
            const contrast=require('./contrast.cjs');
            const presets=await page.evaluate(()=>Object.keys(PosnicPro.themeManager.presets));
            for(const preset of [...presets,'custom','default']){
                await page.evaluate(async preset=>{
                    document.documentElement.dir=preset==='custom'?'rtl':'ltr';
                    PosnicPro.themeManager.applyTheme({preset,overrides:preset==='custom'
                        ?{primaryColor:'#006455',bodyBg:'#edf5f1',fontSize:17}:{}});
                    await document.fonts.ready;
                },preset);
                for(const selector of ['.seller-picker p','.seller-picker small','.seller-picker > div button','.seller-picker select']){
                    const ratio=await contrast(page,selector);
                    assert.ok(ratio>=4.5,preset+' '+selector+' contrast '+ratio);
                }
                assert.ok(await page.$eval('.seller-picker',el=>{
                    const box=el.getBoundingClientRect();
                    return box.left>=0 && box.right<=innerWidth && box.bottom<=innerHeight &&
                        el.scrollWidth<=el.clientWidth+1 && [...el.querySelectorAll('button:not([hidden]),select,input')]
                            .every(control=>control.offsetHeight>=44);
                }),preset+' seller bounds');
                if(['dark','custom'].includes(preset))await capture('seller-'+preset);
            }
            console.log('PASS 320px seller dialog bounds, contrast and targets',presets.length,'presets plus custom RTL');
        }
        assert.equal(await db.collection('sales').countDocuments(),0);
        await capture('required');
        await page.keyboard.type('S014');
        await key('Enter');
        await page.waitForFunction(()=>document.querySelector('#seller-selection select').value==='S014');
        await capture('seller');
    }
    await activate('#review');
    if(mode.includes('-seller-'))assert.match(await page.$eval('#cash p',el=>el.textContent),/Meena/);
    await page.waitForSelector('#use-wallet',{visible:true});
    assert.equal(await page.$eval('#use-wallet',el=>el.getAttribute('aria-pressed')),'false');
    await capture('offer-wallet');
    if(mode.startsWith('--wallet-debt')) return credit({page,db,mode,capture,activate,key,writes});
    await activate('#use-wallet');
    if(mode==='--wallet-full'){
        await activate('#use-wallet');
        assert.equal(await page.$eval('#cash dd:last-child',el=>el.textContent),'₹40.00');
        await activate('#use-wallet');
        await key('Escape');
        await activate('#review');
        assert.equal(await page.$eval('#use-wallet',el=>el.getAttribute('aria-pressed')),'false');
        await activate('#use-wallet');
    }
    assert.equal(await page.$eval('#change-panel',el=>el.hidden),wallet===40);
    if(mode==='--wallet-retry'){
        assert.equal(await page.$eval('#cash-given',el=>el.value),'25.00');
        await page.focus('#cash-given');
        await page.keyboard.type('30');
        assert.match(await page.$eval('#change-result',el=>el.textContent),/₹5[.]00/);
        await activate('#use-wallet');
        assert.ok(await page.$eval('#confirm',el=>el.disabled));
        assert.match(await page.$eval('#change-result',el=>el.textContent),/Balance due · ₹10[.]00/);
        await activate('#use-wallet');
    }
    await capture('wallet');
    const details=await page.$eval('#cash',el=>({
        amounts:[...el.querySelectorAll('dd[data-tender]')].map(dd=>dd.textContent),
        fits:el.scrollWidth<=el.clientWidth+1
    }));
    assert.deepEqual(details,{amounts:[40,wallet,40-wallet].map(v=>'₹'+v+'.00'),fits:true});
    assert.equal(writes(),0);
    if(mode==='--wallet-split'){
        await activate('#split-toggle');
        await page.keyboard.type('20');
        assert.equal(await page.$eval('#cash-given',el=>el.value),'5.00');
        await page.focus('#cash-given');
        await page.keyboard.type('10');
        assert.match(await page.$eval('#change-result',el=>el.textContent),/₹5[.]00/);
        await capture('three-methods');
    }
    if(mode==='--wallet-stale'){
        await db.collection('customers').updateOne({name:'Test customer'},{$set:{balance:10}});
        await activate('#confirm');
        await page.waitForFunction(()=>document.querySelector('[role=status]').textContent.includes('Wallet or total changed'));
        assert.equal(writes(),0);
        assert.equal(await db.collection('sales').countDocuments(),0);
        assert.equal(await db.collection('stocklogs').countDocuments(),0);
        await capture('stale');
        console.log('PASS changed wallet stopped payment');
        return;
    }
    await activate('#confirm');
    if(mode==='--wallet-race'){
        await page.waitForFunction(()=>document.querySelector('[role=status]').textContent.includes('Check the customer wallet'));
        assert.equal(writes(),1);
        assert.equal(await db.collection('sales').countDocuments(),0);
        assert.equal(await db.collection('stocklogs').countDocuments(),0);
        assert.equal(await db.collection('wallet_checkouts').countDocuments(),0);
        await capture('rejected');
        console.log('PASS changed ledger stopped sale before stock');
        return;
    }
    if(mode==='--wallet-retry'){
        await page.waitForFunction(()=>document.querySelector('#confirm').textContent==='Retry same sale');
        assert.ok(await page.$eval('#use-wallet',b=>b.disabled));
        assert.ok(await page.$eval('#cash-given',b=>b.disabled && b.value==='30'));
        await capture('uncertain');
        await activate('#confirm');
    }
    await page.waitForFunction(()=>document.querySelector('[role=status]').textContent.includes('Sale recorded · Wallet'));
}

async function credit({page,db,mode,capture,activate,key,writes}){
    const unpaid=mode.endsWith('unpaid'), split=mode==='--wallet-debt-touch', retry=mode.startsWith('--wallet-debt-retry');
    const limit=mode.endsWith('limit');
    const legacy=mode==='--wallet-debt-balance-legacy';
    const cash=legacy?12.01:unpaid?0:split?5:mode.startsWith('--wallet-debt-balance')||mode.startsWith('--wallet-debt-collect')?12:20, wallet=split?15:0, due=legacy?27.99:40-cash-wallet;
    if(mode==='--wallet-debt'){
        await activate('#pay-later');
        await page.keyboard.type('15');
        await activate('#pay-later');
        assert.equal(await page.$eval('#confirm',el=>el.textContent),'Confirm cash');
        await key('Escape');
        await activate('#review');
        assert.ok(await page.$eval('#credit-review',el=>el.hidden));
        assert.equal(writes(),0);
    }
    if(split)await activate('#use-wallet');
    await activate('#pay-later');
    assert.ok(await page.$eval('#change-panel',el=>el.hidden));
    assert.ok(await page.$eval('#confirm',el=>el.disabled));
    await page.keyboard.type('40');
    assert.ok(await page.$eval('#confirm',el=>el.disabled));
    await capture('invalid');
    await key('Backspace');
    await key('Backspace');
    await page.keyboard.type(String(limit?19:cash));
    await capture('review');
    const pack=languagePack(mode);
    const visibleCredit=async()=>page.$eval('#cash',dialog=>{
        const body=dialog.querySelector('.tender-body').getBoundingClientRect();
        const box=dialog.getBoundingClientRect();
        return ['#cash-title','#credit-cash','#credit-help','#cancel','#confirm'].every(selector=>{
            const el=dialog.querySelector(selector),rect=el.getBoundingClientRect();
            const area=el.closest('.tender-body') ? body : box;
            return rect.top>=Math.max(0,area.top)-1 && rect.bottom<=Math.min(innerHeight,area.bottom)+1 &&
                rect.left>=box.left && rect.right<=box.right && el.scrollWidth<=el.clientWidth+1;
        });
    });
    const checkMinimum=async amount=>{
        const price=await page.evaluate(value=>new Intl.NumberFormat(document.documentElement.lang,
            {style:'currency',currency:'INR'}).format(value),amount);
        await page.waitForFunction(expected=>document.activeElement.id==='credit-cash' &&
            document.querySelector('#credit-help').textContent.includes(expected),{timeout:8000},price);
        const hint=await page.$eval('#credit-help',el=>el.textContent);
        assert.ok(hint.includes(price),hint);
        if(pack) assert.equal(hint,pack.lang_modern_exceeded+' '+pack.lang_modern_minimum+' · '+price);
        assert.ok(await page.$eval('#credit-cash',el=>el.getAttribute('aria-invalid')==='true' &&
            el.selectionStart===0 && el.selectionEnd===el.value.length));
        assert.ok(await page.$eval('#confirm',el=>el.disabled));
        assert.ok(await page.$eval('#cash',el=>el.open && el.scrollWidth<=el.clientWidth+1));
        console.log('PASS focused refusal',hint);
    };
    if(mode.startsWith('--wallet-debt-replica')){
        if(mode.includes('touch'))await page.setViewport({width:320,height:700,hasTouch:true});
        await activate('#confirm');
        const full=mode.endsWith('full');
        await checkMinimum(full?40:28);
        assert.equal(await db.collection('sales').countDocuments(),1);
        assert.equal(await db.collection('transaction').countDocuments({type:'out'}),0);
        assert.equal(await db.collection('stocklogs').countDocuments(),0);
        await capture('blocked');
        if(full){
            await activate('#pay-later');
            assert.ok(await page.$eval('#credit-review',el=>el.hidden));
            assert.equal(await page.$eval('#cash-given',el=>el.value),'40.00');
            await capture('full');
            await activate('#confirm');
            await page.waitForFunction(()=>document.querySelector('[role=status]').textContent.includes('Sale recorded · Cash'));
            assert.equal(await db.collection('transaction').countDocuments({type:'out'}),0);
            assert.equal(await db.collection('stocklogs').countDocuments(),1);
            await capture('saved');
            return;
        }
        if(mode.includes('touch')){
            const contrast=require('./contrast.cjs');
            const presets=await page.evaluate(()=>Object.keys(PosnicPro.themeManager.presets));
            for(const preset of [...presets,'custom']){
                await page.evaluate(async preset=>{
                    document.documentElement.dir=preset==='custom'?'rtl':'ltr';
                    PosnicPro.themeManager.applyTheme({preset,overrides:preset==='custom'
                        ?{primaryColor:'#006455',bodyBg:'#edf5f1',fontSize:17}:{}});
                    await document.fonts.ready;
                },preset);
                for(const selector of ['#credit-cash','#credit-help','#pay-later']){
                    assert.ok(await contrast(page,selector)>=4.5,preset+' '+selector);
                }
                assert.ok(await page.$eval('#cash',el=>{
                    const hint=el.querySelector('#credit-help').getBoundingClientRect();
                    const input=el.querySelector('#credit-cash');
                    return el.scrollWidth<=el.clientWidth+1 && document.activeElement===input &&
                        input.offsetHeight>=44 && hint.bottom<=el.querySelector('footer').getBoundingClientRect().top &&
                        getComputedStyle(input).outlineStyle!=='none' && el.querySelector('#confirm').disabled;
                }),preset);
                assert.ok(await visibleCredit(),preset+' credit actions and guidance visible');
                if(['dark','custom'].includes(preset))await capture('blocked-'+preset);
            }
            console.log('PASS credit guidance 320px, focus, contrast and disabled confirm',presets.length,'plus RTL custom');
            await activate('#use-wallet');
            assert.match(await page.$eval('#credit-help',el=>el.textContent),/₹13.00/);
            await capture('wallet');
            await activate('#use-wallet');
            assert.match(await page.$eval('#credit-help',el=>el.textContent),/₹28.00/);
            await page.$eval('#credit-cash',el=>{el.focus();el.select();});
        }
        await page.keyboard.type('27.99');
        assert.ok(await page.$eval('#confirm',el=>el.disabled));
        await page.$eval('#credit-cash',el=>el.select());
        await page.keyboard.type('28');
        assert.ok(await page.$eval('#confirm',el=>!el.disabled));
        assert.ok(await visibleCredit(),'corrected credit actions and guidance visible');
        await capture('corrected');
        const race=mode.endsWith('race');
        if(race){
            await db.collection('customers').updateOne({name:'Test customer'},{$set:{creditLimit:38}});
            await activate('#confirm');
            await checkMinimum(30);
            await capture('revised');
            assert.equal(await db.collection('stocklogs').countDocuments(),0);
            assert.equal(await db.collection('sales').countDocuments(),1);
            await page.keyboard.type('30');
        }
        await activate('#confirm');
        await page.waitForFunction(label=>document.querySelector('#sale-cart > [role=status]').textContent.includes(label),{},
            pack?.lang_balance_due_2 || 'Balance due');
        assert.equal(await db.collection('sales').countDocuments(),2);
        assert.equal(await db.collection('transaction').countDocuments({type:'out'}),1);
        assert.equal((await db.collection('transaction').findOne({type:'out'})).pending,race?10:12);
        assert.equal(await db.collection('stocklogs').countDocuments(),1);
        console.log(race?'PASS limit changed before confirm, revised minimum 30, one sale and 10 due':
            'PASS receipt 28 plus 20 blocked, plus 12 allowed, one new sale, debit and movement');
        await capture('saved');
        if(race || mode.includes('touch'))return;
        await page.click('#classic');
        await page.waitForSelector('#sales_new_item_name',{visible:true,timeout:60000});
        if(pack){
            const code=mode.slice(-2);
            assert.deepEqual(await page.evaluate(()=>[document.documentElement.lang,document.documentElement.dir,
                localStorage.getItem('language_code')]),[code,code==='ar'?'rtl':'ltr',code]);
            console.log('PASS Classic rollback retained language and direction',code);
            await capture('rollback');
            return;
        }
        await page.evaluate(()=>{location.hash='#/settings/credit';});
        await page.waitForSelector('#credit_outstanding_body tr',{visible:true,timeout:30000});
        const body=await page.$eval('#credit_outstanding_body',el=>el.innerText);
        console.log('Outstanding',body);
        assert.match(body,/40[.]00/);
        assert.match(body,/28[.]00.*original till/);
        assert.equal(await page.$$eval('#credit_remind_all:disabled,#credit_remind_test:disabled',els=>els.length),2);
        assert.equal(await page.$('#credit_outstanding_body .credit-remind-one'),null);
        await page.$eval('#credit_outstanding_body',el=>el.scrollIntoView({block:'center'}));
        await capture('outstanding');
        return;
    }
    if(limit){
        await activate('#confirm');
        await checkMinimum(20);
        assert.equal(await db.collection('sales').countDocuments(),0);
        assert.equal(await db.collection('stocklogs').countDocuments(),0);
        await capture('blocked');
        await page.keyboard.type('20');
    }
    const expectedDue=await page.evaluate(value=>new Intl.NumberFormat(document.documentElement.lang,
        {style:'currency',currency:'INR'}).format(value),due);
    assert.equal(await page.$eval('#cash dd:last-child',el=>el.textContent),expectedDue);
    if(retry && mode.includes('touch'))await page.setViewport({width:320,height:700,hasTouch:true});
    assert.equal(await page.$eval('#cash',el=>el.scrollWidth<=el.clientWidth+1),true);
    await activate('#confirm');
    if(retry){
        await page.waitForFunction(label=>document.querySelector('#confirm').textContent===label,{},
            pack?.lang_modern_retry_sale || 'Retry same sale');
        await key('Escape');
        assert.equal(await db.collection('sales').countDocuments(),1);
        assert.equal(await page.$eval('#cash [role=alert]',el=>el.textContent),pack?.lang_modern_sale_unknown ||
            'Sale status unknown. Do not collect payment again. Retry the same sale.');
        assert.ok(await page.$eval('#cash',el=>{
            const box=el.getBoundingClientRect();
            const body=el.querySelector('.tender-body').getBoundingClientRect();
            const due=el.querySelector('dd:last-child').getBoundingClientRect();
            return !el.querySelector('#credit-help').getClientRects().length &&
                due.top>=body.top && due.bottom<=body.bottom+1 && document.activeElement.id==='confirm' &&
                el.open && el.scrollWidth<=el.clientWidth+1 && ['[role=alert]','#confirm'].every(selector=>{
                const item=el.querySelector(selector).getBoundingClientRect();
                return item.top>=box.top && item.bottom<=box.bottom;
            });
        }));
        for(const selector of ['#pay-later','#credit-cash','#use-wallet','#cancel'])
            assert.ok(await page.$eval(selector,el=>el.disabled));
        await capture('retry');
        await activate('#confirm');
    }
    await page.waitForFunction(label=>document.querySelector('#sale-cart > [role=status]').textContent.includes(label),{},
        pack?.lang_balance_due_2 || 'Balance due');
    await capture('result');
    const sales=await db.collection('sales').find().toArray();
    assert.equal(sales.length,1);
    const sale=sales[0];
    const entries=await db.collection('transaction').find({type:'out'}).toArray();
    const reference=await page.$$eval('.receipt-number',elements=>elements.filter(el=>el.offsetWidth>0).map(el=>{
        const range=document.createRange();
        range.selectNodeContents(el);
        return [el.textContent,getComputedStyle(el).direction,range.getClientRects().length];
    }));
    assert.deepEqual(reference,[['#'+sale.sales_id,'ltr',1]]);
    if(mode==='--wallet-debt-balance-split-touch-ar') {
        await activate('#receipt-status button');
        await page.waitForSelector('#saved-receipt iframe');
        const frame=await (await page.$('#saved-receipt iframe')).contentFrame();
        await frame.waitForSelector('.rd-document');
        const text=await frame.evaluate(()=>document.body.innerText);
        assert.ok(text.includes(sale.sales_id),text);
        assert.equal(await page.evaluate(()=>document.documentElement.dir),'rtl');
        assert.equal(await frame.evaluate(()=>getComputedStyle(document.body).direction),'ltr');
        assert.match(text,/28[.]00/);
        await capture('saved-document');
        await activate('#saved-receipt > button[autofocus]');
        await page.waitForSelector('#saved-receipt:not([open])');
    }
    console.log('PASS visible credit sale reference matches database on one line');
    console.log('Credit',JSON.stringify({paid:sale.partial_balance,due:sale.payment_pending,
        methods:sale.multi_payment,status:sale.payment_status,ledger:entries.map(e=>[e.amount,e.pending])}));
    assert.equal(writes(),retry||limit?2:1);
    assert.equal(sale.payment_status,unpaid?'Unpaid':'Partialy Paid');
    assert.equal(sale.partial_balance,cash+wallet);
    assert.equal(sale.payment_pending,due);
    assert.equal(sale.multi_payment?.Cash||0,cash);
    assert.equal(entries.length,1);
    assert.equal(String(entries[0].sale_id),String(sale._id));
    assert.equal(entries[0].amount,wallet);
    assert.equal(entries[0].pending,due);
    assert.equal(await db.collection('stocklogs').countDocuments(),1);
    assert.equal((await db.collection('items').findOne({name:'Croissant'})).available_quantity,9);
    assert.equal((await db.collection('customers').findOne({name:'Test customer'})).balance,15-wallet);
    if(mode==='--wallet-debt-balance-split-touch-ar'){
        await page.setViewport({width:320,height:768,hasTouch:true});
        await checkRefundSummary(page,db,sale,capture);
    }
    if(['--wallet-debt','--wallet-debt-unpaid'].includes(mode))
        await checkRefundSummary(page,db,sale,capture);
    if(mode.startsWith('--wallet-debt-balance')){
        if(mode.includes('-seller-')){
            assert.equal(sale.salesperson_credit.name,'Meena');
            assert.equal(sale.user_name,'bakery');
            assert.equal(await page.$eval('#seller-selection select',el=>el.value),'');
            await db.collection('settings').updateOne({kind:'sales_team'},{$set:{'people.0.active':false}});
        }
        if(legacy){
            // Recreate Classic's original floating-point subtraction on both snapshots.
            const pending=sale.sales_total-sale.partial_balance;
            assert.notEqual(pending,due);
            await db.collection('sales').updateOne({_id:sale._id},{$set:{payment_pending:pending}});
            await db.collection('transaction').updateOne({_id:entries[0]._id},{$set:{pending}});
            console.log('Legacy pending',pending);
        }
        if(mode.includes('touch')){
            if(pack)await page.setViewport({width:320,height:768,hasTouch:true});
            await activate('#open-cart');
        }
        const inView=async selectors=>assert.ok(await page.$eval('#balance',(dialog,selectors)=>{
            const box=dialog.getBoundingClientRect();
            const body=dialog.querySelector('div').getBoundingClientRect();
            return dialog.scrollWidth<=dialog.clientWidth+1 && selectors.every(selector=>{
                const el=dialog.querySelector(selector);
                const area=el.closest('#balance-split-panel')?body:box;
                const rect=el.getBoundingClientRect();
                return rect.height>0 && rect.top>=Math.max(0,area.top)-1 && rect.bottom<=Math.min(innerHeight,area.bottom)+1;
            });
        },selectors),'Visible payment controls '+selectors.join(', '));
        const money=value=>page.evaluate(n=>new Intl.NumberFormat(document.documentElement.lang,
            {style:'currency',currency:'INR'}).format(n),value);
        await activate('#take-payment');
        if(pack){
            assert.equal(await page.$eval('#receipt-hint',el=>el.textContent),pack.lang_modern_receipt_hint);
            assert.equal(await page.evaluate(()=>document.activeElement.id),'bill-number');
            await capture('lookup');
        }
        const interruption=mode.endsWith('interrupt') || mode.endsWith('conflict');
        const drawer=interruption && await db.collection('cashregister').findOne({});
        const mixed=mode.startsWith('--wallet-debt-balance-split');
        const card=mode.endsWith('card')?28:18.25;
        const receipt=String(sale.sales_id);
        if(mixed){
            await key('Enter');
            await page.waitForFunction(()=>document.querySelector('#balance [role=alert]').textContent.includes('Lookup unavailable'));
            assert.ok(await page.$eval('#balance footer button',el=>!el.disabled));
            assert.equal(await page.$eval('#balance-action',el=>el.textContent),pack?.lang_modern_find_receipt || 'Find receipt');
            await capture('unavailable');
            await key('Escape');
            await page.waitForSelector('#balance:not([open])');
            await activate('#take-payment');
        }
        assert.equal(await page.$eval('#bill-number',el=>el.value),receipt);
        await page.$eval('#bill-number',el=>el.select());
        await page.keyboard.type('missing');
        await key('Enter');
        const alert='#balance [role=alert]';
        await page.waitForFunction(s=>document.querySelector(s).textContent,{},alert);
        await capture('missing');
        await page.$eval('#bill-number',el=>el.select());
        await page.keyboard.type('#'+receipt);
        await key('Enter');
        await page.waitForFunction(()=>!document.querySelector('#balance div').hidden || document.querySelector('#balance [role=alert]').textContent);
        assert.equal(await page.$eval(alert,el=>el.textContent),'');
        assert.ok(await page.evaluate(()=>document.activeElement.matches('#balance h3')));
        await key('Enter');
        assert.equal(await page.$eval('#balance dd:last-child',el=>el.textContent),expectedDue);
        assert.ok(await page.$eval('#balance',el=>el.scrollWidth<=el.clientWidth+1));
        if(pack){
            assert.equal(await page.$eval('#balance dl dt',el=>el.textContent),pack.lang_modern_bill_total);
            assert.equal(await page.$eval('#balance-split-toggle',el=>el.textContent),pack.lang_modern_other_methods);
        }
        await capture('bill');
        if(mode.includes('-split-part')){
            return installments({page,mode,db,activate,key,capture,sale,receipt,ledger:entries[0]});
        }
        if(mixed){
            await activate('#balance-split-toggle');
            const field='#balance-split-panel input';
            await page.waitForSelector(field,{visible:true});
            assert.ok(await page.$eval('#balance-action',el=>el.disabled));
            await page.keyboard.type('28.01');
            assert.ok(await page.$eval('#balance-action',el=>el.disabled));
            if(pack)assert.equal(await page.$eval('#balance-split-note',el=>el.textContent),
                pack.lang_modern_reduce_payments.replace('{amount}',await money(0.01)));
            else assert.match(await page.$eval('#balance-split-note',el=>el.textContent),/0[.]01/);
            await capture('over');
            await page.$eval(field,el=>el.select());
            await page.keyboard.type(String(card));
            assert.ok(await page.$eval('#balance-action',el=>!el.disabled));
            assert.equal(await page.$eval('#balance-split-panel strong',el=>el.textContent),(pack?.lang_modern_cash_due || 'Cash due')+' · '+await money(28-card));
            assert.equal((await db.collection('sales').findOne()).payment_pending,28);
            if(pack){
                assert.equal(await page.$eval('#balance-split-note',el=>el.textContent),pack.lang_modern_record_only);
                assert.equal(await page.$eval('#balance-action',el=>el.textContent),pack.lang_modern_confirm_payments+' '+expectedDue);
                await inView(['#balance-split-panel input','#balance-split-panel strong','#balance-action']);
            }
            await capture('allocation');
            if(mode.endsWith('disabled'))await db.collection('payment_method').updateOne({payment_field:'Card'},{$set:{enabled:false}});
        }else assert.ok(await page.$eval('#balance-split-toggle',el=>el.hidden));
        if(mode.endsWith('touch'))await checkBalanceThemes(page,capture,key);
        if(mode.endsWith('stale'))await db.collection('sales').updateOne({_id:sale._id},{$set:{remarks:'Edited elsewhere'}});
        await activate('#balance-action');
        await page.waitForFunction(()=>!document.querySelector('#balance').open || document.querySelector('#balance [role=alert]').textContent);
        console.log('Payment',await page.$eval(alert,el=>el.textContent));
        if(mode.endsWith('disabled')){
            assert.match(await page.$eval(alert,el=>el.textContent),/methods changed/);
            assert.equal((await db.collection('sales').findOne()).payment_pending,28);
            assert.equal((await db.collection('transaction').findOne({_id:entries[0]._id})).pending,28);
            await capture('disabled');
            console.log('PASS disabled Card refused, original bill and ledger unchanged');
            return;
        }
        if(mode.endsWith('stale')){
            assert.match(await page.$eval(alert,el=>el.textContent),/changed/);
            assert.equal((await db.collection('sales').findOne()).payment_pending,due);
            await capture('stale');
            await key('Escape');
            return;
        }
        if(interruption){
            // Reproduce the durable state after a crash between the sale save
            // and its projections, without editing or resubmitting the sale.
            assert.equal((await db.collection('sales').findOne({_id:sale._id})).payment_pending,0);
            if(mode.endsWith('conflict')){
                entries[0].pending=17;
                drawer.register_sales[0].register_amount=23;
            }
            await db.collection('transaction').replaceOne({_id:entries[0]._id},entries[0]);
            await db.collection('cashregister').updateOne({_id:drawer._id},{$set:{register_sales:drawer.register_sales}});
            console.log('Before recovery',entries[0].pending,drawer.register_sales[0].register_amount,drawer.register_sales[0].multi_payment);
        }
        if(pack || interruption || mode.endsWith('retry') || mode.endsWith('reload')){
            if(pack){
                assert.equal(await page.$eval(alert,el=>el.textContent),pack.lang_modern_balance_unknown);
                assert.equal(await page.evaluate(()=>document.activeElement.id),'balance-action');
                await inView(['#balance-split-panel strong','[role=alert]','#balance-action']);
            }
            assert.equal(await page.$eval('#balance-action',el=>el.textContent),pack?.lang_modern_check_payment || 'Check same payment');
            await key('Escape');
            assert.ok(await page.$eval('#balance',el=>el.open));
            if(mixed){
                assert.ok(await page.$eval('#balance-split-panel input',el=>el.disabled));
                assert.ok(await page.$eval('#balance-split-toggle',el=>el.disabled));
                await db.collection('payment_method').updateOne({payment_field:'Card'},{$set:{enabled:false}});
            }
            await capture('check');
            if(mode.endsWith('reload')){
                await page.reload();
                await page.waitForSelector('#desktop-pending-orders',{visible:true,timeout:60000});
                await page.click('#desktop-pending-orders');
                await page.waitForSelector('#desktop-order-recovery section button',{visible:true});
                assert.ok(await page.$eval('#desktop-order-recovery section',el=>el.textContent.includes('Payment #')));
                await capture('recover');
                await page.click('#desktop-order-recovery section button');
                await page.waitForFunction(()=>document.querySelector('#desktop-pending-orders').hidden);
            }else await activate('#balance-action');
        }
        if(!mode.endsWith('reload'))await page.waitForFunction(label=>document.querySelector('#sale-cart > [role=status]').textContent.includes(label),
            {timeout:10000},pack?.lang_modern_balance_paid || 'Balance paid');
        if(pack)assert.ok((await page.$eval('[role=status]',el=>el.textContent)).includes(pack.lang_cash));
        await capture('settled');
        const after=await db.collection('sales').findOne({_id:sale._id});
        assert.equal(await db.collection('sales').countDocuments(),1);
        if(mode.includes('-seller-')){
            assert.deepEqual(after.salesperson_credit,sale.salesperson_credit);
            assert.equal(after.user_name,sale.user_name);
            console.log('PASS required seller, reset and original credit preserved after deactivation');
        }
        assert.equal(after.payment_pending,0);
        assert.equal(after.partial_balance,40);
        assert.equal(after.payment_status,'Paid');
        const expected=mixed?{Cash:40-card,Card:card}:{Cash:40};
        assert.deepEqual(after.multi_payment,expected);
        if(mixed){
            const shift=await db.collection('cashregister').findOne({});
            assert.equal(shift.register_sales.length,1);
            assert.deepEqual(shift.register_sales[0].multi_payment,expected);
            console.log('PASS sale and original drawer methods',JSON.stringify(expected));
        }
        assert.ok(after.balance_collection_id);
        if(interruption){
            const alert=await page.$eval('[role=status]',el=>el.textContent);
            const ledger=await db.collection('transaction').findOne({_id:entries[0]._id});
            const drawerAfter=await db.collection('cashregister').findOne({_id:drawer._id});
            console.log('After recovery',ledger.pending,drawerAfter.register_sales[0].register_amount,
                drawerAfter.register_sales[0].multi_payment,alert);
            if(mode.endsWith('conflict')){
                assert.deepEqual(ledger,entries[0]);
                assert.deepEqual(drawerAfter.register_sales,drawer.register_sales);
                assert.match(alert,/Check the ledger and register/);
                console.log('PASS concurrent ledger and register changes preserved');
                return;
            }
            assert.equal(ledger.pending,0);
            assert.deepEqual(drawerAfter.register_sales[0].multi_payment,expected);
            assert.doesNotMatch(alert,/Check the ledger/);
        }
        if(mode.endsWith('save')){
            assert.doesNotMatch(await page.$eval('[role=status]',el=>el.textContent),/Check the ledger/);
            assert.equal((await db.collection('cashregister').findOne({})).register_sales[0].multi_payment.Cash,40);
        }
        if(mode.endsWith('shift') || mode.endsWith('save') || interruption){
            const register=await db.collection('cashregister').findOne({});
            assert.equal(after.cashregister_id,String(register._id));
            assert.deepEqual(register.register_sales.map(row=>row.register_amount),[40]);
            console.log('PASS original register has a single 40 entry');
        }
        assert.equal((await db.collection('transaction').findOne({_id:entries[0]._id})).pending,0);
        assert.equal(await db.collection('stocklogs').countDocuments(),1);
        assert.equal((await db.collection('items').findOne({name:'Croissant'})).available_quantity,9);
        if(mode==='--wallet-debt-balance-split-touch-ar' && await page.evaluate(()=>!!window.electronAPI)){
            assert.deepEqual(await page.evaluate(()=>electronAPI.preferences.get('test-drawer-events')),[String(sale._id),'pulse']);
            console.log('PASS collecting an issued receipt did not reopen the drawer');
        }
        console.log('PASS original bill, paid 40, due 0, ledger 0, stock 9, one movement');
        return;
    }
    if(mode.startsWith('--wallet-debt-collect')){
        const large=process.env.CHECK_CATEGORY_SCALE==='1';
        if(large){
            const {branch_id,license}=sale;
            const rows=Array.from({length:120},(_,i)=>({branch_id,license,name:'Account group '+i}));
            rows[75].name='Members "A" & <Gold> • தமிழ்';
            await db.collection('customer_category').insertMany(rows);
        }
        const storage = process.env.CHECK_TOUCH_STORAGE === '1' && require('./checkout-storage.cjs');
        const session = storage && await storage.seed(page);
        const profile=process.env.PROFILE_HANDOFF==='1' && await require('./handoff-profile.cjs')(page);
        const checkWidgets=process.env.CHECK_HANDOFF_WIDGETS==='1';
        const tableReads=[];
        const trackTables=request=>{
            if (new URL(request.url()).pathname==='/setting/getTableOrderAll') tableReads.push(request.method());
        };
        if (checkWidgets) page.on('request',trackTables);
        const checkPrint=process.env.CHECK_HANDOFF_PRINT==='1';
        const reads=()=>page.evaluate(()=>window.electronAPI?.preferences.get('test-queue-reads'));
        const initialReads=checkPrint?await reads():undefined;
        const delayedShop=process.env.CHECK_HANDOFF_BRANCH==='1';
        let localItemId;
        if(delayedShop){
            const {ObjectId}=require('../../../api/node_modules/mongodb');
            assert.equal(process.env.CHECK_HANDOFF_SEARCH,'1');
            const local=await db.collection('items').findOne({name:'Croissant',branch_id:sale.branch_id});
            localItemId=String(local._id);
            const other=new ObjectId();
            await db.collection('items').insertOne({...local,_id:new ObjectId(),
                branch_id:other,branch_access:[{branch_id:other}],name:'Croissant Annex',
                item_name:'Croissant Annex',selling_price:99,price:99,itemid:'ANNEX99',barcode_id:'ANNEX99',barcodes:[]});
            // Hold only the real startup settings callback. The product
            // query and every other request use the normal authenticated API.
            await page.evaluateOnNewDocument(()=>{
                document.addEventListener('DOMContentLoaded',()=>{
                    if(location.hash!=='#/sales/new') return;
                    const settings=PosnicPro.settings;
                    const view=settings.viewSettings;
                    settings.viewSettings=function(id,reason){
                        if(reason!=='startup') return view.apply(this,arguments);
                        settings.viewSettings=view;
                        const get=PosnicPro.get;
                        PosnicPro.get=function(params,done,fail){
                            if(params.url!=='branches/getOneStore') return get.apply(this,arguments);
                            return get.call(this,params,response=>{
                                window.resumeShop=()=>{
                                    delete window.resumeShop;
                                    done(response);
                                    return [String(id),String(response.data._id || response.data.id),
                                        String(PosnicPro.local.get('branch_id_set'))];
                                };
                            },fail);
                        };
                        try { return view.apply(this,arguments); }
                        finally { PosnicPro.get=get; }
                    };
                },{once:true});
            });
        }
        const clickStart=Date.now();
        await page.click('#classic');
        const handoff=Date.now();
        await page.waitForSelector('#sales_new_item_name',{visible:true,timeout:60000});
        console.log('Classic handoff ms',Date.now()-handoff);
        console.log('Classic click to visible ms',Date.now()-clickStart);
        if (storage) await storage.verify(page);
        const checkSearch=process.env.CHECK_HANDOFF_SEARCH==='1';
        if(profile && !checkSearch) await profile();
        if(checkSearch){
            const input='#sales_new_item_name';
            const focused=await page.$eval(input,el=>document.activeElement===el);
            console.log('Classic initial focus',focused);
            if (storage) {
                // Low-memory touch mode leaves the soft keyboard closed until
                // the cashier invokes the existing product search shortcut.
                await page.keyboard.press('F2');
                await page.waitForFunction(selector=>document.activeElement===document.querySelector(selector),
                    {timeout:4000},input);
                console.log('PASS F2 resumed touch checkout search');
            } else {
                assert.equal(focused,true,'cashier should be able to type without a click');
            }
            // A delayed key can make the scanner flush a prefix. "C" also
            // matches Croissant, so measure only the completed query's result.
            await page.$eval(input,el=>{
                const widget=$(el).autocomplete();
                const original=widget.options.onSearchComplete;
                widget.setOptions({onSearchComplete:function(query,rows){
                    el.dataset.lookupLength=String(query.length);
                    if (query==='Croiss') {
                        el.dataset.completeLookup='true';
                        widget.setOptions({onSearchComplete:original});
                    }
                    return original.call(this,query,rows);
                }});
            });
            const typingStart=Date.now();
            if (process.env.CHECK_HANDOFF_PAUSE==='1') {
                await page.keyboard.type('C');
                await page.waitForSelector('#sales_new_item_name[data-lookup-length="1"]');
                console.log('PASS partial query returned before the suffix');
                await page.keyboard.type('roiss',{delay:100});
            } else await page.keyboard.type('Croiss',{delay:100});
            const typed=Date.now();
            await page.waitForFunction(()=>document.querySelector('#sales_new_item_name[data-complete-lookup="true"]') &&
                [...document.querySelectorAll('.autocomplete-suggestion')]
                    .some(el=>el.getClientRects().length && el.textContent.includes('Croissant')));
            const resultAt=Date.now();
            if(profile) await profile();
            console.log('Classic click to product result ms',resultAt-clickStart);
            console.log('Classic search ms',JSON.stringify({typing:typed-typingStart,afterTyping:resultAt-typed}));
            assert.equal(await page.$eval(input,el=>el.value),'Croiss');
            const phoneWidgets=await page.evaluate(()=>[...document.querySelectorAll('[data-intl-tel-input-id]')].map(el=>({
                id:el.id,visible:!!el.getClientRects().length,options:el.closest('.iti')?.querySelectorAll('.iti__country').length
            })));
            console.log('Classic phone widgets at first result',JSON.stringify(phoneWidgets));
            assert.deepEqual(phoneWidgets,[],'Closed contact forms should not build country lists during checkout');
            const closed=await page.evaluate(()=>{
                const panels=[...document.querySelectorAll('.infobar-settings-sidebar:not(.sidebarview):not(.sidebarshow)')];
                return {count:panels.length,rendered:panels.filter(p=>getComputedStyle(p).contentVisibility!=='hidden').length};
            });
            console.log('Closed checkout drawers',closed);
            assert.ok(closed.count>0);
            assert.equal(closed.rendered,0);
            await capture('first-search');
            if(delayedShop){
                await page.waitForFunction(()=>typeof window.resumeShop==='function',{timeout:8000});
                const productIds=()=>page.$eval(input,el=>$(el).autocomplete().suggestions
                    .filter(row=>row.value.includes('Croissant'))
                    .map(({data})=>String(data.item_id || data.id || data._id?.$oid)));
                assert.deepEqual(await productIds(),[localItemId],'only the local item before settings load');
                const shop=await page.evaluate(()=>window.resumeShop());
                assert.deepEqual(shop,Array(3).fill(String(sale.branch_id)));
                await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
                assert.equal(await page.$eval(input,el=>document.activeElement===el && el.value),'Croiss');
                const matches=await page.$$eval('.autocomplete-suggestion',rows=>rows.filter(el=>
                    el.getClientRects().length && el.textContent.includes('Croissant')).length);
                assert.equal(matches,1);
                assert.deepEqual(await productIds(),[localItemId],'only the local item after settings load');
                await capture('shop-ready');
                console.log('PASS late shop settings retained branch, focus, query and a single product match');
            }
            await page.keyboard.press('Escape');
            await page.keyboard.down('Control');
            await page.keyboard.press('a');
            await page.keyboard.up('Control');
            await page.keyboard.press('Backspace');
            assert.equal(await page.$eval(input,el=>el.value),'');
            // Hold only the response from the real product search. Escape
            // must dismiss the request even before suggestions are drawn.
            await holdLookup(page,'C');
            await page.keyboard.press('Escape');
            const checkPick=process.env.CHECK_HANDOFF_PICK==='1' || process.env.CHECK_WORKSPACE==='1';
            if(checkPick){
                await page.keyboard.press('Backspace');
                await page.keyboard.type('Sourd',{delay:95});
                await page.waitForFunction(()=>[...document.querySelectorAll('.autocomplete-suggestion')]
                    .some(el=>el.getClientRects().length && el.textContent.includes('Sourdough')),{timeout:5000});
                await page.keyboard.press('ArrowDown');
                await page.keyboard.press('Enter');
                await page.waitForSelector('#sales_new_items_table .cart-qty',{visible:true,timeout:5000});
                await capture('picked');
                if(process.env.CHECK_WORKSPACE==='1') await require('./workspace.cjs').switchDraft(page,capture);
            }
            const reopened=await page.evaluate(()=>{
                window.resumeLookup();
                return $('#sales_new_item_name').autocomplete().visible;
            });
            console.log('Reopened after Escape',reopened);
            await capture('escape-lookup');
            assert.equal(reopened,false);
            if(checkPick){
                const bread=await db.collection('items').findOne({name:'Sourdough',branch_id:sale.branch_id});
                const state=await page.evaluate(()=>({
                    items:[...document.querySelectorAll('#sales_new_items_table .cart-qty')].map(el=>[el.id,el.value]),
                    total:document.querySelector('#sales_new_grand_total').textContent.trim(),
                    focus:document.activeElement.id,query:document.querySelector('#sales_new_item_name').value
                }));
                assert.deepEqual(state,{items:[['touchsale_item_qty'+bread._id,'1']],total:'85.00',
                    focus:'sales_new_item_name',query:''});
                if(storage) await page.evaluate(async()=>{
                    const existing=await db.saleAutoFocus.get('1');
                    await db.saleAutoFocus.put({...existing,id:'1',addSale:false});
                });
                console.log('Removal autofocus',await page.evaluate(async()=>(await db.saleAutoFocus.get('1'))?.addSale));
                if(storage) await page.tap('#sales_new_items_table .sale-line-del');
                else await page.click('#sales_new_items_table .sale-line-del');
                await page.waitForFunction(()=>!document.querySelector('#sales_new_items_table .cart-qty') &&
                    Number(document.querySelector('#sales_new_grand_total').textContent)===0,{timeout:4000});
                assert.equal((await db.collection('items').findOne({_id:bread._id})).available_quantity,bread.available_quantity);
                if(storage){
                    await page.evaluate(()=>db.saleAutoFocus.get('1'));
                    assert.notEqual(await page.evaluate(()=>document.activeElement.id),'sales_new_item_name');
                    await page.keyboard.press('F2');
                }
                await page.waitForFunction(selector=>document.activeElement===document.querySelector(selector),
                    {timeout:3000},input);
                await page.keyboard.type('Danish',{delay:100});
                await page.waitForFunction(()=>[...document.querySelectorAll('.autocomplete-suggestion')]
                    .some(el=>el.getClientRects().length && el.textContent.includes('Danish Pastry')),{timeout:5000});
                await capture('next-search');
                await page.keyboard.press('Escape');
                await page.keyboard.down('Control');
                await page.keyboard.press('a');
                await page.keyboard.up('Control');
                await page.keyboard.press('Backspace');
                console.log('PASS late lookup left one Sourdough, total 85, scan focus and no stock change on removal');
            } else await page.keyboard.press('Backspace');
            if(checkWidgets){
                await page.waitForFunction(()=>jQuery.active===0);
                page.off('request',trackTables);
                const printControls=await page.evaluate(()=>({
                    editor:document.querySelectorAll('#receipt-designer *').length,
                    settings:document.querySelectorAll('#document-print-settings *').length,
                    routes:PosnicPro.printSettings.get('sales').length
                }));
                console.log('Checkout print controls',printControls);
                assert.equal(printControls.editor,0);
                assert.equal(printControls.settings,0);
                assert.ok(printControls.routes>0);
                if(checkPrint && initialReads!==undefined){
                    assert.equal(printControls.routes,2);
                    console.log('Queue scans before and after switch',initialReads,await reads());
                    assert.equal(await reads(),initialReads);
                }
                assert.deepEqual(tableReads,[],'No restaurant settings read during retail checkout');
                console.log('PASS no restaurant table lookup during retail startup');
                const hints=await page.evaluate(()=>{
                    const nodes=[...document.querySelectorAll('[data-toggle="tooltip"]')];
                    const count=()=>nodes.filter(el=>!!jQuery.data(el,'bs.tooltip')).length;
                    const ready=count();
                    PosnicPro.tableOrders.renderPage();
                    return {total:nodes.length,ready,after:count()};
                });
                console.log('Checkout tooltip instances',JSON.stringify(hints));
                assert.ok(hints.total>20 && hints.ready<10,'Only requested hints should have Bootstrap instances');
                assert.equal(hints.after,hints.ready,'Table pagination must not initialize unrelated controls');
                const icon='#dropdown-theme a.infobar-icon';
                const hint='li[data-toggle="tooltip"]:has(#dropdown-theme)';
                await page.focus(icon);
                const coarse=await page.evaluate(()=>matchMedia('(pointer: coarse)').matches);
                assert.equal(coarse,!!storage);
                if(coarse){
                    const reach=await page.evaluate(()=>{
                        const hit=el=>{
                            const r=el.getBoundingClientRect();
                            return el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
                        };
                        const button=document.querySelector('#themelink');
                        return {theme:hit(button),label:button.getAttribute('aria-label'),
                            search:hit(document.querySelector('#sales_new_item_name')),
                            classes:document.body.className,bar:document.querySelector('.leftbar').className};
                    });
                    console.log('Touch control reach',JSON.stringify(reach));
                    assert.ok(reach.theme && reach.search && reach.label?.trim());
                    assert.equal(await page.$('.tooltip'),null);
                } else {
                    await page.waitForSelector('.tooltip.show',{visible:true,timeout:4000});
                    const tip=await page.$eval(hint,el=>{
                        const text=document.getElementById(el.getAttribute('aria-describedby'))?.querySelector('.tooltip-inner')?.textContent;
                        return text && text===el.dataset.originalTitle;
                    });
                    assert.ok(tip,'Translated Bootstrap hint on first keyboard focus');
                    await page.waitForFunction(()=>getComputedStyle(document.querySelector('.tooltip.show')).opacity==='1');
                    await capture('theme-hint');
                    if (process.env.CHECK_DRAWER_THEMES==='1') await require('./checkout-hints.cjs')(page,capture);
                }
                await page.keyboard.press('Escape');
                await page.waitForSelector('.tooltip',{hidden:true,timeout:4000});
                const expanded=()=>page.$eval(icon,el=>el.getAttribute('aria-expanded'));
                assert.equal(await page.evaluate(()=>document.activeElement.id),'themelink');
                assert.equal(await expanded(),'false','Escape must not open a closed dropdown');
                await page.keyboard.press('Enter');
                await page.waitForSelector('#dropdown-theme .dropdown-menu.show',{visible:true});
                assert.equal(await expanded(),'true');
                await capture('theme-menu');
                await page.keyboard.press('Escape');
                await page.waitForSelector('#dropdown-theme .dropdown-menu',{hidden:true});
                assert.equal(await expanded(),'false');
                assert.equal(await page.evaluate(()=>document.activeElement.id),'themelink');
                console.log('PASS Escape leaves closed theme menu closed and dismisses open menu');
                if(coarse){
                    await require('./checkout-theme-touch.cjs')(page,capture,session);
                    assert.equal(await page.$('.tooltip'),null);
                    console.log('PASS touch theme toggled twice without hover or sticky tooltip');
                    await page.focus(input);
                } else {
                    await page.focus(input);
                    await page.focus(icon);
                    await page.waitForSelector('.tooltip.show',{visible:true,timeout:4000});
                    await page.focus(input);
                    await page.waitForSelector('.tooltip',{hidden:true,timeout:4000});
                    await page.hover(icon);
                    await page.waitForSelector('.tooltip.show',{visible:true,timeout:4000});
                    assert.equal(await page.$$eval('.tooltip.show',els=>els.length),1);
                    await page.hover(input);
                    await page.waitForSelector('.tooltip',{hidden:true,timeout:4000});
                    console.log('PASS first hint on focus, blur, hover and leave');
                    if(process.env.CHECK_THEME_KEYS) await require('./checkout-theme-keys.cjs')(page,capture);
                }
                const pickerReads=()=>page.evaluate(()=>performance.getEntriesByType('resource')
                    .map(entry=>new URL(entry.name).pathname.split('/').pop())
                    .filter(name=>['getCategoryAjaxList','getSuppliersAjaxList','getVariantsAjaxList',
                        'getTaxAjaxList','getUnitAjaxList'].includes(name)));
                const legacyControls=()=>page.evaluate(()=>({
                    selects:document.querySelectorAll('#items_new select.select2-hidden-accessible').length,
                    icons:document.querySelectorAll('#item_icon_choices .icon-choice').length
                }));
                const firstReads=await pickerReads();
                if (process.env.CHECK_HANDOFF_ITEMS) {
                    const initial=await legacyControls();
                    console.log('Legacy item controls during checkout',JSON.stringify(initial));
                    assert.deepEqual(initial,{selects:0,icons:0});
                }
                console.log('Checkout item reference requests',JSON.stringify(firstReads));
                if (process.env.CHECK_HANDOFF_ITEMS==='restricted') {
                    assert.equal(await page.evaluate(()=>PosnicPro.userACL.item.write),false);
                    await page.keyboard.press('F6');
                    assert.equal(await page.evaluate(()=>location.hash),'#/sales/new');
                    assert.deepEqual(firstReads,[]);
                    console.log('PASS restricted cashier stays in checkout on F6');
                }
                if (process.env.CHECK_HANDOFF_ITEMS==='1') {
                    assert.equal(await page.evaluate(()=>PosnicPro.userACL.item.write),true);
                    const count=await db.collection('items').countDocuments();
                    await page.keyboard.press('F6');
                    await page.waitForSelector('#iv2-name',{visible:true,timeout:6000});
                    await page.waitForFunction(()=>jQuery.active===0);
                    await capture('item-entry');
                    assert.equal(await page.evaluate(()=>location.hash),'#/items/new/sale');
                    assert.deepEqual(await legacyControls(),{selects:0,icons:0});
                    const reads=(await pickerReads()).slice(firstReads.length);
                    console.log('Add item reference requests',JSON.stringify(reads));
                    assert.deepEqual(reads.sort(),['getCategoryAjaxList','getSuppliersAjaxList','getUnitAjaxList']);
                    await page.click('#items_v2 .iv2-back');
                    await page.waitForSelector(input,{visible:true,timeout:6000});
                    assert.equal(await db.collection('items').countDocuments(),count);
                    assert.equal(await page.evaluate(()=>location.hash),'#/sales/new');
                    await capture('back-to-sale');
                    assert.deepEqual(firstReads,[],'Closed item editor should not load pickers during checkout');
                    console.log('PASS F6 opens Add Item and returns without saving');
                }
            }
        }
        if(large){
            await page.waitForFunction(()=>document.querySelector('#customer_category')?.options.length>=120);
            const result=await page.$eval('#customer_category',el=>{
                const all=[...el.options];
                return {count:all.length,name:all.find(o=>o.text.startsWith('Members'))?.dataset.categoryName,
                    stray:[...el.childNodes].filter(node=>node.nodeType===3 && node.textContent.trim()).length,
                    last:all.at(-1).value===el.value};
            });
            console.log('Customer category fill',result);
            assert.equal(result.name,'Members "A" & <Gold> • தமிழ்');
            assert.equal(result.stray,0);
            assert.ok(result.last);
            const viewport=page.viewport();
            const narrow=process.env.CHECK_CATEGORY_NARROW==='1';
            if(narrow)await page.setViewport({...viewport,width:360,height:740});
            await page.evaluate(()=>PosnicPro.showAddModal('customer'));
            const selection='#customer_category + .select2 .select2-selection';
            const categorySection='#customer_add_form details.record-details:has(#customer_category)';
            await page.waitForFunction(async()=>{await Promise.all(document.querySelector('#infobar-settings-sidebar-customer')
                .getAnimations().map(a=>a.finished.catch(()=>{})));return true;});
            assert.equal(await page.$eval('#infobar-settings-sidebar-customer',
                el=>getComputedStyle(el).contentVisibility),'visible');
            if(process.env.CHECK_HANDOFF_WIDGETS==='1'){
                await page.focus('#customer_phone');
                await page.waitForSelector('#customer_phone[data-intl-tel-input-id]',{visible:true,timeout:5000});
                assert.ok(await page.$eval('#customer_phone',el=>
                    PosnicPro.customers.customer_phone===intlTelInputGlobals.getInstance(el)&&
                    el.closest('.iti').querySelectorAll('.iti__country').length>200&&
                    document.querySelectorAll('#customer_add_form .iti').length===1));
                // Replay both settings refreshes after the operator opened a drawer.
                // Use the real isolated APIs, including the optional restaurant list.
                const refreshed=['/setting/getDenomAll','/setting/getTableOrderAll'].map(path=>
                    page.waitForResponse(response=>new URL(response.url()).pathname===path));
                await page.evaluate(()=>{
                    PosnicPro.denom.denomTable('startup');
                    PosnicPro.tableOrders.tableOrdersTable('startup');
                });
                for (const response of await Promise.all(refreshed)) assert.ok([200,304].includes(response.status()));
                await page.waitForFunction(()=>jQuery.active===0);
                assert.ok(await page.$eval('#customer_phone',el=>document.activeElement===el &&
                    el.getBoundingClientRect().width>0 && getComputedStyle(el.closest('.infobar-settings-sidebar')).contentVisibility==='visible'));
                console.log('PASS background settings kept customer drawer and phone focus');
                await capture('customer-phone');
                if(process.env.CHECK_DRAWER_THEMES==='1') await require('./checkout-drawers.cjs')(page,capture);
                console.log('PASS customer phone and country picker on demand');
            }
            if(!await page.$eval(categorySection,el=>el.open))await page.click(categorySection+' summary');
            await page.waitForSelector(selection,{visible:true});
            await page.waitForFunction(selector=>{
                const control=document.querySelector(selector);
                const rect=control.getBoundingClientRect();
                return rect.right<=innerWidth && control.contains(document.elementFromPoint(
                    rect.x+rect.width/2,rect.y+rect.height/2));
            },{},selection);
            assert.ok(!['null','undefined'].includes(await page.$eval('#customer_state',el=>el.value)));
            await page.click(selection);
            const input='.select2-container--open .select2-search__field';
            await page.waitForSelector(input,{visible:true});
            await page.type(input,'Members');
            await page.waitForFunction(()=>[...document.querySelectorAll('.select2-results__option')].some(el=>
                el.textContent.includes('Members "A" & <Gold> • தமிழ்')));
            await capture('category-search');
            await page.keyboard.press('Enter');
            await page.waitForSelector('.select2-results__options',{hidden:true});
            const expected=await page.$eval('#customer_category',el=>el.value);
            assert.ok(expected);
            await page.evaluate(()=>{
                const field=$('#customer_category');
                field.one('change.select2',()=>field.data('testRefresh',true));
                PosnicPro.customercategory.loadSelectCustomereCategory();
            });
            await page.waitForFunction(()=>$('#customer_category').data('testRefresh')===true);
            const refreshed=await page.evaluate(()=>{
                const selected=$('#customer_category').select2('data')[0].element;
                return [selected.dataset.categoryId,selected.dataset.categoryName,
                    document.querySelectorAll('#customer_category + .select2').length];
            });
            assert.deepEqual(refreshed,[expected,result.name,1]);
            await capture('category-retained');
            const fits=await page.$eval('#infobar-settings-sidebar-customer',el=>el.scrollWidth<=el.clientWidth+1);
            await page.evaluate(()=>PosnicPro.HideSideBarModal());
            await page.waitForFunction(()=>getComputedStyle(document.querySelector('#infobar-settings-sidebar-customer'))
                .contentVisibility==='hidden',{timeout:3000});
            if(narrow)await page.setViewport(viewport);
            assert.ok(fits,'Customer dialog overflows');
            console.log('PASS category keyboard selection, literal label and refresh');
        }
        if (process.env.CHECK_SHELF_RACE === '1') {
            const qty = '#sales_new_items_table .cart-qty';
            await page.focus('#sales_new_item_name');
            await page.keyboard.type('5011397027414', {delay:65});
            await page.keyboard.press('Enter');
            await page.waitForSelector(qty, {visible:true});
            if (process.env.CHECK_DOCUMENT_DATE === '1') {
                const date = '#time-format';
                const initial = await page.$eval(date, el => el.value);
                assert.ok(initial);
                assert.equal(await page.evaluate(() => Boolean($('#time-format').data('datepicker'))), false);
                await page.click(date);
                const calendar = '.datepicker.active:has([data-date-close])';
                await page.waitForSelector(calendar, {visible:true});
                await page.waitForFunction(selector => {
                    const el = document.querySelector(selector);
                    return el && Number(getComputedStyle(el).opacity) === 1;
                }, {}, calendar);
                const contrast = require('./contrast.cjs');
                const presets = await page.evaluate(() => Object.keys(PosnicPro.themeManager.presets));
                for (const preset of [...presets,'custom','default']) {
                    await page.evaluate(async preset => {
                        PosnicPro.themeManager.applyTheme({preset,overrides:preset==='custom'
                            ? {primaryColor:'#006455',bodyBg:'#edf5f1',fontSize:17} : {}});
                        await document.fonts.ready;
                        const calendar = document.querySelector('[data-document-calendar]');
                        await Promise.allSettled(calendar.getAnimations({subtree:true})
                            .filter(animation => animation instanceof CSSTransition).map(animation => animation.finished));
                    }, preset);
                    const controls = ['.datepicker--nav-title','.datepicker--nav-title i','.datepicker--cell-day.-selected-',
                        '.datepicker--cell-day:not(.-selected-):not(.-disabled-)', '[data-date-close]'];
                    for (const control of controls) {
                        // On the first day there may be no earlier day in the grid.
                        const previous = control.startsWith('.datepicker--cell-day:not') && !await page.$(calendar+' '+control);
                        if (previous) await page.click(calendar+' [data-action="prev"]');
                        const ratio = await contrast(page,calendar+' '+control);
                        if (previous) await page.click(calendar+' [data-action="next"]');
                        assert.ok(ratio>=4.5,preset+' '+control+' contrast '+ratio);
                    }
                    assert.ok(await page.$eval(calendar, el => {
                        const box = el.getBoundingClientRect();
                        return box.left>=0 && box.right<=innerWidth && box.top>=0 && box.bottom<=innerHeight &&
                            el.querySelector('[data-date-close]').offsetHeight>=44;
                    }), preset+' calendar bounds');
                    if (['dark','custom'].includes(preset)) await capture('calendar-'+preset);
                }
                console.log('PASS calendar bounds and contrast',presets.length,'presets plus custom');
                await capture('calendar');
                const bounds = await page.$eval(calendar, el => {
                    const r = el.getBoundingClientRect();
                    return [r.left, r.top, innerWidth-r.right, innerHeight-r.bottom].map(Math.floor);
                });
                console.log('Calendar margins', JSON.stringify(bounds));
                assert.ok(bounds.every(n => n >= 0));
                await page.click(calendar + ' .datepicker--nav-action[data-action="prev"]');
                await page.click(calendar + ' .datepicker--cell-day:not(.-other-month-):not(.-disabled-)');
                const chosen = await page.$eval(date, el => el.value);
                assert.notEqual(chosen.slice(0,10), initial.slice(0,10));
                await page.click(calendar + ' [data-date-close]');
                await page.waitForSelector(calendar, {hidden:true});
                await page.evaluate(() => PosnicPro.commonDate());
                assert.equal(await page.$eval(date, el => el.value), chosen);
                await capture('chosen-date');
                console.log('Manual date survived clock', chosen);
            }
            const line = await page.$eval(qty, el => [el.id, el.value]);
            assert.equal(line[1], '1');
            await page.waitForSelector('#profile-tab-justified', {visible:true, timeout:10000});
            await page.evaluate(() => {
                const original = PosnicPro.get;
                PosnicPro.get = function (params, done, fail) {
                    if (params !== 'categories/getCategoriesWithValidItems') {
                        return original.call(this, params, done, fail);
                    }
                    PosnicPro.get = original;
                    return original.call(this, params, response => {
                        window.releaseCategoryResponse = () => done(response);
                    }, fail);
                };
            });
            await page.click('#profile-tab-justified');
            await page.waitForFunction(() => typeof window.releaseCategoryResponse === 'function');
            await capture('category-loading');
            await page.click('#parked-tab-justified');
            await page.waitForFunction(() => document.querySelector('#parked_sales_table tbody tr') &&
                !document.querySelector('#sales_new_productList .loadingSpinner'));
            await page.evaluate(() => {
                window.releaseCategoryResponse();
                delete window.releaseCategoryResponse;
            });
            await page.waitForSelector('#parked_sales_table', {visible:true, timeout:3000});
            assert.equal(await page.$$eval('#sales_new_productList .loadingSpinner, #sales_new_categoryList .loadingSpinner', els => els.length), 0);
            await capture('parked-after-category');
            const actions = (await page.evaluate(require('./checkout-bounds.cjs')))
                .filter(box => box.selector === '#sales_new_items_table .sale-line-act');
            console.log('Parked cart actions', JSON.stringify(actions.map(({x,width,clipped}) => ({x,width,clipped}))));
            assert.equal(actions.length, 2);
            assert.ok(actions.every(box => box.clipped <= 1 && box.width >= 40));
            await page.click('#home-tab-justified');
            await page.waitForFunction(() => $('#item-lists').data('tilePage')?.offset === 0);
            assert.deepEqual(await page.$$eval(qty, els => els.map(el => [el.id, el.value])), [line]);
            await capture('shelf-restored');
            await page.click('#sales_new_items_table .sale-line-del');
            await page.waitForFunction(selector => !document.querySelector(selector), {}, qty);
            if (process.env.CHECK_DOCUMENT_DATE === '1') {
                assert.ok(await page.evaluate(() => $('#time-format').val() ===
                    moment().tz(PosnicPro.timeZone()).format('YYYY/MM/DD hh:mm A')));
                await capture('reset-date');
            }
        }
        const checkPickers=checkWidgets && checkSearch && process.env.CHECK_HANDOFF_ITEMS;
        if (checkPickers) await page.evaluate(()=>{
            window.itemPickerCalls=[];
            for (const name of ['Category','Supplier','Variant','Tax','Unit']) {
                const method='loadSelect'+name, original=PosnicPro.items[method];
                PosnicPro.items[method]=function(...args){
                    window.itemPickerCalls.push(name);
                    return original.apply(this,args);
                };
            }
        });
        await page.evaluate(id=>{location.hash='#/sales/'+id;},String(sale._id));
        const pay='.p-doc-toolbar button[onclick*="showPayment"]';
        await page.waitForSelector(pay,{visible:true,timeout:10000});
        await capture('history');
        if(process.env.CHECK_HISTORY==='1') await require('./history.cjs').review(page,capture,sale);
        if (checkPickers) {
            await page.waitForFunction(()=>!jQuery.active);
            assert.deepEqual(await page.evaluate(()=>window.itemPickerCalls),['Category','Supplier','Variant','Tax','Unit']);
            const ready=await page.evaluate(()=>{
                const fields=[...document.querySelectorAll('#items_new select.select2')];
                return {count:fields.length,ready:fields.every(el=>!!$(el).data('select2') &&
                    el.nextElementSibling?.classList.contains('select2-container')),
                    icons:document.querySelectorAll('#item_icon_choices .icon-choice').length};
            });
            assert.ok(ready.count>=11 && ready.ready && ready.icons>0,JSON.stringify(ready));
            console.log('PASS five deferred item pickers initialized once on leaving checkout',JSON.stringify(ready));
        }
        // The ticket moves below the results as the short-screen layout
        // settles. Click once after the action has a stable bounding box.
        await page.locator(pay).setTimeout(10000).click();
        await page.waitForSelector('#tendered_amount',{visible:true,timeout:10000});
        await page.waitForSelector('#collection-paid:not([hidden])',{visible:true,timeout:30000});
        await page.waitForFunction(()=>!window.jQuery.active && !window.jQuery(':animated').length && document.querySelector('#save_btn:enabled'));
        if(mode==='--wallet-debt-collect'){
            const raw=checkPrint && initialReads!==undefined;
            async function thermal(width){
                await page.waitForFunction(async expected=>{
                    const img=document.querySelector('#tender_receipt_preview img.tender-receipt-thermal');
                    const doc=await electronAPI.preferences.get('test-tender-preview');
                    return img?.naturalWidth && doc?.paperWidth===expected;
                },{timeout:9000},width);
                const doc=await page.evaluate(()=>electronAPI.preferences.get('test-tender-preview'));
                assert.match(doc.lines,/Croissant/i);
                assert.match(doc.lines,/40[.]00/);
                await capture('thermal-'+width);
            }
            if(raw)await thermal('80');
            else {
                await page.waitForFunction(()=>document.querySelector('#tender_receipt_preview iframe')?.contentDocument?.body?.innerText.trim()
                    || document.querySelector('#tender_receipt_preview button'));
                const receipt=await page.evaluate(()=>{
                    const box=document.querySelector('#tender_receipt_preview');
                    const doc=box.querySelector('iframe')?.contentDocument;
                    return {text:doc?.body.innerText || box.innerText,total:doc?.querySelector('.print-total')?.innerText};
                });
                console.log('Receipt preview',JSON.stringify(receipt));
                await capture('receipt');
                assert.match(receipt.text,/Croissant/);
                assert.match(receipt.total,/40[.]00/);
                assert.equal(sale.dine_type,'');
                assert.doesNotMatch(receipt.text,/Dine-in/i);
            }
            // Change only the synthetic branch's paper settings. Refresh the real
            // preview without submitting, closing or rebuilding the bill.
            const regular=require('node:fs').readFileSync(require.resolve('../../../api/src/json/print_a4html.txt'),'utf8');
            for(const [layout,width] of [['58',182],['a4',794],['80',273]]){
                await db.collection('branches').updateOne({_id:sale.branch_id},{$set:{
                    regular_body_print:regular,print_width:layout==='58'?'58':'80',print_type:layout==='a4'?'a4':'standard'
                }});
                await page.evaluate(()=>window.PosnicPro.tenderReceipt.show());
                if(raw && layout!=='a4'){await thermal(layout);continue;}
                await page.waitForFunction(expected=>{
                    const frame=document.querySelector('#tender_receipt_preview iframe');
                    return frame?.offsetWidth===expected && frame.contentDocument?.body?.innerText.includes('Croissant');
                },{},width);
                const summary=await page.evaluate(()=>{
                    const doc=document.querySelector('#tender_receipt_preview iframe').contentDocument;
                    return {total:doc.querySelector('.print-total')?.innerText,restaurant:/Dine-in/i.test(doc.body.innerText)};
                });
                console.log('Paper',layout,JSON.stringify(summary));
                assert.match(summary.total,/40[.]00/);
                assert.equal(summary.restaurant,false);
                await capture('paper-'+layout);
                if(layout==='a4') await require('./receipt-sheet.cjs')({page,key,capture});
            }
        }
        const controls=await page.evaluate(()=>{
            const action=document.querySelector('#save_btn');
            const box=action.getBoundingClientRect();
            const hit=document.elementFromPoint(box.x+box.width/2,box.bottom-2);
            const loaders=[...document.querySelectorAll('.loadingSpinner')].filter(el=>el.getClientRects().length);
            return {bottom:box.bottom,height:innerHeight,reachable:action.contains(hit),
                loaders:loaders.map(el=>el.parentElement.className)};
        });
        console.log('Payment controls',JSON.stringify(controls));
        const tender=await page.evaluate(()=>({
            paid:document.querySelector('#unpaid_payment_toggle').checked,
            headline:document.querySelector('.payment-lockable h1 .tendered_total').textContent,
            total:document.querySelector('h3 .tendered_total').textContent,
            pay:document.querySelector('#Partial_amount').value,
            cash:document.querySelector('#tendered_amount').value,
            due:document.querySelector('#tendered_payment').textContent,
            save:!document.querySelector('#save_btn').disabled
        }));
        assert.equal(await page.$eval('#infobar-settings-sidebar-tender-details',
            el=>getComputedStyle(el).contentVisibility),'visible');
        console.log('Review collection',JSON.stringify(tender));
        await capture('collect');
        const stale=mode.endsWith('-stale');
        const disabled=mode.endsWith('-disabled');
        const lost=process.env.CHECK_COLLECTION_LOST==='1';
        if(stale || disabled || lost) await require('./history.cjs').interrupt(page,lost);
        if(disabled) await db.collection('payment_method').updateOne({payment_field:'Cash'},{$set:{enabled:false}});
        if(stale) await db.collection('transaction').updateOne({sale_id:sale._id},{$set:{pending:20}});
        const request=page.waitForResponse(response=>response.request().method()==='PUT' &&
            new URL(response.url()).pathname.startsWith('/sales/'),{timeout:10000});
        await page.click('#save_btn');
        const response=await request;
        const after=await db.collection('sales').findOne({_id:sale._id});
        const ledger=await db.collection('transaction').find({type:'out'}).toArray();
        const stock=(await db.collection('items').findOne({name:'Croissant'})).available_quantity;
        const movements=await db.collection('stocklogs').countDocuments();
        console.log('Collection saved',response.status(),JSON.stringify({
            paid:after.partial_balance,due:after.payment_pending,status:after.payment_status,methods:after.multi_payment,
            ledger:ledger.map(e=>[e.amount,e.pending]),stock,movements
        }));
        await capture('after');
        assert.ok(controls.reachable && controls.bottom<=controls.height);
        assert.equal(Number(tender.total),40);
        assert.equal(Number(tender.headline),due);
        assert.equal(Number(tender.due),due);
        assert.equal(Number(tender.cash),due);
        assert.deepEqual(after.items,sale.items);
        assert.deepEqual(after.date,sale.date);
        assert.deepEqual(after.user_id,sale.user_id);
        assert.ok(new URL(response.url()).pathname.endsWith('/collect'));
        if(stale || disabled || lost) await require('./history.cjs').recovery(page,capture,sale,lost);
        if(stale || disabled){
            assert.equal(response.status(),400);
            assert.equal(after.partial_balance,12);
            assert.equal(after.payment_pending,28);
            assert.equal(ledger[0].pending,stale?20:28);
            assert.equal(stock,9);
            assert.equal(movements,1);
            console.log('PASS',mode);
            return;
        }
        assert.equal(after.partial_balance,40);
        assert.deepEqual(after.multi_payment,{Cash:40});
        assert.equal(response.status(),200);
        assert.equal(after.sales_total,40);
        assert.equal(after.payment_pending,0);
        assert.equal(after.payment_status,'Paid');
        assert.equal(ledger.length,1);
        assert.equal(ledger[0].pending,0);
        assert.equal(stock,9);
        assert.equal(movements,1);
        if(process.env.CHECK_HISTORY==='1') await require('./history.cjs').paid(page,capture,sale);
        if(process.env.CHECK_SALES_LIST==='1') await require('./history.cjs').list(page,capture,db,sale);
        if (checkPickers && process.env.CHECK_HANDOFF_RECEIVING==='1') {
            const counts=async()=>Promise.all(['receivings','items','stocklogs'].map(name=>db.collection(name).countDocuments()));
            const before=await counts();
            const supplier=await db.collection('suppliers').insertOne({
                branch_id:sale.branch_id,license:sale.license,name:'Practice Mill',email:'mill@example.test'
            });
            const pickerLocale=process.env.CHECK_PICKER_LOCALE;
            if(pickerLocale)await page.evaluate(code=>PosnicPro.i18n.change(code),pickerLocale);
            const input='#receiving_add_item_name';
            await page.evaluate(()=>{location.hash='#/receivings/new';});
            await page.waitForSelector(input,{visible:true,timeout:10000});
            await page.reload();
            await page.waitForSelector(input,{visible:true,timeout:15000});
            await page.waitForFunction(()=>!jQuery.active);
            assert.equal(await page.evaluate(()=>location.hash),'#/receivings/new');
            assert.equal(await page.evaluate(()=>PosnicPro.userACL.receiving.write),true);
            const mounted=await page.evaluate(()=>[...document.querySelectorAll('#items_new select.select2')].map(el=>
                !!$(el).data('select2') && el.nextElementSibling?.classList.contains('select2-container')));
            assert.ok(mounted.length>=11 && mounted.every(Boolean),JSON.stringify(mounted));
            if(pickerLocale){
                const pack=require('../../../languages/'+pickerLocale+'.json');
                const labels=await page.evaluate(async()=>{
                    await PosnicPro.i18n.ready;
                    return ['category','variant','tax'].map(name=>{
                        const field=$('#items_'+name), original=field.val();
                        if(original)field.val(null).trigger('change.select2');
                        const text=field.next().find('.select2-selection__placeholder').text();
                        if(original)field.val(original).trigger('change.select2');
                        return text;
                    });
                });
                console.log('Receiving picker labels',pickerLocale,labels);
                assert.deepEqual(labels,[pack.lang_choose_a_category_2,pack.lang_choose_a_variant,pack.lang_module_tax]);
            }
            const supplierInput='#receiving_add_supplier_name';
            await page.click(supplierInput,{count:3});
            await page.waitForFunction(()=>[...document.querySelectorAll('.autocomplete-selected')]
                .some(el=>el.offsetWidth && el.textContent.includes('General Supplier')),{timeout:6000});
            await page.evaluate(()=>{
                const get=PosnicPro.get;
                PosnicPro.get=function(params,done,fail) {
                    if(params.url!=='suppliers/getSuppliersAjaxList' || !params.data.startsWith('query=Practice&'))
                        return get.apply(this,arguments);
                    PosnicPro.get=get;
                    return get.call(this,params,data=>{window.releaseSupplier=()=>done(data);},fail);
                };
            });
            await page.keyboard.type('Practice');
            await page.keyboard.press('Enter');
            assert.deepEqual(await page.evaluate(()=>[$('#receiving_add_supplier_name').val(),
                $('#receiving_add_supplier_id').val(),location.hash]),['Practice','','#/receivings/new']);
            await page.waitForFunction(()=>typeof window.releaseSupplier==='function');
            await capture('supplier-pending');
            await page.evaluate(()=>window.releaseSupplier());
            await page.waitForFunction(()=>[...document.querySelectorAll('.autocomplete-suggestion')]
                .some(el=>el.offsetWidth && el.classList.contains('autocomplete-selected') &&
                    el.textContent.includes('Practice Mill')),{timeout:6000});
            await page.keyboard.press('Enter');
            await page.waitForFunction(id=>document.querySelector('#receiving_add_supplier_id').value===id,{},String(supplier.insertedId));
            await page.focus(input);
            assert.equal(await page.evaluate(()=>document.activeElement.id),'receiving_add_item_name');
            await page.keyboard.type('Croiss',{delay:100});
            await page.waitForFunction(()=>[...document.querySelectorAll('.autocomplete-suggestion')]
                .some(el=>el.offsetWidth && el.textContent.includes('Croissant')),{timeout:6000});
            await capture('receiving');
            await page.keyboard.press('Escape');
            assert.deepEqual(await counts(),before);
            console.log('PASS fresh receiving route, legacy controls and product lookup without saving');
        }
        if(checkPrint){
            const prior=await reads();
            const branchBefore=await db.collection('branches').findOne({_id:sale.branch_id});
            await page.evaluate(()=>{location.hash='#/settings/print';});
            await page.waitForSelector('#rd-custom-heading',{visible:true,timeout:9000});
            await capture('print-editor');
            await page.evaluate(()=>{location.hash='#/settings/printers';});
            await page.waitForSelector('#document-print-settings [data-print-save]',{visible:true,timeout:9000});
            if(prior!==undefined){
                assert.ok(await reads()>prior);
                const choices=await page.$$eval('#document-print-settings [data-setting="printer"]',fields=>
                    fields.map(field=>field.selectedOptions[0]?.textContent));
                console.log('Sales printer choices',choices.slice(0,2));
                assert.deepEqual(choices.slice(0,2),['Counter','Office']);
            }
            await capture('printers');
            assert.deepEqual(await db.collection('branches').findOne({_id:sale.branch_id}),branchBefore);
            console.log('PASS print editor and printer deep links without a branch write');
        }
        if(process.env.CHECK_THEME_KEYS) await require('./checkout-theme-keys.cjs').search(page,capture,db,sale);
        if(process.env.CHECK_WORKSPACE==='1') await require('./workspace.cjs').pages(page,capture);
        if(process.env.CHECK_DAY_END==='1')
            await require('./first-report.cjs')({page,capture,sale,db});
    }
    console.log('PASS',mode);
}

async function checkBalanceThemes(page,capture,key){
    const contrast=require('./contrast.cjs');
    const presets=await page.evaluate(()=>Object.keys(PosnicPro.themeManager.presets));
    await page.setViewport({width:320,height:768,hasTouch:true});
    for(const preset of [...presets,'custom']){
        await page.evaluate(async preset=>{
            document.documentElement.dir=preset==='custom'?'rtl':'ltr';
            PosnicPro.themeManager.applyTheme({preset,overrides:preset==='custom'
                ?{primaryColor:'#006455',bodyBg:'#edf5f1',fontSize:17}:{}});
            await document.fonts.ready;
        },preset);
        for(const selector of ['#balance h3','#balance li','#balance dd:last-child','#balance-action','#balance footer button'])
            assert.ok(await contrast(page,selector)>=4.5,preset+' '+selector);
        assert.ok(await page.$eval('#balance',dialog=>dialog.scrollWidth<=dialog.clientWidth+1 &&
            [...dialog.querySelectorAll('button:not([hidden])')].every(el=>el.offsetHeight>=44 && el.scrollWidth<=el.clientWidth+1)),preset);
        if(preset==='custom')assert.ok(await page.evaluate(()=>{
            const receipt=document.querySelector('#balance h3 bdi');
            const quantity=document.querySelector('#balance li bdi');
            return receipt.textContent.startsWith('#') && getComputedStyle(receipt).direction==='ltr' &&
                getComputedStyle(quantity).direction==='ltr' && quantity.textContent.startsWith('1 ');
        }));
        if(['default','dark','custom'].includes(preset))await capture('bill-'+preset);
    }
    await key('F1');
    await page.waitForSelector('#balance .sale-keytip');
    assert.ok(await page.$eval('#balance .sale-keytip',el=>{
        const tip=el.getBoundingClientRect();
        const back=document.querySelector('#cancel-balance').getBoundingClientRect();
        return el.textContent==='Esc' && tip.left>=back.left-1 && tip.right<=back.right+1 &&
            Math.abs((tip.top+tip.bottom)/2-back.top)<=1;
    }),'Escape hint belongs to Back, including when the payment switch is hidden');
    await capture('back-tip');
    await key('Escape');
    assert.ok(await page.$eval('#balance',el=>el.open));
    console.log('PASS balance 320px, contrast, touch targets and KeyTips',presets.length,'presets plus custom RTL');
}

async function installments({page,mode,db,activate,key,capture,sale,receipt,ledger}){
    const touch=mode.endsWith('touch');
    const lost=mode.endsWith('retry') || mode.endsWith('reload');
    const action='#balance-action',amount='#balance-received';
    const enter=async value=>{
        await page.$eval(amount,el=>{el.focus();el.select();});
        await page.keyboard.type(value);
    };
    const check=async(paid,due,cash,card,count)=>{
        const current=await db.collection('sales').findOne({_id:sale._id});
        assert.equal(await db.collection('sales').countDocuments(),1);
        assert.equal(current.partial_balance,paid);
        assert.equal(current.payment_pending,due);
        assert.equal(current.payment_status,due?'Partialy Paid':'Paid');
        assert.equal(current.balance_installments?.length||0,count);
        const expected=card?{Cash:cash,Card:card}:{Cash:cash};
        assert.deepEqual(current.multi_payment,expected);
        assert.equal((await db.collection('transaction').findOne({_id:ledger._id})).pending,due);
        const drawer=await db.collection('cashregister').findOne({});
        assert.equal(drawer.register_sales.length,1);
        assert.deepEqual(drawer.register_sales[0].multi_payment,expected);
        assert.equal(await db.collection('stocklogs').countDocuments(),1);
        assert.equal((await db.collection('items').findOne({name:'Croissant'})).available_quantity,9);
        console.log('PASS paid',paid,'remaining',due,'ledger and drawer',expected,'installments',count,'stock 9');
    };
    const reopen=async due=>{
        if(touch)await activate('#open-cart');
        await activate('#take-payment');
        assert.equal(await page.$eval('#bill-number',el=>el.value),receipt);
        await key('Enter');
        await page.waitForSelector(amount,{visible:true,timeout:6000});
        assert.equal(await page.$eval(amount,el=>el.value),due);
    };
    if(touch)await page.setViewport({width:320,height:768,hasTouch:true});
    for(const bad of ['0','-1','1.005','28.01']){
        await enter(bad);
        assert.ok(await page.$eval(action,b=>b.disabled));
    }
    await capture('invalid-amount');
    await check(12,28,12,0,0);
    await enter('10.10');
    await activate('#balance-split-toggle');
    await page.keyboard.type('6.25');
    assert.match(await page.$eval('#balance-left',el=>el.textContent),/17[.]90/);
    assert.match(await page.$eval('#balance-split-panel strong',el=>el.textContent),/3[.]85/);
    assert.match(await page.$eval(action,el=>el.textContent),/10[.]10/);
    await capture('installment');
    if(touch)await checkBalanceThemes(page,capture,key);
    const drawer=await db.collection('cashregister').findOne({});
    await activate(action);
    if(lost){
        await page.waitForFunction(()=>document.querySelector('#balance-action').textContent==='Check same payment');
        assert.ok(await page.$eval(amount,el=>el.disabled));
        await check(22.1,17.9,15.85,6.25,1);
        await capture('lost');
        await db.collection('transaction').replaceOne({_id:ledger._id},ledger);
        await db.collection('cashregister').updateOne({_id:drawer._id},{$set:{register_sales:drawer.register_sales}});
        if(mode.endsWith('reload')){
            await page.reload();
            await page.waitForSelector('#desktop-pending-orders',{visible:true,timeout:60000});
            await page.click('#desktop-pending-orders');
            await page.waitForSelector('#desktop-order-recovery section button',{visible:true});
            await capture('recovery');
            await page.click('#desktop-order-recovery section button');
            await page.waitForFunction(()=>document.querySelector('#desktop-pending-orders').hidden);
            await check(22.1,17.9,15.85,6.25,1);
            return;
        }
        await activate(action);
    }
    await page.waitForFunction(()=>!document.querySelector('#balance').open ||
        document.querySelector('#balance [role=alert]').textContent);
    console.log('After collection',await page.$eval('#balance [role=alert]',el=>el.textContent));
    await check(22.1,17.9,15.85,6.25,1);
    await capture('first');
    const copy=require('./payment-receipt.cjs');
    await copy({page,db,sale,key,touch,capture,due:'17.90',paid:'22.10'});
    if(['1','lost'].includes(process.env.POSNIC_TEST_LINKED_PAYMENT))
        return require('./receipt-payment.cjs')({db,ledger,page,key,touch,activate,capture,check,enter,action,amount,receipt});
    await reopen('17.90');
    await enter('7.89');
    await capture('second');
    await activate(action);
    await page.waitForSelector('#balance:not([open])');
    await check(29.99,10.01,23.74,6.25,2);
    await reopen('10.01');
    await capture('final');
    await activate(action);
    await page.waitForSelector('#balance:not([open])');
    await check(40,0,33.75,6.25,2);
    await capture('paid');
    await copy({page,db,sale,key,touch,capture,due:'0.00',paid:'40.00',lookup:true});
    await check(40,0,33.75,6.25,2);
}
