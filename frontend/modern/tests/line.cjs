const assert = require('node:assert/strict');

exports.seed = async (db,mode)=>{
    await require('./barcode.cjs').seed(db,10);
    if (mode==='--line-tax') {
        await db.collection('items').updateOne({name:'Croissant'},{$set:{tax:12.5,discount_amount:2}});
        await db.collection('branches').updateOne({},{$set:{roundOff:true}});
    }
    await db.collection('branches').updateOne({},{$set:{sale_quick_edit_enable:mode!=='--line-off'}});
};
exports.exercise = async ({page,db,managerPin,lineCase,classicScan:classic,mobileScan:touch,key,capture,errors,writes})=>{
    const duringSubmit=lineCase==='--line-zero-submit';
    const reprice=duringSubmit || lineCase==='--line-zero-reprice';
    const zero=lineCase.startsWith('--line-zero'),order=reprice || lineCase==='--line-zero-order';
    const taxed=lineCase==='--line-tax';
    const search = classic ? '#sales_new_item_name' : '#product-query';
    const locale=process.env.POSNIC_TEST_LINE_LANG;
    const pack=locale && require('../../../languages/'+locale+'.json');
    const shown=value=>pack?new Intl.NumberFormat(locale,{style:'currency',currency:'INR'}).format(Number(value)):value;
    const total = value=>page.waitForFunction(value=>document.querySelector('output').textContent.endsWith(value),{},shown(value));
    for (let i=1;i<=2;i++) {
        await page.focus(search);
        await page.keyboard.type('5011397027414',{delay:classic?65:0});
        await key('Enter');
        if (classic) await page.waitForFunction(i=>Number(document.querySelector('#sales_new_items_table .cart-qty')?.value)===i,{},i);
        else await total(taxed?(i===1?'43.00':'86.00'):(i===1?'40.00':'80.00'));
    }
    if (classic) {
        // At the end of the opening transition the price must already have focus.
        // A later timer could otherwise redirect the cashier's next keystroke.
        await page.evaluate(()=>window.jQuery(document).one('shown.bs.modal','#sale_line_edit',()=>{
            document.body.dataset.lineInitialFocus=document.activeElement.id;
        }).length);
        await page.focus('tr[data-sale-edit]');
        await key('Enter');
        await page.waitForSelector('#le_disc',{visible:true});
        await page.waitForFunction(()=>document.body.dataset.lineInitialFocus!==undefined);
        assert.equal(await page.evaluate(()=>document.body.dataset.lineInitialFocus),'le_price');
        if (await page.$eval('#le_disc_mode',b=>b.textContent==='%')) await page.click('#le_disc_mode');
        await page.click('#le_disc',{count:3});
        await page.keyboard.type('4');
        assert.equal(await page.$eval('#le_price',el=>Number(el.value)),40);
        assert.equal(await page.$eval('#le_disc',el=>Number(el.value)),4);
        await capture('edit');
        await page.click('#le_save_sale');
        await page.waitForSelector('#sale_line_edit',{hidden:true});
    } else if (zero) {
        if (order) {
            await page.type('.discount input','100%');
        } else {
            await page.click('.edit-discount');
            await page.waitForSelector('#line-discount[open]');
            await page.keyboard.type('40');
            await page.waitForFunction(()=>document.querySelector('#line-result').textContent.includes('₹0.00') &&
                !document.querySelector('#line-discount .primary').disabled);
            await capture('edit');
            await key('Enter');
        }
        await total('₹0.00');
        await page.type('#discount-note','Sample for review');
        if (lineCase==='--line-zero-cap') {
            await key('F9');
            await page.waitForSelector('#discount-approval[open]');
            assert.equal(await page.$('#cash[open]'),null);
            assert.equal(writes(),0);
            await capture('approval');
            await page.type('#discount-approval input',managerPin);
            await key('Enter');
            await page.waitForFunction(()=>document.querySelector('#discount-policy').textContent.includes('approved'));
            assert.equal(await db.collection('audit_log').countDocuments({event:'manager_approval'}),1);
        }
        assert.equal(await page.$eval('#review',el=>el.textContent),'Review sale');
    } else {
        if (lineCase==='--line-off') {
            assert.equal(await page.$('.edit-discount'),null);
            await capture('off');
            assert.equal(writes(),0);
            console.log('PASS disabled Quick Edit retained two units, no discount control or sale');
            return;
        }
        if (touch) {
            await page.setViewport({width:pack?320:390,height:768,hasTouch:true});
            await page.tap('#open-cart');
        }
        const start=async()=>{
            if (touch) await page.tap('.edit-discount');
            else {
                for (let n=0;n<30 && !await page.evaluate(()=>document.activeElement.matches('.edit-discount'));n++) await key('Tab');
                await key('Enter');
            }
            await page.waitForSelector('#line-discount[open]');
            assert.equal(await page.evaluate(()=>document.activeElement.matches('.line-mode input')),true);
        };
        const apply=async value=>{
            await page.waitForFunction(v=>document.querySelector('#line-result').textContent.includes(v) &&
                !document.querySelector('#line-discount .primary').disabled,{},shown(value));
            if (touch) await page.tap('#line-discount .primary');
            else await key('Enter');
            await total(value);
        };
        await start();
        await page.keyboard.type('110%');
        await page.waitForSelector('.line-mode [aria-invalid=true]');
        if(pack) {
            assert.deepEqual(await page.evaluate(()=>['#restore-line','#cancel-line','#line-discount .primary']
                .map(s=>document.querySelector(s).textContent)),[pack.lang_reset,pack.lang_cancel,pack.lang_save_changes]);
            assert.equal(await page.$eval('#line-discount-title',el=>el.textContent),pack.lang_line_discount);
            assert.equal(await page.$eval('#line-result',el=>el.textContent),pack.lang_invoice_money_invalid);
            assert.ok(await page.evaluate(()=>[...document.querySelectorAll('#line-discount,#line-discount button,.line-mode input,#line-result')].every(el=>{
                const r=el.getBoundingClientRect();
                return r.left>=0 && r.right<=innerWidth+1 && el.scrollWidth<=el.clientWidth+1;
            })));
        }
        // Allow the emulated tap highlight to fade before recording the error.
        if (touch && process.env.PROOF) await new Promise(resolve=>setTimeout(resolve,350));
        await capture('invalid');
        await key('Escape');
        assert.equal(await page.evaluate(()=>document.activeElement.matches('.edit-discount')),true);
        await total(taxed?'86.00':'80.00');
        await start();
        await page.keyboard.type(locale==='ar'?(touch?'١٠':'٤'):touch?'10':'4');
        if (touch) await page.tap('.line-mode [data-mode="percent"]');
        await page.waitForFunction(v=>document.querySelector('#line-result').textContent.includes(v),{},shown(taxed?'81.00':'72.00'));
        await capture('edit');
        await apply(taxed?'81.00':'72.00');
        if (lineCase==='--line-cap') {
            await key('F9');
            await page.waitForSelector('#discount-approval[open]');
            assert.match(await page.$eval('#discount-approval p',el=>el.textContent),/4\.00 off per unit/);
            await capture('approval');
            await key('Escape');
            assert.equal(writes(),0);
            console.log('PASS two units at 4 each require approval at 8%, cancelled without writes');
            return;
        }
        if (!touch) {
            await start();
            if (taxed) {
                await page.keyboard.type('0');
                await apply('90.00');
                await capture('no-discount');
                await start();
                assert.equal(await page.$eval('.line-mode input',el=>el.value),'0');
                assert.equal(writes(),0);
            }
            await page.click('#restore-line');
            await page.waitForSelector('#line-discount .primary:enabled');
            await page.click('#line-discount .primary');
            await total(taxed?'86.00':'80.00');
            if (taxed || pack) await capture('restored');
            await start();
            await page.keyboard.type('4');
            await apply(taxed?'81.00':'72.00');
            await page.click(`[aria-label="${pack?.lang_decrease || 'Decrease'} Croissant"]`);
            await total(taxed?'41.00':'36.00');
            await page.click(`[aria-label="${pack?.lang_increase || 'Increase'} Croissant"]`);
            await total(taxed?'81.00':'72.00');
            if (taxed) {
                await page.type('.discount input','10%');
                await total('73.00');
            }
        }
    }
    await capture('cart');
    if (touch) await page.tap('#review');
    else await key('F9');
    const save = classic?'#save_btn':'#confirm';
    await page.waitForFunction(s=>{
        const b=document.querySelector(s);
        if (!b || b.disabled) return false;
        const r=b.getBoundingClientRect();
        return b.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
    },{},save);
    if (zero) {
        assert.equal(await page.$eval('#cash-title',el=>el.textContent),'No payment due');
        assert.equal(await page.$eval('#confirm',el=>el.textContent),'Complete sale');
        assert.match(await page.$eval('#cash-reason',el=>el.textContent),/Sample for review/);
    }
    if (taxed) assert.match(await page.$eval('#cash dl',el=>el.innerText),/Includes ₹9.00 tax/);
    await capture('payment');
    if (reprice) {
        if (!duringSubmit) await db.collection('items').updateOne({name:'Croissant'},{$set:{selling_price:45}});
        await page.click(save);
        await page.waitForSelector('#cash:not([open])');
        assert.equal(writes(),duringSubmit?1:0);
        assert.equal(await db.collection('sales').countDocuments(),0);
        assert.equal(await db.collection('stocklogs').countDocuments(),0);
        await page.waitForFunction(()=>document.querySelector('[role=status]').textContent.includes('changed'));
        assert.match(await page.$eval('.lines',el=>el.innerText),/₹45[.]00/);
        await page.waitForSelector('.shelf [aria-label="Croissant ₹45.00"]');
        assert.equal(await page.evaluate(()=>document.activeElement.id),'review');
        await capture('reprice');
        await key('F9');
        await page.waitForSelector('#cash[open]');
        assert.match(await page.$eval('#cash dl',el=>el.textContent),/90\.00.*Order discount.*90\.00.*Total due₹0\.00/);
        await capture('corrected');
    }
    if (touch) await page.tap(save);
    else await page.click(save);
    await page.waitForSelector(classic?'.sale-done-primary':'#classic:enabled',{visible:true});
    assert.equal(writes(),duringSubmit?2:1);
    const sales = await db.collection('sales').find().toArray();
    const logs = await db.collection('stocklogs').find().toArray();
    assert.equal(sales.length,1);
    assert.equal(logs.length,1);
    const [sale]=sales;
    console.log('Sale',sale.sales_sub_total,sale.sales_total,sale.items[0].item_discount,sale.items[0].item_discount_percentage);
    assert.equal(sale.payment_status,'Paid');
    assert.equal(Number(sale.items[0].item_discount),zero?(order?0:40):touch?0:4);
    assert.equal(Number(sale.items[0].item_discount_percentage),touch?10:0);
    assert.equal(Number(sale.items[0].item_quantity),2);
    const due=zero?0:taxed?73:72;
    if (zero) {
        assert.equal(sale.partial_balance,0);
        assert.equal(sale.payment_pending,0);
        assert.equal(sale.discount_description,'Sample for review');
        if (order) assert.equal(Number(sale.sale_extra_discount),reprice?90:80);
    }
    if (!classic) assert.deepEqual(sale.multi_payment,{Cash:due});
    assert.equal(Number(sale.sales_total),due);
    if (taxed) {
        assert.equal(Number(sale.tax),9);
        assert.equal(Number(sale.discount),8);
        assert.equal(Number(sale.sale_extra_discount),8.1);
        assert.equal(Number(sale.round_off.toFixed(2)),0.1);
    }
    assert.equal(Number(logs[0].closing_balance),8);
    const product=await db.collection('items').findOne({name:'Croissant'});
    assert.equal(product.available_quantity,8);
    assert.equal(Number(product.discount_amount||0),taxed?2:0);
    assert.deepEqual(errors,[]);
    await capture('ready');
    console.log('PASS',lineCase,'one paid sale '+due+', one stock movement 10 to 8');
};
