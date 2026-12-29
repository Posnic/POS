'use strict';
const assert=require('node:assert/strict');

// Isolated review. Only the explicit settlement fixture continues to a
// synthetic cash sale. Never emulate a loyalty response.
module.exports=async function reviewPoints(page,{db,origin},settle=false,repair=false){
    assert.equal(new URL(page.url()).origin,origin);
    assert.ok(['localhost','127.0.0.1'].includes(new URL(origin).hostname));
    const branch=await db.collection('branches').findOne({branch_name:'Test Bakery'});
    const scope={branch_id:branch._id,license:branch.license};
    const members=db.collection('customers');
    const member=(await members.insertOne({...scope,name:'Test Points Member',is_deleted:false,loyalty:{points:20}})).insertedId;
    await db.collection('loyalty_config').insertOne({...scope,enabled:true,redeem_points:2,redeem_value:1,max_redeem_percent:25,
        ...(repair?{earn_amount:10,earn_points:1,earn_rounding:'floor'}:{})});
    const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:15000});
    const press=key=>page.keyboard.press(key);
    const due=value=>page.waitForFunction(amount=>document.querySelector('.total output').innerText.includes(amount)
        && !document.querySelector('#kb-save').disabled,{timeout:12000},value);
    const snap=async name=>{
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/'+name+'.png'});
    };
    await wait('.keyboard-sale');
    await press('F2');
    await page.keyboard.sendCharacter('Croissant');
    await press('Enter');
    await due('40.00');
    assert.ok(await page.$eval('#points',el=>el.hidden));
    const lookups=[];
    const observe=request=>{
        if(request.method()==='POST' && new URL(request.url()).pathname==='/sales/keyboard-preview'){
            const draft=JSON.parse(request.postData());
            if(draft.customer_id)lookups.push(draft);
        }
    };
    page.on('request',observe);
    await page.click('#choose-customer');
    await wait('#customer-picker input:focus');
    await page.keyboard.sendCharacter('Points Member');
    await wait('#customer-picker .customer-result');
    await press('ArrowDown');
    await wait('#customer-picker .customer-result:focus');
    await press('Enter');
    if(repair==='paired'){
        await page.waitForFunction(()=>document.querySelector('#choose-customer')?.innerText.includes('Points Member'));
        await due('40.00');
        page.off('request',observe);
        assert.ok(lookups.length && lookups.every(row=>!row.discover_points));
        assert.ok(await page.$eval('#points',el=>el.hidden));
        assert.equal(await page.$('#pending-points'),null);
        const status=await page.evaluate(draft=>new Promise(resolve=>window.PosnicPro.post({
            url:'sales/keyboard-preview',data:JSON.stringify({...draft,redeem_points:2}),quietStatuses:[403]
        },()=>resolve(200),xhr=>resolve(xhr.status))),lookups.at(-1));
        assert.equal(status,403);
        const refused=await page.evaluate(draft=>new Promise(resolve=>{
            const key=crypto.randomUUID();
            window.PosnicPro.post({url:'sales',idempotencyKey:key,quietStatuses:[422],
                data:JSON.stringify({...draft,idempotencyKey:key,redeem_points:2,loyalty_expected_value:1,
                    sales_total:39,payment_mode:'Cash',multi_payment:{Cash:39}})},
                ()=>resolve(200),xhr=>resolve([xhr.status,xhr.responseJSON?.unavailableAdjustment]));
        }),lookups.at(-1));
        assert.deepEqual(refused,[422,'points']);
        assert.equal(await db.collection('loyalty_checkouts').countDocuments(),0);
        assert.equal(await db.collection('stocklogs').countDocuments(),0);
        assert.equal(await db.collection('sales').countDocuments(),0);
        assert.equal((await members.findOne({_id:member})).loyalty.points,20);
        console.log('STATE paired points withheld, unchanged total and balance');
        return;
    }
    await page.waitForSelector('.kb-menu #points:enabled:not([hidden])',{timeout:10000});
    await press('F2');
    await page.keyboard.sendCharacter('Croissant');
    await press('Enter');
    await due('80.00');
    await press('ArrowDown');
    await press('-');
    await due('40.00');
    page.off('request',observe);
    assert.ok(lookups.length>=3);
    assert.equal(lookups.filter(row=>row.discover_points===true).length,1);
    assert.ok(lookups.every(row=>row.review_points===undefined && row.redeem_points===undefined));
    console.log('STATE one discovery across customer selection, second item and quantity change');
    // Receipts and other optional actions can precede Points.
    const focusPoints=async()=>{
        await page.focus('.kb-extra summary');
        const count=await page.$$eval('.kb-menu button',buttons=>buttons.length);
        for(let i=0;i<count;i++){
            await press('ArrowDown');
            if(await page.$('#points:focus'))return;
        }
        assert.fail('Points unreachable from More');
    };
    await focusPoints();
    await press('Enter');
    await wait('#sale-points input:focus');
    await page.keyboard.sendCharacter('10');
    await page.keyboard.down('Enter');
    try {
        await wait('#sale-points button.primary:enabled:focus');
        await page.keyboard.down('Enter');
        assert.ok(await page.$('#sale-points[open] button.primary:focus'),'held Enter applied points');
    } finally {
        await page.keyboard.up('Enter');
    }
    console.log('STATE held Enter stopped at loyalty review');
    await press('Enter');
    await due('35.00');
    await press('F4');
    await wait('#hold-adjustments button:focus');
    assert.equal(await page.$$eval('#hold-adjustments button',rows=>rows.length),1);
    assert.match(await page.$eval('#hold-adjustments',el=>el.innerText),/10.*5[.]00/s);
    assert.ok(await page.$eval('#park-confirm',el=>el.hidden));
    await snap('points-hold');
    await press('Enter');
    await wait('#sale-points input:focus');
    assert.equal(await page.$eval('#sale-points input',el=>el.value),'10');
    await press('Escape');
    await due('35.00');
    // Another till spends points between tender entry and confirmation.
    await press('F9');
    await wait('#cash-given:focus');
    await press('Enter');
    await wait('#confirm:focus:enabled');
    const balance=async (before,after)=>assert.equal((await members.updateOne(
        {_id:member,'loyalty.points':before},{$set:{'loyalty.points':after}})).matchedCount,1);
    await balance(20,3);
    try{
        const denied=page.waitForResponse(r=>r.url().endsWith('/sales/keyboard-preview') && r.status()===422);
        await press('Enter');
        const refusal=await (await denied).json();
        await wait('#points:focus');
        assert.equal(await page.$eval('#cash',el=>el.open),false);
        assert.ok(await page.$('#kb-save:disabled'));
        assert.equal(await page.$$eval('.lines>div',rows=>rows.length),1);
        assert.match(await page.$eval('#sale-cart > [role=status]',el=>el.innerText),/No payment taken.*Points 10.*Available 3/);
        await snap('points-changed');
        assert.equal(refusal.unavailableAdjustment,'points');
        assert.equal(refusal.pointsAvailable,3);
        await press('Enter');
        await wait('#sale-points input:focus');
        assert.equal(await page.$eval('#sale-points input',el=>el.value),'10');
        assert.equal(await page.$eval('#sale-points #available',el=>el.innerText),'Available · 3');
        assert.ok(await page.$('#sale-points input[aria-invalid=true]'));
        assert.match(await page.$eval('#points-result',el=>el.innerText),/No payment taken/);
        await snap('points-recover');
        await press('Tab');
        await press('Tab');
        await wait('#clear-points:focus');
        await press('Enter');
        await due('40.00');
        await focusPoints();
        assert.match(await page.$eval('#points',el=>el.textContent),/Points · 3$/);
        await press('Enter');
        await wait('#sale-points input:focus');
        await page.keyboard.sendCharacter('2');
        await press('Enter');
        await wait('#sale-points button.primary:enabled:focus');
        await press('Enter');
        await due('39.00');
        console.log('STATE lower balance stopped payment, 3 available, revised 2 worth 1');
        if(settle){
            await press('F9');
            await wait('#cash-given:focus');
            await press('Enter');
            await wait('#confirm:focus:enabled');
            await snap('points-payment');
            if(repair){
                assert.equal(db.databaseName,'new_sale_review');
                const proto=Object.getPrototypeOf(db.collection('loyalty_ledger'));
                const insert=proto.insertOne;
                let faults=0;
                proto.insertOne=async function(row,...options){
                    if(this.collectionName==='loyalty_ledger' && String(row.customer_id)===String(member)
                        && row.type==='earn' && faults<2){
                        faults++;
                        throw new Error('Synthetic interrupted earn posting');
                    }
                    return insert.call(this,row,...options);
                };
                try{
                    await press('Enter');
                    await wait('#product-query:focus');
                    await wait('[role=status] button.points-recovery');
                    await snap('pending-points');
                    const viewport=page.viewport();
                    try{
                        for(const width of [1024,390]){
                            await page.setViewport({...viewport,width,height:768});
                            await page.waitForFunction(()=>Array.from(document.querySelectorAll('button.points-recovery')).some(button=>{
                                const box=button.getBoundingClientRect();
                                return box.height>=44 && box.left>=0 && box.right<=innerWidth && box.top>=0 &&
                                    box.bottom<=innerHeight && document.elementFromPoint(box.x+box.width/2,box.y+box.height/2)===button;
                            }),{timeout:3000});
                            await snap('pending-'+width);
                        }
                    }finally{await page.setViewport(viewport);}
                    for(let i=0;i<40 && !await page.$('button.points-recovery:focus');i++)await press('Tab');
                    assert.ok(await page.$('button.points-recovery:focus'));
                    await press('Enter');
                    await page.waitForFunction(()=>document.querySelector('button.points-recovery:focus')?.innerText.includes('Try again'),{timeout:7000});
                    assert.equal(faults,2);
                }finally{proto.insertOne=insert;}
            }
            if(repair==='reopen'){
                const number=await page.$eval('[role=status] .receipt-number',el=>el.textContent);
                assert.match(number,/^#[^# ]+$/);
                assert.ok(!number.includes('undefined'));
                await page.reload({waitUntil:'domcontentloaded'});
                await wait('.keyboard-sale');
                await press('F2');
                await page.keyboard.sendCharacter('Croissant');
                await press('Enter');
                await due('40.00');
                await page.waitForSelector('.kb-menu #pending-points:not([hidden])',{timeout:7000});
                await page.focus('.kb-extra summary');
                for(let i=0;i<10 && !await page.$('#pending-points:focus');i++)await press('ArrowDown');
                await wait('#pending-points:focus');
                await press('Enter');
                await wait('#points-receipts[open]');
                const receipt=await db.collection('sales').findOne({customer_id:member});
                assert.equal(number,'#'+receipt.sales_id);
                assert.equal(await page.$eval('#points-receipts bdi',el=>el.textContent),number);
                await snap('points-reopened');
                await page.keyboard.down('Shift');
                try{await press('Tab');}finally{await page.keyboard.up('Shift');}
                await wait('#points-receipts button.points-recovery:focus');
                await press('Enter');
                await wait('#points-receipts strong.points-recovery');
                await press('Escape');
                await wait('.kb-extra summary:focus');
                assert.ok(await page.$eval('#pending-points',el=>el.hidden));
                await press('F2');
                await due('40.00');
            }else{
                await press('Enter');
                if(repair)await wait('[role=status] strong.points-recovery');
            }
            await wait('#product-query:focus');
            await snap('points-paid');
            assert.equal(await page.$$eval('.lines>div',rows=>rows.length),repair==='reopen'?1:0);
            assert.ok(await page.$eval('#points',button=>button.hidden));
            const sale=await db.collection('sales').findOne({customer_id:member});
            assert.deepEqual([sale.sales_total,sale.multi_payment.Cash,sale.loyalty_redeem_points,sale.loyalty_redeem_value],[39,39,2,1]);
            if(repair){
                const repeat=patch=>page.evaluate(body=>new Promise(resolve=>{
                    const client=window.PosnicPro;
                    const register_id=client.local.get('cash_register_id');
                    client.post({url:'sales/keyboard-points-recovery',quietStatuses:[400,409],
                        data:JSON.stringify({...body,...(register_id?{register_id}:{})})},
                        data=>resolve(data.completed),xhr=>resolve(xhr.status));
                }),{saleId:String(sale._id),expectedBranch:String(sale.branch_id),expectedUser:String(sale.created_by_id),...patch});
                assert.equal(await repeat({expectedUser:'other'}),409);
                assert.equal(await repeat({expectedBranch:'other'}),409);
                assert.equal(await repeat({multi_payment:{Cash:39}}),400);
                assert.equal(await repeat({}),true);
                assert.equal(await db.collection('loyalty_checkouts').countDocuments({sale_id:sale._id}),0);
                console.log('STATE points retry and duplicate acknowledgement passed');
            }
            const entries=await db.collection('loyalty_ledger').find({sale_id:sale._id,customer_id:member}).toArray();
            if(repair)assert.deepEqual(entries.filter(row=>row.type==='earn').map(row=>row.points),[3]);
            assert.deepEqual(entries.filter(row=>row.type==='redeem').map(row=>row.points),[-2]);
            assert.equal((await members.findOne({_id:member})).loyalty.points,3+entries.reduce((sum,row)=>sum+row.points,0));
            assert.equal(await db.collection('sales').countDocuments(),1);
            assert.equal(await db.collection('stocklogs').countDocuments(),1);
            if(repair==='reopen'){
                console.log('STATE reopened pending receipt, repaired with second basket preserved');
                return;
            }
            for(let index=0;index<30 && !await page.$('.sandbox-preview:focus');index++)await press('Tab');
            assert.ok(await page.$('.sandbox-preview:focus'));
            await press('Enter');
            await wait('.sandbox-receipt[open]');
            const slip=await page.$eval('.sandbox-receipt',el=>el.innerText);
            assert.match(slip,/Points\s+[-−]₹1[.]00/);
            assert.match(slip,/₹39[.]00/);
            await snap('points-receipt');
            await press('Escape');
            await wait('#product-query:focus');
            console.log('STATE keyboard settlement 39 cash, 2 redeemed, one sale, one stock movement, receipt, scanner ready');
            return;
        }
    }finally{
        if(!settle)await balance(3,20);
    }
    await page.focus('#points');
    await press('Enter');
    await wait('#clear-points');
    await page.focus('#clear-points');
    await press('Enter');
    await due('40.00');
    await wait('#product-query:focus');
    await press('F4');
    await wait('#park-confirm:focus');
    await press('Escape');
    assert.equal((await members.findOne({_id:member})).loyalty.points,20);
    assert.equal(await db.collection('loyalty_ledger').countDocuments(),0);
    assert.equal(await db.collection('sales').countDocuments(),0);
    assert.equal(await db.collection('stocklogs').countDocuments(),0);
    console.log('STATE points 20, selected 10 worth 5, Escape retained 35, removal restored 40, no postings');
};
