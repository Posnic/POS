const assert=require('node:assert/strict');
module.exports=async function(page,{db}){
 const origin=new URL(page.url()).origin;
 assert.match(origin,/^http:\/\/(localhost|127\.0\.0\.1):\d+$/);
 const press=k=>page.keyboard.press(k);
 const owner=!process.argv.includes('--no-customers');
 process.env.DEMO_MODE='true';
 await page.reload({waitUntil:'domcontentloaded'});
 await page.waitForFunction(()=>window.PosnicPro?.shiftWidget && location.hash==='#/dashboard',{timeout:60000});
 console.log('Permissions',await page.evaluate(()=>[document.documentElement.dataset.receiptDemo,window.PosnicPro.userACL?.branch?.write]));
 await page.keyboard.down('Control');await press('k');await page.keyboard.up('Control');
 await page.waitForSelector('#cmdk-input',{visible:true,timeout:5000});
 await page.keyboard.type('Cash denominations');
 await new Promise(resolve=>setTimeout(resolve,800));
 const listed=await page.$eval('#cmdk-list',e=>e.textContent.includes('Cash denominations'));
 console.log('Listed',listed);
 if(owner){
   const opened=page.browser().waitForTarget(t=>t.url().startsWith(origin+'/public/keyboard-sale.html?settings=denominations'));
   await press('Enter');
   const editor=await (await opened).page();
   try{
     await editor.waitForFunction(()=>document.querySelector('main')?.shadowRoot?.activeElement?.id==='denomination-add');
     assert.equal(await db.collection('denomination').countDocuments(),0);
   }finally{await editor.close();}
 }else await press('Escape');
 await page.goto(origin+'/public/keyboard-sale.html',{waitUntil:'domcontentloaded'});
 await page.waitForSelector('#product-query',{visible:true});
 await page.focus('#product-query');await page.keyboard.sendCharacter('Croissant');await press('Enter');
 await page.waitForSelector('#kb-save:enabled');
 await press('F9');
 await page.waitForSelector('#cash-given',{visible:true});
 await page.click('#cash-count summary');
 await page.waitForSelector('#cash-count input',{visible:true});
 const manage=!!await page.$('#manage-denominations');
 console.log('F9 manage',manage);
 if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/count.png'});
 assert.equal(manage,owner);
 const probe=async (method,url,value,expected)=>{
   const response=page.waitForResponse(r=>r.request().method()===method.toUpperCase() &&
     new URL(r.url()).pathname==='/setting/'+url.split('?')[0]);
   await page.evaluate((method,url,value)=>{
     window.PosnicPro[method]({url:'setting/'+url,data:JSON.stringify({denom_value:value})},()=>{},()=>{});
   },method,url,value);
   assert.equal((await response).status(),expected);
 };
 if(owner){
   await probe('post','addDenomData?denomination_branch=wrong','20',409);
   for(const value of ['-1','0','1x','0.005'])await probe('post','addDenomData',value,400);
 }else{
   await probe('post','addDenomData','20',403);
   await probe('put','editDenomForm','20',403);
   await probe('delete','deleteDenom?id=000000000000000000000001','20',403);
 }
 assert.equal(await db.collection('denomination').countDocuments(),0);
 if(owner){
   const opened=page.browser().waitForTarget(t=>t.url().startsWith(origin+'/public/keyboard-sale.html?settings=denominations'));
   await page.focus('#manage-denominations');await press('Enter');
   const other=await (await opened).page();
   await other.waitForFunction(()=>!!document.querySelector('main')?.shadowRoot?.querySelector('#denomination-add'));
   await other.close();
   assert.equal(await page.$eval('#cash',e=>e.open),true);
 }else{
   // Never navigate away from an in-progress checkout to test a copied link.
   const other=await page.browser().newPage();
   try{
     const [result]=await Promise.all([
       other.waitForResponse(r=>new URL(r.url()).pathname==='/setting/getDenomAll'),
       other.goto(origin+'/public/keyboard-sale.html?settings=denominations',{waitUntil:'domcontentloaded'})
     ]);
     assert.equal(result.status(),403);
     await other.waitForSelector('.settings-recovery [role=alert]',{visible:true});
     assert.match(await other.$eval('[role=alert]',e=>e.textContent),/permission/i);
     assert.equal(await other.evaluate(()=>document.activeElement.tagName),'A');
     assert.equal(await other.$('.settings-recovery button'),null);
     if(process.env.BOARD)await other.screenshot({path:process.env.BOARD+'/denied.png'});
     assert.equal(await other.evaluate(()=>!!document.querySelector('main')?.shadowRoot),false);
   }finally{await other.close();}
   assert.equal(await page.$eval('#cash',e=>e.open),true);
 }
 assert.equal(await db.collection('sales').countDocuments(),0);
 assert.equal(listed,owner);
 console.log('Gate passed');
};
