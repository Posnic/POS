const assert=require('node:assert/strict');

module.exports=async function checkout(page,db,session){
    const receiptStatus=(id,extra={})=>page.evaluate(data=>new Promise(resolve=>window.PosnicPro.post({
        url:'sales/keyboard-receipt',data:JSON.stringify(data),quietStatuses:[400,403,404,409]
    },()=>resolve(200),xhr=>resolve(xhr.status))),{
        saleId:String(id),expectedBranch:session.branch,expectedUser:session.user,...extra
    });
    const upi=process.argv.includes('--upi');
    const press=key=>page.keyboard.press(key);
    const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:6000});
    const ready=()=>wait('#kb-save:enabled');
    const type=text=>page.keyboard.type(text,{delay:24});
    const tabTo=async selector=>{
        for(let i=0;i<30;i++){
            if(await page.evaluate(s=>document.activeElement.matches(s),selector))return;
            await press('Tab');
        }
        throw Error('Tab did not reach '+selector);
    };
    const name='Sandbox Till Sample';
    const scan=async()=>{
        await press('F2');
        await type('Cro');
        await press('Enter');
        await ready();
    };
    await scan();
    if(process.argv.includes('--history')){
        let returnChecks=0;
        page.on('request',r=>{if(new URL(r.url()).pathname==='/sales/keyboard-return-review')returnChecks++;});
        const {license,branch_id}=await db.collection('users').findOne({username:'bakery'});
        const rows=Array.from({length:13},(_,i)=>({
            license,branch_id,branch:branch_id,sales_id:'B.'+(100+i),customer_name:'Sample '+i,
            date:new Date(Date.UTC(2026,2,8,10,i)),sale_process:'Add',payment_status:'Paid',
            sales_total:10,currencyCode:'USD',currencyDigits:2,items:[{name:'Croissant',quantity:2}]
        }));
        rows[11].currencyCode=session.currency;
        rows[12].sale_process='Cancel';
        await db.collection('sales').insertMany(rows);
        const before=await page.$eval('.lines',el=>el.innerText);
        await tabTo('.kb-extra summary');await press('Enter');
        await tabTo('#browse-receipts');await press('Enter');
        const list='#receipt-picker';
        await wait(list+' li button');
        assert.equal(await page.$$eval(list+' li',els=>els.length),10);
        const receiptPage=async(size,index)=>page.waitForFunction((size,index)=>{
            const rows=document.querySelectorAll('#receipt-picker li > button');
            return rows.length===size && rows[index]===document.activeElement;
        },{timeout:5500},size,index);
        if(process.env.BOARD)await page.screenshot({path:require('node:path').join(process.env.BOARD,'first-page.png')});
        const filter=list+' details summary',product=list+' input[name=product]';
        await page.click(filter);
        await page.type(product,'oISS');
        await press('Enter');
        await receiptPage(10,0);
        await press('PageDown');
        await receiptPage(2,0);
        await press('ArrowUp');
        await wait(product+':focus');
        await page.click(filter);
        await page.waitForFunction(()=>document.querySelector('#receipt-picker summary').textContent.includes('oISS'));
        await page.click(list+' footer button:first-child');
        await receiptPage(10,0);
        await press('ArrowUp');
        await wait(list+' input[name=number]:focus');
        await page.click(list+' form button[type=button]');
        await wait(list+' li:nth-child(10)');
        assert.equal(await page.$eval(product,el=>el.value),'');
        await page.focus(list+' input[name=number]');
        await press('ArrowDown');
        await receiptPage(10,0);
        await press('ArrowDown');
        await receiptPage(10,1);
        await press('PageDown');
        await receiptPage(2,1);
        await press('ArrowUp');
        await receiptPage(2,0);
        await press('PageUp');
        await receiptPage(10,0);
        // Opening the last visible receipt should expose the first item without
        // requiring a mouse wheel or taking focus away from the receipt.
        for(let i=1;i<10;i++)await press('ArrowDown');
        await receiptPage(10,9);
        await press('Enter');
        await wait(list+' li:last-child .receipt-lines div');
        const itemVisible=await page.$eval(list+' li:last-child .receipt-lines div',item=>{
            const box=item.getBoundingClientRect(),area=item.closest('ol').getBoundingClientRect();
            return box.top>=area.top && box.bottom<=area.bottom+1;
        });
        if(process.env.BOARD)await page.screenshot({path:require('node:path').join(process.env.BOARD,'last-row.png')});
        assert.ok(itemVisible,'First receipt item below the last row must be visible');
        await receiptPage(10,9);
        await press('Enter');
        for(let i=1;i<10;i++)await press('ArrowUp');
        await press('ArrowUp');
        await wait(list+' input[name=number]:focus');
        await page.click(list+' footer button:last-child');
        await page.waitForFunction(()=>document.querySelectorAll('#receipt-picker li').length===2,{timeout:5000});
        await page.click(list+' input[name=number]');await type('B.100');await press('Enter');
        await wait(list+' li button');
        assert.equal(await page.$$eval(list+' li',els=>els.length),1);
        await receiptPage(1,0);
        await press('Enter');
        await wait('#receipt-picker .receipt-lines div');
        if(process.env.BOARD)await page.screenshot({path:require('node:path').join(process.env.BOARD,'history.png')});
        assert.match(await page.$eval('#receipt-picker .receipt-lines',el=>el.innerText),/2 × Croissant/);
        if(process.argv.includes('--history-recovery')){
            // Simulate a concurrent change after the cashier has read this page.
            await press('Enter');
            await db.collection('sales').updateOne({_id:rows[0]._id},{$set:{
                sale_process:'FullReturn',items_total:0,items_return_total:10,items:[],updated_date:new Date()
            }});
            await press('Enter');
            await wait(list+' li button:focus .return-state');
            assert.match(await page.$eval(list+' [role=status]',el=>el.innerText),/USD\s*0\.00/);
            assert.equal(await page.$eval(list+' input[name=number]',el=>el.value),'B.100');
            await press('Enter');
            await wait(list+' .receipt-lines div');
            assert.match(await page.$eval(list+' .receipt-lines',el=>el.innerText),/USD\s*10\.00/);
            await press('Enter');
            await db.collection('sales').updateOne({_id:rows[0]._id},{$set:{is_deleted:true}});
            await press('Enter');
            await page.waitForFunction(()=>document.querySelector('#receipt-picker [role=status]').innerText.includes('No matching'),{timeout:5000});
            assert.equal(await page.$(list+' li'),null);
            console.log('STATE changed and withdrawn receipt refresh matched filter, focus and totals');
        }
        await press('Escape');
        await page.waitForFunction(()=>document.activeElement.matches('.kb-extra summary'),{timeout:3000});
        assert.equal(await page.$eval('.lines',el=>el.innerText),before);
        await press('F2');
        assert.equal(await page.evaluate(()=>document.activeElement.id),'product-query');
        for(const layout of ['modern','grid']){
            await page.select('.layout-choice',layout);
            const menu=await page.$eval('#browse-receipts',b=>b.closest('details').className);
            await page.click('.'+menu+' summary');
            await wait('#browse-receipts');
            await page.click('#browse-receipts');
            await wait(list+' li button');
            await page.type(list+' input[name=customer]','ple 11');
            await press('ArrowDown');
            await receiptPage(1,0);
            await press('ArrowUp');
            await wait(list+' input[name=customer]:focus');
            await page.click(list+' .primary');
            await wait(list+' li button');
            assert.equal(await page.$$eval(list+' li',els=>els.length),1);
            await page.click(list+' li button');
            await wait(list+' .receipt-lines div');
            if(process.env.BOARD)await page.screenshot({path:require('node:path').join(process.env.BOARD,'history-'+layout+'.png')});
            await page.click(list+' > div:first-child button');
            assert.match(await page.$eval('.lines',el=>el.innerText),/Croissant/);
        }
        if(process.argv.includes('--history-recovery')){
            await page.setViewport({width:360,height:640});
            await page.evaluate(()=>document.documentElement.dir='rtl');
            const menu=await page.$eval('#browse-receipts',b=>b.closest('details').className);
            await page.click('.'+menu+' summary');
            await page.click('#browse-receipts');
            await wait(list+' li button');
            const shot=async name=>{
                if(process.env.BOARD)await page.screenshot({path:require('node:path').join(process.env.BOARD,name+'.png')});
            };
            const visibleReceipts=async()=>page.$eval('#receipt-picker',dialog=>{
                const box=dialog.getBoundingClientRect();
                const top=Math.max(0,box.top,dialog.firstElementChild.getBoundingClientRect().bottom);
                const bottom=Math.min(innerHeight,box.bottom);
                const rows=[...dialog.querySelectorAll('li > button')];
                return {
                    complete:rows.filter(row=>{
                        const rect=row.getBoundingClientRect();
                        return rect.top>=top && rect.bottom<=bottom && rect.height>=44;
                    }).length,
                    clipped:[...dialog.querySelectorAll('li > button,form,input,select,summary')]
                        .filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>el.tagName),
                    first:Math.round(rows[0].getBoundingClientRect().top),
                    height:rows[0].offsetHeight
                };
            });
            await page.evaluate(()=>document.fonts.ready.then(()=>true));
            const geometry=await visibleReceipts();
            console.log('Receipt geometry',JSON.stringify(geometry));
            assert.ok(geometry.complete>=3,'Show at least three complete touch targets');
            assert.deepEqual(geometry.clipped,[]);
            await shot('narrow');
            assert.ok(await page.$eval(list,d=>d.scrollWidth<=d.clientWidth+1),'No sideways scroll');
            const first=list+' li:first-child button';
            let drop=true;
            await page.setRequestInterception(true);
            page.on('request',req=>{
                if(drop && new URL(req.url()).searchParams.has('receipt_id')){
                    drop=false;
                    return req.respond({status:503,contentType:'application/json',body:'{}'});
                }
                return req.continue();
            });
            await page.click(first);
            await wait(list+' .receipt-lines:not([hidden])');
            await page.waitForFunction(()=>!document.querySelector('.receipt-lines').textContent.includes('Loading'),{timeout:4000});
            await wait(list+' .receipt-lines button');
            assert.ok(await page.$eval(list+' .receipt-lines button',btn=>{
                const box=btn.getBoundingClientRect(),bounds=btn.closest('dialog').getBoundingClientRect();
                return box.top>=bounds.top && box.bottom<=bounds.bottom && box.height>=44;
            }),'Retry is fully visible before Tab');
            assert.ok(await page.$eval(list+' > div:first-child button',btn=>{
                const box=btn.getBoundingClientRect();
                return box.top>=btn.closest('dialog').getBoundingClientRect().top && document.elementFromPoint(box.x+12,box.y+12)===btn;
            }),'Close remains reachable');
            await shot('offline');
            await press('Tab');
            assert.ok(await page.evaluate(()=>document.activeElement.matches('.receipt-lines button')));
            await press('Enter');await wait(list+' .receipt-lines div');
            assert.ok(await page.evaluate(()=>document.activeElement.matches('#receipt-picker li:first-child > button')));
            const denied=await db.collection('users').updateOne({username:'bakery'},{$set:{usertype:'cashier','access.pos.reprint_receipt':false}});
            assert.equal(denied.modifiedCount,1);
            const reply=page.waitForResponse(r=>new URL(r.url()).searchParams.has('receipt_id'),{timeout:6000});
            await page.click(list+' li:nth-child(2) button');
            assert.equal((await reply).status(),403);
            await wait(list+' [role=alert]:not(:empty)');
            await shot('revoked');
            assert.equal(await page.$(list+' li'),null);
            assert.equal(await page.$eval(list+' [role=status]',el=>el.textContent),'');
            await press('Escape');
            assert.match(await page.$eval('.lines',el=>el.innerText),/Croissant/);
            console.log('STATE narrow RTL, dropped detail, retry focus, revoked permission, clear and draft passed');
        }
        assert.equal(returnChecks,0,'An active basket must not trigger background return reviews');
        console.log('STATE receipt page two, exact and partial search, quantity, basket and scan focus passed across layouts');
        return;
    }
    const noReprint=process.argv.includes('--no-reprint');
    if(process.argv.includes('--write-only') || noReprint){
        await press('F9');await wait('#cash[open]');
        await press('Enter');
        assert.equal(await page.evaluate(()=>document.activeElement.id),'confirm');
        await recoverSplit(page,db,()=>{},1);
        assert.equal(await page.$('.sandbox-preview,.sandbox-receipt'),null);
        assert.equal(await db.collection('sales').countDocuments(),1);
        assert.equal(await db.collection('stocklogs').countDocuments(),1);
        assert.equal(await receiptStatus((await db.collection('sales').findOne())._id),403);
        assert.equal(await page.$('#kb-print'),null);
        if(noReprint){
            await scan();
            await press('F7');
            await press('F4');await wait('#park-cart[open]');
            await press('Enter');
            await page.waitForFunction(()=>!document.querySelector('#park-cart[open]')&&!document.querySelector('.lines').childElementCount);
            await page.click('#parked');
            await wait('#parked-list div button');
            assert.equal(await db.collection('sales').countDocuments({payment_status:'Paid'}),1);
            assert.equal(await db.collection('sales').countDocuments({sale_process:'Hold'}),1);
            // Parking reserves the second item without recording a second payment.
            assert.equal(await db.collection('stocklogs').countDocuments(),2);
            assert.equal(await db.collection('sales').countDocuments(),2);
            assert.equal(await db.collection('sales').countDocuments({sale_process:'Hold',payment_status:'Unpaid'}),1);
            if(process.env.BOARD)await page.screenshot({path:require('node:path').join(process.env.BOARD,'parked.png')});
            console.log('STATE cashier without reprint saved one sale and parked a second without a print action');
        }else console.log('Write-only cashier recovered one sale without access to preview');
        return;
    }
    await press('F3');
    await wait('#new-name');
    await type(name);
    await press('Enter');
    await page.waitForFunction(()=>!document.querySelector('#customer-entry').open,{timeout:8000});
    assert.equal(await page.$eval('#choose-customer',e=>e.textContent),name);
    assert.equal(await db.collection('customers').countDocuments({name}),1);
    await ready();
    const shot=async name=>{
        if(process.env.BOARD)await page.screenshot({path:require('node:path').join(process.env.BOARD,'buyer-'+name+'.png')});
    };
    if(process.argv.includes('--layout-switch'))return require('./layout-switch.cjs')(page,db,name);
    await shot('sale');
    await press('F7');
    await wait('.sandbox-receipt');
    const text=await page.$eval('.sandbox-receipt',el=>el.innerText);
    assert.match(text,/Croissant/);
    assert.match(text,/Sandbox Till Sample/);
    assert.doesNotMatch(text,/NaN/);
    assert.equal(await page.$('.sandbox-receipt #correct-payment'),null);
    await shot('preview');
    if(process.env.BOARD)await require('./preview-paper.cjs').printProof(page,
        require('node:path').join(process.env.BOARD,'buyer-preview.pdf'));
    await press('Escape');
    await page.waitForFunction(()=>document.activeElement.id==='product-query');
    const receiptKey='#sale-cart .sandbox-preview[aria-keyshortcuts="F7"]';
    await wait(receiptKey);
    const pair=await page.evaluate(()=>['.return-items','.sandbox-preview'].map(selector=>{
        const button=document.querySelector('#sale-cart '+selector);
        if(!button)return null;
        const {x,y,width,height}=button.getBoundingClientRect();
        return {x,y,width,height};
    }));
    if(pair[0] && pair.every(button=>button.width>0)){
        assert.ok(pair.every(button=>button.height>=44));
        if(pair[0].x+pair[0].width<=pair[1].x || pair[1].x+pair[1].width<=pair[0].x)
            assert.ok(Math.abs(pair[0].y-pair[1].y)<1);
        console.log('STATE receipt actions',JSON.stringify(pair));
    }
    // On the first digit the shortcut leaves Preview. The remaining digits
    // must not cause repeated announcements or move the key hint again.
    const rewrites=await page.$eval('#product-query',input=>{
        const type=value=>{
            input.value=value;
            input.dispatchEvent(new Event('input',{bubbles:true}));
        };
        type('8');
        const watch=new MutationObserver(()=>{});
        for(const button of document.querySelectorAll('#kb-print,#sale-cart .sandbox-preview')){
            watch.observe(button,{attributes:true,attributeFilter:['aria-keyshortcuts'],childList:true});
        }
        for(const digit of '123000002124')type(input.value+digit);
        const writes=watch.takeRecords().length;
        watch.disconnect();
        type('');
        return writes;
    });
    console.log('STATE redundant receipt shortcut mutations',rewrites);
    assert.equal(rewrites,0);
    await wait(receiptKey);
    await press('F7');
    await wait('.sandbox-receipt[open] section:not([hidden])');
    assert.equal(await page.$eval('.sandbox-receipt',el=>el.innerText),text);
    await press('Escape');
    await wait('#product-query:focus');
    await scan();
    await ready();
    assert.equal(await page.$(receiptKey),null);
    assert.equal(await page.$eval('#kb-print',el=>el.getAttribute('aria-keyshortcuts')),'F7');
    console.log('STATE F7 returned to checkout on the next basket');
    await page.keyboard.down('Alt');await press('c');await page.keyboard.up('Alt');
    await wait('#customer-picker input');
    await type('Till Sample');
    await press('Enter');
    await page.waitForFunction(()=>!document.querySelector('#customer-picker').open,{timeout:6000});
    assert.equal(await page.$eval('#choose-customer',e=>e.textContent),name);
    assert.equal(await page.evaluate(()=>document.activeElement.id),'product-query');
    await page.keyboard.down('Alt');await press('c');await page.keyboard.up('Alt');
    await wait('#customer-picker input');
    await type('Till Sample');
    await wait('#customer-picker div button');
    await press('ArrowDown');await press('Enter');
    await ready();
    assert.equal(await page.$eval('#choose-customer',e=>e.textContent),name);
    await press('F9');
    await wait('#split-toggle');
    // A counted note must survive corrections to the card amount.
    await tabTo('#cash-count summary');await press('Enter');await press('Tab');
    await page.waitForFunction(()=>document.activeElement.matches('#cash-count input'),{timeout:5000});
    await press('1');
    assert.equal(await page.$eval('#cash-given',e=>e.value),'500.00');
    await page.keyboard.down('Shift');
    for(let i=0;i<12 && !await page.evaluate(()=>document.activeElement.id==='split-toggle');i++)await press('Tab');
    await page.keyboard.up('Shift');
    assert.equal(await page.evaluate(()=>document.activeElement.id),'split-toggle');
    await press('Enter');await type('15');
    await page.evaluate(()=>document.fonts.ready);
    assert.match(await page.$eval('#change-result',e=>e.textContent),/475/);
    const layout=await page.evaluate(()=>{
        const rect=s=>document.querySelector(s).getBoundingClientRect();
        return {
            field:rect('.tender-body').bottom-rect('#split-panel input').bottom,
            footer:rect('#cash').bottom-rect('#confirm').bottom,
            count:rect('#cash-count').width/rect('#change-panel').width
        };
    });
    assert.ok(layout.field>=3 && layout.footer>=4 && layout.count>0.95,JSON.stringify(layout));
    await shot('counted-split');
    // Hit-test the actual fields and actions. Measuring the dialog's width
    // alone misses a payment footer below the visible part of a short till.
    for(const [width,height] of [[1024,768],[960,768],[960,721],[960,600],[960,480],[800,480],[760,480]]){
        await page.setViewport({width,height});
        await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
        const view=await page.evaluate(()=>{
            const dialog=document.querySelector('#cash');
            const fields=[...dialog.querySelectorAll('dl dd:last-child,#split-panel input,#split-due,#change-result,#cash-given,#cash-count input,#cancel,#confirm')];
            const clipped=fields.filter(el=>{
                const r=el.getBoundingClientRect();
                return r.left<0 || r.right>innerWidth || r.top<0 || r.bottom>innerHeight ||
                    !el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
            }).map(el=>el.id||el.dataset.minor||el.tagName);
            return {clipped,scroll:dialog.scrollHeight-dialog.clientHeight,width:dialog.scrollWidth-dialog.clientWidth};
        });
        console.log('STATE split count',width,height,JSON.stringify(view));
        await shot('counted-'+width+'-'+height);
        assert.deepEqual(view.clipped,[],width+'x'+height);
        assert.ok(view.scroll<=1 && view.width<=1,JSON.stringify(view));
    }
    for(const [width,height] of [[675,336],[390,844]]){
        await page.setViewport({width,height});
        await page.waitForFunction(()=>document.querySelector('#cash').open);
        assert.ok(await page.evaluate(()=>{
            const dialog=document.querySelector('#cash');
            return dialog.scrollWidth<=dialog.clientWidth+1 &&
                ['.tender-body','#split-panel > div','#cash-count fieldset'].every(sel=>{
                    const e=dialog.querySelector(sel);
                    return e.scrollHeight<=e.clientHeight+1 && e.scrollWidth<=e.clientWidth+1;
                });
        }));
        if(width===390)assert.ok(await page.evaluate(()=>{
            const rect=s=>document.querySelector(s).getBoundingClientRect();
            return rect('#confirm').bottom+4<=rect('#cash').bottom;
        }));
        await shot('counted-'+width);
    }
    await page.setViewport({width:1366,height:768});
    await page.waitForSelector('.keyboard-sale');
    assert.ok(await page.evaluate(()=>document.activeElement.matches('#split-panel input')));
    const replace=async text=>{
        await page.keyboard.down('Control');await press('a');await page.keyboard.up('Control');
        await type(text);
    };
    const activeId=()=>page.evaluate(()=>document.activeElement.id);
    const card=()=>page.evaluate(()=>document.activeElement.matches('#split-panel input'));
    const holdEnter=async()=>{
        await page.keyboard.down('Enter');
        await page.keyboard.down('Enter');
        await page.keyboard.up('Enter');
    };
    await replace('41');
    assert.equal(await page.$eval('#confirm',e=>e.disabled),true);
    await press('Enter');
    assert.ok(await card());
    await replace('40');
    assert.match(await page.$eval('#excluded-cash',el=>el.innerText),/Cash.*500.00.*Not applied/);
    assert.equal(await page.$eval('#confirm',el=>el.getAttribute('aria-describedby')),'excluded-cash');
    for(const [width,height] of [[1366,768],[800,480],[390,740],[320,568]]){
        await page.setViewport({width,height});
        await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
        await shot('card-after-count-'+width);
        const hidden=await page.evaluate(()=>['#excluded-cash','#split-panel input','#cash dl dd:last-child','#split-due','#confirm'].filter(selector=>{
            const el=document.querySelector(selector), r=el.getBoundingClientRect();
            return !el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
        }));
        console.log('STATE card after count',width,hidden);
        assert.deepEqual(hidden,[]);
    }
    await page.setViewport({width:1366,height:768});
    assert.equal(await page.$eval('#change-panel',e=>e.hidden),true);
    assert.equal(await page.$eval('#confirm',e=>e.disabled),false);
    await holdEnter();
    assert.equal(await activeId(),'confirm');
    assert.equal(await page.$eval('#cash',el=>el.open),true);
    await tabTo('#split-panel input');
    await replace('15');
    assert.ok(await page.$('#excluded-cash[hidden]'));
    assert.equal(await page.$eval('#confirm',el=>el.hasAttribute('aria-describedby')),false);
    await page.keyboard.down('Shift');await press('Enter');await page.keyboard.up('Shift');
    assert.ok(await card());
    await holdEnter();
    assert.equal(await activeId(),'cash-given');
    assert.equal(await page.$eval('#cash-count input',e=>e.value),'1');
    await holdEnter();
    assert.equal(await activeId(),'confirm');
    assert.equal(await page.$eval('#cash',el=>el.open),true);
    assert.match(await page.$eval('#change-result',e=>e.textContent),/475/);
    if(upi){
        await tabTo('#split-panel input');
        assert.deepEqual(await page.$$eval('#split-panel label',els=>els.map(e=>e.textContent)),['Card','UPI']);
        await replace('1.999');await press('Tab');await type('10');await press('Enter');
        assert.ok(await page.evaluate(()=>{
            const el=document.activeElement;
            return el.value==='1.999' && el.selectionStart===0 && el.selectionEnd===5;
        }));
        await type('15');await press('Tab');await holdEnter();
        assert.equal(await activeId(),'cash-given');
        assert.match(await page.$eval('#change-result',e=>e.textContent),/485/);
        assert.ok(await page.$eval('#cash dl',e=>e.textContent.includes('UPI')));
    }
    await tabTo('#payment-note');await press('Enter');
    await page.waitForSelector('#note-editor[open]');
    await page.keyboard.type('Card slip 0123');
    await page.keyboard.down('Control');await press('Enter');await page.keyboard.up('Control');
    assert.equal(await page.evaluate(()=>document.activeElement.id),'payment-note');
    await press('Enter');await page.keyboard.type('discard');await press('Escape');
    await page.waitForSelector('#note-editor:not([open])');
    assert.equal(await page.evaluate(()=>document.activeElement.id),'payment-note');
    assert.equal(await page.$eval('#cash-notes div',e=>e.textContent),'Card slip 0123');
    assert.equal(await page.$eval('#cash-count input',e=>e.value),'1');
    assert.match(await page.$eval('#change-result',e=>e.textContent),upi?/485/:/475/);
    const fit=await page.evaluate(()=>Object.fromEntries(['#cash','.tender-body','#cash-notes'].map(selector=>{
        const el=document.querySelector(selector);
        return [selector,Math.max(el.scrollHeight-el.clientHeight,el.scrollWidth-el.clientWidth)];
    })));
    assert.ok(Object.values(fit).every(px=>px<=1),JSON.stringify(fit));
    assert.equal(await page.$$eval('#cash-count input',fields=>new Set(fields.map(e=>e.offsetTop)).size),1);
    await shot('counted-payment-note');
    await tabTo('#cash-given');
    await page.keyboard.down('Control');await press('a');await page.keyboard.up('Control');
    await type('100');
    await shot('split');
    await tabTo('#confirm');
    if(process.argv.includes('--lost-reply'))await recoverSplit(page,db,shot);
    else await press('Enter');
    await page.waitForFunction(()=>!document.querySelector('.lines').childElementCount,{timeout:8000});
    await page.waitForFunction(()=>document.activeElement.id==='product-query');
    await tabTo('.sandbox-preview');await press('Enter');
    await wait('.sandbox-receipt');
    const rows=await page.$$eval('.sandbox-receipt dl:last-of-type dt',labels=>
        labels.map(el=>[el.textContent,Number(el.nextElementSibling.textContent.replace(/[^0-9.]/g,''))]));
    assert.deepEqual(rows.map(row=>row[1]),upi?[15,15,10,100,85]:[25,15,100,75]);
    if(upi)assert.equal(rows[2][0],'UPI');
    assert.match(rows[upi?3:2][0],/cash received/i);
    await shot('change');
    await press('Escape');
    await page.waitForFunction(()=>document.activeElement.id==='product-query');
    const sales=await db.collection('sales').find().sort({_id:1}).toArray();
    assert.equal(sales.length,2);
    const customer=await db.collection('customers').findOne({name});
    for(const sale of sales)assert.equal(String(sale.customer_id),String(customer._id));
    assert.equal(sales[1].payment_description,'Card slip 0123');
    assert.equal(Number(sales[1].multi_payment.Card),15);
    assert.equal(Number(sales[1].multi_payment.Cash),upi?15:25);
    if(upi)assert.equal(Number(sales[1].multi_payment.Upi),10);
    assert.deepEqual([sales[1].cash_received,sales[1].change_due],[100,upi?85:75]);
    assert.equal(sales[1].cash_received-sales[1].change_due,Number(sales[1].multi_payment.Cash));
    if(process.argv.includes('--exclude-cash')){
        assert.ok(upi,'Use --upi to check a full Card and UPI payment');
        await scan();
        await press('F9');
        await wait('#cash-given:focus');
        assert.ok(await page.$('#excluded-cash[hidden]'));
        await press('ArrowDown');
        await wait('#cash-count input:focus');
        await press('1');
        assert.equal(await page.$eval('#cash-given',el=>el.value),'500.00');
        await tabTo('#split-toggle');
        await press('Enter');
        await type('15');
        await press('Tab');
        await type('25');
        await wait('#excluded-cash');
        await shot('no-cash');
        await holdEnter();
        assert.ok(await page.$('#confirm:focus'));
        assert.equal(await db.collection('sales').countDocuments(),2);
        if(process.argv.includes('--lost-reply'))await recoverSplit(page,db,shot,3);
        else await press('Enter');
        await wait('#product-query:focus');
        assert.equal(await db.collection('sales').countDocuments(),3);
        const record=await db.collection('sales').findOne({_id:{$nin:sales.map(s=>s._id)}});
        const parts=record.multi_payment;
        assert.deepEqual([record.sales_total,Number(parts.Card),Number(parts.Upi)],[40,15,25]);
        for(const value of [parts.Cash,record.cash_received,record.change_due])assert.ok(value==null || Number(value)===0);
        await tabTo('.sandbox-preview');await press('Enter');
        await wait('.sandbox-receipt');
        const breakdown=await page.$$eval('.sandbox-receipt dl:last-of-type dt',labels=>
            labels.map(el=>[el.textContent.trim(),Number(el.nextElementSibling.textContent.replace(/[^0-9.]/g,''))]));
        await shot('no-cash-receipt');
        assert.deepEqual(breakdown,[['Card',15],['UPI',25]]);
        console.log('STATE single saved INR 40 bill after count, Card 15 UPI 25, no cash or change on record and receipt');
        await press('Escape');
        await wait('#product-query:focus');
        await scan();
        await press('F9');
        await wait('#cash-given:focus');
        assert.ok(await page.$('#split-excluded[hidden]'));
        await tabTo('#split-toggle');
        await press('Enter');
        await type('15');await press('Tab');await type('25');
        await page.keyboard.down('Shift');
        await press('Tab');await press('Tab');
        await page.keyboard.up('Shift');
        await press('Enter');
        await wait('#split-excluded');
        const ignored=await page.$eval('#split-excluded',el=>el.innerText);
        assert.match(ignored,/Card.*15\.00.*UPI.*25\.00.*Not applied/);
        assert.equal(await page.$eval('#confirm',el=>el.getAttribute('aria-describedby')),'split-excluded');
        await tabTo('#cash-given');
        await type('50');
        await shot('cash-instead');
        assert.match(await page.$eval('#change-result',el=>el.innerText),/10\.00/);
        await holdEnter();
        assert.ok(await page.$('#confirm:focus'));
        assert.equal(await db.collection('sales').countDocuments(),3);
        if(process.argv.includes('--lost-reply'))await recoverSplit(page,db,shot,4);
        else await press('Enter');
        await wait('#product-query:focus');
        const all=await db.collection('sales').find().sort({_id:1}).toArray();
        assert.equal(all.length,4);
        const cash=all[3];
        assert.deepEqual([cash.sales_total,cash.cash_received,cash.change_due],[40,50,10]);
        assert.equal(Number(cash.multi_payment.Cash),40);
        assert.ok(!Number(cash.multi_payment.Card) && !Number(cash.multi_payment.Upi));
        await tabTo('.sandbox-preview');await press('Enter');
        await wait('.sandbox-receipt');
        const receipt=await page.$eval('.sandbox-receipt',el=>el.innerText);
        assert.doesNotMatch(receipt,/Card|UPI/i);
        assert.match(receipt,/cash received.*50\.00/is);
        await shot('cash-instead-receipt');
        console.log('STATE switched to cash, saved INR 40 once, 50 received, 10 change, no Card or UPI on record or receipt');
        return;
    }
    if(process.argv.includes('--review-split')){
        let reads=0;
        const track=req=>{if(new URL(req.url()).pathname==='/sales/keyboard-receipt')reads++;};
        page.on('request',track);
        try{
            await page.click('.kb-extra summary');
            await page.click('#browse-receipts');
            await wait('#receipt-picker input[name=number]:focus');
            await type(sales[1].sales_id);
            await press('Enter');
            await wait('#receipt-picker li:only-child > button:focus');
            await press('Enter');
            const panel='#receipt-picker .receipt-payment';
            await wait(panel+' summary');
            await tabTo(panel+' summary');
            assert.equal(reads,0,'Opening the sale does not request payment details');
            await press('Enter');await wait(panel+' bdi');
            const history=await page.$$eval(panel+' .receipt-line',els=>els.map(el=>[
                el.firstChild.textContent,Number(el.lastChild.textContent.replace(/[^0-9.]/g,''))]));
            assert.deepEqual(history,rows);
            assert.equal(reads,1);
            await shot('review-split');
            const copy=process.argv.includes('--revoke-copy');
            if(copy){
                await page.click('#receipt-picker .preview-copy');
                await wait('#saved-receipt iframe');
                await wait('#saved-receipt .receipt-output button');
                await page.evaluate(()=>{
                    window.copyCalls=0;
                    window.PosnicPro.receiptDesigner.print=()=>{window.copyCalls++;throw Error('unexpected print');};
                });
            }else{
                await press('Enter');
                await page.waitForSelector(panel+' bdi',{hidden:true});
            }
            assert.ok(['localhost','127.0.0.1'].includes(new URL(page.url()).hostname));
            const users=db.collection('users');
            const owner=await users.findOne({username:'bakery'},{projection:{usertype:1,access:1}});
            const restricted={_id:owner._id,usertype:'cashier','access.pos.reprint_receipt':false};
            assert.equal((await users.updateOne({_id:owner._id},{$set:{
                usertype:'cashier','access.pos.reprint_receipt':false
            }})).modifiedCount,1);
            try{
                const denied=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales/keyboard-receipt',{timeout:8000});
                if(copy)await page.click('#saved-receipt .receipt-output button');
                else await press('Enter');
                assert.equal((await denied).status(),403);
                await wait('#receipt-picker [role=alert]:not(:empty)');
                if(copy){
                    assert.equal(await page.$('#saved-receipt[open]'),null);
                    assert.equal(await page.evaluate(()=>window.copyCalls),0);
                }
                assert.equal(await page.$('#receipt-picker li'),null);
                assert.equal(await page.$eval('#receipt-picker [role=status]',el=>el.textContent),'');
                assert.ok(await page.$('#receipt-picker > div:first-child button:focus'));
                await shot('payment-revoked');
            }finally{
                const restore={};
                for(const key of ['usertype','access']){
                    if(Object.hasOwn(owner,key))(restore.$set??={})[key]=owner[key];
                    else (restore.$unset??={})[key]='';
                }
                assert.equal((await users.updateOne(restricted,restore)).matchedCount,1);
            }
            await press('Escape');
            await wait('.kb-extra summary:focus');
            await press('F2');await wait('#product-query:focus');
            assert.deepEqual(await db.collection('sales').find().sort({_id:1}).toArray(),sales);
            console.log('Recorded split matches checkout, one initial read, revocation cleared history, unchanged sales');
        }finally{page.off('request',track);}
    }
    assert.equal(await db.collection('stocklogs').countDocuments(),2);
    if(process.argv.includes('--correct-receipt')){
        assert.ok(['localhost','127.0.0.1'].includes(new URL(page.url()).hostname));
        const earlier=process.argv.includes('--earlier-sale');
        const sale=sales[earlier?0:1];
        const other='000000000000000000000000';
        assert.equal(await receiptStatus(sale._id,{expectedUser:other}),409);
        assert.equal(await receiptStatus(sale._id,{expectedBranch:other}),409);
        assert.equal(await receiptStatus(sale._id,{amount:1}),400);
        assert.equal(await receiptStatus(other),409);
        await db.collection('branches').updateOne({_id:sale.branch_id},{$set:{allow_payment_correction:true}});
        if(process.argv.includes('--receipt-layouts')){
            const sales=db.collection('sales');
            assert.equal(sale._syncMeta?.src,undefined);
            await sales.updateOne({_id:sale._id},{$set:{'_syncMeta.src':'remote'}});
            await tabTo('.sandbox-preview');await press('Enter');
            await wait('.sandbox-receipt dl');
            assert.equal(await page.$('#correct-payment'),null);
            await press('Escape');
            await wait('#product-query:focus');
            await sales.updateOne({_id:sale._id},{$unset:{'_syncMeta.src':''}});
            for(const layout of ['modern','grid']){
                await page.select('.layout-choice',layout);
                await shot('saved-'+layout);
                const preview=await page.evaluateHandle(()=>[...document.querySelectorAll('.sandbox-preview')]
                    .find(button=>button.checkVisibility() && button.offsetWidth>0));
                assert.ok(preview.asElement(),'Visible preview in '+layout);
                await preview.asElement().click();
                await wait('#correct-payment');
                await page.click('#correct-payment');
                await wait('#payment-review[open] input:focus');
                await shot('correction-'+layout);
                await page.click('#payment-review footer button:first-child');
                await wait('#correct-payment:focus');
                await press('Escape');
                await page.waitForFunction(()=>!document.querySelector('#payment-review,.sandbox-receipt'));
            }
            await page.select('.layout-choice','keyboard');
            await press('F2');
            console.log('STATE imported sale read-only, Modern and Touch correction cancel and cleanup');
        }
        if(process.argv.includes('--history-correction')){
            const methods=db.collection('payment_method');
            const alternatives=(await methods.find({branch_id:sale.branch_id,license:sale.license}).toArray())
                .filter(row=>row.enabled!==false && !/^cash$/i.test(row.payment_value||row.payment_field));
            const available=id=>page.evaluate(data=>new Promise((resolve,reject)=>window.PosnicPro.post({
                url:'sales/keyboard-receipt',data:JSON.stringify(data)
            },result=>resolve(result.canCorrect),()=>reject(Error('Eligibility read failed')))),{
                saleId:String(id),expectedBranch:session.branch,expectedUser:session.user
            });
            assert.ok(alternatives.length);
            const switched=[];
            try{
                for(const method of alternatives){
                    assert.equal((await methods.updateOne({_id:method._id},{$set:{enabled:false}})).matchedCount,1);
                    switched.push(method);
                }
                assert.equal(await available(sales[0]._id),false);
                assert.equal(await available(sales[1]._id),true);
            }finally{
                for(const method of switched){
                    const restore=Object.hasOwn(method,'enabled')?{$set:{enabled:method.enabled}}:{$unset:{enabled:''}};
                    assert.equal((await methods.updateOne({_id:method._id,enabled:false},restore)).matchedCount,1);
                }
            }
            assert.equal(await available(sales[0]._id),true);
            console.log('Cash-only excludes unchanged cash, retains split correction, restore re-enables Card');
            if(earlier)await scan();
            const basket=await page.$eval('.lines',el=>el.innerText);
            await page.click('.kb-extra summary');
            await page.click('#browse-receipts');
            await wait('#receipt-picker input[name=number]:focus');
            await type(sale.sales_id);await press('Enter');
            await wait('#receipt-picker li:only-child > button:focus');await press('Enter');
            const panel='#receipt-picker .receipt-payment';
            await wait(panel+' summary');await tabTo(panel+' summary');await press('Enter');
            await editPayment(page,shot,panel+' .history-correct');
            await wait(panel+' [role=status]:not(:empty)');
            await wait(panel+' summary:focus');
            const tender=await page.$eval(panel,el=>el.innerText);
            assert.match(tender,/Card.*40[.]00/is);
            assert.doesNotMatch(tender,/cash|change|upi|85[.]00/i);
            assert.equal(await page.$('#payment-review'),null);
            await shot('history-corrected');
            const audit=panel+' .payment-history';
            assert.equal(await page.$(audit+' li'),null);
            await press('Tab');await wait(audit+' summary:focus');
            const readAudit=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales/keyboard-receipt' &&
                JSON.parse(r.request().postData()).paymentAudit===true,{timeout:12000});
            await press('Enter');
            const payload=await (await readAudit).json();
            assert.equal(payload.audit.entries.length,1);
            assert.doesNotMatch(JSON.stringify(payload),/fingerprint|requestId|previousCash|actorId|register_sales|payment_description/);
            await wait(audit+' li time');
            const entry=await page.$eval(audit+' li',el=>el.innerText);
            assert.match(entry,/Wrong method selected/);
            assert.match(entry,/Card.*40[.]00/is);
            assert.match(entry,/Cash.*(?:15|40)[.]00/is);
            const savedChange=(await db.collection('sales').findOne({_id:sale._id})).payment_corrections[0];
            assert.equal(await page.$eval(audit+' time',el=>el.dateTime),savedChange.at.toISOString());
            assert.equal(payload.audit.entries[0].actor,savedChange.actor);
            await shot('history-audit');
            assert.ok(await page.$eval('#receipt-picker > ol',el=>{
                const top=el.getBoundingClientRect().top;
                return el.querySelector('li > button').getBoundingClientRect().top>=top-1;
            }),'Receipt number stays visible with the first change on desktop');
            await page.setViewport({width:360,height:640});
            assert.ok(await page.$eval('#receipt-picker',el=>el.scrollWidth<=el.clientWidth+1));
            await page.$eval(audit,el=>el.scrollIntoView({block:'center'}));
            await shot('history-audit-small');
            await page.setViewport({width:1366,height:768});
            await press('Enter');await page.waitForFunction(sel=>!document.querySelector(sel+' li'),{},audit);
            assert.equal(await receiptStatus(sale._id,{paymentAudit:true,receiptCopy:true}),400);
            await page.click('#receipt-picker .preview-copy');
            await wait('#saved-receipt iframe');
            const guest=await page.$eval('#saved-receipt iframe',el=>el.srcdoc);
            assert.doesNotMatch(guest,/Wrong method selected|actorId|fingerprint|previousCash/i);
            assert.match(guest,/Card.*40[.]00/is);
            await press('Escape');await wait('#receipt-picker .preview-copy:focus');
            console.log('Payment audit matched the saved timestamp and actor. Guest copy excluded the correction.');
            if(process.argv.includes('--revoke-audit')){
                const users=db.collection('users');
                const owner=await users.findOne({username:'bakery'},{projection:{usertype:1,access:1}});
                const restricted={_id:owner._id,usertype:'cashier','access.sales.write':false};
                assert.equal((await users.updateOne({_id:owner._id},{$set:{
                    usertype:'cashier','access.sales.read':true,'access.sales.write':false,'access.pos.reprint_receipt':true
                }})).matchedCount,1);
                try{
                    const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales/keyboard-receipt');
                    await page.click(audit+' summary');
                    assert.equal((await response).status(),403);
                    await wait('#receipt-picker [role=alert]:not(:empty)');
                    assert.equal(await page.$('#receipt-picker li'),null);
                    assert.equal(await page.$('#receipt-picker .payment-history'),null);
                    console.log('Revoked sales write access blocked the audit and cleared the list');
                }finally{
                    const restore={};
                    for(const key of ['usertype','access']){
                        if(Object.hasOwn(owner,key))(restore.$set??={})[key]=owner[key];
                        else (restore.$unset??={})[key]='';
                    }
                    assert.equal((await users.updateOne(restricted,restore)).matchedCount,1);
                }
            }
            assert.equal(await page.evaluate(()=>window.printAttempts||0),0);
            await press('Escape');await wait('.kb-extra summary:focus');
            await press('F2');await wait('#product-query:focus');
            assert.equal(await page.$eval('.lines',el=>el.innerText),basket);
            if(earlier){
                assert.match(basket,/Croissant/);
                assert.deepEqual(await db.collection('sales').findOne({_id:sales[1]._id}),sales[1]);
                console.log('Active basket preserved and later split unchanged');
            }
            for(const text of await page.$$eval('.sandbox-preview',buttons=>buttons.map(btn=>btn.parentElement.textContent))){
                assert.match(text,/Card.*40[.]00/);
                assert.doesNotMatch(text,/15[.]00|85[.]00|UPI/);
            }
            assert.equal(await db.collection('sales').countDocuments(),2);
            assert.equal(await db.collection('stocklogs').countDocuments(),2);
            const updated=await db.collection('sales').findOne({_id:sale._id});
            assert.equal(updated.payment_corrections.length,1);
            assert.equal(updated.multi_payment.Card,40);
            console.log('One historical correction, Card 40, two sales and two stock logs, no print');
            return;
        }
        await tabTo('.sandbox-preview');await press('Enter');
        await wait('.sandbox-receipt[open]');
        if(process.argv.includes('--edit-payment')){
            await editPayment(page,shot);
        }else await page.evaluate(async id=>{
            const client=window.PosnicPro;
            const url='sales/payment-correction/'+id;
            const review=await new Promise((resolve,reject)=>client.get({url},resolve,()=>reject(Error('Correction review'))));
            const data=JSON.stringify({revision:review.revision,requestId:crypto.randomUUID(),
                payments:[{method:'Card',amount:40}],reason:'Wrong method selected'});
            const result=await new Promise((resolve,reject)=>client.post({url,data,processData:false},resolve,
                xhr=>reject(Error('Correction save '+xhr.status))));
            if(!result.saved)throw Error('Correction refused');
            window.print=()=>{window.printAttempts=(window.printAttempts||0)+1;};
        },String(sale._id));
        const print='.sandbox-receipt footer button:last-child';
        if(!process.argv.includes('--edit-payment')){
            await tabTo(print);
            // The saved split just changed. A shortcut must stop for review,
            // even if the key is held through the refresh.
            assert.equal(await page.$eval(print,el=>[false,true].every(repeat=>
                !el.dispatchEvent(new KeyboardEvent('keydown',{key:'p',metaKey:true,repeat,bubbles:true,cancelable:true})))),true);
        }
        await wait('.sandbox-receipt [role=status]:not([hidden])');
        const checkCard=async()=>{
            const text=await page.$eval('.sandbox-receipt dl:last-of-type',el=>el.innerText);
            assert.match(text,/Card.*40[.]00/is);
            assert.doesNotMatch(text,/cash|change|upi|85[.]00/i);
        };
        await checkCard();
        assert.equal(await page.evaluate(()=>window.printAttempts||0),0);
        for(const text of await page.$$eval('.sandbox-preview',buttons=>buttons.map(btn=>btn.parentElement.textContent))){
            assert.match(text,/Card.*40[.]00/);
            assert.doesNotMatch(text,/15[.]00|85[.]00|UPI/);
        }
        await shot('corrected');
        await tabTo(print);await press('Enter');
        await page.waitForFunction(()=>window.printAttempts===1,{timeout:5000});
        await press('Escape');
        await page.waitForFunction(()=>document.activeElement.id==='product-query');
        await tabTo('.sandbox-preview');await press('Enter');
        await wait('.sandbox-receipt[open]');
        await checkCard();
        assert.equal(await db.collection('sales').countDocuments(),2);
        assert.equal(await db.collection('stocklogs').countDocuments(),2);
        assert.equal((await db.collection('sales').findOne({_id:sale._id})).payment_corrections.length,1);
        await db.collection('sales').updateOne({_id:sale._id},{$set:{payment_correction_pending:{id:'fixture'}}});
        await tabTo(print);await press('Enter');
        await wait('.sandbox-receipt section[hidden] + [role=status]');
        assert.ok(await page.$eval('.sandbox-receipt section',el=>!el.checkVisibility()));
        assert.equal(await page.evaluate(()=>window.printAttempts),1);
        await db.collection('sales').updateOne({_id:sale._id},{$unset:{payment_correction_pending:''}});
        await tabTo(print);await press('Enter');
        await wait('.sandbox-receipt section:not([hidden])');
        await checkCard();
        assert.equal(await page.evaluate(()=>window.printAttempts),1);
        console.log('STATE rechecked correction, one explicit print request, reopened Card only');
        await press('Escape');
    }
    console.log('Customer creation, lookup, F7 preview and saved split passed');
};

