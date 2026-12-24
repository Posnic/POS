// Isolated Test Bakery only. Never print or submit a refund.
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
    const stock = async () => Number((await db.collection('items').findOne({name:'Croissant'})).available_quantity);
    const before = await stock();
    assert.equal(await sales.countDocuments(), 0);
    await page.setViewport({width:1366,height:768});
    await page.waitForFunction(() => document.querySelectorAll('#change_language a[data-code]').length > 10);
    await page.evaluate(() => { location.hash = '#/sales/new'; });
    await page.waitForSelector('#classic-salesperson .seller-trigger', {visible:true});
    await page.waitForFunction(() => document.querySelectorAll('.wsk-cp-stock .lang_in_stock').length >= 2);
    const tile = await page.evaluateHandle(() => Array.from(document.querySelectorAll('.wsk-cp')).find(el => el.innerText.includes('Croissant')));
    await tile.asElement().click();
    await page.waitForSelector('#sales_new_items_tbody tr[id^="touch_row_"]', {visible:true});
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
    await page.focus(scan);
    await enter();
    await page.waitForFunction(() => document.activeElement.id === 'tendered_amount' &&
        !PosnicPro.sales._loadingPaymentMethods && !document.querySelector('#save_btn').disabled);
    // The checkout can save even if the preview failed. Check the actual
    // receipt before continuing. Keep Electron's offscreen renderer painting.
    const preview = await page.waitForFunction(() => {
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
        return text?.includes('Croissant') && text.includes('40.00') && {type:'web'};
    }, {timeout:35000});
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
    assert.equal(Number(sale.sales_total), 40);
    await enter();
    await page.waitForFunction(() => document.activeElement.id === 'sales_new_item_name');
    await wait(700);
    console.log('STATE paid with seller, receipt dismissed, scan focused');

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
    const counts = async expected => {
        const values = await page.evaluate(() => ['.sale-cart-quantity','.sale-cart-lines'].map(selector =>
            document.querySelector('#sales_new ' + selector).textContent.trim()));
        assert.deepEqual(values, [expected,expected]);
    };
    await counts('0');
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
    console.log('STATE move, undo, return all and undo matched counts and totals');
    assert.equal(await sales.countDocuments(),1);
    assert.equal(await stock(),before-1);
    const current = await sales.findOne({_id:sale._id});
    assert.equal(current.payment_status,'Paid');
    assert.equal(Number(current.sales_total),40);
    console.log('STATE move and undo preserved original stock movement and paid sale');
};
