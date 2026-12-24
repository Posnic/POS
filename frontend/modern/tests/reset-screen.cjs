module.exports=async page=>{
 const assert=require('node:assert/strict');
 const origin=new URL(page.url()).origin;
 assert.match(origin,/^http:\/\/(localhost|127\.0\.0\.1):\d+$/);
 const blocked=[],errors=[],lookups=[];
 page.on('pageerror',err=>errors.push(err.message));
 await page.setRequestInterception(true);
 page.on('request',req=>{
   if(req.isInterceptResolutionHandled())return;
   const url=new URL(req.url());
   if(url.pathname.endsWith('/users/getUserKeyDetails')){
     lookups.push(url.searchParams.get('user_key')==='practice');
     return req.respond({contentType:'application/json',body:JSON.stringify({type:'success',data:''})});
   }
   if(req.method()!=='GET'||(!['data:','blob:'].includes(url.protocol)&&url.origin!==origin)){
     if(url.pathname.endsWith('/users/updateNewPassword'))blocked.push(req.method());
     return req.abort();
   }
   return req.continue();
 });
 await page.goto(origin+'/public/forgotpassword.html?forgotpassword_Id=practice&source=mail',{waitUntil:'networkidle2'});
 await page.waitForSelector('#forgotpassword_form',{visible:true,timeout:4000});
 await page.evaluate(()=>window.PosnicPro.commonDate());
 const first='#update_new_password',second='#retype_new_password';
 const snap=async name=>{
  if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/'+name+'.png'});
 };
 await page.waitForSelector('button[type=submit]:enabled',{timeout:6500});
 for(const width of [1366,320]){
  await page.setViewport({width,height:width===320?568:768});
  await page.focus(first);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth &&
    [...document.querySelectorAll('input[type=password]')].every(el=>el.labels.length===1 && el.offsetWidth>=80)));
  await snap('reset-'+width);
 }
 await page.keyboard.press('Tab');
 assert.ok(await page.$('#show-first:focus'));
 await page.keyboard.press('Space');
 assert.ok(await page.$(first+'[type=text]'));
 assert.ok(await page.$(second+'[type=password]'));
 await page.keyboard.press('Enter');
 assert.ok(await page.$(first+'[type=password]'));
 await page.keyboard.press('Tab');
 assert.ok(await page.$(second+':focus'));
 await page.click('#show-second');
 assert.ok(await page.$(second+'[type=text]'));
 await page.click('#show-second');
 await page.click('button[type=submit]');
 await page.waitForSelector('span.error-message',{visible:true,timeout:4000});
 assert.ok(await page.$(first+':focus'));
 await snap('reset-required');
 assert.deepEqual(lookups,[true]);
 assert.deepEqual(blocked,[]);
 assert.deepEqual(errors,[]);
 console.log('STATE labels and keyboard, independent reveal, required errors, no write');
 await page.goto(origin+'/public/forgotpassword.html',{waitUntil:'domcontentloaded'}).catch(e=>{if(!e.message.includes('ERR_ABORTED'))throw e;});
 await page.waitForFunction(()=>location.pathname.endsWith('/error-email.html'),{timeout:6000});
 console.log('STATE missing reset link returned to invalid link guidance');
};
