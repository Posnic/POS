const assert=require('node:assert/strict');

module.exports=async(page,db,snap,desktop=false)=>{
    assert.equal(await db.collection('branches').countDocuments({branch_name:'Test Bakery'}),1);
    const counts=()=>Promise.all(['customers','sales','stocklogs'].map(name=>db.collection(name).countDocuments()));
    const initial=await counts();
    await page.setViewport({width:1366,height:768});
    await page.waitForFunction(()=>window.PosnicPro?.userACL?.sales?.write && window.hasher?.getHash()==='dashboard',{timeout:60000});
    await page.evaluate(()=>hasher.setHash('sales/new'));
    const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:45000});
    const customer='#sales_new_customer_name';
    const panel='#infobar-settings-sidebar-customer';
    const name=panel+'.sidebarshow #customer_name';
    await wait(customer);
    await page.waitForFunction(()=>window.PosnicPro?.userACL?.sales?.write && document.querySelector('.wsk-cp-stock'),{timeout:30000});
    // On a new branch the first sale initializes its default walk-in.
    // Account for that one specific record before opening the editor.
    const before=await counts();
    if(!desktop || before[0]!==initial[0]){
        assert.ok(initial[0]===0 || initial[0]===1);
        assert.equal(before[0],1);
        const branch=await db.collection('branches').findOne({branch_name:'Test Bakery'});
        assert.equal(await db.collection('customers').countDocuments({
            _id:branch.default_customer,branch_id:branch._id,name:'Walk-in Customer',phone:''
        }),1);
        console.log('Confirmed initial branch default walk-in before opening the editor');
    }
    assert.deepEqual(before.slice(1),initial.slice(1));
    const canCreate=await page.evaluate(()=>!!PosnicPro.userACL.customer?.write);
    if(!desktop)assert.equal(canCreate,!process.argv.includes('--no-customers'));
    if(!canCreate){
        assert.equal(await page.$eval('#sale_new_customer',el=>el.hidden),true);
        await page.click('#sales_customer_btn');
        assert.equal(await page.$eval('#sale_full_customer',el=>el.hidden),true);
        assert.equal(await page.$(name),null);
        await snap('confirm-up');
        assert.deepEqual(await counts(),before);
        console.log('No customer write permission, creation hidden on New Sale and in customer details');
        return;
    }
    await wait('#sale_new_customer');
    const press=key=>page.keyboard.press(key);
    const tile=await page.evaluateHandle(()=>[...document.querySelectorAll('.wsk-cp')].find(el=>el.offsetWidth && /Croissant|QA 3451 Bread 1/.test(el.innerText)));
    await tile.asElement().click();
    const line='#sales_new_items_tbody tr[id^="touch_row_"]';
    await wait(line);
    const cart=()=>page.evaluate(sel=>[document.querySelectorAll(sel).length,document.querySelector('#grand_total').value],line);
    const original=await cart();
    assert.equal(original[0],1);
    assert.ok(Number(original[1])>0);
    // Reproduce Escape while the previous results are still visible and
    // the next search is waiting on the 120 ms autocomplete debounce.
    await page.click(customer);
    await page.keyboard.down('Control');
    await press('a');
    await page.keyboard.up('Control');
    await page.keyboard.type('QA Will');
    await wait('#sales_customer_results .autocomplete-suggestion');
    await page.keyboard.sendCharacter('ow');
    await press('Escape');
    await new Promise(resolve=>setTimeout(resolve,300));
    const state=await page.evaluate(()=>({
        name:document.querySelector('#sales_new_customer_name').value,
        id:document.querySelector('#sales_new_customer_id').value,
        draft:PosnicPro.local.get('customerName'),
        hidden:document.querySelector('#sales_customer_search').hidden,
        focus:document.activeElement.id
    }));
    console.log('Escape during customer search',JSON.stringify(state));
    await snap('review');
    assert.deepEqual(state,{name:'QA Willow',id:'',draft:'QA Willow',hidden:true,focus:'sales_new_customer_name'});
    await press('ArrowDown');
    await wait('#sales_customer_results .autocomplete-suggestion');
    await press('Escape');
    assert.equal(await page.$eval(customer,el=>el.value),'QA Willow');
    assert.deepEqual(await cart(),original);
    for(const [text,expected,shot] of [['QA Willow','QA Willow','confirm-down'],['Walk-In-Customer','','confirm-up']]){
        await page.click(customer);
        await page.keyboard.down('Control');
        await press('a');
        await page.keyboard.up('Control');
        assert.equal(await page.evaluate(()=>document.activeElement.id),'sales_new_customer_name');
        await page.keyboard.type(text,{delay:80});
        assert.equal(await page.$eval(customer,el=>el.value),text);
        await page.click('#sale_new_customer');
        await wait(name);
        assert.equal(await page.evaluate(()=>location.hash),'#/sales/customers/new');
        assert.equal(await page.$eval(name,el=>el.value),expected);
        await page.waitForFunction(sel=>{
            const el=document.querySelector(sel),r=el.getBoundingClientRect();
            return el===document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
        },{timeout:5000},name);
        await snap(shot);
        if(expected)await page.click(panel+' .infobar-settings-close');
        else await press('Escape');
        await page.waitForFunction(()=>location.hash==='#/sales/new',{timeout:5000});
        await page.waitForSelector(panel+'.sidebarshow',{hidden:true,timeout:5000});
        await new Promise(resolve=>setTimeout(resolve,600));
        console.log('After closing customer editor',await cart(),await page.$eval(customer,el=>el.value));
        await snap(shot==='confirm-down'?'quote-up':'quote-down');
        assert.deepEqual(await cart(),original);
        assert.equal(await page.evaluate(()=>document.activeElement.id),'sales_new_item_name');
        assert.equal(await page.$eval(customer,el=>el.value),text);
    }
    assert.deepEqual(await counts(),before);
    console.log('New Customer button excludes the walk-in label, keeps a typed name and cancels without a write');
};
