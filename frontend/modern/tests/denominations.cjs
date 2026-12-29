const assert=require('node:assert/strict');

module.exports=async function count(page,db){
    const branch=await db.collection('branches').findOne();
    const values=[0.1,0.2,0.5,1,2,5,10,20,50,100,200,500];
    const own={branch_id:String(branch._id),license:branch.license};
    const press=key=>page.keyboard.press(key);
    const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:8000});
    const tab=async selector=>{
        for(let i=0;i<32;i++){
            if(await page.evaluate(s=>document.activeElement.matches(s),selector))return;
            await press('Tab');
        }
        throw Error('Missing keyboard destination '+selector);
    };
    await page.setViewport({width:1024,height:768});
    await press('F2');await page.keyboard.type('Cro',{delay:35});await press('Enter');
    await wait('#kb-save:enabled');
    await press('F9');
    const focused=()=>page.evaluate(()=>document.activeElement.id);
    assert.equal(await focused(),'cash-given');
    await press('1');await press('Enter');
    assert.equal(await focused(),'cash-given');
    assert.equal(await page.$eval('#confirm',e=>e.disabled),true);
    await press('0');await press('0');
    assert.match(await page.$eval('#change-result',e=>e.textContent),/60/);
    await page.keyboard.down('Enter');await page.keyboard.down('Enter');await page.keyboard.up('Enter');
    assert.equal(await focused(),'confirm');
    assert.equal(await page.$eval('#confirm',e=>e.disabled),false);
    assert.equal(await db.collection('sales').countDocuments(),0);
    await press('Escape');
    await page.waitForFunction(()=>document.activeElement.id==='product-query');
    await press('F9');
    await module.exports.checkKeys(page,'#cash-given','#cash-count');
    await wait('#cash-count input');
    assert.deepEqual(await page.$$eval('#cash-count input',inputs=>inputs.map(i=>Number(i.dataset.minor)/100)),
        [500,200,100,50,20,10,5,2,1]);
    assert.equal(await db.collection('denomination').countDocuments(),0);
    await press('Escape');
    await page.waitForFunction(()=>document.activeElement.id==='product-query');
    await db.collection('denomination').insertMany([
        ...values.map(denom_value=>({...own,denom_value})),
        {...own,branch_id:'other',denom_value:999},
        {...own,license:branch._id,denom_value:777}
    ]);
    await press('F9');await tab('#cash-count summary');
    let requests=0;
    await page.setRequestInterception(true);
    page.on('request',request=>{
        if(!request.url().includes('getDenomAll'))return request.continue();
        requests++;
        if(requests===1)return request.respond({status:503,contentType:'application/json',body:'{}'});
        setTimeout(()=>request.continue(),700);
    });
    await press('Enter');
    await wait('#cash-count button');
    await tab('#cash-count button');
    await press('Enter');
    await page.waitForFunction(()=>document.activeElement.matches('#cash-count input'),{timeout:5000});
    assert.equal(requests,2);
    assert.deepEqual(await page.$$eval('#cash-count input',inputs=>inputs.map(i=>Number(i.dataset.minor)/100)),values.reverse());
    // Reopen after manually replacing a count. A fast Tab must not skip to Cancel.
    await press('1');
    await page.keyboard.down('Shift');
    await press('Tab');await press('Tab');
    await page.keyboard.up('Shift');
    assert.equal(await page.evaluate(()=>document.activeElement.id),'cash-given');
    await press('4');await press('0');
    await tab('#cash-count summary');await press('Enter');await press('Tab');
    await page.waitForFunction(()=>document.activeElement.matches('#cash-count input'),{timeout:5000});
    assert.equal(requests,3);
    await press('1');
    assert.equal(await page.$eval('#cash-given',e=>e.value),'500.00');
    assert.match(await page.$eval('#change-result',e=>e.textContent),/460/);
    if(process.env.BOARD)await page.screenshot({path:require('node:path').join(process.env.BOARD,'count-fixed.png')});
    await press('x');
    assert.equal(await page.$eval('#confirm',e=>e.disabled),true);
    assert.match(await page.$eval('#change-result',e=>e.textContent),/500.*valid quantity/);
    await press('Tab');await press('2');await press('x');await press('Enter');
    assert.deepEqual(await page.evaluate(()=>{
        const input=document.activeElement;
        return [input.dataset.minor,input.selectionStart,input.selectionEnd,input.getAttribute('aria-describedby')];
    }),['50000',0,2,'change-result']);
    await press('3');
    assert.match(await page.$eval('#change-result',e=>e.textContent),/200.*valid quantity/);
    await press('Enter');
    assert.equal(await page.evaluate(()=>document.activeElement.dataset.minor),'20000');
    await press('2');
    assert.equal(await page.$eval('#cash-given',e=>e.value),'1900.00');
    assert.match(await page.$eval('#change-result',e=>e.textContent),/1,860/);
    assert.equal(await page.$eval('#cash-count input',e=>e.hasAttribute('aria-describedby')),false);
    const size=page.viewport();
    try{
        for(const [width,height] of [[1366,768],[1024,768],[960,601],[960,600],[960,480],[800,480],[760,480],[390,740]]){
            await page.setViewport({width,height});
            await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
            const targets=await page.evaluate(()=>{
                const dialog=document.querySelector('#cash');
                const controls=['dl dd:last-child','#cash-given','#change-result','#confirm','#cancel',
                    ...Array.from(dialog.querySelectorAll('#cash-count label'),(_,i)=>'#cash-count label:nth-of-type('+(i+1)+') input')];
                const clipped=controls.filter(selector=>{
                    const el=dialog.querySelector(selector),r=el.getBoundingClientRect();
                    return r.left<0 || r.right>innerWidth || r.top<0 || r.bottom>innerHeight || !el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
                });
                return {clipped,overflow:dialog.scrollWidth-dialog.clientWidth,scroll:dialog.scrollHeight-dialog.clientHeight};
            });
            console.log('STATE counted',width,height,JSON.stringify(targets));
            if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/count-'+width+'-'+height+'.png'});
            assert.deepEqual(targets.clipped,[],width+'x'+height);
            assert.ok(targets.overflow<=1 && targets.scroll<=1,JSON.stringify(targets));
        }
    }finally{await page.setViewport(size);}
    let payments=0;
    page.on('request',request=>{
        if(request.method()==='POST' && new URL(request.url()).pathname==='/sales')payments++;
    });
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    assert.equal(await page.$eval('#confirm',e=>e.disabled),false);
    assert.equal(payments,0);
    assert.equal(await page.evaluate(()=>document.activeElement.id),'confirm');
    assert.equal(await db.collection('sales').countDocuments(),0);
    await press('Enter');
    await page.waitForFunction(()=>document.activeElement.id==='product-query'&&!document.querySelector('.lines').childElementCount);
    assert.equal(await db.collection('sales').countDocuments(),1);
    assert.equal(payments,1);
    assert.equal(Number((await db.collection('sales').findOne()).multi_payment.Cash),40);
    console.log('12 denominations, scope, retry, delayed focus, invalid count and committed cash passed');
};

