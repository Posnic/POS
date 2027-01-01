const assert=require('node:assert/strict');
const puppeteer=require('../../../api/node_modules/puppeteer');

async function run(){
    if(process.argv.includes('--invoice-post-conflict') && !process.argv.includes('--shift-roundtrip'))
        throw Error('--invoice-post-conflict requires --shift-roundtrip to enable the drawer');
    const barcodeOnly=process.argv.includes('--barcode-only');
    if(barcodeOnly && !process.argv.includes('--barcodes'))throw Error('--barcode-only requires --barcodes');
    const optionalTeam=process.argv.includes('--optional-team');
    if(optionalTeam && (!process.argv.includes('--barcodes') || process.argv.includes('--seller') ||
        process.argv.includes('--seller-scanner')))throw Error('--optional-team needs a standalone barcode run');
    const scannerInterval=process.argv.includes('--scanner-interval');
    const continuous=process.argv.includes('--continuous');
    const minuteArabic=process.argv.includes('--minute-ar');
    if(minuteArabic&&!process.argv.includes('--minute'))throw Error('--minute-ar requires --minute');
    if(continuous && !scannerInterval)throw Error('--continuous requires --scanner-interval');
    if(scannerInterval && !(process.argv.includes('--minute') && process.argv.includes('--barcodes'))){
        throw Error('--scanner-interval requires --minute --barcodes');
    }
    const restricted=process.argv.includes('--restricted');
    const outstandingCustomers=process.argv.includes('--outstanding-customers');
    const shiftReports=process.argv.includes('--shift-reports');
    if(shiftReports && (restricted || !process.argv.includes('--shift-roundtrip') || !process.argv.includes('--many-registers'))){
        throw Error('--shift-reports requires an unrestricted --shift-roundtrip --many-registers fixture');
    }
    const photos=process.argv.includes('--product-photos') && require('./product-photos.cjs');
    const fixture=await require('./shop.cjs').start({restricted});
    let browser,page,timing;
    try{
        const branches=fixture.db.collection('branches');
        if(process.argv.includes('--quote-review') || process.argv.includes('--quote-rounding'))await branches.updateOne({branch_name:'Test Bakery'},
            {$set:{quotes_enable:true}});
        if(process.argv.includes('--quote-unit'))await branches.updateOne({branch_name:'Test Bakery'},
            {$set:{invoices_enable:true}});
        if(photos)await photos.seed(fixture.db);
        const packs=process.argv.includes('--selling-packs') && require('./selling-packs.cjs');
        if(packs)await packs.seed(fixture.db);
        const weightSale=process.argv.includes('--weight-sale') && require('./weight-sale.cjs');
        if(weightSale)await weightSale.seed(fixture.db);
        if(process.argv.includes('--scan-draft'))await branches.updateOne({branch_name:'Test Bakery'},
            {$set:{invoices_enable:true,quotes_enable:true}});
        if(process.argv.includes('--paired-invoices'))process.env.POSNIC_SYNC_PAIRED='1';
        const documentLines=process.argv.includes('--document-lines');
        const counterInvoices=(documentLines || process.argv.includes('--counter-invoices')) && require('./counter-invoices.cjs');
        const invoices=counterInvoices && await counterInvoices.seed(fixture.db);
        const counterQuotes=(documentLines || process.argv.includes('--counter-quotes')) && require('./counter-quotes.cjs');
        const quotes=counterQuotes && await counterQuotes.seed(fixture.db);
        if(process.argv.includes('--invoice-rounding'))await fixture.db.collection('branches')
            .updateOne({branch_name:'Test Bakery'},{$set:{roundOff:true,invoices_enable:true,time_zone:'America/Los_Angeles',custom_charges_enable:process.argv.includes('--manual-rounding')}});
        if(process.argv.includes('--quote-rounding'))await fixture.db.collection('branches')
            .updateOne({branch_name:'Test Bakery'},{$set:{roundOff:true,custom_charges_enable:false}});
        if(process.argv.includes('--quote-charges'))await fixture.db.collection('branches')
            .updateOne({branch_name:'Test Bakery'},{$set:{custom_charges_enable:true}});
        if(documentLines)await require('./document-lines.cjs').seed(fixture.db,quotes[0],invoices[0]);
        const hideFinancials=restricted || (process.argv.includes('--layout-balance') && process.argv.includes('--no-reprint'));
        if(outstandingCustomers){
            const role=await fixture.db.collection('users').updateOne(
                {username:'bakery',usertype:hideFinancials?'cashier':'owner'},
                {$set:{'access.customer':{read:true,write:false},'access.dashboard.financials':!hideFinancials}});
            assert.equal(role.matchedCount,1);
        }else if(process.argv.includes('--checkout-entry') && !process.argv.includes('--no-customers')){
            const owner=await fixture.db.collection('users').updateOne(
                {username:'bakery',usertype:'owner'},{$set:{'access.customer':{read:true,write:true}}});
            assert.equal(owner.matchedCount,1);
        }
        const paymentEditor=process.argv.includes('--payment-editor');
        const settingsTools=process.argv.includes('--settings-tools');
        const walletTest=process.argv.includes('--customer-wallet');
        const walletRecovery=process.argv.includes('--wallet-recovery');
        if(walletRecovery){
            await fixture.db.collection('branches').updateOne({branch_name:'Test Bakery'},{$set:{module_credit_enable:true}});
            await fixture.db.collection('users').updateOne({username:'bakery'},{$set:{
                'access.customer':{read:true,write:true},'access.dashboard.financials':true
            }});
        }
        if(walletTest){
            await fixture.db.collection('branches').updateOne({branch_name:'Test Bakery'},{$set:{time_zone:'Asia/Kathmandu'}});
            const account=await fixture.db.collection('users').updateOne(
                {username:'bakery',usertype:restricted?'cashier':'owner'},
                {$set:{'access.customer':{read:true,write:!restricted},'access.dashboard.financials':!restricted}});
            assert.equal(account.matchedCount,1);
        }
        const creditList=process.argv.includes('--credit-list');
        if(creditList)await branches.updateOne({branch_name:'Test Bakery'},{$set:{module_credit_enable:true}});
        if(paymentEditor || settingsTools || creditList){
            const owner=await fixture.db.collection('users').updateOne(
                {username:'bakery',usertype:'owner'},{$set:{'access.branch':{read:true,write:true}}});
            assert.equal(owner.matchedCount,1);
        }
        const couponTest=process.argv.includes('--coupon-flow');
        const tipTest=process.argv.includes('--staff-tip');
        if(couponTest)await branches.updateOne({branch_name:'Test Bakery'},{$set:{module_marketing_enable:true}});
        if(!restricted && ((outstandingCustomers && !hideFinancials && !process.argv.includes('--summary-only')) || shiftReports || process.argv.includes('--receipt-currencies'))){
            const grant=await fixture.db.collection('users').updateOne(
                {username:'bakery',usertype:'owner'},{$set:{'access.report.read':true,plan:{name:'premium'}}});
            assert.equal(grant.matchedCount,1);
        }
        if(process.argv.includes('--ask-quantity')){
            const result=await branches.updateOne({branch_name:'Test Bakery'},{$set:{sales_ask_quantity:true}});
            assert.equal(result.matchedCount,1);
        }
        if(process.argv.includes('--dining-entry') || process.argv.includes('--history-choices')){
            const settings={table_options:true};
            if(process.argv.includes('--history-choices')) settings.time_zone='Pacific/Kiritimati';
            await branches.updateOne({branch_name:'Test Bakery'},{$set:settings});
        }
        if(process.argv.includes('--shift-roundtrip')){
            await branches.updateOne({branch_name:'Test Bakery'},{$set:{cash_register_enable:true,currency_code:'INR',currency:'\u20b9',
                register:process.argv.includes('--many-registers') ? Array.from({length:13},(_,index)=>({
                    register_id:String(701+index).padStart(24,'0'),register_name:'Counter '+(701+index)
                })) : [{register_id:'000000000000000000000703',register_name:'Counter 703'}]}});
        }
        if(optionalTeam)await require('./seller.cjs').seed(fixture.db,true,'optional');
        const scanSeller=process.argv.includes('--seller-scanner');
        const manager=process.argv.includes('--checkout-approval');
        const limit=manager || process.argv.includes('--line-limit') || process.argv.includes('--cap-recovery');
        const denied=process.argv.includes('--line-denied');
        const quickEditOff=process.argv.includes('--line-disabled');
        if(limit || denied)await fixture.db.collection('users').updateOne({username:'bakery'},{$set:{
            usertype:'cashier','access.pos':{discount_apply:!denied,price_override:true,discount_max_percent:10}
        }});
        const approval=manager && await require('./checkout-approval.cjs').seed(fixture.db);
        if(quickEditOff)await fixture.db.collection('branches').updateOne({branch_name:'Test Bakery'},
            {$set:{sale_quick_edit_enable:false}});
        const customerDisplay=process.argv.includes('--customer-display');
        const settleHold=process.argv.includes('--hold-settle');
        const holdRetry=settleHold || process.argv.includes('--hold-retry') || process.argv.includes('--hold-reload');
        if(scanSeller || customerDisplay || holdRetry || process.argv.includes('--parked-search') || process.argv.includes('--classic-fields'))
            await require('./seller.cjs').seed(fixture.db,process.argv.includes('--classic-notes'));
        const compactHeader=process.argv.includes('--compact-header') && require('./compact-header.cjs');
        if(compactHeader)await fixture.db.collection('branches').updateOne({branch_name:'Test Bakery'},
            {$set:{branch_name:'Develop Sandbox Store'}});
        const keySearch=process.argv.includes('--key-search');
        const salesTeam=(keySearch || process.argv.includes('--seller')) && require('./seller.cjs');
        if(salesTeam)await salesTeam.seed(fixture.db,true);
        const branchReview=process.argv.includes('--branch-reopen') && require('./branch-reopen.cjs');
        const returnLayout=process.argv.includes('--return-layout') && require('./return-layout.cjs');
        if(returnLayout)await returnLayout.seed(fixture.db);
        const headerBranches=process.argv.includes('--header-languages') ? require('./header-languages.cjs') :
            process.argv.includes('--header-add') ? require('./header-add.cjs') :
            process.argv.includes('--branch-currency') ? require('./branch-currency.cjs') :
            process.argv.includes('--header-branches') && require('./header-branches.cjs');
        if(headerBranches)await headerBranches.seed(fixture.db);
        const outlets=branchReview && await branchReview.seed(fixture.db);
        const delayedCatalogue=process.argv.includes('--catalogue-delay');
        const rtlCatalogue=process.argv.includes('--catalogue-rtl');
        const large=delayedCatalogue || rtlCatalogue || process.argv.includes('--large');
        const smallSearch=process.argv.includes('--small-search');
        if(smallSearch)await fixture.db.collection('items').updateOne({name:'Croissant'},
            {$set:{barcodes:['8123000001199'],short_code:'BAKE42'}});
        if(large)await require('./catalogue.cjs').seed(fixture.db,(rtlCatalogue || delayedCatalogue)?45:1200);
        browser=await puppeteer.launch({headless:true});
        page=await browser.newPage();
        if(photos)photos.track(page);
        let rosterReady;
        if(optionalTeam)page.on('response',response=>{
            if(new URL(response.url()).pathname==='/sales-team/lookup' && response.ok())rosterReady=response;
        });
        const tileRequests=[];
        const checkoutEntry=process.argv.includes('--checkout-entry');
        const restrictedBasket=process.argv.includes('--basket-fields') && process.argv.includes('--basket-no-access');
        // A forbidden or aborted request can disappear when navigating from
        // the dashboard to the till. Count attempts as well as responses.
        let tileAttempts=0;
        if(checkoutEntry || restrictedBasket)page.on('request',request=>{
            const url=new URL(request.url());
            if(url.pathname==='/categories' && url.searchParams.get('limit')==='200')tileAttempts++;
        });
        if(checkoutEntry){
            const bakery=await fixture.db.collection('branches').findOne({branch_name:'Test Bakery'});
            const category=await fixture.db.collection('categories').updateOne(
                {name:'Food',license:bakery.license},{$set:{branch_id:bakery._id,tile_color:'#215846'}});
            assert.equal(category.matchedCount,1);
            page.on('response',response=>{
                const url=new URL(response.url());
                if(url.pathname==='/categories' && url.searchParams.get('limit')==='200')tileRequests.push(response.status());
            });
        }
        page.setDefaultTimeout(60000);
        const errors=[];
        page.on('pageerror',error=>{errors.push(error.message);console.error(error.message);});
        page.on('response',r=>{if(r.status()>=400)console.log(new URL(r.url()).pathname,r.status());});
        await page.setViewport({width:1366,height:768,hasTouch:manager || process.argv.includes('--stock-resize')});
        process.env.DEMO_MODE='false';
        await page.goto(fixture.origin+'/public/login.html');
        await page.waitForSelector('#username',{visible:true});
        if(process.argv.includes('--recipient'))return await require('./recipient.cjs')(page,fixture);
        if(process.argv.includes('--role-card'))return await require('./role-card.cjs')(page);
        await page.evaluate(()=>{for(const field of ['username','password'])document.getElementById(field).value='';});
        await page.type('#username','bakery');
        await page.type('#password',fixture.password);
        assert.equal(await page.$eval('#password',el=>el.value.length),fixture.password.length);
        if(process.argv.includes('--dashboard-focus'))await page.keyboard.press('Enter');
        else await page.click('#login_button');
        if(process.argv.includes('--shift-roundtrip')){
            process.env.DEMO_MODE='true';
            await page.waitForSelector('#registerselect_form #choose_register_model',{visible:true});
            await require('./shift-roundtrip.cjs')(page,fixture);
            if(!counterInvoices && !process.argv.includes('--minute') && !process.argv.includes('--shift-sales'))return;
        }
        if(branchReview || headerBranches || returnLayout)await require('./branch-reopen.cjs').selectBakery(page);
        await page.waitForFunction(()=>location.pathname.endsWith('dashboard.html')&&localStorage.getItem('branch_id_set'));
        if(outstandingCustomers)return await require('./outstanding-customers.cjs')(page,fixture.db);
        if(process.argv.includes('--boot-recovery'))return await require('./boot-recovery.cjs')(page,fixture);
        if(returnLayout)return await returnLayout.exercise(page,fixture);
        if(process.argv.includes('--wallet-sale-removal'))return await require('./wallet-sale-removal.cjs')(page,fixture);
        if(process.argv.includes('--history-choices'))return await require('./history-choices.cjs')(page,fixture);
        if(process.argv.includes('--recovered-register'))return await require('./recovered-register.cjs')(page,fixture);
        if(process.argv.includes('--receipt-currencies'))return await require('./receipt-currencies.cjs')(page,fixture);
        if(process.argv.includes('--checkout-entry')){
            await page.waitForFunction(()=>location.hash==='#/dashboard');
            await require('./checkout-entry.cjs')(page,fixture.db,name=>page.screenshot({path:process.env.BOARD+'/'+name+'.png'}));
            const denied=process.argv.includes('--no-customers');
            assert.equal(tileAttempts,denied?0:1);
            assert.deepEqual(tileRequests,denied?[]:[200]);
            const inherited=await page.evaluate(()=>Object.values(PosnicPro.sales._catTiles).some(tile=>tile.color==='#215846'));
            assert.equal(inherited,!denied);
            console.log('Category tile responses',tileRequests,'inherited',inherited);
            return;
        }
        if(process.argv.includes('--sale-tools'))return await require('./sale-tools.cjs')(page,fixture);
        if(process.argv.includes('--theme-start'))return await require('./theme-start.cjs')(page,fixture);
        if(headerBranches)return await headerBranches(page);
        if(settingsTools){
            process.env.DEMO_MODE='true';
            await page.reload({waitUntil:'domcontentloaded'});
            return await require('./settings-tools.cjs')(page);
        }
        if(walletTest){
            process.env.DEMO_MODE='true';
            await page.reload({waitUntil:'domcontentloaded'});
            return await require('./customer-wallet.cjs')(page,fixture.db,name=>
                page.screenshot({path:process.env.BOARD+'/'+name+'.png'}),restricted);
        }
        if(creditList){
            process.env.DEMO_MODE='true';
            await page.reload({waitUntil:'domcontentloaded'});
            return await require('./credit-outstanding.cjs')(page,fixture.db,name=>
                page.screenshot({path:process.env.BOARD+'/'+name+'.png'}));
        }
        if(paymentEditor)return await require('./payment-editor.cjs')(page,fixture);
        if(process.argv.includes('--dashboard-focus'))return await require('./dashboard-focus.cjs')(page,fixture);
        if(process.argv.includes('--catalog-display'))return await require('./catalog-display.cjs')(page,fixture);
        if(customerDisplay){
            process.env.DEMO_MODE='true';
            await require('./customer-display.cjs')(page,fixture);
            return;
        }
        if(scanSeller){
            process.env.DEMO_MODE='true';
            await require('./seller-scanner.cjs')(page,fixture);
            return;
        }
        if(process.argv.includes('--classic-fields')){
            await require('./classic-fields.cjs')(page,fixture);
            return;
        }
        if(process.argv.includes('--count')){
            await page.waitForFunction(()=>typeof window.PosnicPro?.sales?.defaultDenominations==='function');
            assert.deepEqual(await page.evaluate(()=>PosnicPro.sales.defaultDenominations()),[1,2,5,10,20,50,100,200,500]);
        }
        process.env.DEMO_MODE='true';
        if(process.argv.includes('--layout-entry')){
            await page.reload({waitUntil:'domcontentloaded'});
            await require('./layout-entry.cjs')(page,fixture);
            assert.deepEqual(errors,[]);
            return;
        }
        const open=()=>page.goto(fixture.origin+'/public/keyboard-sale.html');
        const response=()=>page.waitForResponse(r=>new URL(r.url()).pathname==='/sales/keyboard-preview');
        if(process.argv.includes('--regional-checkout')){
            for(const [locale,code] of [['zh-Hant-HK','zh-TW'],['zh-SG','zh-CN'],['fil-PH','tl'],['no-NO','nb'],['nl-BE','nl']]){
                const pack=require('../../../languages/'+code+'.json');
                await page.evaluate(value=>localStorage.setItem('language_code',value),locale);
                const [session]=await Promise.all([response(),open()]);
                assert.equal(session.status(),200);
                await page.waitForSelector('#product-query:focus',{timeout:15000});
                assert.equal(await page.evaluate(()=>document.documentElement.lang),locale);
                await page.click('#open-guide');
                await page.waitForSelector('#close-guide',{visible:true});
                assert.equal(await page.$eval('#close-guide',el=>el.textContent),pack.lang_close,locale);
                await page.click('#edit-keys');
                assert.equal(await page.$eval('#key-editor p',el=>el.textContent),pack.lang_modern_keys_scope);
                assert.equal(await page.$eval('#key-editor section',el=>el.getClientRects().length),0);
                const wide=page.viewport();
                if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/keys-'+locale+'.png'});
                await page.setViewport({width:320,height:600});
                await page.waitForFunction(()=>document.querySelector('#sale-guide').clientWidth<=innerWidth);
                assert.equal(await page.$eval('#sale-guide',el=>el.scrollWidth<=el.clientWidth),true,locale);
                if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/narrow-'+locale+'.png'});
                await page.click('#key-action');
                await page.waitForSelector('#key-editor input[role=combobox]:focus');
                await page.keyboard.press('Escape');
                assert.equal(await page.$eval('#key-editor section',el=>el.getClientRects().length),0);
                await page.setViewport(wide);
                await page.keyboard.press('Escape');
                console.log('Regional checkout',locale,code);
            }
            assert.equal(await fixture.db.collection('sales').countDocuments(),0);
            assert.deepEqual(errors,[]);
            return;
        }
        if(process.argv.includes('--dining-entry')){
            await require('./dining-entry.cjs')(page,fixture);
            return;
        }
        if(process.argv.includes('--register-recovery')){
            const check=async(code,route,name)=>{
                const [blocked]=await Promise.all([response(),open()]);
                assert.equal(blocked.status(),409);
                const result=await blocked.json();
                assert.equal(result.code,code);
                await page.waitForSelector('.sale-recovery a:focus');
                assert.equal(await page.$eval('.sale-recovery a:focus',el=>el.getAttribute('href')),route);
                assert.equal(await page.$('#kb-save,#find-return,a[href="login.html"]'),null);
                assert.equal(await page.evaluate(()=>document.body.scrollWidth<=innerWidth),true);
                if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/'+name+'.png'});
            };
            await page.setViewport({width:320,height:568});
            await branches.updateOne({branch_name:'Test Bakery'},{$set:{cash_register_enable:true,
                register:[{register_id:'000000000000000000000703',register_name:'Counter 703'}]}});
            const classic='dashboard.html#/sales/new';
            await check('REGISTER_REQUIRED','dashboard.html?checkRegister=1#/sales/new','closed');
            await page.setViewport({width:1366,height:768});
            await Promise.all([
                page.waitForNavigation({waitUntil:'domcontentloaded',timeout:120000}),
                page.keyboard.press('Enter')
            ]);
            await page.waitForSelector('#salesRegisterModal.show #sales_choose_register_model',{visible:true,timeout:120000});
            await page.waitForFunction(()=>document.querySelector('#sales_choose_register_model').textContent.includes('Counter 703'));
            if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/choose-register.png'});
            console.log('STATE Enter reached Classic register picker with assigned counter');
            await page.setViewport({width:320,height:568});
            await branches.updateOne({branch_name:'Test Bakery'},{$set:{cash_register_enable:false}});
            await fixture.db.collection('payment_method').updateOne({payment_field:'Cash'},{$set:{enabled:false}});
            await check('CASH_UNAVAILABLE',classic,'cash-disabled');
            assert.equal(await fixture.db.collection('sales').countDocuments(),0);
            assert.equal(await fixture.db.collection('cashregister').countDocuments(),0);
            console.log('STATE closed register and disabled cash routed without opening a shift or saving a sale');
            return;
        }
        if(process.argv.includes('--route-recovery')){
            process.env.DEMO_MODE='false';
            await page.setViewport({width:320,height:568});
            const [blocked]=await Promise.all([response(),open()]);
            assert.equal(blocked.status(),404);
            await page.waitForSelector('.sale-recovery a:focus');
            assert.equal(await page.$eval('.sale-recovery a:focus',el=>el.getAttribute('href').endsWith('dashboard.html')),true);
            assert.equal(await page.$('#kb-save,#find-return,a[href="login.html"]'),null);
            if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/unavailable.png'});
            await page.setRequestInterception(true);
            let failed=false;
            page.on('request',req=>{
                if(!failed && new URL(req.url()).pathname==='/sales/keyboard-preview'){
                    failed=true;
                    return req.respond({status:503,body:'Unavailable'});
                }
                return req.continue();
            });
            process.env.DEMO_MODE='true';
            await open();
            await page.waitForSelector('.sale-recovery a:focus');
            assert.equal(await page.$eval('.sale-recovery a:focus',el=>el.textContent),'Try again');
            await page.keyboard.press('Enter');
            await page.waitForSelector('#product-query:focus',{timeout:20000});
            assert.equal(await fixture.db.collection('sales').countDocuments(),0);
            console.log('STATE non-demo dashboard and transient outage keyboard retry passed');
            return;
        }
        if(process.argv.includes('--startup')){
            await page.evaluate(()=>localStorage.setItem('language_code','ar'));
            await page.setCacheEnabled(false);
            const modules=[];
            await page.setRequestInterception(true);
            page.on('request',request=>{
                const url=new URL(request.url());
                if(url.pathname.endsWith('.mjs')){
                    modules.push(url.pathname);
                    if(modules.length===1)return request.respond({status:503,body:''});
                }
                return request.continue();
            });
            await open();
            await page.waitForSelector('#notice button',{timeout:6000});
            assert.equal(await page.$('#product-query'),null);
            await page.waitForFunction(()=>document.documentElement.dir==='rtl' &&
                document.querySelector('#notice button').textContent!=='Try again',{timeout:6000});
            assert.equal(await page.evaluate(()=>document.activeElement.matches('#notice button')),true);
            await page.keyboard.press('Enter');
            for(const locale of ['ar','en','ta','de']){
                if(locale!=='ar'){
                    await page.evaluate(code=>localStorage.setItem('language_code',code),locale);
                    await page.reload();
                }
                await page.waitForSelector('.keyboard-sale',{timeout:10000});
                assert.equal(await page.evaluate(()=>document.documentElement.lang),locale);
                assert.equal(await page.evaluate(()=>document.activeElement.id),'product-query');
            }
            const entry='/public/script/modern/sandbox.mjs';
            assert.deepEqual(modules,[entry,'/public/script/modern/language.mjs',...Array(4).fill(entry)]);
            assert.equal(await fixture.db.collection('sales').countDocuments(),0);
            assert.deepEqual(errors,[]);
            console.log('One sale module per cold load, 503 retry and four locales passed');
            return;
        }
        if(minuteArabic || rtlCatalogue || process.argv.includes('--stock-rtl') || process.argv.includes('--quote-split-ar') || process.argv.includes('--quantity-ar'))await page.evaluate(()=>localStorage.setItem('language_code','ar'));
        if(process.argv.includes('--wrapped-cash') || process.argv.includes('--zero-due') || process.argv.includes('--scan-draft'))await page.evaluate(()=>localStorage.setItem('language_code','ta'));
        if(weightSale && process.argv.includes('--weight-tamil'))await page.evaluate(()=>localStorage.setItem('language_code','ta'));
        if(weightSale && process.argv.includes('--scale-sim'))await weightSale.simulate(page);
        const [first]=await Promise.all([response(),open()]);
        assert.equal(first.status(),restricted?403:200);
        if(restricted){
            assert.equal(await page.$('#product-query'),null);
            await page.waitForSelector('.sale-recovery a:focus');
            assert.equal(await page.$eval('.sale-recovery a:focus',el=>el.textContent),'Dashboard');
            console.log('Restricted cashier denied');
            return;
        }
        const session=await first.json();
        if(process.argv.includes('--collection-key')){
            await page.evaluate(scope=>{
                const saved=JSON.parse(localStorage.getItem(scope)||'{}');
                saved['page:keyboard-sale.cash-received']='Ctrl+F8';
                localStorage.setItem(scope,JSON.stringify(saved));
            },'posnic.keys.v1.'+JSON.stringify([session.user,session.branch]));
        }
        if(process.argv.includes('--zero-due')){
            await require('./zero-due.cjs')(page,fixture);
            assert.deepEqual(errors,[]);
            return;
        }
        if(documentLines){
            await require('./document-lines.cjs').exercise(page,fixture);
            assert.deepEqual(errors,[]);
            return;
        }
        if(counterInvoices){
            await counterInvoices.exercise(page,fixture,session,invoices);
            assert.deepEqual(errors,[]);
            return;
        }
        if(process.argv.includes('--invoice-rounding')){
            await require('./quote-rounding.cjs').exercise(page,{...fixture,invoice:true},session);
            assert.deepEqual(errors,[]);
            return;
        }
        if(process.argv.includes('--quote-rounding')){
            await require('./quote-rounding.cjs').exercise(page,fixture,session);
            assert.deepEqual(errors,[]);
            return;
        }
        if(process.argv.includes('--quote-charges')){
            await require('./quote-charges.cjs').exercise(page,fixture,session);
            assert.deepEqual(errors,[]);
            return;
        }
        if(process.argv.includes('--quote-split')){
            await require('./quote-split.cjs').exercise(page,fixture,session);
            assert.deepEqual(errors,[]);
            return;
        }
        if(process.argv.includes('--quote-review')){
            await require('./quote-review.cjs').exercise(page,fixture,session);
            assert.deepEqual(errors,[]);
            return;
        }
        if(process.argv.includes('--quote-checkout')){
            await require('./quote-checkout.cjs').exercise(page,fixture,session);
            assert.deepEqual(errors,[]);
            return;
        }
        if(counterQuotes){
            await counterQuotes.exercise(page,fixture,session,quotes);
            assert.deepEqual(errors,[]);
            return;
        }
        if(process.argv.includes('--hold-permissions')){
            await page.waitForSelector('.keyboard-sale');
            const deniedRead=process.argv.includes('--write-only');
            assert.equal(!!await page.$('#parked'),!deniedRead);
            assert.equal(!!await page.$('#hold-sale'),!deniedRead);
            for(const query of [{search:'Guest'},{holdId:'000000000000000000000001'}]){
                const result=await page.evaluate((expectedBranch,fields)=>new Promise(resolve=>window.PosnicPro.get({
                    url:'sales/getLatestSales',data:{type:'hold',...fields,expectedBranch},quietStatuses:[403]
                },()=>resolve(200),xhr=>resolve(xhr.status))),deniedRead?session.branch:'000000000000000000000000',query);
                assert.equal(result,403);
            }
            assert.equal(await fixture.db.collection('sales').countDocuments(),0);
            console.log(deniedRead?'Write-only parked search denied':'Changed branch parked search denied');
            return;
        }
        if(process.argv.includes('--points-save') || process.argv.includes('--points-recovery')){
            await require('./points-save.cjs')(page,fixture,process.argv.includes('--points-recovery'));
            return;
        }
        const pointsLayout=process.argv.includes('--touch-points')?'grid':process.argv.includes('--modern-points')?'modern':
            process.argv.includes('--narrow-points')?'narrow':null;
        if(pointsLayout){
            await require('./points-touch.cjs')(page,fixture,pointsLayout);
            assert.deepEqual(errors,[]);
            return;
        }
        if(process.argv.includes('--paired-points')){
            assert.equal(fixture.db.databaseName,'new_sale_review');
            const prior=process.env.POSNIC_SYNC_PAIRED;
            try{
                process.env.POSNIC_SYNC_PAIRED='1';
                await page.reload({waitUntil:'domcontentloaded'});
                await require('./loyalty-hold.cjs')(page,fixture,false,'paired');
            }finally{
                if(prior===undefined)delete process.env.POSNIC_SYNC_PAIRED;
                else process.env.POSNIC_SYNC_PAIRED=prior;
            }
            return;
        }
        const repair=process.argv.includes('--points-reopen')?'reopen':process.argv.includes('--points-repair');
        if(repair || process.argv.includes('--loyalty-hold') || process.argv.includes('--points-payment')){
            // Exercise normal customer selection without rewriting requests.
            await require('./loyalty-hold.cjs')(page,fixture,repair || process.argv.includes('--points-payment'),repair);
            return;
        }
        if(process.argv.includes('--price-review')){
            await require('./price-review.cjs')(page,fixture);
            assert.deepEqual(errors,[]);
            return;
        }
        if(tipTest){
            await require('./staff-tip.cjs')(page,fixture);
            return;
        }
        if(couponTest){
            await require('./coupon-flow.cjs')(page,fixture);
            assert.deepEqual(errors,[]);
            return;
        }
        if(manager){
            await require('./checkout-approval.cjs').exercise(page,fixture.db,approval);
            assert.deepEqual(errors,[]);
            return;
        }
        if(process.argv.includes('--cap-recovery')){
            await require('./line-discount.cjs').recover(page,fixture.db);
            assert.deepEqual(errors,[]);
            return;
        }
        if(limit || denied || quickEditOff || process.argv.includes('--line-discount')){
            await page.waitForSelector('.keyboard-sale');
            await require('./line-discount.cjs')(page,fixture.db,{limit,hidden:denied || quickEditOff});
            assert.deepEqual(errors,[]);
            return;
        }
        if(process.argv.includes('--basket-fields')){
            await require('./basket-fields.cjs')(page,fixture,session);
            if(restrictedBasket){
                assert.equal(tileAttempts,0,'restricted dashboard requested category styling before till entry');
                console.log('STATE no category styling request during restricted till entry');
            }
            assert.deepEqual(errors,[]);
            return;
        }
        if(process.argv.includes('--find-return')){
            await require('./find-return.cjs')(page,fixture);
            assert.deepEqual(errors,[]);
            return;
        }
        if(process.argv.includes('--cash-return')){
            await require('./cash-return.cjs')(page,fixture,session);
            assert.deepEqual(errors,[]);
            return;
        }
        if(process.argv.includes('--first-scan')){
            assert.ok(large,'--first-scan requires --large');
            await page.waitForSelector('.keyboard-sale');
            await require('./first-scan.cjs')(page,fixture.db);
            assert.deepEqual(errors,[]);
            return;
        }
        if(delayedCatalogue){
            await require('./catalogue.cjs').interrupt(page,fixture.db,'8123000000020','SKU0020',async name=>{
                if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/'+name+'.png'});
            });
            assert.deepEqual(errors,[]);
            return;
        }
        if(rtlCatalogue){
            await require('./catalogue.cjs').rtl(page,fixture.db);
            assert.deepEqual(errors,[]);
            return;
        }
        if(large && !optionalTeam && !process.argv.includes('--minute') && !process.argv.includes('--spelling')){
            await page.waitForSelector('.keyboard-sale');
            await require('./catalogue.cjs').exercise(page,fixture.db,session);
            assert.deepEqual(errors,[]);
            return;
        }
        const {catalog}=session;
        if(!large)assert.deepEqual(catalog.map(item=>item.name),['Cinnamon Roll','Croissant','Danish Pastry','Sourdough']);
        await page.waitForSelector('.keyboard-sale');
        if(!photos)for(const layout of ['grid','modern','keyboard'])await page.select('.layout-choice',layout);
        if(compactHeader){
            await compactHeader.exercise(page,session);
            assert.deepEqual(errors,[]);
            return;
        }
        if(process.argv.includes('--stock-entry')){
            await require('./stock-entry.cjs')(page,fixture.db,session);
            assert.deepEqual(errors,[]);
            return;
        }
        if(process.argv.includes('--quick-sale')){
            await require('./quick-sale.cjs')(page,fixture.db,session);
            assert.deepEqual(errors,[]);
            return;
        }
        if(process.argv.includes('--key-profile')){
            await require('./key-profile.cjs')(page,fixture.db,session);
            assert.deepEqual(errors,[]);
            return;
        }
        if(keySearch){
            await require('./key-search.cjs')(page,fixture.db);
            assert.deepEqual(errors,[]);
            return;
        }
        if(salesTeam){
            await salesTeam.exercise(page,fixture.db,session);
            assert.deepEqual(errors,[]);
            return;
        }
        if(process.argv.includes('--scan-retry')){
            await require('./scan-retry.cjs')(page,fixture.db,{
                direct:process.argv.includes('--direct-save') || process.argv.includes('--direct-preview'),
                preview:process.argv.includes('--direct-preview'),
                capture:async name=>{if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/'+name+'.png'});}
            });
            assert.deepEqual(errors,[]);
            return;
        }
        if(process.argv.includes('--early-scan')){
            await require('./early-scan.cjs')(page,fixture.db);
            assert.deepEqual(errors,[]);
            return;
        }
        if(process.argv.includes('--scan-draft')){
            await require('./scan-draft.cjs')(page,fixture.db);
            assert.deepEqual(errors,[]);
            return;
        }
        if(process.argv.includes('--missed-scan')){
            await require('./missed-scan.cjs')(page,fixture.db);
            assert.deepEqual(errors,[]);
            return;
        }
        if(process.argv.includes('--layout-search')){
            const press=k=>page.keyboard.press(k);
            const chord=async(m,k)=>{await page.keyboard.down(m);await press(k);await page.keyboard.up(m);};
            const query='#product-query';
            const note='No sugar · بدون سكر';
            await press('F2');await page.keyboard.type('Cro');await press('Enter');
            await page.waitForSelector('#kb-save:enabled');
            await chord('Alt','8');await page.waitForSelector('#note-editor[open]');
            await page.keyboard.sendCharacter(note);await chord('Control','Enter');
            for(const layout of ['modern','grid','keyboard','grid']){
                await page.select('.layout-choice',layout);
                assert.equal(await page.$$eval('.lines > div',els=>els.length),1);
                await chord('Alt','8');await page.waitForSelector('#note-editor[open]',{timeout:3500});
                assert.equal(await page.$eval('#note-editor textarea',el=>el.value),note);
                await press('Escape');
                console.log('Preserved',layout);
            }
            await press('F2');await page.keyboard.type('Danish');
            await page.waitForFunction(()=>document.querySelector('.shelf').innerText.includes('Danish'));
            for(const width of [1366,390]){
                await page.setViewport({width,height:768});
                if(width===390)await page.click('#open-cart');
                await page.click('#review');
                const state=()=>page.evaluate(()=>[document.querySelector('#cash').open,document.activeElement.id,
                    document.activeElement.value,document.activeElement.selectionStart,document.activeElement.selectionEnd]);
                assert.deepEqual(await state(),[false,'product-query','Danish',0,6]);
                assert.equal(await page.$$eval('.lines > div',els=>els.length),1);
                await press('F9');
                assert.deepEqual(await state(),[false,'product-query','Danish',0,6]);
                if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/review-'+width+'.png'});
            }
            await page.click('#scan-notice button');
            assert.equal(await page.$eval(query,el=>el.value),'');
            assert.equal(await page.$eval('#cash',el=>el.open),false);
            await page.click('#open-cart');
            await page.click('#review');
            await page.waitForSelector('#cash[open]',{timeout:5000});
            await press('Escape');
            assert.equal(await fixture.db.collection('sales').countDocuments(),0);
            assert.deepEqual(errors,[]);
            console.log('Unresolved query protected across pointer, compact view and F9');
            return;
        }
        if(branchReview){
            await branchReview.exercise(page,fixture,open,response,outlets);
            assert.deepEqual(errors,[]);
            return;
        }
        if(process.argv.includes('--reopen')){
            await require('./reopen.cjs')(page,fixture.db,open);
            assert.deepEqual(errors,[]);
            return;
        }
        if(process.argv.includes('--compact-cash') || process.argv.includes('--wrapped-cash')){
            const press=k=>page.keyboard.press(k);
            const focus=()=>page.evaluate(()=>document.activeElement.id);
            await page.focus('#product-query');
            await page.keyboard.sendCharacter('Croissant');
            await press('Enter');
            await page.waitForSelector('#kb-save:enabled',{timeout:5000});
            await page.setViewport({width:675,height:336});
            await page.waitForSelector('#open-cart',{visible:true});
            if(process.argv.includes('--wrapped-cash')){
                await page.evaluate(()=>document.fonts.ready);
                await page.click('#open-cart');
            }else{
                await press('F2');
                await page.keyboard.type('ZZpending');
                await press('F9');
                assert.equal(await page.$eval('#cash',e=>e.open),false);
                assert.equal(await focus(),'product-query');
                assert.equal(await page.$eval('#product-query',e=>e.value.slice(e.selectionStart,e.selectionEnd)),'ZZpending');
                assert.match(await page.$eval('#scan-notice',e=>e.textContent),/Esc/);
                await press('Escape');
                assert.equal(await page.$eval('#product-query',e=>e.value),'');
                assert.equal(await page.$eval('#scan-notice',e=>e.textContent),'');
            }
            await press('F9');
            await page.waitForSelector('#cash-given',{visible:true,timeout:5000});
            assert.equal(await focus(),'cash-given');
            assert.ok(await page.evaluate(()=>{
                const bounds=id=>document.getElementById(id).getBoundingClientRect();
                return bounds('change-panel').top>=bounds('cash').top &&
                    bounds('confirm').bottom+4<=bounds('cash').bottom;
            }));
            await page.keyboard.type('1');
            await press('Enter');
            assert.equal(await focus(),'cash-given');
            await page.keyboard.type('00');
            assert.match(await page.$eval('#change-result',e=>e.textContent),/60/);
            if(process.argv.includes('--wrapped-cash')){
                const ta=require('../../../languages/ta.json');
                assert.deepEqual(await page.evaluate(()=>['#cash-title','#cash dl dt:last-of-type',
                    '#change-panel label','#cash-count summary','#confirm'].map(sel=>document.querySelector(sel).textContent.trim())),
                    [ta.lang_modern_cash_payment,ta.lang_modern_cash_due,ta.lang_cash_received,ta.lang_denominations,ta.lang_modern_confirm_cash]);
                await page.keyboard.type('000');
                await page.evaluate(()=>document.fonts.ready);
                await page.waitForFunction(()=>{
                    const bounds=id=>document.getElementById(id).getBoundingClientRect();
                    return bounds('change-result').height>36 &&
                        document.querySelector('#cash dl dd:last-child').getBoundingClientRect().top>=bounds('cash').top &&
                        bounds('confirm').bottom+4<=bounds('cash').bottom;
                },{timeout:3000});
                assert.match(await page.$eval('#change-result',e=>e.textContent),/99,960/);
                assert.equal(await focus(),'cash-given');
            }
            await page.keyboard.down('Enter');await page.keyboard.down('Enter');await page.keyboard.up('Enter');
            assert.equal(await focus(),'confirm');
            await press('Escape');
            assert.equal(await fixture.db.collection('sales').countDocuments(),0);
            assert.equal(await page.$$eval('.lines>div',els=>els.length),1);
            assert.deepEqual(errors,[]);
            console.log('Compact F9, short cash, change, held Enter and cancel passed');
            return;
        }
        if(process.argv.includes('--notice-focus')){
            const conf=require('node:fs').readFileSync(require.resolve('../../../scripts/sandbox/nginx-develop.conf'),'utf8');
            const [,markup,script]=conf.match(/sub_filter '<\/body>' '(.*?)<script>(.*?)<\/script>/);
            await page.evaluate(html=>document.body.insertAdjacentHTML('beforeend',html),markup);
            await page.addScriptTag({content:script});
            const focus=()=>page.evaluate(()=>document.activeElement.id);
            await page.focus('#product-query');
            await page.click('#pz-sb-ok');
            assert.equal(await focus(),'product-query');
            await page.keyboard.press('F3');
            assert.equal(await focus(),'new-name');
            await page.keyboard.press('Escape');
            await page.focus('#product-query');
            await page.click('#pz-sb');
            await page.keyboard.press('Tab');
            assert.equal(await focus(),'pz-sb-ok');
            await page.keyboard.press('Enter');
            assert.equal(await focus(),'product-query');
            assert.equal(await fixture.db.collection('sales').countDocuments(),0);
            assert.deepEqual(errors,[]);
            console.log('Sandbox dismissal restored scanner focus and F3. Keyboard reopen and dismissal passed');
            return;
        }
        if(photos){
            await photos.exercise(page,fixture.db);
            assert.deepEqual(errors,[]);
            return;
        }
        if(process.argv.includes('--search-details')){
            const items=fixture.db.collection('items'), branches=fixture.db.collection('branches');
            const press=k=>page.keyboard.press(k);
            await page.setViewport({width:1024,height:768});
            for(const [i,name] of ['Croissant','Cinnamon Roll'].entries()){
                assert.equal((await items.updateOne({name},{$set:{
                    name:'Coffee قهوة',item_name:'Coffee قهوة',selling_price:40,itemid:'ROAST-0'+i,
                    barcode_id:'810000000001'+i,barcodes:['9100000000000'],category_name:'Beans',
                    supplier_name:'Roastery',stock_locations:['Rack · '+i],available_quantity:26+i
                }})).matchedCount,1);
            }
            const search=async()=>{
                await page.focus('#product-query');
                await page.keyboard.sendCharacter('Coffee');
                await page.waitForFunction(()=>document.querySelectorAll('.shelf button').length===2 &&
                    document.querySelector('#product-feedback').dataset.state==='results',{timeout:5000});
                return page.$$eval('.shelf button',buttons=>buttons.map(b=>({
                    text:b.innerText, label:b.getAttribute('aria-label'),
                    fits:b.scrollWidth<=b.clientWidth+1 && b.scrollHeight<=b.clientHeight+1
                })));
            };
            const capture=async name=>{
                if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/'+name+'.png'});
            };
            const configure=async sales_search_display_fields=>{
                assert.equal((await branches.updateOne({branch_name:'Test Bakery'},{$set:{sales_search_display_fields}})).matchedCount,1);
            };
            const defaults=await search();
            await capture('duplicates');
            const order=defaults.map(row=>row.text.match(/ROAST-0([01])/)?.[1]);
            assert.deepEqual([...order].sort(),['0','1']);
            for(const [index,row] of defaults.entries()){
                const i=order[index];
                assert.match(row.text,new RegExp('ROAST-0'+i));
                assert.ok(row.label.includes('ROAST-0'+i));
                assert.doesNotMatch(row.text,/Roastery|Rack/);
            }
            await press('Escape');
            await configure(['barcode','supplier','category','location','stock']);
            for(const layout of ['keyboard','modern','grid']){
                await page.select('.layout-choice',layout);
                const matches=await search();
                await capture(layout);
                for(const [index,row] of matches.entries()){
                    const i=Number(order[index]);
                    assert.ok(row.fits);
                    for(const value of ['810000000001'+i,'Roastery','Beans','Rack · '+i,String(26+i)]){
                        assert.ok(row.text.includes(value),row.text);
                        assert.ok(row.label.includes(value),row.label);
                    }
                    assert.doesNotMatch(row.text+row.label,/ROAST|₹/);
                }
                await page.focus('#product-query');
                await page.keyboard.down('Control');
                await press('a');
                await page.keyboard.up('Control');
                await press('Backspace');
            }
            await page.select('.layout-choice','keyboard');
            await page.focus('#product-query');
            await page.keyboard.sendCharacter('9100000000000');
            await press('Enter');
            await page.waitForSelector('#barcode-picker[open]',{timeout:5000});
            await capture('shared');
            const options=await page.$eval('#barcode-options',e=>e.innerText);
            assert.match(options,/Rack · 1/);
            assert.doesNotMatch(options,/ROAST|₹/);
            await press('Escape');
            await page.waitForSelector('#product-query:focus');
            await configure(['sku','price']);
            await search();
            await press('ArrowDown');
            await press('ArrowDown');
            await press('Enter');
            await page.waitForSelector('#kb-save:enabled',{timeout:6000});
            assert.match(await page.$eval('.lines',e=>e.textContent),new RegExp('ROAST-0'+order[1]));
            assert.equal(await fixture.db.collection('sales').countDocuments(),0);
            assert.deepEqual(errors,[]);
            console.log('STATE duplicate names, branch details and keyboard choice passed');
            return;
        }
        if(process.argv.includes('--spelling')){
            const items=fixture.db.collection('items');
            await items.updateOne({name:'Croissant'},{$set:{name:'Espresso',item_name:'Espresso'}});
            const press=k=>page.keyboard.press(k);
            for(const view of ['keyboard','modern','grid']){
                await page.select('.layout-choice',view);
                await page.focus('#product-query');
                await page.keyboard.sendCharacter('express');
                await press('Enter');
                await page.waitForSelector('#product-feedback[data-state=suggested]',{visible:true,timeout:4500});
                assert.match(await page.$eval('.shelf button',b=>b.textContent),/Espresso/);
                await press('Enter');
                assert.equal(await page.$eval('#product-query',e=>e.value),'express');
                assert.equal(await page.$('.lines>div'),null);
                if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/'+view+'.png'});
                await page.click('#reset-products');
                assert.equal(await page.$eval('#product-query',e=>e.value),'');
            }
            await page.select('.layout-choice','keyboard');
            await page.focus('#product-query');
            const branches=fixture.db.collection('branches');
            const branch={branch_name:'Test Bakery'};
            const miss=async()=>{
                await page.keyboard.sendCharacter('express');
                await page.waitForSelector('#product-feedback[data-state=empty]',{timeout:4000});
                assert.equal(await page.$('.shelf button'),null);
                await press('Escape');
            };
            assert.equal((await branches.updateOne(branch,{$set:{sales_search_fields:['sku']}})).matchedCount,1);
            await miss();
            await branches.updateOne(branch,{$set:{sales_search_fields:['name','sku','barcode']}});
            await items.updateOne({name:'Espresso'},{$set:{available_for_sale:false}});
            await miss();
            await items.updateOne({name:'Espresso'},{$set:{available_for_sale:true}});
            for(const query of ['Espreso','Espressso','Espress0']){
                await page.keyboard.sendCharacter(query);
                await page.waitForSelector('#product-feedback[data-state='+(query.endsWith('0')?'empty':'suggested')+']',{timeout:4000});
                await press('Escape');
            }
            await page.keyboard.sendCharacter('express');
            await press('ArrowDown');
            await page.waitForSelector('.shelf button:focus',{timeout:4000});
            await press('Enter');
            await page.waitForSelector('.lines>div',{timeout:4000});
            assert.match(await page.$eval('.lines',e=>e.textContent),/Espresso/);
            await page.waitForSelector('#kb-save:enabled');
            await page.select('.layout-choice','grid');
            await page.focus('#product-query');
            await page.keyboard.sendCharacter('express');
            await page.waitForSelector('#product-feedback[data-state=suggested]',{visible:true,timeout:4000});
            await page.click('.shelf button');
            await page.waitForFunction(()=>document.querySelector('.lines [role=spinbutton]')?.getAttribute('aria-valuenow')==='2',{timeout:4500});
            assert.equal(await fixture.db.collection('sales').countDocuments(),0);
            assert.deepEqual(errors,[]);
            console.log('STATE spelling all layouts, explicit keyboard selection');
            return;
        }
        if(smallSearch){
            assert.equal(session.next,null);
            await require('./product-navigation.cjs')(page);
            for(const term of ['81230000011','BAKE42']){
                await page.focus('#product-query');
                await page.keyboard.sendCharacter(term);
                await page.waitForFunction(()=>document.querySelectorAll('.shelf button').length===1,
                    {timeout:5000});
                assert.match(await page.$eval('.shelf button',b=>b.innerText),/Croissant/);
                await page.keyboard.press('Escape');
                assert.equal(await page.$('.shelf button'),null,'hidden catalogue stays detached');
                await page.select('.layout-choice',term==='BAKE42'?'grid':'modern');
                await page.waitForFunction(()=>document.querySelectorAll('.shelf button').length===4,
                    {timeout:5000});
                await page.select('.layout-choice','keyboard');
            }
            assert.equal(await page.$$eval('.lines>div',rows=>rows.length),0);
            assert.deepEqual(errors,[]);
            // The branch may reassign a label while this till stays open.
            const items=fixture.db.collection('items');
            const code='8123000001199';
            await items.updateOne({name:'Croissant'},{$set:{barcodes:[]}});
            await items.updateOne({name:'Sourdough'},{$set:{barcodes:[code]}});
            const scan=async()=>{
                await page.focus('#product-query');
                await page.keyboard.sendCharacter(code);
                await page.keyboard.press('Enter');
            };
            await scan();
            await page.waitForSelector('#kb-save:enabled',{timeout:5000});
            assert.match(await page.$eval('.lines',el=>el.innerText),/Sourdough/);
            await items.updateOne({name:'Croissant'},{$set:{barcodes:[code]}});
            await scan();
            await page.waitForSelector('#barcode-picker[open]',{timeout:5000});
            assert.equal((await page.$$('#barcode-options button')).length,2);
            await page.keyboard.press('Escape');
            await page.waitForFunction(()=>document.activeElement.id==='product-query');
            assert.equal(await page.$$eval('.lines>div',rows=>rows.length),1);
            assert.equal(await fixture.db.collection('sales').countDocuments(),0);
            assert.deepEqual(errors,[]);
            await items.updateOne({name:'Cinnamon Roll'},{$set:{barcodes:['8123000001200']}});
            await scan();
            const picker='#barcode-picker[open]';
            await page.waitForSelector(picker+' #cancel-scan:focus');
            await page.keyboard.press('ArrowDown');
            const chosen=await page.$eval('#barcode-options button:focus strong',el=>el.textContent);
            await page.keyboard.type('8123000001200',{delay:20});
            await page.keyboard.press('Enter');
            await new Promise(resolve=>setTimeout(resolve,100));
            assert.ok(await page.$(picker),'a second scan must not choose the focused product');
            assert.equal(await page.$eval('.lines',el=>el.innerText.includes('Cinnamon Roll')),false);
            await page.keyboard.type(code);
            await page.keyboard.press('Tab');
            assert.equal(await page.$eval(picker+' output',el=>el.textContent.includes('2')),true);
            if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/queued.png'});
            await page.keyboard.press('Enter');
            await page.waitForSelector(picker+' #cancel-scan:focus',{timeout:5000});
            await page.keyboard.press('Escape');
            await page.waitForSelector('#product-query:focus');
            await page.waitForSelector('#kb-save:enabled');
            const basket=await page.$eval('.lines',el=>el.innerText);
            assert.ok(basket.includes(chosen));
            assert.ok(basket.includes('Cinnamon Roll'));
            // A pointer decision can occur halfway through another label.
            await items.updateOne({name:'Danish Pastry'},{$set:{barcodes:['8123000001201']}});
            await scan();
            await page.waitForSelector(picker+' #cancel-scan:focus');
            await page.keyboard.type('8123000');
            await page.click('#cancel-scan');
            await page.waitForSelector('#product-query:focus');
            assert.equal(await page.$eval('#product-query',el=>el.value),'8123000');
            await page.keyboard.type('001201');
            await page.keyboard.press('Enter');
            await page.waitForFunction(()=>document.querySelector('.lines').innerText.includes('Danish Pastry'));
            await page.waitForSelector('#kb-save:enabled');
            console.log('Modal scan queue, Tab, Enter and pointer decision during a scan passed');
            assert.equal(await fixture.db.collection('sales').countDocuments(),0);
            assert.deepEqual(errors,[]);
            console.log('Reassigned label and duplicate chooser passed without submitting a sale');
            console.log('Small catalogue alternate barcode and short code search passed');
            return;
        }
        if(process.argv.includes('--notes')){
            await require('./sale-notes.cjs')(page,fixture.db);
            assert.deepEqual(errors,[]);
            return;
        }
        if(process.argv.includes('--sale-labels')){
            await require('./sale-labels.cjs')(page);
            assert.deepEqual(errors,[]);
            return;
        }
        if(packs){
            await packs.exercise(page,fixture.db,session);
            assert.deepEqual(errors,[]);
            return;
        }
        if(weightSale){
            await weightSale.exercise(page,fixture,session);
            assert.deepEqual(errors,[]);
            return;
        }
        if(process.argv.includes('--ask-quantity')){
            const opening=await fixture.db.collection('items').findOne({name:'Croissant'});
            const arabic=process.argv.includes('--quantity-ar');
            if(arabic)assert.equal(await page.evaluate(()=>document.documentElement.dir),'rtl');
            const formatted=n=>arabic?page.evaluate(n=>new Intl.NumberFormat('ar').format(n),n):String(n);
            for(const [i,layout] of ['grid','modern','keyboard'].entries()){
                await page.select('.layout-choice',layout);
                await page.keyboard.press('F2');
                await page.keyboard.sendCharacter('Croiss');
                await page.waitForFunction(()=>document.querySelectorAll('.shelf button').length===1,{timeout:6000});
                await page.click('.shelf button');
                await page.waitForSelector('#ask-quantity[open]',{timeout:5000});
                await page.keyboard.sendCharacter('1.5');
                await page.keyboard.press('Enter');
                await page.waitForSelector('#quantity-value[aria-invalid=true]',{timeout:3000});
                await page.keyboard.sendCharacter(['१','๑','１'][i]);
                await page.click('#quantity-more');
                assert.equal(await page.$eval('#quantity-value',e=>e.value),await formatted(2));
                if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/'+layout+'.png'});
                await page.keyboard.press(i===1?'Enter':'Tab');
                await page.waitForFunction(expected=>document.querySelector('.lines .edit-quantity')?.textContent===String(expected),{timeout:4000},await formatted(2*(i+1)));
                console.log('STATE manual quantity',layout,2*(i+1));
            }
            assert.equal(await fixture.db.collection('sales').countDocuments(),0);
            if(process.argv.includes('--quantity-receipt'))
                await require('./quantity-receipt.cjs')(page,fixture.db,opening);
            assert.deepEqual(errors,[]);
            return;
        }
        if(process.argv.includes('--quantity-keys')){
            if(process.argv.includes('--modern'))await page.select('.layout-choice','modern');
            await require('./quantity-keys.cjs')(page,['Croissant','Cinnamon Roll']);
            assert.equal(await fixture.db.collection('sales').countDocuments(),0);
            assert.deepEqual(errors,[]);
            return;
        }
        if(process.argv.includes('--customer-sessions')){
            await require('./customer-sessions.cjs')(page,fixture,session);
            assert.deepEqual(errors,[]);
            return;
        }
        if(process.argv.includes('--customer-changes')){
            await require('./customer-changes.cjs')(page,fixture.db,session);
            assert.deepEqual(errors,[]);
            return;
        }
        if(process.argv.includes('--customer-directory')){
            await require('./customer-directory.cjs')(page,fixture.db,session);
            assert.deepEqual(errors,[]);
            return;
        }
        if(process.argv.includes('--customer-fields')){
            await require('./customer-fields.cjs')(page,fixture.db,session);
            assert.deepEqual(errors,[]);
            return;
        }
        if(process.argv.includes('--no-customers')){
            assert.equal(await page.$('#choose-customer,#new-customer,#pending-points'),null);
            // Startup may already have provisioned the branch's walk-in customer.
            const snapshot=()=>fixture.db.collection('customers').find().sort({_id:1}).toArray();
            const before=await snapshot();
            assert.ok(!before.some(customer=>customer.name==='Denied fixture'));
            const results=await page.evaluate(async()=>{
                const status=(method,url,data)=>new Promise(resolve=>window.PosnicPro[method]({
                    url,data,quietStatuses:[403]
                },()=>resolve(200),xhr=>resolve(xhr.status)));
                return [await status('get','customers/getCustomersAjaxList',{query:'Test'}),
                    await status('post','customers',JSON.stringify({name:'Denied fixture'})),
                    await status('post','sales/keyboard-points-pending','{}'),
                    await status('post','sales/keyboard-points-recovery','{}')];
            });
            assert.deepEqual(results,[403,403,403,403]);
            assert.deepEqual(await snapshot(),before);
            console.log('Restricted customer actions hidden and denied');
            return;
        }
        if(process.argv.includes('--count')){
            await require('./denominations.cjs')(page,fixture.db);
            assert.deepEqual(errors,[]);
            return;
        }
        if(process.argv.includes('--customer-recovery')){
            const recovery=require('./customer-recovery.cjs');
            await recovery(page,fixture.db);
            await recovery.checkReload(page,fixture.db);
            assert.deepEqual(errors,[]);
            return;
        }
        if(process.argv.includes('--history-customer') || process.argv.includes('--receipt-search')){
            await require('./history-customer.cjs')(page,fixture.db,name=>page.screenshot({path:process.env.BOARD+'/'+name+'.png'}),false,undefined,process.argv.includes('--receipt-search'));
            assert.deepEqual(errors,[]);
            return;
        }
        if(process.argv.includes('--phone-customer')){
            await require('./phone-customer.cjs')(page,fixture.db,name=>page.screenshot({path:process.env.BOARD+'/'+name+'.png'}));
            assert.deepEqual(errors,[]);
            return;
        }
        if(process.argv.includes('--customer-retry')){
            await require('./customer-retry.cjs').exercise(page,name=>page.screenshot({path:process.env.BOARD+'/'+name+'.png'}));
            assert.equal(await fixture.db.collection('sales').countDocuments(),0);
            assert.deepEqual(errors,[]);
            return;
        }
        if(process.argv.includes('--customer-keys')){
            await require('./customer-keys.cjs')(page);
            assert.equal(await fixture.db.collection('sales').countDocuments(),0);
            assert.deepEqual(errors,[]);
            return;
        }
        if(holdRetry){
            process.env.DEMO_MODE='true';
            if(settleHold)await require('./hold-settle.cjs')(page,fixture);
            else await require('./hold-retry.cjs')(page,fixture,process.argv.includes('--hold-reload'));
            return;
        }
        if(process.argv.includes('--parked-search')){
            await require('./parked-search.cjs')(page,fixture);
            assert.deepEqual(errors,[]);
            return;
        }
        if(process.argv.includes('--preview-paper')){
            await require('./preview-paper.cjs')(page,fixture);
            assert.deepEqual(errors,[]);
            return;
        }
        if(walletRecovery){
            await require('./wallet-recovery.cjs')(page,fixture);
            assert.deepEqual(errors,[]);
            return;
        }
        if(process.argv.includes('--credit-sale')){
            await require('./credit-sale.cjs')(page,fixture.db);
            assert.deepEqual(errors,[]);
            return;
        }
        if(process.argv.includes('--basket-stock')){
            await require('./basket-stock.cjs')(page,fixture.db,session);
            assert.deepEqual(errors,[]);
            return;
        }
        if(process.argv.includes('--checkout')){
            await require('./checkout.cjs')(page,fixture.db,session);
            assert.deepEqual(errors,[]);
            return;
        }
        // --minute paces starts at one per second. --barcodes uses 13 digits
        // outside the synthetic large catalogue and exercises uncached lookup.
        const target=process.argv.includes('--minute')?60:2;
        const customSave=process.argv.includes('--custom-save');
        const labels=minuteArabic?require('../../../languages/ar.json'):null;
        const saveLabel=labels?labels.lang_save_title+' · '+labels.lang_cash:'Save · Cash';
        const amounts=await page.evaluate(()=>{
            const {lang,dir}=document.documentElement;
            const money=new Intl.NumberFormat(lang,{style:'currency',currency:'INR'});
            return {lang,dir,totals:[40,60].map(n=>money.format(n))};
        });
        if(minuteArabic){
            assert.equal(amounts.lang,'ar');
            assert.equal(amounts.dir,'rtl');
        }else assert.deepEqual(amounts.totals,['₹40.00','₹60.00']);
        console.log('STATE sale locale',JSON.stringify(amounts));
        if(customSave){
            // Assign the cashier's single physical key using only the editor.
            const press=key=>page.keyboard.press(key);
            await page.waitForSelector('#product-query:focus');
            await page.keyboard.down('Alt');
            try{await press('/');}finally{await page.keyboard.up('Alt');}
            await page.waitForSelector('#close-guide:focus');
            await press('Tab');
            await press('Tab');
            await press('Enter');
            await page.waitForSelector('#key-action:focus');
            await press('Enter');
            await page.keyboard.type(saveLabel);
            await press('Enter');
            assert.equal(await page.$eval('#key-action',el=>el.textContent),saveLabel);
            await press('Tab');
            await press('F10');
            await press('Tab');
            await page.waitForSelector('#key-save:focus');
            await press('Enter');
            await press('Escape');
            assert.equal(await page.$eval('#kb-save kbd',el=>el.textContent),'F10');
            assert.equal(await fixture.db.collection('sales').countDocuments(),0);
        }
        const barcodes=process.argv.includes('--barcodes');
        const codes=barcodes?['8123000002124','8123000002123']:['Cro','Cin'];
        const items=fixture.db.collection('items');
        const baseline=[];
        for(const [index,name] of ['Croissant','Cinnamon Roll'].entries()){
            const product=await items.findOne({name});
            baseline.push(product);
            if(barcodes)await items.updateOne({_id:product._id},{$set:{barcodes:[codes[index]]}});
        }
        const isSale=r=>new URL(r.url()).pathname==='/sales' && r.method()==='POST';
        const keys=[],confirmed=[],receipts=[];
        if(barcodeOnly){
            await page.click('.kb-extra summary');
            await page.click('#barcode-mode');
            assert.equal(await page.$eval('#barcode-mode',el=>el.getAttribute('aria-pressed')),'true');
        }
        if(optionalTeam){
            assert.equal(session.salesTeamEnabled,true);
            await page.waitForSelector('#seller-selection button',{visible:true});
            const roster=await (rosterReady ?? await page.waitForResponse(response=>
                new URL(response.url()).pathname==='/sales-team/lookup' && response.ok())).json();
            assert.equal(roster.data.mode,'optional');
            assert.ok(roster.data.people.length>10);
        }
        let teamRequests=0,creditRequests=0;
        let scans=0,reprices=0,searches=0,receiptReads=0,drawerReads=0;
        const track=request=>{
            if(barcodes){
                const url=new URL(request.url());
                if(url.pathname.startsWith('/sales-team/'))teamRequests++;
                if(url.pathname==='/sales/keyboard-credit-minimum')creditRequests++;
                if(url.pathname==='/sales/keyboard-receipt')receiptReads++;
                if(url.pathname==='/sales/keyboard-preview'){
                    if(request.method()==='POST')reprices++;
                    if(url.searchParams.get('kind')==='register-summary')drawerReads++;
                    if(url.searchParams.get('kind')==='search')searches++;
                    if(url.searchParams.get('kind')==='barcode' && url.searchParams.get('firstUnit')==='true')scans++;
                }
            }
            if(isSale(request))keys.push(JSON.parse(request.postData()).idempotencyKey);
        };
        page.on('request',track);
        // A hidden Electron window may throttle frame-based automation polls.
        // Measure real Enter → enabled Save separately from the driver delay.
        const measureDigits=scannerInterval && process.argv.includes('--sale-timing');
        const readiness=await page.evaluateHandle(measureDigits=>{
            const samples=[];
            const query=document.querySelector('#product-query');
            let digitStart,handlers=0,longest=0,digitCount=0;
            // Time the existing search handlers, without saving any entered characters.
            const startDigit=event=>{
                if(event.target===query)digitStart=performance.now();
            };
            const endDigit=event=>{
                if(event.target!==query || digitStart===undefined)return;
                const duration=performance.now()-digitStart;
                handlers+=duration;
                longest=Math.max(longest,duration);
                digitCount++;
                digitStart=undefined;
            };
            if(measureDigits){
                document.addEventListener('input',startDigit,true);
                document.addEventListener('input',endDigit);
            }
            const hint=document.querySelector('.kb-line-help');
            let hintWrites=0,rangeWrites=0,idleWrites=0;
            const range=document.querySelector('#pages span');
            const feedback=document.querySelector('#product-feedback');
            const updates=new MutationObserver(records=>{
                for(const record of records){
                    if(record.target===range)rangeWrites++;
                    if(record.target===feedback && record.oldValue==='idle' && feedback.dataset.state==='idle')idleWrites++;
                }
            });
            updates.observe(range,{childList:true});
            updates.observe(feedback,{attributes:true,attributeOldValue:true,attributeFilter:['data-state']});
            // Inspect each transition, including multiple writes in the same task.
            const buttons=['#review','#classic','#find-basket-line'].map(id=>document.querySelector(id));
            let redundantLocks=0;
            const locks=new MutationObserver(records=>{
                const after=new Map();
                for(let i=records.length-1;i>=0;i--){
                    const {target,oldValue}=records[i];
                    const wasDisabled=oldValue!==null;
                    if(wasDisabled===(after.get(target)??target.disabled))redundantLocks++;
                    after.set(target,wasDisabled);
                }
            });
            for(const button of buttons)locks.observe(button,{attributes:true,attributeFilter:['disabled'],attributeOldValue:true});
            const changes=new MutationObserver(records=>{hintWrites+=records.length;});
            if(hint)changes.observe(hint,{attributes:true,attributeFilter:['class']});
            const down=event=>{
                if(event.key==='Enter'){
                    samples.push({enter:performance.now(),hintWrites,handlers,longest,digitCount});
                    handlers=longest=digitCount=hintWrites=0;
                }
                if(((event.key==='F9' && event.shiftKey) || event.key==='F10') && samples.length)samples.at(-1).save=performance.now();
            };
            const observer=new MutationObserver(()=>{
                const sample=samples.at(-1);
                if(sample && sample.ready===undefined && document.querySelector('#kb-save:enabled')){
                    sample.ready=performance.now();
                }
            });
            document.addEventListener('keydown',down,true);
            observer.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['disabled']});
            return ()=>{
                document.removeEventListener('keydown',down,true);
                observer.disconnect();
                changes.disconnect();
                updates.disconnect();
                locks.disconnect();
                document.removeEventListener('input',startDigit,true);
                document.removeEventListener('input',endDigit);
                return {samples,rangeWrites,idleWrites,redundantLocks};
            };
        },measureDigits);
        if(process.argv.includes('--sale-timing'))
            timing=await require('./sale-timing.cjs')(fixture,target===2);
        const start=performance.now();
        const durations=[],samples=[];
        let completedInMinute=0;
        // Keep the paced regression. In capacity mode start the next scan
        // only after confirmation and focus recovery. Finish and audit any
        // in-flight sale at the deadline, but exclude it from throughput.
        for(let i=0;continuous ? performance.now()-start<60000 : i<target;i++){
            if(!continuous && target===60)await new Promise(done=>setTimeout(done,Math.max(0,start+i*1000-performance.now())));
            const begin=performance.now();
            if(!i)await page.focus('#product-query');
            let pressTime=0,latePress=0,timerOverrun=0,maxDigitGap=0;
            if(scannerInterval){
                // Include transport time in the gap, with no catch-up burst if a key is delayed.
                for(const digit of codes[i%2]){
                    const sent=performance.now();
                    await page.keyboard.press(digit);
                    const press=performance.now()-sent;
                    const remaining=35-press;
                    if(remaining>0)await new Promise(done=>setTimeout(done,Math.ceil(remaining)));
                    if(measureDigits){
                        const gap=performance.now()-sent;
                        pressTime+=press;
                        latePress+=Math.max(0,press-35);
                        timerOverrun+=gap-Math.max(35,press);
                        maxDigitGap=Math.max(maxDigitGap,gap);
                    }
                }
            }else{
                await page.keyboard.type(codes[i%2],{delay:35});
            }
            await page.keyboard.press('Enter');
            const typed=performance.now();
            await page.waitForFunction(expected=>{
                if(!document.querySelector('#kb-save:enabled'))return false;
                if(!document.querySelector('#classic:disabled') || !document.querySelector('#find-basket-line:enabled'))
                    throw Error('Basket controls out of sync with the priced sale');
                const amount=document.querySelector('#sale-cart .total output');
                const box=amount?.getBoundingClientRect();
                if(!box?.width || !box.height || box.top<0 || box.bottom>innerHeight ||
                    box.left<0 || box.right>innerWidth || getComputedStyle(amount).visibility!=='visible' ||
                    amount.textContent.trim()!==expected)throw Error('Missing or incorrect visible total before cash save');
                return true;
            },{polling:'mutation'},amounts.totals[i%2]);
            const priced=performance.now();
            const reply=page.waitForResponse(r=>isSale(r.request()));
            if(customSave)await page.keyboard.press('F10');
            else{
                await page.keyboard.down('Shift');
                try{await page.keyboard.press('F9');}finally{await page.keyboard.up('Shift');}
            }
            const result=await (await reply).json();
            const received=performance.now();
            assert.equal(result.type,'success');
            confirmed.push(result.data._id);
            receipts.push(result.data.sale_number);
            await page.waitForFunction(()=>!document.querySelector('.lines').childElementCount&&document.activeElement.id==='product-query');
            const end=performance.now();
            if(end-start<60000)completedInMinute++;
            samples.push({sale:i+1,input:typed-begin,pricing:priced-typed,save:received-priced,
                reset:end-received,finished:end-start});
            if(measureDigits)Object.assign(samples.at(-1),{pressTime,latePress,timerOverrun,maxDigitGap});
            durations.push(end-begin);
        }
        const elapsed=performance.now()-start;
        if(timing)await timing.report(samples);
        const count=durations.length;
        if(!continuous)assert.equal(count,target);
        else assert.ok(count===completedInMinute || count===completedInMinute+1);
        page.off('request',track);
        assert.ok(await page.$('#classic:enabled'));
        assert.ok(await page.$('#find-basket-line:disabled'));
        assert.ok(await page.$('#kb-save:disabled'));
        const {samples:events,rangeWrites,idleWrites,redundantLocks}=await page.evaluate(read=>read(),readiness);
        await readiness.dispose();
        assert.equal(events.length,count);
        assert.equal(redundantLocks,0,'scan must not rewrite unchanged checkout button states');
        for(const [i,{enter,ready,save}] of events.entries()){
            assert.ok(enter<=ready && ready<=save,'Save must be enabled before the cashier confirms');
            if(measureDigits){
                const {handlers,longest,digitCount}=events[i];
                assert.equal(digitCount,codes[i%2].length);
                Object.assign(samples[i],{handlers,longest,digitCount});
            }
            samples[i].enterToReady=ready-enter;
            samples[i].readyToSave=save-ready;
        }
        if(barcodes){
            const writes=events.reduce((sum,event)=>sum+event.hintWrites,0);
            console.log('Scanner guidance class writes',writes);
            assert.ok(writes<=count,'Do not rewrite keyboard guidance for each scanner digit');
            console.log('Catalogue range writes',rangeWrites,'repeated idle writes',idleWrites);
            assert.equal(rangeWrites,0,'no unchanged page announcements during product scans');
            if(barcodeOnly)assert.equal(idleWrites,0,'no repeated idle announcements during exact scans');
            assert.equal(creditRequests,0,'ordinary sales must not request a credit minimum');
            assert.equal(teamRequests,0,'ordinary product scans and sales must not call Sales Team endpoints');
            assert.equal(scans,count,'each fresh sale uses one live scan');
            if(barcodeOnly)assert.equal(searches,0,'barcode-only scans must never query partial labels');
            assert.equal(receiptReads,0,'ordinary sales do not fetch a receipt preview');
            assert.equal(drawerReads,0,'ordinary sales do not fetch a drawer summary');
            assert.equal(reprices,0,'a simple first unit needs no extra pricing request');
        }
        const sales=await fixture.db.collection('sales').find().sort({_id:1}).toArray();
        assert.equal(sales.length,count);
        assert.equal(keys.length,count);
        assert.equal(new Set(keys).size,count);
        assert.ok(keys.every(Boolean));
        assert.equal(new Set(sales.map(sale=>sale.sales_id)).size,count);
        // Check the persisted desktop-submission identity independently. The
        // controller normalizes the payload before computing its separate fingerprint.
        const {createHash}=require('node:crypto');
        const movements=await fixture.db.collection('stocklogs').find().toArray();
        const byReceipt=new Map(movements.map(m=>[m.reference,m]));
        assert.equal(movements.length,count);
        assert.equal(byReceipt.size,count);
        for(const [i,sale] of sales.entries()){
            if(optionalTeam){
                // Optional mode records the cashier even when no seller was selected.
                const {id,code,via}=sale.salesperson_credit;
                assert.deepEqual({id,code,via},{id:'',code:'',via:'none'});
            }
            assert.equal(confirmed[i],String(sale._id));
            assert.equal(receipts[i],sale.sales_id);
            assert.equal(Number(sale.multi_payment.Cash),i%2?60:40);
            const movement=byReceipt.get(sale.sales_id);
            assert.ok(movement,'Each sale needs its own stock movement');
            const product=baseline[i%2];
            assert.equal(String(movement.view_item_id),String(product._id));
            assert.equal(String(movement.branch_id),String(session.branch));
            assert.equal(movement.action,'subtract');
            assert.equal(Number(movement.item_quantity),1);
            const opening=product.available_quantity-Math.floor(i/2);
            assert.equal(Number(movement.opening_balance),opening);
            assert.equal(Number(movement.closing_balance),opening-1);
            assert.ok(sale.sales_id);
            const identity=JSON.stringify([session.branch,session.user,keys[i]]);
            assert.equal(sale.idempotency_key,'desktop-sale-'+createHash('sha256').update(identity).digest('hex'));
            assert.equal(Number(sale.sales_total),i%2?60:40);
        }
        for(const [index,product] of baseline.entries()){
            const current=await items.findOne({_id:product._id});
            assert.equal(current.available_quantity,product.available_quantity-Math.floor((count+1-index)/2));
        }
        assert.deepEqual(errors,[]);
        durations.sort((a,b)=>a-b);
        console.log(JSON.stringify({elapsed,count,completedInMinute,continuous,overOneSecond:durations.filter(ms=>ms>1000).length,customSave,barcodes,large,barcodeOnly,scans,searches,reprices,receiptReads,
            optionalTeam,teamRequests,drawerReads,
            inputMode:scannerInterval?'minimum-interval-35ms':'typing-delay-35ms',confirmations:confirmed.length,
            p50:durations[Math.ceil(count*.5)-1],p95:durations[Math.ceil(count*.95)-1],max:durations.at(-1)}));
        if(target===60)console.log(JSON.stringify({samples}));
        if(process.argv.includes('--shift-roundtrip')){
            const register=await fixture.db.collection('cashregister').findOne({register_status:'Opened'});
            assert.equal(String(register._id),session.registerId);
            assert.equal(register.register_sales.length,count);
            assert.equal(Number(register.opening_float),100);
            const collected=Math.ceil(count/2)*40+Math.floor(count/2)*60; // Alternating INR 40 and INR 60
            assert.ok(await page.$('#review-shift:enabled'),'Drawer should reopen without a new scan');
            await page.keyboard.down('Alt');
            try{await page.keyboard.press('g');}finally{await page.keyboard.up('Alt');}
            await page.waitForSelector('#shift-details',{visible:true,timeout:15000});
            const figures={expected:100+collected,opening:100,sales:collected};
            const displayed=await page.$$eval('#shift-summary dd',rows=>Object.fromEntries(
                rows.map(r=>[r.dataset.shift,r.textContent])));
            const expected=await page.evaluate(values=>{
                const money=new Intl.NumberFormat(document.documentElement.lang,{style:'currency',currency:'INR'});
                return Object.fromEntries(Object.entries(values).map(([key,value])=>[key,money.format(value)]));
            },figures);
            assert.deepEqual(displayed,expected);
            console.log('STATE displayed drawer',JSON.stringify(displayed));
            console.log('STATE shift after checkout',JSON.stringify(figures),'drawer reads during sales',drawerReads);
            if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/shift-minute.png'});
            await page.keyboard.press('Escape');
            await page.waitForSelector('#product-query:focus');
            // Simulate losing the lock after the last confirmed sale.
            const released=await fixture.db.collection('cashregister').updateOne(
                {_id:register._id,lock_device_id:register.lock_device_id},{$unset:{lock_device_id:''}});
            assert.equal(released.modifiedCount,1);
        }
        if(continuous)assert.ok(completedInMinute>=target,completedInMinute+' completed sales in one minute');
        else assert.equal(completedInMinute,target);
        await fixture.db.collection('branches').updateOne({},{$set:{cash_register_enable:true}});
        const [locked]=await Promise.all([response(),open()]);
        assert.equal(locked.status(),409);
        await fixture.db.collection('branches').updateOne({},{$set:{cash_register_enable:false}});
        await fixture.db.collection('payment_method').updateOne({},{$set:{enabled:false}});
        const [unavailable]=await Promise.all([response(),open()]);
        assert.equal(unavailable.status(),409);
        process.env.DEMO_MODE='false';
        const [disabled]=await Promise.all([response(),open()]);
        assert.equal(disabled.status(),404);
        console.log('Non-demo gate passed');
    }catch(error){
        console.error(await page?.evaluate(()=>document.body.innerText.slice(0,750)));
        throw error;
    }finally{
        try{await timing?.stop();}
        finally{
            await browser?.close();
            await fixture.close();
            photos && photos.cleanup();
        }
    }
}
run().then(()=>process.exit(0),error=>{console.error(error);process.exit(1);});
