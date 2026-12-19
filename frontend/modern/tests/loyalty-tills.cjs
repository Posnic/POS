const assert=require('node:assert/strict');
const path=require('node:path');
const puppeteer=require('../../../api/node_modules/puppeteer');
const loyalty=require('./loyalty.cjs');
const rate=process.argv.includes('--rate');
const stale=rate || process.argv.includes('--stale');
const failure=process.argv.find(arg=>arg.startsWith('--after-'));
const separate=failure || process.argv.includes('--workers');

async function run(){
 const shop=await require('./application.cjs').start();
 let browser, child;
 try {
  const {db}=shop;
  let other=shop.origin;
  async function startWorker(port,stop) {
    // Reuse the standalone test API worker from the two-till coupon fixture.
    child=require('node:child_process').fork(require.resolve('./coupon-tills.cjs'),['--worker',String(port),...(stop?[stop]:[])],{windowsHide:true});
    other=await new Promise((resolve,reject)=>{
        child.once('message',resolve);
        child.once('error',reject);
        child.once('exit',()=>reject(Error('Second API exited before startup')));
    });
    assert.notEqual(other,shop.origin);
    console.log('Second API worker ready');
  }
  if (separate) await startWorker(0,failure);
  await loyalty.seed(db,'--loyalty-redeem-classic');
  browser=await puppeteer.launch({headless:true});
  const waiting=[];
  async function prepare(id) {
    const origin=id===1?shop.origin:other;
    const ctx=await browser.createBrowserContext();
    const page=await ctx.newPage();
    await page.setViewport({width:1024,height:768});
    page.setDefaultTimeout(45000);
    await page.setRequestInterception(true);
    page.on('request',r=>{
        const u=new URL(r.url());
        if(u.origin!==origin && !['blob:','data:'].includes(u.protocol))return r.abort();
        if(!failure && !stale && u.pathname==='/sales' && r.method()==='POST'){
            // Both reviews must finish before either sale can consume the balance.
            waiting.push(r);
            if(waiting.length===2)for(const post of waiting)post.continue();
            return;
        }
        r.continue();
    });
    await page.goto(origin+'/public/login.html');
    await page.evaluate(()=>localStorage.setItem('balance_view','true'));
    await page.waitForSelector('#username',{visible:true});
    await page.type('#username','bakery');
    await page.type('#password',shop.password);
    await page.click('#login_button');
    await page.waitForFunction(()=>location.pathname.endsWith('dashboard.html')&&localStorage.getItem('branch_id_set'));
    await page.evaluate(()=>{location.hash='/sales/new';});
    await page.waitForSelector('#modern-checkout',{visible:true});
    await page.waitForFunction(()=>window.jQuery.active===0);
    const capture=async name=>{
        if (process.env.PROOF) await page.screenshot({path:path.join(process.env.PROOF,'till-'+id+'-'+name+'.png')});
    };
    await loyalty.review({page,db,loyaltyCase:'--loyalty-redeem-classic',key:k=>page.keyboard.press(k),capture,writes:()=>waiting.length,points:20});
    console.log('Till ready',id);
    return {page,capture};
  }
  if (failure) {
    const {page,capture}=await prepare(2);
    const port=Number(new URL(other).port);
    return await require('./loyalty-interruption.cjs').exercise({
      page,capture,child,shop,failure,restart:()=>startWorker(port)
    });
  }
  const tills=[await prepare(1)];
  if (rate) {
    await db.collection('loyalty_config').updateOne({},{$set:{redeem_value:0.5}});
  } else if (stale) {
    await db.collection('customers').updateOne({_id:shop.customer},{$set:{'loyalty.points':2}});
  } else tills.push(await prepare(2));
  const statuses=await Promise.all(tills.map(async ({page,capture})=>{
    const result=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales' && r.request().method()==='POST');
    await page.click('#save_btn');
    const response=await result;
    const body=await response.json();
    if (response.status()===400) {
        assert.equal(body.data?.submission_outcome,'not_saved');
        assert.match(body.message,/points/i);
        await page.waitForSelector('#save_btn:enabled',{visible:true});
        await page.waitForFunction(message=>document.body.innerText.includes(message),{},body.message);
        await new Promise(resolve=>setTimeout(resolve,450)); // capture after notification fades in
    }
    await page.waitForFunction(()=>!window.jQuery.active);
    await capture('result');
    return response.status();
  }));
  const sales=await db.collection('sales').find().toArray();
  const ledger=await db.collection('loyalty_ledger').find().toArray();
  const customer=await db.collection('customers').findOne({_id:shop.customer});
  const stock=await db.collection('stocklogs').countDocuments();
  const totals=sales.map(s=>s.sales_total);
  console.log('Result',JSON.stringify({statuses,totals,stock,points:customer.loyalty.points,entries:ledger.map(r=>r.points)}));
  assert.deepEqual(statuses.sort(),stale?[400]:[200,400]);
  assert.deepEqual(totals,stale?[]:[20]);
  assert.equal(stock,stale?0:1);
  assert.equal(await db.collection('loyalty_checkouts').countDocuments(),0);
  assert.equal(customer.loyalty.points,rate?20:2);
  assert.deepEqual(ledger.map(r=>r.points),stale?[]:[-20,2]);
  assert.equal((await db.collection('items').findOne({name:'Croissant'})).available_quantity,stale?10:9);
  if (stale) {
    const {page,capture}=tills[0];
    await page.click('.cancel-save-hide-show .infobar-tender-close');
    await page.waitForFunction(()=>{
        const clear=document.querySelector('#sales_loyalty_redeem_clear');
        const rect=clear.getBoundingClientRect();
        return !document.querySelector('#infobar-settings-sidebar-tender-details').classList.contains('sidebarview') &&
          clear.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2));
    });
    await page.click('#sales_loyalty_redeem_clear');
    await page.waitForFunction(()=>Number(document.querySelector('#sales_new_grand_total').innerText)===40);
    await page.waitForFunction(rate=>{
        const badge=document.querySelector('#sales_loyalty_badge').innerText;
        const hint=document.querySelector('#sales_loyalty_hint').innerText;
        return rate?hint.includes('0.50'):/\b2 pts/.test(badge);
    },{},rate);
    await capture('removed');
    await page.keyboard.press('F9');
    await page.waitForFunction(()=>document.querySelector('#save_btn:enabled')?.offsetWidth &&
        Number(document.querySelector('#tendered_amount').value)===40 && !window.jQuery(':animated').length);
    const result=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales' && r.request().method()==='POST');
    await page.click('#save_btn');
    assert.equal((await result).status(),200);
    await page.waitForSelector('.sale-done-primary',{visible:true});
    await capture('recovered');
    assert.equal(await db.collection('sales').countDocuments(),1);
    assert.equal((await db.collection('sales').findOne({})).sales_total,40);
    assert.equal(await db.collection('stocklogs').countDocuments(),1);
    assert.equal((await db.collection('customers').findOne({_id:shop.customer})).loyalty.points,rate?24:6);
    assert.equal(await db.collection('loyalty_ledger').countDocuments({type:'redeem'}),0);
    console.log('Explicitly removed points and confirmed one sale for 40');
  }
  console.log('PASS',rate?'rate':stale?'stale':'concurrent');
 } finally {
    await browser?.close();
    if (child?.connected) {
        const exit=require('node:events').once(child,'exit');
        child.disconnect();
        await exit;
    }
    await shop.close();
 }
}
run().then(()=>process.exit(0),e=>{console.error(e);process.exit(1)});