async function editPayment(page,shot,launcher='#correct-payment'){
    const press=k=>page.keyboard.press(k);
    const wait=s=>page.waitForSelector(s,{visible:true,timeout:6000});
    const tab=async selector=>{
        for(let n=0;n<25;n++){
            if(await page.evaluate(s=>document.activeElement.matches(s),selector))return;
            await press('Tab');
        }
        throw Error('Cannot reach '+selector);
    };
    await page.evaluate(()=>{window.print=()=>{window.printAttempts=(window.printAttempts||0)+1;};});
    await wait(launcher);
    await shot('payment-entry');
    await tab(launcher);await press('Enter');
    await wait('#payment-review[open] input:focus');
    await shot('payment-editor');
    const viewport=page.viewport();
    try{
        await page.setViewport({width:360,height:640});
        assert.ok(await page.$eval('#payment-review',el=>el.scrollWidth<=el.clientWidth+1 &&
            [...el.querySelectorAll('.pc-rows button')].every(b=>b.offsetHeight>=44 && b.offsetWidth>=44)));
        await shot('payment-small');
        assert.ok(await page.$eval('#payment-review',el=>{
            const rect=el.getBoundingClientRect();
            return [...el.querySelectorAll('footer button:not([hidden]),select,.pc-rows input')].every(field=>{
                const r=field.getBoundingClientRect();
                return r.top>=rect.top && r.bottom<=rect.bottom &&
                    field.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
            });
        }));
    }finally{await page.setViewport(viewport);}
    await press('Escape');
    await wait(launcher+':focus');
    await press('Enter');await wait('#payment-review[open] input:focus');
    if(process.argv.includes('--full-method')){
        await tab('.pc-rows input[name="Card"]');
        await press('Tab');await press('Enter');
        await wait('#payment-review select:focus');
        assert.deepEqual(await page.$$eval('.pc-rows input',els=>els.filter(e=>e.value).map(e=>[e.name,e.value])),[['Card','40.00']]);
    }else for(const method of await page.$$eval('.pc-rows input',els=>els.map(e=>e.name))){
        await tab('.pc-rows input[name="'+method+'"]');
        await page.keyboard.down('Control');await press('a');await page.keyboard.up('Control');
        await press('Backspace');
        if(method==='Card')await page.keyboard.type('40');
    }
    await tab('#payment-review select');await press('ArrowDown');
    await tab('#payment-review button[type=submit]');await press('Enter');
    await wait('#payment-review .pc-decision:not([hidden])');
    await shot('payment-confirm');
    const closed=()=>page.waitForFunction(()=>!document.querySelector('#payment-review[open]'),{timeout:6000});
    if(!process.argv.includes('--lost-correction')){
        await press('Enter');
        await closed();
        return;
    }
    const session=await page.createCDPSession(),attempts=[];
    await session.send('Fetch.enable',{patterns:[{urlPattern:'*/sales/payment-correction/*',requestStage:'Response'}]});
    session.on('Fetch.requestPaused',async({requestId,request,responseStatusCode})=>{
        if(request.method==='POST' && responseStatusCode===200){
            attempts.push(JSON.parse(request.postData));
            if(attempts.length===1)return session.send('Fetch.failRequest',{requestId,errorReason:'ConnectionClosed'});
        }
        await session.send('Fetch.continueRequest',{requestId});
    });
    try{
        await press('Enter');
        await wait('#payment-review [role=alert]:not(:empty)');
        await wait('#payment-review footer button:last-child:focus');
        await shot('correction-retry');
        await press('Enter');
        await closed();
        assert.equal(await page.$('#cash[data-retrying],#confirm[aria-describedby="cash-alert"]'),null);
        assert.equal(attempts.length,2);
        assert.deepEqual(attempts[0],attempts[1]);
        console.log('STATE interrupted correction reused the same request and amounts');
    }finally{await session.detach();}
}

