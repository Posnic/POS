const assert=require('node:assert/strict');
const {randomInt}=require('node:crypto');
const api=require('node:module').createRequire(require.resolve('../../../api/package.json'));

exports.seed=async db=>{
    assert.equal(db.databaseName,'new_sale_review');
    const users=db.collection('users');
    const staff=await users.findOne({username:'bakery'});
    const pin=String(randomInt(1000000,10000000));
    const card=require('node:crypto').randomBytes(8).toString('hex').toUpperCase();
    const rfid_hash=require('node:crypto').createHash('sha256').update(card).digest('hex');
    await users.updateOne({_id:staff._id},{$set:{'access.pos_manager_approval':['discount_apply']}});
    await users.insertOne({license:staff.license,branch_access:staff.branch_access,username:'Test approver',rfid_hash,
        usertype:'manager',activate:true,access:{pos:{discount_apply:true}},manager_pin:await api('bcryptjs').hash(pin,10)});
    return {pin,card};
};

exports.exercise=async(page,db,{pin,card})=>{
    assert.equal(db.databaseName,'new_sale_review');
    const key=k=>page.keyboard.press(k);
    const chord=async(mod,k)=>{
        await page.keyboard.down(mod);
        try{await key(k);}finally{await page.keyboard.up(mod);}
    };
    const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:9000});
    const photo=async name=>{
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/'+name+'.png'});
    };
    const prompt='#discount-approval[open] input:focus';
    const details=()=>page.$eval('#discount-approval .approval-items',el=>el.innerText);
    const verifyDetails=async()=>{
        const text=await details();
        assert.ok(text.includes('Croissant') && text.includes('15%') && !text.includes('PIN'),text);
    };
    await wait('.keyboard-sale');
    await key('F2');
    await page.keyboard.sendCharacter('Croissant');
    await key('Enter');
    await wait('#kb-save:enabled');
    const item=process.argv.includes('--approval-item');
    if(item){
        await chord('Alt','9');
        await wait('#line-discount[open] input:focus');
        await page.keyboard.sendCharacter('15%');
        await wait('#line-discount [type=submit]:enabled');
        await key('Enter');
    }else{
        await chord('Alt','5');
        await wait('.discount input:focus');
        await page.keyboard.sendCharacter('15%');
    }
    await page.waitForFunction(()=>document.querySelector('#discount-policy').innerText.toLowerCase().includes('approval') &&
        document.querySelector('.total output').innerText.includes('34.00'),{timeout:9000});
    await photo('review');
    await chord('Shift','F9');
    await wait(prompt);
    assert.ok(await page.$eval('#discount-approval p',el=>el.innerText.includes('Croissant') && el.innerText.includes('34.00')));
    await photo('manager');
    await key('Escape');
    await page.waitForSelector('#discount-approval:not([open])');
    assert.equal(await db.collection('sales').countDocuments(),0);
    await page.setViewport({width:800,height:480,hasTouch:true});
    await page.select('.layout-choice','grid');
    await wait('#review:enabled');
    await page.tap('#review');
    await wait(prompt);
    await photo('touch');
    assert.ok(await page.$eval('#discount-approval',dialog=>{
        const bounds=dialog.getBoundingClientRect();
        return [...dialog.querySelectorAll('input,select,button,p > bdi')].every(control=>{
            const r=control.getBoundingClientRect();
            return r.top>=bounds.top && r.bottom<=bounds.bottom && r.left>=bounds.left && r.right<=bounds.right;
        });
    }),'tender amount, entry and both actions should fit the touch dialog');
    await key('Escape');
    await page.waitForSelector('#discount-approval:not([open])');
    await page.setViewport({width:1024,height:768,hasTouch:true});
    await page.select('.layout-choice','modern');
    await key('F9');
    await wait(prompt);
    if(!item){
        await page.setOfflineMode(true);
        try{
            await page.keyboard.sendCharacter(pin);
            await key('Enter');
            await page.waitForFunction(()=>document.querySelector('#discount-approval [role=alert]').textContent.includes('connection'),{timeout:8000});
            assert.equal(await page.$eval(prompt,el=>el.value.length),0);
            assert.equal(await db.collection('sales').countDocuments(),0);
            await verifyDetails();
            await photo('offline');
        }finally{await page.setOfflineMode(false);}
    }
    const users=db.collection('users');
    const approver={username:'Test approver'};
    await users.updateOne(approver,{$set:{'access.pos.discount_apply':false}});
    await page.keyboard.sendCharacter(pin);
    await key('Enter');
    await page.waitForFunction(()=>document.querySelector('#discount-approval [role=alert]').textContent.includes('declined'),{timeout:8000});
    assert.equal(await page.$eval(prompt,el=>el.value.length),0);
    assert.equal(await db.collection('sales').countDocuments(),0);
    await verifyDetails();
    await photo('declined');
    await users.updateOne(approver,{$set:{'access.pos.discount_apply':true}});
    if(item){
        await page.select('#discount-approval select','card');
        await wait(prompt);
        await verifyDetails();
        assert.match(await page.$eval('#discount-approval label span',el=>el.textContent),/card/i);
        await photo('card');
    }
    await page.keyboard.sendCharacter(item?card:pin);
    await key('Enter');
    await wait('#kb-review:focus');
    assert.equal(await page.$eval('#discount-approval input',el=>el.value.length),0);
    await photo('approved');
    if(!item){
        // A new basket must request a fresh approval even at the same rate.
        await key('F2');
        await page.keyboard.sendCharacter('Croissant');
        await key('Enter');
        await page.waitForFunction(()=>document.querySelector('#kb-save:enabled') &&
            document.querySelector('.total output').innerText.includes('68.00'),{timeout:9000});
        await chord('Shift','F9');
        await wait(prompt);
        await photo('changed');
        assert.equal(await db.collection('sales').countDocuments(),0);
        await page.keyboard.sendCharacter(pin);
        await key('Enter');
        await wait('#kb-review:focus');
    }
    assert.equal(await db.collection('sales').countDocuments(),0);
    await chord('Shift','F9');
    await page.waitForFunction(()=>!document.querySelector('.lines').childElementCount && document.activeElement.id==='product-query',{timeout:10000});
    const sales=await db.collection('sales').find().toArray();
    assert.equal(sales.length,1);
    assert.equal(Number(sales[0].sales_total),item?34:68);
    assert.equal(await db.collection('stocklogs').countDocuments(),1);
    assert.ok(!Object.hasOwn(sales[0],'approval_token'));
    assert.ok(await page.evaluate(()=>![localStorage,sessionStorage].some(store=>Object.values(store).some(v=>v.includes('approval_token')))));
    console.log('Manager prompt cancellation, approval and explicit payment passed');
};
