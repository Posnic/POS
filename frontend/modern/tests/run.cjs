// Run in a fresh Node process from the repository root.
const assert = require('node:assert/strict');
const path = require('node:path');
const puppeteer = require('../../../api/node_modules/puppeteer');
const express = require('../../../api/node_modules/express');
const desktop = process.argv.includes('--electron');
const quantity = process.argv.includes('--quantity');
const resume = process.argv.includes('--resume');
const clearList = process.argv.includes('--clear-list');
const hold = clearList || resume || process.argv.includes('--hold');
const debt = process.argv.includes('--debt');
const split = process.argv.includes('--split');
const wallet = split || debt || process.argv.includes('--wallet');
const points = process.argv.includes('--points');
const tips = process.argv.includes('--tips');
const zeroDue = process.argv.includes('--zero-due');
const coupon = process.argv.includes('--coupon');
const charges = coupon || process.argv.includes('--charges');
const line = process.argv.includes('--line');
const discount = process.argv.includes('--discount');
const customer = process.argv.includes('--customer');
const client = desktop ? 'electron' : 'chrome';

async function test(shop, origin) {
    const browser = await puppeteer.launch(desktop ? {
        executablePath: require('electron'), headless: false, ignoreDefaultArgs: true,
        args: [path.join(__dirname, 'window.cjs'), '--remote-debugging-port=0'],
        waitForInitialPage: false
    } : { headless: true });
    try {
        console.log(client, await browser.version());
        const target = await browser.waitForTarget(t => t.type() === 'page');
        const page = await target.page();
        // The offscreen Electron test host has no OS-level active window.
        if (desktop) await page.emulateFocusedPage(true);
        page.setDefaultTimeout(5000);
        const errors = [];
        page.on('pageerror', e => { errors.push(e.message); console.error(e.message); });
        await page.exposeFunction('preview', shop.preview);
        await page.exposeFunction('pay', shop.pay);
        await page.setViewport({ width: 1024, height: 768, hasTouch: true });
        await page.evaluateOnNewDocument(require('./camera.cjs').install);
        await page.goto(origin);
        await page.evaluate(async (catalog, customers, askQuantity, customer, discount, line, charges, coupon, tips, points, wallet, hold, split) => {
            const { mountSale } = await import('/modern/new-sale.mjs');
            for (const [index,variant] of ['Blue / Small','Blue / Large','Green / Large'].entries())
                catalog.push({...catalog[0],id:'shirt'+index,name:'Shirt / '+variant,parent:'Shirt',family:'shirt',
                    variant,axis:'Colour / Size',price:75+index*10,available:index===1 ? 0 : 5});
            window.dispose = mountSale(document.querySelector('main'), {
                ...(hold ? {registerName:'Bakery till · Long register name for the morning shift'} : {}),
                shop: hold?'Test Bakery · Central Station and Concourse West':'Test Bakery', locale: 'en-IN', currency: 'INR', catalog, customers, askQuantity, quickEdit:line, chargesEnabled:charges, couponsEnabled:coupon, tipsEnabled:tips,
                ...(customer ? {
                    customerFields:['phone','date_of_birth:required','email','address','city'],
                    findCustomers:async()=>customers,
                    createCustomer:async()=>{throw Error('Unexpected creation in theme test');}
                } : {}),
                lookup:async code=>{
                    if (code==='0000001') {
                        await new Promise(resolve=>{ window.releaseScan = resolve; });
                        return [catalog[0]];
                    }
                    if (code==='0000004') return [{...catalog.find(item=>item.weighed),available:.5}];
                    if (code==='0000003') return [{...catalog[0],id:'unit',baseUnit:'piece',available:13,
                        units:[{unit:'Pack of six',factor:6,price:215},{unit:'Large wholesale case',factor:24}]}];
                    if (code==='0000002') return [catalog[0]];
                    if (code==='0000000') throw Error('Lookup unavailable');
                    return [catalog[0],{...catalog[0],id:'empty',name:'Sold out',available:0},
                        {...catalog[0],id:'long',name:'Long product name for a shared barcode',
                            sku:'ROLL-123',available:6,fields:['sku']}];
                },
                preview: async draft=>{
                    if (coupon && customer && draft.coupon_code==='MEMBER') {
                        throw Object.assign(Error('This customer has reached the coupon limit.'),{
                            status:422,response:{couponIssue:'customer'}
                        });
                    }
                    const result = await preview(draft);
                    if(split)result.manualMethods=['Card','Gift voucher from another store'];
                    if (wallet && draft.customer_id) Object.assign(result,{customerCredit:true,wallet:{available:15,amount:15,remaining:57}});
                    if (points && draft.customer_id) result.loyalty={balance:20};
                    if (charges && draft.charges) {
                        result.chargeOptions={rate:12.5,taxName:'Sales tax'};
                        result.charges=draft.charges;
                    }
                    if (discount && draft.extra_discount === 11)
                        result.discountPolicy = {cap:10,needsApproval:true};
                    return result;
                },
                authorizeDiscount:async()=>{throw Error('Unexpected approval in theme check');},
                ...(hold?{hold:async()=>{throw Error('Unexpected hold submit');},parked:async()=>[{sales_document_id:'sample',customer_name:'Walk-in',total_amount:40}],
                    reviewClear:async()=>({count:1250,shop:'Bakery · Central Station East Concourse',revision:'preview'}),
                    clearParked:async()=>{throw Error('Unexpected list change');},
                    reviewHold:async id=>({id,number:'S-77',customer:'Walk-in',total:40,eligible:true,canCancel:true,
                        items:[{item_name:'Croissant · Butter and almonds',item_quantity:1,total_amount:40}]}),
                    cancelHold:async()=>{throw Error('Unexpected cancellation');},
                    resumeRegister:async()=>{throw Error('Unexpected transfer');},
                    settleHold:async()=>{throw Object.assign(Error('Shift moved'),{
                        response:{data:{code:'register_unavailable',submission_outcome:'not_saved'}}
                    });}}:{}),
                pay, bindings: window.createTillKeys(['F4','F2','Alt+B','Alt+C','F3','Alt+5','Alt+7','Alt+Y','F9'],{get: key=>key}),
                classic: () => window.dispose()
            });
        }, shop.catalog, shop.customers, quantity, customer, discount, line, charges, coupon, tips, points, wallet, hold, split);
        const key = k => page.keyboard.press(k);
        const waitTotal = n => page.waitForFunction(n => document.querySelector('output').textContent.endsWith(n), {}, n);
        const themes = await page.evaluate(() => Object.keys(PosnicPro.themeManager.presets));
        console.log('presets', themes);
        async function checkHold(){
            const dialogId=clearList?'#parked-list':resume?'#resume-hold':'#park-cart';
            if(resume||clearList){
                await page.click('#parked');
                await page.waitForSelector('#parked-list div button');
                if(!clearList)await page.click('#parked-list div button');
            }else await key('F4');
            await page.waitForSelector(dialogId+'[open]');
            for(const preset of [...themes,'custom']){
                await page.evaluate(preset=>{
                    document.documentElement.dir=preset==='custom'?'rtl':'ltr';
                    PosnicPro.themeManager.applyTheme({preset,overrides:preset==='custom'
                        ? {primaryColor:'#006455',bodyBg:'#edf5f1',fontSize:17}:{}});
                },preset);
                for(const width of [320,1024]){
                    await page.setViewport({width,height:768,hasTouch:true});
                    assert.ok(await page.evaluate(()=>{
                        const header=document.querySelector('.modern-sale header');
                        return header.scrollWidth<=header.clientWidth+1 &&
                            header.querySelector('strong').clientWidth>0;
                    }),preset+' register header '+width);
                    if(clearList){
                        await page.tap('#clear-parked');
                        await page.waitForSelector('#hide-parked:enabled',{visible:true});
                        for(const selector of ['#clear-title','#clear-scope','#clear-effect','#keep-parked','#hide-parked'])
                            assert.ok(await contrast(selector)>=4.5,preset+' '+selector);
                        assert.ok(await page.evaluate(()=>{
                            const panel=document.querySelector('#clear-parked-confirm');
                            return document.activeElement.id==='keep-parked' && panel.scrollWidth<=panel.clientWidth+1 &&
                                getComputedStyle(panel.querySelector('#clear-title')).direction==='ltr' &&
                                panel.querySelector('#clear-scope bdi').textContent.includes('Central Station') &&
                                panel.getBoundingClientRect().right<=innerWidth &&
                                [...panel.querySelectorAll('button')].every(el=>el.offsetHeight>=44&&el.scrollWidth<=el.clientWidth+1);
                        }),preset+' clear '+width);
                        if(process.env.PROOF && ['default','dark','custom'].includes(preset))
                            await page.screenshot({path:path.join(process.env.PROOF,client+'-clear-'+preset+'-'+width+'.png')});
                        await key('F1');
                        await page.waitForSelector('#clear-parked-confirm .sale-keytip');
                        await key('Escape');
                        assert.ok(await page.$eval('#clear-parked-confirm',el=>el.open));
                        await key('Escape');
                        await page.waitForFunction(()=>document.activeElement.id==='clear-parked');
                        continue;
                    }
                    for(const selector of resume?['#collect-held','#adjust-held','#resume-help','#leave-hold','#resume-hold dd','#resume-hold li']:['#park-confirm','#hold-help','#stay','#park-cart dd'])
                        assert.ok(await contrast(selector)>=4.5,preset+' '+selector);
                    assert.ok(await page.evaluate(({dialogId,resume})=>{
                        const dialog=document.querySelector(dialogId);
                        return dialog.scrollWidth<=dialog.clientWidth+1 && document.activeElement.id===(resume?'leave-hold':'park-confirm')
                            && dialog.getBoundingClientRect().right<=innerWidth &&
                            [...dialog.querySelectorAll('button')].filter(el=>!el.closest('[hidden]')).every(el=>el.offsetHeight>=44 && el.scrollWidth<=el.clientWidth+1);
                    },{dialogId,resume}),preset+' '+width);
                    if(process.env.PROOF && ['default','dark','custom'].includes(preset))
                        await page.screenshot({path:path.join(process.env.PROOF,client+(resume?'-resume-':'-hold-')+preset+'-'+width+'.png')});
                    if(resume){
                        await page.tap('#cancel-parked');
                        assert.equal(await page.evaluate(()=>document.activeElement.id),'keep-parked-sale');
                        for(const selector of ['#keep-parked-sale','#release-parked','#resume-help'])
                            assert.ok(await contrast(selector)>=4.5,preset+' '+selector);
                        assert.ok(await page.$eval('#resume-hold',el=>el.scrollWidth<=el.clientWidth+1 &&
                            [...el.querySelectorAll('#cancel-parked-actions button')].every(b=>b.offsetHeight>=44 && b.scrollWidth<=b.clientWidth+1)));
                        if(process.env.PROOF && ['default','dark','custom'].includes(preset))
                            await page.screenshot({path:path.join(process.env.PROOF,client+'-cancel-'+preset+'-'+width+'.png')});
                        await key('Escape');
                        await page.waitForFunction(()=>document.activeElement.id==='cancel-parked');
                        await page.tap('#adjust-held');
                        await page.waitForSelector('#held-quantities input',{visible:true});
                        await key('F1');
                        await page.waitForSelector('#resume-hold .sale-keytip');
                        await key('Escape');
                        assert.ok(await page.$eval('#held-quantities',el=>!el.hidden));
                        await page.keyboard.type('0');
                        await key('Enter');
                        await page.waitForSelector('#held-quantities [aria-invalid=true]');
                        for(const selector of ['#held-quantities label','#held-quantities input','#held-quantities .primary','#resume-hold [role=alert]'])
                            assert.ok(await contrast(selector)>=4.5,preset+' '+selector);
                        assert.ok(await page.evaluate(()=>{
                            const panel=document.querySelector('#resume-hold');
                            return document.activeElement.matches('#held-quantities input') &&
                                panel.scrollWidth<=panel.clientWidth+1 &&
                                [...panel.querySelectorAll('form button,form input')].every(el=>el.offsetHeight>=44 && el.scrollWidth<=el.clientWidth+1);
                        }),preset+' editor '+width);
                        if(process.env.PROOF && ['default','dark','custom'].includes(preset))
                            await page.screenshot({path:path.join(process.env.PROOF,client+'-adjust-'+preset+'-'+width+'.png')});
                        await key('Escape');
                        await page.waitForFunction(()=>document.activeElement.id==='adjust-held');
                        await page.focus('#leave-hold');
                    }
                }
            }
            if(resume){
                await page.click('#collect-held');
                await page.waitForSelector('#held-alert button',{visible:true});
                for(const preset of [...themes,'custom']){
                    await page.evaluate(preset=>{
                        document.documentElement.dir=preset==='custom'?'rtl':'ltr';
                        PosnicPro.themeManager.applyTheme({preset,overrides:preset==='custom'
                            ? {primaryColor:'#006455',bodyBg:'#edf5f1',fontSize:17}:{}});
                    },preset);
                    for(const width of [320,1024]){
                        await page.setViewport({width,height:768,hasTouch:true});
                        await page.tap('#held-alert button');
                        await page.waitForSelector('#resume-register[open]');
                        assert.ok(await page.evaluate(()=>{
                            const panel=document.querySelector('#resume-register');
                            return getComputedStyle(panel.querySelector('h2')).direction==='ltr' &&
                                document.activeElement===panel.querySelector('button') &&
                                panel.scrollWidth<=panel.clientWidth+1 &&
                                panel.getBoundingClientRect().right<=innerWidth &&
                                [...panel.querySelectorAll('button')].every(el=>el.offsetHeight>=44 && el.scrollWidth<=el.clientWidth+1);
                        }),preset+' shift '+width);
                        for(const selector of ['#shift-title','#shift-effect','#resume-register button','#resume-register .primary'])
                            assert.ok(await contrast(selector)>=4.5,preset+' '+selector);
                        if(process.env.PROOF && ['default','dark','custom'].includes(preset))
                            await page.screenshot({path:path.join(process.env.PROOF,client+'-shift-'+preset+'-'+width+'.png')});
                        await key('F1');
                        await page.waitForSelector('#resume-register .sale-keytip');
                        await key('Escape');
                        assert.ok(await page.$eval('#resume-register',el=>el.open));
                        await key('Escape');
                        await page.waitForSelector('#resume-register:not([open])');
                    }
                }
                console.log('PASS explicit shift transfer dialog',themes.length,'presets and custom RTL');
            }
            await key('Escape');
            assert.equal(await page.$eval(dialogId,el=>el.open),false);
            // The fixture intentionally leaves an unpaid cart. Close its
            // offscreen page without an interactive beforeunload prompt.
            await page.close({runBeforeUnload:false});
            console.log(clearList?'PASS clear dialog':resume?'PASS resume dialog':'PASS hold dialog',themes.length,'presets and custom RTL, 320 and 1024');
            return;
        }
        if(resume||clearList)return await checkHold();
        await key('F2');
        await page.waitForFunction(()=>document.activeElement.matches('#product-query'));
        await page.keyboard.type('0000001');
        assert.equal(await page.$eval('#product-query',e=>e.value),'0000001');
        await key('Enter');
        await page.waitForFunction(()=>!!window.releaseScan);
        await page.keyboard.type('0000002');
        await key('Enter');
        await key('F9');
        assert.equal(await page.$('#cash[open]'),null);
        assert.ok(await page.$eval('#classic',b=>b.disabled));
        assert.equal(await page.evaluate(()=>window.dispose()), false);
        await page.evaluate(()=>window.releaseScan());
        await waitTotal('80.00');
        assert.equal(await page.$eval(quantity?'.edit-quantity':'[role=spinbutton]',q=>q.textContent),'2');
        await page.click('[aria-label="Decrease Croissant"]');
        await page.click('[aria-label="Decrease Croissant"]');
        await waitTotal('0.00');
        console.log('PASS queued scans and payment guard');
        await key('F2');
        await page.keyboard.type('croiss');
        await key('Enter');
        if (quantity) {
            await page.waitForSelector('#ask-quantity[open]');
            await key('Enter');
        }
        await waitTotal('40.00');
        await page.tap('[aria-label="Increase Croissant"]');
        await waitTotal('80.00');
        await page.keyboard.down('Alt');
        await key('c');
        await page.keyboard.up('Alt');
        if (customer) {
            await page.type('#customer-picker input','Test');
            await page.waitForFunction(()=>document.querySelector('#customer-picker div button')?.textContent==='Test customer');
            await page.click('#customer-picker div button');
        } else {
            await key('ArrowDown');
            await key('Enter');
        }
        await page.type('.discount input', '10');
        await waitTotal('70.00');
        await page.keyboard.type('%');
        await waitTotal('72.00');
        assert.equal(await page.evaluate(() => window.dispose()), false);
        async function contrast(selector) {
            return require('./contrast.cjs')(page,selector);
        }
        await page.focus('#product-query');
        await page.keyboard.type('0000000');
        await key('Enter');
        await page.waitForFunction(()=>document.querySelector('#scan-notice').textContent.includes('Lookup unavailable'));
        assert.equal(await page.$eval('#review',b=>b.disabled),false);
        if(hold)return await checkHold();
        if (points || wallet) {
            const kind=split?'split':debt?'debt':wallet?'wallet':'points';
            if (wallet) {
                await page.click('#review');
                await page.click('#use-wallet');
                assert.equal(await page.$eval('#cash dd:last-child',el=>el.textContent),'₹57.00');
                if(split){
                    await page.click('#split-toggle');
                    await page.keyboard.type('5');
                    assert.equal(await page.$eval('#split-due bdi',el=>el.textContent),'₹52.00');
                    await page.focus('#use-wallet');
                }
                if(debt){
                    await page.click('#pay-later');
                    await page.keyboard.type('5');
                    assert.equal(await page.$eval('#cash dd:last-child',el=>el.textContent),'₹52.00');
                }
            } else {
                await page.click('#points');
                await page.type('#sale-points input','-1');
                await key('Enter');
                await page.waitForSelector('#sale-points [aria-invalid=true]');
            }
            for (const preset of [...themes,'custom']) {
                await page.evaluate(preset=>{
                    document.documentElement.dir=preset==='custom'?'rtl':'ltr';
                    PosnicPro.themeManager.applyTheme({preset, overrides:preset==='custom'
                        ? {primaryColor:'#006455',bodyBg:'#edf5f1',fontSize:17}:{}});
                },preset);
                for(const width of [320,1024]){
                    await page.setViewport({width,height:768,hasTouch:true});
                    if(split){
                        for(const selector of ['#split-toggle','#split-panel input','#split-note','#split-due'])
                            assert.ok(await contrast(selector)>=4.5,preset+' '+selector);
                        assert.ok(await page.$$eval('#split-panel label',els=>els.every(el=>el.scrollWidth<=el.clientWidth+1)));
                    }
                    for(const selector of debt ? ['#pay-later','#credit-cash','#credit-help','#confirm','#cash dd:last-child'] : wallet ? ['#use-wallet','#confirm','#cash dd:last-child','#cash-given','#change-result'] : ['#points-result','#sale-points input','#sale-points .primary']){
                        assert.ok(await contrast(selector)>=4.5,preset+' '+selector);
                    }
                    assert.ok(await page.evaluate(({wallet,debt})=>{
                        const dialog=document.querySelector(wallet?'#cash':'#sale-points');
                        return dialog.scrollWidth<=dialog.clientWidth+1 &&
                            dialog.getBoundingClientRect().right<=innerWidth &&
                            (wallet ? document.activeElement.id===(debt?'credit-cash':'use-wallet') :
                            document.activeElement===dialog.querySelector('input') &&
                            getComputedStyle(document.activeElement).direction==='ltr' &&
                            getComputedStyle(dialog.querySelector('#points-result')).direction==='ltr') &&
                            [...dialog.querySelectorAll('button:not([hidden]),input:not([hidden] input)')].every(el=>
                                el.offsetHeight>=44 && el.scrollWidth<=el.clientWidth+1);
                    },{wallet,debt}),preset+' '+kind+' '+width);
                    if(wallet && !debt) {
                        await page.focus('#cash-given');
                        for(const amount of ['50','100']){
                            await page.keyboard.down('Control');
                            await key('a');
                            await page.keyboard.up('Control');
                            await page.keyboard.type(amount);
                            assert.equal(await page.$eval('#confirm',el=>el.disabled),amount==='50');
                            assert.ok(await page.$eval('#change-result',el=>el.scrollWidth<=el.clientWidth+1 &&
                                getComputedStyle(el).direction==='ltr'));
                            assert.ok(await page.$eval('#cash-given',el=>getComputedStyle(el).outlineStyle!=='none'));
                            assert.ok(await contrast('#change-result')>=4.5);
                        }
                        await page.focus('#use-wallet');
                        if(split)assert.ok(await page.evaluate(()=>{
                            const due=document.querySelector('#split-due').getBoundingClientRect();
                            const body=document.querySelector('.tender-body').getBoundingClientRect();
                            const last=document.querySelector('#cash dd:last-child').getBoundingClientRect();
                            return due.top>=body.bottom && due.bottom<=innerHeight && due.height>0 && last.bottom<=body.bottom+1;
                        }),preset+' visible cash due '+width);
                        if(split)assert.ok(await page.evaluate(()=>['#cash-title','#change-result','#confirm','#cancel'].every(selector=>{
                            const box=document.querySelector(selector).getBoundingClientRect();
                            return box.top>=0 && box.bottom<=innerHeight && box.width>0;
                        })),preset+' visible actions '+width);
                    }
                    if(process.env.PROOF && ['default','dark','custom'].includes(preset))
                        await page.screenshot({path:path.join(process.env.PROOF,client+'-'+kind+'-'+preset+'-'+width+'.png')});
                }
            }
            await key('Escape');
            await page.select('#sale-cart select','');
            await page.focus('.discount input');
            await page.keyboard.down('Control');
            await key('a');
            await page.keyboard.up('Control');
            await key('Backspace');
            assert.equal(await page.$eval('.discount input',el=>el.value),'');
            assert.equal(await page.$eval('#sale-cart select',el=>el.value),'');
            await page.click('[aria-label="Decrease Croissant"]');
            await page.click('[aria-label="Decrease Croissant"]');
            await waitTotal('0.00');
            assert.equal(await page.evaluate(()=>window.dispose()),true);
            assert.deepEqual(errors,[]);
            assert.equal(await shop.db.collection('sales').countDocuments(),0);
            console.log('PASS '+kind+' dialog',themes.length,'presets and custom RTL, 320 and 1024');
            return;
        }
        for (const preset of [...themes, 'custom']) {
            await page.evaluate(preset => {
                PosnicPro.themeManager.applyTheme({preset, overrides: preset === 'custom'
                    ? {primaryColor:'#006455', bodyBg:'#edf5f1', fontSize:17} : {}});
            }, preset);
            for (const width of [320, 390, 768, 1024, 1366]) {
                await page.setViewport({width, height:768, hasTouch:true});
                if ([320,1024].includes(width)) {
                    await key('F2');
                    assert.equal(await page.$eval('#scan-camera',e=>e.hidden),desktop);
                    if (!desktop) {
                        assert.ok(await page.$eval('#barcode-mode',e=>{
                            const label=document.createRange();
                            label.selectNodeContents(e);
                            return label.getClientRects().length===1;
                        }),preset+' barcode label '+width);
                        await page.tap('#scan-camera');
                        await page.waitForFunction(()=>document.querySelector('#camera p').textContent.includes('denied'));
                        assert.ok(await page.evaluate(()=>[...document.querySelectorAll('#camera, .search > div, #camera footer')].every(e=>
                            e.scrollWidth<=e.clientWidth+1 && e.getBoundingClientRect().bottom<=innerHeight)),preset+' camera '+width);
                        if (process.env.PROOF && ['github','dark','custom'].includes(preset))
                            await page.screenshot({path:path.join(process.env.PROOF,client+'-camera-'+preset+'-'+width+'.png')});
                        await key('Escape');
                        await page.waitForFunction(()=>!document.querySelector('#camera[open]'));
                        assert.ok(await page.evaluate(()=>document.querySelector('main').contains(document.activeElement)));
                    }
                    await page.focus('#product-query');
                    assert.ok(await page.$$eval('.shelf button',buttons=>buttons.every(b=>
                        b.scrollHeight<=b.clientHeight+1 && b.scrollWidth<=b.clientWidth+1)),preset+' tile bounds '+width);
                    await page.tap('[data-family]');
                    await page.waitForSelector('#variants[open]');
                    assert.equal(await page.$eval('.variant-axis button',b=>b.getAttribute('aria-pressed')),'true');
                    assert.ok(await page.evaluate(()=>[...document.querySelectorAll('#variants,#variants button')].every(e=>{
                        const r=e.getBoundingClientRect();
                        return e.scrollWidth<=e.clientWidth+1 && r.bottom<=innerHeight && r.left>=0 && r.right<=innerWidth+1;
                    })),preset+' variant bounds '+width);
                    assert.ok(await contrast('.variant-choices button:disabled')>=4.5,preset+' unavailable variant '+width);
                    await key('F1');
                    assert.equal(await page.$eval('#variants .sale-keytip',e=>e.textContent),'Esc');
                    if (process.env.PROOF && ['github','dark','custom'].includes(preset))
                        await page.screenshot({path:path.join(process.env.PROOF,client+'-variants-'+preset+'-'+width+'.png')});
                    await key('Escape');
                    assert.ok(await page.$('#variants[open]'));
                    await key('Escape');
                    await page.waitForFunction(()=>document.activeElement.matches('[data-family]'));
                    await key('F2');
                    await page.keyboard.type('0000004');
                    await key('Enter');
                    await page.waitForSelector('#weigh[open]');
                    assert.equal(await page.evaluate(()=>document.activeElement.id),'measured');
                    await page.keyboard.type('0.51');
                    assert.match(await page.$eval('#weight-feedback',e=>e.textContent),/stock/);
                    assert.ok(await page.evaluate(()=>[...document.querySelectorAll('#weigh,#weigh footer,#weigh button')].every(e=>
                        e.scrollWidth<=e.clientWidth+1 && e.getBoundingClientRect().bottom<=innerHeight)),preset+' weight '+width);
                    assert.ok(await contrast('#set-weight')>=4.5,preset+' weight disabled contrast '+width);
                    await key('F1');
                    assert.equal(await page.$eval('#weigh .sale-keytip',e=>e.textContent),'Esc');
                    if (process.env.PROOF && ['github','dark','custom'].includes(preset))
                        await page.screenshot({path:path.join(process.env.PROOF,client+'-weight-'+preset+'-'+width+'.png')});
                    await key('Escape');
                    assert.ok(await page.$('#weigh[open]'));
                    await key('Escape');
                    await page.waitForFunction(()=>!document.querySelector('[data-scanning]'));
                    await page.keyboard.type('0000003');
                    await key('Enter');
                    await page.waitForSelector('#unit-picker[open]');
                    assert.ok(await page.evaluate(()=>document.activeElement.matches('#unit-options button:first-child')));
                    await key('Tab');
                    assert.ok(await page.evaluate(()=>document.activeElement.matches('#unit-options button:nth-child(2)')));
                    await key('F1');
                    assert.equal(await page.$eval('#unit-picker .sale-keytip',e=>e.textContent),'Esc');
                    await key('Escape');
                    assert.ok(await page.$('#unit-picker[open]'));
                    assert.ok(await page.evaluate(()=>[...document.querySelectorAll('#unit-picker, #unit-options, #unit-options button')].every(e=>
                        e.scrollWidth<=e.clientWidth+1 && e.getBoundingClientRect().bottom<=innerHeight)),preset+' units '+width);
                    assert.ok(await contrast('#unit-options button:disabled')>=4.5,preset+' pack contrast '+width);
                    if (process.env.PROOF && ['github','dark','custom'].includes(preset))
                        await page.screenshot({path:path.join(process.env.PROOF,client+'-units-'+preset+'-'+width+'.png')});
                    await key('Escape');
                    await page.waitForFunction(()=>!document.querySelector('[data-scanning]'));
                    await page.keyboard.type('7654321');
                    await key('Enter');
                    await page.waitForSelector('#barcode-picker[open]');
                    assert.equal(await page.$eval('#review',b=>b.disabled),true);
                    assert.equal(await page.$eval('#barcode-options button:last-child span',e=>e.textContent),'SKU ROLL-123');
                    assert.ok(await page.evaluate(()=>[...document.querySelectorAll('#barcode-picker, #barcode-options, #barcode-options button')].every(e=>
                        e.scrollWidth<=e.clientWidth+1 && e.getBoundingClientRect().bottom<=innerHeight)),preset+' barcode '+width);
                    assert.ok(await contrast('#barcode-options button:disabled')>=4.5,preset+' unavailable contrast '+width);
                    if (process.env.PROOF && ['github','dark','custom'].includes(preset))
                        await page.screenshot({path:path.join(process.env.PROOF,client+'-barcode-'+preset+'-'+width+'.png')});
                    await key('Escape');
                    await page.waitForFunction(()=>!document.querySelector('[data-scanning]'));
                    assert.equal(await page.$eval('#review',b=>b.disabled),false);
                    await waitTotal('72.00');
                }
                if (width <= 760) {
                    if (await page.$eval('#back-products',el=>!!el.offsetWidth)) await page.tap('#back-products');
                    await page.waitForSelector('#open-cart',{visible:true});
                    assert.ok(await page.evaluate(() => {
                        const cart = document.querySelector('#open-cart');
                        return cart.innerText.includes('72.00') && cart.getBoundingClientRect().bottom <= innerHeight &&
                            cart.scrollWidth <= cart.clientWidth && document.documentElement.scrollWidth <= innerWidth;
                    }),preset+' product view '+width);
                    await page.tap('#open-cart');
                }
                await page.waitForSelector('#review',{visible:true});
                await page.evaluate(() => document.fonts.ready.then(() => true));
                assert.ok(await page.evaluate(() => Array.from(document.querySelectorAll('main, aside, #review, output, .discount')).every(el =>
                    el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().bottom <= innerHeight)), preset+' cart '+width);
                assert.ok(await page.evaluate(()=>[...document.querySelectorAll('main header button')].every(el=>{
                    const box = el.getBoundingClientRect();
                    return box.left>=0 && box.right<=innerWidth && el.scrollWidth<=el.clientWidth+1 &&
                        getComputedStyle(el).whiteSpace==='nowrap';
                })),preset+' header '+width);
                if ([320,1024].includes(width)) {
                    if (process.argv.includes('--notes')) {
                        await page.tap('#sale-note');
                        await page.waitForSelector('#note-editor[open]');
                        assert.ok(await page.evaluate(()=>document.activeElement.matches('#note-editor textarea')));
                        await page.keyboard.sendCharacter('Pickup · வாசல் ٣');
                        for(const selector of ['#note-title','#note-editor textarea','#apply-note','#cancel-note'])
                            assert.ok(await contrast(selector)>=4.5,preset+' '+selector);
                        assert.ok(await page.evaluate(()=>[...document.querySelectorAll('#note-editor,#note-editor button,#note-editor textarea')]
                            .filter(el=>el.offsetWidth).every(el=>el.scrollWidth<=el.clientWidth+1 &&
                            el.getBoundingClientRect().right<=innerWidth+1 && el.getBoundingClientRect().left>=0 &&
                            el.getBoundingClientRect().bottom<=innerHeight+1 && el.offsetHeight>=44)),preset+' notes bounds '+width);
                        if(process.env.PROOF && ['github','dark','custom'].includes(preset))
                            await page.screenshot({path:path.join(process.env.PROOF,client+'-notes-'+preset+'-'+width+'.png')});
                        await key('Escape');
                        await page.waitForSelector('#note-editor[open]',{hidden:true});
                    }
                    if (tips) {
                        const rtl=width===320 && preset==='custom';
                        if (rtl) await page.$eval('#sale-tip',el=>el.dir='rtl');
                        await page.tap('#staff-tip');
                        await page.waitForSelector('#sale-tip[open]');
                        assert.equal(await page.evaluate(()=>document.activeElement.id),'tip-amount');
                        await key('Enter');
                        await page.waitForSelector('#tip-amount[aria-invalid=true]');
                        for (const selector of ['#tip-error','#tip-hint','#sale-tip .primary','#sale-tip .tip-picks button'])
                            assert.ok(await contrast(selector)>=4.5,preset+' '+selector);
                        assert.ok(await page.evaluate(()=>[...document.querySelectorAll('#sale-tip,#sale-tip button,#sale-tip label,#tip-amount')]
                            .filter(el=>el.offsetWidth).every(el=>el.scrollWidth<=el.clientWidth+1 &&
                            el.getBoundingClientRect().right<=innerWidth+1 && el.offsetHeight>=44)),preset+' tip bounds '+width);
                        await key('F1');
                        await page.waitForSelector('#sale-tip .sale-keytip');
                        if (process.env.PROOF && ['github','dark','custom'].includes(preset)) {
                            // Let the native tap highlight fade before recording the focus state.
                            await new Promise(resolve=>setTimeout(resolve,350));
                            await page.screenshot({path:path.join(process.env.PROOF,client+'-staff-tip-'+preset+'-'+width+'.png')});
                        }
                        await key('Escape');
                        await key('Escape');
                        await page.waitForSelector('#sale-tip:not([open])');
                        assert.equal(await page.evaluate(()=>document.activeElement.id),'staff-tip');
                        if (rtl) await page.$eval('#sale-tip',el=>el.removeAttribute('dir'));
                    }
                    if (coupon) {
                        const rtl=customer && width===320 && preset==='custom';
                        const prior=rtl && await page.evaluate(()=>{
                            const option=document.querySelector('#sale-cart select').selectedOptions[0];
                            const original=option.text;
                            option.text='متجر الحلويات والمخبوزات العالمية · InternationalBakeryAndConfectionery';
                            document.querySelector('#sale-coupon').dir='rtl';
                            return original;
                        });
                        await page.tap('#coupon');
                        await page.waitForSelector('#sale-coupon[open]');
                        assert.equal(await page.evaluate(()=>document.activeElement.id),'coupon-code');
                        await key('Enter');
                        await page.waitForSelector('#coupon-code[aria-invalid=true]');
                        assert.ok(await contrast('#coupon-result')>=4.5,preset+' coupon error contrast');
                        if (customer) {
                            await page.type('#coupon-code','MEMBER');
                            await key('Enter');
                            await page.waitForSelector('#coupon-customer',{visible:true});
                            assert.equal(await page.evaluate(()=>document.activeElement.id),'coupon-customer');
                            assert.ok(await contrast('#coupon-customer')>=4.5,preset+' customer action contrast');
                            assert.ok(await page.$eval('#coupon-customer',el=>el.offsetHeight>=44));
                        }
                        assert.ok(await page.evaluate(()=>[...document.querySelectorAll('#sale-coupon,#sale-coupon input,#sale-coupon button,.bill-actions button')].filter(el=>el.offsetWidth).every(el=>
                            el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().right<=innerWidth+1)),preset+' coupon bounds '+width);
                        await key('F1');
                        await page.waitForSelector('.sale-keytip');
                        if (process.env.PROOF && ['github','dark','custom'].includes(preset))
                            await page.screenshot({path:path.join(process.env.PROOF,client+'-coupon-'+preset+'-'+width+'.png')});
                        await key('Escape');
                        await key('Escape');
                        await page.waitForSelector('#sale-coupon:not([open])');
                        assert.equal(await page.evaluate(()=>document.activeElement.id),'coupon');
                        if (rtl) await page.evaluate(name=>{
                            document.querySelector('#sale-cart select').selectedOptions[0].text=name;
                            document.querySelector('#sale-coupon').removeAttribute('dir');
                        },prior);
                    }
                    if (charges) {
                        await page.tap('#charges');
                        await page.waitForSelector('#sale-charges .primary:enabled');
                        assert.ok(await page.evaluate(()=>document.activeElement.id==='charge-name'));
                        await page.type('#charge-name','Delivery');
                        await page.type('#charge-amount','0');
                        await key('Enter');
                        await page.waitForSelector('#charge-amount[aria-invalid=true]');
                        assert.ok(await contrast('#charge-result')>=4.5,preset+' charge error contrast');
                        assert.ok(await page.evaluate(()=>[...document.querySelectorAll('#sale-charges,#sale-charges input,#sale-charges button')].filter(el=>el.offsetWidth).every(el=>
                            el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().right<=innerWidth+1)),preset+' charge bounds '+width);
                        await key('F1');
                        await page.waitForSelector('.sale-keytip');
                        if (process.env.PROOF && ['github','dark','custom'].includes(preset))
                            await page.screenshot({path:path.join(process.env.PROOF,client+'-charge-'+preset+'-'+width+'.png')});
                        await key('Escape');
                        await key('Escape');
                        await page.waitForSelector('#sale-charges:not([open])');
                        assert.equal(await page.evaluate(()=>document.activeElement.id),'charges');
                        await waitTotal('72.00');
                    }
                    if (line) {
                        await page.tap('.edit-discount');
                        await page.waitForSelector('#line-discount[open]');
                        assert.equal(await page.evaluate(()=>document.activeElement.matches('.line-mode input')),true);
                        await page.keyboard.type('101%');
                        await page.waitForSelector('.line-mode [aria-invalid=true]');
                        assert.ok(await contrast('#line-result')>=4.5,preset+' line error contrast '+width);
                        assert.ok(await page.evaluate(()=>[...document.querySelectorAll('#line-discount,#line-discount button,.line-mode input')].every(el=>
                            el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().right<=innerWidth+1)),preset+' line bounds '+width);
                        await key('F1');
                        await page.waitForSelector('.sale-keytip');
                        assert.equal(await page.$eval('.sale-keytip',el=>el.textContent),'Esc');
                        if (process.env.PROOF && ['github','dark','custom'].includes(preset))
                            await page.screenshot({path:path.join(process.env.PROOF,client+'-line-'+preset+'-'+width+'.png')});
                        await key('Escape');
                        await key('Escape');
                        await page.waitForSelector('#line-discount:not([open])');
                        assert.ok(await page.evaluate(()=>document.activeElement.matches('.edit-discount')));
                        await waitTotal('72.00');
                    }
                    if (discount) {
                        const change = value=>page.$eval('.discount input',(el,value)=>{
                            el.value = value;
                            el.dispatchEvent(new Event('input',{bubbles:true}));
                        },value);
                        await change('11%');
                        await page.waitForFunction(()=>document.querySelector('#review').textContent.includes('approval'));
                        await page.tap('#review');
                        await page.waitForSelector('#discount-approval[open]');
                        assert.ok(await page.evaluate(()=>document.activeElement.matches('#discount-approval input')));
                        assert.ok(await contrast('#discount-approval .primary')>=4.5,preset+' approval contrast');
                        assert.ok(await page.$eval('#discount-approval',el=>el.scrollWidth<=el.clientWidth &&
                            el.getBoundingClientRect().bottom<=innerHeight),preset+' approval width '+width);
                        await key('F1');
                        await page.waitForSelector('.sale-keytip');
                        if (process.env.PROOF && ['github','dark','custom'].includes(preset))
                            await page.screenshot({path:path.join(process.env.PROOF,client+'-approval-'+preset+'-'+width+'.png')});
                        await key('Escape');
                        await key('Escape');
                        await page.waitForSelector('#discount-approval:not([open])');
                        await change('10%');
                        await waitTotal('72.00');
                    }
                    if (quantity) {
                        await page.tap('.edit-quantity');
                        await page.waitForSelector('#ask-quantity[open]');
                        assert.equal(await page.evaluate(()=>document.activeElement.id),'quantity-value');
                        await page.keyboard.type('0');
                        await key('Enter');
                        await page.waitForSelector('#quantity-value[aria-invalid=true]');
                        assert.ok(await page.evaluate(()=>[...document.querySelectorAll('#ask-quantity,#ask-quantity button,#quantity-value')].every(e=>
                            e.scrollWidth<=e.clientWidth+1 && e.getBoundingClientRect().bottom<=innerHeight)),preset+' quantity '+width);
                        assert.ok(await contrast('#quantity-error')>=4.5,preset+' quantity error '+width);
                        await key('F1');
                        assert.equal(await page.$eval('#ask-quantity .sale-keytip',e=>e.textContent),'Esc');
                        if (process.env.PROOF && ['github','dark','custom'].includes(preset))
                            await page.screenshot({path:path.join(process.env.PROOF,client+'-quantity-'+preset+'-'+width+'.png')});
                        await key('Escape');
                        assert.ok(await page.$('#ask-quantity[open]'));
                        await key('Escape');
                        await page.waitForFunction(()=>document.activeElement.matches('.edit-quantity'));
                        await waitTotal('72.00');
                    }
                    if (customer) {
                        await page.tap('#choose-customer');
                        await page.waitForSelector('#customer-picker[open]');
                        await key('F1');
                        assert.equal(await page.$$eval('#customer-picker .sale-keytip',tips=>tips.length),2);
                        await key('Escape');
                        assert.ok(await page.evaluate(()=>document.activeElement.matches('#customer-picker input')));
                        await key('F3');
                        await page.waitForSelector('#customer-entry[open]');
                        await page.keyboard.type('Ana Silva');
                        await key('Enter');
                        await page.waitForFunction(()=>document.activeElement.id==='new-date_of_birth');
                        // Wait for the dialog to paint the focused field. Scroll dismisses KeyTips.
                        await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
                        assert.ok(await contrast('#customer-error')>=4.5,preset+' required field contrast '+width);
                        assert.ok(await page.evaluate(()=>[...document.querySelectorAll('#customer-entry,#customer-entry footer,#customer-entry input')].every(e=>
                            e.scrollWidth<=e.clientWidth+1 && e.getBoundingClientRect().right<=innerWidth+1)),preset+' customer bounds '+width);
                        assert.ok(await page.evaluate(()=>{
                            const field=document.activeElement.getBoundingClientRect();
                            const message=document.querySelector('#customer-error').getBoundingClientRect();
                            const footer=document.querySelector('#customer-entry footer').getBoundingClientRect();
                            return field.top>=0 && field.bottom<=message.top && message.height>0 && message.bottom<=footer.top;
                        }),preset+' focused date '+width);
                        await key('F1');
                        assert.equal(await page.$eval('#customer-entry .sale-keytip',e=>e.textContent),'Esc');
                        if (process.env.PROOF && ['github','dark','custom'].includes(preset))
                            await page.screenshot({path:path.join(process.env.PROOF,client+'-customer-'+preset+'-'+width+'.png')});
                        await key('Escape');
                        await key('Escape');
                        await page.waitForFunction(()=>document.activeElement.matches('#customer-picker input'));
                        await key('Escape');
                        await page.waitForFunction(()=>!document.querySelector('#customer-picker[open]'));
                        await waitTotal('72.00');
                    }
                    if (zeroDue) {
                        async function discountPercent(value) {
                            await page.focus('.discount input');
                            await page.keyboard.down('Control');
                            await key('a');
                            await page.keyboard.up('Control');
                            await page.keyboard.type(value+'%');
                        }
                        await discountPercent('100');
                        await waitTotal('₹0.00');
                        await key('F9');
                        await page.waitForSelector('#cash[open]');
                        assert.equal(await page.$eval('#confirm',el=>el.textContent),'Complete sale');
                        assert.ok(await contrast('#confirm')>=4.5,preset+' zero total contrast');
                        assert.ok(await page.evaluate(()=>[...document.querySelectorAll('#cash,#cash dl,#cash button')].every(el=>
                            el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().bottom<=innerHeight+1)),preset+' zero bounds '+width);
                        if (process.env.PROOF && ['github','dark','custom'].includes(preset))
                            await page.screenshot({path:path.join(process.env.PROOF,client+'-zero-'+preset+'-'+width+'.png')});
                        await key('Escape');
                        await page.waitForSelector('#cash:not([open])');
                        await discountPercent('10');
                        await waitTotal('72.00');
                    }
                    await page.tap('#open-guide');
                    await page.waitForSelector('#sale-guide[open]');
                    assert.ok(await page.$eval('#sale-guide', d=>d.scrollWidth<=d.clientWidth+1 && d.getBoundingClientRect().bottom<=innerHeight),preset+' guide '+width);
                    if (process.env.PROOF && ['github','dark','custom'].includes(preset))
                        await page.screenshot({path:path.join(process.env.PROOF,client+'-guide-'+preset+'-'+width+'.png')});
                    await page.tap('#edit-keys');
                    assert.ok(await page.$eval('#sale-guide', d=>d.scrollWidth<=d.clientWidth+1 &&
                        d.querySelector('#close-guide').getBoundingClientRect().top>=d.getBoundingClientRect().top),preset+' editor '+width);
                    if (process.env.PROOF && ['github','dark','custom'].includes(preset))
                        await page.screenshot({path:path.join(process.env.PROOF,client+'-editor-'+preset+'-'+width+'.png')});
                    await page.tap('#key-back');
                    await page.tap('#show-tips');
                    assert.ok(await page.evaluate(() => {
                        const tips = [...document.querySelectorAll('.sale-keytip')];
                        return tips.length >= 3 && tips.every(t=>{
                            const box = t.getBoundingClientRect();
                            return box.left>=0 && box.right<=innerWidth && box.top>=0 && box.bottom<=innerHeight;
                        });
                    }),preset+' visible tips '+width);
                    assert.ok(await contrast('.sale-keytip')>=4.5,preset+' KeyTip contrast '+width);
                    await key('Escape');
                    assert.equal(await page.$('.sale-keytip'),null);
                }
                const ratio = await contrast('#review');
                assert.ok(ratio >= 4.5, preset + ' payment contrast ' + ratio);
                if (process.env.PROOF && ['github','dark','custom'].includes(preset))
                    await page.screenshot({ path:path.join(process.env.PROOF, client + '-' + preset + '-' + width + '.png') });
            }
        }
        await page.focus('.discount input');
        await key('F9');
        await key('Escape');
        await page.waitForSelector('#cash:not([open])');
        await page.tap('#review');
        await page.evaluate(() => {
            const submit = document.querySelector('#confirm');
            submit.click();
            submit.click();
        });
        await page.waitForFunction(() => document.querySelector('[role=status]').textContent.includes('recorded'));
        const sales = await shop.db.collection('sales').find().toArray();
        assert.equal(sales.length, 1);
        const [sale] = sales;
        assert.equal(String(sale.customer_id), shop.customers[0].id);
        assert.equal(sale.items[0].item_name, 'Croissant');
        const movement = await shop.db.collection('stocklogs').findOne();
        assert.equal(movement.item_name, sale.items[0].item_name);
        assert.equal(String(movement.view_item_id), shop.catalog[0].id);
        assert.equal(Number(movement.opening_balance), 100);
        assert.equal(Number(movement.closing_balance), 98);
        assert.equal(Number(movement.item_quantity), 2);
        assert.equal(movement.action, 'subtract');
        assert.equal(sale.payment_status, 'Paid');
        assert.equal(Number(sale.sales_total), 72);
        assert.deepEqual(sale.multi_payment, {Cash:72});
        assert.equal(await shop.db.collection('stocklogs').countDocuments(), 1);
        assert.equal((await shop.db.collection('items').findOne({name:'Croissant'})).available_quantity, 98);
        assert.equal(await page.evaluate(() => window.dispose()), true);
        assert.deepEqual(errors, []);
        console.log('PASS one paid cash sale, linked customer, 72, stock 100 -> 98, one movement');
    } finally {
        await browser.close();
    }
}

async function run() {
    const shop = await require('./shop.cjs').open();
    const app = express();
    app.get('/', (_, res) => res.send(`<!doctype html><html lang="en"><meta charset="utf-8">
        <link rel="stylesheet" href="/static/style/css/theme-variables.css">
        <link rel="stylesheet" href="/modern/sale.css">
        <body style="margin:0"><main></main>
        <script src="/static/script/js/jquery.min.js"></script>
        <script>window.PosnicPro = {}; localStorage.setItem('posnic_theme_settings', JSON.stringify({preset:'github',overrides:{}}));</script>
        <script src="/static/script/js/core/till-keys.js"></script><script src="/static/script/js/core/themeManager.js"></script>`));
    app.use('/modern', express.static(path.resolve(__dirname, '..')));
    app.use('/static', express.static(path.resolve(__dirname, '../../static')));
    const server = app.listen(0, '127.0.0.1');
    try {
        await require('node:events').once(server, 'listening');
        await test(shop, 'http://127.0.0.1:' + server.address().port);
    } finally {
        server.close();
        await shop.close();
    }
}
run().catch(e => { console.error(e); process.exitCode = 1; });
