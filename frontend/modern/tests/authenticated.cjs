const assert = require('node:assert/strict');
const path = require('node:path');
const puppeteer = require('../../../api/node_modules/puppeteer');
const desktop = process.argv.includes('--electron');
const camera = process.argv.includes('--camera');
const focusOff = process.argv.includes('--focus-off');
const recovery = process.argv.includes('--recover');
const weight = ['--weight-retry','--weight','--weight-classic','--weight-touch','--weight-scale'].some(flag=>process.argv.includes(flag));
const retryPrice = process.argv.includes('--weight-retry');
const exchangeScale = !!process.env.POSNIC_TEST_EXCHANGE_SCALE;
const scale = process.argv.includes('--weight-scale') || exchangeScale;
const customerCase = process.argv.find(flag=>flag.startsWith('--customer-'));
const holdCase=process.argv.find(flag=>flag.startsWith('--hold-'));
const walletCase=process.argv.find(flag=>flag.startsWith('--wallet-'));
const loyaltyCase = process.argv.find(flag=>flag.startsWith('--loyalty-'));
const tipCase = process.argv.find(flag=>flag.startsWith('--tip-'));
const couponCase = process.argv.find(flag=>flag.startsWith('--coupon-'));
const chargeCase = process.argv.find(flag=>flag.startsWith('--charge-'));
const lineCase = process.argv.find(flag=>flag.startsWith('--line-'));
const quantity = process.argv.some(flag=>['--quantity','--quantity-classic','--quantity-touch'].includes(flag));
const variants = process.argv.some(flag=>['--variant','--variant-classic','--variant-touch'].includes(flag));
const unitTouch = process.argv.includes('--units-touch');
const splitBalance=walletCase?.startsWith('--wallet-debt-balance-split');
const mobileScan = (!desktop && process.env.CHECK_HISTORICAL_SYNC==='modern' && holdCase==='--hold-paid-discount-sync') || holdCase==='--hold-paid-discount-touch' || holdCase==='--hold-paid-edit-touch' || (desktop && holdCase==='--hold-shift-split-card') || walletCase==='--wallet-debt-balance-split-seller-touch' || /^--wallet-debt-balance-split-touch-(ta|ar)$/.test(walletCase) || walletCase==='--wallet-debt-balance-split-part-touch' || walletCase==='--wallet-debt-balance-split-touch' || walletCase==='--wallet-debt-retry-touch-ta' || walletCase==='--wallet-debt-replica-touch-ta' || walletCase==='--wallet-debt-replica-touch' || walletCase==='--wallet-debt-balance-touch' || holdCase==='--hold-shift-split-touch' || holdCase==='--hold-shift-change-touch' || holdCase==='--hold-register-disconnect-classic' || holdCase==='--hold-settle-edit-shift-touch' || holdCase==='--hold-clear-touch' || holdCase==='--hold-settle-edit-touch' || holdCase==='--hold-settle-touch' || holdCase==='--hold-touch' || walletCase==='--wallet-debt-touch' || walletCase==='--wallet-touch' || loyaltyCase==='--loyalty-touch' || tipCase==='--tip-touch' || ['--coupon-zero-touch','--coupon-touch','--coupon-buyer-touch'].includes(couponCase) || chargeCase==='--charge-touch' || lineCase==='--line-touch' || customerCase==='--customer-touch' || customerCase==='--customer-defer-phone-touch' || process.argv.includes('--quantity-touch') || process.argv.includes('--variant-touch') || process.argv.includes('--weight-touch') || unitTouch || process.argv.includes('--barcode-touch-classic');
const units = unitTouch || process.argv.includes('--units') || process.argv.includes('--units-classic');
const classicScan = holdCase?.endsWith('-classic') || walletCase?.endsWith('-classic') || loyaltyCase?.endsWith('-classic') || tipCase?.endsWith('-classic') || ['--coupon-zero-charge-classic','--coupon-zero-classic','--coupon-buyer-classic','--coupon-classic','--coupon-stale','--coupon-lost'].includes(couponCase) || chargeCase==='--charge-classic' || lineCase==='--line-classic' || customerCase==='--customer-classic' || process.argv.includes('--quantity-classic') || process.argv.includes('--variant-classic') || process.argv.includes('--weight-classic') || process.argv.includes('--units-classic') || process.argv.includes('--barcode-touch-classic') || process.argv.includes('--barcode-classic');
const scan = !!holdCase || !!walletCase || !!loyaltyCase || !!tipCase || !!couponCase || !!chargeCase || !!lineCase || !!customerCase || quantity || variants || weight || units || classicScan || process.argv.includes('--barcode');
const guard = process.argv.includes('--guard');
const profile = process.argv.includes('--profile');
const cardApproval = process.argv.includes('--discount-card');
const approval = cardApproval || process.argv.includes('--discount-pin');
const capped = process.argv.includes('--discount-cap');
const fixed = capped || process.argv.includes('--fixed');
const noCash = process.argv.includes('--no-cash');
const repeat = process.argv.includes('--repeat');
const manageEmail = process.argv.includes('--email-settings');
const loseReply = ['--wallet-debt-balance-split-seller-retry','--wallet-debt-balance-split-ta','--wallet-debt-balance-split-ar','--wallet-debt-balance-split-touch-ta','--wallet-debt-balance-split-touch-ar','--wallet-debt-balance-split-part-retry','--wallet-debt-balance-split-part-reload','--wallet-debt-balance-split-retry','--wallet-debt-balance-split-reload','--wallet-debt-balance-split-interrupt','--wallet-debt-balance-retry','--wallet-debt-balance-reload','--wallet-debt-balance-interrupt','--wallet-debt-balance-conflict'].includes(walletCase)?'balance':holdCase==='--hold-register-lost-classic'?'count':holdCase==='--hold-clear-lost'?'clear':['--hold-settle-edit-shift-reload','--hold-settle-edit-shift-retry','--hold-settle-edit-retry','--hold-settle-edit-reload','--hold-settle-retry','--hold-settle-reload'].includes(holdCase)?'settle':['--hold-shift-split-retry','--hold-retry','--hold-reload'].includes(holdCase) || walletCase?.startsWith('--wallet-debt-retry') || walletCase==='--wallet-retry' || loyaltyCase==='--loyalty-retry' || tipCase==='--tip-retry' || ['--coupon-zero-retry','--coupon-retry'].includes(couponCase) || couponCase==='--coupon-lost' || chargeCase==='--charge-lost' || (unitTouch && !process.env.CHECK_PACK_STOCK && !process.env.CHECK_DECIMAL_PACK) || recovery || process.argv.includes('--quotation-sale-touch') || process.argv.includes('--retry');
const restricted = chargeCase==='--charge-restricted' || process.argv.includes('--restricted');
const interactive = process.argv.includes('--preview');
const practice = interactive || process.argv.includes('--preview-check');
const cashRefusal=process.argv.includes('--cash-refusal');
const keyboard = practice || cashRefusal || (approval && !cardApproval) || capped || focusOff || process.argv.includes('--keyboard');
const compact = process.argv.includes('--compact');
const touch = cardApproval || compact || process.argv.includes('--touch');
const modes = process.argv.slice(2).filter(arg => arg !== '--electron');
const quotation=modes[0]?.startsWith('--quotation');
const invoiceList=modes[0]?.startsWith('--invoices');
const quoteTeam=modes[0]?.startsWith('--quotation-team');
const quoteDelivery=modes[0]?.startsWith('--quotation-delivery');
const allowed = ['--branch-tray','--receipt-editor','--receipt-editor-limited','--receipt-design','--quotation-delivery-classic','--quotation-delivery','--quotation-team','--quotation-team-touch','--quotation-sale','--quotation-sale-touch','--quotation-sale-classic','--quotation-list-delete','--quotation-list-delete-touch','--quotation-list-ar-touch','--quotation-list-ta','--invoices-paper','--invoices-issue-cap','--invoices-cart-buyer','--invoices-cart','--invoices-cart-touch','--invoices-cart-reload','--invoices','--invoices-issue','--invoices-issue-touch','--invoices-touch','--invoices-limited','--document-payment-classic','--document-issue-classic','--quotation-list-invoice','--quotation-list-invoice-touch','--quotation-list-limited','--quotation-list','--quotation-list-touch','--quotation-touch','--quotation-discount','--quotation','--quotation-retry','--quotation-reload','--quotation-stale','--document-classic','--customer-defer-phone-touch','--customer-defer-race','--customer-defer-name-race','--hold-settle-edit-seller','--wallet-debt-balance-split-seller-retry','--wallet-debt-balance-split-seller-touch','--wallet-debt-balance-split-ta','--wallet-debt-balance-split-ar','--wallet-debt-balance-split-touch-ta','--wallet-debt-balance-split-touch-ar','--wallet-debt-balance-legacy','--wallet-debt-balance-split-part','--wallet-debt-balance-split-part-touch','--wallet-debt-balance-split-part-retry','--wallet-debt-balance-split-part-reload','--wallet-debt-balance-split','--wallet-debt-balance-split-touch','--wallet-debt-balance-split-card','--wallet-debt-balance-split-retry','--wallet-debt-balance-split-reload','--wallet-debt-balance-split-interrupt','--wallet-debt-balance-split-disabled','--wallet-debt-retry-touch-ta','--wallet-debt-retry-ar','--cash-refusal','--wallet-debt-replica-touch-ta','--wallet-debt-replica-ta','--wallet-debt-replica-ar','--branch-reference','--wallet-debt-replica','--wallet-debt-replica-touch','--wallet-debt-replica-race','--wallet-debt-replica-full','--wallet-debt-balance','--wallet-debt-balance-save','--wallet-debt-balance-interrupt','--wallet-debt-balance-conflict','--wallet-debt-balance-shift','--wallet-debt-balance-reload','--wallet-debt-balance-unpaid','--wallet-debt-balance-retry','--wallet-debt-balance-touch','--wallet-debt-balance-stale','--wallet-debt-collect','--wallet-debt-collect-unpaid','--wallet-debt-collect-stale','--wallet-debt-collect-disabled','--hold-shift-split-card','--hold-shift-split-race','--hold-shift-split','--hold-shift-split-touch','--hold-shift-split-retry','--hold-shift-split-stale','--hold-shift-split-wide','--hold-register-split-classic','--hold-shift-change','--hold-shift-change-touch','--hold-shift-change-wide','--hold-register-change-classic','--hold-register-disconnect-classic','--hold-register-interrupt-classic','--hold-register-lost-classic','--hold-register-close-classic','--hold-register-zero-classic','--hold-settle-edit-shift-reload','--hold-settle-edit-shift-retry','--hold-shift-cash','--hold-shift-transfer','--hold-settle-edit-shift','--hold-settle-edit-shift-resume','--hold-settle-edit-shift-stale','--hold-settle-edit-shift-touch','--hold-register-resume-classic','--hold-register-classic','--hold-delete-guard','--hold-clear-classic','--hold-clear','--hold-clear-touch','--hold-clear-lost','--hold-settle-edit','--hold-settle-edit-touch','--hold-settle-edit-retry','--hold-settle-edit-short','--hold-settle-edit-reload','--hold-settle-edit-down','--hold-settle-edit-tracking','--hold-paid-discount','--hold-paid-discount-line','--hold-paid-discount-switch','--hold-paid-discount-touch','--hold-paid-discount-percent','--hold-paid-discount-sync','--hold-paid-history-peer','--hold-paid-edit','--hold-paid-edit-lost','--hold-paid-edit-touch','--hold-paid-short-classic','--hold-paid-tracking-classic','--hold-short-classic','--hold-increase-classic','--hold-decrease-classic','--hold-change-write','--hold-settle-reload','--hold-settle','--hold-settle-retry','--hold-change','--hold-settle-touch','--hold-modern','--hold-retry','--hold-reload','--hold-touch','--hold-credit-classic','--hold-classic','--wallet-split','--wallet-debt','--wallet-debt-touch','--wallet-debt-unpaid','--wallet-debt-retry','--wallet-debt-limit','--wallet-multi-classic','--wallet-full-multi-classic','--wallet-limit-classic','--wallet-credit-classic','--wallet-race','--wallet-full','--wallet-part','--wallet-touch','--wallet-retry','--wallet-stale','--wallet-full-classic','--wallet-part-classic','--loyalty-modern','--loyalty-retry','--loyalty-changed','--loyalty-touch','--loyalty-off','--loyalty-earn','--loyalty-redeem-classic','--loyalty-earn-classic','--loyalty-off-classic','--tip-offline','--tip-coupon','--tip-record','--tip-collect','--tip-touch','--tip-disabled','--tip-off','--tip-parent-off','--tip-retry','--tip-zero','--tip-tax','--tip-off-classic','--tip-parent-off-classic','--tip-record-classic','--tip-collect-classic','--coupon-zero-charge-classic','--line-zero-submit','--line-zero-reprice','--line-zero','--line-zero-cap','--line-zero-order','--coupon-zero','--coupon-zero-touch','--coupon-zero-retry','--coupon-zero-changed','--coupon-zero-charge','--coupon-zero-classic','--coupon-buyer-classic','--coupon-bound','--coupon-buyer','--coupon-buyer-touch','--coupon-offline','--coupon-race','--coupon-modern','--coupon-touch','--coupon-off','--coupon-retry','--coupon-changed','--coupon-disabled','--coupon-lost','--coupon-stale','--coupon-classic','--charge-restricted','--charge-foreign','--charge-lost','--charge-classic','--charge-fixed','--charge-touch','--charge-off','--charge-stale','--charge-net','--line-tax','--line-classic','--line-fixed','--line-touch','--line-off','--line-cap','--discount-card','--discount-pin','--discount-cap','--customer-classic','--customer-create','--customer-touch','--customer-denied','--customer-name','--customer-defer','--customer-lost','--quantity','--quantity-classic','--quantity-touch','--variant','--variant-classic','--variant-touch','--weight-retry','--weight','--weight-classic','--weight-touch','--weight-scale','--units-touch','--units','--units-classic','--camera','--focus-off','--barcode-touch-classic','--barcode','--barcode-classic','--email-settings','--repeat','--no-cash','--fixed','--profile','--guard','--recover','--retry','--restricted','--preview','--preview-check','--keyboard','--touch'];
assert.ok(modes.every(arg => arg === '--compact' || allowed.includes(arg)), 'Unknown test mode');
assert.ok(modes.length <= 1 && !(practice && desktop), 'Choose one test mode. Interactive review uses Chrome.');
const client = (desktop ? 'electron' : 'chrome') + (modes.length ? modes[0].slice(1) : '');

