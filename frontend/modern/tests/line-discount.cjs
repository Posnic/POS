const assert=require('node:assert/strict');

// Disposable signed-in shop only. Exercise the real pricing and save endpoints.
module.exports=async function lineDiscount(page,db,{limit,hidden}={}){
    const press=k=>page.keyboard.press(k);
    const chord=async(mod,key)=>{
        await page.keyboard.down(mod);
        try{await press(key);}finally{await page.keyboard.up(mod);}
    };
    const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:6000});
    const scan=async name=>{
        await press('F2');
        await page.keyboard.sendCharacter(name);
        await press('Enter');
        await wait('#kb-save:enabled');
    };
    const edit=async value=>{
        await chord('Alt','9');
        await wait('#line-discount[open] input:focus');
        await page.keyboard.sendCharacter(value);
        await wait('#line-discount [type=submit]:enabled');
    };
    const priced=amount=>page.waitForFunction(text=>
        document.querySelector('#kb-save:enabled') &&
        document.querySelector('.lines .kb-amount')?.textContent.includes(text),{timeout:6000},amount);
    await scan('Croissant');
    if(hidden){
        await chord('Alt','9');
        assert.equal(await page.$('.edit-discount,#line-discount,.kb-line-discount'),null);
        assert.equal(await db.collection('sales').countDocuments(),0);
        console.log('Quick edit unavailable, item priced and shortcut inactive passed');
        return;
    }
    await wait('.edit-discount');
    assert.equal(await page.$eval('.kb-line-discount kbd',el=>el.textContent),'Alt+9');
    if(limit){
        assert.ok(await page.$eval('.kb-customer .customer-label',el=>
            el.clientHeight<=Math.ceil(parseFloat(getComputedStyle(el).lineHeight))),
            'Walk-in customer label should stay on one line');
        await chord('Alt','9');
        await wait('#line-discount[open] input:focus');
        await page.keyboard.sendCharacter('15%');
        await page.waitForFunction(()=>/approval/i.test(document.querySelector('#line-result').textContent),
            {timeout:5000});
        assert.ok(await page.$('#line-discount [type=submit]:disabled'));
        await press('Escape');
        await priced('40.00');
        console.log('Above-cap preview blocked, unchanged basket passed');
    }
    await scan('Cinnamon Roll');
    await wait('.lines > div:nth-child(2)');
    const fine=await page.evaluate(()=>matchMedia('(hover:hover) and (pointer:fine) and (not (any-pointer:coarse))').matches);
    const links=()=>page.$$eval('.lines .edit-discount',items=>items.map(item=>Number(getComputedStyle(item).opacity)));
    await page.mouse.move(1,1);
    if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/discount-lines.png'});
    assert.deepEqual(await links(),fine?[0,1]:[1,1]);
    await page.hover('.lines > div:first-child');
    assert.deepEqual(await links(),[1,1]);
    await page.mouse.move(1,1);
    await press('ArrowUp');
    assert.deepEqual(await links(),fine?[1,0]:[1,1]);
    await edit('10%');
    assert.match(await page.$eval('#line-result',el=>el.textContent),/96[.]00/);
    if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/discount.png'});
    await press('Enter');
    await priced('36.00');
    assert.equal(await page.$$eval('.edit-discount[data-applied]',els=>els.length),1);
    if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/applied.png'});
    await chord('Alt','j');
    await wait('#basket-finder input:focus');
    await page.keyboard.type('roiss');
    assert.match(await page.$eval('#basket-matches [aria-selected=true]',el=>el.textContent),/10%/);
    if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/find-discount.png'});
    await press('Enter');
    await wait('.lines > div:first-child [role=spinbutton]:focus');
    await press('2');
    await wait('#quantity-value:focus');await press('Enter');
    await priced('72.00');
    assert.equal(await page.$$eval('.lines > div',rows=>rows.length),2);
    await chord('Alt','j');await wait('#basket-finder input:focus');
    await page.keyboard.type('cro');await press('Enter');
    await wait('.lines > div:first-child [role=spinbutton]:focus');
    await press('-');
    await priced('36.00');
    assert.equal(await page.$$eval('.edit-discount[data-applied]',items=>items.length),1);
    console.log('Basket finder preserved the discount through a direct quantity correction');
    await press('F2');
    await press('ArrowDown');
    await wait('.lines > div:nth-child(2)[data-current]');
    assert.deepEqual(await links(),[1,1]);
    await page.click('.edit-discount');
    await wait('#line-discount[open] input');
    await page.click('#restore-line');
    await wait('#line-discount [type=submit]:enabled');
    await press('Escape');
    await priced('36.00');
    await press('F2');
    await chord('Shift','F9');
    await page.waitForFunction(()=>!document.querySelector('.lines').childElementCount &&
        document.activeElement.id==='product-query',{timeout:8000});
    assert.deepEqual(await page.$$eval('.kb-last bdi',els=>els.map(el=>el.textContent)),['—','']);
    const previewButtons=await page.$$eval('.sandbox-preview',buttons=>buttons.map(el=>({
        host:el.parentElement.id,visible:!!el.getClientRects().length
    })));
    console.log('STATE saved preview controls',JSON.stringify(previewButtons));
    assert.equal(previewButtons.filter(button=>button.visible).length,1);
    for(let i=0;i<30 && !await page.$('.sandbox-preview:focus');i++)await press('Tab');
    assert.ok(await page.$('.sandbox-preview:focus'),'Tab reaches the visible saved preview');
    await press('Enter');
    await wait('.sandbox-receipt[open]');
    const preview=await page.$$eval('.sandbox-receipt dl:first-of-type > div',rows=>rows.map(row=>({
        name:row.querySelector('dt').textContent,
        adjustment:row.querySelector('small')?.textContent,
        amount:row.querySelector('dd').textContent
    })));
    assert.equal(preview.length,2);
    assert.match(preview[0].name,/Croissant/);
    assert.match(preview[0].adjustment,/Discount.*10%/i);
    assert.match(preview[0].amount,/36[.]00/);
    assert.equal(preview[1].adjustment,undefined);
    assert.match(await page.$eval('.sandbox-receipt .receipt-total',el=>el.innerText),/96[.]00/);
    if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/discount-receipt.png'});
    await press('Escape');
    await page.waitForFunction(()=>document.activeElement.id==='product-query');
    await page.click('.kb-extra summary');
    await page.click('#browse-receipts');
    const focusedRow='#receipt-picker li:only-child > button:focus';
    await wait('#receipt-picker li:only-child > button');
    await press('ArrowDown');await wait(focusedRow);
    await wait('#receipt-picker .receipt-preview-key');
    if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/receipt-shortcut.png'});
    await press('Enter');
    await wait('#receipt-picker .receipt-line-amount');
    const totals=await page.$$eval('#receipt-picker .receipt-line-amount',els=>els.map(el=>el.textContent));
    assert.equal(totals.length,2);
    assert.match(totals[0],/INR\s*36[.]00/);
    assert.match(totals[1],/INR\s*60[.]00/);
    if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/discount-history.png'});
    const discounts=await page.$$eval('#receipt-picker .receipt-line-discount',els=>els.map(el=>({
        name:el.parentElement.querySelector('bdi').textContent,value:el.innerText
    })));
    assert.equal(discounts.length,1);
    assert.match(discounts[0].name,/Croissant/);
    assert.match(discounts[0].value,/Discount.*10%/);
    const payment='#receipt-picker .receipt-payment';
    assert.equal(await page.$(payment+' bdi'),null);
    for(let i=0;i<3 && !await page.$(payment+' summary:focus');i++)await press('Tab');
    assert.ok(await page.$(payment+' summary:focus'));
    await press('Enter');
    await wait(payment+' bdi');
    assert.match(await page.$eval(payment,el=>el.innerText),/Cash\s*INR\s*96[.]00/);
    assert.ok(await page.$eval(payment,el=>Math.abs(el.querySelector('bdi').getBoundingClientRect().right-
        el.parentElement.querySelector('.receipt-line-amount').getBoundingClientRect().right)<=1));
    if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/payment-history.png'});
    // Headless local test only. Intercept the browser print dialog at its final boundary.
    assert.ok(['127.0.0.1','localhost'].includes(new URL(page.url()).hostname));
    await page.evaluate(()=>{
        if(window.electronAPI)throw Error('Browser only');
        window.printedCopies=[];
        document.addEventListener('load',event=>{
            const frame=event.target;
            if(!frame.matches?.('iframe[title="Receipt print"]'))return;
            frame.contentWindow.focus=()=>{};
            frame.contentWindow.print=()=>{
                window.copyPrintMarkup=frame.srcdoc;
                window.printedCopies.push(frame.contentDocument.body.innerText);
                frame.contentWindow.dispatchEvent(new Event('afterprint'));
            };
        },true);
    });
    const copy='#receipt-picker .preview-copy';
    await chord('Shift','Tab');await wait(copy+':focus');await press('Enter');
    await wait('#saved-receipt iframe');
    await wait('#saved-receipt .receipt-output button');
    const html=await page.$eval('#saved-receipt iframe',el=>el.srcdoc);
    assert.match(html,/Croissant/);
    assert.match(html,/Cinnamon Roll/);
    assert.match(html,/96[.]00/);
    if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/saved-copy.png'});
    assert.equal(await page.evaluate(()=>window.printedCopies.length),0);
    const refresh=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales/keyboard-receipt',{timeout:8000});
    await chord('Control','p');
    assert.equal((await refresh).status(),200);
    await page.waitForFunction(()=>window.printedCopies.length===1,{timeout:15000});
    const [printed]=await page.evaluate(()=>window.printedCopies);
    await checkCopyPaper(page,html);
    assert.match(printed,/Croissant/);
    assert.match(printed,/96[.]00/);
    console.log('One checked historical print dialog, customer copy INR 96');
    await press('Escape');
    await wait(copy+':focus');
    await page.focus('#receipt-picker li:only-child > button');
    await press('Enter');
    assert.equal(await page.$eval(focusedRow,el=>el.getAttribute('aria-expanded')),'false');
    let reads=0;
    const countRead=req=>{if(new URL(req.url()).pathname==='/sales/keyboard-receipt')reads++;};
    page.on('request',countRead);
    try{
        await page.keyboard.down('Control');
        await page.keyboard.down('p');
        await wait('#saved-receipt iframe');
        await wait('#saved-receipt .receipt-output button');
        await page.keyboard.down('p');
        await page.keyboard.up('p');
        await page.keyboard.up('Control');
        await press('Escape');await wait(focusedRow);
        assert.equal(reads,1,'One copy read, no extra tender lookup or dispatch');
        assert.equal(await page.evaluate(()=>window.printedCopies.length),1);
        assert.equal(await page.$eval(focusedRow,el=>el.getAttribute('aria-expanded')),'false');
        console.log('Focused receipt shortcut, held key ignored, no dispatch, collapsed row restored');
    }finally{page.off('request',countRead);}
    await press('Escape');
    for(const [layout,width] of [['grid',1024],['modern',360]]){
        await page.setViewport({width,height:768});
        await page.select('.layout-choice',layout);
        await page.waitForFunction(value=>document.querySelector('.layout-choice').value===value,{},layout);
        const menu=await page.$eval('#browse-receipts',button=>button.closest('details')?.classList[0]);
        if(menu)await page.tap('.'+menu+' summary');
        await wait('#browse-receipts');await page.tap('#browse-receipts');
        const row='#receipt-picker li:only-child > button';
        await wait(row);
        reads=0;
        page.on('request',countRead);
        try{
            await page.tap(row);
            await wait(copy);await wait('#receipt-picker .return-items');
            assert.equal(reads,0);
            assert.equal(await page.$(payment+'[open]'),null);
            const bounds=await page.$$eval('#receipt-picker .receipt-row-actions button',buttons=>buttons.map(button=>{
                const {x,y,width,height}=button.getBoundingClientRect();
                return {x,y,width,height,fit:button.scrollWidth<=button.clientWidth+1};
            }));
            assert.equal(bounds.length,2);
            assert.equal(bounds[0].height,bounds[1].height);
            assert.ok(bounds.every(b=>b.fit && b.height>=44 && b.width>=44));
            assert.ok(bounds[0].x+bounds[0].width<=bounds[1].x);
            assert.ok(await page.$eval('#receipt-picker',el=>el.scrollWidth<=el.clientWidth+1));
            if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/copy-'+layout+'.png'});
            await page.tap(copy);
            await wait('#saved-receipt iframe');await wait('#saved-receipt .receipt-output .primary');
            assert.equal(reads,1);
            assert.equal(await page.evaluate(()=>window.printedCopies.length),1);
            await page.tap('#saved-receipt button[autofocus]');
            await wait('#receipt-picker .receipt-row-actions');
            await press('Escape');
            console.log('Tap preview',layout,width,'one read, no automatic print',bounds);
        }finally{page.off('request',countRead);}
    }
    const sales=await db.collection('sales').find().toArray();
    assert.equal(sales.length,1);
    assert.equal(Number(sales[0].sales_total),96);
    assert.equal(await db.collection('stocklogs').countDocuments(),2);
    console.log('Selected line, preview, cancel, saved discounted total and stock passed');
};