module.exports.checkKeys=async(page,given,group)=>{
    const press=key=>page.keyboard.press(key);
    const count=group+' input';
    const active=()=>page.evaluate(()=>document.activeElement.dataset.minor);
    await page.focus(given);
    await press('ArrowDown');
    await page.waitForSelector(count+':focus',{visible:true,timeout:12000});
    const [first,second]=await page.$$eval(count,nodes=>nodes.map(n=>n.dataset.minor));
    assert.equal(await active(),first);
    const rtl=await page.$eval(group,el=>getComputedStyle(el).direction==='rtl');
    await press(rtl?'ArrowLeft':'ArrowRight');
    assert.equal(await active(),second);
    await press(rtl?'ArrowRight':'ArrowLeft');
    assert.equal(await active(),first);
    await press('ArrowDown');
    assert.notEqual(await active(),first);
    await press('ArrowUp');
    assert.equal(await active(),first);
    await page.keyboard.down('NumpadAdd');
    await page.keyboard.down('NumpadAdd');
    await page.keyboard.up('NumpadAdd');
    assert.equal(await page.$eval(count,n=>n.value),'1');
    await press('+');
    assert.equal(await page.$eval(count,n=>n.value),'2');
    await press('NumpadSubtract');
    assert.equal(await page.$eval(count,n=>n.value),'1');
    await press('-');await press('-');
    assert.equal(await page.$eval(count,n=>n.value),'0');
    await page.keyboard.type('12');
    await press('ArrowLeft');
    assert.equal(await active(),first);
    assert.equal(await page.$eval(count,n=>n.selectionStart),1);
    await press(rtl?'Home':'End');
    await press(rtl?'ArrowLeft':'ArrowRight');
    assert.equal(await active(),second);
    await press(rtl?'ArrowRight':'ArrowLeft');
    await press('0');
    await press('ArrowUp');
    assert.ok(await page.$(given+':focus'));
    console.log('One key to count, visual arrows, +/- and numpad, no repeated increment, return to cash');
};

