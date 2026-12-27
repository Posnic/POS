const assert=require('node:assert/strict');

// Synthetic local Test Bakery only. Never send a print job or a receipt.
module.exports=async(page,fixture)=>{
    // Keep the catalogue request pending while the cashier enters cash.
    const slow=process.argv.includes('--slow-shelf');
    const deferred=[];
    if(slow){
        await page.setRequestInterception(true);
        page.on('request',request=>{
            if(new URL(request.url()).pathname==='/items/onlineSalesItemsAjaxLists')deferred.push(request);
            else request.continue().catch(()=>{});
        });
    }
    await require('./hold-retry.cjs')(page,fixture,false);
    assert.match(new URL(page.url()).origin,/^http:\/\/(localhost|127\.0\.0\.1):\d+$/);
    const sales=fixture.db.collection('sales');
    const held=await sales.findOne({});
    assert.equal(held.sale_process,'Hold');
    assert.equal(held.dine_type,'');
    const available=async()=>(await fixture.db.collection('items').findOne({name:'Croissant'})).available_quantity;
    const before=await available();
    const reviewLocale=process.argv.find(arg=>arg.startsWith('--review-locale='))?.split('=')[1];
    if(reviewLocale){
        assert.ok(['ta','de','ar'].includes(reviewLocale));
        await page.evaluate(code=>localStorage.setItem('language_code',code),reviewLocale);
        await page.reload({waitUntil:'domcontentloaded'});
        await page.waitForFunction(code=>document.documentElement.lang===code &&
            Number(document.querySelector('#grand_total')?.value)===40,{timeout:45000},reviewLocale);
    }
    await page.focus('#sales_new_item_name');
    await page.keyboard.press('Enter');
    await page.waitForFunction(()=>document.activeElement.id==='tendered_amount');
    const preview=await page.waitForFunction(()=>{
        const box=document.querySelector('#tender_receipt_preview');
        const image=box?.querySelector('.tender-receipt-thermal');
        if(image?.naturalHeight)return {width:image.naturalWidth,height:image.naturalHeight};
        const text=box?.querySelector('iframe')?.contentDocument?.body?.innerText;
        return text?.includes('Croissant') && {text};
    },{timeout:35000});
    const receipt=await preview.jsonValue();
    if(receipt.text){
        assert.doesNotMatch(receipt.text,/Dine-in|Take away/i);
        assert.match(receipt.text,/40\.00/);
    }else assert.ok(receipt.width>0&&receipt.height>0);
    assert.equal(await page.evaluate(()=>PosnicPro.tenderReceipt.cartData({}).dine_type),'');
    assert.equal(await page.evaluate(()=>document.activeElement.id),'tendered_amount');
    if(slow){
        assert.ok(deferred.length);
        assert.equal(await page.$$('#sales_new_productList > .loadingSpinner').then(nodes=>nodes.length),1);
        const accessible=()=>page.$eval('#tendered_amount',input=>{
            const rect=input.getBoundingClientRect();
            return document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2)===input;
        });
        assert.ok(await accessible(),'The catalogue overlay must not cover cash entry');
        await page.click('#tendered_amount');
        await Promise.all(deferred.splice(0).map(request=>request.continue()));
        await page.waitForSelector('#sales_new_productList > .loadingSpinner',{hidden:true});
        assert.ok(await accessible());
        assert.equal(await page.evaluate(()=>document.activeElement.id),'tendered_amount');
        console.log('STATE cash entry reachable while catalogue pending and after refresh');
    }
    if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/tender.png'});
    if(process.argv.includes('--hold-labels')){
        // Synthetic method names only. The normal renderer owns selection and layout.
        await page.evaluate(()=>{
            PosnicPro.configPaymentType=['Cash','Geschäftskundenüberweisung','بطاقة مصرفية','பரிசு அட்டை','信用卡']
                .map(payment_value=>({payment_value,enabled:true}));
            PosnicPro.sales.showPaymentMode();
        });
        for(const width of [1366,1024,960]){
            await page.setViewport({width,height:768});
            await page.evaluate(async()=>{
                await document.fonts.ready;
                document.getElementById('payment_id').scrollIntoView({block:'center',behavior:'instant'});
                await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
            });
            const modes=await page.evaluate(()=>{
                const group=document.getElementById('payment_id'),bounds=group.getBoundingClientRect();
                return [...group.querySelectorAll('.btn-payment-mode')].map(button=>{
                    const box=button.getBoundingClientRect(),range=document.createRange();
                    range.selectNodeContents(button);
                    const text=range.getBoundingClientRect();
                    return [Math.round(box.height),text.top>=box.top-1 && text.bottom<=box.bottom+1 &&
                        text.left>=box.left-1 && text.right<=box.right+1,
                        box.left>=bounds.left-1 && box.right<=bounds.right+1,
                        button.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2))];
                });
            });
            console.log('STATE payment mode labels',width,modes);
            if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/methods-'+width+'.png'});
            assert.equal(modes.length,5);
            assert.ok(modes.every(([height,inside,fits,hit])=>height>=44 && inside && fits && hit));
        }
        // More than nine tenders must be reachable without activating them.
        await page.evaluate(()=>{
            for(let i=6;i<=12;i++)PosnicPro.configPaymentType.push({payment_value:'Voucher '+i,enabled:true});
            PosnicPro.sales.showPaymentMode();
            document.querySelector('#tendered_amount').focus();
        });
        const state=()=>page.evaluate(()=>{
            const buttons=[...document.querySelectorAll('#payment_id label.btn-payment-mode')];
            return [buttons.length,buttons.indexOf(document.activeElement),
                buttons.findIndex(b=>b.querySelector('input:checked')),
                buttons.findIndex(b=>b.getAttribute('aria-pressed')==='true'),
                buttons.filter(b=>b.tabIndex===0).length];
        });
        await page.keyboard.down('Alt');
        try{await page.keyboard.press('9');}finally{await page.keyboard.up('Alt');}
        console.log('STATE focus ninth',await state());
        assert.deepEqual(await state(),[12,8,0,0,1]);
        await page.keyboard.press('ArrowRight');
        assert.deepEqual(await state(),[12,9,0,0,1]);
        await page.keyboard.press('Home');
        assert.deepEqual(await state(),[12,0,0,0,1]);
        await page.keyboard.press('End');
        assert.deepEqual(await state(),[12,11,0,0,1]);
        const selectedName=()=>page.$eval('#tendered_payment_method',node=>node.textContent.trim());
        assert.equal(await selectedName(),'Cash');
        const last=await page.evaluate(()=>{
            const style=getComputedStyle(document.activeElement);
            return [style.outlineStyle,parseFloat(style.outlineWidth),document.activeElement.getBoundingClientRect().top];
        });
        console.log('STATE keyboard focus outline',last);
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/focus-last.png'});
        assert.ok(last[0]!=='none' && last[1]>=2);
        await page.keyboard.press('ArrowUp');
        assert.ok(await page.evaluate(()=>document.activeElement.getBoundingClientRect().top)<last[2]);
        await page.keyboard.press('ArrowDown');
        assert.deepEqual(await state(),[12,11,0,0,1]);
        await page.keyboard.press('Space');
        console.log('STATE selected last',await state());
        assert.deepEqual(await state(),[12,-1,11,11,1]);
        assert.ok(await page.$('#tendered_amount:focus'));
        for(let i=0;i<10 && (await state())[1]===-1;i++)await page.keyboard.press('Tab');
        assert.deepEqual(await state(),[12,11,11,11,1]);
        await page.keyboard.press('ArrowLeft');
        await page.keyboard.press('Enter');
        assert.deepEqual(await state(),[12,-1,10,10,1]);
        assert.ok(await page.$('#tendered_amount:focus'));
        console.log('STATE Tab restored selection and Enter changed method only');
        const targets=()=> {
            const hits=['#save_btn','.cancel-save-hide-show .infobar-tender-close','#payment_id label:focus'].map(selector=>{
                const button=document.querySelector(selector);
                if(!button)return false;
                const box=button.getBoundingClientRect();
                return [box.top+2,box.bottom-2].every(y=>button.contains(document.elementFromPoint(box.x+box.width/2,y)));
            });
            return hits;
        };
        for(const width of [1366,1024]){
            await page.setViewport({width,height:768});
            await page.evaluate(()=>document.querySelector('#tendered_amount').scrollIntoView({block:'center',behavior:'instant'}));
            await page.keyboard.down('Alt');
            try{await page.keyboard.press('1');}finally{await page.keyboard.up('Alt');}
            for(const key of ['End','Home']){
                await page.keyboard.press(key);
                await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
                const hits=await page.evaluate(targets);
                console.log('STATE payment controls',width,key,hits);
                if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/controls-'+width+'-'+key+'.png'});
                assert.deepEqual(hits,[true,true,true]);
                assert.equal(await selectedName(),'Voucher 11');
                assert.deepEqual(await state(),[12,key==='End'?11:0,10,10,1]);
            }
        }
        assert.deepEqual(await sales.findOne({_id:held._id}),held);
        assert.equal(await available(),before);
        return;
    }
    const amountMismatch=process.argv.includes('--hold-amount-mismatch');
    const precisionMismatch=process.argv.includes('--hold-precision-mismatch');
    const currencyMismatch=precisionMismatch || process.argv.includes('--hold-currency-mismatch');
    if(process.argv.includes('--hold-stale') || amountMismatch || currencyMismatch){
        // The displayed amount can go stale without changing the order revision.
        if(amountMismatch)await page.$eval('#grand_total',el=>{el.value='39.99';});
        // A second operator changes the held order without changing its value.
        const changed=new Date(Math.max(Date.now(),Number(held.updated_date)+1000));
        const paidElsewhere=process.argv.includes('--hold-already-paid');
        if(currencyMismatch){
            const branch=fixture.db.collection('branches');
            assert.equal(held.currencyCode,'INR');
            const result=await branch.updateOne({branch_name:'Test Bakery'},{$set:{currency:precisionMismatch?'INR':'KWD',currencyCode:precisionMismatch?'INR':'KWD',currencyDigits:3}});
            assert.equal(result.matchedCount,1);
        }else if(!amountMismatch)await sales.updateOne({_id:held._id},{$set:{sales_description:'Collect tomorrow',updated_date:changed,
            ...(paidElsewhere?{payment_status:'Paid',sale_process:'Edit',payment_pending:0,paid_amount:held.sales_total}:{})}});
        const expected=await sales.findOne({_id:held._id});
        const register=fixture.db.collection('cashregister');
        const payments=async()=>register.find({},{projection:{register_sales:1,parked_checkout_locks:1}}).toArray();
        const previous=await payments();
        const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales/'+held._id &&
            r.request().method()==='PUT',{timeout:15000});
        await page.keyboard.press('Enter');
        const reply=await response;
        console.log('STATE stale hold',reply.status(),(await sales.findOne({_id:held._id})).payment_status);
        assert.equal(reply.status(),409);
        const refusal=(await reply.json()).data;
        assert.equal(refusal.code,'hold_changed');
        if(amountMismatch)assert.equal(refusal.amountChanged,true);
        if(currencyMismatch)assert.equal(refusal.currencyChanged,true);
        const prompt='#changed-hold[open]';
        await page.waitForSelector(prompt+' button:first-child:focus',{visible:true,timeout:8000});
        if(amountMismatch){
            assert.equal(await page.$eval('#changed-hold-title',el=>el.textContent),'Total pending review');
            assert.deepEqual(await page.$$eval('#changed-hold-totals dd',els=>els.map(el=>el.textContent)),['39.99','40.00']);
        }else assert.equal(await page.$('#changed-hold-totals'),null);
        if(currencyMismatch){
            await page.setViewport({width:360,height:680});
            if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/currency.png'});
            assert.deepEqual(await page.$$eval('#changed-hold-currency dd',els=>els.map(el=>el.textContent)),
                precisionMismatch?['INR · 0.00','INR · 0.000']:['INR','KWD']);
            assert.equal(await page.$eval('#changed-hold-title',el=>el.innerText),precisionMismatch?'Currency · Format':'Currency · Read only');
            assert.match(await page.$eval('#changed-hold-status',el=>el.innerText),/Not saved · Unpaid/);
            assert.ok(await page.$eval(prompt,el=>el.scrollWidth<=el.clientWidth));
        }
        const exitLabel=paidElsewhere||currencyMismatch?'Sales history':
            await page.evaluate(()=>PosnicPro.i18n.t('lang_reload','Reload'));
        assert.equal(await page.$eval(prompt+' button:last-child',el=>el.textContent),exitLabel);
        assert.ok(await page.$eval(prompt+' button:first-child',el=>parseFloat(getComputedStyle(el).outlineWidth)>=2));
        assert.equal(await page.$('.toast-error'),null);
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/stale.png'});
        let attempts=0;
        page.on('request',r=>{if(new URL(r.url()).pathname==='/sales/'+held._id && r.method()==='PUT')attempts++;});
        await page.keyboard.press('Escape');
        await page.waitForSelector('#changed-hold-review:focus',{visible:true,timeout:6000});
        if(reviewLocale){
            const label=await page.evaluate(()=>PosnicPro.i18n.t('lang_review_changes','Review changes'));
            assert.notEqual(label,'Review changes');
            for(const width of [1366,1024,768,390,320,1920]){
                await page.setViewport({width,height:768});
                await page.evaluate(()=>document.fonts.ready);
                await page.$eval('#changed-hold-review',el=>el.scrollIntoView({block:'center',behavior:'instant'}));
                await new Promise(r=>setTimeout(r,450));
                // A phone hides the menu. Cross the real boot deadline while
                // the operator is reviewing a bill, without dismissing overlays.
                if(width===390){
                    const remaining=await page.evaluate(()=>Math.max(0,16000-performance.now()));
                    await new Promise(r=>setTimeout(r,remaining));
                    assert.equal(await page.$('#posnic_boot_help'),null);
                }
                const geometry=await page.evaluate(()=>{
                    const view=sel=>document.querySelector(sel);
                    const button=view('#changed-hold-review'),table=view('#paymentdisplay');
                    const box=button.getBoundingClientRect();
                    const total=view('#pay_total_hide').getBoundingClientRect();
                    return {label:button.textContent, width:box.width, height:box.height, totalEnd:total.right,
                        inside:total.left>=0 && total.right<=innerWidth+1 && box.left>=0 && box.right<=innerWidth+1,
                        overflow:Math.max(table.scrollWidth-table.clientWidth,button.scrollWidth-button.clientWidth),
                        reachable:button.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2))};
                });
                console.log('STATE review layout',reviewLocale,width,JSON.stringify(geometry));
                if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/review-'+width+'.png'});
                assert.equal(geometry.label,label);
                assert.ok(geometry.inside && geometry.reachable && geometry.overflow<=1 && geometry.height>=44);
            }
        }
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/review.png'});
        await page.keyboard.press('Enter');
        await page.waitForSelector(prompt+' button:first-child:focus',{visible:true,timeout:6000});
        await page.keyboard.press('Tab');
        assert.ok(await page.$eval(prompt+' button:last-child',el=>el===document.activeElement));
        if(paidElsewhere||currencyMismatch){
            await page.keyboard.press('Enter');
            await page.waitForFunction(()=>location.hash==='#/sales' && !document.querySelector('#changed-hold[open]'));
            await page.waitForSelector('#sales',{visible:true,timeout:20000});
        }else{
            await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded',timeout:45000}),page.keyboard.press('Enter')]);
            if(amountMismatch)await page.waitForFunction(()=>Number(document.querySelector('#grand_total')?.value)===40,{timeout:45000});
            else await page.waitForFunction(()=>document.querySelector('#sales_description')?.value==='Collect tomorrow',{timeout:45000});
        }
        if(currencyMismatch){
            // A bookmarked link must not briefly expose a repriced cart or tender.
            await page.evaluate(id=>{location.hash='#/sales/'+id+'/hold';},String(held._id));
            await page.waitForSelector(prompt+' button:last-child:focus',{visible:true,timeout:25000});
            assert.equal(await page.$('[id^=touchsale_item_qty]'),null);
            assert.equal(await page.$('#changed-hold-review'),null);
            assert.equal(await page.$eval('#paymentdisplay',el=>el.getClientRects().length),0);
            assert.equal(await page.$eval(prompt+' button:first-child',el=>el.hidden),true);
            assert.doesNotMatch(await page.$eval(prompt,el=>el.innerText),/Discard unsaved/);
            assert.equal(await page.$eval('#changed-hold-status',el=>el.innerText),'Parked · Unpaid');
            assert.deepEqual(await page.$$eval('#changed-hold-currency dd',els=>els.map(el=>el.textContent)),
                precisionMismatch?['INR · 0.00','INR · 0.000']:['INR','KWD']);
            if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/direct.png'});
            await page.keyboard.press(precisionMismatch?'Enter':'Escape');
            await page.waitForFunction(()=>location.hash==='#/sales' && !document.querySelector('#changed-hold[open]'));
            await page.waitForSelector('#sales',{visible:true,timeout:20000});
            console.log('STATE direct hold refused before cart, history restored');
        }
        assert.equal(attempts,0);
        console.log('STATE recovery without replay',paidElsewhere||currencyMismatch?'history':'reload');
        assert.deepEqual(await sales.findOne({_id:held._id}),expected);
        assert.deepEqual(await payments(),previous);
        assert.equal(await available(),before);
        console.log('STATE stale hold preserved, no payment or stock changes');
        return;
    }
    await page.keyboard.press('Enter');
    let sale;
    for(let i=0;i<100;i++){
        sale=await sales.findOne({_id:held._id});
        if(sale?.payment_status==='Paid')break;
        await new Promise(resolve=>setTimeout(resolve,150));
    }
    assert.equal(sale.payment_status,'Paid');
    assert.equal(sale.dine_type,'');
    assert.equal(sale.salesperson_credit.id,held.salesperson_credit.id);
    assert.equal(Number(sale.sales_total),Number(held.sales_total));
    assert.equal(await sales.countDocuments(),1);
    assert.equal(await available(),before);
    console.log('STATE retail receipt and Enter settlement passed',receipt.width||'HTML',receipt.height||'',before);
};
