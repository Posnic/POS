const assert=require('node:assert/strict');
module.exports=async function exercise(page,names){
 const press=key=>page.keyboard.press(key);
 const counts=()=>page.$$eval('.lines [role=spinbutton]',els=>els.map(e=>Number(e.getAttribute('aria-valuenow'))));
 const current=()=>page.$eval('.lines [data-current]',el=>[...el.parentNode.children].indexOf(el));
 for(const [i,name] of names.entries()){
    await press('F2');await page.keyboard.sendCharacter(name);await press('Enter');
    await page.waitForFunction(n=>document.querySelector('.lines').childElementCount===n&& !document.querySelector('#kb-save').disabled,{timeout:10000},i+1);
 }
 const last=()=>page.$$eval('.kb-last bdi',els=>els.map(e=>e.textContent));
 assert.deepEqual(await counts(),[1,1]);
 assert.deepEqual(await last(),[names[1],'0 → 1']);
 // Digits on the scanner stay in search, even with a selected basket line.
 await press('F2');
 await page.keyboard.type('8123000001199');
 assert.equal(await page.$eval('#product-query',el=>el.value),'8123000001199');
 assert.equal(await page.$('#ask-quantity[open]'),null);
 assert.deepEqual(await counts(),[1,1]);
 await press('Escape');
 assert.equal(await page.$eval('#product-query',el=>el.value),'');
 await press('ArrowUp');assert.equal(await current(),0);
 await press('ArrowDown');assert.equal(await current(),1);
 await press('ArrowUp');await press('ArrowRight');
 assert.deepEqual(await counts(),[2,1]);
 assert.deepEqual(await last(),[names[0],'1 → 2']);
 await press('ArrowLeft');assert.deepEqual(await counts(),[1,1]);
 assert.deepEqual(await last(),[names[0],'2 → 1']);
 await press('NumpadAdd');assert.deepEqual(await counts(),[2,1]);
 await press('NumpadSubtract');assert.deepEqual(await counts(),[1,1]);
 // A keyboard may use native digits even when the outlet uses Latin ones.
 await press('Enter');
 await page.waitForSelector('#ask-quantity[open]');
 await page.keyboard.sendCharacter('௧௨');
 await press('NumpadAdd');
 assert.equal(await page.$eval('#quantity-value',el=>el.value),'13');
 await press('Escape');
 await page.waitForFunction(()=>document.activeElement.matches('.lines [role=spinbutton]'),{timeout:3000});
 assert.deepEqual(await counts(),[1,1]);
 await press('1');await press('2');await page.waitForSelector('#ask-quantity[open]');
 const draft=()=>page.$eval('#quantity-value',el=>el.value);
 assert.equal(await draft(),'12');
 await press('NumpadAdd');assert.equal(await draft(),'13');
 await page.click('#quantity-less');assert.equal(await draft(),'12');
 await page.click('#quantity-more');assert.equal(await draft(),'13');
 await press('NumpadSubtract');assert.equal(await draft(),'12');
 assert.deepEqual(await counts(),[1,1]);
 assert.equal(await page.evaluate(()=>document.activeElement.id),'quantity-value');
 if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/quantity.png'});
 assert.equal(await page.$eval('#quantity-value',e=>e.value),'12');
 await page.setRequestInterception(true);
 // Hold the recalculation until after the early shortcut, independent of machine speed.
 let writes=0,release;
 const pending=new Promise(resolve=>{release=resolve;});
 page.on('request',req=>{
   const path=new URL(req.url()).pathname;
   if(req.method()==='POST' && path==='/sales'){writes++;return req.abort();}
   if(req.method()==='POST' && path==='/sales/keyboard-preview')return pending.then(()=>req.continue());
   return req.continue();
 });
 // Check before the browser delivers the queued dialog close event. A fast
 // payment key must never get the previous quantity during this interval.
 const immediate=await page.evaluate(async()=>{
    document.querySelector('#ask-quantity form').requestSubmit();
    await Promise.resolve();
    return [document.querySelector('.lines [role=spinbutton]').getAttribute('aria-valuenow'),
        document.querySelector('#review').disabled];
 });
 assert.deepEqual(immediate,['12',true]);
 await page.waitForFunction(()=>document.activeElement.id==='product-query',{timeout:4000});
 assert.deepEqual(await counts(),[12,1]);
 assert.deepEqual(await last(),[names[0],'1 → 12']);
 console.log('Up Down, arrows, numpad and direct replacement passed');
 await page.keyboard.down('Shift');await press('F9');await page.keyboard.up('Shift');
 assert.match(await page.$eval('.kb-line-help',e=>e.innerText),/Try again.*Shift\+F9/);
 console.log('Early shortcut acknowledged');
 release();
 await page.waitForSelector('#kb-save:enabled',{timeout:5000});
 assert.equal(writes,0);
 assert.match(await page.$eval('.kb-line-help',e=>e.innerText),/Select line/);
 assert.equal(await page.$('dialog[open]'),null);
 console.log('settled total',await page.$eval('.total',e=>e.innerText));
 await page.click('.lines>div:nth-child(2) [role=spinbutton]');
 await page.waitForSelector('#ask-quantity[open]');
 await page.click('#quantity-less');
 assert.equal(await draft(),'1');
 assert.equal(await page.evaluate(()=>document.activeElement.id),'quantity-value');
 await page.keyboard.sendCharacter('0');
 await press('Enter');
 await page.waitForSelector('#quantity-value[aria-invalid=true]',{timeout:3000});
 await page.keyboard.sendCharacter('2');
 assert.equal(await draft(),'2');
 await press('Escape');
 assert.deepEqual(await counts(),[12,1]);
 console.log('Mouse and cancel passed');
 await press('F2');await page.keyboard.sendCharacter('zzzzzz');
 await page.waitForSelector('#product-feedback[data-state="empty"] p');
 for(const key of ['F9','F7']){
    await press(key);
    assert.equal(await page.$('dialog[open]'),null);
    assert.equal(await page.$eval('#kb-review',el=>el.disabled),true);
    assert.equal(await page.$eval('#kb-save',el=>el.disabled),true);
    assert.match(await page.$eval('.kb-line-help',e=>e.innerText),/Clear search/);
 }
 await page.keyboard.down('Shift');await press('F9');await page.keyboard.up('Shift');
 assert.equal(await page.$('dialog[open]'),null);
 await press('Escape');
 assert.equal(await page.$eval('#product-query',e=>e.value),'');
 await page.waitForSelector('#kb-save:enabled',{timeout:3000});
 await page.keyboard.sendCharacter('zzzzzz');
 await page.waitForSelector('#reset-products',{visible:true});
 await page.click('#reset-products');
 await page.waitForSelector('#kb-review:enabled');
 assert.equal(await page.$eval('#kb-save',e=>e.disabled),false);
 assert.deepEqual(await counts(),[12,1]);
 await press('F9');await page.waitForSelector('#cash[open]',{timeout:3000});
 await press('Escape');
 assert.equal(writes,0);
 await page.waitForSelector('#cash:not([open])');
 await page.click('.lines>div:nth-child(2)>button:first-of-type');
 assert.deepEqual(await counts(),[12]);
 assert.deepEqual(await last(),[names[1],'1 → 0']);
 console.log('Unresolved search blocked. Escape, All items, F9 review and cancel passed.');
};
