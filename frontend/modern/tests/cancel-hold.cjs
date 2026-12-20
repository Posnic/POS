const assert = require('node:assert/strict');

module.exports = async ({page,db,capture,key,sale,labels,state,mode})=>{
    const variant=process.env.POSNIC_TEST_CANCEL_HOLD;
    const id=String(sale._id);
    let posts=0;
    page.on('request',r=>{if(new URL(r.url()).pathname==='/sales/modern/hold-cancel')posts++;});
    const post=(url,data)=>page.evaluate(({url,data})=>new Promise(resolve=>window.PosnicPro.post({
        url:'sales/'+url,data:JSON.stringify(data),quietStatuses:[403,409],timeout:12000
    },reply=>resolve({status:200,reply}),xhr=>resolve({status:xhr.status}))),{url,data});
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
    if(process.env.POSNIC_TEST_HOLD_LANG){
        const viewport=page.viewport();
        await page.setViewport({...viewport,width:320,height:640});
        await capture('confirm-320');
        assert.ok(await page.$eval('#resume-hold',dialog=>dialog.scrollWidth<=dialog.clientWidth+1 &&
            dialog.querySelector('#release-parked').getBoundingClientRect().bottom<=dialog.getBoundingClientRect().bottom &&
            [...dialog.querySelectorAll('#cancel-parked-actions button')].every(el=>el.offsetHeight>=44 &&
                el.scrollWidth<=el.clientWidth+1)));
        await page.setViewport(viewport);
    }
    await key('Escape');
    assert.equal(await page.evaluate(()=>document.activeElement.id),'cancel-parked');
    assert.equal(posts,2);
    assert.equal((await state('Kept')).stock,9);
    await key('Enter');
    await key('Tab');
    assert.equal(await page.evaluate(()=>document.activeElement.id),'release-parked');
    await key('Enter');
    if(['interrupt','lost'].includes(variant)){
        await page.waitForFunction(label=>document.querySelector('#release-parked').textContent===label &&
            !document.querySelector('#release-parked').disabled,{},labels.lang_hold_release_check);
        await capture('interrupted');
        const interrupted=await state('Interrupted');
        assert.equal(interrupted.stock,10);
        assert.equal(interrupted.docs[0].hold_cancellation.state,variant==='interrupt'?'releasing':'complete');
        assert.equal((await pay()).status,409);
        if(variant==='interrupt'){
            // A concurrent Classic clearance must not strand the recovery.
            await db.collection('settings').insertOne({_id:'parked-clear:'+id,license:sale.license,
                kind:'parked_sale_clearance',branch_id:sale.branch_id,parked_sale_id:sale._id});
            await page.click('#keep-parked-sale');
            await page.click('#parked');
            await page.waitForSelector('#parked-list div button',{visible:true});
            await page.click('#parked-list div button');
            await page.waitForSelector('#resume-hold[open]');
            assert.ok(await page.$eval('#collect-held',el=>el.hidden));
            await capture('reopened');
        }
        await page.click('#release-parked');
    }
    await page.waitForFunction(label=>document.querySelector('#receipt-status').textContent.includes(label),{},labels.lang_hold_cancelled);
    await capture('cancelled');
    const retry=await post('modern/hold-cancel',input);
    assert.equal(retry.reply?.duplicate,true);
    const result=await state('Cancelled');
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
    await page.waitForFunction(()=>document.querySelector('#parked-list [aria-live]').textContent==='No parked sales.');
    await capture('empty');
    console.log('PASS cancel hold and replay');
};
