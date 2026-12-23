const assert=require('node:assert/strict');
module.exports=async function(page,{db}){
 const origin=new URL(page.url()).origin;
 assert.match(origin,/^http:\/\/(localhost|127\.0\.0\.1):\d+$/);
 const press=k=>page.keyboard.press(k);
 const wait=selector=>page.waitForFunction(s=>document.querySelector('main')?.shadowRoot?.querySelector(s),{timeout:45000},selector);
 const focus=s=>page.evaluate(s=>document.querySelector('main').shadowRoot.querySelector(s).focus(),s);
 const snap=name=>process.env.BOARD&&page.screenshot({path:process.env.BOARD+'/'+name+'.png'});
 const url=origin+'/public/keyboard-sale.html?settings=denominations';
 const start=async()=>{
   const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/setting/getDenomAll',{timeout:45000});
   await page.goto(url,{waitUntil:'domcontentloaded'});assert.equal((await response).status(),200);
   await wait('#denomination-add');
 };
 const write=async name=>{
   const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/setting/'+name,{timeout:45000});
   await press('Enter');const r=await response;assert.equal(r.status(),200);
   await page.waitForFunction(()=>!document.querySelector('main').shadowRoot.querySelector('dialog').open);
 };
 try{
 process.env.DEMO_MODE='true';
 if(process.argv.includes('--retry-editor')){
   let failed=false;
   await page.setRequestInterception(true);
   page.on('request',r=>{
     if(!failed && new URL(r.url()).pathname==='/setting/getDenomAll'){
       failed=true;
       return r.respond({status:503,contentType:'application/json',body:'{}'});
     }
     return r.continue();
   });
   await page.goto(url,{waitUntil:'domcontentloaded'});
   await page.waitForSelector('.settings-recovery button:focus');
   if(process.env.BOARD)await snap('retry');
   await press('Enter');
   await wait('#denomination-add');
 }else await start();
 const col=db.collection('denomination');
 assert.equal(await col.countDocuments(),0);
 await snap('empty');
 for(const value of ['20','50']){
   await focus('#denomination-add');await press('Enter');await page.keyboard.type(value);
   await write('addDenomData');
 }
 assert.equal(await col.countDocuments(),2);
 const item=await col.findOne({denom_value:20});
 await press('F9');await page.keyboard.type('2');await press('Tab');await page.keyboard.type('3');
 assert.match(await page.evaluate(()=>document.querySelector('main').shadowRoot.querySelector('.total strong').textContent),/20\.00/);
 await snap('preview');
 await page.keyboard.type('x');
 assert.equal(await page.evaluate(()=>document.querySelector('main').shadowRoot.querySelector('.total strong').textContent),'—');
 await press('Backspace');
 assert.equal(await db.collection('sales').countDocuments(),0);
 await focus('.edit');await press('Enter');await page.keyboard.type('50');await press('Enter');
 await page.waitForFunction(()=>document.querySelector('main').shadowRoot.querySelector('#issue').textContent);
 await snap('duplicate');await press('Escape');
 await focus('.edit');await press('Enter');await page.keyboard.type('25');await write('editDenomForm');
 assert.equal((await col.findOne({_id:item._id})).denom_value,25);
 await start();
 await focus('.remove');await press('Enter');await wait('dialog[open]');
 assert.equal(await page.evaluate(()=>document.querySelector('main').shadowRoot.activeElement.type),'button');
 await snap('confirm');await press('Escape');
 assert.equal(await col.countDocuments(),2);
 await focus('.remove');await press('Enter');await press('Tab');await write('deleteDenom');
 assert.equal(await col.countDocuments(),1);
 assert.equal((await db.collection('recycle_bin').findOne({_id:item._id})).document_name,'denomination');
 console.log('Editor add, count, duplicate, edit, reload, cancel and delete passed');
 }catch(e){await snap('issue');console.log('editor state',await page.evaluate(()=>[location.pathname,document.querySelector('main')?.shadowRoot?.activeElement?.id,document.querySelector('main')?.shadowRoot?.querySelector('#issue')?.textContent]));throw e}
};
