const assert=require('node:assert/strict');
const root='#newsalespage';
const primary=root+' .sale-done-primary';

exports.start=async(page,capture)=>{
    await page.waitForSelector('#workspace-layout',{timeout:9000});
    if(process.env.CHECK_WORKSPACE_ENTRY==='signup'){
        assert.ok(await page.$('.posnic-workspace'),'New shop starts in Modern before any picker action');
        assert.equal(await page.$('#workspace-invitation:not([hidden])'),null);
        await capture('signup');
    }else{
        await page.click('#themelink');
        await page.locator('#workspace-layout [value=modern]').setTimeout(5000).click();
    }
    await page.waitForSelector('.posnic-workspace #sales_new_item_name',{visible:true});
    if(process.env.DONE_REDUCED==='1')
        await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);
    if(process.env.CHECK_RAIL==='1') await require('./workspace.cjs').rail(page,capture);
    await capture('ready-modern');
    if(process.env.CHECK_RAIL==='1') await exports.checkoutBounds(page,'empty');
};

exports.checkoutBounds=async(page,state)=>{
    const bounds=await page.evaluate(()=>{
        const result={};
        for(const selector of ['#sales_new_item_name','#sales_new_grand_total','#paymentdisplay a.change-pay-text']){
            const node=document.querySelector(selector);
            const {left,right,top,bottom,width,height}=node.getBoundingClientRect();
            result[selector]={bottom,visible:width>0 && height>0 && left>=0 && right<=innerWidth &&
                top>=0 && bottom<=innerHeight && getComputedStyle(node).visibility==='visible'};
        }
        return result;
    });
    console.log('Checkout bounds',state,JSON.stringify(bounds));
    for(const [key,value] of Object.entries(bounds)) assert.ok(value.visible,state+' '+key+' outside viewport');
};

async function stable(page){
    await page.evaluate(async()=>{
        await document.fonts.ready;
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    });
    await page.waitForFunction(()=>!document.querySelector('#infobar-settings-sidebar-tender-details')
        .getAnimations().some(a=>a.playState==='running'),{timeout:5000});
}

