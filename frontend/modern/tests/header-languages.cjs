const assert=require('node:assert/strict');
module.exports=async page=>{
 assert.match(new URL(page.url()).origin,/^http:\/\/(localhost|127\.0\.0\.1):\d+$/);
 await page.waitForFunction(()=>document.querySelectorAll('#change_language a[data-code]').length>10,{timeout:60000});
 const capture=async id=>{if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/'+id+'.png'});};
 const input='[data-language-search]';
 const key=key=>page.keyboard.press(key);
 const pause=ms=>new Promise(r=>setTimeout(r,ms));
 const button='#languagelink';
 const enter=async code=>{
   await key('Enter');
   await page.waitForFunction(code=>document.querySelector('#change_language [aria-current="true"]')?.dataset.code===code && window.PosnicPro.i18n.code()===code,{timeout:20000},code);
   assert.equal(await page.evaluate(()=>document.activeElement.id),'languagelink');
 };
 const open=async()=>{
   await page.click(button);
   await page.waitForFunction(()=>document.activeElement.matches('[data-language-search]'),{timeout:6000});
   await pause(300);
   assert.equal(await page.$eval(input,el=>el.value),'');
   assert.ok(await page.$eval(input,el=>{
     const box=el.getBoundingClientRect();
     return [box.left+4,box.right-4].every(x=>document.elementFromPoint(x,box.y+14)===el);
   }),'Language search must not be covered');
 };
 const start=await page.evaluate(()=>PosnicPro.i18n.code());
 assert.equal(start,'en');
 for(const width of [1366,1024,768,320]){
   await page.setViewport({width,height:width===320?640:768});
   await pause(550);
   if(width===320){
     await page.focus('.topbar-toggle-hamburger');
     await key('Enter');
     await pause(500);
   }
   for(const selector of [button,'#profilelink','#header_branch_button','#themelink']){
     assert.ok(await page.$eval(selector,el=>{
       const rect=el.getBoundingClientRect();
       return rect.width>0 && rect.x>=0 && rect.right<=innerWidth &&
         el.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2));
     }),selector+' at '+width);
   }
   await open();
   await capture('menu-'+width);
   await key('ArrowDown');
   assert.equal(await page.evaluate(()=>document.activeElement.dataset.code),'en');
   await key('ArrowUp');
   await page.type(input,'dUtCh');
   await key('ArrowDown');
   assert.equal(await page.evaluate(()=>document.activeElement.dataset.code),'nl');
   await capture('match-'+width);
   await key('Escape');
   assert.equal(await page.evaluate(()=>document.activeElement.id),'languagelink');
   assert.equal(await page.evaluate(()=>PosnicPro.i18n.code()),start);
   await open();
   await page.type(input,'no-such-language');
   await key('Enter');
   await page.waitForSelector('[data-language-empty]',{visible:true,timeout:2500});
   await key('Escape');
   console.log('STATE browsing and escape',width);
 }
 for(const [term,code] of [['Arabic','ar'],['Tamil','ta'],['English','en']]){
   await open();
   await page.type(input,term);
   await key('ArrowDown');
   assert.equal(await page.evaluate(()=>document.activeElement.dataset.code),code);
   if(code==='ta'){
     await page.hover('#themelink');
     await pause(300);
   }
   await enter(code);
   await pause(500);
   await capture('chosen-'+code);
   assert.ok(await page.evaluate(()=>Array.from(document.querySelectorAll('.topbar [data-toggle="tooltip"][aria-describedby]')).every(el=>{
     const tip=document.getElementById(el.getAttribute('aria-describedby'));
     return !tip?.classList.contains('show') || tip.querySelector('.tooltip-inner')?.textContent===el.getAttribute('data-original-title');
   })),'Visible toolbar tooltips follow the selected language');
   assert.ok(await page.evaluate(()=>{
     const tools=['#header_branch_button','#profilelink','#themelink','#languagelink']
       .map(q=>document.querySelector(q).getBoundingClientRect().top);
     const close=document.querySelector('#infobar-settings-sidebar-table-selection .table-selection-close');
     const rect=close.getBoundingClientRect();
     return Math.max(...tools)-Math.min(...tools)<15 &&
       !close.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2));
   }),'Closed table picker and single toolbar row for '+code);
   assert.ok(await page.evaluate(()=>{
     const selectors=['#posnic-mobile-search','.topbar-toggle-hamburger','.topbar-mobile .menu-hamburger','#languagelink','#profilelink'];
     return selectors.every(q=>{
       const el=document.querySelector(q),r=el.getBoundingClientRect();
       return r.width>0 && el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
     });
   }),'Accessible toolbar after '+code);
   assert.equal(await page.evaluate(()=>document.documentElement.dir),code==='ar'?'rtl':'ltr');
   assert.ok(await page.$eval('.leftbar',el=>{
     const r=el.getBoundingClientRect();
     return getComputedStyle(el).visibility==='hidden' || r.right<=0 || r.left>=innerWidth;
   }),'Changing language should leave the drawer closed');
   console.log('STATE chosen',code,await page.evaluate(()=>document.documentElement.dir));
 }
};
module.exports.seed=async db=>require('./header-branches.cjs').seed(db);