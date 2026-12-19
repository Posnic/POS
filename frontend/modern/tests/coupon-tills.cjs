const assert=require('node:assert/strict');
const path=require('node:path');
const puppeteer=require('../../../api/node_modules/puppeteer');
async function run(){
 const shop=await require('./application.cjs').start();
 let browser;
 try{
  const {origin,db}=shop;
  await require('./coupon.cjs').seed(db,'--coupon-modern');
  browser=await puppeteer.launch({headless:true});
  const waiting=[],responses=[];
  async function prepare(id) {
    const ctx=await browser.createBrowserContext();
    const page=await ctx.newPage();
    await page.setViewport({width:1024,height:768});
    page.setDefaultTimeout(45000);
    await page.setRequestInterception(true);
    page.on('request',r=>{
        const u=new URL(r.url());
        if(u.origin!==origin && !['blob:','data:'].includes(u.protocol))return r.abort();
        if(u.pathname==='/sales' && r.method()==='POST'){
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
  await Promise.all(pages.map(async (page,i)=>{
    const result=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales'&&r.request().method()==='POST');
    await page.click('#confirm');
    const response=await result;
    responses.push(response.status());
    await response.text();
    await page.waitForFunction(()=>document.querySelector('#classic:enabled')||
        document.querySelector('[role=status]').textContent.includes('Coupon no longer available'));
    if (process.env.PROOF) await page.screenshot({path:path.join(process.env.PROOF,'till-'+i+'.png')});
  }));
  const sales=await db.collection('sales').find().toArray();
  const uses=await db.collection('coupon_redemptions').countDocuments();
  const stock=await db.collection('stocklogs').countDocuments();
  const coupon=await db.collection('coupons').findOne({code:'BAKE10'});
  console.log('Two independent browser contexts, one issuing API',JSON.stringify({responses,sales:sales.map(s=>s.sales_total),uses,stock,counter:coupon.times_used,limit:coupon.usage_limit}));
  assert.deepEqual(responses.sort(),[200,400]);
  assert.equal(sales.length,1);
  assert.equal(sales[0].sales_total,36);
  assert.equal(sales[0].payment_status,'Paid');
  assert.equal((await db.collection('items').findOne({name:'Croissant'})).available_quantity,9);
  assert.equal(uses,1);
  assert.equal(stock,1);
  assert.equal(coupon.times_used,1);
  console.log('PASS one use');
 }finally{await browser?.close();await shop.close();}
}
run().then(()=>process.exit(0),e=>{console.error(e.message);process.exit(1)});
