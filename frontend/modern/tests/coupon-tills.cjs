const assert=require('node:assert/strict');
const path=require('node:path');
const puppeteer=require('../../../api/node_modules/puppeteer');
const api=require('node:module').createRequire(require.resolve('../../../api/package.json'));
const interrupt=process.argv.includes('--interrupt');
const separate=interrupt || process.argv.includes('--workers');

async function worker(){
    assert.equal(process.env.NODE_ENV,'test');
    assert.match(process.env.MONGODB_URI,/^mongodb:\/\/127\.0\.0\.1:\d+\/new_sale_review/);
    const mongoose=api('mongoose');
    await mongoose.connect(process.env.MONGODB_URI);
    const app=api('./app');
    if (process.argv.includes('--interrupt')) {
        // Stop only this disposable worker, after the real sale and stock
        // writes, just before its first attempt at recording a redemption.
        api('./src/services/coupon.service').prototype.apply=async ()=>process.exit(79);
    }
    const failure=process.argv.find(arg=>arg.startsWith('--after-'));
    if (failure) require('./loyalty-interruption.cjs').interrupt(api,failure);
    const server=app.listen(Number(process.argv[3] || 0),'127.0.0.1');
    await require('node:events').once(server,'listening');
    process.on('disconnect',async ()=>{
        server.closeAllConnections();
        await new Promise(resolve=>server.close(resolve));
        await api('./src/models/base.model').closeConnection();
        await mongoose.disconnect();
        process.exit(0);
    });
    process.send('http://127.0.0.1:'+server.address().port);
}

async function run(){
 const shop=await require('./application.cjs').start();
 let browser, child;
 try{
  const {db}=shop;
  let other=shop.origin;
  async function startWorker(port=0,stop=false) {
    const args=['--worker',String(port)];
    if (stop) args.push('--interrupt');
    child=require('node:child_process').fork(__filename,args,{windowsHide:true});
    other=await new Promise((resolve,reject)=>{
        child.once('message',resolve);
        child.once('error',reject);
        child.once('exit',()=>reject(Error('Second API exited before startup')));
    });
    assert.notEqual(other,shop.origin);
    console.log('Second API worker ready');
  }
  if (separate) await startWorker(0,interrupt);
  await require('./coupon.cjs').seed(db,'--coupon-modern');
  browser=await puppeteer.launch({headless:true});
  const waiting=[],responses=[];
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
        if(!interrupt && u.pathname==='/sales' && r.method()==='POST'){
            // Both reviews must finish before either sale can consume the last use.
            waiting.push(r);
            if(waiting.length===2)for(const post of waiting)post.continue();
            return;
        }
        r.continue();
    });
    await page.goto(origin+'/public/login.html');
    await page.waitForSelector('#username',{visible:true});
    await page.type('#username','bakery');
    await page.type('#password',shop.password);
    await page.click('#login_button');
    await page.waitForFunction(()=>location.pathname.endsWith('dashboard.html')&&localStorage.getItem('branch_id_set'));
    await page.evaluate(()=>{location.hash='/sales/new';});
    await page.waitForSelector('#modern-checkout',{visible:true});
    await page.waitForFunction(()=>window.jQuery.active===0);
    await page.click('#modern-checkout');
    await page.waitForSelector('#product-query',{visible:true});
    await page.type('#product-query','5011397027414');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#coupon:enabled');
    await page.click('#coupon');
    await page.type('#coupon-code','BAKE10');
    await page.keyboard.press('Enter');
    await page.waitForFunction(()=>document.querySelector('#coupon-result').textContent.includes('36.00'));
    await page.click('#sale-coupon .primary');
    await page.waitForFunction(()=>document.querySelector('output').textContent.includes('36.00'));
    await page.click('#review');
    await page.waitForSelector('#confirm',{visible:true});
    console.log('Ready',id);
    return page;
  }
  const pages=[await prepare(1),await prepare(2)];
  if (interrupt) {
    const exit=require('node:events').once(child,'exit');
    await pages[1].click('#confirm');
    await pages[1].waitForFunction(()=>document.querySelector('#confirm').textContent==='Retry same sale');
    assert.equal((await exit)[0],79);
    assert.equal(await db.collection('sales').countDocuments(),1);
    assert.equal(await db.collection('stocklogs').countDocuments(),1);
    assert.equal(await db.collection('coupon_redemptions').countDocuments(),0);
    const offer=await db.collection('coupons').findOne({code:'BAKE10'});
    assert.ok(offer.checkout.sale_id);
    console.log('Interrupted after one sale and stock change, zero ledger rows, bound reservation');
    if (process.env.PROOF) await pages[1].screenshot({path:path.join(process.env.PROOF,'interrupted.png')});
  }
  async function confirm(page,i) {
    const result=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales'&&r.request().method()==='POST');
    await page.click('#confirm');
    const response=await result;
    responses.push(response.status());
    await response.text();
    await page.waitForFunction(()=>document.querySelector('#classic:enabled')||
        document.querySelector('[role=status]').textContent.includes('Coupon no longer available'));
    if (process.env.PROOF) await page.screenshot({path:path.join(process.env.PROOF,'till-'+i+'.png')});
  }
  if (interrupt) {
    await confirm(pages[0],0);
    await startWorker(Number(new URL(other).port));
    await confirm(pages[1],1);
  } else await Promise.all(pages.map(confirm));
  const sales=await db.collection('sales').find().toArray();
  const uses=await db.collection('coupon_redemptions').countDocuments();
  const stock=await db.collection('stocklogs').countDocuments();
  const coupon=await db.collection('coupons').findOne({code:'BAKE10'});
  console.log('Two independent browser contexts, one issuing database',JSON.stringify({responses,sales:sales.map(s=>s.sales_total),uses,stock,counter:coupon.times_used,limit:coupon.usage_limit}));
  assert.deepEqual(responses.sort(),[200,400]);
  assert.equal(sales.length,1);
  assert.equal(sales[0].sales_total,36);
  assert.equal(sales[0].payment_status,'Paid');
  assert.equal((await db.collection('items').findOne({name:'Croissant'})).available_quantity,9);
  assert.equal(uses,1);
  assert.equal(stock,1);
  assert.equal(coupon.times_used,1);
  assert.equal(coupon.checkout,undefined);
  const use=await db.collection('coupon_redemptions').findOne({});
  assert.equal(String(use.sale_id),String(sales[0]._id));
  assert.equal(String(use.branch_id),String(sales[0].branch_id));
  assert.equal(use.discount,4);
  console.log('PASS one use');
 }finally{
    await browser?.close();
    if (child?.connected) {
        const exit=require('node:events').once(child,'exit');
        child.disconnect();
        await exit;
    }
    await shop.close();
 }
}
if (process.argv.includes('--worker')) worker().catch(e=>{ console.error(e.message); process.exit(1); });
else run().then(()=>process.exit(0),e=>{console.error(e.message);process.exit(1)});
