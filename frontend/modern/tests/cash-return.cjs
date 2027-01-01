// Only return items from the new sale in this isolated shop.
const assert=require('node:assert/strict');
module.exports=async function cashReturn(page,{db},session){
    assert.match(page.url(),/^http:\/\/(localhost|127\.0\.0\.1):\d+\//);
    const capture=async name=>{
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/'+name+'.png'});
    };
    const key=name=>page.keyboard.press(name);
    const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:10000});
    await wait('#product-query');
    const request=(url,data)=>page.evaluate(({url,data})=>new Promise(resolve=>window.PosnicPro.post({
        url,data:JSON.stringify(data),quietStatuses:[400,403,404,409]
    },()=>resolve(200),xhr=>resolve(xhr.status))),{url,data});
    const read='sales/keyboard-return-review',write='sales/keyboard-return';
    const scope={register_id:session.registerId,expectedBranch:session.branch,expectedUser:session.user,currency:session.currency,digits:session.digits};
    if(process.argv.includes('--write-only')){
        assert.equal(session.canReturn,false);
        assert.equal(await page.$('#find-return'),null);
        for(const url of [read,write])assert.equal(await request(url,{...scope,number:'T-0'}),403);
        console.log('STATE write-only user denied lookup and record');
        return;
    }
    assert.equal(session.canReturn,true);
    const sales=db.collection('sales');
    const stock=async()=> (await db.collection('items').findOne({name:'Croissant'})).available_quantity;
    const before=await stock();
    assert.equal(await sales.countDocuments(),0);
    if(session.salesTeamEnabled){
        await page.focus('#product-query');
        await page.keyboard.type('PNSELL1-00000000-0000-4000-8000-000000000154');
        await key('Enter');
        await page.waitForFunction(()=>document.querySelector('.seller-trigger')?.textContent.includes('Meena'));
    }
    for(let i=1;i<=3;i++){
        await page.focus('#product-query');
        await page.keyboard.type('Cro');
        await key('Enter');
        await page.waitForFunction(count=>document.querySelector('#kb-save:enabled') &&
            document.querySelector('#product-query').value==='' &&
            document.querySelector('.lines').textContent.includes(String(40*count)),{},i);
    }
    const customerReturn=process.argv.includes('--customer-return');
    const customerName='Till Sample Buyer';
    if(customerReturn){
        await key('F3');
        await wait('#new-name');
        await page.keyboard.type(customerName);
        await key('Enter');
        await page.waitForFunction(()=>!document.querySelector('#customer-entry').open);
        assert.equal(await page.$eval('#choose-customer',el=>el.textContent),customerName);
        await page.waitForSelector('#kb-save:enabled');
        await capture('linked-sale');
    }
    await page.keyboard.down('Shift');
    await key('F9');
    await page.keyboard.up('Shift');
    await page.waitForFunction(()=>!document.querySelector('.lines').childElementCount);
    const sale=await sales.findOne({});
    const stockCursor=async()=> (await db.collection('items').findOne({name:'Croissant'})).updated_date;
    let previousStockUpdate=await stockCursor();
    if(session.salesTeamEnabled)assert.equal(sale.salesperson_credit.id,'000000000000000000000154');
    assert.equal(sale.sales_total,120);
    assert.equal(sale.currencyCode,session.currency);
    assert.equal(sale.currencyDigits,session.digits);
    assert.equal(await stock(),before-3);
    console.log('STATE cash bill',sale.currencyCode,sale.currencyDigits,!!sale.customer_id,sale.items.length);
    assert.equal(await request(read,{...scope,number:sale.sales_id,expectedBranch:'000000000000000000000000'}),409);
    assert.equal(await request(read,{...scope,number:sale.sales_id,expectedUser:'000000000000000000000000'}),409);
    assert.equal(await request(read,{...scope,number:sale.sales_id+'-missing'}),404);
    if(customerReturn){
        const customers=db.collection('customers');
        const buyer=await customers.findOne({name:customerName});
        assert.ok(buyer && sale.customer_id && sale.customer_id.equals(buyer._id));
        const users=db.collection('users');
        const user=await users.findOne({_id:sale.user_id});
        assert.ok(user);
        const byId={...scope,id:String(sale._id)};
        try{
            await users.updateOne({_id:user._id},{$set:{usertype:'cashier',access:{sales:{read:true,write:true},customer:{read:false},pos:{refund:true}}}});
            for(const url of [read,write])assert.equal(await request(url,byId),403,'revoked customer access');
        }finally{
            await users.updateOne({_id:user._id},{$set:{usertype:user.usertype,access:user.access}});
        }
        try{
            await customers.updateOne({_id:buyer._id},{$set:{branch_id:null}});
            for(const url of [read,write])assert.equal(await request(url,byId),404,'wrong branch');
        }finally{
            await customers.updateOne({_id:buyer._id},{$set:{branch_id:buyer.branch_id}});
        }
        const ledger=db.collection('loyalty_ledger');
        const {insertedId}=await ledger.insertOne({license:sale.license,sale_id:sale._id,customer_id:buyer._id,points:1});
        try{
            const result=await page.evaluate(({url,data})=>new Promise(resolve=>window.PosnicPro.post({
                url,data:JSON.stringify(data)
            },resolve,()=>resolve(null))),{url:read,data:byId});
            assert.equal(result?.loyaltyRestricted,true);
            assert.equal(result.lines,undefined);
            assert.ok(!JSON.stringify(result).includes(customerName));
            assert.ok(!JSON.stringify(result).includes(String(buyer._id)));
            assert.equal(await request(write,byId),409);
        }finally{
            await ledger.deleteOne({_id:insertedId});
        }
        console.log('STATE linked buyer, access revoked, wrong branch and loyalty receipt blocked');
    }
    if(process.argv.includes('--revoke-refund')){
        const users=db.collection('users');
        let reads=0;
        page.on('request',r=>{if(new URL(r.url()).pathname==='/sales/keyboard-return-review')reads++;});
        const browse=async()=>{
            await wait('.kb-extra summary');
            await page.click('.kb-extra summary');
            await page.click('#browse-receipts');
            await wait('#receipt-picker li > button');
            await page.click('#receipt-picker li > button');
            await wait('#receipt-picker .receipt-lines div');
            assert.match(await page.$eval('#receipt-picker .receipt-lines',el=>el.innerText),/Croissant/);
        };
        assert.equal((await users.updateOne({_id:sale.user_id},{$set:{usertype:'cashier',
            'access.pos.refund':false,'access.pos.reprint_receipt':true}})).modifiedCount,1);
        const denied=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales/keyboard-return-review',{timeout:10000});
        await browse();
        assert.equal((await denied).status(),403);
        assert.equal(await page.$('#receipt-picker .return-items'),null);
        await key('Escape');
        await page.reload();
        await wait('#product-query');
        assert.equal(await page.$('#find-return'),null);
        await browse();
        assert.equal(await page.$('#receipt-picker .return-items'),null);
        assert.equal(reads,1,'No refund request after the restricted role reloads');
        assert.equal(await stock(),before-3);
        assert.equal(await db.collection('stocklogs').countDocuments(),1);
        await capture('history-without-return');
        console.log('STATE receipt remains readable after refund revoked, no refund requests after reload');
        return;
    }
    const reviewed=await page.evaluate(scope=>new Promise((resolve,reject)=>window.PosnicPro.post({
        url:'sales/keyboard-return-review',data:JSON.stringify(scope)
    },resolve,()=>reject(Error('Return lookup failed')))),{...scope,id:String(sale._id)});
    if(process.argv.includes('--exchange-review')){
        const products=db.collection('items');
        const roll=await products.findOne({name:'Cinnamon Roll'});
        const original={id:reviewed.id,revision:reviewed.revision,count:0,method:'Cash',
            lines:[{key:reviewed.lines[0].key,quantity:1}]};
        const item={item_id:String(roll._id),item_quantity:1};
        const draft={register_id:scope.register_id,expectedBranch:session.branch,expectedUser:session.user,
            counter_money:{currency:session.currency,digits:session.digits},customer_id:'',
            extra_discount:0,extra_discount_type:'price',items:[item],exchangeReturn:original};
        const preview=overrides=>page.evaluate(data=>new Promise(resolve=>window.PosnicPro.post({
            url:'sales/keyboard-preview',data:JSON.stringify(data),quietStatuses:[400,403,404,409,422]
        },result=>resolve({status:200,review:result.exchangeReview}),xhr=>resolve({status:xhr.status}))),{...draft,...overrides});
        const snapshot=()=>Promise.all(['sales','stocklogs','cashregister','items','loyalty_ledger'].map(
            collection=>db.collection(collection).find().sort({_id:1}).toArray()));
        const beforeReview=await snapshot();
        const initial=await preview({});
        console.log('STATE exchange price',initial.status,initial.review?.direction,initial.review?.difference);
        assert.equal(initial.status,200);
        const priced=initial.review;
        assert.equal(priced?.reviewOnly,true);
        assert.deepEqual([priced.id,priced.number,priced.credit,priced.price,priced.direction,priced.difference],
            [original.id,sale.sales_id,40,60,'collect',20]);
        assert.ok(priced.revision && priced.selected.length===1);
        assert.deepEqual((await preview({})).review,priced);
        for(const [discount,direction,delta] of [[20,'even',0],[25,'refund',5]]){
            const revised=(await preview({extra_discount:discount})).review;
            assert.equal(revised.direction,direction);
            assert.equal(revised.difference,delta);
            assert.notEqual(revised.revision,priced.revision);
        }
        for(const bad of [{...original,revision:'changed'},{...original,count:1},
            {...original,lines:[...original.lines,...original.lines]},{...original,method:'Card'},
            {...original,finishWallet:'unexpected'}]){
            assert.ok([400,409,422].includes((await preview({exchangeReturn:bad})).status));
        }
        for(const bad of [{expectedUser:'other'},{expectedBranch:'other'},{counter_money:{currency:'USD',digits:2}},
            {items:[{...item,item_quantity:roll.available_quantity+1}]},{customer_id:'000000000000000000000123'}]){
            assert.ok([400,409,422].includes((await preview(bad)).status));
        }
        assert.equal(priced.currencyCode,session.currency);
        assert.equal(priced.currencyDigits,session.digits);
        assert.equal(await request(write,{...scope,exchangeReturn:original}),400);
        const users=db.collection('users');
        const operator=await users.findOne({_id:sale.user_id});
        // Change access after pricing in the isolated in-process shop.
        if(process.argv.includes('--exchange-confirm')){
            const requestId=require('node:crypto').randomBytes(12).toString('hex');
            const confirmation={action:'confirm',request:requestId,revision:priced.revision,number:priced.number,
                credit:40,price:60,difference:20,direction:'collect'};
            const send=(changes={},data=draft)=>page.evaluate(body=>new Promise(resolve=>window.PosnicPro.post({
                url:'sales/keyboard-exchange',data:JSON.stringify(body),quietStatuses:[400,403,404,409,422]
            },result=>resolve({status:200,...result}),xhr=>resolve({status:xhr.status}))),{draft:data,confirmation:{...confirmation,...changes}});
            const journal=db.collection('sale_exchange_commands');
            assert.equal((await send()).status,404);
            process.env.POSNIC_DEMO_CASH_EXCHANGE='1';
            try{
                for(const change of [{revision:'different'},{number:'other'},{direction:'refund'},{credit:45},{price:61},{difference:19},{action:'recover'}]){
                    assert.equal((await send(change)).status,409);
                }
                assert.equal((await send({},{...draft,extra_discount:10})).status,400);
                assert.equal(await journal.countDocuments(),0);
                assert.deepEqual(await snapshot(),beforeReview);
                const changed={...draft,items:[{...item,item_quantity:2}]};
                assert.equal((await send({},changed)).status,409);
                assert.equal((await send({},{...draft,expectedUser:'other'})).status,409);
                assert.equal((await send({},{...draft,expectedBranch:'other'})).status,409);
                const originalPairing=process.env.POSNIC_SYNC_PAIRED;
                try{
                    process.env.POSNIC_SYNC_PAIRED='true';
                    assert.equal((await send()).status,409);
                }finally{
                    if(originalPairing===undefined)delete process.env.POSNIC_SYNC_PAIRED;
                    else process.env.POSNIC_SYNC_PAIRED=originalPairing;
                }
                const denied=async action=>{
                    try{
                        await users.updateOne({_id:sale.user_id},{$set:{usertype:'cashier',
                            access:{sales:{read:true,write:true},pos:{refund:false}}}});
                        assert.equal((await send({action})).status,403);
                    }finally{await users.replaceOne({_id:operator._id},operator);}
                };
                await denied('confirm');
                assert.deepEqual(await snapshot(),beforeReview);
                assert.equal(await journal.countDocuments(),0);
                const attempts=await Promise.all([send(),send()]);
                assert.ok(attempts.every(r=>[200,409].includes(r.status)));
                const result=attempts.find(r=>r.status===200)||attempts[0];
                console.log('STATE exchange settlement',result.status,result.state,await journal.countDocuments(),await sales.countDocuments());
                assert.equal(result.status,200);
                assert.equal(result.state,'done');
                assert.equal(result.receipt.original,sale.sales_id);
                assert.equal(result.receipt.difference,20);
                const after=await snapshot();
                assert.equal(after[0].length,2);
                assert.equal(await stock(),before-2);
                assert.equal((await products.findOne({_id:roll._id})).available_quantity,roll.available_quantity-1);
                assert.equal(after[1].length,beforeReview[1].length+2);
                assert.equal(after[2][0].register_sales.reduce((sum,row)=>sum+row.register_amount,0),140);
                assert.equal(await journal.countDocuments({state:'done'}),1);
                assert.equal(await db.collection('audit_log').countDocuments({event:'sale_refund'}),1);
                for(const changes of [{price:61},{credit:41},{number:'other'},{revision:'other'},{request:'123456789012345678901234'}]){
                    assert.equal((await send({action:'recover',...changes})).status,409);
                }
                await denied('recover');
                assert.equal((await send({action:'recover'},changed)).status,409);
                assert.equal((await send({action:'recover'},{...draft,exchangeReturn:{...original,count:1}})).status,409);
                assert.deepEqual(await send({action:'recover'}),result);
                assert.equal((await send()).status,409);
                assert.deepEqual(await snapshot(),after);
                console.log('PASS signed-in exchange 120 - 40 + 60 = 140, one audit, exact recovery and no replay');
            }finally{delete process.env.POSNIC_DEMO_CASH_EXCHANGE;}
            return;
        }
        const native=require('../../../api/src/services/sale.service');
        const drawers=db.collection('cashregister');
        const shift=await drawers.findOne({register_status:'Opened'});
        const branches=db.collection('branches');
        const outlet=await branches.findOne({_id:sale.branch_id});
        const accessCases=[
            [branches,outlet,{currencyCode:'USD'},409],
            [drawers,shift,{currencyDigits:3},409],
            [users,operator,{usertype:'cashier',access:{sales:{read:true,write:true},pos:{refund:false}}},403],
            [users,operator,{usertype:'cashier',access:{sales:{read:true,write:true},pos:{refund:true,refund_max_amount:10}}},403],
            [users,operator,{usertype:'cashier',access:{sales:{read:true,write:true,session_filter:true},pos:{refund:true}}},403],
            [drawers,shift,{lock_device_id:'other-till'},409],
            [drawers,shift,{register_status:'Closed'},409],
        ];
        const observed=[];
        for(const [collection,saved,fields] of accessCases){
            const originalReturn=native.returnSalesOrder;
            let changed=false;
            native.returnSalesOrder=async function(...args){
                const result=await originalReturn.apply(this,args);
                if(args[1]?.preview && result.status){
                    changed=true;
                    await collection.updateOne({_id:saved._id},{$set:fields});
                }
                return result;
            };
            try{
                observed.push((await preview({})).status);
                assert.equal(changed,true);
            }finally{
                native.returnSalesOrder=originalReturn;
                await collection.replaceOne({_id:saved._id},saved);
            }
        }
        console.log('STATE exchange late access',observed.join(','));
        assert.deepEqual(observed,accessCases.map(row=>row[3]));
        assert.deepEqual((await preview({})).review,priced);
        assert.deepEqual(await snapshot(),beforeReview);
        const sessions=db.collection('user_sessions');
        const login={license:sale.license,branch_id:sale.branch_id,user_id:sale.user_id,is_active:true,
            logout_time:null,login_time:new Date(+sale.date-1000)};
        assert.ok(Number.isFinite(+login.login_time));
        const active=await sessions.insertOne(login);
        try{
            await users.updateOne({_id:sale.user_id},{$set:{usertype:'cashier',
                access:{sales:{read:true,write:true,session_filter:true},pos:{refund:true}}}});
            assert.equal(await request(read,{...scope,id:original.id}),200);
            assert.equal((await preview({})).status,200);
            await sessions.updateOne({_id:active.insertedId},{$set:{login_time:new Date(+sale.date+1)}});
            const prior=[await request(read,{...scope,id:original.id}),(await preview({})).status];
            console.log('STATE earlier session denied',prior.join(','));
            assert.deepEqual(prior,[403,403]);
        }finally{
            await sessions.updateOne({_id:active.insertedId},{$set:{is_active:false,logout_time:new Date()}});
            await users.replaceOne({_id:operator._id},operator);
        }
        const refundDraft={...scope,id:original.id,revision:original.revision,count:0,lines:original.lines};
        const quote=await page.evaluate(({url,data})=>new Promise((resolve,reject)=>window.PosnicPro.post({
            url,data:JSON.stringify(data)
        },resolve,()=>reject(Error('Refund preview failed')))),{url:read,data:refundDraft});
        const postRefund=native.returnSalesOrder;
        let atWrite=false;
        native.returnSalesOrder=async function(...args){
            if(!args[1]?.preview){
                atWrite=true;
                await users.updateOne({_id:sale.user_id},{$set:{usertype:'cashier',
                    access:{sales:{read:true,write:true},pos:{refund:false}}}});
            }
            return postRefund.apply(this,args);
        };
        try{
            const status=await request(write,{...refundDraft,confirm:quote.confirm,requestId:quote.requestId});
            console.log('STATE refund revoked immediately before lock',status);
            assert.equal(atWrite,true);
            assert.equal(status,403);
        }finally{
            native.returnSalesOrder=postRefund;
            await users.replaceOne({_id:operator._id},operator);
        }
        assert.deepEqual(await snapshot(),beforeReview);
        let afterLock=false;
        native.returnSalesOrder=async function(data,options){
            if(options.preview)return postRefund.call(this,data,options);
            const check=options.beforeRefund;
            return postRefund.call(this,data,{...options,beforeRefund:async()=>{
                if((await sales.findOne({_id:sale._id})).return_refund_lock){
                    afterLock=true;
                    await users.updateOne({_id:sale.user_id},{$set:{usertype:'cashier',
                        access:{sales:{read:true,write:true},pos:{refund:true,refund_max_amount:5}}}});
                }
                await check();
            }});
        };
        try{
            const status=await request(write,{...refundDraft,confirm:quote.confirm,requestId:quote.requestId});
            console.log('STATE refund limit lowered after lock',status);
            assert.equal(afterLock,true);
            assert.equal(status,403);
        }finally{
            native.returnSalesOrder=postRefund;
            await users.replaceOne({_id:operator._id},operator);
        }
        assert.deepEqual(await snapshot(),beforeReview);
        const product={_id:roll._id};
        try{
            await users.updateOne({_id:sale.user_id},{$set:{usertype:'cashier',
                access:{sales:{read:true,write:true},pos:{refund:false}}}});
            assert.equal((await preview({})).status,403);
        }finally{
            await users.updateOne({_id:sale.user_id},{$set:{usertype:operator.usertype,access:operator.access}});
        }
        try{
            await products.updateOne(product,{$set:{selling_price:71}});
            const repriced=await preview({});
            assert.equal(repriced.review.price,71);
            assert.equal(repriced.review.difference,31);
            assert.notEqual(repriced.review.revision,priced.revision);
            await products.updateOne(product,{$set:{available_quantity:0}});
            assert.equal((await preview({})).status,409);
        }finally{
            await products.updateOne(product,{$set:{selling_price:roll.selling_price,available_quantity:roll.available_quantity}});
        }
        const pack=(unit,factor,count)=>({...item,item_quantity:count,item_unit:unit,line_id:'pack_'+unit,
            counter_pack:{base:'kg',factor}});
        const box=pack('box',1/3,3);
        const kilo=pack('kg',1,1);
        try{
            await products.updateOne(product,{$set:{unit:'kg',available_quantity:2,
                selling_units:[{unit:'box',factor:1/3,price:20,whole_units:true}]}});
            const combined=await preview({items:[box,kilo]});
            assert.equal(combined.status,200);
            assert.equal(combined.review.price,120);
            await products.updateOne(product,{$set:{available_quantity:1.999999999}});
            assert.equal((await preview({items:[box,kilo]})).status,409);
            assert.equal((await preview({items:[box]})).status,200);
            assert.equal((await preview({items:[pack('box',0.5,3)]})).status,422);
        }finally{
            await products.replaceOne(product,roll);
        }
        const source={_id:sale._id};
        try{
            // The receipt version deliberately ignores unrelated timestamp changes.
            await sales.updateOne(source,{$set:{updated_date:new Date(+sale.updated_date+1000)}});
            assert.deepEqual((await preview({})).review,priced);
            await sales.updateOne(source,{$set:{extra_discount:1}});
            assert.equal((await preview({})).status,409);
        }finally{
            await sales.replaceOne(source,sale);
        }
        assert.deepEqual((await preview({})).review,priced);
        console.log('PASS role, source version, replacement price and stock changes');
        if(process.argv.includes('--exchange-launcher')){
            const mode=process.argv.includes('--exchange-cheaper')?'refund':process.argv.includes('--exchange-even')?'even':'collect';
            const price={refund:30,even:40,collect:60}[mode];
            const layout={refund:'grid',even:'modern',collect:'keyboard'}[mode];
            assert.deepEqual(await snapshot(),beforeReview);
            if(price!==60)await products.updateOne(product,{$set:{selling_price:price}});
            const beforeLaunch=await snapshot();
            const url=new URL(page.url());
            url.searchParams.set('exchangeReview','1');
            if(process.argv.includes('--exchange-ui'))process.env.POSNIC_DEMO_CASH_EXCHANGE='1';
            await page.goto(url.href);
            await wait('#find-return');
            await page.select('.layout-choice',layout);
            await wait('#find-return:enabled');
            assert.equal(await page.$eval('.layout-choice',el=>el.value),layout);
            await page.focus('#find-return');
            await key('Enter');
            await wait('#refund-number:focus');
            await page.keyboard.type(sale.sales_id);
            await key('Enter');
            await wait('#refund .refund-line input:focus');
            await key('ArrowUp');
            await wait('#start-exchange:not([hidden]):enabled');
            await page.focus('#start-exchange');
            await key('Enter');
            await wait('#exchange input[type=search]:focus');
            await page.keyboard.type('Cinn');
            await wait('#exchange .matches button:enabled');
            await key('Enter');
            await wait('#exchange .matches button:focus');
            await key('Enter');
            await wait('#exchange .replacements button');
            await page.focus('#exchange .primary');
            await key('Enter');
            await wait('#exchange .difference');
            const text=await page.$eval('#exchange .summary',el=>el.innerText);
            assert.match(text,/Cinnamon Roll/);
            assert.ok(text.includes('₹'+Math.abs(price-40).toFixed(2)));
            if(process.argv.includes('--exchange-ui')){
                assert.ok(text.includes({refund:'Give cash back',even:'Even exchange',collect:'Collect cash'}[mode]));
                console.log('STATE exchange confirmation',layout,mode,price);
                assert.equal(await page.$eval('#exchange .primary',b=>b.hidden),false);
                assert.equal(await page.$eval('#exchange-heading',el=>document.activeElement===el),true);
                assert.deepEqual(await snapshot(),beforeLaunch);
                await capture('confirm');
                const requests=[];
                page.on('request',r=>{
                    if(new URL(r.url()).pathname==='/sales/keyboard-exchange')
                        requests.push(JSON.parse(r.postData()));
                });
                const lost=process.argv.includes('--exchange-lost');
                if(lost)await page.evaluate(()=>{
                    const post=window.PosnicPro.post;
                    window.PosnicPro.post=function(params,done,fail){
                        if(params.url!=='sales/keyboard-exchange')return post.call(this,params,done,fail);
                        return post.call(this,params,()=>fail({status:0}),fail);
                    };
                });
                await page.focus('#exchange .primary');
                await page.keyboard.down('Enter');
                await page.keyboard.down('Enter');
                await page.keyboard.up('Enter');
                let otherReceipt;
                const marker=()=>page.evaluate(()=>Object.entries(localStorage).filter(([k])=>k.startsWith('posnic.till.exchange.v1.')));
                const changeTill=async (field,value)=>page.evaluate(async ({field,value})=>{
                    const previous=localStorage.getItem(field);
                    const other=document.createElement('iframe');
                    other.hidden=true;
                    document.body.append(other);
                    try{
                        await new Promise((resolve,reject)=>{
                            const timer=setTimeout(()=>reject(Error("No storage event")),3000);
                            window.addEventListener('storage',function changed(event){
                                if(event.key!==field)return;
                                window.removeEventListener('storage',changed);
                                clearTimeout(timer);
                                resolve();
                            });
                            other.contentWindow.localStorage.setItem(field,value);
                        });
                        return previous;
                    }finally{other.remove();}
                },{field,value});
                if(lost){
                    await page.waitForFunction(()=>document.querySelector('#exchange .primary').textContent==='Check exchange',{timeout:12000});
                    const stored=await marker();
                    assert.equal(stored.length,1);
                    assert.deepEqual(Object.keys(JSON.parse(stored[0][1])).sort(),['confirmation','id','reference']);
                    assert.doesNotMatch(stored[0][1],/item_id|Cinnamon|customer|items|lines/);
                    await capture('check');
                    for(const field of ['cash_register_id','branch_id_set','userid']){
                        const previous=await changeTill(field,'000000000000000000999999');
                        assert.ok(previous);
                        await wait('#exchange .receipt-context button:focus');
                        if(field==='cash_register_id')await capture('different-register');
                        assert.equal(await page.evaluate(()=>['#exchange','#refund'].every(selector=>{
                            const el=document.querySelector(selector);
                            return !el.innerText.includes('Croissant')&&!el.innerText.includes('₹')&&
                                el.querySelector('.primary').getBoundingClientRect().width===0;
                        })),true);
                        await changeTill(field,previous);
                        await wait('#exchange .primary:focus');
                        assert.deepEqual(await marker(),stored);
                        assert.equal(requests.length,1);
                        console.log('PASS protected exchange on switch',field);
                    }
                    if(process.argv.includes('--exchange-revoked')){
                        await users.updateOne({_id:operator._id},{$set:{usertype:'cashier',
                            access:{sales:{read:true,write:true},pos:{refund:false}}}});
                        try{
                            const denied=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales/keyboard-exchange');
                            await key('Enter');
                            assert.equal((await denied).status(),403);
                            await wait('#exchange .receipt-context button:focus');
                            await capture('denied');
                            assert.deepEqual(await marker(),stored);
                            await page.reload();
                            await wait('#product-query');
                            assert.equal(await page.$('#find-return'),null);
                            assert.equal(await page.$('#exchange[open]'),null);
                            assert.deepEqual(await marker(),stored);
                        }finally{await users.replaceOne({_id:operator._id},operator);}
                        await page.reload();
                        await wait('#exchange[open] .primary:focus');
                        assert.deepEqual(requests.map(r=>r.confirmation.action),['confirm','recover']);
                        console.log('PASS denied lookup retained marker and restored after access returned');
                    }
                    await key('Escape');
                    await page.waitForFunction(()=>!document.querySelector('dialog[open]'));
                    if(process.argv.includes('--exchange-unrelated')){
                        if(layout!=='keyboard')await page.select('.layout-choice','keyboard');
                        const original=await sales.distinct('sales_id');
                        await page.focus('#product-query');
                        await page.keyboard.type('Cro');
                        await key('Enter');
                        await wait('#kb-save:enabled');
                        await page.keyboard.down('Shift');
                        await key('F9');
                        await page.keyboard.up('Shift');
                        await page.waitForFunction(()=>!document.querySelector('.lines').childElementCount);
                        otherReceipt=(await sales.findOne({sales_id:{$nin:original}})).sales_id;
                        const menu=await page.$eval('#browse-receipts',b=>b.closest('details').className);
                        await page.click('.'+menu+' summary');
                        await page.click('#browse-receipts');
                        await wait('#receipt-picker li > button');
                        await page.keyboard.type(otherReceipt);
                        await key('Enter');
                        await wait('#receipt-picker li > button:focus');
                        await key('Enter');
                        await wait('#receipt-picker .return-items');
                        await page.click('#receipt-picker .return-items');
                        await capture('other');
                        await wait('#refund[open] .refund-line input:focus');
                        assert.ok(await page.$eval('#refund h2',(el,id)=>el.textContent.includes('#'+id),otherReceipt));
                        assert.ok(await page.$eval('#start-exchange',el=>el.hidden));
                        assert.deepEqual(await marker(),stored);
                        await key('Escape');
                        await page.waitForFunction(()=>!document.querySelector('#refund[open]'));
                        for(const bad of ['', '{', JSON.stringify({...JSON.parse(stored[0][1]),id:['a'.repeat(24)]})]){
                            await page.evaluate((key,value)=>localStorage.setItem(key,value),stored[0][0],bad);
                            await page.click('#receipt-picker .return-items');
                            await page.waitForFunction(()=>document.querySelector('#refund[open]')?.innerText.includes('Do not move cash'),{timeout:5000});
                            assert.equal(await page.$('#refund .refund-line input'),null);
                            if(!bad)await capture('damaged');
                            assert.deepEqual(await marker(),[[stored[0][0],bad]]);
                            await key('Escape');
                            await page.waitForFunction(()=>!document.querySelector('#refund[open]'));
                        }
                        await page.evaluate(([key,value])=>localStorage.setItem(key,value),stored[0]);
                        // Leave the exchange unresolved while an independent cash refund also loses its reply.
                        await page.focus('#receipt-picker .return-items');
                        await key('Enter');
                        await wait('#refund .refund-line input:focus');
                        await key('ArrowUp');
                        await key('Enter');
                        await wait('#refund footer button[type=button]:focus');
                        await key('Tab');
                        await wait('#refund .primary:focus');
                        const posts=[];
                        const watch=req=>{
                            if(new URL(req.url()).pathname==='/sales/keyboard-return')posts.push(JSON.parse(req.postData()));
                        };
                        page.on('request',watch);
                        await page.evaluate(()=>{
                            const post=window.PosnicPro.post;
                            window.PosnicPro.post=function(params,done,fail){
                                if(params.url!=='sales/keyboard-return')return post.call(this,params,done,fail);
                                window.PosnicPro.post=post;
                                return post.call(this,params,()=>fail({status:0}),fail);
                            };
                        });
                        await key('Enter');
                        await page.waitForFunction(()=>document.querySelector('#refund .primary').textContent==='Check refund history',{timeout:10000});
                        await capture('two-pending');
                        const refundKeys=()=>page.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('posnic.till.return.v1.')));
                        assert.equal((await refundKeys()).length,1);
                        assert.deepEqual(await marker(),stored);
                        await page.focus('#refund .primary');
                        await key('Enter');
                        await page.waitForFunction(()=>document.querySelector('#refund').innerText.includes('Refund recorded.'),{timeout:10000});
                        await capture('other-recorded');
                        page.off('request',watch);
                        assert.equal(posts.length,1);
                        assert.equal(posts[0].pendingExchangeSource,String(sale._id));
                        const other=await sales.findOne({sales_id:otherReceipt});
                        assert.equal(posts[0].id,String(other._id));
                        assert.equal(other.return_refund_transactions.length,1);
                        const [entry]=other.return_refund_transactions;
                        assert.equal(entry.till_request_id,posts[0].requestId);
                        assert.equal(entry.amount,40);
                        assert.ok(await page.$eval('#refund section',(el,id)=>el.textContent.includes(id),entry.return_id));
                        await key('Escape');
                        await page.waitForFunction(()=>!Object.keys(localStorage).some(k=>k.startsWith('posnic.till.return.v1.')),{timeout:5000});
                        assert.deepEqual(await marker(),stored);
                        console.log('PASS lost independent refund recovered once and preserved pending exchange');
                        if(await page.$('#receipt-picker[open]'))await key('Escape');
                        await page.waitForFunction(()=>!document.querySelector('dialog[open]'));
                        assert.equal(requests.length,1);
                        console.log('PASS unrelated receipt and three damaged references');
                        delete process.env.POSNIC_DEMO_CASH_EXCHANGE;
                        try{
                            await page.reload();
                            await wait('#find-return');
                            await page.focus('#find-return');
                            await key('Enter');
                            await wait('#refund-number:focus');
                            await page.keyboard.type(sale.sales_id);
                            await key('Enter');
                            await page.waitForFunction(()=>document.querySelector('#refund[open]')?.innerText.includes('Do not move cash'),{timeout:5000});
                            assert.equal(await page.$('#refund .refund-line input'),null);
                            assert.deepEqual(await marker(),stored);
                            assert.equal(requests.length,1);
                            await capture('disabled');
                            await key('Escape');
                            await page.waitForFunction(()=>!document.querySelector('dialog[open]'));
                            const linked=await sales.findOne({exchange_origin:{$exists:true}});
                            assert.equal(String(linked.exchange_origin.sale_id),String(sale._id));
                            await page.focus('#find-return');
                            await key('Enter');
                            await wait('#refund-number:focus');
                            await page.keyboard.type(linked.sales_id);
                            await key('Enter');
                            await page.waitForFunction(()=>document.querySelector('#refund .refund-line input')||
                                document.querySelector('#refund')?.innerText.includes('Do not move cash'));
                            await capture('linked');
                            const exposed=!!await page.$('#refund .refund-line input');
                            console.log('STATE linked replacement offered return before recovery',exposed);
                            assert.equal(exposed,false);
                            const linkedCheck={...scope,id:String(linked._id),pendingExchangeSource:String(sale._id)};
                            assert.equal(await request(read,{...linkedCheck,pendingExchangeSource:[String(sale._id)]}),400);
                            const readReplacement=data=>page.evaluate(data=>new Promise((resolve,reject)=>window.PosnicPro.post({
                                url:'sales/keyboard-return-review',data:JSON.stringify(data)
                            },resolve,()=>reject(Error('Replacement review failed')))),data);
                            const guarded=await readReplacement(linkedCheck);
                            assert.equal(guarded.independentOfExchange,false);
                            assert.equal(guarded.lines,undefined);
                            // Model a stale confirmation opened by a different tab before the local warning.
                            const old=await readReplacement({...scope,id:linkedCheck.id});
                            const lines=[{key:old.lines[0].key,quantity:1}];
                            const stale={...scope,id:linkedCheck.id,count:0,revision:old.revision,lines};
                            const priced=await readReplacement(stale);
                            assert.equal(priced.confirm,price);
                            const blocked=await page.evaluate(data=>new Promise(resolve=>window.PosnicPro.post({
                                url:'sales/keyboard-return',data:JSON.stringify(data),quietStatuses:[409]
                            },()=>resolve('posted'),xhr=>resolve(xhr.responseJSON?.code||JSON.parse(xhr.responseText).code))),{
                                ...stale,...linkedCheck,confirm:priced.confirm,requestId:priced.requestId
                            });
                            assert.equal(blocked,'EXCHANGE_UNCONFIRMED');
                            console.log('PASS linked submission declined before posting');
                            assert.deepEqual(await marker(),stored);
                            assert.equal(requests.length,1);
                        }finally{process.env.POSNIC_DEMO_CASH_EXCHANGE='1';}
                        await page.reload();
                        await wait('#exchange[open] .primary:focus');
                        await key('Escape');
                        await page.waitForFunction(()=>!document.querySelector('dialog[open]'));
                        console.log('PASS original protected after disabling and re-enabling exchange');
                    }
                    await page.focus('#find-return');
                    await key('Enter');
                    await wait('#exchange[open] .primary:focus');
                    assert.deepEqual(await marker(),stored);
                    const restart=new URL(page.url());
                    restart.searchParams.delete('exchangeReview');
                    await page.goto(restart.href);
                    await wait('#exchange[open] .primary:focus');
                    await page.setViewport({width:320,height:568});
                    await capture('recovered');
                    assert.equal(await page.$eval('#exchange',el=>el.scrollWidth<=el.clientWidth),true);
                    await key('Enter');
                }
                await page.waitForFunction(()=>document.querySelector('#exchange-heading').textContent==='Exchange recorded',{timeout:12000});
                await capture('done');
                assert.equal(await page.$$eval('#exchange .bill-number',nodes=>nodes.length===2&&
                    nodes.every(el=>el.clientHeight<32)),true);
                const difference=await page.$eval('#exchange .difference',el=>el.innerText);
                assert.ok(difference.includes({refund:'Net cash out',even:'Even exchange',collect:'Net cash in'}[mode]));
                assert.ok(difference.includes('₹'+Math.abs(price-40).toFixed(2)));
                if(lost){
                    const caution=await page.$eval('#exchange [role=alert]',el=>el.innerText);
                    assert.equal(caution,mode==='even'?'No cash change':
                        'Already recorded. Check cash handed over before moving any money.');
                }
                assert.deepEqual(await marker(),[]);
                const deniedLookup=lost&&process.argv.includes('--exchange-revoked');
                assert.deepEqual(requests.map(r=>r.confirmation.action),deniedLookup?
                    ['confirm','recover','recover']:lost?['confirm','recover']:['confirm']);
                if(deniedLookup)assert.deepEqual(requests[2],requests[1]);
                if(lost){
                    assert.equal(requests[1].confirmation.request,requests[0].confirmation.request);
                    assert.equal(requests[1].draft.items,undefined);
                    assert.equal(await request('sales/keyboard-exchange',{...requests[1],draft:requests[0].draft}),400);
                    assert.equal(await request('sales/keyboard-exchange',{...requests[1],confirmation:requests[0].confirmation}),400);
                    assert.equal(await request('sales/keyboard-exchange',{...requests[1],reference:'0'.repeat(64)}),409);
                }
                const after=await snapshot();
                const extra=otherReceipt?1:0;
                assert.equal(after[0].length,2+extra);
                const replacement=after[0].find(receipt=>receipt.sales_id!==sale.sales_id&&receipt.sales_id!==otherReceipt);
                const pairs=await page.$$eval('#exchange .exchange-receipt',rows=>rows.map(row=>[
                    row.firstElementChild.textContent,row.lastElementChild.textContent.replace(/[\u2066\u2069]/g,''),
                    row.scrollWidth<=row.clientWidth
                ]));
                assert.deepEqual(pairs,[
                    ['Original receipt','#'+sale.sales_id,true],
                    ['Replacement receipt','#'+replacement.sales_id,true]
                ]);
                assert.equal(after[1].length,beforeReview[1].length+2+2*extra);
                const drawer=after[2][0];
                const {tally}=require('../../../api/src/helpers/register-tally');
                const cash=tally(drawer,{currencyDigits:session.digits}).get('cash');
                console.log('STATE reconciled exchange drawer',cash,drawer.refund_postings?.length);
                assert.equal(cash,(100+120-40+price)*100);
                assert.equal(drawer.refund_postings.length,1+extra);
                assert.equal(replacement.sales_total,price);
                assert.equal(drawer.register_sales.reduce((sum,row)=>sum+row.register_amount,0),80+price);
                assert.deepEqual(drawer.refund_locks,[]);
                assert.equal(await stock(),before-2);
                assert.equal((await products.findOne({_id:roll._id})).available_quantity,roll.available_quantity-1);
                assert.equal(await db.collection('sale_exchange_commands').countDocuments({state:'done'}),1);
                assert.equal(await db.collection('audit_log').countDocuments({event:'sale_refund'}),1+extra);
                if(process.argv.includes('--exchange-close-away')){
                    const previous=await changeTill('userid','000000000000000000999999');
                    await wait('#exchange .receipt-context button:focus');
                    await key('Enter');
                    await page.waitForFunction(()=>!document.querySelector('dialog[open]'));
                    await capture('closed-away');
                    const disclosed=await page.evaluate(number=>document.body.innerText.includes(number),replacement.sales_id);
                    await page.focus('#find-return');
                    await key('Enter');
                    await wait('#refund .receipt-context button:focus');
                    await changeTill('userid',previous);
                    await page.waitForFunction(()=>!document.querySelector('dialog[open]'));
                    await page.focus('#find-return');
                    await key('Enter');
                    await wait('#refund-number:focus');
                    assert.equal(await page.$eval('#refund-number',el=>el.value),'');
                    await key('Escape');
                    console.log('STATE replacement visible to other user',disclosed);
                    assert.equal(disclosed,false);
                }else{
                    await key('Enter');
                    await page.waitForFunction(()=>!document.querySelector('#exchange').open);
                    await wait('#product-query:focus');
                }
                if(otherReceipt){
                    await capture('after-close');
                    if(!await page.$eval('#find-return',el=>el.getClientRects().length)){
                        await wait('#open-cart');
                        await page.click('#open-cart');
                    }
                    await wait('#find-return:enabled');
                    await page.focus('#find-return');
                    await key('Enter');
                    await wait('#refund-number:focus');
                    await page.keyboard.type(replacement.sales_id);
                    await key('Enter');
                    await wait('#refund .refund-line input:focus');
                    await capture('linked-resolved');
                    assert.deepEqual(await marker(),[]);
                    await key('Escape');
                    console.log('PASS linked replacement available after recovery');
                }
                console.log('PASS cashier exchange keyboard, lost reply',lost,layout,mode,'net',80+price,'refunds and audits',1+extra);
                return;
            }
            assert.match(text,/Proposed amounts only/);
            assert.equal(await page.$eval('#exchange .primary',b=>b.hidden),true);
            await capture('returns-exchange');
            await page.setViewport({width:320,height:568});
            await capture('narrow-comparison');
            assert.equal(await page.$eval('#exchange',el=>el.scrollWidth<=el.clientWidth),true);
            await key('Escape');
            await wait('#refund[open] .refund-line input');
            await wait('#start-exchange:focus');
            await capture('narrow-selection');
            console.log('STATE returned focus',await page.evaluate(()=>document.activeElement.id||document.activeElement.tagName));
            assert.equal(await page.$eval('#start-exchange',b=>b===document.activeElement),true);
            assert.equal(await page.$eval('#refund',el=>el.scrollWidth<=el.clientWidth),true);
            assert.equal(await page.$eval('#refund .refund-line input',el=>el.value),'1');
            await key('Escape');
            await page.waitForFunction(()=>!document.querySelector('#refund').open);
            assert.deepEqual(await snapshot(),beforeReview);
            console.log('PASS Returns launcher catalogue comparison and retained selection without writes');
            return;
        }
        // A read-only server response must suppress even a configured settlement callback.
        const reviewOnly=await page.evaluate(async({scope,selection,session,product})=>{
            const {mountExchange}=await import('/public/script/modern/exchange.mjs');
            const root=document.querySelector('.modern-sale');
            const post=(url,data)=>new Promise((resolve,reject)=>window.PosnicPro.post({url,data:JSON.stringify(data),
                quietStatuses:[409,422]},resolve,()=>reject(Error('Review failed'))));
            const money=new Intl.NumberFormat('en-IN',{style:'currency',currency:session.currency});
            const sale=await post('sales/keyboard-return-review',{...scope,...selection});
            const exchange=mountExchange(root,{
                on:(element,type,fn)=>element.addEventListener(type,fn),
                t:(_,label)=>label,money:value=>money.format(value),locale:'en',digits:session.digits,
                client:{
                    exchange:async()=>{window.attemptedExchange=true;},
                    replacements:async term=>product.name.toLowerCase().includes(term.toLowerCase())?[product]:[],
                    previewExchange:(exchangeReturn,draft)=>post('sales/keyboard-preview',{
                        ...draft,exchangeReturn,expectedUser:session.user,expectedBranch:session.branch,
                        register_id:session.registerId,counter_money:{currency:session.currency,digits:session.digits}
                    })
                }
            });
            exchange.open(selection,sale);
            return exchange.dialog.open;
        },{scope,selection:original,session:{currency:session.currency,digits:session.digits,user:session.user,
            branch:session.branch,registerId:session.registerId},
            product:{id:item.item_id,name:roll.name,price:roll.selling_price,available:roll.available_quantity,units:[]}});
        assert.ok(reviewOnly);
        await wait('#exchange input[type=search]:focus');
        await page.keyboard.type('Cinn');
        await wait('#exchange .matches button:enabled');
        await key('Enter');
        await wait('#exchange .matches button:focus');
        await key('Enter');
        await wait('#exchange .replacements button');
        await page.focus('#exchange .primary');
        await key('Enter');
        await wait('#exchange .difference');
        const summary=await page.$eval('#exchange .summary',el=>el.innerText);
        console.log('STATE comparison',summary.replace(/\s+/g,' '));
        assert.ok(summary.includes('Croissant')&&summary.includes('Cinnamon Roll')&&summary.includes('₹20.00'));
        assert.doesNotMatch(summary,/NaN|undefined/);
        assert.match(summary,/Proposed amounts only/);
        assert.match(summary,/Net cash in/);
        assert.equal(await page.$eval('#exchange .primary',b=>b.hidden),true);
        await page.$eval('#exchange .primary',b=>b.click());
        assert.equal(await page.evaluate(()=>!!window.attemptedExchange),false);
        await capture('review-only');
        await page.focus('#exchange footer button:first-child');
        await key('Enter');
        await wait('#exchange input[type=search]:focus');
        await key('Escape');
        await page.waitForFunction(()=>!document.querySelector('#exchange').open);
        assert.deepEqual(await snapshot(),beforeReview);
        console.log('PASS exchange collect even refund and stale checks without writes');
        return;
    }
    const fraction={...scope,id:reviewed.id,revision:reviewed.revision,count:0,
        lines:[{key:reviewed.lines[0].key,quantity:0.5}]};
    const fractionStatus=await request(read,fraction);
    console.log('STATE counted half preview',fractionStatus,reviewed.lines[0].whole);
    assert.equal(fractionStatus,400);
    assert.equal(reviewed.lines[0].whole,true);
    assert.equal(sale.items[0].unit_conversion.whole_units,true);
    assert.equal(await request(write,{...fraction,confirm:20,requestId:'000000000000000000000157'}),400);
    assert.equal(await stock(),before-3);
    assert.equal(await db.collection('stocklogs').countDocuments(),1);
    assert.equal((await sales.findOne({_id:sale._id})).return_refund_transactions?.length||0,0);
    const localized=process.argv.includes('--return-languages');
    const attempts=[];
    page.on('request',request=>{
        if(new URL(request.url()).pathname==='/sales/keyboard-return')
            attempts.push(JSON.parse(request.postData()));
    });
    for(let i=0;i<3;i++){
        const code=localized?['en','ar','ta'][i]:'en';
        const labels=require('../../../languages/'+(code==='en'?'_english':code)+'.json');
        if(localized && i){
            await page.evaluate(code=>localStorage.setItem('language_code',code),code);
            await page.reload();
            await wait('#find-return');
            assert.equal(await page.evaluate(()=>document.documentElement.dir),code==='ar'?'rtl':'ltr');
            assert.equal(await page.$eval('#find-return',el=>el.textContent),labels.lang_modern_returns);
            console.log('STATE loaded refund language',code);
        }
        const digits=new Intl.NumberFormat(code,{useGrouping:false}).format;
        await page.select('.layout-choice',['keyboard','grid','modern'][i]);
        const fromHistory=process.argv.includes('--from-receipt') && i!==1;
        await wait('#find-return');
        if(fromHistory){
            const menu=await page.$eval('#browse-receipts',b=>b.closest('details').className);
            await page.click('.'+menu+' summary');
            await page.click('#browse-receipts');
            await wait('#receipt-picker li > button');
            if(i===0){
                await page.click('#receipt-picker summary');
                await page.type('#receipt-picker input[name=product]','roiss');
            }else await page.keyboard.type(sale.sales_id);
            await key('Enter');
            await wait('#receipt-picker li > button:focus');
            await key('Enter');
            await wait('#receipt-picker .return-items');
            await capture('from-history'+i);
            await key('Tab');
            assert.ok(await page.evaluate(()=>document.activeElement.matches('#receipt-picker .return-items')));
            await key('Enter');
            await wait('#refund .refund-line input');
            assert.equal(await page.$('#refund-number'),null);
            assert.equal(await stock(),before-3+i);
            await key('Escape');
            await wait('#receipt-picker .return-items:focus');
            assert.equal(await db.collection('stocklogs').countDocuments(),1+i);
            await key('Enter');
        }else{
            await page.focus('#find-return');
            await key('Enter');
            await wait('#refund-number');
            await page.keyboard.type(sale.sales_id);
            await key('Enter');
        }
        await wait('#refund .refund-line input');
        assert.equal(await page.evaluate(()=>document.activeElement.matches('.refund-line input')),true);
        const field='#refund .refund-line input';
        assert.equal(await page.$eval(field,el=>el.inputMode),'numeric');
        assert.ok(await page.$eval('#refund .refund-line small:not(.refund-codes)>bdi:first-child',label=>{
            const qty=document.createRange();
            qty.selectNodeContents(label.firstChild);
            return qty.getBoundingClientRect().right<=label.querySelector('bdi').getBoundingClientRect().left+1;
        }),'Quantity must precede a Latin selling unit, including in RTL');
        await page.keyboard.sendCharacter(['0.5','٠٫٥','௦.௫'][i]);
        await key('Enter');
        await wait(field+'[aria-invalid=true]:focus');
        assert.equal(await page.$eval('#refund-input-error',el=>el.innerText),labels.lang_quantity_whole_unit);
        await capture('whole-error-'+code);
        await key('ArrowUp');
        assert.equal(await page.$eval(field,el=>el.value),digits(1));
        assert.equal(await page.$eval(field,el=>el.hasAttribute('aria-invalid')),false);
        if(process.env.BOARD){
            for(const width of [320,768,1024,1366]){
                await page.setViewport({width,height:width===320?568:768});
                await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
                const fits=await page.evaluate(()=>{
                    const dialog=document.querySelector('#refund');
                    const field=dialog.querySelector('.refund-line input');
                    const visible=el=>{
                        const r=el.getBoundingClientRect();
                        return r.width>0 && r.height>0 && r.left>=0 && r.right<=innerWidth &&
                            el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
                    };
                    return document.activeElement===field && visible(field) && visible(dialog.querySelector('.primary')) &&
                        dialog.scrollWidth<=dialog.clientWidth;
                });
                assert.ok(fits,'quantity and review must be reachable at '+width);
                if(width===320){
                    await capture('compact'+i);
                    if(i){
                        await page.focus('#refund summary');
                        await key('Enter');
                        await wait('#refund details[open]');
                        await capture('history'+i);
                        await key('Enter');
                        await page.focus('#refund .refund-line input');
                    }
                }
            }
        }
        assert.equal(await page.$('#refund-find'),null);
        await capture('quantity'+i);
        await key('Enter');
        await page.waitForFunction(amount=>!document.querySelector('#refund input') &&
            document.querySelector('#refund section').textContent.includes(amount),{timeout:10000},digits(40));
        assert.equal(await page.$eval('#refund .primary',el=>el.textContent),labels.lang_modern_record_return);
        if(i===0){
            const back='#refund footer button[type=button]:focus';
            await wait(back);
            await key('Enter');
            await wait('#refund .refund-line input:focus');
            assert.equal(await page.$eval('#refund .refund-line input',el=>el.value),digits(1));
            await key('Enter');
            await wait(back);
        }
        await capture('review'+i);
        assert.equal(await stock(),before-3+i);
        assert.equal(await page.evaluate(()=>document.activeElement.matches('#refund footer button[type=button]')),true);
        await key('Tab');
        assert.equal(await page.evaluate(()=>document.activeElement.matches('#refund .primary')),true);
        if(i===2){
            // A different failure: the request never leaves the browser.
            await page.evaluate(()=>{
                const post=window.PosnicPro.post;
                window.PosnicPro.post=function(params,done,fail){
                    if(params.url!=='sales/keyboard-return')return post.call(this,params,done,fail);
                    window.PosnicPro.post=post;
                    fail({status:0});
                };
            });
            await key('Enter');
            await page.waitForFunction(label=>document.querySelector('#refund .primary').textContent===label,{},labels.lang_modern_check_refund);
            await page.focus('#refund .primary');
            await key('Enter');
            await page.waitForFunction(label=>document.querySelector('#refund .primary').textContent===label,{},labels.lang_modern_return_items);
            await capture('missing');
            assert.equal(attempts.length,4);
            assert.equal(await stock(),before-1);
            await page.focus('#refund .primary');
            await key('Enter');
            await wait('#refund .refund-line input');
            assert.equal(await page.$eval('#refund input',el=>el.value),'0');
            await key('ArrowUp');
            await key('Enter');
            await page.waitForFunction(label=>document.querySelector('#refund .primary').textContent===label,{},labels.lang_modern_record_return);
            assert.equal(attempts.length,4);
            await key('Tab');
            assert.equal(await page.evaluate(()=>document.activeElement.matches('#refund .primary')),true);
            console.log('STATE missing request required new quantity and explicit confirmation');
        }
        if(i===1){
            // Corrupt or drop the second reply only after the real server has committed.
            // Also fail the first history read. Neither action may repeat the POST.
            const mismatch=process.argv.includes('--refund-mismatch')?'amount':
                process.argv.includes('--refund-wrong-id')?'request':null;
            await page.evaluate(mismatch=>{
                const post=window.PosnicPro.post;
                let dropped=false;
                window.PosnicPro.post=function(params,done,fail){
                    if(params.url==='sales/keyboard-return' && !dropped){
                        dropped=true;
                        return post.call(this,params,response=>{
                            if(!mismatch)return fail({status:0});
                            window.originalRefund=response.data;
                            const changed=mismatch==='amount'?{return_amount:response.data.return_amount+1}:
                                {till_request_id:'000000000000000000000123'};
                            done({...response,data:{...response.data,...changed}});
                        },fail);
                    }
                    if(dropped && params.url==='sales/keyboard-return-review'){
                        window.PosnicPro.post=post;
                        return fail({status:0});
                    }
                    return post.call(this,params,done,fail);
                };
            },mismatch);
        }
        await key('Enter');
        if(i===1){
            if(process.argv.includes('--refund-mismatch')||process.argv.includes('--refund-wrong-id')){
                await page.waitForFunction(()=>window.originalRefund &&
                    document.querySelector('#refund').getAttribute('aria-busy')==='false',{timeout:10000});
                await capture('mismatch');
                const result=await page.evaluate(()=>[window.originalRefund.return_amount,
                    document.querySelector('#refund .primary').hidden,
                    document.querySelector('#refund .primary').textContent,
                    Object.keys(localStorage).some(key=>key.startsWith('posnic.till.return.v1.')),
                    window.originalRefund.till_request_id]);
                assert.equal(await page.evaluate(label=>Array.from(document.querySelectorAll('.receipt-number'))
                    .some(x=>x.parentElement.textContent.includes(label)),labels.lang_modern_refund_recorded),false);
                console.log('STATE mismatched confirmation',...result.slice(0,4));
                assert.deepEqual(result,[40,false,labels.lang_modern_check_refund,true,attempts.at(-1).requestId]);
            }
            const unsettled=()=>page.waitForFunction(label=>document.querySelector('#refund .primary').textContent===label &&
                document.querySelector('#refund').getAttribute('aria-busy')==='false',{timeout:10000},labels.lang_modern_check_refund);
            await unsettled();
            await capture('unconfirmed');
            await page.focus('#refund .primary');
            await key('Enter');
            await unsettled();
            await page.reload();
            await wait('#find-return');
            await page.focus('#find-return');
            await key('Enter');
            await wait('#refund-number');
            await page.keyboard.type(sale.sales_id);
            await key('Enter');
            await page.waitForFunction(amount=>document.querySelector('#refund section').textContent.includes(amount),
                {timeout:10000},digits(40));
        }
        await page.waitForFunction(()=>document.querySelector('#refund .primary').hidden &&
            document.querySelector('#refund').getAttribute('aria-busy')==='false',{timeout:10000});
        assert.equal(attempts.length,i*2+1);
        assert.equal(await request(write,attempts.at(-1)),409);
        const current=await sales.findOne({_id:sale._id});
        const transaction=current.return_refund_transactions.at(-1);
        assert.equal(transaction.till_request_id,attempts.at(-1).requestId);
        assert.ok(await page.$eval('#refund section',(el,id)=>el.textContent.includes(id),transaction.return_id));
        if(i===1){
            await capture('recovered');
            console.log('STATE second identical refund recovered by exact reference after uncertain reply, failed read and reload');
        }
        assert.equal(current.items_return.length,i+1);
        assert.equal(current.items_return_total,40*(i+1));
        assert.equal(await stock(),before-2+i);
        const currentStockUpdate=await stockCursor();
        assert.ok(currentStockUpdate>previousStockUpdate,'Restock must reach the next item sync');
        previousStockUpdate=currentStockUpdate;
        assert.equal(await db.collection('stocklogs').countDocuments(),2+i);
        assert.equal(current.return_refund_transactions.length,i+1);
        assert.equal(new Set(current.return_refund_transactions.map(r=>r.return_id)).size,i+1);
        if(session.registerId){
            const register=await db.collection('cashregister').findOne({register_status:'Opened'});
            assert.equal(String(register._id),session.registerId);
            assert.equal(register.refund_postings.length,i+1);
            assert.deepEqual(register.refund_locks,[]);
            const {tally}=require('../../../api/src/helpers/register-tally');
            const cash=tally(register,{currencyDigits:session.digits}).get('cash');
            assert.equal(cash,100*(100+120-40*(i+1)));
            console.log('STATE cash drawer after return',i+1,cash/100);
        }
        console.log('STATE confirmed refund',i+1,current.items_return_total);
        await key('Escape');
        await page.waitForFunction(()=>!document.querySelector('#refund').open);
        assert.equal(await page.$('.sandbox-preview'),null);
        if(fromHistory){
            await wait('#receipt-picker li > button:focus .return-state');
            assert.equal(await page.$eval('#receipt-picker input[name=number]',el=>el.value),i===0?'':sale.sales_id);
            assert.equal(await page.$eval('#receipt-picker input[name=product]',el=>el.value),i===0?'roiss':'');
            assert.ok(await page.$eval('#receipt-picker li > button:focus',(el,id)=>el.innerText.includes(id),sale.sales_id));
            await key('Escape');
            await page.waitForFunction(()=>!document.querySelector('#receipt-picker').open);
            await key('F2');
        }
        await page.waitForFunction(()=>document.activeElement.id==='product-query',{timeout:5000});
        await capture('outcome'+i);
        if(process.argv.includes('--return-receipts')){
            const menu=await page.$eval('#browse-receipts',b=>b.closest('details').className);
            await page.click('.'+menu+' summary');
            await page.click('#browse-receipts');
            const row='#receipt-picker li:first-child';
            await wait(row+' > button');
            await page.click(row+' > button');
            await wait(row+' .receipt-lines:not([hidden])');
            await page.waitForFunction(()=>document.querySelector('#receipt-picker .receipt-lines bdi, #receipt-picker .receipt-lines div'),{timeout:5000});
            if(localized && i){
                const dialog=await page.$eval('#receipt-picker',el=>el.innerText);
                for(const key of ['lang_sales_history','lang_date_title','lang_paid','lang_rgrp_sales'])
                    assert.ok(dialog.includes(labels[key]),code+' missing '+key);
            }
            const parts=await page.$$eval('#receipt-picker [role=status] > bdi',els=>els.map(el=>el.textContent));
            assert.equal(parts.at(-1),'UTC');
            assert.ok(parts.at(-2).includes('INR'));
            await capture('return-receipt'+i);
            const info=await page.$eval(row,el=>el.innerText);
            console.log('STATE receipt after return',JSON.stringify(info).slice(0,160));
            assert.ok(info.includes(i===2?labels.lang_full:labels.lang_partial));
            assert.ok(info.toLowerCase().includes(labels.lang_return_amount.toLowerCase()));
            const money=new Intl.NumberFormat(code,{style:'currency',currency:'INR',currencyDisplay:'code'});
            assert.ok(info.includes(money.format(40*(i+1))), 'Cumulative return amount');
            assert.ok(info.includes(money.format(40*(2-i))), 'Remaining receipt total');
            if(i===2)assert.ok(!await page.$(row+' .receipt-lines button'),'A fully returned bill is not a network failure');
            if(i<2){
                assert.ok(info.includes(digits(2-i)+' Pc × Croissant'));
                assert.equal(await page.$eval(row+' .receipt-line-amount',el=>el.textContent),money.format(40*(2-i)));
            }else {
                assert.equal(await page.$(row+' .receipt-line-amount'),null);
                assert.ok(!info.includes('Croissant'));
                await page.click('#receipt-picker summary');
                await page.type('#receipt-picker input[name=product]','oiss');
                await key('Enter');
                await wait(row+' > button:focus');
                await key('Enter');
                await wait(row+' .receipt-returned [data-match]');
                assert.deepEqual(await page.$$eval(row+' .receipt-returned [data-match]',els=>els.map(el=>el.innerText)),
                    Array(3).fill(digits(1)+' Pc × Croissant'));
                assert.equal(await page.$(row+' .receipt-lines button'),null);
                assert.equal(await page.$(row+' .refund-event-total'),null,'Item hits cannot show a whole event amount');
                assert.equal(await page.$$eval(row+' .receipt-event time',els=>els.length),3);
                assert.equal(await page.$$eval(row+' .receipt-event-label bdi',els=>new Set(els.map(el=>el.innerText)).size),3);
                await capture('returned-history');
            }
            await key('Escape');
            await page.waitForFunction(()=>!document.querySelector('#receipt-picker').open);
            await key('F2');
        }
    }
    if(customerReturn){
        assert.equal(await db.collection('loyalty_ledger').countDocuments({sale_id:sale._id}),0);
        assert.equal(await db.collection('customers').countDocuments({name:customerName}),1);
        assert.ok((await sales.findOne({_id:sale._id})).customer_id.equals(sale.customer_id));
    }
    assert.equal(await stock(),before);
    assert.equal((await sales.findOne({_id:sale._id})).sale_process,'FullReturn');
    assert.equal(await sales.countDocuments(),1);
    if(localized)await page.evaluate(()=>localStorage.setItem('language_code','nl'));
    await page.goto(new URL('#return',page.url()).href.replace('#return','?lookup=1#return'));
    await wait('#refund-number');
    assert.equal(await page.evaluate(()=>document.activeElement.id),'refund-number');
    await page.keyboard.type(sale.sales_id);
    // Simulate bills saved before a currency or precision change. Touch only
    // this test's own receipt and restore it before the final history lookup.
    try{
        for(const mismatch of [{currencyCode:'USD'},{currencyCode:''},{currencyDigits:3}]){
            const original={currencyCode:sale.currencyCode,currencyDigits:sale.currencyDigits};
            await sales.updateOne({_id:sale._id},{$set:{...original,...mismatch}});
            assert.equal(await request(read,{...scope,number:sale.sales_id}),409);
            assert.equal(await request(write,{...scope,id:String(sale._id)}),409);
            if(mismatch.currencyCode==='USD'){
                await key('Enter');
                await page.waitForFunction(()=>document.querySelector('#refund [role=alert]').textContent.trim());
                assert.equal(await page.$eval('#refund-number',el=>el.value),sale.sales_id);
                assert.equal(await page.evaluate(()=>document.activeElement.id),'refund-number');
                assert.ok(!await page.$eval('#refund section',el=>el.textContent.includes('120')));
                const pack=localized?require('../../../languages/nl.json'):require('../../../languages/_english.json');
                assert.equal(await page.$eval('#refund [role=alert]',el=>el.textContent),pack.lang_refund_currency_check);
                await capture('currency-blocked');
            }
        }
    }finally{
        await sales.updateOne({_id:sale._id},{$set:{currencyCode:sale.currencyCode,currencyDigits:sale.currencyDigits}});
    }
    console.log('STATE mixed currency, unknown currency and mismatched precision blocked');
    await key('Enter');
    await page.waitForFunction(()=>document.querySelector('#refund section').textContent.includes('120'));
    assert.equal(await page.$('#refund input'),null);
    if(localized)assert.equal(await page.$eval('#refund-title',el=>el.firstChild.textContent),require('../../../languages/nl.json').lang_modern_return_items+' · ');
    await capture('complete');
    console.log('STATE fully returned, history only');
};
