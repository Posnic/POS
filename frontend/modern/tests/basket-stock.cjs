const assert=require('node:assert/strict');

module.exports=async function basketStock(page,db,session){
    const names=['Danish Pastry','Croissant','Sourdough','Cinnamon Roll'];
    const items=db.collection('items');
    const before=await items.find({name:{$in:names}}).toArray();
    assert.equal(before.length,4);
    assert.equal(await db.collection('sales').countDocuments(),0);
    const press=key=>page.keyboard.press(key);
    const remap=process.argv.includes('--cash-key');
    const ctrl=async key=>{
        await page.keyboard.down('Control');
        try{await press(key);}finally{await page.keyboard.up('Control');}
    };
    const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:6000});
    const editCashKey=async()=>{
        await page.keyboard.down('Alt');
        try{await press('/');}finally{await page.keyboard.up('Alt');}
        await wait('#close-guide:focus');
        await press('Tab');await press('Tab');await press('Enter');
        await wait('#key-action:focus');
        await press('Enter');
        await page.keyboard.type('cash received');
        await press('Enter');
        assert.match(await page.$eval('#key-action',el=>el.textContent),/Cash received/);
        await press('Tab');
        await wait('#key-choice:focus');
    };
    if(remap){
        await editCashKey();
        for(const key of ['5','ArrowUp','F2']){
            await press(key);
            assert.ok(await page.$('#key-save:disabled'));
        }
        await ctrl('F8');
        await press('Tab');
        await wait('#key-save:focus');
        await press('Enter');
        await wait('#key-choice:focus');
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/key.png'});
        await press('Escape');
        await page.reload();
        await wait('#product-query:focus');
        await ctrl('F8');
        assert.ok(await page.$('#product-query:focus'));
    }
    await press('F2');
    for(const [i,name] of names.entries()){
        await page.keyboard.sendCharacter(name);
        await press('Enter');
        await page.waitForFunction(n=>document.querySelectorAll('.lines>div').length===n &&
            document.querySelector('#product-query:focus') && document.querySelector('#kb-save:enabled'),
            {timeout:6000},i+1);
    }
    const split=process.argv.includes('--large-split');
    const correct=split && process.argv.includes('--correct-split');
    const count=split || process.argv.includes('--large-count');
    const cash=count || process.argv.includes('--large-cash');
    if(cash || process.argv.includes('--large-cart-text')){
        const viewport=page.viewport();
        const settle=()=>page.evaluate(async()=>{
            await document.fonts.ready;
            await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        });
        const choose=async layout=>{
            assert.deepEqual(await page.select('.layout-choice',layout),[layout]);
            await settle();
            await page.waitForSelector(layout==='grid'?'#review:enabled':'#kb-save:enabled',{visible:true,timeout:3000});
            const rows=await page.$$eval('.lines>div',els=>els.map(el=>el.textContent));
            assert.equal(rows.length,4);
            names.forEach((name,i)=>assert.ok(rows[i].includes(name)));
            assert.match(await page.$eval('.modern-sale .total output',el=>el.textContent),/255/);
        };
        for(const layout of ['grid','modern','keyboard','grid'])await choose(layout);
        await page.setViewport({...viewport,width:320,height:568});
        await page.click('#open-cart');
        const font=await page.$eval('.modern-sale',el=>{
            const key='--theme-font-size-base';
            const prior=el.style.getPropertyValue(key);
            const size=()=>parseFloat(getComputedStyle(el).fontSize);
            const base=size();
            el.style.setProperty(key,base*2+'px');
            return {prior,base,actual:size()};
        });
        await settle();
        assert.equal(font.actual,font.base*2);
        const overflow=await page.$$eval('#sale-cart,#sale-cart *',els=>els.filter(el=>
            el.clientWidth && el.scrollWidth>el.clientWidth+1 && !el.matches('input'))
            .map(el=>[el.id||el.className||el.tagName,el.scrollWidth-el.clientWidth]));
        console.log('STATE enlarged',font,JSON.stringify(overflow));
        for(const [i,selector] of ['.discount input','#review'].entries()){
            await page.focus('#sale-cart '+selector);
            await settle();
            if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/large-'+i+'.png'});
            assert.ok(await page.$eval('#sale-cart '+selector,el=>{
                const r=el.getBoundingClientRect();
                return el.matches(':focus') && r.left>=0 && r.right<=innerWidth &&
                    el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
            }),selector);
        }
        assert.deepEqual(overflow,[]);
        const geometry=await page.$eval('#sale-cart',cart=>{
            const rect=selector=>cart.querySelector(selector).getBoundingClientRect();
            return {
                paired:rect('.discount button').top===rect('.discount button:last-child').top,
                stacked:rect('#review').top>=rect('#hold-sale').bottom,
                readable:rect('.total').top>=0 && rect('#review').bottom<=innerHeight
            };
        });
        assert.deepEqual(geometry,{paired:true,stacked:true,readable:true});
        if(cash){
            await press('Enter');
            await page.waitForSelector('#cash[open] #cash-given:focus',{timeout:5000});
            await page.keyboard.type('3');
            await press('Enter');
            assert.ok(await page.$('#cash-given:focus'));
            assert.ok(await page.$('#confirm:disabled'));
            await page.keyboard.type('00');
            await settle();
            assert.match(await page.$eval('#change-result',el=>el.textContent),/45/);
            const state=await page.$eval('#cash',dialog=>{
                const visible=selector=>{
                    const el=dialog.querySelector(selector);
                    const r=el.getBoundingClientRect();
                    const box=dialog.getBoundingClientRect();
                    return r.left>=box.left && r.right<=box.right && r.top>=box.top && r.bottom<=box.bottom &&
                        el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
                };
                return {width:dialog.scrollWidth-dialog.clientWidth,input:visible('#cash-given'),
                    change:visible('#change-result'),confirm:visible('#confirm')};
            });
            console.log('STATE cash',JSON.stringify(state));
            if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/cash.png'});
            assert.equal(state.width,0);
            assert.ok(state.input && state.change && state.confirm);
            if(split){
                await page.keyboard.down('Shift');
                try{
                    for(let i=0;i<10 && !await page.$('#split-toggle:focus');i++)await press('Tab');
                }finally{await page.keyboard.up('Shift');}
                assert.ok(await page.$('#split-toggle:focus'));
                await press('Enter');
                await page.waitForSelector('#split-panel input:focus',{timeout:3000});
                await press('Tab');
                assert.equal(await page.$eval('#split-panel input:focus',el=>el.closest('label').textContent.trim()),'UPI');
                await page.keyboard.type('50');
                await settle();
                if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/upi.png'});
                await press('Enter');
                assert.ok(await page.$('#cash-given:focus'));
                assert.match(await page.$eval('#split-due',el=>el.textContent),/205/);
                assert.ok(await page.$eval('#split-due',el=>{
                    const value=el.lastElementChild;
                    return value.offsetHeight<=parseFloat(getComputedStyle(value).lineHeight)+1;
                }));
            }
            if(count){
                const branch=await db.collection('branches').findOne();
                const values=[500,200,100,50,20,10,5,2,1,.5,.2,.1];
                await db.collection('denomination').insertMany(values.map(denom_value=>({
                    branch_id:String(branch._id),license:branch.license,denom_value
                })));
                await press('ArrowDown');
                await page.waitForSelector('#cash-count input:focus',{timeout:5000});
                assert.ok(await page.$eval('#cash',dialog=>{
                    const due=dialog.querySelector('dl dd:last-child').getBoundingClientRect();
                    return dialog.scrollWidth<=dialog.clientWidth+1 &&
                        due.bottom<=dialog.querySelector('#change-panel label').getBoundingClientRect().top;
                }));
                const fields='#cash-count input';
                assert.deepEqual(await page.$$eval(fields,els=>els.map(el=>Number(el.dataset.minor)/100)),values);
                for(const [i,value] of values.entries()){
                    if(i)await press('Tab');
                    await settle();
                    const info=await page.evaluate(()=>{
                        const input=document.activeElement;
                        const r=input.getBoundingClientRect();
                        const label=input.closest('label');
                        const text=document.createRange();
                        text.selectNodeContents(label.firstChild);
                        const glyphs=[...text.getClientRects()].filter(box=>box.width>0);
                        const visible=glyphs.length>0 && glyphs.every(box=>box.top===glyphs[0].top &&
                            label.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2)));
                        const hit=y=>document.elementFromPoint(r.x+r.width/2,y);
                        return [Number(input.dataset.minor)/100,visible &&
                            hit(r.top+6)===input && hit(r.bottom-6)===input];
                    });
                    console.log('STATE field',value,info);
                    if(process.env.BOARD && [0,2,11].includes(i))
                        await page.screenshot({path:process.env.BOARD+'/count-'+i+'.png'});
                    assert.deepEqual(info,[value,true]);
                    if(value===100){
                        await press('2');
                        assert.ok(await page.$('#confirm:disabled'));
                        await press('+');
                        await press('-');
                        assert.ok(await page.$('#confirm:disabled'));
                        await press('+');
                    }
                }
                assert.match(await page.$eval('#change-result',el=>el.textContent),split?/95/:/45/);
            }
            if(correct){
                const method='#split-panel label:last-child input';
                const chord=remap?'Control+F8':'Control+ArrowUp';
                assert.ok(await page.$('#cash-count input:focus[aria-keyshortcuts="'+chord+'"]'));
                await press('F1');
                await settle();
                assert.ok(await page.$$eval('#cash .sale-keytip',(tips,key)=>tips.some(tip=>{
                    const box=tip.getBoundingClientRect();
                    const field=document.activeElement.getBoundingClientRect();
                    const clear=[...document.querySelectorAll('#cash-count label')].every(label=>{
                        const text=document.createRange();
                        text.selectNodeContents(label.firstChild);
                        const r=text.getBoundingClientRect();
                        return box.bottom<=r.top || box.top>=r.bottom || box.left>=r.right || box.right<=r.left;
                    });
                    return clear && tip.textContent===key && box.bottom<=innerHeight &&
                        (box.bottom<=field.top || box.top>=field.bottom);
                }),remap?'Ctrl+F8':'Ctrl+↑'));
                if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/cash-key.png'});
                await press('Escape');
                if(remap){
                    await ctrl('ArrowUp');
                    assert.ok(await page.$('#cash-count input:focus'));
                }
                await ctrl(remap?'F8':'ArrowUp');
                assert.ok(await page.$('#cash-given:focus'));
                await page.keyboard.down('Shift');
                let steps=0;
                try{
                    while(steps<20 && !await page.$(method+':focus')){
                        await press('Tab');
                        steps++;
                    }
                }finally{await page.keyboard.up('Shift');}
                assert.ok(await page.$(method+':focus'));
                assert.equal(steps,1);
                const replace=async value=>{
                    await page.keyboard.down('Control');
                    try{await press('a');}finally{await page.keyboard.up('Control');}
                    await page.keyboard.type(value);
                    await settle();
                    if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/change-'+value+'.png'});
                };
                await replace('500');
                assert.ok(await page.$('#confirm:disabled'));
                await press('Enter');
                assert.ok(await page.$(method+':focus'));
                await replace('255');
                assert.ok(await page.$eval(method,input=>{
                    const r=input.getBoundingClientRect();
                    return input.matches(':focus') && [r.top+6,r.bottom-6].every(y=>
                        document.elementFromPoint(r.x+r.width/2,y)===input);
                }));
                assert.match(await page.$eval('#excluded-cash',el=>el.innerText),/300/);
                assert.ok(await page.$('#change-panel[hidden]'));
                const warningVisible=()=>page.$eval('#excluded-cash',el=>{
                    const r=el.getBoundingClientRect();
                    return [r.top+4,r.bottom-4].every(y=>el.contains(document.elementFromPoint(r.x+r.width/2,y)));
                });
                assert.ok(await warningVisible());
                await press('Enter');
                await settle();
                assert.ok(await page.$('#confirm:focus'));
                assert.ok(await warningVisible());
                assert.ok(await page.$eval('#cancel',button=>{
                    const r=button.getBoundingClientRect();
                    return button.contains(document.elementFromPoint(r.x+r.width/2,r.top+2));
                }));
                assert.equal(await db.collection('sales').countDocuments(),0);
                if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/excluded.png'});
                await page.keyboard.down('Shift');
                try{
                    for(let i=0;i<8 && !await page.$(method+':focus');i++)await press('Tab');
                }finally{await page.keyboard.up('Shift');}
                assert.ok(await page.$(method+':focus'));
                await replace('55');
                await press('Enter');
                await settle();
                assert.ok(await page.$('#cash-given:focus'));
                assert.ok(await page.$('#excluded-cash[hidden]'));
                assert.equal(await page.$eval('#cash-count input[data-minor="10000"]',el=>el.value),'3');
                assert.match(await page.$eval('#change-result',el=>el.textContent),/100/);
                assert.match(await page.$eval('#split-due',el=>el.textContent),/200/);
                assert.equal(await db.collection('sales').countDocuments(),0);
            }
            await page.keyboard.down('Enter');
            try{await page.keyboard.down('Enter');}finally{await page.keyboard.up('Enter');}
            assert.ok(await page.$('#confirm:focus'));
            await settle();
            if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/confirm.png'});
            assert.ok(await page.$eval('#change-result',el=>{
                const r=el.getBoundingClientRect();
                return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
            }));
            assert.ok(await page.$eval('#confirm',button=>{
                const r=button.getBoundingClientRect();
                return button.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
            }));
        }else{
            await page.$eval('.modern-sale',(el,prior)=>el.style.setProperty('--theme-font-size-base',prior),font.prior);
            await page.setViewport(viewport);
            await choose('keyboard');
        }
        assert.equal(await db.collection('sales').countDocuments(),0);
    }
    if(process.argv.includes('--stock-resize')){
        if(process.argv.includes('--stock-rtl')){
            assert.equal(await page.$eval('html',el=>el.dir),'rtl');
        }
        await page.select('.layout-choice','grid');
        const tap=async selector=>{
            await page.waitForSelector(selector,{visible:true,timeout:5000});
            await page.tap(selector);
        };
        const resize=async(width,height)=>page.setViewport({width,height,hasTouch:true});
        await tap('#review:enabled');
        await page.waitForSelector('#cash[open] #confirm:enabled',{timeout:5000});
        const small=process.argv.includes('--small-till');
        await resize(small?320:390,small?568:740);
        await items.updateMany({name:{$in:[names[0],names[2]]}},{$set:{available_quantity:0}});
        const decline=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales' &&
            r.request().method()==='POST',{timeout:10000});
        await tap('#confirm:enabled');
        assert.equal((await decline).status(),400);
        for(const [i,name] of [names[0],names[2]].entries()){
            await page.waitForFunction(name=>document.querySelector('#stock-notice').textContent.includes(name),
                {timeout:5000},name);
            const action='.lines button[aria-describedby="stock-notice"]';
            const state=await page.evaluate(selector=>{
                const button=document.querySelector(selector);
                const shown=el=>{
                    const r=el.getBoundingClientRect();
                    const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
                    return r.width>0 && r.left>=0 && r.right<=innerWidth && r.top>=0 &&
                        r.bottom<=innerHeight && el.contains(hit);
                };
                const row=button.closest('.lines>div').getBoundingClientRect();
                const viewport=button.closest('.lines').getBoundingClientRect();
                return {pay:shown(document.querySelector('#review')),total:shown(document.querySelector('#sale-cart .total output')),
                    whole:row.top>=viewport.top-1 && row.bottom<=viewport.bottom+1,
                    button:shown(button),notice:shown(document.querySelector('#stock-notice')),
                    focus:button===document.activeElement,blocked:document.querySelector('#review').disabled,
                    fits:document.documentElement.scrollWidth<=innerWidth};
            },action);
            console.log('STATE narrow correction',JSON.stringify(state));
            if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/narrow-'+i+'.png'});
            assert.deepEqual(state,{pay:true,total:true,whole:true,button:true,notice:true,focus:true,blocked:true,fits:true});
            assert.equal(await db.collection('sales').countDocuments(),0);
            await tap(action);
        }
        await page.waitForSelector('#review:enabled');
        const ready=await page.$eval('#review',el=>{
            const r=el.getBoundingClientRect();
            return r.bottom<=innerHeight && r.top>=0 && el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
        });
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/ready.png'});
        assert.ok(ready,'Pay should be tappable without scrolling or driver assistance');
        const layout=await page.evaluate(()=>{
            const hold=document.querySelector('#hold-sale'),pay=document.querySelector('#review');
            const bounds=[hold,pay].map(el=>el.getBoundingClientRect());
            const discount=document.querySelector('#sale-cart .discount input');
            discount.focus();
            return {sameRow:Math.abs(bounds[0].top-bounds[1].top)<1,
                fits:[hold,pay].every(el=>el.scrollWidth<=el.clientWidth+1 && el.offsetHeight>=44)};
        });
        assert.deepEqual(layout,{sameRow:true,fits:true});
        await page.waitForFunction(()=>{
            const input=document.querySelector('#sale-cart .discount input');
            const r=input.getBoundingClientRect();
            return r.top>=0 && r.bottom<=document.querySelector('.checkout-dock').getBoundingClientRect().top;
        },{timeout:3000});
        await tap('#review:enabled');
        await tap('#cash[open] #confirm:enabled');
        await page.waitForSelector('#product-query:focus',{visible:true,timeout:6000});
        const sales=await db.collection('sales').find().toArray();
        assert.equal(sales.length,1);
        assert.equal(sales[0].sales_total,100);
        assert.deepEqual(sales[0].items.map(i=>i.item_name),[names[1],names[3]]);
        assert.equal(await db.collection('stocklogs').countDocuments(),2);
        console.log('STATE Touch resized during payment, two corrections, single sale and scanner ready');
        return;
    }
    if(process.argv.includes('--stock-conflict')){
        const typed=process.argv.includes('--typed-correction');
        const changed=[names[0],names[2]];
        if(typed){
            await press('F2');
            await page.keyboard.sendCharacter(names[0]);
            await press('Enter');
            await page.waitForFunction(()=>document.querySelector('.lines [role=spinbutton]').getAttribute('aria-valuenow')==='2' &&
                document.querySelector('#kb-save:enabled'),{timeout:6000});
        }
        await items.updateMany({name:{$in:changed}},{$set:{available_quantity:0}});
        if(typed)await items.updateOne({name:changed[0]},{$set:{available_quantity:1}});
        const decline=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales' &&
            r.request().method()==='POST',{timeout:10000});
        await page.keyboard.down('Shift');
        try{await press('F9');}finally{await page.keyboard.up('Shift');}
        assert.equal((await decline).status(),400);
        const check=async (name,n)=>{
            await page.waitForFunction(name=>document.querySelector('#stock-notice').innerText.includes(name),
                {timeout:5000},name);
            const state=await page.evaluate(()=>({
                focus:document.activeElement.getAttribute('aria-label'),
                hint:document.activeElement.getAttribute('aria-describedby'),
                current:document.querySelector('.lines [data-current] b')?.innerText,
                blocked:document.querySelector('#kb-save').disabled,
                count:document.querySelectorAll('.lines>div').length
            }));
            console.log('STATE correction',JSON.stringify(state));
            if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/correction-'+(changed.indexOf(name)+1)+'.png'});
            assert.equal(state.count,n);
            assert.equal(state.blocked,true);
            assert.ok(state.focus?.includes(name));
            assert.equal(state.hint,'stock-notice');
            assert.equal(state.current,name);
        };
        await check(changed[0],4);
        assert.equal(await db.collection('sales').countDocuments(),0);
        assert.equal(await db.collection('stocklogs').countDocuments(),0);
        if(typed){
            await press('1');
            await page.waitForSelector('#ask-quantity[open] #quantity-value:focus',{timeout:5000});
            await press('Enter');
        }else await press('-');
        await check(changed[1],typed?4:3);
        await press('Enter');
        await page.waitForSelector('#kb-save:enabled',{timeout:5000});
        assert.equal(await page.$eval('#stock-notice',el=>el.textContent),'');
        assert.equal(await page.$$eval('.lines>div',rows=>rows.length),typed?3:2);
        assert.equal(await db.collection('sales').countDocuments(),0);
        assert.equal(await db.collection('stocklogs').countDocuments(),0);
        await page.keyboard.down('Shift');
        try{await press('F9');}finally{await page.keyboard.up('Shift');}
        await page.waitForFunction(()=>!document.querySelector('.lines').childElementCount &&
            document.activeElement.id==='product-query',{timeout:6000});
        const sales=await db.collection('sales').find().toArray();
        assert.equal(sales.length,1);
        assert.equal(sales[0].sales_total,typed?170:100);
        assert.deepEqual(sales[0].items.map(i=>i.item_name),typed?[names[0],names[1],names[3]]:[names[1],names[3]]);
        assert.equal(await db.collection('stocklogs').countDocuments(),typed?3:2);
        console.log('STATE two shortages corrected, one cash sale with remaining lines',sales[0].sales_total);
        return;
    }
    if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/four-items.png'});
    const reply=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales' &&
        r.request().method()==='POST',{timeout:10000});
    if(cash)await press('Enter');
    else{
        await page.keyboard.down('Shift');
        try{await press('F9');}finally{await page.keyboard.up('Shift');}
    }
    const result=await (await reply).json();
    assert.equal(result.type,'success');
    await page.waitForFunction(()=>!document.querySelector('.lines').childElementCount &&
        document.activeElement.id==='product-query',{timeout:5000});
    const sales=await db.collection('sales').find().toArray();
    assert.equal(sales.length,1);
    const [sale]=sales;
    assert.equal(String(sale.branch_id),session.branch);
    assert.equal(sale.sales_total,255);
    if(cash)assert.deepEqual([sale.cash_received,sale.change_due,Number(sale.multi_payment.Cash)],
        correct?[300,100,200]:split?[300,95,205]:[300,45,255]);
    if(split)assert.equal(Number(sale.multi_payment.Upi),correct?55:50);
    assert.deepEqual(sale.items.map(i=>i.item_name),names);
    const logs=await db.collection('stocklogs').find({reference:sale.sales_id}).toArray();
    assert.equal(logs.length,4);
    for(const prior of before){
        const current=await items.findOne({_id:prior._id});
        assert.equal(current.available_quantity,prior.available_quantity-1);
        const log=logs.find(row=>String(row.view_item_id)===String(prior._id));
        assert.ok(log);
        assert.equal(String(log.branch_id),session.branch);
        assert.equal(log.action,'subtract');
        assert.equal(Number(log.opening_balance),prior.available_quantity);
        assert.equal(Number(log.closing_balance),current.available_quantity);
    }
    if(remap){
        await page.setViewport({width:1366,height:768});
        await editCashKey();
        await press('Tab');
        await wait('#key-reset:focus');
        await press('Enter');
        assert.match(await page.$eval('#key-message',el=>el.textContent),/Ctrl[+]ArrowUp/);
        await press('Escape');
        await page.reload();
        await wait('#product-query:focus');
        await press('F2');
        await page.keyboard.sendCharacter(names[0]);
        await press('Enter');
        await wait('#review:enabled');
        await press('F9');
        await wait('#cash-given:focus');
        await press('ArrowDown');
        await wait('#cash-count input:focus');
        await ctrl('F8');
        assert.ok(await page.$('#cash-count input:focus'));
        await ctrl('ArrowUp');
        assert.ok(await page.$('#cash-given:focus'));
        await press('Escape');
        assert.equal(await db.collection('sales').countDocuments(),1);
        console.log('STATE cash key restored and verified after reload');
    }
    console.log('STATE verified 255 sale',correct?'55 UPI and 200 cash':split?'50 UPI and 205 cash':'cash',
        'four stock balances and movements, scanner ready');
};
