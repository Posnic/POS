'use strict';
const assert=require('node:assert/strict');

module.exports=async function priceReview(page,{db,origin}){
    assert.equal(new URL(page.url()).origin,origin);
    assert.equal(db.databaseName,'new_sale_review');
    const item=await db.collection('items').findOne({name:'Croissant'});
    const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:12000});
    const press=key=>page.keyboard.press(key);
    const snap=async name=>{
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/'+name+'.png'});
    };
    const variant=process.argv.includes('--price-lower')?'grid':process.argv.includes('--price-short')?'modern':'keyboard';
    const touch=variant==='grid';
    if(touch)await page.setViewport({width:1024,height:768,hasTouch:true});
    const next=variant==='grid'?35:47;
    const total=next.toFixed(2);
    const payment=variant==='grid'?'#review':'#kb-review';
    const requests=[];
    page.on('request',request=>{
        if(request.url()===origin+'/sales' && request.method()==='POST')requests.push(JSON.parse(request.postData()).idempotencyKey);
    });
    await wait('#choose-customer');
    await page.select('.layout-choice',variant);
    if(variant!=='grid')await wait('.keyboard-sale');
    if(touch){
        await wait('#product-results button');
        const index=await page.$$eval('#product-results button',buttons=>buttons.findIndex(b=>b.innerText.includes('Croissant')));
        assert.ok(index>=0);
        await page.tap('#product-results button:nth-of-type('+(index+1)+')');
    }else{
        await press('F2');
        await page.keyboard.sendCharacter('Croissant');
        await press('Enter');
    }
    const due=value=>page.waitForFunction(amount=>document.querySelector('#review:enabled') &&
        document.querySelector('.total output').innerText.includes(amount),{timeout:8000},value);
    await due('40.00');
    if(touch)await page.tap(payment);
    else await press('F9');
    await wait(touch?'#cash-given':'#cash-given:focus');
    if(variant==='modern'){
        await page.keyboard.down('Control');
        try{await press('a');}finally{await page.keyboard.up('Control');}
        await page.keyboard.sendCharacter('42');
        await page.waitForFunction(()=>document.querySelector('#change-result').innerText.includes('2.00'));
    }
    if(!touch)await press('Enter');
    await wait(touch?'#confirm:enabled':'#confirm:focus:enabled');
    const items=db.collection('items');
    assert.equal((await items.updateOne({_id:item._id},{$set:{selling_price:next,price:next}})).matchedCount,1);
    const delay=process.argv.includes('--price-focus') && variant!=='keyboard';
    const session=delay && await page.createCDPSession();
    if(delay)await session.send('Fetch.enable',{patterns:[{urlPattern:origin+'/sales/keyboard-preview*offset=*',requestStage:'Response'}]});
    const pending=delay && new Promise(resolve=>session.once('Fetch.requestPaused',resolve));
    const response=page.waitForResponse(r=>r.url()===origin+'/sales' && r.request().method()==='POST',{timeout:12000});
    if(touch)await page.tap('#confirm');
    else await press('Enter');
    const refused=await response;
    const result=await refused.json();
    console.log('STATE refusal',refused.status(),result.message,result.data?.submission_outcome,result.data?.code);
    await page.waitForFunction(()=>!document.querySelector('#cash').open ||
        document.querySelector('#cash [role=alert]')?.textContent,{timeout:8000});
    assert.equal(result.data?.code,'amount_review');
    assert.equal(result.data?.request_id,requests[0]);
    assert.equal(result.data?.submission_outcome,'not_saved');
    await due(total);
    await wait(payment+':focus');
    assert.equal(await page.$eval('#cash',el=>el.open),false);
    const message=await page.$eval('#sale-cart > [role=status]',el=>el.innerText);
    assert.ok(message.includes('40.00') && message.includes(total) && message.includes('→'),message);
    if(delay){
        try{
            let timer;
            const timeout=new Promise(resolve=>{timer=setTimeout(resolve,5000);});
            const event=await Promise.race([pending,timeout]);
            clearTimeout(timer);
            assert.ok(event,'expected a catalogue refresh after amount review');
            const tile=await page.evaluateHandle(()=>Array.from(document.querySelectorAll('.shelf button')).find(b=>b.innerText.includes('Croissant')));
            await tile.evaluate(button=>button.focus());
            assert.equal(await page.$eval('.shelf button:focus b',el=>el.innerText.includes('40.00')),true);
            await session.send('Fetch.continueRequest',{requestId:event.requestId});
            await page.waitForFunction(amount=>document.querySelector('.shelf button:focus')?.innerText.includes('Croissant') &&
                document.querySelector('.shelf button:focus b')?.innerText.includes(amount),{timeout:4000},total);
            await snap('focused-price');
            await page.focus(payment);
        }finally{await session.detach();}
    }
    assert.equal(await page.$eval('.reviewed-price-change',group=>{
        const [before,after]=group.children;
        return before.getBoundingClientRect().right < after.getBoundingClientRect().left;
    }),true,'show the original amount to the left of the revised amount');
    await snap('changed-price');
    assert.equal(await db.collection('sales').countDocuments(),0);
    assert.equal(await db.collection('stocklogs').countDocuments(),0);
    assert.equal((await items.findOne({_id:item._id})).quantity,item.quantity);
    assert.equal(requests.length,1);
    if(touch)await page.tap(payment);
    else await press('Enter');
    await wait(touch?'#cash-given':'#cash-given:focus');
    assert.equal(await page.$eval('#cash-given',el=>Number(el.value)),next);
    await snap('review-new-amount');
    if(!touch)await press('Enter');
    await wait(touch?'#confirm:enabled':'#confirm:focus:enabled');
    if(variant==='keyboard'){
        // Lose the success response after commit. A later catalogue change
        // cannot turn an uncertain save into a fresh payment.
        const session=await page.createCDPSession();
        try {
            await session.send('Fetch.enable',{patterns:[{urlPattern:origin+'/sales',requestStage:'Response'}]});
            const [[{requestId,responseStatusCode}]]=await Promise.all([
                require('node:events').once(session,'Fetch.requestPaused',{signal:AbortSignal.timeout(15000)}),
                press('Enter')
            ]);
            assert.ok(responseStatusCode>=200 && responseStatusCode<300);
            await session.send('Fetch.failRequest',{requestId,errorReason:'Failed'});
        } finally {
            await session.detach();
        }
        await wait('#cash[data-retrying] #confirm:enabled:focus');
        assert.equal(await db.collection('sales').countDocuments(),1);
        assert.equal(await db.collection('stocklogs').countDocuments(),1);
        // Even a change from counted stock to kg must not invalidate a
        // previously committed payment when this same request is retried.
        await items.updateOne({_id:item._id},{$set:{
            selling_price:52,price:52,item_weight_machine_based:true,unit:'kg'
        }});
        assert.equal(await page.$eval('#sale-cart > [role=status]',el=>el.innerText.trim()),'');
        await snap('uncertain-retry');
        await press('Enter');
    }else if(touch)await page.tap('#confirm');
    else await press('Enter');
    await page.waitForFunction(()=>!document.querySelector('#cash').open && !document.querySelector('.lines>div'),{timeout:15000});
    const sales=await db.collection('sales').find().toArray();
    assert.equal(sales.length,1);
    assert.deepEqual([sales[0].sales_total,sales[0].multi_payment.Cash],[next,next]);
    assert.equal(await db.collection('stocklogs').countDocuments(),1);
    assert.equal(requests.length,variant==='keyboard'?3:2);
    if(variant==='keyboard')assert.equal(requests[2],requests[1]);
    assert.ok(requests[0] && requests[1] && requests[0]!==requests[1]);
    console.log('STATE price review passed',variant,next);
};