async function submitFixtureLogin(page,fixture) {
    // Check both boundaries of the synthetic sign-in. Never include credentials,
    // a request body or a token in test diagnostics, even on assertion failure.
    await page.waitForFunction(()=>document.readyState==='complete' && window.jQuery?.isReady);
    await page.focus('#username');
    await page.keyboard.sendCharacter('bakery');
    await page.focus('#password');
    await page.keyboard.sendCharacter(fixture.password);
    assert.ok(await page.evaluate(expected=>document.querySelector('#username').value==='bakery' &&
        document.querySelector('#password').value===expected,fixture.password),'Fixture login fields changed');
    const [response]=await Promise.all([
        page.waitForResponse(r=>r.request().method()==='POST' && new URL(r.url()).pathname==='/users/verify' &&
            r.status()!==403),
        modes[0]==='--branch-tray' ? page.keyboard.press('Enter') : page.click('#login_button')
    ]);
    let request;
    try { request=JSON.parse(response.request().postData()); }
    catch { throw Error('Fixture login request was not JSON'); }
    assert.ok(request.username==='bakery' && request.password===fixture.password,'Fixture login payload changed');
    if(!response.ok()){
        const event=await fixture.db.collection('audit_log').findOne({event:'login_failed'},
            {projection:{reason:1},sort:{at:-1}});
        const reason=['no_such_user','bad_password'].includes(event?.reason)?event.reason:'unknown';
        throw Error('Fixture login failed: '+response.status()+' ('+reason+')');
    }
}

