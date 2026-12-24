const assert=require('node:assert/strict');
module.exports=async page=>{
 const origin=new URL(page.url()).origin;
 assert.match(origin,/^http:\/\/(localhost|127\.0\.0\.1):\d+$/);
 const dialog='#posnic_feedback_dialog';
 await page.waitForFunction(()=>window.PosnicPro?.versionBadge && document.querySelector('.posnic-feedback-link')?.offsetHeight,{timeout:65000});
 await page.waitForSelector('.posnic-feedback-link',{visible:true,timeout:22000});
 await page.setRequestInterception(true);
 page.on('request',request=>{
  if(request.isInterceptResolutionHandled())return;
  const url=new URL(request.url());
  if(url.pathname.includes('help-feedback') || (url.origin!==origin && !['blob:','data:'].includes(url.protocol)))return request.abort();
  return request.continue();
 });
 const snap=async name=>{if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/'+name+'.png'});};
 await page.evaluate(()=>{
   const api=window.PosnicPro;
   const get=api.get.bind(api),request=api.request.bind(api);
   window.feedbackAttempts=0;
   api.get=(url,ok,fail)=>{
     if(url!=='base/help-feedback')return get(url,ok,fail);
     window.failContext=()=>fail({});
     window.finishContext=()=>ok({data:{name:'Test Manager',email:'test@example.invalid',branch:'Market Street',version:'1.10.0'}});
   };
   api.request=(params,...args)=>{
     if(params.url!=='base/help-feedback')return request(params,...args);
     window.feedbackAttempts++;
     window.finishFeedback=success=>success?args[0]({type:'success',data:{reference:'DEMO-101'}}):args[1]({responseJSON:{}});
   };
 });

 const open=async()=>{
   await page.focus('.posnic-feedback-link');
   await page.keyboard.press('Enter');
   await page.waitForSelector(dialog+'.show',{visible:true,timeout:9000});
   await new Promise(r=>setTimeout(r,450));
 };
 const measure=async name=>{
  const metrics=await page.$eval(dialog,d=>{
    const bounds=e=>[e.getBoundingClientRect().top,e.getBoundingClientRect().bottom].map(Math.round);
    const field=id=>d.querySelector('#posnic_feedback_'+id);
    return {width:d.scrollWidth,send:bounds(field('send')),comment:bounds(field('comment')),status:bounds(field('status')),focus:document.activeElement.id,body:d.querySelector('.modal-body').scrollHeight};
  });
  assert.ok(await page.$eval('#posnic_feedback_send',button=>{
    const rect=button.getBoundingClientRect();
    const hit=document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2);
    const bar=document.querySelector('#posnic_demo_bar');
    return button.contains(hit) && rect.bottom<=(bar?bar.getBoundingClientRect().top:innerHeight);
  }),name+' Send must be reachable');
  console.log('STATE',name,JSON.stringify(metrics));
  await snap(name);
  return metrics;
 };
 await page.setViewport({width:1366,height:768});
 await open();
 assert.ok(await page.$('#posnic_feedback_send:disabled'));
 await page.evaluate(()=>window.failContext());
 await page.click('#posnic_feedback_retry');
 assert.equal(await page.evaluate(()=>window.feedbackAttempts),0);
 await page.evaluate(()=>window.finishContext());
 assert.ok(await page.$('#posnic_feedback_comment:focus'));
 await measure('wide');
 await page.setViewport({width:320,height:568});
 await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
 const narrow=await measure('narrow');
 assert.ok(narrow.comment[1]<narrow.send[0] && narrow.send[1]<=568 && narrow.width===320);
 assert.ok(narrow.send[1]-narrow.send[0]>=44);
 await page.type('#posnic_feedback_comment','The label preview is missing.');
 await page.click('#posnic_feedback_send');
 await page.evaluate(()=>window.finishFeedback(false));
 const failed=await measure('failed');
 assert.ok(failed.status[1]<=failed.send[0] && failed.status[0]>=0);
 assert.equal(await page.$eval('#posnic_feedback_comment',el=>el.value),'The label preview is missing.');
 await page.keyboard.press('Escape');
 await page.waitForSelector(dialog,{hidden:true});
 await new Promise(r=>setTimeout(r,350));
 assert.ok(await page.$('.posnic-feedback-link:focus'));
 await open();
 assert.equal(await page.$eval('#posnic_feedback_comment',el=>el.value),'The label preview is missing.');
 await page.focus('#posnic_feedback_send');
 await page.keyboard.press('Enter');
 assert.ok(await page.$('#posnic_feedback_send:disabled'));
 assert.equal(await page.evaluate(()=>window.feedbackAttempts),2);
 await page.evaluate(()=>window.finishFeedback(true));
 assert.match(await page.$eval('#posnic_feedback_status',el=>el.textContent),/DEMO-101/);
 assert.equal(await page.$eval('#posnic_feedback_comment',el=>el.value),'');
 const result=await measure('receipt');
 assert.ok(result.status[1]<=result.send[0]);
 console.log('STATE simulated retry, keyboard return and acknowledgement passed');
};
