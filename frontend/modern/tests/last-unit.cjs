// Run with built local assets. Only the isolated shop fixture is used.
const assert=require('node:assert/strict');
const puppeteer=require('../../../api/node_modules/puppeteer');

async function run(){
    const fixture=await require('./shop.cjs').start();
    let browser;
    try{
        const {db,origin,password}=fixture;
        const items=db.collection('items');
        await items.updateOne({itemid:'Cro'},{$set:{available_quantity:1,quantity:1,negative_stock:false}});
        browser=await puppeteer.launch({headless:true});
        const errors=[];
        async function till(){
            const context=await browser.createBrowserContext();
            const page=await context.newPage();
            page.setDefaultTimeout(60000);
            page.on('pageerror',e=>errors.push(e.message));
            await page.setViewport({width:1366,height:768});
            await page.goto(origin+'/public/login.html');
            await page.waitForSelector('#username',{visible:true});
            await page.type('#username','bakery');
            await page.type('#password',password);
            await page.click('#login_button');
            await page.waitForFunction(()=>location.pathname.endsWith('dashboard.html')&&localStorage.getItem('branch_id_set'));
            await page.goto(origin+'/public/keyboard-sale.html');
            await page.waitForSelector('.keyboard-sale');
            await page.keyboard.press('F2');
            await page.keyboard.type('Cro');
            await page.keyboard.press('Enter');
            await page.waitForSelector('#kb-save:enabled');
            return page;
        }
        const tills=await Promise.all([till(),till()]);
        const waiting=[],retries=[];
        let simulateLoss=false;
        // Both operators have a valid price before either sale reaches the service.
        async function save(page){
            await page.setRequestInterception(true);
            page.on('request',req=>{
                if(req.method()!=='POST'||req.url()!==origin+'/sales')return req.continue();
                if(simulateLoss){
                    const {idempotencyKey,items}=JSON.parse(req.postData());
                    retries.push(idempotencyKey);
                    if(retries.length===1)return req.abort('timedout');
                    return req.respond({status:400,contentType:'application/json',
                        headers:{'X-Posnic-Stock-Rejected':idempotencyKey},
                        body:JSON.stringify({type:'error',data:[{item_id:items[0].item_id,item_quantity:0}]})});
                }
                waiting.push(req);
                if(waiting.length===2)return Promise.all(waiting.map(r=>r.continue()));
                if(waiting.length>2)return req.abort();
            });
            const response=page.waitForResponse(r=>r.url()===origin+'/sales'&&r.request().method()==='POST');
            await page.keyboard.down('Shift');
            await page.keyboard.press('F9');
            await page.keyboard.up('Shift');
            return response;
        }
        const replies=await Promise.all(tills.map(save));
        const status=replies.map(r=>r.status());
        console.log('sale status',status);
        assert.deepEqual([...status].sort(),[200,400]);
        const winner=tills[status.indexOf(200)], loser=tills[status.indexOf(400)];
        await winner.waitForFunction(()=>!document.querySelector('.lines').childElementCount&&document.activeElement.id==='product-query');
        await loser.waitForFunction(()=>document.querySelector('#cash [role=alert]').textContent.trim()||!document.querySelector('#cash').open);
        const refusal=await loser.evaluate(()=>({
            open:document.querySelector('#cash').open,
            message:document.querySelector('#stock-notice').innerText,
            focused:document.activeElement.getAttribute('aria-describedby'),
            blocked:document.querySelector('#kb-save').disabled
        }));
        console.log('decline',refusal);
        if(process.env.BOARD)await loser.screenshot({path:process.env.BOARD+'/refusal.png'});
        assert.equal(refusal.open,false);
        assert.match(refusal.message,/Croissant.*Not enough stock/);
        assert.equal(refusal.focused,'stock-notice');
        assert.equal(refusal.blocked,true);
        assert.equal(waiting.length,2);
        const sales=await db.collection('sales').find().toArray();
        assert.equal(sales.length,1);
        assert.equal(Number(sales[0].sales_total),40);
        assert.equal(Number(sales[0].multi_payment.Cash),40);
        assert.equal((await items.findOne({itemid:'Cro'})).available_quantity,0);
        const movements=await db.collection('stocklogs').find().toArray();
        assert.equal(movements.length,1);
        assert.equal(Number(movements[0].opening_balance),1);
        assert.equal(Number(movements[0].closing_balance),0);
        const lines=await Promise.all(tills.map(page=>page.$$eval('.lines>div',rows=>rows.length)));
        assert.deepEqual(lines.sort(),[0,1]);
        await loser.keyboard.press('Enter');
        await loser.waitForFunction(()=>!document.querySelector('.lines').childElementCount,{timeout:4000});
        await loser.reload();
        await loser.waitForSelector('.keyboard-sale',{timeout:10000});
        assert.equal(waiting.length,2);
        // A refusal on a replay cannot settle an earlier attempt lost in transit.
        simulateLoss=true;
        await winner.keyboard.press('F2');
        await winner.keyboard.type('Cro');
        await winner.keyboard.press('Enter');
        await winner.waitForSelector('#kb-save:enabled',{timeout:5000});
        await winner.keyboard.down('Shift');
        await winner.keyboard.press('F9');
        await winner.keyboard.up('Shift');
        const locked=()=>winner.waitForFunction(()=>document.querySelector('#cash').open &&
            document.querySelector('#cancel').disabled && !document.querySelector('#confirm').disabled &&
            document.querySelector('#cash [role=alert]').textContent.includes('unknown'),{timeout:5000});
        await locked();
        const replay=winner.waitForResponse(r=>r.url()===origin+'/sales'&&r.status()===400,{timeout:5000});
        await winner.click('#confirm');
        await replay;
        await locked();
        assert.equal(retries.length,2);
        assert.ok(retries[0] && retries[0]===retries[1]);
        assert.equal(await db.collection('sales').countDocuments(),1);
        console.log('Simulated lost reply followed by refusal stayed locked on the same payment key');
        assert.deepEqual(errors,[]);
        console.log('Two signed-in browsers, one unit, one sale, one decrement, losing basket retained');
    }finally{
        await browser?.close();
        await fixture.close();
    }
}
run().then(()=>process.exit(0),error=>{console.error(error);process.exit(1);});
