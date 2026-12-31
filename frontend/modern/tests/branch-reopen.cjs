// Run sandbox.cjs --checkout --upi --branch-reopen against the isolated shop.
const assert=require('node:assert/strict');

exports.seed=async function(db){
    const branches=db.collection('branches');
    const bakery=await branches.findOne({branch_name:'Test Bakery'});
    const {_id,license}=bakery;
    if(process.argv.includes('--outstanding-customers')){
        bakery.currency_code='INR';
        await branches.updateOne({_id},{$set:{currency_code:'INR'}});
    }
    const west=(await branches.insertOne({...bakery,_id:undefined,branch_name:'West Market',sales_prefix:'W',...(process.argv.includes('--outstanding-customers')?{}:{currency:'€',currency_code:'EUR',country:'DE'})})).insertedId;
    await db.collection('users').updateOne({username:'bakery'},{$push:{branch_access:{branch_id:west,branch_name:'West Market'}}});
    if(process.argv.includes('--outstanding-scale')){
        const access=[];
        for(let n=1;n<=10;n++){
            const branch_name='North Arcade '+String(n).padStart(2,'0');
            const branch_id=(await branches.insertOne({...bakery,_id:undefined,branch_name,sales_prefix:'N'+n})).insertedId;
            access.push({branch_id,branch_name});
        }
        await db.collection('users').updateOne({username:'bakery'},{$push:{branch_access:{$each:access}}});
    }
    const source=await db.collection('items').findOne({name:'Croissant'});
    await db.collection('items').insertOne({...source,_id:undefined,name:'Dark chocolate',item_name:'Dark chocolate',itemid:'DCH',branch_id:west,branch_access:[{branch_id:west}]});
    for(const payment_field of ['Cash','Card','UPI'])await db.collection('payment_method').insertOne({license,branch_id:west,payment_field,enabled:true});
    return {_id,west};
};

exports.selectBakery=async function(page){
    await page.waitForSelector('.multi_branch_selection span',{visible:true});
    const buttons=await page.$$('.multi_branch_selection span');
    const choice=await Promise.all(buttons.map(b=>b.evaluate(el=>el.textContent.includes('Test Bakery'))));
    assert.ok(choice.includes(true));
    await buttons[choice.indexOf(true)].click();
};

exports.exercise=async function(page,fixture,open,response,{_id,west}){
    const {db}=fixture;
    const browser=page.browser();
    const press=k=>page.keyboard.press(k);
    const counts=async()=>Promise.all(['sales','stocklogs'].map(name=>fixture.db.collection(name).countDocuments()));
    const pending=()=>page.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('posnic.order-journal.v1:')).map(k=>JSON.parse(localStorage.getItem(k))).filter(x=>x.state==='pending'));
    page.on('dialog',d=>d.type()==='beforeunload'?d.accept():d.dismiss());
    await press('F2');await page.keyboard.type('Cro');await press('Enter');
    await page.waitForSelector('#kb-save:enabled');
    await press('F9');await page.waitForSelector('#cash-given',{visible:true});
    await press('Enter');
    assert.equal(await page.evaluate(()=>document.activeElement.id),'confirm');
    await page.setOfflineMode(true);
    await press('Enter');
    await page.waitForSelector('#cash[data-retrying]',{timeout:24000});
    const stored=await pending();
    console.log('Offline',stored.length,await counts());
    assert.equal(stored.length,1);assert.deepEqual(await counts(),[0,0]);
    if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/offline.png'});
    await page.setOfflineMode(false);

    const classic=await browser.newPage();
    classic.on('dialog',d=>d.type()==='beforeunload'?d.accept():d.dismiss());
    await classic.goto(fixture.origin+'/public/dashboard.html#/dashboard');
    await classic.waitForFunction(()=>window.PosnicPro?.settings?.listBranchName,{timeout:30000});
    async function change(id){
        await classic.bringToFront();
        await classic.waitForFunction(()=>document.visibilityState==='visible' && window.PosnicPro?.settings?.listBranchName);
        console.log('STATE switching outlet',String(id)===String(west)?'west':'original');
        const answer=classic.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/users/changeBranch'),{timeout:15000});
        await classic.evaluate(branch=>location.hash='#/branches/'+branch+'/change',String(id));
        const changed=await answer;
        assert.equal(changed.status(),200);
        const result=await changed.json();
        assert.equal(result.type,'success');
        assert.equal(String(result.data.branch_id),String(id));
        // The open till, not just the dashboard that changed branches, must
        // see the new scope before we try the original payment again.
        assert.equal(await classic.evaluate(()=>window.PosnicPro.local.get('branch_id_set')),String(id));
        await page.bringToFront();
        await page.waitForFunction(branch=>localStorage.getItem('branch_id_set')===branch,
            {timeout:10000,polling:100},String(id));
        console.log('STATE branch confirmed in both tabs');
    }
    await change(west);
    await press('Enter');
    await page.waitForFunction(()=>document.querySelector('#confirm:enabled'),{timeout:6000});
    assert.deepEqual(await counts(),[0,0]);
    assert.deepEqual(await pending(),stored);
    const [switched]=await Promise.all([response(),open()]);
    assert.equal(switched.status(),200);const other=await switched.json();
    console.log('West',other.branch===String(west),other.currency,other.catalog.map(i=>i.name));
    assert.equal(other.currency,'EUR');
    assert.equal(other.branch,String(west));
    assert.deepEqual(other.catalog.map(i=>i.name),['Dark chocolate']);
    await page.waitForSelector('.keyboard-sale',{timeout:15000});
    assert.equal(await page.$('.sale-recovery'),null);
    await press('F2');await page.keyboard.type('Dark');await press('Enter');
    await page.waitForSelector('#kb-save:enabled');
    await press('F9');await page.waitForSelector('#cash-given',{visible:true});
    await page.click('#split-toggle');
    assert.equal(await page.$$eval('#split-panel input',els=>els.length),1);
    if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/west.png'});
    await press('Escape');
    await change(_id);
    await open();
    await page.waitForSelector('.sale-recovery',{timeout:10000});
    console.log('Back to pending entry in original branch');
    await press('Enter');
    await page.waitForSelector('#desktop-order-recovery[open] section button',{visible:true,timeout:60000});
    assert.equal(await page.evaluate(()=>document.activeElement.id),'desktop-recovery-title');
    await press('Tab');
    assert.ok(await page.evaluate(()=>document.activeElement.matches('#desktop-order-recovery[open] section button')));
    // Wait for actual cross-tab delivery, without a timer or refocusing the dialog.
    await page.evaluate(()=>{
        window.receivedPreference=false;
        window.addEventListener('storage',event=>{
            if(event.key==='test-preference')window.receivedPreference=true;
        });
    });
    await classic.evaluate(()=>localStorage.setItem('test-preference','changed'));
    await page.waitForFunction(()=>window.receivedPreference,{timeout:10000});
    assert.ok(await page.evaluate(()=>document.activeElement.matches('#desktop-order-recovery[open] section button')));
    await classic.close();
    const request=page.waitForRequest(r=>new URL(r.url()).pathname==='/sales' && r.method()==='POST',{timeout:10000});
    await press('Enter');
    assert.deepEqual(JSON.parse((await request).postData()),stored[0].payload);
    await page.waitForFunction(()=>document.querySelector('#desktop-pending-orders').hidden,{timeout:12000});
    assert.equal((await pending()).length,0);
    assert.deepEqual(await counts(),[1,1]);
    console.log('Retry after offline reopening, exact payload and one saved sale and stock log');
    assert.equal(await db.collection('sales').countDocuments({branch_id:_id}),1);
};
