'use strict';
const assert=require('node:assert/strict');

exports.exercise=async({page,db,capture,key,errors,touch,limited})=>{
    const invoices=db.collection('invoices');
    const {_id:branch_id,license}=await db.collection('branches').findOne({});
    const docs=Array.from({length:26},(_,i)=>{
        const total=i===0?80:i<14?10:i===25?500:20;
        const state=i===0?'partial':i<14?'unpaid':i===14?'cancelled':i>=24?'draft':i===23?'partial':'paid';
        return {
            branch_id,license,invoice_id:'INV-'+String(i).padStart(6,'0'),
            status:state,created_date:new Date(Date.UTC(2026,1,1+i,9)),
            ...(i===23?{pending_receipt:{_id:new branch_id.constructor(),request_id:'Private fixture'}}:{}),
            ...(i===24?{issue_pending:new branch_id.constructor()}:{}),
            due_date:i<2?new Date('2000-01-02'):i===2?null:new Date('2099-02-02'),
            total,subtotal:total,balance:i===0?40:state==='paid'?0:total,
            paid_amount:i===0?40:state==='paid'?total:0,
            customer_name:i===0?'Maple House':'Buyer '+i,
            customer_phone:'Private fixture',bank_details:'Private fixture',terms:'Private fixture',
            items:[{item_name:'Tea',qty:2,unit_price:total/2,line_total:total}]
        };
    });
    await invoices.insertMany(docs);
    const hidden=[{branch_id:new branch_id.constructor()},{license:new branch_id.constructor()},{demo_pack:'sample'}];
    const hiddenDocs=hidden.map((extra,i)=>({...docs[0],_id:new branch_id.constructor(),invoice_id:'HIDE-'+i,...extra}));
    await invoices.insertMany(hiddenDocs);
    const before=await invoices.find().sort({_id:1}).toArray();
    const panel='#invoice-browser',input='#invoice-query',row=panel+' .qb-rows button';
    const {visible,press,search,rows,evaluateBounds,themes}=require('./document-browser.cjs')({
        page,key,touch,capture,panel,input,row
    });
    const totals=()=>page.$eval(panel+' .qb-summary',el=>el.innerText);
    const check=body=>page.evaluate(body=>new Promise(resolve=>PosnicPro.post({
        url:'sales/modern/invoices',data:JSON.stringify(body),quietStatuses:[403,404,422]
    },data=>resolve({data}),xhr=>resolve({status:xhr.status}))),body);
    const top=async doc=>page.waitForFunction(id=>document.querySelector('#invoice-browser .qb-rows button')?.dataset.id===id,
        {timeout:6000},String(doc._id));
    try{
        await visible('#saved-invoices');
        assert.equal(await page.$('#saved-quotes'),null);
        await page.click('[aria-label^="Croissant "]');
        await visible('#review:enabled');
        if(touch){
            await page.setViewport({width:320,height:768,hasTouch:true});
            await press('#open-cart');
        }
        const cart=()=>page.$eval('#sale-cart',el=>el.innerText);
        const active=await cart();
        await press('#saved-invoices');
        if(!touch && !limited){
            await visible('#invoice-retry');
            await capture('retry');
            await press('#invoice-retry');
        }
        await rows(12);
        await top(docs[25]);
        assert.match(await totals(),/170[.]00/);
        assert.match(await totals(),/50[.]00/);
        await evaluateBounds();
        await capture('list');
        for(const doc of hiddenDocs)assert.equal((await check({id:String(doc._id)})).status,404);
        assert.equal((await check({search:'HIDE'})).data.rows.length,0);
        assert.equal((await check({from:'2026-02-02',to:'2026-02-01'})).status,422);
        const collecting=(await check({status:'collecting'})).data;
        assert.equal(collecting.rows.length,1);
        assert.equal(collecting.rows[0].status,'collecting');
        assert.equal(collecting.rows[0].balance,undefined);
        assert.ok(!JSON.stringify(collecting).includes('Private fixture'));
        assert.equal((await check({status:'pending'})).data.rows.length,1);
        assert.equal((await check({status:'draft'})).data.rows.length,1);
        assert.equal((await check({from:'2026-02-01',to:'2026-02-01T23:59:59.999Z'})).data.meta.totals.owed_total,40);
        if(limited){
            const selected=(await check({id:String(docs[25]._id)})).data;
            assert.equal(selected.details,undefined);
            assert.equal(selected.paperRevision,undefined);
            for(const url of ['sales/modern/invoice-email','sales/modern/invoice-link','reports/email']){
                const status=await page.evaluate((url,id)=>new Promise(resolve=>PosnicPro.post({
                    url,data:JSON.stringify({id,paperRevision:'not-current'}),quietStatuses:[403]
                },()=>resolve(200),xhr=>resolve(xhr.status))),url,String(docs[25]._id));
                assert.equal(status,403,url);
            }
            console.log('PASS restricted invoice and report email denied');
            assert.equal((await check({id:String(docs[25]._id),paperRevision:'private'})).status,403);
            assert.equal(selected.productIds,undefined);
            const denied=await page.evaluate(id=>new Promise(resolve=>PosnicPro.post({
                url:'sales/modern/invoice-edit',data:JSON.stringify({id,lines:[{qty:2,description:''}],confirm:null,reviewedAt:new Date().toISOString()}),quietStatuses:[403]
            },()=>resolve(200),xhr=>resolve(xhr.status))),String(docs[25]._id));
            assert.equal(denied,403);
            const deniedBuyer=await page.evaluate(id=>new Promise(resolve=>PosnicPro.post({
                url:'sales/modern/invoice-edit',data:JSON.stringify({id,buyerId:id,confirm:null,reviewedAt:new Date().toISOString()}),quietStatuses:[403]
            },()=>resolve(200),xhr=>resolve(xhr.status))),String(docs[25]._id));
            assert.equal(deniedBuyer,403);
            assert.equal((await check({search:'Maple'})).data.rows.length,0);
            const found=await check({id:String(docs[0]._id)});
            assert.doesNotMatch(JSON.stringify(found),/Maple|Private fixture|buyer/i);
        }
        if(touch)await themes('list',['h2','summary','label span','input','.qb-rows small','.qb-summary strong']);
        const overdue=panel+' [data-filter=overdue]';
        await press(overdue);
        await rows(2);
        assert.equal(await page.$eval(overdue,el=>el.getAttribute('aria-pressed')),'true');
        await capture('quick');
        await press(overdue);
        await rows(12);
        await key('F1');
        await visible(panel+' .sale-keytip');
        await capture('keys');
        await key('F1');
        await press(panel+' footer button:last-child');
        await top(docs[13]);
        await press(panel+' footer button:last-child');
        await rows(2);
        await capture('last');
        await search(limited?'#INV-000000':'Maple');
        await rows(1);
        await top(docs[0]);
        assert.match(await totals(),/40[.]00/);
        assert.doesNotMatch(await totals(),/170[.]00/);
        await capture('buyer');
        await page.focus(row);
        if(touch)await press(row);else await key('Enter');
        await visible(panel+' .qb-detail dl');
        const text=await page.$eval(panel,el=>el.innerText);
        assert.match(text,/Partially paid/);
        assert.match(text,/Overdue/);
        assert.match(text,/40[.]00/);
        assert.doesNotMatch(text,/Private fixture/);
        assert.equal(text.includes('Maple House'),!limited);
        await evaluateBounds();
        if(limited)assert.equal(await page.$('#invoice-preview-message'),null);
        await capture(limited?'limited':'detail');
        if(touch)await themes('detail',['h2','dt','dd','.qb-head button']);
        await key('Escape');
        assert.equal(await page.evaluate(()=>document.activeElement.dataset.id),String(docs[0]._id));
        await search('missing');
        await page.waitForFunction(()=>document.querySelector('#invoice-browser [role=status]').textContent.includes('No matching'),{timeout:6000});
        await capture('empty');
        await press(panel+' [type=reset]');
        await rows(12);
        await press(panel+' summary');
        await page.select(panel+' [name=state]','overdue');
        await rows(2);
        assert.match(await totals(),/50[.]00/);
        await evaluateBounds();
        await capture('overdue');
        await page.select(panel+' [name=state]','');
        await rows(12);
        await page.select(panel+' [name=sort]','balance_desc');
        await top(docs[0]);
        await press(panel+' summary');
        await capture('balance');
        await key('Escape');
        assert.equal(await cart(),active);
        assert.deepEqual(await invoices.find().sort({_id:1}).toArray(),before);
        const item=await db.collection('items').findOne({name:'Croissant'});
        const customer=await db.collection('customers').findOne({});
        const id=docs[1]._id;
        const sale_id=new branch_id.constructor();
        await invoices.updateOne({_id:id},{$set:{sale_id,customer_id:customer._id,
            customer_name:customer.name,items:[{item_name:item.name,qty:2,unit_price:5,line_total:10}],
            status:'partial',paid_amount:2,balance:8,sale_total:10,sale_number:'Sale-17',updated_date:new Date()}});
        await db.collection('sales').insertOne({_id:sale_id,branch_id,license,
            source_invoice_id:id,customer_id:customer._id,sales_total:10,
            sale_process:'Add',sales_id:'Sale-17',items_total:10,items_subtotal:10,
            created_date:new Date(),number_of_items:2,items:[{
                item_id:item._id,item_name:item.name,item_quantity:2,item_price:5,item_price_total:5,total_amount:10,
            }],
            unpaid:'true',partial_check:'false',payment_status:'Unpaid',partial_balance:0,payment_pending:10,wallet_amount:0});
        const commands=[];
        page.on('request',req=>{
            if(req.url().endsWith('/modern/invoice-payment'))commands.push(JSON.parse(req.postData()));
        });
        await press('#saved-invoices');
        await rows(12);
        await search('INV-000001');
        await rows(1);
        await press(row);
        await visible('#invoice-refresh-needed');
        const sync='#invoice-refresh-sale',receipt='#invoice-sale-receipt';
        await visible(sync);
        assert.equal(await page.$('#invoice-receive'),null);
        assert.equal(await page.$('#invoice-preview-pdf'),null);
        const saleBefore=await db.collection('sales').findOne({_id:sale_id});
        const transactions=await db.collection('transaction').countDocuments();
        await page.$eval(sync,el=>el.scrollIntoView({block:'center'}));
        await capture('refresh-needed');
        if(touch)await themes('refresh',[sync,'#invoice-refresh-needed',receipt]);
        if(limited)assert.equal(await page.$(receipt),null);
        else{
            await visible(receipt);
            if(touch)await press(receipt);
            else{await page.focus(receipt);await key('Enter');}
            await visible('#saved-receipt iframe');
            const frame=await (await page.$('#saved-receipt iframe')).contentFrame();
            await frame.waitForSelector('[data-receipt-design]',{timeout:6000});
            const paper=await frame.evaluate(()=>document.body.innerText);
            assert.ok(paper.includes('Sale-17') && paper.includes('10.00') && paper.includes(item.name) &&
                paper.includes('5.00') && /Balance due\s*[^0-9]*10\.00/.test(paper),paper);
            await capture('linked-receipt');
            await key('Escape');
            await page.waitForFunction(()=>document.activeElement?.id==='invoice-sale-receipt',{timeout:6000});
        }
        const service=require('../../../api/src/services/invoice-sync');
        const refresh=service.refreshInvoice;
        let refreshCalls=0;
        try{
            service.refreshInvoice=async(...args)=>{
                refreshCalls++;
                const result=await refresh(...args);
                assert.equal(result.synced,true);
                return limited?{synced:false}:result;
            };
            if(touch)await press(sync);
            else await page.$eval(sync,el=>{el.click();el.click();});
            if(limited){
                await visible('#invoice-retry');
                await capture('refresh-interrupted');
                await press('#invoice-retry');
            }
            await visible('#invoice-receive');
        }finally{service.refreshInvoice=refresh;}
        assert.equal(refreshCalls,1);
        assert.equal(await page.$('#invoice-refresh-needed'),null);
        assert.equal((await invoices.findOne({_id:id})).balance,10);
        assert.deepEqual(await db.collection('sales').findOne({_id:sale_id}),saleBefore);
        assert.equal(await db.collection('transaction').countDocuments(),transactions);
        assert.equal(commands.length,0);
        await capture('refreshed');
        console.log('PASS invoice balance 8 to 10, single refresh, unchanged sale, no receipt or ledger write, restricted',limited);
        await press('#invoice-receive');
        const enter=async text=>{
            await page.focus('#invoice-received');
            await page.keyboard.down('Control');
            await key('a');
            await page.keyboard.up('Control');
            await page.keyboard.type(text);
            await press('#invoice-review');
        };
        if(touch)await themes('form',['#invoice-received','#invoice-method','#invoice-review']);
        const inView=async selector=>assert.ok(await page.$eval(selector,el=>{
            const r=el.getBoundingClientRect(), box=el.closest('.qb-detail').getBoundingClientRect();
            return r.top>=box.top-1 && r.bottom<=box.bottom+1;
        }),selector);
        await inView('#invoice-review');
        await enter('10.01');
        await visible('#invoice-amount-error:not(:empty)');
        await enter('3.003');
        await visible('#invoice-amount-error:not(:empty)');
        await inView('#invoice-review');
        await capture('amount-error');
        await page.select('#invoice-method','Bank transfer');
        await page.type('#invoice-reference','UTR-114');
        await enter('3');
        await visible('#invoice-confirm');
        await evaluateBounds();
        await inView('#invoice-confirm');
        await capture('review');
        if(touch)await themes('review',['#invoice-confirm','#invoice-effect','#invoice-revise']);
        await press('#invoice-revise');
        assert.equal(await page.$eval('#invoice-reference',el=>el.value),'UTR-114');
        await press('#invoice-review');
        await key('Escape');
        assert.equal(commands.length,0);
        await visible(row);
        assert.equal(await page.evaluate(()=>document.activeElement.dataset.id),String(id));
        await press(row);
        await visible('#invoice-receive');
        await press('#invoice-receive');
        await page.select('#invoice-method','Bank transfer');
        await page.type('#invoice-reference','UTR-114');
        await enter('3');
        const Repository=require('../../../api/src/repositories/invoice.repository');
        const original=Repository.prototype.recordPayment;
        try{
            Repository.prototype.recordPayment=async function(...args){
                if(limited)assert.equal((await original.apply(this,args)).status,true);
                return {status:false};
            };
            await page.$eval('#invoice-confirm',button=>{button.click();button.click();});
            await visible('#invoice-retry');
            await capture('interrupted');
        }finally{Repository.prototype.recordPayment=original;}
        assert.equal(commands.length,1);
        if(limited){
            await press('#invoice-retry');
        }else{
            await key('Escape');
            await rows(1);
            await press(row);
            await visible('#invoice-resume');
            await capture('pending');
            await press('#invoice-resume');
        }
        await visible('#invoice-receive');
        assert.equal(commands.length,2);
        assert.equal(commands[1].request_id,commands[0].request_id);
        assert.equal(commands[1].checkOnly,true);
        assert.equal(commands[1].amount,undefined);
        const lookup=()=>invoices.findOne({_id:id});
        const partial=await lookup();
        assert.equal(partial.balance,7);
        assert.equal(partial.payments.length,1);
        assert.equal(partial.payments[0].reference,'UTR-114');
        assert.equal(partial.payments[0].method,'Bank transfer');
        await capture('partial');
        await press('#invoice-receive');
        await press('#invoice-review');
        await page.focus('#invoice-confirm');
        await key('Enter');
        await page.waitForFunction(()=>document.querySelector('#invoice-browser [role=status]').textContent.includes('Payment recorded'),{timeout:6500});
        assert.equal((await lookup()).status,'paid');
        assert.equal(await page.$('#invoice-receive'),null);
        assert.equal(await db.collection('transaction').countDocuments({invoice_id:id,type:'in'}),2);
        assert.equal((await db.collection('sales').findOne({_id:sale_id})).payment_pending,0);
        assert.equal((await db.collection('items').findOne({_id:item._id})).available_quantity,item.available_quantity);
        await capture('paid');
        await key('Escape');
        await rows(1);
        assert.match(await totals(),/0[.]00/);
        await key('Escape');
        assert.equal(await cart(),active);
        const draft=docs[25],filter={_id:draft._id},updated_date=new Date();
        await invoices.updateOne(filter,{$set:{updated_date}});
        const unchanged=await invoices.find(filter).toArray();
        const remove='#invoice-delete-draft',keep='#invoice-keep-draft',confirm='#invoice-confirm-delete';
        const requests=[];
        page.on('request',req=>{if(req.url().endsWith('/modern/invoice-delete'))requests.push(req);});
        await press('#saved-invoices');
        await visible(input);
        await search(draft.invoice_id);
        await top(draft);
        await press(row);
        await visible('#invoice-cancel-draft');
        if(limited){
            assert.equal(await page.$(remove),null);
            const code=await page.evaluate(body=>new Promise(resolve=>PosnicPro.post({
                url:'sales/modern/invoice-delete',data:JSON.stringify(body),quietStatuses:[403]
            },()=>resolve(200),xhr=>resolve(xhr.status))),{id:String(draft._id),reviewedAt:updated_date.toISOString()});
            assert.equal(code,403);
            assert.deepEqual(await invoices.find(filter).toArray(),unchanged);
            await capture('delete-restricted');
            await key('Escape');
            await visible(input);
        }else{
            const reviewDelete=async()=>{
                await visible(remove);
                await press(remove);
                await visible(confirm);
                assert.equal(await page.evaluate(()=>document.activeElement.id),'invoice-keep-draft');
                assert.equal(await page.$('#invoice-cancel-note'),null);
            };
            await reviewDelete();
            await key('Escape');
            await visible(remove);
            await reviewDelete();
            await press(keep);
            await visible(remove);
            assert.equal(requests.length,0);
            await reviewDelete();
            if(touch)await themes('delete',['#invoice-delete-effect',keep,confirm]);
            await capture('delete-review');
            await invoices.updateOne(filter,{$set:{updated_date:new Date(+updated_date+1000),reference:'Edited elsewhere'}});
            await press(confirm);
            await visible('#invoice-retry');
            await capture('delete-stale');
            assert.equal((await invoices.findOne(filter)).reference,'Edited elsewhere');
            await press('#invoice-retry');
            await visible(row);
            await press(row);
            await reviewDelete();
            const Repository=require('../../../api/src/repositories/invoice.repository');
            const original=Repository.prototype.deleteInvoice;
            try{
                if(touch)Repository.prototype.deleteInvoice=async function(...args){
                    const saved=await original.apply(this,args);
                    assert.ok(saved.status);
                    return {status:false};
                };
                if(touch){
                    await press(confirm);
                    await visible('#invoice-retry');
                    await capture('delete-interrupted');
                    await press('#invoice-retry');
                }else await page.$eval(confirm,b=>{b.click();b.click();});
                await page.waitForFunction(()=>document.querySelector('#invoice-browser [role=status]').textContent.includes('No matching invoices'),{timeout:6500});
            }finally{Repository.prototype.deleteInvoice=original;}
            assert.equal(requests.length,2);
            assert.equal(await invoices.findOne(filter),null);
            assert.equal(await page.$eval(input,el=>el.value),draft.invoice_id);
            assert.equal(await page.evaluate(()=>document.activeElement.id),'invoice-query');
            if(!touch)assert.match(await page.$eval(panel,el=>el.innerText),/Draft deleted/);
            await capture('delete-result');
            assert.equal((await lookup()).status,'paid');
            assert.deepEqual(await db.collection('items').findOne({_id:item._id}),item);
        }
        await key('Escape');
        assert.equal(await cart(),active);
        console.log('PASS draft delete, restricted '+limited+', preserved cart and filter, requests '+requests.length);
        await press('[aria-label="Decrease Croissant"]');
        console.log('PASS manual invoice payment, correction, escape, duplicate click, interruption, bank 3 + cash 7 and preserved cart');
        assert.deepEqual(errors,[]);
        console.log('PASS independent invoice list, 3 pages, filtered balances, no buyer leaks, hidden records, no writes, focus and cart preserved');
    }catch(error){
        if(!page.isClosed()){
            console.log(await page.evaluate(()=>document.body.innerText.slice(-400)).catch(()=>''));
            await capture('failure').catch(()=>{});
        }
        throw error;
    }
};
