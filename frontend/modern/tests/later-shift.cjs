const assert=require('node:assert/strict');

// Use the authenticated register and sale endpoints with a synthetic unpaid
// receipt. The summary itself is read via the cashier's Alt+G shortcut.
module.exports=async function laterShift(page,db,register,bill,capture,onShift,product,restart){
    const post=(url,data,method='POST')=>page.evaluate(({url,data,method})=>new Promise((resolve,reject)=>{
        window.PosnicPro.request({method,url,data:JSON.stringify(data),timeout:15000},
            result=>result.type==='success'?resolve(result.data):reject(Error(url+' refused')),
            xhr=>reject(Error(url+' '+xhr.status+' '+(xhr.responseJSON?.message||''))));
    }),{url,data,method});
    let registers=db.collection('cashregister');
    const stock=await db.collection('stocklogs').countDocuments();
    const count=await db.collection('sales').countDocuments();
    const close=async(id,cash)=>{
        await post('registers/registerCountedAmount',{register_row_Id:id,countedAmount:cash,payment_Type:'cash'});
        await post('registers/registerClose',{cash_register_id:id,reviewed_cash:{expected:cash,counted:cash}});
        onShift?.(null);
    };
    await close(String(register._id),175);
    const prior=await registers.findOne({_id:register._id});
    assert.equal(prior.closing_expected,175);
    const next=await post('registers/registerAdd',{register_name:register.register_name,
        register_Id:String(register.register_id),opening_float:50});
    assert.match(next,/^[a-f0-9]{24}$/);
    onShift?.(next);
    assert.notEqual(next,String(prior._id));
    await page.evaluate(id=>localStorage.setItem('cash_register_id',id),next);
    const locale=process.argv.find(arg=>/^--balance-language=[a-z]{2}(-[A-Z]{2})?$/.test(arg))?.split('=')[1];
    const pack=locale?require('../../../languages/'+locale+'.json'):null;
    if(locale)await page.evaluate(code=>localStorage.setItem('language_code',code),locale);
    await page.reload({waitUntil:'domcontentloaded'});
    await page.waitForSelector('.layout-choice',{visible:true,timeout:30000});
    if(!await page.$('.keyboard-sale'))await page.select('.layout-choice','keyboard');
    await page.waitForSelector('#product-query',{visible:true,timeout:10000});
    // This fixture uses INR. Compare the full display, including decimal commas,
    // local digits and bidi marks, instead of stripping punctuation to parse it.
    const cash=await page.evaluate(code=>{
        const format=new Intl.NumberFormat(code||document.documentElement.lang,{style:'currency',currency:'INR'}).format;
        return Object.fromEntries([0,5,10,40,50,75,80,90].map(value=>[value,format(value)]));
    },locale);
    if(process.argv.includes('--balance-layouts')){
        const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:6000});
        const partial=await db.collection('sales').findOne({customer_id:bill.customer_id,payment_status:'Partialy Paid'});
        assert.equal(partial.payment_pending,5);
        for(const [layout,width,height] of [['modern',1024,768],['grid',360,640]]){
            const more=layout==='grid'?'.coupon-more':'.kb-extra';
            await page.select('.layout-choice',layout);
            await page.setViewport({width,height});
            if(await page.$eval('#open-cart',el=>el.offsetWidth>0))await page.tap('#open-cart');
            await wait(more+' summary');
            assert.ok(await page.$eval('#take-payment',(el,selector)=>
                el.closest(selector)?.open===false && !el.checkVisibility(),more));
            await page.tap(more+' summary');
            await wait('#take-payment:enabled');
            await capture('collect-menu-'+layout);
            await page.tap('#take-payment');
            await wait('#bill-number:focus');
            await page.keyboard.type(partial.sales_id);
            await page.tap('#balance-action');
            await wait('#balance h3:focus');
            assert.ok(await page.$('#balance-action[hidden]'));
            assert.ok(await page.$('#balance-amount[hidden]'));
            assert.deepEqual(await page.$$eval('#balance dd',els=>els.map(el=>el.textContent)),[cash[80],cash[75],cash[5]]);
            assert.ok(await page.$eval('#cancel-balance',el=>{
                const r=el.getBoundingClientRect();
                return r.left>=0 && r.right<=innerWidth && r.bottom<=innerHeight && r.height>=44;
            }));
            await capture('partial-'+layout);
            const another=async()=>{
                const find='#balance-find';
                assert.ok(await page.$eval(find,el=>{
                    const r=el.getBoundingClientRect();
                    return r.left>=0 && r.right<=innerWidth && r.bottom<=innerHeight && r.height>=44;
                }),'Find receipt should be reachable without closing the review');
                await page.tap(find);
                await wait('#bill-number:focus');
                assert.equal(await page.$eval('#bill-number',el=>el.value),'');
                assert.equal(await page.$eval('#balance h3',el=>el.textContent),'');
                assert.deepEqual(await page.$$eval('#balance dd',els=>els.map(el=>el.textContent)),['','','']);
                assert.ok(await page.$('#balance-find[hidden]'));
            };
            await another();
            await page.keyboard.type('WRONG-BILL');
            await page.tap('#balance-action');
            await wait('#balance [role=alert]:not(:empty)');
            await wait('#bill-number:focus');
            assert.ok(await page.$eval('#bill-number',el=>el.selectionStart===0 && el.selectionEnd===el.value.length));
            await page.keyboard.type(bill.sales_id);
            await page.tap('#balance-action');
            await wait('#balance h3');
            await wait('#balance-received');
            assert.ok(await page.$('#balance-action:enabled'));
            const originalTender=await page.$eval('#balance-received',el=>el.value);
            const aligned=await page.$eval('#balance h3',el=>{
                const edge=getComputedStyle(el).direction==='rtl'?'right':'left';
                const [person,number]=Array.from(el.children,node=>node.getBoundingClientRect());
                return Math.abs(person[edge]-number[edge])<1 && number.top>=person.bottom;
            });
            assert.ok(aligned,'The customer and receipt number should share the same leading edge');
            await capture('collect-review-'+layout);
            const bounds=await page.$eval('#balance-action',el=>{
                const r=el.getBoundingClientRect();
                return [r.left>=0,r.right<=innerWidth,r.top>=0,r.bottom<=innerHeight,r.height>=44];
            });
            assert.ok(bounds.every(Boolean),JSON.stringify(bounds));
            await page.tap('#balance-count summary');
            await wait('#balance-count input');
            assert.ok(await page.$('#balance-action:disabled'));
            const note='#balance-count input[data-minor="5000"]';
            await page.tap(note);
            await page.keyboard.type('1');
            assert.ok(await page.$('#balance-action:enabled'));
            assert.ok(await page.$eval('#balance-left',(el,change)=>el.textContent.includes(change),cash[10]));
            assert.ok(await page.$eval('#balance-count',el=>el.scrollWidth<=el.clientWidth &&
                [...el.querySelectorAll('input')].every(input=>input.getBoundingClientRect().height>=44)));
            assert.ok(await page.$eval(note,el=>{
                const input=el.getBoundingClientRect();
                const body=el.closest('#balance > div').getBoundingClientRect();
                return input.bottom+4<=body.bottom && input.top>=body.top+4;
            }),'Count focus must clear the footer');
            if(layout==='modern')assert.ok(await page.$eval('#balance-count',el=>
                el.getBoundingClientRect().bottom<=el.parentNode.parentNode.getBoundingClientRect().bottom));
            await capture('count-'+layout);
            await page.tap('#cancel-balance');
            await wait('#bill-number');
            assert.equal(await page.$('#balance-count input'),null);
            assert.equal(await page.$('#balance-count[open]'),null);
            assert.equal(await page.$eval('#balance-received',el=>el.value),'');
            assert.equal(await page.$eval('#balance-left',el=>el.textContent),'');
            assert.ok(await page.$eval('#bill-number',el=>el.selectionStart===0 && el.selectionEnd===el.value.length));
            await page.keyboard.type(partial.sales_id);
            await page.tap('#balance-action');
            await wait('#balance h3:focus');
            assert.ok(await page.$('#balance-amount[hidden]'));
            assert.ok(await page.$('#balance-action[hidden]'));
            assert.deepEqual(await page.$$eval('#balance dd',els=>els.map(el=>el.textContent)),[cash[80],cash[75],cash[5]]);
            await another();
            await page.keyboard.type(bill.sales_id);
            await page.tap('#balance-action');
            await wait('#balance-received');
            assert.equal(await page.$eval('#balance-received',el=>el.value),originalTender);
            assert.equal(await page.$('#balance-count input'),null);
            assert.ok(await page.$('#balance-action:enabled'));
            await page.tap('#cancel-balance');
            await wait('#bill-number');
            await page.tap('#cancel-balance');
            await page.waitForSelector('#balance',{hidden:true,timeout:4000});
            await wait(more+' summary:focus');
            const narrow=layout==='grid';
            if(narrow)await page.tap('#back-products');
            await page.focus('#product-query');
            await page.keyboard.type(product,{delay:22});
            await page.keyboard.press('Enter');
            const line='.lines [role=spinbutton]';
            if(narrow){
                // The basket button stays visible but inert during item lookup.
                await page.waitForSelector(line,{timeout:6000});
                await wait('#open-cart:not([inert])');
                await page.tap('#open-cart');
            }
            await wait(line);
            const total='#sale-cart .total output';
            await page.waitForFunction((selector,value)=>document.querySelector(selector).textContent.includes(value),
                {timeout:5000},total,cash[40]);
            await page.tap('.lines [role=spinbutton] + button');
            await page.waitForFunction((selector,value)=>document.querySelector(selector).textContent.includes(value),
                {timeout:5000},total,cash[80]);
            const before=await page.$eval(total,el=>el.textContent);
            await page.tap(more+' summary');
            await wait('#take-payment:enabled');
            await page.tap('#take-payment');
            await wait('#balance-notice');
            await page.keyboard.type(bill.sales_id);
            await page.tap('#balance-action');
            await wait('#balance h3');
            assert.ok(await page.$eval('#balance-action',el=>el.hidden && !el.offsetWidth));
            assert.deepEqual(await page.$$eval('#balance dd:not([hidden])',els=>els.map(el=>el.textContent)),[cash[40]]);
            await capture('collect-draft-'+layout);
            await another();
            await wait('#balance-notice');
            await page.keyboard.type(partial.sales_id);
            await page.tap('#balance-action');
            await wait('#balance h3:focus');
            await another();
            await wait('#balance-notice');
            await page.keyboard.type(bill.sales_id);
            await page.tap('#balance-action');
            await wait('#balance h3:focus');
            assert.ok(await page.$('#balance-action[hidden]'));
            assert.ok(await page.$('#balance-amount[hidden]'));
            console.log('STATE reviewed another receipt without carrying counts or enabling draft payment',layout);
            await page.keyboard.press('Enter');
            await page.tap('#cancel-balance');
            await wait(more+' summary:focus');
            assert.equal(await page.$eval(total,el=>el.textContent),before);
            assert.equal(await page.$eval(line,el=>el.getAttribute('aria-valuenow')),'2');
            await page.tap('.lines button:has(+ [role=spinbutton])');
            await page.waitForFunction((selector,value)=>document.querySelector(selector).textContent.includes(value),
                {timeout:5000},total,cash[40]);
            await page.tap('.lines button:has(+ [role=spinbutton])');
            await page.waitForSelector(line,{hidden:true,timeout:5000});
            assert.equal((await db.collection('sales').findOne({_id:bill._id})).payment_status,'Unpaid');
        }
        await page.setViewport({width:1366,height:768});
        await page.select('.layout-choice','keyboard');
    }
    const touch=process.argv.includes('--collect-touch');
    const modern=process.argv.includes('--collect-modern');
    const pointer=touch||modern;
    const activate=selector=>touch?page.tap(selector):modern?page.click(selector):page.keyboard.press('Enter');
    if(pointer){
        await page.select('.layout-choice',touch?'grid':'modern');
        await page.setViewport({width:touch?360:1024,height:touch?640:768});
        if(touch)await page.tap('#open-cart');
    }else{
        await page.keyboard.press('F2');
        await page.waitForSelector('#product-query:focus',{timeout:5000});
        await page.focus('.kb-extra summary');
    }
    await activate(touch?'.coupon-more summary':'.kb-extra summary');
    await page.waitForSelector('#take-payment',{visible:true,timeout:4000});
    if(!pointer)await page.focus('#take-payment');
    await activate('#take-payment');
    await page.waitForSelector('#bill-number:focus',{timeout:5000});
    if(pack){
        assert.equal(await page.$eval('#receipt-hint',el=>el.textContent),pack.lang_modern_unpaid_only);
        assert.equal(await page.$eval('label[for="bill-number"]',el=>el.textContent),pack.lang_rd_receipt_number);
    }
    await page.keyboard.type(bill.sales_id);
    if(pointer)await activate('#balance-action');
    else await page.keyboard.down('Enter');
    await page.waitForSelector('#balance h3',{visible:true,timeout:5000});
    assert.equal((await db.collection('sales').findOne({_id:bill._id})).payment_status,'Unpaid');
    assert.ok(await page.$eval('#balance h3',(el,name)=>el.textContent.includes(name),bill.customer_name));
    if(pointer){
        assert.ok(await page.$('#balance h3:focus'));
        await activate('#balance-received');
    }else{
        await page.keyboard.down('Enter'); // auto-repeat after the lookup completed
        await page.keyboard.up('Enter');
        await capture('cash-after-lookup');
        const context=await page.$eval('#balance-received',el=>el.getAttribute('aria-describedby')
            .split(/\s+/).map(id=>document.getElementById(id).textContent).join(' '));
        for(const value of [bill.customer_name,bill.sales_id,cash[40]])assert.ok(context.includes(value));
        const selected=await page.$eval('#balance-received',el=>document.activeElement===el &&
            el.selectionStart===0 && el.selectionEnd===el.value.length && el.value.length>0);
        console.log('STATE receipt lookup selected amount',selected);
        assert.ok(selected,'Receipt Enter should select the exact amount without Tab');
    }
    await page.waitForSelector('#balance-received:focus',{timeout:4000});
    assert.ok(await page.$('#balance-action:enabled'));
    await page.keyboard.type('39');
    assert.equal(await page.$eval('#balance-received',el=>el.value),'39');
    assert.ok(await page.$('#balance-action:disabled'));
    await page.keyboard.press('Enter');
    assert.ok(await page.$('#balance-received:focus'));
    await page.keyboard.down('Control');
    await page.keyboard.press('a');
    await page.keyboard.up('Control');
    await page.keyboard.type('50');
    assert.ok(await page.$eval('#balance-left',(el,change)=>el.textContent.includes(change) &&
        parseFloat(getComputedStyle(el).fontSize)>=16 && el.scrollWidth<=el.clientWidth,cash[10]));
    assert.equal((await db.collection('sales').findOne({_id:bill._id})).payment_status,'Unpaid');
    await capture('balance-review');
    assert.equal(await page.$('#balance-count input'),null);
    if(!pointer){
        await page.keyboard.press('ArrowDown');
        await page.waitForSelector('#balance-count input:focus',{timeout:5000});
        assert.ok(await page.$('#balance-action:disabled'));
        await page.keyboard.type('1.5');
        assert.ok(await page.$('#balance-count input[aria-invalid=true]'));
        assert.ok(await page.$('#balance-action:disabled'));
        await page.keyboard.press('Enter');
        await page.keyboard.press('Backspace');
        const values=await page.$$eval('#balance-count input',els=>els.map(el=>Number(el.dataset.minor)));
        const target=values.indexOf(5000);
        assert.ok(target>=0,JSON.stringify(values));
        for(let i=0;i<target;i++)await page.keyboard.press('Tab');
        await page.waitForSelector('#balance-count input[data-minor="5000"]:focus',{timeout:3000});
        for(const key of ['+','+','-'])await page.keyboard.press(key);
        assert.ok(await page.$eval('#balance-left',(el,change)=>el.textContent.includes(change),cash[10]));
        assert.ok(await page.$('#balance-action:enabled'));
        if(process.argv.includes('--collection-key'))
            await require('./denominations.cjs').checkReturnKey(page,'#balance-count','#balance-received');
        await capture('count-keyboard');
    }
    const direct=process.argv.includes('--collect-direct');
    await page.evaluate(direct=>{
        const client=window.PosnicPro,post=client.post.bind(client);
        window.cashWrites=0;
        client.post=(options,ok,fail)=>{
            if(options.url!=='sales/keyboard-credit-cash')return post(options,ok,fail);
            window.cashWrites++;
            return post(options,direct?ok:()=>fail({status:0}),fail);
        };
    },direct);
    if(!pointer){
        await page.keyboard.down('Enter');
        await page.waitForSelector('#balance-action:focus',{timeout:5000});
        await page.keyboard.down('Enter');
        await page.keyboard.up('Enter');
        assert.equal(await page.evaluate(()=>window.cashWrites),0);
        assert.equal((await db.collection('sales').findOne({_id:bill._id})).payment_status,'Unpaid');
    }
    await activate('#balance-action');
    if(direct){
        await page.waitForSelector('#balance',{hidden:true,timeout:6000});
        await page.waitForSelector('#product-query:focus',{timeout:4000});
        assert.equal(await page.evaluate(()=>window.cashWrites),1);
        assert.ok(await page.$eval('#receipt-status',(el,number,amounts)=>el.textContent.includes(number) &&
            el.textContent.includes(amounts[40]) && el.textContent.includes(amounts[10]),bill.sales_id,cash));
        await capture('direct-confirmed');
        console.log('STATE cash confirmed directly, returned change and scan focus');
    }else await checkInterruptedPayment();
    const preview=(touch?'#receipt-status':'#sale-cart')+' .sandbox-preview';
    await page.waitForSelector(preview,{visible:true,timeout:5000});
    if(pointer)await activate(preview);
    else await page.keyboard.press('F7');
    await page.waitForSelector('#saved-receipt iframe',{timeout:8000});
    const copy=await page.$eval('#saved-receipt iframe',frame=>
        new DOMParser().parseFromString(frame.srcdoc,'text/html').body.textContent);
    assert.ok(copy.includes(bill.sales_id));
    assert.ok(copy.includes(bill.customer_name),'Use the original customer on the saved receipt');
    for(const amount of ['40.00','50.00','10.00'])assert.ok(copy.includes(amount),amount);
    await page.waitForSelector('#saved-receipt .receipt-output .primary',{visible:true,timeout:6000});
    assert.ok(await page.$eval('#saved-receipt',dialog=>dialog.scrollWidth<=dialog.clientWidth+1));
    if(touch)assert.ok(await page.$eval('#saved-receipt',dialog=>
        dialog.querySelector('iframe').getBoundingClientRect().height>=295 &&
        dialog.querySelector('.receipt-output .primary').getBoundingClientRect().bottom<=innerHeight));
    await capture('collection-copy');
    await page.keyboard.press('Escape');
    await page.waitForSelector(pointer?preview+':focus':'#product-query:focus',{timeout:4000});
    console.log('STATE collected bill receipt shows net, received and change');
    if(pointer){
        await page.setViewport({width:1366,height:768});
        await page.select('.layout-choice','keyboard');
    }
    const saved=await db.collection('sales').findOne({_id:bill._id});
    assert.deepEqual(saved.items,bill.items);
    assert.deepEqual(saved.date,bill.date);
    assert.equal(saved.payment_status,'Paid');
    assert.equal(saved.payment_pending,0);
    assert.equal(saved.cash_received,50);
    assert.equal(saved.change_due,10);
    assert.deepEqual(saved.multi_payment,{Cash:40});
    assert.equal(String(saved.cashregister_id),next);
    assert.equal(await db.collection('sales').countDocuments(),count);
    assert.equal(await db.collection('stocklogs').countDocuments(),stock);
    assert.deepEqual(await registers.findOne({_id:register._id}),prior);
    const receiving=await registers.findOne({register_name:register.register_name,register_status:'Opened'});
    assert.equal(String(receiving._id),next);
    const matching=receiving.register_sales.filter(row=>String(row.sales_id)===String(bill._id));
    assert.equal(matching.length,1);
    assert.equal(matching[0].register_paymentmode,'Cash');
    assert.equal(matching[0].register_amount,40);
    await page.keyboard.down('Alt');
    try{await page.keyboard.press('g');}finally{await page.keyboard.up('Alt');}
    await page.waitForSelector('#shift-details',{visible:true,timeout:10000});
    const figures=await page.$$eval('#shift-summary dd',rows=>Object.fromEntries(
        rows.map(row=>[row.dataset.shift,row.textContent])));
    const expected={expected:cash[90],opening:cash[50],received:cash[40],earlier:cash[40],sales:cash[0]};
    await capture('later-shift');
    assert.deepEqual(figures,expected);
    await page.keyboard.press('Escape');
    await close(next,90);
    const current=await registers.findOne({register_name:register.register_name,register_status:'Closed',
        register_sales:{$elemMatch:{prior_register_total:40}}},{sort:{register_closedate:-1}});
    assert.equal(String(current._id),next);
    assert.equal(current.closing_expected,90);
    assert.equal(current.over_short,0);
    console.log('STATE original shift unchanged, one later collection of 40, zero new sales, drawer closed at 90');

    async function checkInterruptedPayment(){
        await page.waitForSelector('#balance [role=alert]:not(:empty)',{timeout:6000});
        await capture('collect-recovery');
        if(pack){
            assert.equal(await page.$eval('#balance [role=alert]',el=>el.textContent),pack.lang_modern_balance_unknown);
            assert.equal(await page.$eval('#balance-action',el=>el.textContent),pack.lang_modern_check_payment);
            assert.ok(await page.$eval('#balance',dialog=>{
                const action=dialog.querySelector('#balance-action');
                const warning=dialog.querySelector('[role=alert]');
                const visible=el=>{
                    const r=el.getBoundingClientRect();
                    return r.height>0 && el.scrollWidth<=el.clientWidth+1 &&
                        [r.top+2,r.bottom-2].every(y=>el.contains(document.elementFromPoint(r.left+r.width/2,y)));
                };
                return action===document.activeElement && visible(action) && visible(warning);
            }),'Recovery instructions and focused payment check must both be visible');
        }
        assert.equal(await page.evaluate(()=>window.cashWrites),1);
        // Probe the authenticated recovery endpoint before allowing a retry.
        const paid=await db.collection('sales').findOne({_id:bill._id});
        const check=()=>page.evaluate(data=>new Promise(resolve=>window.PosnicPro.get({
            url:'sales/keyboard-preview',data,quietStatuses:[409],timeout:10000
        },result=>resolve(result.paid===true?200:0),xhr=>resolve(xhr.status))),{
            register_id:next,paged:'true',kind:'held-cash-status',saleId:String(bill._id),
            expectedUser:String(paid.updated_by_id),expectedBranch:String(paid.branch_id)
        });
        assert.equal(await check(),200);
        assert.equal(String(paid.cashregister_id),next);
        const drawer=await registers.findOne({_id:new bill._id.constructor(next)});
        const index=drawer.register_sales.findIndex(row=>String(row.sales_id)===String(bill._id));
        assert.ok(index>=0);
        const key='register_sales.'+index;
        const original=drawer.register_sales[index];
        for(const change of [{multi_payment:{Card:40}},{register_pending:5},{currencyCode:'XXX'},
            {currencyDigits:3},{multi_payment:'{'}]){
            const altered={...original,...change};
            try{
                assert.equal((await registers.updateOne({_id:drawer._id,[key]:original},
                    {$set:{[key]:altered}})).modifiedCount,1);
                assert.equal(await check(),409,JSON.stringify(change));
            }finally{
                assert.equal((await registers.updateOne({_id:drawer._id,[key]:altered},
                    {$set:{[key]:original}})).modifiedCount,1);
            }
        }
        assert.equal(await check(),200);
        console.log('STATE conflicting drawer entries refused, original cash verified');
        if(restart || process.argv.includes('--collect-reload')){
            const writes=[],checks=[],checkedIds=[];
            let other;
            const fromShift=process.argv.includes('--shift-recovery');
            const record=request=>{
                const url=new URL(request.url());
                if(url.pathname.endsWith('/keyboard-credit-cash'))writes.push(request.method());
                if(url.searchParams.get('kind')==='held-cash-status'){
                    checks.push(request.method());
                    checkedIds.push(url.searchParams.get('saleId'));
                }
            };
            // A desktop fixture may relaunch the isolated process and reconnect
            // to its persisted store. It must attach the observer before navigation.
            try{
                if(restart){
                    const previous=page;
                    ({page,db}=await restart(record));
                    assert.ok(previous.isClosed());
                    assert.notEqual(previous,page);
                    registers=db.collection('cashregister');
                    assert.equal(await page.evaluate(()=>localStorage.getItem('cash_register_id')),next);
                }else{
                    page.on('request',record);
                    await page.reload({waitUntil:'domcontentloaded'});
                }
                const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:15000});
                await wait('#check-credit-cash');
                if(!touch){
                    await page.keyboard.press('F2');
                    await wait('#product-query:focus');
                }
                assert.equal(await page.$eval('#check-credit-cash',el=>el.getBoundingClientRect().height>=44),true);
                if(pack){
                    assert.equal(await page.$eval('#check-credit-cash',el=>el.textContent),
                        [pack.lang_payment_unknown,bill.sales_id,pack.lang_check_payment_status].join(' · '));
                    assert.ok(await page.$eval('#product-query',el=>el.getAttribute('aria-describedby')?.split(/\s+/).includes('check-credit-cash')));
                }
                await capture('recover-on-open');
                const activateMarker=async()=>{
                    if(!pointer){
                        await page.keyboard.down('Shift');
                        try{
                            for(let i=0;i<8 && !await page.$('#check-credit-cash:focus');i++)
                                await page.keyboard.press('Tab');
                        }finally{await page.keyboard.up('Shift');}
                        assert.ok(await page.$('#check-credit-cash:focus'));
                    }
                    await activate('#check-credit-cash');
                };
                const openCheck=async()=>{
                    await activateMarker();
                    await wait('.cash-review[open]');
                };
                const addOther=()=>page.evaluate(id=>{
                    const key=Object.keys(localStorage).find(k=>k.startsWith('posnic.parked.cash.v1.') && k.endsWith('.'+id));
                    if(!key)throw Error('Pending collection missing');
                    const other=key.slice(0,-id.length)+'0123456789abcdefabcdef12';
                    if(localStorage.getItem(other)!==null)throw Error('Fixture key in use');
                    localStorage.setItem(other,JSON.stringify({number:'TEST-ALT-007',total:50,received:50,source:'credit'}));
                    return other;
                },String(bill._id));
                if(process.argv.includes('--multiple-recovery')){
                    // Add a local reference only. Opening a list must not verify an arbitrary receipt.
                    const extra=await addOther();
                    try{
                        await openCheck();
                        const rows=await page.$$eval('.cash-review section button',buttons=>buttons.map(el=>({
                            reference:el.querySelector('bdi')?.textContent,text:el.textContent,
                            fits:el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().height>=44 &&
                                [...el.querySelectorAll('bdi')].every(field=>{
                                    const range=document.createRange();
                                    range.selectNodeContents(field);
                                    return new Set([...range.getClientRects()].map(rect=>Math.round(rect.top))).size===1;
                                })
                        })));
                        await capture('recover-choose');
                        assert.equal(rows.length,2);
                        for(const [number,amount] of [[bill.sales_id,cash[40]],['TEST-ALT-007',cash[50]]]){
                            const row=rows.find(item=>item.reference===number);
                            assert.ok(row?.fits && row.text.includes(amount) &&
                                row.text.includes(pack?.lang_modern_check_payment||'Check payment'));
                        }
                        assert.deepEqual(checks,[]);
                        assert.deepEqual(writes,[]);
                        await page.keyboard.press('Escape');
                        await wait('#check-credit-cash:focus');
                    }finally{await page.evaluate(key=>localStorage.removeItem(key),extra);}
                }
                // A failed check cannot dismiss the marker or claim the payment failed.
                await page.evaluate(()=>{
                    const client=window.PosnicPro,get=client.get.bind(client);
                    client.get=(options,ok,fail)=>{
                        if(options.data?.kind!=='held-cash-status')return get(options,ok,fail);
                        client.get=get;
                        fail({status:0});
                    };
                });
                await openCheck();
                await wait('.cash-review:not([aria-busy]) section button');
                await capture('recover-offline');
                if(pack){
                    assert.ok(await page.$eval('.cash-review [role=status]',(el,warning)=>{
                        const r=el.getBoundingClientRect();
                        return el.textContent.includes(warning) && r.top>=0 && r.bottom<=innerHeight &&
                            el.scrollWidth<=el.clientWidth+1;
                    },pack.lang_modern_balance_unknown));
                }
                const retry='.cash-review section button';
                assert.ok(await page.$eval(retry,(el,label,number,amount)=>{
                    const status=document.getElementById(el.getAttribute('aria-describedby'));
                    const r=el.getBoundingClientRect();
                    return el.textContent===label && status?.querySelector('bdi')?.textContent===number &&
                        status.querySelector('strong')?.textContent===amount &&
                        r.height>=44 && el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
                },pack?.lang_modern_check_payment||'Check payment',bill.sales_id,cash[40]));
                if(process.argv.includes('--retry-in-place')){
                    if(!pointer)assert.ok(await page.$(retry+':focus'));
                    await activate(retry);
                }else{
                    await page.keyboard.press('Escape');
                    await wait('#check-credit-cash:focus');
                    if(process.argv.includes('--choose-recovery'))other=await addOther();
                    if(fromShift){
                        // Simulate a second tab posting a pending receipt after
                        // the server has taken its first snapshot.
                        if(other)await page.evaluate(key=>{
                            const marker=localStorage.getItem(key);
                            localStorage.removeItem(key);
                            const client=window.PosnicPro,get=client.get.bind(client);
                            client.get=(options,ok,fail)=>{
                                if(options.data?.kind!=='register-summary')return get(options,ok,fail);
                                client.get=get;
                                return get(options,view=>{
                                    localStorage.setItem(key,marker);
                                    ok({...view,expected:50});
                                },fail);
                            };
                        },other);
                        if(pointer)await activate('#review-shift');
                        else{
                            await page.keyboard.down('Alt');
                            try{await page.keyboard.press('g');}finally{await page.keyboard.up('Alt');}
                        }
                        await wait('#shift-cash-warning');
                        await wait('#shift-check-cash');
                        assert.equal(await page.$eval('#shift-summary [data-shift=expected]',el=>el.textContent),cash[90]);
                        if(pack){
                            assert.equal(await page.$eval('#shift-cash-warning',el=>el.textContent),pack.lang_modern_balance_unknown);
                            assert.equal(await page.$eval('#shift-summary [data-shift=earlier]',
                                el=>el.previousElementSibling.textContent),pack.lang_register_previously_billed);
                        }
                        assert.ok(await page.$eval('#shift-cash-warning',el=>{
                            const r=el.getBoundingClientRect();
                            return r.top>=0 && r.bottom<=innerHeight && r.width>100 && r.height>20 &&
                                el.scrollHeight<=el.clientHeight+1 && el.scrollWidth<=el.clientWidth+1 &&
                                el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
                        }),'Payment warning is visible alongside the register totals');
                        assert.ok(await page.$eval('#shift-check-cash',el=>{
                            const r=el.getBoundingClientRect();
                            return r.height>=44 && r.bottom<=innerHeight && r.top>=0 &&
                                el.scrollWidth<=el.clientWidth+1 && el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
                        }));
                        assert.deepEqual(checks,[]);
                        await capture('shift-warning');
                        if(!pointer){
                            for(let i=0;i<7 && !await page.$('#shift-check-cash:focus');i++)await page.keyboard.press('Tab');
                            assert.ok(await page.$('#shift-check-cash:focus'));
                        }
                        await activate('#shift-check-cash');
                        await wait('.cash-review[open]');
                    }else await openCheck();
                    if(other){
                        const choices='.cash-review .cash-choice';
                        const numbers=await page.$$eval(choices,els=>els.map(el=>el.querySelector('bdi').textContent));
                        assert.equal(numbers.length,2);
                        const target=numbers.indexOf(bill.sales_id);
                        assert.ok(target>=0);
                        const selector=choices+':nth-child('+(target+1)+')';
                        if(!pointer){
                            for(let i=0;i<3 && !await page.$(selector+':focus');i++)await page.keyboard.press('Tab');
                            assert.ok(await page.$(selector+':focus'));
                        }
                        assert.deepEqual(checks,[]);
                        await activate(selector);
                    }
                }
                await wait('.cash-review:not([aria-busy]) [role=status] strong');
                if(other){
                    const remaining=await page.$$eval('.cash-review .cash-choice',els=>els.map(el=>el.querySelector('bdi').textContent));
                    assert.deepEqual(remaining,['TEST-ALT-007']);
                    await wait('#check-credit-cash');
                }else assert.equal(await page.$('.cash-review section button'),null);
                assert.ok(await page.$eval('.cash-review [role=status]',(el,number,amounts)=>
                    el.textContent.includes(number) && el.textContent.includes(amounts[40]) && el.textContent.includes(amounts[10]),bill.sales_id,cash));
                if(!other)assert.equal(await page.$('#check-credit-cash:not([hidden])'),null);
                await capture('recover-confirmed');
                if(pointer)await activate('.cash-review footer button');
                else await page.keyboard.press('Escape');
                if(fromShift){
                    // Native dialog dismissal briefly restores the previous
                    // button before the close handler starts the fresh read.
                    await page.waitForFunction(()=>!document.querySelector('.cash-review') &&
                        document.querySelector('#shift-summary[open] dl:not([hidden]):not([aria-busy])'),
                    {timeout:5000});
                    await wait(other?'#shift-check-cash:focus':'#shift-summary footer button:last-child:focus');
                    assert.equal(await page.$eval('#shift-cash-warning',el=>el.hidden),!other);
                    assert.equal(await page.$eval('#shift-summary [data-shift=expected]',el=>el.textContent),cash[90]);
                    await capture('shift-after-check');
                    await page.keyboard.press('Escape');
                    await page.waitForSelector('#shift-summary',{hidden:true,timeout:3000});
                    await page.keyboard.press('F2');
                    console.log('STATE shift refreshed after payment check, another unresolved',!!other);
                }
                if(other){
                    await page.waitForSelector('#product-query:focus',{timeout:3000});
                    await capture('recover-back');
                    assert.equal(await page.$eval('#check-credit-cash bdi',el=>el.textContent),'TEST-ALT-007');
                    assert.ok(await page.evaluate(key=>JSON.parse(localStorage.getItem(key)).number==='TEST-ALT-007',other));
                    assert.ok(await page.$('#check-credit-cash:not([hidden])'));
                    assert.equal(await page.evaluate(id=>Object.keys(localStorage).some(key=>
                        key.startsWith('posnic.parked.cash.v1.') && key.endsWith('.'+id)),String(bill._id)),false);
                    await page.evaluate(key=>localStorage.removeItem(key),other);
                    // Re-read after the synthetic reference is cleared on this device.
                    await activateMarker();
                }
                await page.waitForSelector('#check-credit-cash',{hidden:true,timeout:5000});
                await wait('#product-query:focus');
                assert.ok(await page.$eval('#product-query',el=>!el.getAttribute('aria-describedby')?.split(/\s+/).includes('check-credit-cash')));
                assert.deepEqual(writes,[]);
                assert.deepEqual(checks,['GET']);
                assert.deepEqual(checkedIds,[String(bill._id)]);
                console.log('STATE',restart?'restart':'reload','failed check, receipt confirmed with one GET and no second cash request');
            }finally{
                page.off('request',record);
                if(other && !page.isClosed())await page.evaluate(key=>localStorage.removeItem(key),other);
            }
        }else{
            await activate('#balance-action');
            await page.waitForSelector('#balance',{hidden:true,timeout:5000});
            assert.equal(await page.evaluate(()=>window.cashWrites),1);
        }
        console.log('STATE one payment after dropped reply',touch?'Touch':modern?'Modern':'Keyboard');
    }
};
