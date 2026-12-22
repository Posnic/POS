const assert=require('node:assert/strict');
module.exports=async({page,db,recorded,capture,compact,fixture,key,restart,mode})=>{
    const trigger=(compact?'#receipt-status':'#sale-cart > [role=status]')+' .return-items';
    const next='#refund .primary';
    const input='#refund input';
    const record='/sales/modern/return-record';
    let exchangeSelection;
    if(process.env.POSNIC_TEST_EXCHANGE_REVIEW)page.on('request',request=>{
        if(request.method()==='POST' && new URL(request.url()).pathname.endsWith('/modern/return-review')){
            const body=JSON.parse(request.postData());
            if(body.lines)exchangeSelection=body;
        }
    });
    let attempts=0;
    const countAttempt=request=>{if(new URL(request.url()).pathname===record) attempts++;};
    page.on('request',countAttempt);
    let prior;
    if(mode==='previous'){
        // Recreate a previously closed session for this bill. The open
        // register has its own float and no sales at the start of the test.
        const {ObjectId}=require('../../../api/node_modules/mongodb');
        const sessions=db.collection('cashregister');
        const active=await sessions.findOne({});
        const date=new Date(Date.now()-86400000);
        const oldId=new ObjectId();
        await sessions.insertOne({...active,_id:oldId,register_status:'Closed',
            register_opendate:new Date(+date-60000),register_closedate:new Date(+date+60000),
            closing_expected:97,register_sales:active.register_sales.map(row=>({...row,date}))});
        prior=await sessions.findOne({_id:oldId});
        await db.collection('sales').updateOne({_id:recorded._id},{$set:{cashregister_id:String(oldId),date}});
        await sessions.updateOne({_id:active._id},{$set:{register_sales:[],opening_float:125}});
    }
    async function drawer(expected,refunded) {
        const session=await db.collection('cashregister').findOne({register_status:'Opened'});
        const Repository=require('../../../api/src/repositories/register.repository');
        const Register=require('../../../api/src/models/register.model');
        const model=new Register();
        model.branchId=session.branch_id;
        model.licenseId=session.license;
        model.getCollection=async()=>db.collection('cashregister');
        const repository=new Repository(model);
        const report=await repository.cashRegisterOpenManualModel(String(session.register_id));
        const [entry]=session.register_sales;
        const bill=await db.collection('sales').findOne({_id:recorded._id});
        console.log('Expected, live, close, row, refunded, tender',expected,report.data.paymentTally.Cash,
            repository._expectedCashAtClose(session),entry.register_amount,entry.registerItems_return_total,entry.multi_payment);
        assert.equal(String(bill.cashregister_id),String(prior?prior._id:session._id));
        if(prior){
            assert.deepEqual(await db.collection('cashregister').findOne({_id:prior._id}),prior);
            assert.equal(session.register_sales.length,1);
            assert.equal(entry.refund_sale_id,String(recorded._id));
            assert.equal(entry.refund_id,String(bill.items_return[0].returnArray.returnObjId));
        }
        for(const block of bill.items_return)assert.equal(block.returnArray.cashregister_id,String(session._id));
        assert.equal(report.data.paymentTally.Cash,expected);
        assert.equal(repository._expectedCashAtClose(session),expected);
        assert.equal(entry.register_amount,expected-session.opening_float);
        assert.equal(entry.registerItems_return_total,refunded);
        assert.deepEqual(bill.multi_payment,{Cash:72});
    }
    if(mode==='shift')await drawer(97,0);
    if(mode==='shift'&&process.env.POSNIC_TEST_DENOM==='save'){
        await page.click('#classic');
        await page.waitForSelector('#sales_new_item_name',{visible:true});
        await page.waitForFunction(()=>!window.jQuery.active);
        await page.evaluate(()=>{location.hash='/registers';});
        await page.waitForSelector('#register-denom-btn-1:enabled',{visible:true});
        await page.click('#register-denom-btn-1');
        const saved=page.waitForResponse(r=>new URL(r.url()).pathname==='/registers/registerDenomsubmit',{timeout:6000});
        await page.click('#saveDenominationBtn');
        assert.equal((await saved).status(),200);
        const current=await db.collection('cashregister').findOne({register_status:'Opened'});
        assert.equal(current.cashDenomDetail[0][0][0].amount,'1');
        await page.reload();
        await page.waitForSelector('#register-count-1',{visible:true,timeout:8000});
        assert.equal(await page.$eval('#denomTotal',el=>el.textContent),'1.00');
        await page.$eval('#updateDenominationBtn',el=>el.scrollIntoView({block:'start',behavior:'instant'}));
        await capture('pad-saved');
        // A different dashboard panel can become current after the summary loads.
        await page.evaluate(id=>{PosnicPro.record_id=id;},String(recorded._id));
        console.log('PASS save, persisted register snapshot and reload retained count 1 and total 1.00');
        await page.click('#register-denom-btn-1');
        assert.equal(await page.$eval('#denomTotal',el=>el.textContent),'2.00');
        assert.ok(await page.$eval('#updateDenominationBtn',button=>{
            const r=button.getBoundingClientRect();
            return button.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
        }),'Update must be clear of the sticky header');
        const updated=page.waitForResponse(r=>new URL(r.url()).pathname==='/registers/registerDenomsubmit',{timeout:6000});
        if(compact)await page.tap('#updateDenominationBtn');
        else await page.click('#updateDenominationBtn');
        const reply=await updated;
        const request=reply.request();
        assert.equal(JSON.parse(request.postData()).register_id,String(current._id));
        assert.ok(request.headers()['x-device-id']===(await saved).request().headers()['x-device-id']);
        assert.equal(reply.status(),200);
        const snapshot=()=>db.collection('cashregister').findOne({_id:current._id});
        const changed=await snapshot();
        assert.equal(changed.cashDenomDetail.length,1);
        assert.equal(changed.cashDenomDetail[0][0][0].amount,'2');
        assert.ok(changed.updated_date>current.updated_date);
        await page.click('button[onclick*="registers.deleteCashcalculation"]');
        const confirm='#delete_denomination_modal button[onclick*="deleteDenominationConfirmed"]';
        await page.waitForSelector(confirm,{visible:true,timeout:4000});
        const cancel='#delete_denomination_modal .modal-footer [data-dismiss]';
        await page.waitForSelector(cancel+':focus',{timeout:4000});
        await capture('pad-delete');
        await key('Enter');
        await page.waitForSelector('button[onclick*="registers.deleteCashcalculation"]:focus',{timeout:4000});
        assert.equal(await page.$('#delete_denomination_modal.show'),null);
        assert.deepEqual((await snapshot()).cashDenomDetail,changed.cashDenomDetail);
        await page.click('button[onclick*="registers.deleteCashcalculation"]');
        await page.waitForSelector(cancel+':focus',{timeout:4000});
        const removed=page.waitForResponse(r=>new URL(r.url()).pathname==='/registers/deleteCashDenomination',{timeout:6000});
        await page.click(confirm);
        assert.equal((await removed).status(),200);
        const cleared=await snapshot();
        assert.deepEqual(cleared.cashDenomDetail,[]);
        assert.ok(cleared.updated_date>changed.updated_date);
        await page.reload();
        await page.waitForSelector('#saveDenominationBtn:enabled',{visible:true,timeout:10000});
        assert.equal(await page.$eval('#denomTotal',el=>el.textContent),'0.00');
        await page.$eval('#register_render_amount',el=>el.scrollIntoView({block:'center',behavior:'instant'}));
        await capture('pad-empty');
        console.log('PASS updated 2, confirmed delete, reloaded empty 0.00 and Save available');
        return;
    }
    const fromReceipt=process.env.POSNIC_TEST_RECEIPT_RETURN==='1';
    const row='#receipt-picker li button',action='#return-from-receipt';
    async function press(selector){
        await page.waitForSelector(selector,{visible:true,timeout:6500});
        if(compact)await page.click(selector);
        else{await page.focus(selector);await key('Enter');}
    }
    if(fromReceipt){
        if(compact)await press('#open-cart');
        await press('#find-receipt');
        await press('#browse-receipts');
        await press(row);
        await page.waitForSelector(action,{visible:true});
        const frame=await (await page.waitForSelector('#saved-receipt iframe')).contentFrame();
        await frame.waitForSelector('.rd-totals');
        assert.ok((await frame.evaluate(()=>document.body.innerText)).includes(recorded.sales_id));
        await capture('from-receipt');
        if(compact){
            const contrast=require('./contrast.cjs');
            const presets=await page.evaluate(()=>Object.keys(PosnicPro.themeManager.presets));
            for(const preset of [...presets,'custom']){
                await page.evaluate(async name=>{
                    document.documentElement.dir=name==='custom'?'rtl':'ltr';
                    PosnicPro.themeManager.applyTheme({preset:name,overrides:name==='custom'?
                        {primaryColor:'#006455',bodyBg:'#edf5f1',fontSize:17}:{}});
                    await document.fonts.ready;
                },preset);
                assert.ok(await contrast(page,action)>=4.5,preset);
                assert.ok(await page.$eval('#saved-receipt label select',el=>[...el.options].every(o=>
                    o.text.startsWith('\u2068') && o.text.endsWith('\u2069'))));
                assert.ok(await page.$eval('#saved-receipt',el=>el.scrollWidth<=el.clientWidth+1 &&
                    [...el.querySelectorAll('.receipt-actions button:not([hidden])')].every(b=>
                        b.offsetHeight>=44 && b.scrollWidth<=b.clientWidth+1)),preset);
                if(['dark','custom'].includes(preset))await capture('from-'+preset);
            }
            await page.evaluate(()=>{
                document.documentElement.dir='ltr';
                PosnicPro.themeManager.applyTheme({preset:'default'});
            });
            console.log('PASS receipt return controls across',presets.length,'themes and custom RTL');
        }
        await press(action);
        await page.waitForSelector('#refund .refund-line input',{visible:true});
        await key('Escape');
        await page.waitForFunction(()=>!document.querySelector('#refund').open);
        assert.equal(attempts,0);
        assert.ok(await page.$('#saved-receipt[open]'));
        await press(action);
        // Exercise a delayed close from the first review while the second is open.
        await page.waitForSelector('#refund[open]');
        await page.$eval('#refund',dialog=>dialog.dispatchEvent(new Event('close')));
    }else if(mode==='previous'||mode==='shift'){
        await page.reload();
        await page.waitForSelector('#find-return',{timeout:7000});
        if(compact)await page.tap('#open-cart');
        await page.waitForSelector('#find-return:enabled',{visible:true,timeout:5000});
        await capture('return-entry');
        if(compact)await page.tap('#find-return');
        else await page.click('#find-return');
        await page.waitForSelector('#refund-number',{visible:true,timeout:3000});
        await page.type('#refund-number','bad-number');
        await capture('return-lookup');
        if(compact)await page.click(next);
        else await key('Enter');
        await page.waitForFunction(()=>document.querySelector('#refund [role=alert]').textContent.includes('branch'));
        await capture('return-missing');
        await page.type('#refund-number','#'+recorded.sales_id);
        await key('Enter');
    } else await page.click(trigger);
    await page.waitForSelector('#refund .refund-line input',{visible:true,timeout:5000});
    await capture('refund-choose');
    await page.click(next);
    await page.waitForFunction(()=>document.querySelector('#refund [role=alert]').textContent.length>0);
    await page.focus(input);
    if(compact)await page.tap('#refund section button:last-child');
    else await key('ArrowUp');
    if(process.env.POSNIC_TEST_EXCHANGE_UI)return require('./exchange-ui.cjs')({
        page,db,recorded,capture,compact,fixture,key,mode,press,restart
    });
    await page.click(next);
    await page.waitForFunction(()=>document.querySelector('#refund section').innerText.includes('36.00'),{timeout:5000});
    await capture('refund-review');
    if(process.env.POSNIC_TEST_EXCHANGE_REVIEW){
        await require('./exchange-review.cjs')({page,db,recorded,selection:exchangeSelection,mode,fixture});
        if(process.env.POSNIC_TEST_EXCHANGE_SETTLE)return;
    }
    await page.click('#refund footer button');
    assert.equal(await page.$eval(input,el=>el.value),'1');
    await page.click(next);
    await page.waitForFunction(()=>document.querySelector('#refund section').innerText.includes('36.00'));
    assert.equal(attempts,0);
    await page.click(next);
    if(mode==='manager'||mode==='card'){
        const pin='#refund-approval input';
        await page.waitForSelector('#refund-approval[open]',{timeout:4000});
        await capture('refund-approve');
        await key('Escape');
        assert.equal(attempts,0);
        await page.click(next);
        await page.type(pin,fixture.managerPin);
        await key('Enter');
        await page.waitForFunction(()=>document.querySelector('#refund-approval [role=alert]').textContent.includes('declined'));
        assert.equal(attempts,0);
        assert.equal(await page.$eval(pin,el=>el.value),'');
        await capture('refund-declined');
        if(mode==='card')await page.select('#refund-approval select','card');
        await page.type(pin,mode==='card'?fixture.managerCard:fixture.managerPin);
        await key('Enter');
    }
    if(mode==='reload'||mode==='restart'){
        await page.waitForFunction(()=>document.querySelector('#refund p').textContent.includes('unconfirmed'),{timeout:8000});
        await capture('refund-unknown');
        if(mode==='restart')page=await restart(countAttempt);
        else await page.reload();
        await page.waitForSelector('#find-return:enabled',{visible:true});
        await page.click('#find-return');
        await page.type('#refund-number',recorded.sales_id);
        await key('Enter');
        await page.waitForSelector('#refund .refund-line input',{visible:true});
        assert.match(await page.$eval('#refund section',el=>el.innerText),/36[.]00/);
        assert.equal(await page.$eval(input,el=>el.max),'1');
        await capture('refund-check');
    }else if(mode==='lost'){
        await page.waitForFunction(()=>document.querySelector('#refund p').textContent.includes('unconfirmed'),{timeout:8000});
        await capture('refund-unknown');
        await page.click(next);
        await page.waitForFunction(()=>document.querySelector('#refund section').innerText.includes('36.00'));
        assert.equal(await page.$eval(next,el=>el.hidden),true);
        await capture('refund-check');
    }else{
        await page.waitForFunction(()=>document.querySelector('#refund p').textContent.includes('recorded.'),{timeout:8000});
        await capture('refund-done');
        if(mode==='shift')await drawer(61,36);
        if(prior)await drawer(89,36);
    }
    if(mode==='manager'||mode==='card'){
        const evidence=await db.collection('audit_log').find({event:'manager_approval'}).toArray();
        assert.equal(evidence.length,1);
        assert.equal(String(evidence[0].branch_id),String(fixture.branch));
        assert.ok(JSON.stringify(evidence[0]).includes('refund'));
    }
    const bill=await db.collection('sales').findOne({_id:recorded._id});
    assert.equal(attempts,1);
    assert.equal(bill.items_return_total,36);
    assert.equal(bill.items[0].item_quantity,1);
    assert.equal(bill.return_refund_transactions.length,1);
    assert.equal(bill.items_return[0].returnArray.review_required,undefined);
    assert.equal((await db.collection('items').findOne({name:'Croissant'})).available_quantity,99);
    assert.equal(await db.collection('stocklogs').countDocuments({process:'Return Sale'}),1);
    if(mode==='reload'||mode==='restart'){
        assert.equal(await db.collection('sales').countDocuments(),1);
        console.log('PASS lost response and lookup recovered history with one refund and stock movement',mode);
        return;
    }
    if(fromReceipt){
        await key('Escape');
        await page.waitForFunction(()=>document.activeElement.matches('#saved-receipt > button:first-of-type') &&
            !!document.querySelector('#saved-receipt iframe'),{timeout:6000}).catch(async error=>{
            console.log('Return close state',await page.evaluate(()=>({
                active:document.activeElement.id,
                dialogs:Array.from(document.querySelectorAll('dialog[open]'),d=>[d.id,d.getAttribute('aria-busy')]),
                preview:!!document.querySelector('#saved-receipt iframe'),
                retry:!!document.querySelector('#saved-receipt .retry:not([hidden])')
            })));
            await capture('refund-close-failure');
            throw error;
        });
        const frame=await (await page.$('#saved-receipt iframe')).contentFrame();
        await frame.waitForSelector('.rd-returns',{timeout:6000});
        await frame.evaluate(()=>document.querySelector('.rd-returns').scrollIntoView({block:'center'}));
        assert.equal(await page.$('#correct-bill:not([hidden])'),null);
        await capture('revised-receipt');
        await key('Escape');
        await page.waitForFunction(()=>document.activeElement.matches('#receipt-picker li button') &&
            document.activeElement.innerText.includes('36.00'),{timeout:7000});
        await capture('remaining');
        await press(row);
        await press(action);
        await page.waitForSelector('#refund .refund-line input',{visible:true});
        assert.equal(await page.$eval(input,el=>el.max),'1');
        assert.equal(await page.$('#refund .return-reprint'),null);
        assert.equal(attempts,1);
        await capture('remaining-items');
        console.log('PASS receipt return retained one item, focus and net amount after a single refund',mode);
        return;
    }
    async function reopen(){
        await key('Escape');
        if(mode==='shift'||mode==='previous'){
            await page.click('#find-return');
            await page.type('#refund-number',recorded.sales_id);
            await key('Enter');
        }else await page.click(trigger);
    }
    await reopen();
    await page.waitForSelector('#refund .refund-line input',{visible:true,timeout:5000});
    assert.equal(await page.$eval(input,el=>el.max),'1');
    await capture('refund-history');
    if(mode==='modern'||mode==='shift'){
        const paper=require('./return-paper.cjs');
        await paper({page,db,key,capture,bill,net:36});
        await page.focus(input);
        await key('ArrowUp');
        await page.click(next);
        await page.waitForFunction(()=>document.querySelector('#refund p').textContent.includes('before recording'));
        await page.click(next);
        await page.waitForFunction(()=>document.querySelector('#refund p').textContent.includes('recorded.'));
        await reopen();
        await page.waitForFunction(()=>document.querySelector('#refund p').textContent.includes('Refunded'));
        assert.equal(await page.$(input),null);
        assert.match(await page.$eval('#refund section',el=>el.innerText),/72[.]00/);
        assert.equal(attempts,2);
        const final=await db.collection('sales').findOne({_id:recorded._id});
        assert.equal(final.items_return_total,72);
        assert.equal(final.sale_process,'FullReturn');
        assert.equal((await db.collection('items').findOne({name:'Croissant'})).available_quantity,100);
        await capture('refund-full');
        await paper({page,db,key,capture,bill:final,net:0});
        if(mode==='shift')await drawer(25,72);
        console.log('PASS second explicit return, full 72, stock 100, read-only review');
    }
    if(mode==='shift'||prior){
        await key('Escape');
        await page.evaluateOnNewDocument(()=>{window.print=()=>window.parent.registerJobs.push(document.body.innerText);});
        await page.click('#classic');
        await page.waitForSelector('#sales_new_item_name',{visible:true});
        await page.waitForFunction(()=>!window.jQuery.active);
        await page.evaluate(()=>{window.registerJobs=[];location.hash='/registers';});
        await page.waitForSelector('#register_cloeButton:enabled',{visible:true});
        await page.$eval('#register_refund',el=>el.scrollIntoView({block:'center',behavior:'instant'}));
        await capture('refund-shift');
        for(const [selector,expected] of [['#expected_cash_amount',prior?'89.00':'25.00'],
            ['#register_transaction',prior?'0':'1'],['#register_refund',prior?'36.00':'72.00'],
            ['#net_receipt',prior?'-36.00':'0.00']]){
            assert.equal(await page.$eval(selector,el=>el.textContent.trim()),expected);
        }
        if(process.env.POSNIC_TEST_DENOM==='1'){
            return require('./register-pad.cjs')({page,capture,compact});
        }
        const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/registers/registerClose');
        await page.click('#register_cloeButton');
        assert.equal((await response).status(),200);
        const session=await db.collection('cashregister').findOne({_id:{$ne:prior?prior._id:null}});
        assert.equal(session.register_status,'Closed');
        assert.equal(session.closing_expected,prior?89:25);
        assert.equal(session.closing_counted,null);
        await page.waitForFunction(()=>window.registerJobs.length===1);
        assert.match(await page.evaluate(()=>window.registerJobs[0]),prior?/89[.]00/:/25[.]00/);
        assert.equal(await page.$$eval('#denomTotal',els=>els.length),1);
        await capture('refund-closed');
        if(prior)assert.deepEqual(await db.collection('cashregister').findOne({_id:prior._id}),prior);
        console.log('PASS Classic closed at',session.closing_expected,'with one print request');
    }
    console.log('PASS Modern first return 36, one retained, stock 99, one initial POST, review reopened',mode);
};