// Lose only the first response, after the real server has committed the order.
async function recoverSplit(page,db,shot,expected=2,zeroPack=null){
    const session=await page.createCDPSession();
    const attempts=[];
    await session.send('Fetch.enable',{patterns:[{urlPattern:'*/sales',requestStage:'Response'}]});
    session.on('Fetch.requestPaused',async ({requestId,request,responseStatusCode})=>{
        if(request.method==='POST' && new URL(request.url).pathname==='/sales'){
            attempts.push({payload:JSON.parse(request.postData),status:responseStatusCode});
            if(attempts.length===1)return session.send('Fetch.failRequest',{requestId,errorReason:'ConnectionClosed'});
        }
        await session.send('Fetch.continueRequest',{requestId});
    });
    try{
        await page.keyboard.press('Enter');
        await page.waitForSelector('#cash[data-retrying]',{timeout:12000});
        const prefix=expected>2?'sale-'+expected+'-':'';
        await shot(prefix+'lost-response');
        if(zeroPack){
            assert.equal(await page.$eval('#cash-alert',el=>el.innerText),zeroPack.lang_modern_no_collection);
            assert.equal(await page.$eval('#confirm',el=>el.innerText),zeroPack.lang_modern_retry_sale);
            assert.ok(await page.$('#change-panel[hidden]'));
        }else assert.equal(await page.$eval('#cash',dialog=>{
            const selector=dialog.querySelector('#split-due').hidden?'dl dt:last-of-type':'#split-due span';
            return dialog.querySelector(selector).textContent;
        }),'Cash');
        const size=page.viewport();
        try{
            for(const [width,height] of [[1366,768],[960,480],[760,480],[390,740],[320,568]]){
                await page.setViewport({width,height});
                await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
                const view=await page.evaluate(()=>{
                    const dialog=document.querySelector('#cash');
                    const visible=el=>{
                        const r=el.getBoundingClientRect();
                        return r.left>=0 && r.right<=innerWidth && r.top>=0 && r.bottom<=innerHeight &&
                            el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
                    };
                    const targets=['[role=alert]','#confirm','dl dd:last-child'];
                    if(!dialog.querySelector('#change-panel').hidden)targets.push('#cash-given','#change-result');
                    if(!dialog.querySelector('#split-panel').hidden)targets.push('#split-due');
                    return {clipped:targets.filter(s=>!visible(dialog.querySelector(s))),
                        count:visible(dialog.querySelector('#cash-count summary')),
                        unused:[...dialog.querySelectorAll('.excluded-tender,.tender-methods')].some(el=>el.offsetHeight>0),
                        focus:document.activeElement.id,overflow:dialog.scrollWidth-dialog.clientWidth};
                });
                console.log('STATE unknown',width,height,JSON.stringify(view));
                await shot(prefix+'retry-'+width);
                assert.deepEqual(view.clipped,[],width+'x'+height);
                assert.equal(view.focus,'confirm');
                assert.equal(view.count,false);
                assert.equal(view.unused,false);
                assert.ok(view.overflow<=1);
                assert.equal(await page.$eval('#confirm',el=>el.getAttribute('aria-describedby')),'cash-alert');
            }
        }finally{await page.setViewport(size);}
        assert.equal(await db.collection('sales').countDocuments(),expected);
        assert.equal(await db.collection('stocklogs').countDocuments(),expected);
        assert.equal(await page.evaluate(()=>document.activeElement.id),'confirm');
        assert.ok(await page.evaluate(()=>[...document.querySelectorAll('#payment-note,#cancel,#cash-given,#split-toggle,#split-panel input')]
            .every(el=>el.disabled)));
        await page.keyboard.press('Escape');
        assert.equal(await page.$eval('#cash',e=>e.open),true);
        await page.keyboard.press('Enter');
        await page.waitForFunction(()=>!document.querySelector('#cash').open,{timeout:12000});
        assert.equal(await page.$('#cash[data-retrying],#confirm[aria-describedby="cash-alert"]'),null);
        assert.equal(attempts.length,2);
        assert.ok(attempts[0].payload.idempotencyKey);
        assert.deepEqual(attempts[0].payload,attempts[1].payload);
        assert.ok(attempts.every(a=>a.status>=200 && a.status<300));
        assert.equal(await page.$('.sandbox-receipt'),null);
        console.log('Identical retry after lost response, no automatic preview');
    }finally{await session.detach();}
}

module.exports.recoverSplit=recoverSplit;