async function checkCopyPaper(page,html){
    const proof=await page.browser().newPage();
    try{
        const measure=()=>proof.evaluate(()=>{
            const receipt=document.querySelector('.rd-document[data-roll-insets]');
            const style=getComputedStyle(receipt);
            return [style.paddingLeft,style.paddingRight].map(value=>Math.round(parseFloat(value)*25.4/96*10)/10);
        });
        await proof.setViewport({width:303,height:640});
        await proof.setContent(html);
        const preview=await measure();
        // Exercise the same fit function as the desktop file path, without
        // invoking a printer, drawer or native file picker.
        await proof.setContent(await page.evaluate(()=>window.copyPrintMarkup));
        assert.deepEqual(await measure(),[1,3],'Keep the printer edge allowance');
        const {fitDocument}=require('../../../src/receipt-page-layout.js');
        const paper=await proof.evaluate('('+fitDocument.toString()+")(document,{savePdf:true,roll:'80'})");
        assert.equal(paper.width,72000);
        const file=await measure();
        console.log('80 mm insets (mm)',{preview,file});
        assert.deepEqual(file,[2,2]);
        if(process.env.BOARD)await proof.pdf({path:process.env.BOARD+'/saved-copy.pdf',preferCSSPageSize:true,printBackground:true});
        assert.deepEqual(preview,file,'Preview should center the same content as the saved file');
    }finally{await proof.close();}
}

