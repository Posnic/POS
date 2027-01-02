const assert=require('node:assert/strict');
module.exports=async page=>{
 const origin=new URL(page.url()).origin;
 assert.match(origin,/^http:\/\/(localhost|127\.0\.0\.1):\d+$/);
 await page.waitForFunction(()=>document.querySelector('#header_branch_button') && window.PosnicPro?.renderBranchSwitcher,{timeout:65000});
 const capture=async id=>{if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/'+id+'.png'});};
 await page.waitForFunction(()=>document.querySelectorAll('#header_branch_list button').length===20,{timeout:35000});
 await page.evaluate(()=>{window.branchAttempts=[];PosnicPro.branches.showChange=id=>window.branchAttempts.push(id);});

 let attempts=0;
 for(const width of [1366,1024,768,320]){
   await page.setViewport({width,height:width===320?568:768});
   if(width===320){
     const tools='.topbar-toggle-hamburger';
     await page.waitForFunction(()=>document.querySelector('.topbar-toggle-hamburger').offsetWidth>=40);
     await new Promise(r=>setTimeout(r,550));
     console.log('STATE tools',await page.$eval(tools,el=>{
       const rect=el.getBoundingClientRect();
       return JSON.stringify([innerWidth,rect.x,rect.y,rect.width,el.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2))]);
     }));
     if(await page.evaluate(()=>navigator.userAgent.includes('Electron'))){
       await page.focus(tools);
       await page.keyboard.press('Enter');
     }else await page.click(tools);
   }
   await new Promise(r=>setTimeout(r,550));
   const button='#header_branch_button';
   const pos=await page.$eval(button,el=>[el.getBoundingClientRect().left,el.offsetWidth]);
   console.log('STATE branch',width,pos);
   await capture('header-'+width);
   assert.ok(pos[1]);
   for(const selector of ['#profilelink','#themelink',button]){
     assert.ok(await page.$eval(selector,el=>{
       const rect=el.getBoundingClientRect();
       const center=document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2);
       return rect.x>=0 && rect.right<=innerWidth && el.contains(center);
     }),selector);
   }
   await page.click(button);
   await page.waitForSelector('#header_branch_list.show',{visible:true,timeout:4500});
   await new Promise(r=>setTimeout(r,300));
   console.log('STATE menu',width,await page.$eval('#header_branch_list',el=>JSON.stringify([el.getBoundingClientRect().x,el.offsetWidth,el.getBoundingClientRect().bottom,el.querySelectorAll('button').length])));
   assert.notEqual(await page.$eval('#header_branch_search',el=>getComputedStyle(el,'::placeholder').color),'rgb(227, 226, 226)');
   assert.ok(await page.$eval('#header_branch_search',el=>{
     const rect=el.getBoundingClientRect();
     return [rect.left+5,rect.right-5].every(x=>document.elementFromPoint(x,rect.y+rect.height/2)===el);
   }),'Search must be clear of the sidebar');
   await capture('branch-'+width);
   const search='#header_branch_search';
   await page.waitForFunction(()=>document.activeElement.id==='header_branch_search',{timeout:4000});
   assert.ok(await page.$eval('#header_branch_list',el=>el.getBoundingClientRect().left>=0 && el.getBoundingClientRect().right<=innerWidth));
   await page.keyboard.press('ArrowDown');
   assert.equal(await page.evaluate(()=>document.activeElement.textContent),'Market 2');
   await page.keyboard.press('Escape');
   assert.equal(await page.evaluate(()=>document.activeElement.id),'header_branch_button');
   await page.click(button);
   await page.type(search,'absent');
   await page.waitForSelector('#header_branch_empty',{visible:true,timeout:3000});
   await page.keyboard.press('Enter');
   await page.keyboard.press('Escape');
   await page.click(button);
   await page.type(search,'VeRsId');
   const match='#header_branch_options button:not([hidden])';
   assert.equal(await page.$eval(match,el=>el.textContent),'West Riverside Market');
   await capture('match-'+width);
   if(width===320)await page.click(match);
   else {await page.keyboard.press('ArrowDown');await page.keyboard.press('Enter');}
   assert.equal(await page.evaluate(()=>window.branchAttempts.length),++attempts);
   assert.equal(await page.evaluate(()=>window.branchAttempts[0]),await page.evaluate(()=>window.branchAttempts.at(-1)));
   console.log('PASS header search, browsing, Escape, selection',width);
 }
};
module.exports.seed=async db=>{
 const branches=db.collection('branches');
 const {_id,...source}=await branches.findOne({branch_name:'Test Bakery'});
 const extra=Array.from({length:19},(_,i)=>({...source,branch_name:i===8?'Central Station · محطة المدينة 109':i===17?'West Riverside Market':'Market '+(i+2),sales_prefix:'M'+i}));
 const {insertedIds}=await branches.insertMany(extra);
 await db.collection('users').updateOne({username:'bakery'},{$push:{branch_access:{$each:extra.map((e,i)=>({branch_id:insertedIds[i],branch_name:e.branch_name}))}}});
};