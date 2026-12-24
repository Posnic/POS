const assert=require('node:assert/strict');
module.exports=async page=>{
 const origin=new URL(page.url()).origin;
 assert.match(origin,/^http:\/\/(localhost|127\.0\.0\.1):\d+$/);
 await page.waitForFunction(()=>document.querySelector('#header_branch_button') && window.PosnicPro?.renderBranchSwitcher,{timeout:65000});
 const capture=async id=>{if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/'+id+'.png'});};
 await page.waitForFunction(()=>document.querySelectorAll('#header_branch_list button').length===20,{timeout:35000});
 console.log('STATE dashboard ready ms',await page.evaluate(()=>Math.round(performance.now())));
 const limited=process.argv.includes('--add-limited');
 const button='#dropdownMenuButton';
 const search='#header_add_search';
 const visible=()=>page.$$eval('#header_add_list a',items=>items.filter(a=>a.offsetHeight).map(a=>a.hash));
 const open=async()=>{
   await page.click(button);
   await page.waitForFunction(()=>document.activeElement.id==='header_add_search',{timeout:6000});
   await new Promise(r=>setTimeout(r,320));
 };
 for(const width of [1366,768]){
   await page.setViewport({width,height:width===768?500:768});
   await new Promise(r=>setTimeout(r,650));
   await open();
   const links=await visible();
   console.log('STATE authorized links',width,links.length);
   if(limited)assert.deepEqual(links,['#/sales/new']);
   else assert.equal(links.length,11);
   await capture('browse-'+width);
   assert.ok(await page.$eval(search,el=>{
     const box=el.getBoundingClientRect();
     return box.top>=document.querySelector('#dropdownMenuButton').getBoundingClientRect().bottom &&
       [box.left+4,box.right-4].every(x=>document.elementFromPoint(x,box.y+12)===el);
   }));
   await page.keyboard.press('ArrowDown');
   assert.equal(await page.evaluate(()=>document.activeElement.hash),'#/sales/new');
   await page.keyboard.press('ArrowUp');
   assert.equal(await page.evaluate(()=>document.activeElement.id),'header_add_search');
   await page.type(search,'oMeR');
   assert.deepEqual(await visible(),limited?[]:['#/customers/new']);
   await capture('filter-'+width);
   if(limited){
     await page.keyboard.press('Enter');
     assert.equal(await page.evaluate(()=>location.hash),'#/dashboard');
     await page.waitForSelector('#header_add_empty',{visible:true,timeout:3000});
   }
   await page.keyboard.press('Escape');
   assert.equal(await page.evaluate(()=>document.activeElement.id),'dropdownMenuButton');
   await open();
   assert.deepEqual(await visible(),links);
   await page.keyboard.press('Escape');
 }
 if(!limited){
   await open();
   await page.type(search,'oMeR');
   await page.keyboard.press('ArrowDown');
   await page.keyboard.press('Enter');
   await page.waitForFunction(()=>location.hash==='#/customers/new',{timeout:8000});
   await page.waitForFunction(()=>[...document.querySelectorAll('input')].some(el=>el.offsetHeight && /customer.*name/i.test(el.id)),{timeout:12000});
   await page.waitForSelector('body.customer-editor-open',{timeout:4000});
   await capture('new-customer');
   for(const width of [700,390,320]){
     await page.setViewport({width,height:640});
     await new Promise(r=>setTimeout(r,450));
     await capture('customer-'+width);
     assert.ok(await page.$eval('#customerSubmitForm',el=>{
       const rect=el.getBoundingClientRect();
       const panel=el.closest('.record-dialog').getBoundingClientRect();
       const title=parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--titlebar-h')) || 0;
       const bottom=document.querySelector('#posnic_demo_bar')?.getBoundingClientRect().top ?? innerHeight;
       return panel.top>=title && panel.bottom<=bottom+1 && rect.bottom<=bottom && [0.15,0.5,0.8].every(ratio=>
         el.contains(document.elementFromPoint(rect.x+rect.width*ratio,rect.y+rect.height/2)));
     }),'Customer Save must be clear of floating controls at '+width);
   }
   await page.click('#infobar-settings-sidebar-customer .infobar-settings-close');
   await page.waitForSelector('#infobar-settings-sidebar-customer.sidebarshow',{hidden:true});
   await page.waitForFunction(()=>!document.body.classList.contains('customer-editor-open'),{timeout:3500});
 }
 console.log('PASS Add menu',limited?'limited':'authorized');
};
module.exports.seed=async db=>{
 await require('./header-branches.cjs').seed(db);
 if(process.argv.includes('--add-limited'))return;
 const grants=Object.fromEntries(['item','sales','receiving','category','supplier','customer','branch','user','expense'].map(key=>['access.'+key,{read:true,write:true}]));
 await db.collection('users').updateOne({username:'bakery'},{$set:grants});
};