// A blocked preview must not create a sale or consume the basket.
module.exports.recover=async function recover(page,db){
    const press=key=>page.keyboard.press(key);
    const chord=async(mod,key)=>{
        await page.keyboard.down(mod);
        try{await press(key);}finally{await page.keyboard.up(mod);}
    };
    const photo=async name=>{
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/'+name+'.png'});
    };
    await page.waitForSelector('.keyboard-sale');
    await press('F2');
    await page.keyboard.sendCharacter('Croissant');
    await press('Enter');
    await page.waitForSelector('#kb-save:enabled');
    await chord('Alt','9');
    await page.waitForSelector('#line-discount[open] input:focus');
    await page.keyboard.sendCharacter('15%');
    await page.waitForSelector('#line-discount input[aria-invalid=true]');
    assert.match(await page.$eval('#line-result',el=>el.textContent),/10%.*approval/i);
    assert.ok(await page.$('#line-discount [type=submit]:disabled'));
    await photo('line-blocked');
    await press('Escape');
    await chord('Alt','5');
    await page.waitForSelector('.discount input:focus');
    await page.keyboard.sendCharacter('15%');
    await page.waitForSelector('.discount input[aria-invalid=true]');
    assert.match(await page.$eval('#discount-policy',el=>el.textContent),/10%.*approval.*edit/i);
    assert.ok(await page.$('#kb-save:disabled'));
    await chord('Shift','F9');
    assert.equal(await page.$('dialog[open]'),null);
    assert.equal(await db.collection('sales').countDocuments(),0);
    assert.match(await page.$eval('#sale-cart .total',el=>el.innerText),/Preview.*34[.]00/s);
    await photo('order-blocked');
    for(const [layout,width,height] of [['modern',1024,768],['grid',800,480],['keyboard',1366,768]]){
        await page.setViewport({width,height});
        await page.select('.layout-choice',layout);
        if(layout==='grid' && await page.$eval('#open-cart',el=>!!el.getClientRects().length))await page.click('#open-cart');
        await page.waitForSelector('#discount-policy',{visible:true});
        assert.ok(await page.$('#review:disabled'));
        assert.equal(await page.$eval('.discount input',el=>el.value),'15%');
        assert.match(await page.$eval('#sale-cart .total',el=>el.innerText),/Preview.*34[.]00/s);
        assert.ok(await page.$eval('#discount-policy',el=>el.scrollWidth<=el.clientWidth+1));
        if(layout==='grid'){
            await chord('Alt','5');
            await page.waitForSelector('.discount input:focus');
            await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
            await photo('touch-focus');
            console.log('STATE discount',await page.evaluate(()=>['#sale-cart','.discount input','#discount-policy','#sale-cart .total output'].map(s=>{
                const el=document.querySelector(s),r=el.getBoundingClientRect();
                return [s,r.top,r.bottom,el.scrollTop,el.scrollHeight,el.closest('[data-view]')?.dataset.view];
            })));
            for(const selector of ['.discount input','#discount-policy','#sale-cart .total output','#review']){
                assert.ok(await page.$eval(selector,el=>{
                    const r=el.getBoundingClientRect(),cart=document.querySelector('#sale-cart').getBoundingClientRect();
                    return r.top>=cart.top && r.bottom<=Math.min(innerHeight,cart.bottom) && r.height>0;
                }),selector+' should remain visible while correcting a discount');
            }
        }
        await photo('blocked-'+layout);
    }
    await chord('Alt','5');
    assert.equal(await page.$eval('.discount input',el=>el.value.slice(el.selectionStart,el.selectionEnd)),'15%');
    await page.keyboard.sendCharacter('10%');
    await page.waitForSelector('#kb-save:enabled');
    assert.equal(await page.$('.discount input[aria-invalid=true]'),null);
    assert.equal(await page.$eval('#sale-cart .total output',el=>el.innerText),'₹36.00');
    assert.match(await page.$eval('#sale-cart .total',el=>el.innerText),/Total.*36[.]00/s);
    await photo('corrected');
    await chord('Shift','F9');
    await page.waitForFunction(()=>!document.querySelector('.lines').childElementCount && document.activeElement.id==='product-query');
    const sales=await db.collection('sales').find().toArray();
    assert.equal(sales.length,1);
    assert.equal(Number(sales[0].sales_total),36);
    assert.equal(await db.collection('stocklogs').countDocuments(),1);
    assert.equal(await page.$eval('#discount-policy',el=>el.textContent),'');
    console.log('Rejected 15% line and order, Alt+5 replaced with 10%, paid 36 once, scan focus restored');
};
