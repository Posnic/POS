// Isolated Test Bakery only. Default exercise never submits a refund.
// --commit-return requires the mixed fixture and only refunds its newly created sale.
const assert = require('node:assert/strict');
module.exports.seed = async db => {
    await require('./seller.cjs').seed(db);
    await require('./header-branches.cjs').seed(db);
};
module.exports.exercise = async (page, {db}) => {
    assert.match(page.url(), /^http:\/\/(localhost|127\.0\.0\.1):\d+\//);
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    const capture = async name => {
        if (process.env.BOARD) await page.screenshot({path:process.env.BOARD+'/'+name+'.png'});
    };
    const sales = db.collection('sales');
    const mixed = process.argv.includes('--mixed-return');
    const paid = mixed ? 140 : 40;
    const stock = async (name='Croissant') => Number((await db.collection('items').findOne({name})).available_quantity);
    const rollBefore = mixed && await stock('Cinnamon Roll');
    const before = await stock();
    assert.equal(await sales.countDocuments(), 0);
    await page.setViewport({width:1366,height:768});
    await page.waitForFunction(() => document.querySelectorAll('#change_language a[data-code]').length > 10);
    await page.evaluate(() => { location.hash = '#/sales/new'; });
    await page.waitForSelector('#classic-salesperson .seller-trigger', {visible:true});
    await page.waitForFunction(() => document.querySelectorAll('.wsk-cp-stock .lang_in_stock').length >= 2);
    const addProduct = async name => {
        const tile = await page.evaluateHandle(name => [...document.querySelectorAll('.wsk-cp')].find(el => el.innerText.includes(name)), name);
        assert.ok(tile.asElement(),name);
        await tile.asElement().click();
        await tile.dispose();
    };
    await addProduct('Croissant');
    await page.waitForSelector('#sales_new_items_tbody tr[id^="touch_row_"]', {visible:true});
    if (mixed) {
        await addProduct('Croissant');
        await page.waitForFunction(() => Number(document.querySelector('#sales_new .sale-cart-quantity').textContent) === 2);
        await addProduct('Cinnamon Roll');
        await page.waitForFunction(() => Number(document.querySelector('#sales_new .sale-cart-quantity').textContent) === 3);
    }
    const scan = '#sales_new_item_name';
    const enter = () => page.keyboard.press('Enter');
    await page.focus(scan);
    const lookups = [];
    const trackScan = request => {
        const path = new URL(request.url()).pathname;
        if (/\/(sales-team\/resolve|items\/getOnlineItemsAjaxList)$/.test(path)) lookups.push(path);
    };
    page.on('request', trackScan);
    await page.keyboard.type('PNSELL1-00000000');
    await wait(320);
    assert.equal(await page.$eval(scan, field => field.value), 'PNSELL1-00000000');
    assert.deepEqual(lookups, []);
    await page.keyboard.type('-0000-4000-8000-000000000154');
    await enter();
    await page.waitForSelector('#classic-salesperson .seller-trigger.assigned', {visible:true});
    page.off('request', trackScan);
    assert.deepEqual(lookups, ['/sales-team/resolve']);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'sales_new_item_name');
    console.log('STATE interrupted badge resolved once without product lookup');
    await page.evaluate(() => {
        window.previewResizeErrors = 0;
        window.previewResizeWatch = event => {
            if (/^ResizeObserver loop/.test(event.message)) window.previewResizeErrors++;
        };
        window.addEventListener('error', window.previewResizeWatch);
    });
    await page.focus(scan);
    await enter();
    await page.waitForFunction(() => document.activeElement.id === 'tendered_amount' &&
        !PosnicPro.sales._loadingPaymentMethods && !document.querySelector('#save_btn').disabled);
    // The checkout can save even if the preview failed. Check the actual
    // receipt before continuing. Keep Electron's offscreen renderer painting.
    const preview = await page.waitForFunction(paid => {
        const host = document.querySelector('#tender_receipt_preview');
        if (window.electronAPI?.printer?.previewReceipt) {
            const image = host?.querySelector('.tender-receipt-thermal');
            if (!image?.naturalWidth || !image.naturalHeight) return false;
            const canvas = document.createElement('canvas');
            canvas.width = image.naturalWidth;
            canvas.height = image.naturalHeight;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(image, 0, 0);
            const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
            let ink = 0;
            for (let i = 0; i < pixels.length; i += 4) {
                if (pixels[i + 3] > 128 && pixels[i] < 128) ink++;
            }
            return {type:'thermal',ink,area:canvas.width * canvas.height};
        }
        const text = host?.querySelector('iframe')?.contentDocument?.body?.innerText;
        return text?.includes('Croissant') && text.includes(paid.toFixed(2)) && {type:'web'};
    }, {timeout:35000}, paid);
    const receipt = await preview.jsonValue();
    if (receipt.type === 'thermal') assert.ok(receipt.ink > 100 && receipt.ink < receipt.area / 2);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'tendered_amount');
    console.log('STATE receipt preview with cash focus',receipt.type);
    await capture('payment');
    await enter();
    await page.waitForFunction(() => document.activeElement.matches('.sale-done-primary'));
    const sale = await sales.findOne({});
    assert.equal(sale.payment_status, 'Paid');
    assert.equal(sale.salesperson_credit.id, '000000000000000000000154');
    assert.equal(Number(sale.sales_total), paid);
    await enter();
    await page.waitForFunction(() => document.activeElement.id === 'sales_new_item_name');
    await wait(700);
    assert.equal(await page.evaluate(() => {
        window.removeEventListener('error', window.previewResizeWatch);
        delete window.previewResizeWatch;
        const errors = window.previewResizeErrors;
        delete window.previewResizeErrors;
        return errors;
    }), 0, 'payment preview resize loop');
    console.log('STATE paid with seller, receipt dismissed, scan focused');

    if (process.argv.includes('--commit-return')) {
        assert.ok(mixed);
        assert.equal(await sales.countDocuments(),1);
        assert.equal(await stock(),before-2);
        assert.equal(await stock('Cinnamon Roll'),rollBefore-1);
        const route = page.url().split('#')[0]+'#/sales/'+sale._id+'/return';
        const versions = [];
        const isReturn = request => request.method()==='POST' && new URL(request.url()).pathname.endsWith('/sales/returnSales');
        const track = request => {
            if (isReturn(request)) versions.push(JSON.parse(request.postData()).expected_return_count);
        };
        page.on('request',track);
        try {
            for (let visit=0; visit<2; visit++) {
                await page.goto(route,{waitUntil:'domcontentloaded'});
                await page.waitForFunction(() => document.querySelectorAll('#table_return_page button[data-t-aria-label="lang_move_to_returns"]').length===2);
                const target = await page.evaluateHandle(first => [...document.querySelectorAll('#table_return_page tbody tr')]
                    .find(row => row.cells[0].textContent.includes('Croissant'))?.querySelector(
                        first ? '.input-group-prepend' : 'button[data-t-aria-label="lang_move_to_returns"]'), visit===0);
                assert.ok(target.asElement());
                await target.asElement().click();
                await target.dispose();
                await page.waitForFunction(() => Number(document.querySelector('#refund_grand_total').textContent)===40);
                await capture('refund-'+visit);
                const result = page.waitForResponse(r=>isReturn(r.request()));
                await page.click('#check_button',{clickCount:2});
                const response = await result;
                assert.equal(response.status(),200);
                assert.equal(Number((await response.json()).data.return_amount),40);
                await page.waitForFunction(() => !location.hash.endsWith('/return'));
                await page.waitForSelector('#sales_new_item_name',{visible:true});
                const saved = await sales.findOne({_id:sale._id});
                const entries = saved.return_refund_transactions;
                assert.equal(entries.length,visit+1);
                assert.equal(saved.items_return.length,visit+1);
                assert.equal(new Set(entries.map(row=>row.return_id)).size,visit+1);
                assert.ok(entries.every(row=>row.amount===40));
                assert.equal(Number(saved.items_return_total),40*(visit+1));
                assert.equal(Number(saved.sales_total),140);
                assert.equal(await sales.countDocuments(),1);
                assert.equal(await stock(),before-1+visit);
                assert.equal(await stock('Cinnamon Roll'),rollBefore-1);
                assert.equal(await db.collection('stocklogs').countDocuments(),3+visit);
                console.log('STATE confirmed distinct return visit',visit+1,'amount 40');
            }
            assert.deepEqual(versions,[0,1]);
        } finally {
            page.off('request',track);
        }
        return;
    }
    const readableAmounts = async selector => {
        const state = await page.$eval(selector, host => {
            const row=host.querySelector('tr:has(> td[id^="addSalesRemoveLineItem_"]), tr[id^="touch_row_return_"]');
            const wrapper=row.closest('.table-responsive');
            const grid=getComputedStyle(row).display==='grid';
            const action=row.querySelector('button[data-t-aria-label^="lang_move_"]').closest('td');
            const actionTitle=row.closest('table').tHead.rows[0].lastElementChild.textContent.trim();

            const cells=[...row.querySelectorAll('td[name="addSalesLineItemPrice"],td[name="addSalesLineTotal"],td[id^="returnSalesLineItemPrice_"],td[id^="returnSalesLineTotal_"]')];
            return {
                count: cells.length,
                clipped: wrapper.scrollWidth > wrapper.clientWidth + 1,
                covered: cells.some(cell=>{
                    const rect=cell.getBoundingClientRect();
                    return cell.scrollWidth>cell.clientWidth+1 || ![.15,.5,.85].every(k=>cell.contains(
                        document.elementFromPoint(rect.x+rect.width*k,rect.y+rect.height/2)));
                }),
                missingAction: grid && (!actionTitle || getComputedStyle(action,'::before').content !== JSON.stringify(actionTitle)),
                missingLabel: grid && cells.some(cell=>{
                    const header=row.closest('table').tHead.rows[0].cells[cell.cellIndex];
                    return getComputedStyle(cell,'::before').content !== JSON.stringify(header.textContent.trim());
                })
            };
        });
        assert.deepEqual(state,{count:2,clipped:false,covered:false,missingAction:false,missingLabel:false},selector+' '+JSON.stringify(state));
    };
    const language = async (name, code) => {
        await page.click('#languagelink');
        await page.waitForFunction(() => document.activeElement.matches('[data-language-search]'));
        await page.keyboard.type(name,{delay:50});
        await page.keyboard.press('ArrowDown');
        assert.equal(await page.evaluate(() => document.activeElement.dataset.code), code);
        await enter();
        await page.waitForFunction(code => document.querySelector('#change_language [aria-current=true]')?.dataset.code === code, {}, code);
        await wait(500);
    };
    const base = page.url().split('#')[0];
    for (const mode of ['edit','return']) {
        await page.goto(base+'#/sales/'+sale._id+'/'+mode, {waitUntil:'domcontentloaded'});
        await page.waitForSelector('#sales-text-change .lang_'+mode+'_sale');
        await page.waitForSelector('#sales-text-change', {visible:true});
        await page.waitForFunction(() => document.body.innerText.includes('Croissant'));
        await wait(900);
        for (const [name,code] of [['Arabic','ar'],['Tamil','ta'],['English','en']]) {
            await language(name,code);
            const title = await page.$eval('#sales-text-change', el => el.closest('h4').textContent.trim());
            const expected = code === 'en' ? (mode === 'edit' ? 'Edit Sale' : 'Return Sale') :
                await page.evaluate(mode => PosnicPro.i18n.t('lang_'+mode+'_sale',''),mode);
            assert.ok(expected);
            assert.equal(title,expected);
            console.log('STATE heading',mode,code);
            if (mode !== 'return') continue;
            for (const width of [1366,1024,768,390,320,1920,2560]) {
                await page.setViewport({width,height:768});
                await wait(500);
                await capture(code+width);
                const result = await page.evaluate(() => {
                    const button = document.querySelector('#table_return_page button[data-t-aria-label="lang_move_to_returns"]');
                    const box = button.getBoundingClientRect();
                    const plus = document.querySelector('#table_return_page .input-group-append');
                    const qty = plus.getBoundingClientRect();
                    const total = document.querySelector('#refund_grand_total').getBoundingClientRect();
                    const saleTax = document.querySelector('#return_tax');
                    return {
                        overflow:Math.max(0, document.documentElement.scrollWidth-innerWidth),
                        plus:qty.width > 0 && plus.contains(document.elementFromPoint(qty.x+qty.width/2,qty.y+qty.height/2)),
                        visible:box.width > 0 && button.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2)),
                        refund:total.width > 0 && total.x >= 0 && total.right <= innerWidth,
                        tax:saleTax.offsetWidth,
                        labels:document.querySelectorAll('#table_return_page thead .lang_move_to_return, #table_sale_page thead .lang_cancel_return').length
                    };
                });
                assert.deepEqual(result,{overflow:0,plus:true,visible:true,refund:true,tax:0,labels:2},code+width+' '+JSON.stringify(result));
                await readableAmounts('#table_return_page');
                console.log('STATE return',code,width);
            }
            await page.setViewport({width:1366,height:768});
            await wait(600);
        }
    }
    const counts = async (expected, lines=expected) => {
        const values = await page.evaluate(() => ['.sale-cart-quantity','.sale-cart-lines'].map(selector =>
            document.querySelector('#sales_new ' + selector).textContent.trim()));
        assert.deepEqual(values, [expected,lines]);
    };
    await counts('0');
    if (mixed) {
        const act = async (list, name, selector) => {
            const control = await page.evaluateHandle((list,name,selector) =>
                [...document.querySelectorAll(list + ' tbody tr')].find(row =>
                    row.cells[0]?.textContent.includes(name))?.querySelector(selector), list, name, selector);
            assert.ok(control.asElement(), name + ' ' + selector);
            await control.asElement().click();
            await control.dispose();
        };
        const check = async (units, lines, amount) => {
            await page.waitForFunction(amount => Number(document.querySelector('#refund_grand_total').textContent) === amount, {}, amount);
            await counts(String(units),String(lines));
        };
        const undo = name => act('#table_sale_page',name,'button[data-t-aria-label="lang_move_back_to_sale"]');
        await page.setViewport({width:390,height:844});
        await act('#table_return_page','Croissant','button[data-t-aria-label="lang_move_to_returns"]');
        await check(2,1,80);
        await undo('Croissant');
        await check(0,0,0);
        await act('#table_return_page','Croissant','.input-group-prepend');
        await check(1,1,40);
        await capture('one-unit');
        await page.click('#return_button');
        await check(3,2,140);
        await capture('mixed-all');
        await undo('Croissant');
        await check(1,1,60);
        assert.ok(await page.evaluate(() => {
            const button = document.activeElement;
            if (!button.matches('button[data-t-aria-label="lang_move_back_to_sale"]')) return false;
            const rect = button.getBoundingClientRect();
            return [rect.top + 2, rect.bottom - 2].every(y =>
                button.contains(document.elementFromPoint(rect.left + rect.width / 2, y)));
        }), 'remaining cancel action must be focused and clear of fixed headers');
        await capture('remaining-action');
        await undo('Cinnamon Roll');
        await check(0,0,0);
        assert.equal(await stock('Cinnamon Roll'),rollBefore-1);
        console.log('STATE mixed refund totals 80, 0, 40, 140, 60, 0');
    } else {
        await page.click('#table_return_page button[data-t-aria-label="lang_move_to_returns"]');
        await page.waitForFunction(() => Number(document.querySelector('#refund_grand_total').textContent) === 40);
        await counts('1');
        await capture('moved');
        await page.setViewport({width:390,height:844});
        await wait(500);
        await capture('moved-narrow');
        await readableAmounts('#table_sale_page');
        await page.click('#table_sale_page button[data-t-aria-label="lang_move_back_to_sale"]');
        await page.waitForFunction(() => Number(document.querySelector('#refund_grand_total').textContent) === 0);
        await counts('0');
        await page.click('#return_button');
        await page.waitForFunction(() => Number(document.querySelector('#refund_grand_total').textContent) === 40);
        await counts('1');
        await capture('return-all');
        await page.click('#table_sale_page button[data-t-aria-label="lang_move_back_to_sale"]');
        await page.waitForFunction(() => Number(document.querySelector('#refund_grand_total').textContent) === 0);
        await counts('0');
    }
    console.log('STATE move, undo, return all and undo matched counts and totals');
    assert.equal(await sales.countDocuments(),1);
    assert.equal(await stock(),before-(mixed ? 2 : 1));
    const current = await sales.findOne({_id:sale._id});
    assert.equal(current.payment_status,'Paid');
    assert.equal(Number(current.sales_total),paid);
    console.log('STATE move and undo preserved original stock movement and paid sale');
};