async function run() {
    const fixture = await require('./application.cjs').start({
        historyPeer:holdCase==='--hold-paid-history-peer',
        invoiceEmail:quoteDelivery || ['--invoices-paper','--document-issue-classic'].includes(modes[0]),
        invoiceCharges:['--invoices-issue','--invoices-issue-touch','--quotation-list','--quotation-list-touch','--quotation-list-invoice','--quotation-list-invoice-touch','--document-classic'].includes(modes[0]),
        interruptBalanceSave:walletCase==='--wallet-debt-balance-save',deleteSales:(holdCase==='--hold-settle-edit-shift' && !!process.env.POSNIC_TEST_CANCEL_HOLD) || modes[0]?.startsWith('--quotation-list-delete') || modes[0]==='--document-classic' || holdCase==='--hold-delete-guard' || ['--invoices','--invoices-touch','--document-issue-classic','--invoices-issue','--invoices-issue-touch'].includes(modes[0]),discountCap:holdCase?.startsWith('--hold-paid-discount')?10:quoteTeam || modes[0]==='--invoices-issue-cap'?5:['--line-cap','--line-zero-cap'].includes(lineCase) ? 8 : capped ? 12.5 : approval ? 5 : 0, loseCustomerReply:customerCase==='--customer-lost',invoice:practice || process.env.CHECK_CART_NOTES==='documents' || invoiceList || modes[0]?.startsWith('--quotation-list-invoice'),limitedQuotes:['--quotation-list-limited','--invoices-limited'].includes(modes[0]),quotation:practice || process.env.CHECK_CART_NOTES==='documents' || quotation || modes[0]==='--invoices-cart-buyer',loseReply:holdCase==='--hold-paid-edit-lost'?'retail':quoteTeam?modes[0].endsWith('-touch'):modes[0]?.startsWith('--invoices-cart')?'invoice':modes[0]==='--quotation-list-invoice-touch'?'draft':quotation && ['--quotation-retry','--quotation-reload'].includes(modes[0])?'quotation':loseReply, restricted, pausePayment:profile, cash:!noCash, manageEmail});
    const { origin, db } = fixture;
    let browser;
    try {
        const restartCase=process.env.POSNIC_TEST_RETURN==='restart'||!!process.env.POSNIC_TEST_EXCHANGE_RESTART;
        if(restartCase)assert.ok(desktop && modes[0]==='--keyboard');
        const profilePath=restartCase?require('node:fs').mkdtempSync(path.join(require('node:os').tmpdir(),'refund-profile-')):null;
        const launch=()=>puppeteer.launch(desktop ? {
            executablePath:require('electron'), headless:false, ignoreDefaultArgs:true, protocolTimeout:90000,
            args:[path.join(__dirname,'window.cjs'),'--remote-debugging-port=0',...(process.env.CHECK_DOCUMENT_COPIES==='1' || process.env.POSNIC_TEST_HOLD_ACK==='release' || process.env.POSNIC_TEST_HOLD_SHORT || ['--receipt-editor','--invoices-paper','--quotation-delivery','--quotation-touch','--invoices-cart-touch','--invoices-cart-reload','--invoices-issue-touch','--invoices-touch','--quotation-team-touch','--quotation-sale-touch','--quotation-list-invoice-touch','--quotation-reload','--quotation-list-touch','--quotation-list-delete-touch'].includes(modes[0])?['--confirm-reload']:[]),...(profilePath?['--user-data-dir='+profilePath]:[]),...((walletCase==='--wallet-debt-collect' && process.env.CHECK_HANDOFF_PRINT==='1') || (unitTouch && process.env.CHECK_DECIMAL_PACK==='return') || compact || scale || modes[0]==='--branch-tray' || (process.env.POSNIC_TEST_SPLIT_EXCHANGE && modes[0]==='--hold-shift-split-touch') || ['--receipt-editor','--quotation-list-touch','--invoices-paper','--retry','--keyboard','--touch','--discount-cap','--hold-settle-touch','--wallet-split','--wallet-debt-balance-split-touch-ar','--hold-shift-split-card'].includes(modes[0]) ?
                ['--controls','--drawer-case='+modes[0].slice(2)] : []),...(scale ? ['--scale-fixture'] : [])], waitForInitialPage:false
        } : practice ? {
            headless:!interactive, defaultViewport:null,
            args:['--window-size=1366,900','--no-first-run']
        } : {headless:true});
        browser=await launch();
        let page = await (await browser.waitForTarget(t => t.type() === 'page')).page();
        async function restart(onRequest){
            assert.ok(restartCase);
            const layoutKey=await page.evaluate(()=>Object.keys(localStorage).find(k=>
                k.startsWith('posnic.layout.v1.')&&localStorage.getItem(k)==='modern'));
            assert.ok(layoutKey);
            const pid=browser.process().pid;
            await browser.close();
            browser=await launch();
            assert.notEqual(browser.process().pid,pid);
            page=await (await browser.waitForTarget(t=>t.type()==='page')).page();
            page.setDefaultTimeout(20000);
            await page.setViewport({width:1366,height:768});
            await page.setRequestInterception(true);
            page.on('request',request=>{
                const url=new URL(request.url());
                onRequest(request);
                if(url.origin===origin||['blob:','data:'].includes(url.protocol))request.continue();
                else request.abort();
            });
            await page.goto(origin+'/public/login.html');
            await page.waitForFunction(()=>location.pathname.endsWith('dashboard.html')||
                document.querySelector('#username')?.offsetWidth);
            if(await page.evaluate(()=>location.pathname.endsWith('login.html'))){
                await submitFixtureLogin(page,fixture);
            }
            await page.waitForFunction(()=>location.pathname.endsWith('dashboard.html')&&localStorage.getItem('branch_id_set'));
            await page.waitForFunction(()=>document.readyState==='complete'&&window.jQuery?.isReady&&!window.jQuery.active,{timeout:60000});
            await page.evaluate(()=>{location.hash='/sales/new';});
            await page.waitForSelector('#modern-checkout',{visible:true});
            await page.waitForFunction(()=>!window.jQuery.active);
            assert.ok(await page.evaluate(key=>localStorage.getItem(key)==='modern'&&
                document.querySelector('#modern-checkout').innerText.includes('Modern'),layoutKey));
            await capture('restart-layout');
            await page.click('#modern-checkout');
            await page.waitForSelector('#find-return:enabled',{visible:true});
            console.log('PASS Electron process restarted on isolated local profile');
            return page;
        }
        console.log(client, await browser.version());
        page.setDefaultTimeout(20000);
        if(!practice)await page.setViewport({width:1024,height:768,hasTouch:process.env.CHECK_BASKET ? false : modes[0]==='--branch-tray' ? process.env.CHECK_OUTLET_DESKTOP!=='1' : (!scan && !focusOff) || mobileScan});
        await page.setRequestInterception(true);
        let dropCount=holdCase==='--hold-register-disconnect-classic';
        let decline = quoteTeam || approval || ['manager','card'].includes(process.env.POSNIC_TEST_RETURN);
        let changePrice=lineCase==='--line-zero-submit';
        let bindCoupon=couponCase==='--coupon-bound';
        let changeWallet=walletCase==='--wallet-race';
        let changeCoupon=couponCase==='--coupon-race';
        let failCoupon=couponCase==='--coupon-modern';
        let failCharge = chargeCase==='--charge-fixed';
        let failPrice = retryPrice;
        let failPage = variants && !classicScan && !mobileScan;
        let failQr=modes[0]==='--receipt-editor';
        let failLayout=modes[0]==='--receipt-editor';
        let rejectPreview=modes[0]==='--retry';
        const samplePages=[];
        let previewRequests=0;
        let dropLookup=!!splitBalance;
        let dropQuoteList=['--invoices','--quotation-list'].includes(modes[0]);
        const cashAttempts=[];
        page.on('request', request => {
            const url = new URL(request.url());
            if(url.pathname==='/items/demo/status'){
                samplePages.push(new URL(request.frame().url()).pathname);
            }
            if(failQr && url.pathname==='/setting/receiptDesignQr'){
                failQr=false;
                return request.respond({status:503,contentType:'application/json',body:'{}'});
            }
            if(failLayout && url.pathname==='/sales/modern/receipt-design' && request.method()==='GET'){
                failLayout=false;
                return request.respond({status:503,contentType:'application/json',body:'{}'});
            }
            if(dropQuoteList && url.pathname===(invoiceList?'/sales/modern/invoices':'/sales/modern/quotations')){
                dropQuoteList=false;
                return request.respond({status:503,contentType:'application/json',body:'{}'});
            }
            if(url.pathname.startsWith('/sales/modern/receipt/')) {
                previewRequests++;
                if(!desktop && modes[0]==='--keyboard' && previewRequests===3)
                    return request.respond({status:403,contentType:'application/json',body:'{}'});
                if(rejectPreview) {
                    rejectPreview=false;
                    return request.respond({status:503,contentType:'application/json',body:'{}'});
                }
            }
            if(dropLookup && url.pathname==='/sales/modern/balance-review'){
                dropLookup=false;
                return request.respond({status:503,contentType:'application/json',body:JSON.stringify({message:'Lookup unavailable'})});
            }
            if(cashRefusal && url.pathname==='/sales' && request.method()==='POST'){
                const payload=JSON.parse(request.postData());
                cashAttempts.push(payload);
                // An unrelated refusal must never release an unconfirmed sale.
                if(cashAttempts.length<=2) return request.respond({status:422,contentType:'application/json',
                    body:JSON.stringify({type:'error',message:'Sale declined. Review the cart.',
                        data:{submission_outcome:'not_saved',
                            request_id:cashAttempts.length===1?'different-request':payload.idempotencyKey}})});
            }
            if(holdCase==='--hold-shift-split-race' && url.pathname==='/sales' && request.method()==='POST')
                return db.collection('payment_method').updateOne({payment_field:'Card'},{$set:{enabled:false}})
                    .then(()=>request.continue());
            if(dropCount && url.pathname==='/registers/registerCountedAmount'){
                dropCount=false;
                return request.abort('internetdisconnected');
            }
            if(holdCase==='--hold-register-interrupt-classic' && url.pathname==='/registers/registerCountedAmount'){
                fixture.pendingCount=request;
                return;
            }
            if (decline && url.pathname==='/authorizations/verify-pin') {
                decline=false;
                return request.respond({status:403,contentType:'application/json',body:JSON.stringify({message:'Fixture denial'})});
            }
            if (failPage && url.pathname==='/items/onlineSalesItemsAjaxLists' && url.searchParams.get('offset')==='48') {
                failPage=false;
                return request.respond({status:503,contentType:'application/json',body:JSON.stringify({message:'Shelf unavailable.'})});
            }
            if (walletCase==='--wallet-limit-classic' && url.pathname==='/sales' && request.method()==='POST') {
                // Stale till total suggests no credit. Actual price 40 less 20 paid leaves 20 due.
                const payload=JSON.parse(request.postData());
                return request.continue({postData:JSON.stringify({...payload,sales_total:20})});
            }
            if (changeWallet && url.pathname==='/sales' && request.method()==='POST') {
                changeWallet=false;
                return db.collection('customers').findOne({_id:fixture.customer}).then(buyer=>
                    db.collection('transaction').insertOne({customer_id:fixture.customer,
                        license:buyer.license,branch_id:buyer.branch_id,amount:10,type:'out',pending:0})
                ).then(()=>request.continue());
            }
            if (changePrice && url.pathname==='/sales' && request.method()==='POST') {
                changePrice=false;
                return db.collection('items').updateOne({name:'Croissant'},{$set:{selling_price:45}})
                    .then(()=>request.continue());
            }
            if (bindCoupon && url.pathname==='/sales' && request.method()==='POST') {
                bindCoupon=false;
                return db.collection('coupons').updateOne({code:'BAKE10'},{$set:{customer_id:fixture.customer}})
                    .then(()=>request.continue());
            }
            if (changeCoupon && url.pathname==='/sales' && request.method()==='POST') {
                changeCoupon=false;
                return db.collection('coupons').updateOne({code:'BAKE10'},{$set:{value:20}}).then(()=>request.continue());
            }
            if (failCoupon && url.pathname==='/sales/modern/total' && request.method()==='POST' &&
                JSON.parse(request.postData()).coupon_code==='bake10') {
                failCoupon=false;
                return request.respond({status:503,contentType:'application/json',body:JSON.stringify({message:'Coupon check unavailable.'})});
            }
            if (failCharge && url.pathname==='/sales/modern/total' && request.method()==='POST' &&
                JSON.parse(request.postData()).charges?.length===1) {
                failCharge=false;
                return request.respond({status:503,contentType:'application/json',body:JSON.stringify({message:'Charge quote unavailable.'})});
            }
            if (failPrice && url.pathname==='/sales/modern/total' && request.method()==='POST' &&
                JSON.parse(request.postData()).items[0].item_quantity===.3) {
                failPrice=false;
                return request.respond({status:503,contentType:'application/json',body:JSON.stringify({message:'Price unavailable.'})});
            }
            if (url.origin === origin || ['blob:','data:'].includes(url.protocol)) request.continue();
            else request.abort();
        });
        const errors = [];
        const received = [];
        page.on('console', msg => {
            if (walletCase==='--wallet-debt-collect' && msg.text().startsWith('[receipt preview]')) console.log(msg.text());
            if (msg.text().startsWith('Test host received ')) received.push(msg.text().slice(19));
        });
        page.on('pageerror', e => { console.error(e.message); errors.push(e.message); });
        let writes = 0;
        if (process.env.CHECK_DIAGNOSTICS === '1') {
            // Record only event categories. Never copy a diagnostic payload or
            // query string into test output.
            page.on('request',request=>{
                if (new URL(request.url()).pathname.endsWith('/client-errors')) errors.push('unexpected diagnostic POST');
            });
            page.on('console',msg=>{
                if (msg.text()==='checkout resize loop') errors.push(msg.text());
            });
            await page.evaluateOnNewDocument(()=>{
                window.addEventListener('error',event=>{
                    if (event.message?.includes('ResizeObserver loop')) console.error('checkout resize loop');
                },true);
            });
        }
        const emailRequests = [];
        page.on('response', response => {
            const url = new URL(response.url());
            if (url.pathname === '/messaging/email')
                emailRequests.push([response.request().method(),response.status()]);
            if (response.status() >= 400 || /review\/|^\/sales$|AjaxList/.test(url.pathname))
                console.log(response.status(),url.pathname);
            if (url.pathname === '/sales' && response.request().method() === 'POST') writes++;
        });
        const key = k => page.keyboard.press(k);
        async function alt(k) {
            await page.keyboard.down('Alt');
            await key(k);
            await page.keyboard.up('Alt');
        }
        async function tabTo(selector) {
            for (let n = 0; n < 40; n++) {
                if (await page.evaluate(s => document.activeElement.matches(s), selector)) return;
                await key('Tab');
            }
            assert.fail('Tab could not reach ' + selector);
        }
        const total = n => page.waitForFunction(n => document.querySelector('output')?.textContent.endsWith(n), {}, n);
        const capture = async name => {
            console.log('Checkpoint',name);
            if (process.env.PROOF) await page.screenshot({path:path.join(process.env.PROOF,client+'-app-'+name+'.png')});
        };
        if(modes[0]==='--touch' || (desktop && ['--retry','--hold-settle-touch'].includes(modes[0])))
            await db.collection('branches').updateOne({},{$set:{printall:modes[0]==='--touch'?'true':true}});
        if(modes[0]==='--receipt-editor-limited'){
            await db.collection('users').updateOne({username:'bakery'},{$set:{usertype:'cashier','access.branch.write':false,'access.pos.reprint_receipt':true}});
        }
        if(modes[0]==='--receipt-design' || modes[0]==='--receipt-editor'){
            await db.collection('users').updateOne({username:'bakery'},{$set:{'access.branch.write':true}});
            await db.collection('branches').updateOne({},{$set:{print_width:'58mm',print_type:'standard',
                ...(modes[0]==='--receipt-design'?{country:'IN',branch_fssai_number:'01234567890123'}:{})}});
        }
        if (['wall','modern'].includes(process.env.CHECK_HISTORICAL_SYNC) &&
            ['--hold-paid-discount-sync','--hold-paid-history-peer'].includes(holdCase)) {
            await db.collection('branches').updateOne({},{$set:{time_zone:process.env.CHECK_DATE_POLICY==='gap'?'America/New_York':'Asia/Kathmandu'}});
        }
        if (modes[0]==='--branch-tray') await require('./branch-tray.cjs').seed(db);
        if (modes.includes('--branch-reference')) {
            if(process.env.CHECK_METHOD_REMOVAL)
                await require('./payment-removal.cjs').seed(db,process.env.CHECK_METHOD_REMOVAL==='limited');
            // An installed branch has a supplier. With no pointer the settings
            // API intentionally provisions one on first read.
            const {_id:branch_id,license}=await db.collection('branches').findOne({});
            const supplier=await db.collection('suppliers').insertOne({
                branch_id,license,name:'General Supplier',email:'general@example.test'
            });
            await db.collection('branches').updateOne({_id:branch_id},{$set:{
                default_supplier:supplier.insertedId,store_telephone:'+442079460123',
                client_dateformat:'dd/mm/yyyy',store_email:'bakery@example.test',
                store_address:'10 Bakery Lane',printing_address:'10 Bakery Lane',
                country:'India',country_id:'101',state:'Tamil Nadu',currency_text:'India Rupee / INR or ₹',
                currency_type:'INR',currency_value:[{currency_text:'INR',currency_sign:'Rs'}],time_zone:'Asia/Calcutta'
            }});
        }
        if(exchangeScale)await db.collection('branches').updateOne({},{$set:{hardware_weight_machine_enable:true}});
        if(quoteTeam)await require('./quote-team.cjs').seed(db);
        if (holdCase) {
            await require('./barcode.cjs').seed(db,10);
            if(holdCase==='--hold-paid-discount-line'){
                await db.collection('branches').updateOne({},{$set:{sale_quick_edit_enable:true,roundOff:true}});
                await db.collection('items').updateOne({name:'Croissant'},{$set:{tax:12.5}});
            }
            if(holdCase.startsWith('--hold-paid-discount'))
                await db.collection('users').updateOne({username:'bakery'},{$set:{'access.pos.reprint_receipt':true}});
            if(holdCase==='--hold-settle-edit-seller'){
                const team=require('../../../api/src/services/sales-team');
                const branch=await db.collection('branches').findOne({});
                await db.collection('branches').updateOne({_id:branch._id},{$set:{sales_team_enable:true}});
                const scope=team.scope(branch.license,branch._id);
                await team.change(db,scope,{action:'person',revision:0,name:'Meena',code:'S014'},branch._id);
                await team.change(db,scope,{action:'rules',revision:1,mode:'required'},branch._id);
            }
        }
        else if (walletCase) await require('./wallet.cjs').seed(db,walletCase);
        else if (loyaltyCase) await require('./loyalty.cjs').seed(db,loyaltyCase);
        else if (tipCase) await require('./tips.cjs').seed(db,tipCase);
        else if (couponCase) await require('./coupon.cjs').seed(db,couponCase);
        else if (chargeCase) await require('./charges.cjs').seed(db,chargeCase);
        else if (lineCase) await require('./line.cjs').seed(db,lineCase);
        else if (customerCase) await require('./customer.cjs').seed(db,customerCase);
        else if (quantity) await require('./quantity.cjs').seed(db);
        else if (variants) await require('./variants.cjs').seed(db);
        else if (weight) await require('./weight.cjs').seed(db,scale);
        else if (units) await require('./units.cjs').seed(db);
        else if (scan || camera || focusOff) await require('./barcode.cjs').seed(db,scan ? 2 : 100);
        const checkSharing=process.env.POSNIC_TEST_SHARE ?
            await require('./receipt-share.cjs').install(db,process.env.POSNIC_TEST_SHARE) : null;
        const verifyReceipt = process.env.POSNIC_TEST_RECEIPT ?
            await require('./automatic-receipt.cjs').install(db,process.env.POSNIC_TEST_RECEIPT,customerCase) : null;
        if (camera) await page.evaluateOnNewDocument(require('./camera.cjs').install);
        const resumeShift=holdCase==='--hold-register-resume-classic'||holdCase==='--hold-settle-edit-shift-resume';
        const shiftCase=!!process.env.POSNIC_TEST_EXCHANGE_SETTLE || ['shift','previous'].includes(process.env.POSNIC_TEST_RETURN) || splitBalance || ['--wallet-debt-balance-save','--wallet-debt-balance-shift','--wallet-debt-balance-interrupt','--wallet-debt-balance-conflict'].includes(walletCase)||holdCase?.startsWith('--hold-shift-')||resumeShift||holdCase?.startsWith('--hold-paid-')||holdCase?.startsWith('--hold-register-')||holdCase?.startsWith('--hold-settle-edit-shift');
        if(shiftCase){
            const {ObjectId}=require('../../../api/node_modules/mongodb');
            const {license,_id:branch_id}=await db.collection('branches').findOne({});
            if(holdCase?.startsWith('--hold-shift-split'))await db.collection('branches').updateOne({_id:branch_id},{$set:{enable_multi_payment:true}});
            if(holdCase==='--hold-register-split-classic'||holdCase?.startsWith('--hold-shift-split'))await db.collection('payment_method').insertOne({
                license,branch_id,payment_field:'Card',payment_value:'Card',enabled:true
            });
            const user=await db.collection('users').findOne({username:'bakery'});
            const register={register_id:new ObjectId(),register_name:'Bakery till'};
            await db.collection('branches').updateOne({_id:branch_id},{$set:{
                cash_register_enable:true,register:[register]
            }});
            if(resumeShift)await db.collection('cashregister').insertOne({
                ...register,license,branch_id,current_user_id:user._id,current_user:'bakery',
                register_status:'Opened',register_sales:[],opening_float:25,date:new Date(),
                register_opendate:new Date(),lock_device_id:'a'.repeat(32)
            });
        }
        if(process.env.CHECK_SAMPLE_BANNER){
            await db.collection('branches').updateOne({},{$set:{module_demo_data_enable:true}});
            await db.collection('items').updateOne({name:'Sourdough'},{$set:{demo_pack:'bakery'}});
        }
        if(process.env.CHECK_BASKET) await require('./busy-basket.cjs').seed(db);
        const workspacePreview=practice && process.env.POSNIC_WORKSPACE_PREVIEW==='1';
        if (workspacePreview) await db.collection('users').updateOne({username:'bakery'},{$set:{
            'access.branch':{read:true,write:true},'access.item':{read:true,write:true},
            'access.customer':{read:true,write:true},'access.extensions':{read:true},
            'access.receiving':{read:true,write:true},'access.report':{read:true},
            'access.supplier':{read:true,write:true}
        }});
        await page.goto(origin+'/public/login.html');
        if (scan) await page.evaluate(() => localStorage.setItem('balance_view','true'));
        await page.waitForSelector('#username',{visible:true});
        await submitFixtureLogin(page,fixture);
        if (modes[0]==='--branch-tray') await require('./branch-tray.cjs').choose({page,desktop,capture});
        if(shiftCase){
            await page.waitForSelector('#open_register_log',{visible:true});
            if(!resumeShift){
                await page.click('#opening_float',{clickCount:3});
                await page.keyboard.type('25');
            }
            await capture(resumeShift?'resume-shift':'open-shift');
            const opened=page.waitForResponse(r=>new URL(r.url()).pathname==='/registers/registerAdd');
            await page.click('#open_register_log');
            assert.equal((await opened).status(),200);
            assert.equal(await db.collection('cashregister').countDocuments(),1);
            assert.equal((await db.collection('cashregister').findOne({})).opening_float,25);
        }
        await page.waitForFunction(() => location.pathname.endsWith('dashboard.html') && localStorage.getItem('branch_id_set'));
        // Branch storage can be populated before Classic finishes loading
        // and registers its hash listener, especially in offscreen Electron.
        await page.waitForFunction(() => document.readyState === 'complete' &&
            window.jQuery?.isReady && window.jQuery.active === 0, {timeout:60000});
        if (['--document-payment-classic','--document-issue-classic'].includes(modes[0]))
            return await require('./documents.cjs').issue({page,db,capture,errors,interrupted:modes[0]==='--document-payment-classic'});
        if (modes[0] === '--quotation-delivery-classic')
            return await require('./quote-delivery.cjs').exercise({page,db,capture,key,errors,desktop,classic:true});
        if (modes[0] === '--quotation-sale-classic')
            return await require('./quote-to-sale.cjs')({page,db,capture,key,errors});
        if (modes[0] === '--document-classic')
            return await require('./documents.cjs').classic({page,db,capture,key,errors});
        await page.evaluate(() => { location.hash = '/sales/new'; });
        if (restricted || noCash) {
            if (noCash) {
                await page.waitForSelector('#sales_new_item_name',{visible:true});
                await page.waitForFunction(() => window.jQuery.active === 0);
                assert.equal(await page.$('#modern-checkout'),null);
            }
            await page.goto(origin+'/public/modern.html');
            await page.waitForFunction(() => document.querySelector('main').textContent === 'Unable to open this register.');
            assert.equal(await page.$('#review'),null);
            assert.equal(await page.$('#charges'),null);
            assert.equal(await db.collection('sales').countDocuments(),0);
            assert.equal(writes,0);
            console.log(noCash ? 'PASS cash-disabled branch stays in Classic' : 'PASS signed-in read-only cashier denied the review register');
            return;
        }
        if(shiftCase){
            await page.waitForSelector('#sales_new_item_name',{visible:true});
            await page.waitForFunction(()=>window.PosnicPro.sales.saleRegisterId() && !window.jQuery.active);
        }
        await page.waitForSelector('#modern-checkout',{visible:true});
        await page.waitForFunction(() => window.jQuery.active === 0);
        if(process.env.CHECK_BASKET || workspacePreview){
            if(process.env.CHECK_BASKET)
                await require('./busy-basket.cjs').exercise({page,db,capture,key,errors,desktop,practice});
            else await require('./workspace.cjs').preview(page,capture,interactive);
            if(interactive) await new Promise(resolve=>{
                browser.once('disconnected',resolve);
                page.once('close',resolve);
                if(page.isClosed() || !browser.connected)resolve();
            });
            return;
        }
        if (modes.includes('--branch-reference')) {
            if(process.env.CHECK_METHOD_REMOVAL)
                return await require('./payment-removal.cjs').exercise({page,db,capture,key,limited:process.env.CHECK_METHOD_REMOVAL==='limited'});
            const branch=await db.collection('branches').findOne({});
            await page.evaluate(id=>{location.hash='#/branches/'+id+'/edit';},String(branch._id));
            await page.waitForSelector('#setting_add button[type=submit]:enabled',{visible:true});
            await page.waitForFunction(()=>!window.jQuery.active && document.querySelector('#store_name').value==='Test Bakery');
            await capture('shop');
            await page.waitForFunction(()=>window.intlTelInputUtils && document.querySelector('#store_telephone[data-intl-tel-input-id]'));
            const savedPhone=await page.evaluate(()=>{
                const field=document.querySelector('#store_telephone');
                const widget=intlTelInputGlobals.getInstance(field);
                return [widget.getSelectedCountryData().iso2,widget.getNumber(),widget===PosnicPro.settings.store_telephone];
            });
            assert.deepEqual(savedPhone,['gb',branch.store_telephone,true],'State refresh must not replace the saved phone prefix');
            console.log('PASS saved international shop telephone and widget identity');
            const originalViewport=page.viewport();
            for(const width of [1024,1366,390]){
                await page.setViewport({...originalViewport,width});
                await page.evaluate(()=>document.fonts.ready.then(()=>true));
                const metrics=await page.evaluate(()=>{
                    const tel=document.querySelector('#store_telephone');
                    const search=document.querySelector('#posnic-header-search');
                    const text=search.querySelector('span');
                    return {numberOverflow:tel.scrollWidth-tel.clientWidth,
                        columns:getComputedStyle(tel.closest('.record-grid')).gridTemplateColumns,
                        headerOverflow:Math.max(search.scrollWidth-search.clientWidth,text.scrollWidth-text.clientWidth)};
                });
                console.log('Branch geometry',width,JSON.stringify(metrics));
                await page.$eval('#store_telephone',el=>el.scrollIntoView({block:'center',behavior:'instant'}));
                await capture('phone-'+width);
                assert.ok(metrics.numberOverflow<=1 && metrics.headerOverflow<=1,'Complete phone and search text at '+width);
            }
            await page.setViewport(originalViewport);
            for(const id of ['setting_country','currency_setting','time_zone']){
                const tab=await page.$eval('#'+id,el=>el.closest('[role=tabpanel]').getAttribute('aria-labelledby'));
                await page.click('#'+tab);
                const selector='#'+id+' + .select2 .select2-selection';
                await page.waitForSelector(selector,{visible:true});
                const state=await page.$eval('#'+id,el=>({count:el.options.length,value:el.value,
                    label:el.nextElementSibling.querySelector('.select2-selection__rendered').textContent,
                    width:el.nextElementSibling.getBoundingClientRect().width}));
                console.log('Reference',id,JSON.stringify(state));
                assert.equal(state.value, {setting_country:branch.country,currency_setting:branch.currency_text,time_zone:branch.time_zone}[id]);
                assert.ok(state.count>100 && state.label && state.width>90);
                await page.focus(selector);
                await key('Enter');
                await page.waitForSelector('.select2-dropdown',{visible:true});
                await capture(id);
                await key('Escape');
                await page.waitForSelector('.select2-dropdown',{hidden:true});
                assert.equal(await page.$eval('#'+id,el=>el.value),state.value);
            }
            assert.deepEqual(await db.collection('branches').findOne({_id:branch._id}),branch);
            assert.equal(writes,0);
            // Exercise a late-mounted report filter with the production
            // dashboard styles and adapters, without changing branch data.
            await page.evaluate(()=>{
                const $=window.jQuery;
                const host=$('<section id="reference-filter">').prependTo('body');
                const panel=$('<dialog aria-label="Branch" class="lf-dialog lf-report-dialog">').appendTo(host);
                const select=$('<select multiple class="select2" data-placeholder="Select branch">').appendTo(panel);
                select.append(new Option('Bakery Central','central'),new Option('Bakery North','north'));
                window.PosnicPro.listFilter.reportPopup(host,panel,$(),$('<button type="button">'));
                host.find('.lf-options').trigger('click');
            });
            const filter='#reference-filter dialog';
            const input=filter+' .select2-search__field';
            await page.waitForSelector(input,{visible:true});
            assert.equal(await page.$eval(input,el=>el.placeholder),'Select branch');
            await page.focus(input);
            await page.keyboard.type('North');
            await page.waitForFunction(selector=>{
                const rows=document.querySelectorAll(selector+' .select2-results__option[aria-selected]');
                return rows.length===1 && rows[0].textContent==='Bakery North';
            },{},filter);
            await capture('branch-filter');
            await key('Enter');
            await page.waitForFunction(selector=>document.querySelector(selector+' select').value==='north',{},filter);
            assert.ok(await page.$eval(input,el=>el.offsetWidth>0 && el.closest('dialog').open));
            await page.focus(input);
            await key('Escape');
            await page.waitForSelector(filter+':not([open])');
            await page.evaluate(()=>document.querySelector('#reference-filter').remove());
            assert.deepEqual(await db.collection('branches').findOne({_id:branch._id}),branch);
            assert.equal(writes,0);
            console.log('PASS branch references and keyboard report filter');
            if(process.env.CHECK_BRANCH_PHONE_SAVE==='1'){
                await page.click('#setting_add-section-0-tab');
                await page.focus('#store_name');
                await page.keyboard.down('Control');
                await page.keyboard.press('a');
                await page.keyboard.up('Control');
                await page.keyboard.type('Updated Bakery');
                assert.equal(await page.$eval('#store_name',field=>field.value),'Updated Bakery');
                const saved=page.waitForResponse(r=>new URL(r.url()).pathname==='/setting/updateGeneralSetting'&&r.request().method()==='PUT',{timeout:12000});
                await page.click('#setting_add button[type=submit]');
                const response=await saved;
                assert.equal(response.status(),200);
                assert.equal(JSON.parse(response.request().postData()).store_telephone,branch.store_telephone);
                const updated=await db.collection('branches').findOne({_id:branch._id});
                assert.equal(updated.branch_name,'Updated Bakery');
                await page.waitForFunction(()=>document.querySelector('#header_current_branch')?.textContent==='Updated Bakery',
                    {timeout:8000});
                await page.waitForFunction(()=>document.querySelector('#header_branch_list [aria-current="true"]')?.textContent==='Updated Bakery',
                    {timeout:8000});
                assert.equal(updated.store_telephone,branch.store_telephone);
                assert.equal(writes,0);
                console.log('PASS branch name edit preserves saved international phone through PUT and database');
            }
            return;
        }
        if (manageEmail) {
            assert.ok(emailRequests.length > 0);
            for (const request of emailRequests) assert.deepEqual(request,['GET',200]);
            await page.waitForSelector('#email_provider');
            console.log('PASS authorized Classic email settings loaded with read-only requests');
        } else {
            assert.deepEqual(emailRequests,[]);
            console.log('PASS no email configuration request without permission');
        }
        assert.ok(!samplePages.includes('/public/login.html'),'Sample status requested before sign-in');
        if(process.env.CHECK_SAMPLE_BANNER){
            await page.waitForSelector('#demo_data_bar',{visible:true,timeout:6000});
            assert.equal(await page.evaluate(()=>PosnicPro.demoSamples._status.counts.items),1);
            assert.deepEqual(samplePages,['/public/dashboard.html']);
            console.log('PASS one signed-in sample count and visible banner');
        }
        await capture('offer');
        const checkScan = () => require(holdCase?.startsWith('--hold-clear') ? './clear-parked.cjs' : holdCase ? './hold.cjs' : walletCase ? './wallet.cjs' : loyaltyCase ? './loyalty.cjs' : tipCase ? './tips.cjs' : couponCase ? './coupon.cjs' : chargeCase ? './charges.cjs' : lineCase ? './line.cjs' : customerCase ? './customer.cjs' : quantity ? './quantity.cjs' : variants ? './variants.cjs' : weight ? './weight.cjs' : units ? './units.cjs' : './barcode.cjs').exercise({page,db,verifyReceipt,holdCase,fixture,walletCase,managerPin:fixture.managerPin,loyaltyCase,tipCase,couponCase,chargeCase,lineCase,customerCase,classicScan,mobileScan,scale,retryPrice,capture,key,errors,writes:()=>writes});
        if ((scan && !mobileScan) || focusOff) {
            // Use the same device preference as a scanner-equipped register.
            const auto = await page.evaluate(async enabled => {
                const existing = await db.saleAutoFocus.get('1');
                await db.saleAutoFocus.put({...existing,id:'1',branch_id:localStorage.getItem('branch_id_set'),addSale:enabled});
                return (await db.saleAutoFocus.get('1'))?.addSale;
            },!focusOff);
            assert.equal(auto,!focusOff,'Desktop register should persist the scanner focus preference');
        }
        if (classicScan) return await checkScan();
        if (profile) {
            await page.waitForSelector('#workspace-invitation button[value=later]',{visible:true});
            await page.click('#workspace-invitation button[value=later]');
            await page.reload();
            await page.waitForSelector('#modern-checkout',{visible:true});
            await page.waitForFunction(() => window.jQuery.active === 0);
            await page.waitForSelector('#workspace-layout');
            assert.equal(await page.$('#workspace-invitation:not([hidden])'),null);
            assert.equal(await page.$eval('#layout-choice button:last-child', b => b.hidden),true);
            await page.evaluate(() => {
                const scope = JSON.stringify([PosnicPro.local.get('userid'),PosnicPro.local.get('branch_id_set')]);
                localStorage.setItem('posnic.keys.v1.' + scope, JSON.stringify({F9:'F10'}));
            });
            await page.keyboard.down('Control');
            await key('k');
            await page.keyboard.up('Control');
            await page.waitForSelector('#cmdk-input',{visible:true});
            await page.type('#cmdk-input','Modern checkout');
            await page.waitForFunction(() => document.querySelector('#cmdk-option-0')?.textContent.includes('Modern checkout'));
            await capture('search');
            await key('Enter');
            await page.waitForFunction(() => document.activeElement.id === 'modern-checkout');
            assert.equal(await page.$eval('#modern-checkout', b => b.textContent),'Modern checkout');
        }
        if (guard) {
            await page.click('#sales_new_item_name');
            await page.keyboard.type('Croiss',{delay:140});
            await page.waitForSelector('.autocomplete-suggestion',{visible:true});
            await page.click('.autocomplete-suggestion');
            const row = '#sales_new_items_tbody tr[id^=touch_row_]';
            await page.waitForSelector(row,{visible:true});
            const cart = await page.$eval(row, el => el.innerText);
            await page.click('#modern-checkout');
            await capture('protected');
            assert.match(cart,/Croissant/i);
            assert.equal(await page.$eval(row, el => el.innerText),cart);
            assert.equal(writes,0);
            console.log('PASS active Classic sale retained');
            return;
        }
        await page.waitForFunction(() => window.jQuery.active === 0);
        if (modes[0]==='--branch-tray') return await require('./branch-tray.cjs').exercise({page,db,capture,desktop,errors});
        const quoteLanguage = /^--quotation-list-(ta|ar)(?:-touch)?$/.exec(modes[0])?.[1];
        const language = (units && process.env.POSNIC_TEST_UNIT_LANG) || (variants && process.env.POSNIC_TEST_VARIANT_LANG) || (tipCase && process.env.POSNIC_TEST_TIP_LANG) || (lineCase && process.env.POSNIC_TEST_LINE_LANG) || (chargeCase && process.env.POSNIC_TEST_CHARGE_LANG) || (couponCase && process.env.POSNIC_TEST_COUPON_LANG) || (holdCase && process.env.POSNIC_TEST_HOLD_LANG) || quoteLanguage || /^--wallet-debt-(?:replica|retry|balance-split)-(?:touch-)?(ta|ar)$/.exec(walletCase)?.[1];
        if (language) {
            if (mobileScan) assert.ok(await page.evaluate(()=>window.__mobileSafeMode),
                'Touch checkout uses the default scan target without desktop focus storage');
            await page.evaluate(code=>PosnicPro.i18n.change(code),language);
            await page.waitForFunction(() => window.jQuery.active === 0);
        }
        await page.click('#modern-checkout');
        await page.waitForSelector('.search input');
        if(process.env.CHECK_DOCUMENT_COPIES==='1')return await require('./document-copies.cjs').exercise({
            page,db,capture,key,errors,invoices:invoiceList,touch:modes[0].endsWith('touch')
        });
        if(modes[0]==='--invoices-paper')return await require('./invoice-paper.cjs').exercise({
            page,db,capture,key,errors,desktop
        });
        if(modes[0]?.startsWith('--invoices-cart'))return await require('./invoice-cart.cjs').exercise({
            page,db,capture,key,errors,buyer:modes[0]==='--invoices-cart-buyer',touch:modes[0].endsWith('-touch'),reload:modes[0].endsWith('-reload')
        });
        if(modes[0]?.startsWith('--invoices-issue'))return await require('./invoice-issue.cjs').exercise({
            page,db,capture,key,errors,limited:modes[0]==='--invoices-issue-cap',touch:modes[0].endsWith('-touch')
        });
        if(invoiceList)return await require('./invoices.cjs').exercise({
            page,db,capture,key,errors,touch:modes[0]==='--invoices-touch',limited:modes[0]==='--invoices-limited'
        });
        if(modes[0]?.startsWith('--receipt-editor'))return await require('./receipt-editor.cjs')({
            page,db,capture,key,errors,desktop,limited:modes[0].endsWith('-limited')
        });
        if(modes[0]==='--receipt-design')return await require('./receipt-design.cjs')({page,db,capture,key,errors});
        if(quoteDelivery)return await require('./quote-delivery.cjs').exercise({page,db,capture,key,errors,desktop});
        if(quoteTeam)return await require('./quote-team.cjs').exercise({
            page,db,capture,key,errors,fixture,touch:modes[0].endsWith('-touch')
        });
        if(['--quotation-sale','--quotation-sale-touch'].includes(modes[0]))
            return await require('./quote-to-sale.cjs')({page,db,capture,key,errors,modern:true,touch:modes[0].endsWith('touch')});
        if(modes[0]?.startsWith('--quotation-list'))
            return await require('./quote-browser.cjs').exercise({page,db,capture,key,errors,quoteLanguage,remove:modes[0]?.startsWith('--quotation-list-delete'),invoice:modes[0].startsWith('--quotation-list-invoice'),limited:modes[0].endsWith('limited'),touch:modes[0].endsWith('touch')});
        if(quotation)return await require('./documents.cjs').modern({page,db,capture,key,errors,mode:modes[0]});
        if (language) {
            const pack=require('../../../languages/'+language+'.json');
            const check=async()=>assert.deepEqual(await page.evaluate(()=>[
                document.documentElement.lang,document.documentElement.dir,document.title,
                document.querySelector('label[for="product-query"]').textContent,
                document.activeElement.id]),[language,language==='ar'?'rtl':'ltr','Posnic · '+pack.lang_new_sale,
                pack.lang_search_products,'product-query']);
            await check();
            await page.evaluate(()=>history.replaceState(null,'','?lang=en'));
            await page.reload();
            await page.waitForSelector('.search input');
            await check();
            console.log('PASS stored language, direction, title, product search and scanner focus after reload',language);
            await capture('localized');
        }
        if(desktop && modes[0]==='--compact'){
            await page.waitForSelector('#open-drawer',{visible:true});
            await page.$eval('#open-drawer',button=>{button.click();button.click();});
            await page.waitForFunction(async()=> (await electronAPI.preferences.get('test-drawer-events')).length===2);
            assert.deepEqual(await page.evaluate(()=>electronAPI.preferences.get('test-drawer-events')),['manual','pulse']);
            await capture('manual-drawer');
        }
        if(!desktop || capped || modes[0]==='--retry')
            assert.equal(await page.$('#open-drawer:not([hidden])'),null);
        if (scan) {
            const result = await checkScan();
            if (process.env.CHECK_DIAGNOSTICS === '1') {
                assert.deepEqual(errors,[]);
                console.log('PASS no page errors, resize loops or diagnostic posts');
            }
            return result;
        }
        if (focusOff) assert.equal(await page.evaluate(()=>document.activeElement.id),'products');
        if (practice) {
            for(const selector of ['#saved-invoices','#saved-quotes','#classic','#product-query']){
                assert.ok(await page.$(selector),selector);
            }
            await capture('bakery');
            console.log('Test Bakery ready. Practice data only. Use F1 for shortcuts.');
        }
        if (interactive) {
            console.log('Disposable shop ready. Close the preview window when finished.');
            await new Promise(resolve => {
                browser.once('disconnected',resolve);
                page.once('close',resolve);
                if(page.isClosed() || !browser.connected)resolve();
            });
            return;
        }
        if (practice) {
            for (const kind of ['invoice','quote']) {
                const trigger='#saved-'+kind+'s';
                const dialog='#'+kind+'-browser';
                await page.click(trigger);
                await page.waitForFunction((id,label)=>document.querySelector(id)?.innerText.includes(label),
                    {timeout:6000},dialog,'No matching '+kind+'s.');
                await capture(kind+'-list');
                await key('Escape');
                await page.waitForSelector(dialog,{hidden:true});
                await page.waitForFunction(id=>document.activeElement.matches(id),{timeout:4000},trigger);
            }
            assert.equal(await db.collection('sales').countDocuments(),0);
            console.log('PASS empty invoice and quote lists, Escape, focus return, no sale');
        }
        await page.click('#about-design');
        await capture('about');
        await key('Escape');
        await page.waitForSelector('#design-story:not([open])');
        await page.reload();
        await page.waitForSelector('.search input');
        if (profile) {
            await alt('/');
            await page.waitForSelector('#sale-guide[open]');
            assert.match(await page.$eval('.guide-list',el=>el.innerText),/F10/);
            await capture('guide');
            await page.click('#edit-keys');
            await page.select('#key-action','Alt+Y');
            await page.focus('#key-choice');
            for (const reserved of ['F1','F2','F10']) {
                await key(reserved);
                assert.ok(await page.$eval('#key-save',b=>b.disabled),reserved);
            }
            await alt('j');
            assert.equal(await page.$eval('#key-save',b=>b.disabled),false);
            await page.click('#key-save');
            assert.match(await page.$eval('#key-message',el=>el.innerText),/saved/);
            await capture('saved');
            await page.click('#key-reset');
            assert.match(await page.$eval('#key-message',el=>el.innerText),/restored/);
            await alt('j');
            await page.click('#key-save');
            await key('Escape');
            await page.reload();
            await page.waitForSelector('.search input');
            await page.keyboard.type('cro');
            await key('F1');
            assert.ok(!await page.evaluate(()=>[...document.querySelectorAll('.sale-keytip')].some(t=>t.innerText==='F10')));
            await key('Escape');
            assert.ok(await page.evaluate(()=>document.activeElement.matches('.search input') && document.activeElement.value==='cro'));
            await key('Escape');
            assert.equal(await page.$eval('.search input',e=>e.value),'');
        }
        const resize = (width,height) => page.setViewport({width,height,hasTouch:true});
        if (compact) {
            if (desktop) {
                await page.waitForSelector('.modern-titlebar > button',{visible:true});
                for (const action of ['Maximise','Restore down','Minimise','Close']) {
                    const selector = '.modern-titlebar [aria-label="' + action + '"]';
                    await page.waitForSelector(selector);
                    await page.click(selector);
                }
                await page.click('.modern-titlebar > button');
                await capture('controls');
                assert.deepEqual(received,['window:minimize','window:close','shops:manage']);
            } else assert.equal(await page.$('.modern-titlebar'),null);
            await resize(390,844);
        }
        if (repeat) {
            const search = '.search input';
            for (let turn = 1; turn <= 5; turn++) {
                await page.waitForFunction(s => document.activeElement.matches(s),{},search);
                await key('F2');
                await page.keyboard.type('cro',{delay:140});
                assert.equal(await page.$eval(search,el=>el.value),'cro');
                await key('Enter');
                await total('40.00');
                await key('F9');
                await tabTo('#confirm');
                await key('Enter');
                await page.waitForFunction(() => document.querySelector('[role=status]').textContent.includes('recorded'));
                assert.equal(writes,turn);
                assert.equal(await page.$eval(search,el=>el.value),'');
                assert.equal(await page.$eval('#choose-customer',b=>b.innerText),'Walk-in');
            }
            await capture('ready');
            const posted = await db.collection('sales').find().toArray();
            assert.equal(posted.length,5);
            for (const sale of posted) {
                assert.equal(sale.extra_discount_type,'price');
                assert.equal(sale.payment_status,'Paid');
                assert.deepEqual(sale.multi_payment,{Cash:40});
                assert.equal(Number(sale.sales_total),40);
                assert.ok(!sale.customer_id);
                assert.ok(require('../../../api/src/utils/walk-in').isWalkIn(sale.customer_name));
            }
            assert.equal(await db.collection('stocklogs').countDocuments(),5);
            assert.equal((await db.collection('items').findOne({name:'Croissant'})).available_quantity,95);
            assert.deepEqual(errors,[]);
            console.log('PASS five consecutive F2 walk-in sales, five cash payments of 40, stock 100 to 95');
            return;
        }
        async function add() {
            if (touch) return page.tap('[aria-label^="Croissant "]');
            await key('F2');
            await page.keyboard.type('croiss');
            await key('Enter');
        }
        if (focusOff) {
            assert.equal(await page.evaluate(()=>document.activeElement.id),'products');
            await key('F2');
            assert.equal(await page.evaluate(()=>document.activeElement.id),'product-query');
            await page.keyboard.type('5011397027414');
            await key('Enter');
        } else if (camera) {
            await require('./camera.cjs').exercise({page,capture,alt,key,desktop});
            if (desktop) await add();
        } else await add();
        await total('40.00');
        if (focusOff) {
            assert.equal(await page.evaluate(()=>document.activeElement.id),'products');
            await capture('focus-off');
            await page.click('[aria-label="Decrease Croissant"]');
            await page.click('[aria-label^="Croissant "]');
            await total('40.00');
            assert.equal(await page.evaluate(()=>document.activeElement.id),'products');
        }
        if (compact) {
            assert.match(await page.$eval('#open-cart',b=>b.innerText),/40\.00/);
            assert.equal(await page.$eval('#receipt-status',el=>el.textContent),'');
            await capture('products');
            await page.tap('#open-cart');
            if (desktop) assert.ok(await page.$eval('.modern-titlebar > button',b=>b.disabled));
            await page.tap('#back-products');
            await page.waitForFunction(() => document.activeElement.matches('.search input'));
            await page.tap('#open-cart');
        }
        if (profile) {
            assert.equal(await page.$eval('[role=spinbutton]',el=>el.getAttribute('aria-keyshortcuts')),'Alt+J');
            await alt('j');
            assert.ok(await page.evaluate(()=>document.activeElement.matches('[role=spinbutton]')));
            await key('ArrowUp');
            await total('80.00');
            await key('ArrowDown');
            await total('40.00');
            await key('ArrowUp');
            await key('Enter');
            assert.ok(await page.evaluate(()=>document.activeElement.matches('.search input')));
        } else if (keyboard) await add();
        else await page.tap('[aria-label="Increase Croissant"]');
        await total('80.00');
        assert.equal(await page.$$eval('.lines > div', rows => rows.length),1);
        if (touch) await page.tap('#choose-customer');
        else {
            await page.keyboard.down('Alt');
            await key('c');
            await page.keyboard.up('Alt');
        }
        await page.keyboard.type('Test');
        await page.waitForSelector('[aria-label="Test customer"]',{visible:true});
        if (touch) await page.tap('[aria-label="Test customer"]');
        else {
            await key('Tab');
            await key('Enter');
        }
        await page.waitForFunction(() => document.querySelector('#choose-customer').textContent === 'Test customer');
        if (touch) await page.tap('.discount input');
        else await tabTo('.discount input');
        if (capped) {
            await page.keyboard.type('13%');
            await page.waitForFunction(()=>document.querySelector('#discount-policy')?.textContent.includes('12.5%'));
            await capture('above-limit');
            await key('F9');
            await page.waitForSelector('#discount-approval[open]');
            assert.equal(await page.$eval('#cash',d=>d.open),false);
            assert.equal(writes,0);
            await key('Escape');
            await tabTo('.discount input');
            await page.keyboard.down('Control');
            await key('a');
            await page.keyboard.up('Control');
            await key('Backspace');
            await total('80.00');
        }
        await page.keyboard.type('10');
        await total('70.00');
        if (capped) {
            await tabTo('#discount-note');
            await page.keyboard.type('  Damaged box  ');
            assert.equal(await page.$eval('#review',b=>b.disabled),false);
        }
        if (!fixed) {
            if (touch) await page.tap('[aria-label="Percentage discount"]');
            else await page.keyboard.type('%');
            await total('72.00');
        }
        if (approval) {
            const start = () => touch ? page.tap('#review') : key('F9');
            const input = '#discount-approval input';
            await start();
            await page.waitForSelector('#discount-approval[open]');
            await capture('approval');
            await key('Escape');
            assert.equal(writes,0);
            await start();
            await page.waitForSelector('#discount-approval[open]');
            await page.type(input,fixture.managerPin);
            await key('Enter');
            await page.waitForFunction(()=>document.querySelector('#discount-approval [role=alert]').textContent.includes('declined'));
            assert.equal(await page.$eval(input,el=>el.value===''),true);
            assert.equal(await page.evaluate(()=>document.activeElement.matches('#discount-approval input')),true);
            await capture('declined');
            assert.equal(writes,0);
            if (cardApproval) await page.select('#discount-approval select','card');
            await page.type(input,cardApproval ? fixture.managerCard : fixture.managerPin);
            if (touch) await page.tap('#discount-approval .primary');
            else await key('Enter');
            await page.waitForFunction(()=>document.querySelector('#discount-policy').textContent.includes('approved'));
            assert.equal(await page.$eval(input,el=>el.value===''),true);
            const events = await db.collection('audit_log').find({event:'manager_approval'}).toArray();
            assert.equal(events.length,1);
            assert.equal(events[0].details.action,'discount_apply');
            assert.notEqual(String(events[0].actor_user_id),String(events[0].approved_by_user_id));
            assert.equal(String(events[0].branch_id),String(fixture.branch));
            console.log('PASS one manager approval for discount_apply, matching branch');
            assert.equal(writes,0);
        }
        assert.equal(await page.$eval('#classic', b => b.disabled), true);
        await capture('cart');
        if (compact) {
            const canLeave = () => page.evaluate(() => window.dispatchEvent(new Event('beforeunload',{cancelable:true})));
            assert.equal(await canLeave(),false,'Draft must block accidental window close');
            for (const [width,height] of [[320,640],[768,1024],[1366,768],[390,844]]) {
                await resize(width,height);
                if (width<=760 && await page.$eval('#open-cart',b=>!!b.offsetWidth)) await page.tap('#open-cart');
                await page.waitForSelector('#review',{visible:true});
                if (desktop) assert.ok(await page.evaluate(() => {
                    const shop = document.querySelector('.modern-titlebar > button');
                    const controls = document.querySelector('.posnic-window-controls');
                    return shop.scrollWidth <= shop.clientWidth &&
                        shop.getBoundingClientRect().right <= controls.getBoundingClientRect().left;
                }),'window controls '+width);
                assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
                    ['aside','.discount','.lines','.total','#review'].every(s=>{
                        const el=document.querySelector(s);
                        return el.scrollWidth<=el.clientWidth+1;
                    })),true,'cart width '+width);
                if (width===320) {
                    const checkTotal=async selector=>{
                        const metrics=await page.evaluate(async selector=>{
                            const el=document.querySelector(selector);
                            el.focus();
                            await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
                            const visible=node=>{
                                const r=node.getBoundingClientRect();
                                return r.top>=0 && r.bottom<=innerHeight &&
                                    node.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
                            };
                            return [document.activeElement===el,visible(el),visible(document.querySelector('output'))];
                        },selector);
                        assert.deepEqual(metrics,[true,true,true],'Focused control and total at 320px '+selector);
                    };
                    await checkTotal('#back-products');
                    await capture('cart-top');
                    await checkTotal('.discount input');
                    await capture('cart-discount');
                    await checkTotal('#review');
                    await capture('cart-review');
                    await checkTotal('#back-products');
                }
                await capture('cart-'+width);
            }
            await page.evaluate(() => { document.documentElement.dir='rtl'; });
            await capture('rtl');
            assert.equal(await page.evaluate(() => document.querySelector('.total').scrollWidth <=
                document.querySelector('aside').clientWidth),true);
            await page.evaluate(() => { document.documentElement.dir='ltr'; });
            await key('F2');
            await page.waitForFunction(() => document.activeElement.matches('.search input'));
            await key('F9');
            await page.waitForSelector('#cash[open]');
            await key('Escape');
            await page.waitForSelector('#cash:not([open])');
        }
        if (profile) {
            await key('F1');
            assert.equal(await page.$eval('#hold-sale',el=>el.getAttribute('aria-keyshortcuts')),'F4');
            assert.deepEqual(await page.$$eval('.sale-keytip',els=>els.map(e=>e.textContent)),['F2','Alt+C','Alt+J','Alt+5','F4','F10']);
            const positions=await page.evaluate(()=>{
                const box=selector=>document.querySelector(selector).getBoundingClientRect();
                const lines=box('.lines'), quantity=box('.lines [role=spinbutton]');
                return {fullyVisible:quantity.top>=lines.top && quantity.bottom<=lines.bottom &&
                    quantity.top>=0 && quantity.bottom<=innerHeight && box('#review').bottom<=innerHeight,
                    quantityBottom:quantity.bottom,linesBottom:lines.bottom,reviewBottom:box('#review').bottom};
            });
            console.log('Profile cart bounds',positions);
            assert.ok(positions.fullyVisible,'Quantity and Review stay visible together');
            await capture('tips');
            await key('Escape');
            await key('F9');
            assert.equal(await page.$eval('#cash', dialog => dialog.open),false);
        }
        const review = () => touch ? page.tap('#review') : key(profile ? 'F10' : 'F9');
        const checkNotes=!!process.env.CHECK_CART_NOTES;
        const saleText='Gate <B> & lobby\nவாசல் ٣', paymentText='Counter 4 & desk A';
        const use=async selector=>{
            if(touch)return page.tap(selector);
            await tabTo(selector);
            await key('Enter');
        };
        async function editNote(selector,value,action){
            await use(selector);
            await page.waitForSelector('#note-editor[open]');
            assert.equal(await page.evaluate(()=>document.activeElement.matches('#note-editor textarea')),true);
            if(value)await page.keyboard.sendCharacter(value);
            if(action==='cancel'){
                await key('F1');
                await page.waitForSelector('#note-editor .sale-keytip');
                await key('Escape');
                await key('Escape');
            }else await use(action);
            await page.waitForSelector('#note-editor:not([open])');
        }
        if(checkNotes){
            await editNote('#sale-note','Discard','cancel');
            await editNote('#sale-note','Temporary','#apply-note');
            await editNote('#sale-note','','#remove-note');
            await editNote('#sale-note','  '+saleText+'  ','#apply-note');
            await capture('noted');
        }
        await review();
        if(checkNotes){
            await editNote('#payment-note',paymentText,'#apply-note');
            assert.equal(writes,0);
            await capture('payment-notes');
        }
        if (profile) {
            await key('F1');
            assert.deepEqual(await page.$$eval('.sale-keytip',els=>els.map(e=>e.textContent)),['Esc']);
            await capture('cash-tips');
            await key('Escape');
            assert.ok(await page.$('#cash[open]'));
        }
        if (touch) await page.tap('#cancel');
        else await key('Escape');
        await page.waitForSelector('#cash:not([open])');
        assert.equal(await db.collection('sales').countDocuments(),0);
        if(checkNotes){
            for(const [button,panel] of [['#save-quotation','#cart-quotation'],['#save-invoice','#cart-invoice'],['#hold-sale','#park-cart']]){
                if(!await page.$(button+':enabled')){
                    assert.notEqual(process.env.CHECK_CART_NOTES,'documents',button);
                    continue;
                }
                await use(button);
                await page.waitForSelector(panel+'[open]');
                assert.match(await page.$eval(panel,el=>el.innerText),/Payment note/);
                assert.equal(await page.$eval(panel+' .primary',el=>el.hidden),true);
                await key('Escape');
                await page.waitForSelector(panel+':not([open])');
                console.log('PASS protected notes before',button);
            }
        }
        await review();
        await page.waitForSelector('#confirm',{visible:true});
        if(checkNotes){
            assert.deepEqual(await page.$$eval('#cash-notes div',els=>els.map(el=>el.textContent)),[saleText,paymentText]);
            assert.equal(await page.$('#cash-notes :is(b,a)'),null);
        }
        const breakdown = await page.$$eval('#cash dd', cells => cells.map(cell => cell.textContent));
        assert.deepEqual(breakdown,fixed ? ['₹80.00','-₹10.00','₹70.00'] : ['₹80.00','-₹8.00','₹72.00']);
        if (capped) assert.equal(await page.$eval('#cash-reason',el=>el.textContent),'Discount note · Damaged box');
        await capture('cash');
        if(!desktop && modes[0]==='--touch')await page.evaluate(()=>{
            window.testAutoDialogs=[];
            document.addEventListener('load',event=>{
                const frame=event.target;
                if(!frame.matches?.('iframe[data-t-title="lang_receipt_print"]'))return;
                frame.contentWindow.print=()=>{
                    window.testAutoDialogs.push(frame.contentDocument.body.innerText);
                    frame.contentWindow.dispatchEvent(new Event('afterprint'));
                };
            },true);
        });
        if (keyboard) {
            await tabTo('#confirm');
            await key('Enter');
        } else if (touch) await page.tap('#confirm');
        else await page.click('#confirm',{count:2});
        if (profile) {
            await Promise.race([fixture.paymentStarted, new Promise((_, reject) =>
                setTimeout(() => reject(Error('Payment did not start')), 8000))]);
            await key('Escape');
            assert.equal(await page.$eval('#cash', dialog => dialog.open),true);
            for (const id of ['#confirm','#cancel','#classic'])
                assert.equal(await page.$eval(id, button => button.disabled),true);
            await capture('pending');
            fixture.resume();
        }
        if(cashRefusal){
            await page.waitForFunction(()=>document.querySelector('#confirm').textContent==='Retry same sale');
            assert.ok(await page.$eval('#cancel',el=>el.disabled));
            await key('Escape');
            assert.ok(await page.$eval('#cash',el=>el.open));
            await capture('unknown');
            await key('Enter');
            await page.waitForFunction(()=>document.querySelector('#cash [role=alert]').textContent.includes('Sale declined') ||
                document.querySelector('[role=status]').textContent.includes('Sale declined'),{timeout:5000});
            assert.deepEqual(cashAttempts[1],cashAttempts[0]);
            assert.ok(cashAttempts[0].idempotencyKey);
            assert.equal(await db.collection('sales').countDocuments(),0);
            assert.equal(await db.collection('stocklogs').countDocuments(),0);
            await capture('declined');
            assert.ok(await page.$eval('#cancel',el=>!el.disabled));
            assert.equal(await page.evaluate(()=>document.activeElement.id),'cancel');
            await key('Enter');
            await page.waitForSelector('#cash:not([open])');
            assert.equal(cashAttempts.length,2);
            await review();
            await tabTo('#confirm');
            await key('Enter');
        }
        if (loseReply) {
            await page.waitForFunction(() => document.querySelector('#confirm').textContent === 'Retry same sale');
            if(checkNotes)assert.ok(await page.$eval('#payment-note',el=>el.disabled));
            assert.equal(await db.collection('sales').countDocuments(),1);
            await key('Escape');
            assert.equal(await page.$eval('#cash', dialog => dialog.open),true);
            await capture('interrupted');
            if (recovery) {
                await page.reload();
                await page.waitForSelector('#desktop-pending-orders',{visible:true});
                await page.click('#desktop-pending-orders');
                await page.waitForSelector('#desktop-order-recovery section button',{visible:true});
                await capture('recovery');
                await page.click('#desktop-order-recovery section button');
                await page.waitForFunction(() => !PosnicPro.sales.submissionJournal().pending().length);
            } else await key('Enter');
        }
        if (!recovery) {
            await page.waitForFunction(() => document.querySelector('[role=status]').textContent.includes('recorded'));
            const recorded=await db.collection('sales').findOne({});
            if(checkNotes){
                // Existing API sanitization normalizes tag names, while preview and print render plain text.
                assert.equal(recorded.sales_description,saleText.replace('<B>','<b>'));
                assert.equal(recorded.payment_description,paymentText);
                assert.ok(await page.$eval('#cash-notes',el=>el.hidden && !el.textContent));
                assert.ok(await page.$eval('#sale-note',el=>el.hidden && !el.classList.contains('has-note')));
                console.log('PASS distinct plain text notes, Back, cancellation, remove and reset');
            }
            await verifyReceipt?.(recorded);
            const confirmation=await page.$eval(compact?'#receipt-status':'#sale-cart > [role=status]',el=>{
                const box=el.getBoundingClientRect();
                const number=el.querySelector('.receipt-number');
                const range=document.createRange();
                range.selectNodeContents(number);
                return {text:el.innerText,intact:range.getClientRects().length===1 && getComputedStyle(number).direction==='ltr',
                    visible:box.width>0 && box.top>=0 && box.bottom<=innerHeight && el.scrollWidth<=el.clientWidth};
            });
            assert.ok(confirmation.visible && confirmation.intact,JSON.stringify(confirmation));
            assert.ok(recorded.sales_id && confirmation.text.includes('#'+recorded.sales_id),confirmation.text);
            assert.ok(confirmation.text.includes(Number(recorded.sales_total).toFixed(2)),confirmation.text);
            console.log('PASS visible receipt number and total match saved sale');
            if(modes[0]==='--touch'){
                await page.waitForSelector('#receipt-status button[aria-haspopup=dialog]:not(.return-items):enabled');
                if(desktop){
                    const jobs=await page.evaluate(()=>electronAPI.preferences.get('test-print-jobs'));
                    assert.deepEqual(jobs.map(job=>job.options.printerName),['Counter']);
                    assert.ok(jobs[0].content);
                    assert.ok(await page.$eval('.receipt-warning',el=>!el.hidden));
                    await capture('auto-failed');
                    assert.ok(await page.$eval('#review',el=>el.getBoundingClientRect().bottom<=innerHeight));
                    await page.click('.receipt-warning button');
                } else {
                    const dialogs=await page.evaluate(()=>window.testAutoDialogs);
                    assert.equal(dialogs.length,1);
                    assert.ok(dialogs[0].includes(recorded.sales_id));
                }
                console.log('PASS opted-in single automatic print attempt after confirmed sale');
            }
            if(desktop && modes[0]==='--retry'){
                assert.ok(await page.$eval('.receipt-warning',el=>!el.hidden));
                assert.deepEqual(await page.evaluate(()=>electronAPI.preferences.get('test-print-jobs')),[]);
                await capture('auto-interrupted');
                await page.click('.receipt-warning button');
                console.log('PASS duplicate reply did not reprint automatically');
            }
            await capture('ready');
            if (capped) {
                assert.equal(await page.$('#saved-receipt'),null);
                assert.equal(previewRequests,0);
                const code=await page.evaluate(id=>new Promise(resolve=>PosnicPro.get({
                    url:'sales/modern/receipt/'+id,quietStatuses:[403]
                },()=>resolve(200),xhr=>resolve(xhr.status))),String(recorded._id));
                assert.equal(code,403);
                assert.equal(await page.$('#find-receipt'),null);
                const byNumber=await page.evaluate(number=>new Promise(resolve=>PosnicPro.post({
                    url:'sales/modern/receipt-lookup',data:JSON.stringify({number}),quietStatuses:[403]
                },()=>resolve(200),xhr=>resolve(xhr.status))),recorded.sales_id);
                assert.equal(byNumber,403);
                assert.equal(await page.$('#browse-receipts'),null);
                const history=await page.evaluate(()=>new Promise(resolve=>PosnicPro.get({
                    url:'sales',data:{receipt_picker:'true',branch:PosnicPro.local.get('branch_id_set')},quietStatuses:[403]
                },()=>resolve(200),xhr=>resolve(xhr.status))));
                assert.equal(history,403);
                console.log('PASS restricted cashier cannot browse receipts');
                console.log('PASS restricted cashier has no preview control and receipt requests by ID and number refused');
            }
            if (practice || ['--keyboard','--compact','--retry'].includes(modes[0])) {
                const trigger=compact?'#receipt-status button':'#sale-cart > [role=status] button';
                await page.click(trigger);
                if(modes[0]==='--retry'){
                    await page.waitForSelector('#saved-receipt .retry',{visible:true});
                    assert.equal(await page.$('#saved-receipt iframe'),null);
                    await capture('receipt-retry');
                    await page.click('#saved-receipt .retry');
                }
                await page.waitForSelector('#saved-receipt iframe',{timeout:6000});
                if(checkSharing)await checkSharing({page,capture,recorded});
                for(const size of ['58','80','a4']) {
                    await page.select('#saved-receipt select',size);
                    const frame=await (await page.$('#saved-receipt iframe')).contentFrame();
                    await frame.waitForSelector('[data-receipt-design="'+size+'"]',{timeout:4000});
                    const text=await frame.evaluate(()=>document.body.innerText);
                    assert.ok(text.includes(recorded.sales_id),text);
                    assert.match(text,/Croissant/i);
                    assert.match(text,/72[.]00/);
                    const bounds=await page.$eval('#saved-receipt section',el=>[el.scrollWidth,el.clientWidth]);
                    assert.ok(bounds[0]<=bounds[1]+1,JSON.stringify({size,bounds}));
                    await capture('receipt-'+size);
                }
                assert.equal(previewRequests,modes[0]==='--retry'?2:1);
                await page.select('#receipt-zoom','1');
                if(compact) {
                    assert.ok(await page.$eval('#saved-receipt section',el=>el.scrollWidth>el.clientWidth));
                    await capture('receipt-actual');
                    await page.select('#receipt-zoom','fit');
                }
                await require('./receipt-output.cjs')({page,desktop,compact,capture,recorded});
                if(!desktop && modes[0]==='--keyboard'){
                    await page.click('#saved-receipt .receipt-output button');
                    await page.waitForSelector('#saved-receipt .retry',{visible:true});
                    assert.equal(await page.$('#saved-receipt iframe'),null);
                    assert.equal(await page.evaluate(()=>window.testReceiptDialogs.length),1);
                    await capture('output-refused');
                    console.log('PASS simulated permission refusal clears the document and sends no other copy');
                }
                await key('Escape');
                await page.waitForSelector('#saved-receipt:not([open])');
                assert.ok(await page.$eval(trigger,el=>document.activeElement===el));
                assert.deepEqual(await db.collection('sales').findOne({_id:recorded._id}),recorded);
                await page.focus('.search input');
                console.log('PASS receipt preview 58/80/A4, persisted total, focus return and unchanged sale');
            }
            if(desktop && ['--retry','--keyboard','--touch','--discount-cap','--compact'].includes(modes[0])){
                const id=String(recorded._id);
                const log=await page.evaluate(()=>electronAPI.preferences.get('test-drawer-events'));
                assert.deepEqual(log,compact?['manual','pulse',id]:[id,'pulse']);
                if(modes[0]==='--retry'){
                    assert.ok(await page.$eval('.drawer-warning',el=>!el.hidden));
                    await capture('drawer-error');
                    assert.ok(await page.$eval('#review',el=>el.getBoundingClientRect().bottom<=innerHeight));
                    console.log('PASS payment action stays visible under drawer warning');
                    assert.equal(await page.evaluate(async id=>(await electronAPI.cashDrawer.afterSale(id)).skipped,id),true);
                    assert.deepEqual(await page.evaluate(()=>electronAPI.preferences.get('test-drawer-events')),[id,'pulse',id]);
                    await page.click('.drawer-warning button');
                }
                console.log('PASS drawer claims and simulated pulses',JSON.stringify(log));
            }
            if (process.env.POSNIC_TEST_RETURN && process.env.POSNIC_TEST_RETURN!=='classic') {
                await require('./refund.cjs')({page,db,recorded,capture,compact,fixture,key,restart,
                    mode:process.env.POSNIC_TEST_RETURN});
                assert.deepEqual(errors,[]);
                return;
            }
            if (compact) {
                await page.waitForFunction(() => document.activeElement.matches('.search input'));
                assert.match(await page.$eval('#receipt-status',el=>el.innerText),/72\.00/);
                assert.match(await page.$eval('#open-cart b',el=>el.innerText),/0\.00/);
                assert.equal(await page.evaluate(() => window.dispatchEvent(new Event('beforeunload',{cancelable:true}))),true);
                await resize(1024,768);
            }
            await page.click('#classic');
        }
        assert.equal(writes,cashRefusal ? 3 : loseReply ? 2 : 1);
        if(cashRefusal){
            assert.ok(cashAttempts[2].idempotencyKey);
            assert.notEqual(cashAttempts[2].idempotencyKey,cashAttempts[0].idempotencyKey);
            console.log('PASS mismatched refusal locked, exact repeat, matched refusal released, fresh review and new ID');
        }
        await page.waitForSelector('#sales_new_item_name',{visible:true});
        if (profile) {
            const keys = await page.evaluate(()=>PosnicPro.tillBindings());
            assert.equal(keys.F9,'F10');
            assert.equal(keys['Alt+Y'],'Alt+J');
        }
        if (focusOff) assert.equal(await page.evaluate(async()=>(await db.saleAutoFocus.get('1')).addSale),false);
        await capture('classic');
        const sales = await db.collection('sales').find().toArray();
        assert.equal(sales.length,1);
        const [sale] = sales;
        assert.equal(String(sale.customer_id),String(fixture.customer));
        assert.equal(String(sale.branch_id),String(fixture.branch));
        assert.equal(sale.payment_status,'Paid');
        if (capped) {
            assert.equal(sale.discount_description,'Damaged box');
            assert.equal(Number(sale.sales_sub_total),80);
        }
        if (approval || capped) {
            assert.equal(Object.hasOwn(sale,'approval_token'),false);
            assert.equal(await db.collection('audit_log').countDocuments({event:'discount_applied'}),1);
            console.log('PASS one discount audit event');
        }
        const due = fixed ? 70 : 72;
        assert.equal(sale.extra_discount_type,fixed ? 'price' : 'percent');
        assert.equal(Number(sale.sales_total),due);
        assert.deepEqual(sale.multi_payment,{Cash:due});
        const logs = await db.collection('stocklogs').find().toArray();
        assert.equal(logs.length,1);
        assert.equal(logs[0].item_name,'Croissant');
        assert.equal(Number(logs[0].closing_balance),98);
        assert.equal((await db.collection('items').findOne({name:'Croissant'})).available_quantity,98);
        assert.deepEqual(errors,[]);
        if(process.env.POSNIC_TEST_RETURN)
            await require('./return.cjs')({page,db,sale,capture,compact,resize,mode:process.env.POSNIC_TEST_RETURN});
        console.log('PASS signed-in cash checkout, POST attempts',writes,'one sale, customer, paid',due,'one stock movement to 98 and Classic return');
    } catch (error) {
        const page = (await browser?.pages())?.at(-1);
        if (page && scan && process.env.PROOF)
            await page.screenshot({path:path.join(process.env.PROOF,client+'-app-failure.png')}).catch(()=>{});
        if (page) console.error(await page.evaluate(() => [location.pathname, document.body.innerText.slice(0,250)]).catch(() => 'Page closed'));
        throw error;
    } finally {
        await browser?.close();
        await fixture.close();
    }
}
run().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
