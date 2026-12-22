const assert = require('node:assert/strict');

module.exports = async ({page,db,capture,key,sale,labels,state,mode})=>{
    const variant=process.env.POSNIC_TEST_CANCEL_HOLD;
    const id=String(sale._id);
    let posts=0;
    page.on('request',r=>{if(new URL(r.url()).pathname==='/sales/modern/hold-cancel')posts++;});
    const shifts=db.collection('cashregister');
    const original=sale.cashregister_id && await shifts.findOne({});
    let register=original && String(original._id), drawers;
    const post=(url,body)=>page.evaluate(({url,data})=>new Promise(resolve=>window.PosnicPro.post({
        url:'sales/'+url,data:JSON.stringify(data),quietStatuses:[403,409],timeout:12000
    },reply=>resolve({status:200,reply}),xhr=>resolve({status:xhr.status}))),{url,data:register?{register_id:register,...body}:body});
    const review=await post('modern/hold-review',{settle_hold:id});
    assert.equal(review.status,200);
    console.log('Review',JSON.stringify(review.reply));
    const input={id,revision:review.reply.revision,confirmed:true};
    await page.click('#parked-list div button');
    await page.waitForSelector('#resume-hold[open]');
    await capture('review');
    if(mode==='--hold-modern'){
        assert.ok(await page.$eval('#cancel-parked',el=>el.hidden));
        assert.equal((await post('modern/hold-cancel',input)).status,403);
        assert.equal((await state('Denied')).stock,9);
        console.log('PASS restricted cashier');
        return;
    }
    assert.ok(review.reply.canCancel);
    assert.equal((await post('modern/hold-cancel',{...input,confirmed:false})).status,409);
    assert.equal((await post('modern/hold-cancel',{...input,revision:'0'.repeat(64)})).status,409);
    const pay=()=>post('modern/hold-settle',{settle_hold:id,revision:input.revision,
        sales_total:review.reply.total,idempotencyKey:'payment-at-another-counter'});
    if(variant==='race' || variant==='paid'){
        const cancel=()=>post('modern/hold-cancel',input);
        const [cash,abort]=variant==='paid'?[await pay(),await cancel()]:await Promise.all([pay(),cancel()]);
        console.log('Competing results',cash.status,abort.status);
        assert.deepEqual([cash.status,abort.status].sort(),[200,409]);
        const final=await state('Competition');
        assert.equal(final.docs.length,1);
        assert.equal(final.docs[0].payment_status,cash.status===200?'Paid':'Unpaid');
        assert.equal(final.stock,cash.status===200?9:10);
        assert.equal(final.logs,cash.status===200?1:2);
        assert.equal(!!final.docs[0].hold_cancellation,abort.status===200);
        console.log('PASS one winner, no duplicate stock');
        return;
    }
    await page.focus('#cancel-parked');
    await key('Enter');
    assert.equal(await page.evaluate(()=>document.activeElement.id),'keep-parked-sale');
    assert.equal(await page.$eval('#resume-title',el=>el.textContent),labels.lang_hold_release_title);
    await capture('confirm');
    async function narrow(step){
        const viewport=page.viewport();
        await page.setViewport({...viewport,width:320,height:640});
        await capture(step+'-320');
        assert.ok(await page.$eval('#resume-hold',dialog=>dialog.scrollWidth<=dialog.clientWidth+1 &&
            dialog.querySelector('#release-parked').getBoundingClientRect().bottom<=dialog.getBoundingClientRect().bottom &&
            [...dialog.querySelectorAll('#cancel-parked-actions button')].every(el=>el.offsetHeight>=44 &&
                el.scrollWidth<=el.clientWidth+1)));
        await page.setViewport(viewport);
    }
    if(process.env.POSNIC_TEST_HOLD_LANG)await narrow('confirm');
    await key('Escape');
    assert.equal(await page.evaluate(()=>document.activeElement.id),'cancel-parked');
    assert.equal(posts,2);
    assert.equal((await state('Kept')).stock,9);
    await key('Enter');
    await key('Tab');
    assert.equal(await page.evaluate(()=>document.activeElement.id),'release-parked');
    if(variant==='paidDuringReview'){
        assert.equal((await pay()).status,200);
        await key('Enter');
        await page.waitForFunction(text=>document.querySelector('#resume-help').textContent===text &&
            document.querySelector('#release-parked').hidden,{},labels.lang_hold_release_changed);
        assert.equal(await page.evaluate(()=>document.activeElement.id),'keep-parked-sale');
        assert.equal(await page.$eval('#keep-parked-sale',el=>el.textContent),labels.lang_back_title);
        await capture('paid-during-review');
        await key('Enter');
        await page.waitForSelector('#resume-hold',{hidden:true});
        assert.equal(posts,3);
        const paid=await state('Paid during review');
        assert.equal(paid.docs[0].payment_status,'Paid');
        assert.equal(paid.stock,9);
        assert.equal(paid.logs,1);
        assert.equal(paid.docs[0].hold_cancellation,undefined);
        console.log('PASS paid during confirmation, Back only');
        return;
    }
    await key('Enter');
    if(['interrupt','lost','unsent'].includes(variant)){
        await page.waitForFunction(label=>document.querySelector('#resume-title').textContent===label &&
            !document.querySelector('#release-parked').disabled,{},labels.lang_hold_release_check);
        assert.equal(await page.$eval('#keep-parked-sale',el=>el.textContent),labels.lang_back_title);
        assert.equal(await page.$eval('#resume-help',el=>el.textContent),labels.lang_hold_release_pending);
        assert.equal(await page.$eval('#resume-hold dt',el=>el.textContent),labels.lang_hold_parked_total);
        await capture('interrupted');
        await narrow('interrupted');
        const interrupted=await state('Interrupted');
        if(variant==='unsent'){
            assert.equal(interrupted.stock,9);
            assert.equal(interrupted.docs[0].hold_cancellation,undefined);
        }else{
            assert.equal(interrupted.stock,10);
            assert.equal(interrupted.docs[0].hold_cancellation.state,variant==='interrupt'?'releasing':'complete');
            assert.equal((await pay()).status,409);
        }
        assert.equal(await page.evaluate(()=>document.activeElement.id),'keep-parked-sale');
        assert.equal(await page.$eval('#release-parked',el=>el.textContent),labels.lang_hold_release_confirm);
        assert.equal(posts,3);
        if(variant==='interrupt'){
            // A concurrent Classic clearance must not strand the recovery.
            await db.collection('settings').insertOne({_id:'parked-clear:'+id,license:sale.license,
                kind:'parked_sale_clearance',branch_id:sale.branch_id,parked_sale_id:sale._id});
            await page.click('#keep-parked-sale');
            if(original){
                const {_id,...old}=original;
                await shifts.updateOne({_id},{$set:{register_status:'Closed',register_closedate:new Date()}});
                assert.equal((await post('modern/hold-cancel',input)).status,403);
                const next=await shifts.insertOne({...old,register_sales:[],opening_float:30,register_opendate:new Date()});
                register=String(next.insertedId);
                // Never infer an unpaid reservation from a closed drawer alone.
                async function refused(fields){
                    if(Object.keys(fields).length)await shifts.updateOne({_id},{$set:fields});
                    const check=await post('modern/hold-review',{settle_hold:id});
                    assert.equal(check.status,200);
                    assert.equal(check.reply.cancelling,true);
                    assert.equal(check.reply.canCancel,undefined);
                    assert.equal((await post('modern/hold-cancel',input)).status,409);
                    assert.equal((await state('Refused')).logs,1);
                }
                await refused({register_sales:[]});
                await refused({register_sales:[...old.register_sales,...old.register_sales]});
                await refused({register_sales:[{...old.register_sales[0],register_amount:40}]});
                await refused({register_sales:[{...old.register_sales[0],multi_payment:{Cash:40}}]});
                await shifts.updateOne({_id},{$set:{register_sales:old.register_sales}});
                const payment=await db.collection('transaction').insertOne({license:sale.license,sale_id:sale._id});
                await refused({});
                await db.collection('transaction').deleteOne({_id:payment.insertedId});
                const commands=db.collection('sale_hold_commands');
                const local=await commands.findOne({saleId:sale._id});
                await commands.deleteOne({_id:local._id});
                await refused({});
                await commands.insertOne(local);
                drawers=await shifts.find().sort({_id:1}).toArray();
                const resumed=await post('modern/hold-review',{settle_hold:id});
                console.log('Replacement shift',resumed.status,resumed.reply?.canCancel);
                assert.equal(resumed.reply?.canCancel,true);
                assert.equal(resumed.reply.eligible,false);
                await page.evaluate(value=>localStorage.setItem('cash_register_id',value),register);
                await page.reload();
                await page.waitForSelector('#parked',{visible:true,timeout:60000});
            }
            await page.click('#parked');
            await page.waitForSelector('#parked-list div button',{visible:true});
            await page.click('#parked-list div button');
            await page.waitForSelector('#resume-hold[open]');
            assert.ok(await page.$eval('#collect-held',el=>el.hidden));
            assert.equal(await page.$eval('#release-parked',el=>el.textContent),labels.lang_hold_release_confirm);
            await capture('reopened');
        }
        const reply=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales/modern/hold-cancel');
        await page.click('#release-parked');
        assert.equal((await reply).status(),200);
    }
    await page.waitForFunction(label=>document.querySelector('#receipt-status').textContent.includes(label),{},labels.lang_hold_cancelled);
    await capture('cancelled');
    const retry=await post('modern/hold-cancel',input);
    assert.equal(retry.reply?.duplicate,true);
    const result=await state('Cancelled');
    if(drawers){
        assert.deepEqual(await shifts.find().sort({_id:1}).toArray(),drawers);
        assert.equal(result.docs[0].cashregister_id,String(original._id));
        console.log('PASS closed and open drawer unchanged after retry');
    }
    assert.equal(result.stock,10);
    assert.equal(result.logs,2);
    assert.equal(result.ledger,0);
    assert.equal(result.docs.length,1);
    assert.equal(result.docs[0].hold_cancellation.state,'complete');
    assert.equal(result.docs[0].payment_status,'Unpaid');
    assert.equal((await post('modern/hold-review',{settle_hold:id})).status,409);
    assert.equal((await pay()).status,409);
    const log=await db.collection('stocklogs').findOne({process:'Cancel Hold'});
    assert.equal(log.opening_balance,9);
    assert.equal(log.closing_balance,10);
    assert.equal(String(log.license),String(sale.license));
    await page.click('#parked');
    await page.waitForFunction(text=>document.querySelector('#parked-list [aria-live]').textContent===text,{},labels.lang_hold_empty);
    await capture('empty');
    console.log('PASS cancel hold and replay');
};