exports.check=async(page,capture,sale,db)=>{
    const active=await page.evaluate(()=>document.activeElement.classList.contains('sale-done-primary'));
    assert.ok(active,'New sale takes focus');
    assert.equal(await page.$eval(root+' .sale-done-reference bdi',el=>el.textContent),sale.sales_id);
    assert.ok(await page.$eval('#tendered_amount',el=>el.readOnly));
    assert.ok(await page.$eval('#render_amount',el=>el.inert && !el.offsetWidth));
    const reduced=process.env.DONE_REDUCED==='1';
    const timer=()=>page.evaluate(()=>!!PosnicPro.sales.saleDoneTimer._timer);
    console.log('Completion',JSON.stringify({timer:await timer(),reduced,active}));
    assert.equal(await timer(),!reduced);
    assert.equal(await page.$eval('#completed_wallet bdi',el=>el.innerText),'15.00');
    assert.equal(await page.$eval('#tendered_payment',el=>el.innerText),'25.00');
    await page.keyboard.press('Tab');
    assert.ok(await page.evaluate(()=>document.activeElement.matches('.printSalesReceipt')));
    assert.equal(await timer(),false);
    // Only the dispatch boundary is observed. No printer, SMS or mail is called.
    await page.evaluate(()=>{
        window.paperChoices=[];
        const view=PosnicPro.sales.view;
        view.printSale=function(id,kind,kot,layout){
            window.paperChoices.push({id,kind,layout:layout||'default'});
            view._layoutOverride=null;
        };
    });
    async function layout(name){
        await stable(page);
        const result=await page.$eval(root,el=>{
            const buttons=Array.from(el.querySelectorAll('.sale-done-actions .btn'))
                .filter(b=>b.offsetWidth).map(b=>{
                    const r=b.getBoundingClientRect();
                    return {text:b.innerText.trim(),left:Math.round(r.left),right:Math.round(r.right),
                        height:Math.round(r.height),bottom:Math.round(r.bottom),overflow:b.scrollWidth-b.clientWidth};
                });
            return {buttons,width:innerWidth,height:innerHeight,overflow:el.scrollWidth-el.clientWidth};
        });
        assert.ok(await page.$eval('.tender-close-button',el=>{
            const r=el.getBoundingClientRect();
            return el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
        }),'Close accessible at '+name);
        console.log('Completed sale',name,JSON.stringify(result));
        await capture(name);
        assert.ok(result.overflow<=1 && result.buttons.length>=5);
        assert.ok(result.buttons.every(b=>b.height>=44 && b.left>=0 && b.right<=result.width && b.overflow<=1));
    }
    await layout('paused');
    const initial=page.viewport();
    if(initial && process.env.DONE_PHONE==='1'){
        const contrast=require('./contrast.cjs');
        const original=await page.evaluate(()=>({
            dir:document.documentElement.dir,
            settings:PosnicPro.themeManager.getFromLocal()||{preset:document.documentElement.dataset.theme}
        }));
        const presets=await page.evaluate(()=>Object.keys(PosnicPro.themeManager.presets));
        for(const preset of [...presets,'custom']){
            await page.evaluate(preset=>{
                const rtl=preset==='custom';
                document.documentElement.dir=rtl?'rtl':'ltr';
                PosnicPro.themeManager.applyTheme({preset,overrides:rtl?
                    {primaryColor:'#006455',bodyBg:'#edf5f1',fontSize:17}:{}});
            },preset);
            await stable(page);
            await page.waitForFunction(()=>!document.querySelector('#newsalespage')
                .getAnimations({subtree:true}).some(a=>a instanceof CSSTransition && a.playState==='running'));
            const ratios=[];
            for(const selector of ['.sale-done-primary','.sale-done-reference','#print_receipt_thermal','#print_receipt_a4','.printSalesReceipt']){
                ratios.push(await contrast(page,'#newsalespage '+selector));
            }
            console.log('Completion contrast',preset,Math.min(...ratios),JSON.stringify(ratios));
            if(['dark','custom'].includes(preset)) await layout('receipt-'+preset);
            assert.ok(Math.min(...ratios)>=4.5,preset);
        }
        await page.evaluate(({dir,settings})=>{
            document.documentElement.dir=dir;
            PosnicPro.themeManager.applyTheme(settings);
        },original);
        for(const width of [390,320]){
            await page.setViewport({...initial,width,height:800});
            await layout('phone-'+width);
        }
        const input=await page.createCDPSession();
        await input.send('Emulation.setTouchEmulationEnabled',{enabled:true});
        await page.tap('#print_receipt_a4');
        await page.waitForFunction(()=>window.paperChoices.length===1,{timeout:5000});
        assert.deepEqual(await page.evaluate(()=>window.paperChoices.pop()),
            {id:String(sale._id),kind:'sale',layout:'a4'});
        await input.send('Emulation.setTouchEmulationEnabled',{enabled:false});
        await input.detach();
        console.log('PASS 320px A4 touch dispatch');
        await page.setViewport(initial);
        await page.focus('.printSalesReceipt');
        await stable(page);
    }
    for(const [i,selector] of ['.printSalesReceipt','#print_receipt_thermal','#print_receipt_a4'].entries()){
        if(i) await page.keyboard.press('Tab');
        assert.ok(await page.evaluate(sel=>document.activeElement.matches(sel),selector));
        await page.keyboard.press('Enter');
        await page.waitForFunction(n=>window.paperChoices.length===n,{timeout:5000},i+1);
    }
    const expected=['default','standard','a4'].map(layout=>({id:String(sale._id),kind:'sale',layout}));
    assert.deepEqual(await page.evaluate(()=>window.paperChoices),expected);
    assert.equal(await page.evaluate(()=>location.hash),'#/sales/new');
    await page.focus(primary);
    await page.keyboard.press('Enter');
    await page.waitForFunction(()=>document.activeElement.id==='sales_new_item_name' &&
        !document.querySelector('#infobar-settings-sidebar-tender-details').classList.contains('sidebarview'),
        {timeout:6000});
    await capture('next-sale');
    await page.keyboard.type('5011397027414',{delay:65});
    await page.keyboard.press('Enter');
    await page.waitForFunction(()=>Number(document.querySelector('#sales_new_items_table .cart-qty')?.value)===1);
    await page.keyboard.press('F9');
    await page.waitForFunction(()=>document.querySelector('#save_btn:enabled')?.offsetWidth && !window.jQuery(':animated').length);
    await stable(page);
    assert.ok(await page.evaluate(()=>!document.querySelector('#tendered_amount').readOnly &&
        !document.querySelector('#render_amount').inert && document.querySelector('#completed_wallet').hidden &&
        !document.querySelector('#newsalespage').offsetWidth));
    await capture('next-tender');
    const close='.tender-close-button';
    assert.ok(await page.$eval(close,el=>{
        const r=el.getBoundingClientRect();
        return [[.5,.5],[.25,.25],[.75,.75]].every(([x,y])=>
            el.contains(document.elementFromPoint(r.left+r.width*x,r.top+r.height*y)));
    }),'Close must be clear of window controls');
    await page.click(close);
    await page.waitForFunction(()=>!document.querySelector('#infobar-settings-sidebar-tender-details')
        .classList.contains('sidebarview'),{timeout:5000});
    assert.equal(await db.collection('sales').countDocuments(),1);
    assert.equal(await db.collection('stocklogs').countDocuments(),1);
    console.log('PASS completed bill, receipt dispatches, next scan focus and one movement');
};
