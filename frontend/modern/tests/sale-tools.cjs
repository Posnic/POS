const assert=require('node:assert/strict');
module.exports=async function saleTools(page,{origin,db}){
    assert.ok(['127.0.0.1','localhost'].includes(new URL(origin).hostname));
    assert.equal(new URL(page.url()).origin,origin);
    const desktop=await page.evaluate(()=>!!window.electronAPI);
    const snap=async name=>{
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/'+name+'.png'});
    };
    await page.goto(origin+'/public/dashboard.html#/sales/new',{waitUntil:'domcontentloaded'});
    const assist='.sale-header-time #ai-assist-launch';
    try{
        await page.waitForSelector(assist,{visible:true,timeout:90000});
    }catch(error){
        await snap('tools-1366');
        throw error;
    }
    await page.waitForFunction(()=>document.querySelectorAll('.wsk-cp-stock .lang_in_stock').length>=2);
    if(process.argv.includes('--quick-stock-owner')){
        await page.waitForSelector('#qs-sale',{visible:true,timeout:10000});
        const widths=await page.evaluate(()=>['#qs-sale','#sales_new_item_name'].map(
            selector=>document.querySelector(selector).offsetWidth));
        console.log('STATE Quick Stock and product widths',widths);
        assert.ok(widths[0]>0 && widths[1]>=230);
    }
    for(const width of desktop?[1366]:[1366,1024,768,390,320,768,1366]){
        if(!desktop)await page.setViewport({width,height:768});
        await page.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));});
        if(width===768)await page.waitForFunction(()=>document.body.classList.contains('toggle-menu'),{timeout:3000});
        const empty=await page.evaluate(()=>{
            const total=document.getElementById('sales_new_grand_total');
            const rect=total.getBoundingClientRect();
            const table=document.querySelector('#sales_new_items_tbody').closest('table');
            return {bottom:Math.ceil(rect.bottom),clear:rect.width>0 && rect.left>=0 &&
                rect.right<=innerWidth+1 && rect.bottom<=innerHeight &&
                total.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2)),
                fits:table.offsetWidth<=table.parentElement.clientWidth+1 && !table.tHead.offsetHeight};
        });
        console.log('STATE empty',width,empty);
        if(!desktop)await snap('empty-'+width);
        assert.ok(empty.clear && empty.fits);
    }
    // Coupon entry belongs on a new sale. Exercise the real field there.
    const input='#sales_coupon_code';
    const more='#sales_coupon_more';
    const focused=selector=>page.waitForFunction(sel=>document.activeElement===document.querySelector(sel),{timeout:5000},selector);
    assert.ok(await page.$eval(input,el=>!el.offsetWidth));
    await page.click(more);
    await focused(input);
    await page.keyboard.press('Escape');
    await focused(more);
    assert.ok(await page.$eval(input,el=>!el.offsetWidth));
    await page.keyboard.down('Alt');
    await page.keyboard.press('Digit7');
    await page.keyboard.up('Alt');
    await focused(input);
    await page.keyboard.type('QA42');
    assert.ok(await page.$eval(input,el=>el.value==='QA42' &&
        parseFloat(getComputedStyle(el.closest('.sales-coupon-box')).outlineWidth)>=2));
    for(let i=0;i<4;i++) await page.keyboard.press('Backspace');
    assert.equal(await page.$eval(input,el=>el.value),'');
    const palettes=await page.evaluate(async()=>{
        const manager=PosnicPro.themeManager;
        const original=manager.getCurrentSettings();
        const luminance=value=>value.match(/[0-9.]+/g).slice(0,3).reduce((sum,n,i)=>{
            const v=Number(n)/255;
            return sum+[.2126,.7152,.0722][i]*(v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
        },0);
        const states=Object.keys(manager.presets).map(preset=>({preset,overrides:{}}));
        states.push({preset:'custom',overrides:{cardBg:'#fff9ed',textPrimary:'#22352b'}});
        try{
            for(const state of states){
                manager.applyTheme(state);
                await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
                await Promise.allSettled(document.querySelector('#sales_coupon_panel').getAnimations({subtree:true})
                    .filter(a=>a instanceof CSSTransition).map(a=>a.finished));
                const field=document.querySelector('#sales_coupon_code');
                const hint=getComputedStyle(field,'::placeholder');
                const fill=getComputedStyle(field.closest('.sales-coupon-box')).backgroundColor;
                const background=luminance(fill);
                const couponContrast=Math.min(...[getComputedStyle(field).color,hint.color].map(color=>{
                    const text=luminance(color);
                    return (Math.max(text,background)+.05)/(Math.min(text,background)+.05);
                }));
                if(!field.offsetWidth || !field.placeholder || Number(hint.opacity)!==1 || couponContrast<4.5)
                    throw Error('Coupon contrast '+couponContrast+' on '+fill+' for '+state?.preset);
            }
            return states.length;
        } finally { manager.applyTheme(original); }
    });
    console.log('STATE sale coupon palettes',palettes);
    await page.keyboard.press('Escape');
    await focused(more);
    const tile=await page.evaluateHandle(()=>[...document.querySelectorAll('.wsk-cp')].find(el=>el.innerText.includes('Croissant')));
    await tile.asElement().click();
    await page.waitForSelector('#sales_new_items_tbody tr[id^="touch_row_"]',{visible:true});
    const branch=await db.collection('branches').findOne({branch_name:'Test Bakery'});
    assert.ok(branch?.license);
    const coupon=await db.collection('coupons').insertOne({
        code:'QA42',branch_id:branch._id,license:branch.license,active:true,type:'percent',value:10,
        usage_limit:1,per_customer_limit:0,times_used:0,min_spend:0,max_discount:0
    });
    await page.$eval(more,el=>el.scrollIntoView({block:'center'}));
    await snap('coupon-closed');
    await page.click(more);
    await focused(input);
    await page.keyboard.type('QA42');
    await snap('coupon-open');
    const total=()=>page.$eval('#sales_new_grand_total',el=>el.textContent.trim());
    const beforeCoupon=await total();
    await page.click('#sales_coupon_apply');
    await page.waitForSelector('#sales_coupon_clear',{visible:true,timeout:8000});
    assert.ok(await page.$eval('#sales_coupon_applied',el=>el.innerText.includes('QA42')));
    assert.notEqual(await total(),beforeCoupon);
    assert.ok(await page.$eval(more,el=>!el.offsetWidth));
    await snap('coupon-applied');
    await page.click('#sales_coupon_clear');
    await focused(more);
    assert.equal(await total(),beforeCoupon);
    assert.ok(await page.$eval(input,el=>!el.offsetWidth));
    assert.equal(await db.collection('coupon_redemptions').countDocuments({coupon_id:coupon.insertedId}),0);
    console.log('STATE More and Alt+7, preview, removal and no redemption');
    await page.click(more);
    for(const width of desktop?[1366]:[1366,1024,768,390,320]){
        if(!desktop)await page.setViewport({width,height:768});
        await page.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));});
        const layout=await page.evaluate(()=>{
            const total=document.getElementById('sales_new_grand_total').getBoundingClientRect();
            const rects=[...document.querySelectorAll('#ai-assist-launch,#posnic-desktop-fab .fab-btn')].filter(el=>el.offsetWidth);
            const inputs=['sales_new_item_name','sales_new_customer_name'].map(id=>{
                const el=document.getElementById(id);
                const r=el.getBoundingClientRect();
                return {width:Math.round(r.width),usable:r.left>=0 && r.right<=innerWidth+1 &&
                    document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===el};
            });
            return {inputs,left:Math.round(total.left),right:Math.round(total.right),
                clear:total.width>0 && total.left>=0 && total.right<=innerWidth+1 &&
                    total.bottom<=innerHeight && document.getElementById('sales_new_grand_total')
                        .contains(document.elementFromPoint(total.x+total.width/2,total.y+total.height/2)),
                amount:document.getElementById('sales_new_grand_total').textContent,
                reachable:rects.every(el=>{
                    const r=el.getBoundingClientRect();
                    return r.left>=0 && r.right<=innerWidth+1 && r.height>=44 && r.width>=44 &&
                        r.bottom<=total.top && el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
                }),controls:rects.length};
        });
        console.log('STATE tools',width,JSON.stringify(layout));
        for(const [name,selector] of [['Pay','#edit_style_button .btn-success-rgba'],['Apply','#sales_coupon_apply']]){
            const action=await page.evaluateHandle(sel=>[...document.querySelectorAll(sel)].find(b=>b.offsetWidth),selector);
            const checkContrast=async state=>{
                const ratio=await action.evaluate(async button=>{
                    await new Promise(resolve=>requestAnimationFrame(resolve));
                    await Promise.allSettled(button.getAnimations().filter(a=>a instanceof CSSTransition).map(a=>a.finished));
                    const label=[...button.querySelectorAll('lang,span')].find(el=>el.offsetWidth && el.textContent.trim()) || button;
                    function luminance(color){
                        const [r,g,b,a=1]=color.match(/[0-9.]+/g).map(Number);
                        if(a!==1)throw Error('Expected opaque checkout colors');
                        const linear=[r,g,b].map(channel=>channel/255).map(c=>c<=0.04045?c/12.92:((c+0.055)/1.055)**2.4);
                        return linear[0]*0.2126+linear[1]*0.7152+linear[2]*0.0722;
                    }
                    const fg=luminance(getComputedStyle(label).color);
                    const bg=luminance(getComputedStyle(button).backgroundColor);
                    return (Math.max(fg,bg)+0.05)/(Math.min(fg,bg)+0.05);
                });
                console.log('STATE',name,'contrast',width,state,ratio);
                assert.ok(ratio>=4.5);
            };
            await page.mouse.move(width/2,1);
            await checkContrast('rest');
            await action.asElement().hover();
            await checkContrast('hover');
            await page.mouse.move(width/2,1);
            await action.dispose();
        }
        await snap('tools-'+width);
        assert.ok(layout.reachable && layout.clear);
        assert.ok(layout.controls>=1);
        assert.equal(Number(layout.amount),40);
        assert.ok(layout.inputs.every(input=>input.usable),JSON.stringify(layout));
        assert.ok(layout.inputs[0].width>=230);
        if(width<768){
            const pay=await page.evaluate(()=>{
                const button=[...document.querySelectorAll('#edit_style_button .btn-success-rgba')].find(b=>b.offsetWidth);
                if(!button)return null;
                const r=button.getBoundingClientRect();
                return {bottom:r.bottom,visible:[r.y+3,r.bottom-3].every(y=>button.contains(document.elementFromPoint(r.x+r.width/2,y)))};
            });
            console.log('STATE narrow Pay',width,pay);
            if(width<576){
                const line=await page.$eval('#sales_new_items_table tr[id^="touch_row_"]',row=>{
                    const cells=[...row.cells].filter(c=>c.offsetWidth);
                    const rects=cells.map(c=>c.getBoundingClientRect());
                    return {
                        count:cells.length,
                        labels:cells.filter(c=>c.dataset.cartLabel).length,
                        fits:rects.every(r=>r.left>=0 && r.right<=innerWidth+1),
                        clipped:cells.filter(c=>c.scrollWidth>c.clientWidth+1).map(c=>c.cellIndex),
                        overlap:rects.some((r,i)=>rects.slice(i+1).some(b=>
                            Math.min(r.right,b.right)>Math.max(r.left,b.left)+1 &&
                            Math.min(r.bottom,b.bottom)>Math.max(r.top,b.top)+1))
                    };
                });
                console.log('STATE basket',width,JSON.stringify(line));
                assert.deepEqual(line,{count:8,labels:4,fits:true,clipped:[],overlap:false});
            }
            assert.ok(pay?.visible);
            const customerFit=await page.$eval('#sales_new_customer_name',el=>{
                const css=getComputedStyle(el);
                const ctx=document.createElement('canvas').getContext('2d');
                ctx.font=css.fontWeight+' '+css.fontSize+' '+css.fontFamily;
                const available=el.clientWidth-parseFloat(css.paddingLeft)-parseFloat(css.paddingRight);
                return {available,required:Math.ceil(ctx.measureText('Walk-in Customer').width)};
            });
            console.log('STATE customer width',width,customerFit);
            assert.ok(customerFit.available>=customerFit.required);
            const toggle='#sale-browse-toggle';
            const labels=await page.$eval(toggle,b=>{
                const text=b.querySelector('lang');
                const saved=text.textContent;
                const customer=document.querySelector('#sales_new_customer_name');
                const owner=b.parentElement;
                const dir=owner.getAttribute('dir');
                try {
                    return ['Products','Produktkatalog durchsuchen','المنتجات'].map((word,index)=>{
                        owner.dir=index===2?'rtl':'ltr';
                        text.textContent=word;
                        const r=b.getBoundingClientRect(), c=customer.getBoundingClientRect();
                        const range=document.createRange();
                        range.selectNodeContents(text);
                        return {lines:range.getClientRects().length, width:Math.round(r.width),
                            fits:r.left>=0 && r.right<=innerWidth+1 && b.scrollWidth<=b.clientWidth+1 &&
                                c.width>=90 && c.top<r.bottom && c.bottom>r.top && (c.right<=r.left || r.right<=c.left)};
                    });
                } finally {
                    text.textContent=saved;
                    if(dir===null)owner.removeAttribute('dir');
                    else owner.setAttribute('dir',dir);
                }
            });
            console.log('STATE browse labels',width,JSON.stringify(labels));
            assert.equal(labels[0].lines,1);
            assert.ok(labels.every(label=>label.fits));
            const start=await page.$eval(toggle,b=>b.getBoundingClientRect().left);
            await page.focus(toggle);
            await page.keyboard.press('Enter');
            await page.waitForSelector('#defaultTabJustified',{visible:true,timeout:4000});
            assert.equal(await page.$eval(toggle,b=>b.getAttribute('aria-expanded')),'true');
            assert.ok(await page.$eval(toggle,(b,x)=>Math.abs(b.getBoundingClientRect().left-x)<2,start));
            assert.ok(await page.$$eval('#defaultTabJustified .nav-link',links=>links.every(el=>{
                const r=el.getBoundingClientRect();
                return !r.width || (r.left>=0 && r.right<=innerWidth+1 && r.height>=44);
            })));
            await snap('browse-'+width);
            await page.click(toggle);
            await page.waitForSelector('#defaultTabJustified',{hidden:true,timeout:4000});
            assert.equal(Number(await page.$eval('#sales_new_grand_total',el=>el.innerText)),40);
        }
        if(width<=768 || desktop){
            await page.click('#sales_new_item_name');
            // Type enough characters without Enter to exercise the scanner threshold.
            await page.keyboard.type('Croiss');
            await page.waitForFunction(()=>[...document.querySelectorAll('.autocomplete-suggestion')]
                .some(el=>el.offsetWidth && el.textContent.includes('Croissant')),{timeout:10000});
            await page.keyboard.press('Escape');
            await page.keyboard.down('Control');
            await page.keyboard.press('a');
            await page.keyboard.up('Control');
            await page.keyboard.press('Backspace');
            await page.click('#sales_new_customer_name');
            await page.waitForSelector('#sales_customer_add_new',{visible:true,timeout:5000});
            await page.keyboard.press('Escape');
            await page.waitForSelector('#sales_customer_search',{hidden:true,timeout:5000});
            assert.equal(await page.$eval('#sales_new_grand_total',el=>Number(el.textContent)),40);
        }
    }
    if(!desktop){
        await page.mouse.move(30,190);
        await page.setViewport({width:1366,height:768});
        await page.waitForFunction(()=>document.querySelector('.leftbar').offsetWidth<=65,{timeout:5000});
        const customer=await page.$eval('#sales_new_customer_name',el=>{
            const r=el.getBoundingClientRect();
            return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===el;
        });
        assert.ok(customer,'returning to desktop must not cover customer search');
        await page.mouse.move(610,300);
    }
    if(desktop)assert.ok(await page.$eval('#posnic-desktop-fab',el=>el.hidden));
    await page.focus(assist);
    await page.keyboard.press('Enter');
    await page.waitForSelector('#ai-assist-chat',{visible:true,timeout:7000});
    await page.keyboard.press('Escape');
    await page.waitForSelector('#ai-assist-chat',{hidden:true,timeout:7000});
    if(desktop){
        await page.focus('#sales_new_item_name');
        await page.keyboard.type('PNSELL1-00000000-0000-4000-8000-000000000154');
        await page.keyboard.press('Enter');
        await page.waitForSelector('#classic-salesperson .seller-trigger.assigned',{visible:true});
    }
    if(!desktop){
        await page.mouse.move(25,175);
        await page.waitForFunction(()=>document.querySelector('.leftbar').offsetWidth>250,{timeout:4000});
    }
    const recovery = process.argv.includes('--preview-recovery');
    if (recovery) await page.evaluate(() => {
        // Simulate a missing printer renderer without creating a print job.
        window.previewAttempts = 0;
        const printer = {previewReceipt: async () => {
            window.previewAttempts++;
            throw new Error('No receipt frame');
        }};
        if (!window.electronAPI) window.electronAPI = {printer};
    });
    await page.focus('#sales_new_item_name');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#tendered_amount:focus');
    if (recovery) {
        const retry = '.tender-preview-recovery button';
        for (let attempt=1; attempt<=2; attempt++) {
            await page.waitForSelector(retry,{visible:true,timeout:45000});
            await page.waitForFunction(()=>document.querySelector('#tender_receipt_preview iframe')
                ?.contentDocument?.body?.innerText.includes('40.00'));
            assert.equal(await db.collection('sales').countDocuments(),0);
            assert.equal(await page.$eval('#sales_new_grand_total',el=>Number(el.textContent)),40);
            if (!desktop) assert.equal(await page.evaluate(()=>window.previewAttempts),attempt);
            if (attempt===1) {
                await page.focus(retry);
                await page.keyboard.press('Enter');
                await page.waitForSelector('#tendered_amount:focus');
            }
        }
        console.log('STATE browser receipt fallback, retry, amount and zero postings');
    } else await page.waitForFunction(()=>{
        const host=document.querySelector('#tender_receipt_preview');
        const image=host?.querySelector('.tender-receipt-thermal');
        return window.electronAPI?.printer?.previewReceipt ? image?.naturalHeight>0 :
            host?.querySelector('iframe')?.contentDocument?.body?.innerText.length>20;
    },{timeout:45000});
    await page.waitForFunction(()=>![...document.querySelectorAll('.leftbar [aria-describedby]')]
        .some(el=>document.getElementById(el.getAttribute('aria-describedby'))?.matches('.tooltip.show')),{timeout:3000});
    await snap('tools-payment');
    assert.equal(await page.$eval('.leftbar',el=>getComputedStyle(el).visibility),'hidden');
    assert.equal(await db.collection('sales').countDocuments(),0);
    const close = '#infobar-settings-sidebar-tender-details button.infobar-tender-close:not(.table-selection-close)';
    const hit = await page.$eval(close, button => {
        const r = button.getBoundingClientRect();
        const bar = document.querySelector('.posnic-titlebar')?.getBoundingClientRect().bottom || 0;
        return {bar, top:r.top, height:r.height, width:r.width, usable:
            [r.top+3,r.top+r.height/2,r.bottom-3].every(y=>button.contains(document.elementFromPoint(r.left+r.width/2,y)))};
    });
    console.log('STATE payment close',JSON.stringify(hit));
    assert.ok(hit.top>=hit.bar && hit.height>=44 && hit.width>=44 && hit.usable);
    if (recovery) await page.click(close);
    else {
        await page.focus(close);
        await page.keyboard.press('Enter');
    }
    // The tender panel stays mounted offscreen between uses.
    await page.waitForFunction(()=>{
        const input=document.getElementById('sales_new_item_name');
        const r=input.getBoundingClientRect();
        return !document.querySelector('#infobar-settings-sidebar-tender-details.sidebarview') &&
            document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===input;
    },{timeout:12000});
    assert.equal(await db.collection('sales').countDocuments(),0);
    assert.equal(await page.$eval('#sales_new_grand_total',el=>Number(el.textContent)),40);
    if(!desktop){
        await page.mouse.move(30,180);
        await page.waitForFunction(()=>document.querySelector('.leftbar').offsetWidth>250,{timeout:4000});
        await page.mouse.move(650,300);
    }
    await page.evaluate(()=>location.hash='#/dashboard');
    await page.waitForSelector('body > #ai-assist-launch',{visible:true,timeout:7000});
    if(desktop){
        await page.waitForSelector('body > #posnic-desktop-fab .fab-btn',{visible:true,timeout:6000});
        await page.click('body > #posnic-desktop-fab .fab-btn');
        await page.waitForSelector('#posnic-desktop-menu',{visible:true,timeout:5000});
        await page.keyboard.press('Escape');
    }
    console.log('STATE menu keyboard, tender focus, controls restored and zero postings');
};
