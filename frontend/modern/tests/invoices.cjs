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
        await press('[aria-label="Decrease Croissant"]');
        assert.deepEqual(await invoices.find().sort({_id:1}).toArray(),before);
        assert.deepEqual(errors,[]);
        console.log('PASS independent invoice list, 3 pages, filtered balances, no buyer leaks, hidden records, no writes, focus and cart preserved');
    }catch(error){
        console.log(await page.evaluate(()=>document.body.innerText.slice(-400)));
        await capture('failure');
        throw error;
    }
};