// An untouched count must never promote the prefilled amount to a payment.
module.exports.checkEmpty = async (page, given, group, confirm) => {
    const amount = await page.$eval(given, el=>el.value);
    await page.focus(given);
    await page.keyboard.press('ArrowDown');
    await page.waitForSelector(group+' input:focus',{timeout:8000});
    await page.keyboard.press('Enter');
    const state = await page.evaluate((group,confirm)=>({
        blocked: document.querySelector(confirm).disabled,
        inCount: document.activeElement.matches(group+' input'),
    }),group,confirm);
    console.log('STATE empty denomination review',group,state);
    assert.deepEqual(state,{blocked:true,inCount:true});
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Tab');
    await page.waitForSelector(group+' summary:focus',{timeout:2000});
    await page.keyboard.press('Enter');
    await page.waitForSelector(confirm+':enabled',{timeout:2000});
    assert.equal(await page.$eval(given,el=>el.value),amount);
    await page.focus(given);
};

// Exercise the saved action in the dialog that owns the count, without
// submitting payment or falling through to the main checkout behind it.
module.exports.checkReturnKey=async(page,group,given)=>{
    const press=key=>page.keyboard.press(key);
    const ctrl=async key=>{
        await page.keyboard.down('Control');
        try{await press(key);}finally{await page.keyboard.up('Control');}
    };
    const field=group+' input:focus';
    assert.ok(await page.$(field));
    assert.equal(await page.$eval(field,el=>el.getAttribute('aria-keyshortcuts')),'Control+F8');
    const amount=await page.$eval(given,el=>el.value);
    const counts=()=>page.$$eval(group+' input',els=>els.map(el=>el.value));
    const before=await counts();
    await ctrl('ArrowUp');
    assert.ok(await page.$(field));
    await press('F1');
    assert.ok(await page.$eval(field,el=>{
        const label=el.closest('label').getBoundingClientRect();
        const dialog=el.closest('dialog[open]');
        const box=dialog.getBoundingClientRect();
        return [...dialog.querySelectorAll('.sale-keytip')].some(tip=>{
            const r=tip.getBoundingClientRect();
            return tip.textContent==='Ctrl+F8' && r.top>=box.top && r.bottom<=box.bottom &&
                r.left>=box.left && r.right<=box.right && (r.bottom<=label.top || r.top>=label.bottom);
        });
    }));
    if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/'+group.slice(1)+'-key.png'});
    await press('Escape');
    await ctrl('F8');
    assert.ok(await page.$(given+':focus'));
    assert.equal(await page.$eval(given,el=>el.value),amount);
    assert.deepEqual(await counts(),before);
    await press('ArrowDown');
    assert.ok(await page.$(field));
    console.log('STATE count key preserves entries',group);
};
