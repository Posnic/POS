const assert=require('node:assert/strict');
module.exports=async page=>{
 const origin=new URL(page.url()).origin;
 assert.match(origin,/^http:\/\/(localhost|127\.0\.0\.1):\d+$/);
 const dialog='#posnic_about_dialog';
 await page.waitForFunction(()=>window.PosnicPro?.versionBadge && document.getElementById('posnic_version_line')?.textContent,{timeout:65000});
 await page.waitForSelector('.posnic-about-link',{visible:true,timeout:22000});
 // Intercept only the local test page's copy adapter. Leave the OS clipboard untouched.
 await page.evaluate(()=>{
   const badge=window.PosnicPro.versionBadge;
   badge.copy=(text,done,fail)=>{
     window.aboutSample=text;
     if(innerWidth<400)fail();else done();
   };
 });
 for(const width of [1366,320]){
   await page.setViewport({width,height:width===320?568:768});
   await page.focus('.posnic-about-link');
   await page.keyboard.press('Enter');
   await page.waitForSelector(dialog+'.show',{visible:true,timeout:5500});
   await page.waitForSelector('#posnic_about_copy:enabled',{timeout:5500});
   await new Promise(r=>setTimeout(r,450));
   const state=await page.$eval(dialog,d=>({width:d.scrollWidth,focus:d.contains(document.activeElement),action:d.querySelector('#posnic_about_copy').getBoundingClientRect().bottom,rows:d.querySelectorAll('dd:not([hidden])').length}));
   console.log('STATE About',width,JSON.stringify(state));
   if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/about-'+width+'.png'});
   assert.ok(await page.$$eval('#posnic_about_dialog dd:not([hidden])',rows=>
      rows.every(row=>Math.abs(row.getBoundingClientRect().top-row.previousElementSibling.getBoundingClientRect().top)<2)));
   assert.ok(state.focus && state.width<=width && state.action<= (width===320?568:768));
   assert.ok(await page.$eval('#posnic_about_dialog button.close',el=>el.offsetHeight>=44 && !!el.querySelector('svg')));
   await page.focus('#posnic_about_copy');
   await page.keyboard.press('Enter');
   await page.waitForFunction(()=>document.getElementById('posnic_about_copy_status').textContent.length>0);
   assert.ok(await page.evaluate(()=>window.aboutSample?.includes(document.getElementById('posnic_about_page').textContent)));
   assert.match(await page.$eval('#posnic_about_copy_status',el=>el.textContent),width===320?/manually/i:/copied/i);
   assert.ok(await page.$eval('#posnic_about_copy',el=>{
      const box=el.getBoundingClientRect();
      return box.bottom<=innerHeight && el.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2));
   }));
   if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/copy-'+width+'.png'});
   await page.keyboard.press('Escape');
   await page.waitForSelector(dialog,{hidden:true,timeout:4500});
   await new Promise(r=>setTimeout(r,300));
   assert.ok(await page.evaluate(()=>document.activeElement.matches('.posnic-about-link')));
   console.log('STATE keyboard return and simulated clipboard feedback passed');
 }
};
