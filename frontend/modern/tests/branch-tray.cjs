'use strict';
const assert = require('node:assert/strict');
const account = { username:'bakery' };
exports.seed = async db => {
    const branch = await db.collection('branches').findOne({});
    const id = new branch._id.constructor();
    const name = 'East & West <Station> - Central market';
    await db.collection('branches').insertOne({...branch,_id:id,branch_name:name});
    const { _id, ...product } = await db.collection('items').findOne({name:'Croissant'});
    await db.collection('items').insertOne({...product,branch_id:id,branch_access:[{branch_id:id}],
        selling_price:75,price:75,quantity:3,available_quantity:3});
    await db.collection('users').updateOne(account,{$set:{usertype:'cashier'},
        $push:{branch_access:{branch_id:id,branch_name:name}}});
};

exports.choose = async ({page,desktop,capture}) => {
    page.categoryReads = [];
    page.on('request', request => {
        const url = new URL(request.url());
        if (url.pathname === '/categories') page.categoryReads.push(url.searchParams.get('limit'));
    });
    const viewport = page.viewport();
    if (!desktop) await page.setViewport({...viewport,width:360,height:740});
    await page.waitForSelector('.multi_branch_selection button',{visible:true});
    const buttons = await page.$$('.multi_branch_selection button');
    const names = await Promise.all(buttons.map(b=>b.evaluate(el=>el.textContent)));
    assert.deepEqual(names,['Test Bakery','East & West <Station> - Central market']);
    await buttons[0].focus();
    await page.keyboard.press('Tab');
    assert.ok(await buttons[1].evaluate(el=>el===document.activeElement && el.scrollWidth<=el.clientWidth &&
        el.getBoundingClientRect().right<=innerWidth && el.offsetHeight>=44 && parseFloat(getComputedStyle(el).outlineWidth)>=2));
    await capture('choose');
    await page.keyboard.down('Shift');
    await page.keyboard.press('Tab');
    await page.keyboard.up('Shift');
    assert.ok(await buttons[0].evaluate(el=>el===document.activeElement));
    let repeated = 0;
    const track = request => {
        if (new URL(request.url()).pathname==='/users/verify') repeated++;
    };
    page.on('request',track);
    await page.keyboard.press('Enter');
    await page.waitForFunction(()=>location.pathname.endsWith('dashboard.html'));
    page.off('request',track);
    assert.equal(repeated,0,'Enter on an outlet must not resubmit credentials');
    if (!desktop) await page.setViewport(viewport);
    console.log('PASS literal outlet names and keyboard sign-in');
};

exports.exercise = async ({page,db,capture,desktop,errors}) => {
    const original = await db.collection('users').findOne(account);
    const [current, other] = original.branch_access;
    const read = () => page.evaluate(()=>electronAPI.preferences.get('test-branches'));
    async function expectMenu(labels) {
        if (!desktop) return;
        try {
            await page.waitForFunction(async expected =>
                JSON.stringify(await electronAPI.preferences.get('test-branches')) === JSON.stringify(expected),
                {timeout:6000}, labels);
        } catch (error) {
            console.log('Observed fixture menu',await read());
            throw error;
        }
        console.log('Verified menu',labels);
    }
    const labels = ['Branch: Test Bakery','East && West <Station> - Central market'];
    const click = () => page.evaluate(()=>electronAPI.preferences.set('test-switch',0));
    await page.waitForSelector('#header_branch_list button:not(:disabled)');
    await expectMenu(labels);
    if (desktop) {
        await page.evaluate(() => {
            const lock = document.getElementById('posnic-lock') || document.body.appendChild(document.createElement('div'));
            lock.id = 'posnic-lock';
            lock.classList.add('is-open');
        });
        await expectMenu([]);
        await page.evaluate(()=>document.getElementById('posnic-lock').classList.remove('is-open'));
        await expectMenu(labels);
    }
    await page.click('#header_branch_switcher button');
    await capture('branches');
    await page.keyboard.press('Escape');
    await page.evaluate(id=>PosnicPro.updateBranchLabel(id,'Market & Square'),String(current.branch_id));
    await expectMenu(['Branch: Market && Square',labels[1]]);
    await page.evaluate(()=>PosnicPro.setBranchDropdownOption([]));
    await expectMenu([]);
    await page.evaluate(()=>PosnicPro.getBranchDropdownOption());
    await page.waitForSelector('#header_branch_list button:not(:disabled)');
    await expectMenu(labels);
    await page.click('#modern-checkout');
    await page.waitForSelector('.search input');
    await expectMenu(labels);
    await page.click('[aria-label^="Croissant "]');
    await page.waitForSelector('#classic:disabled');
    await expectMenu([]);
    await capture('protected');
    await page.click('[aria-label="Decrease Croissant"]');
    await page.waitForSelector('#classic:enabled');
    await expectMenu(labels);
    if (desktop) {
        await db.collection('users').updateOne(account,{$set:{branch_access:[current]}});
        const refreshed = page.waitForResponse(r=>r.url().includes('/branches/getBranchList'));
        await click();
        await refreshed;
        await page.waitForFunction(()=>jQuery.active===0);
        await expectMenu([]);
        assert.match(page.url(),/modern\.html/);
        await db.collection('users').updateOne(account,{$set:{branch_access:[current,other]}});
        await page.reload();
        await page.waitForSelector('.search input');
        await expectMenu(labels);
        await page.evaluate(()=>localStorage.setItem('userRegisterStatus','Open'));
        await click();
    } else {
        assert.equal(await page.evaluate(()=>!!window.electronAPI),false);
        await page.click('#classic');
        await page.waitForSelector('#header_branch_list button:not(:disabled)');
        await page.evaluate(()=>PosnicPro.local.set('userRegisterStatus','Open'));
        await page.click('#header_branch_switcher button');
        await page.click('#header_branch_list button:not(:disabled)');
    }
    await page.waitForSelector('#branch_register_swipe.show',{visible:true,timeout:10000});
    await page.waitForFunction(()=>jQuery.active===0 && !document.querySelector('#branch_register_swipe .modal-dialog').getAnimations().length);
    await capture('register');
    assert.deepEqual(page.categoryReads,[]);
    assert.equal(await page.evaluate(()=>Array.from(document.querySelectorAll('.jq-toast-single')).some(el=>el.textContent.includes('Unauthorized'))),false);
    await page.click('#branch_register_swipe .modal-footer [aria-label="Cancel"]');
    await page.waitForSelector(desktop ? '.search input' : '#sales_new',{visible:true,timeout:10000});
    await expectMenu(labels);
    await page.waitForSelector('#branch_register_swipe, .modal-backdrop',{hidden:true});
    if (!desktop) assert.equal(await page.evaluate(()=>location.hash),'#/sales/new');
    await capture('cancel');
    if (!desktop) {
        await db.collection('users').updateOne(account,{$set:{'access.category.read':true}});
        const started = page.waitForResponse(r=>new URL(r.url()).pathname==='/categories',{timeout:15000});
        const [result] = await Promise.all([started,page.reload()]);
        assert.equal(result.status(),200);
        assert.deepEqual(page.categoryReads,['200']);
        console.log('PASS category tiles restored on authorized reload');
    }
    assert.equal(await page.evaluate(()=>localStorage.getItem('branch_id_set')),String(current.branch_id));
    assert.equal(await db.collection('sales').countDocuments(),0);
    assert.deepEqual(errors,[]);
    console.log('PASS protected checkout and open register guard');
    await page.evaluate(()=>localStorage.setItem('userRegisterStatus','Closed'));
    const remote = {license:original.license,branch_id:other.branch_id,current_user_id:original._id,
        register_status:'Opened',register_id:new original._id.constructor(),register_name:'Remote',
        lock_device_id:'other-till'};
    await db.collection('cashregister').insertOne(remote);
    await page.evaluate(()=>localStorage.setItem('cash_register_id','stale-outlet-session'));
    const destinations = [];
    let directoryReads = 0;
    page.on('request',request=>{
        const path = new URL(request.url()).pathname;
        if (path==='/branches') directoryReads++;
        if (path==='/users/changeBranch') destinations.push(JSON.parse(request.postData()).branch_no);
    });
    async function switchOutlet(branch, price, stock, checkpoint, native) {
        const id = String(branch.branch_id);
        const register = page.waitForResponse(r=>{
            const url = new URL(r.url());
            return url.pathname==='/branches/userRegisterBranchSelect' && url.searchParams.get('id')===id;
        },{timeout:20000});
        const switching = page.waitForResponse(r=>new URL(r.url()).pathname==='/users/changeBranch',{timeout:15000});
        const loading = page.waitForNavigation({waitUntil:'domcontentloaded',timeout:20000});
        if (native) await click();
        else {
            await page.click('#header_branch_switcher button');
            await page.click('#header_branch_list button:not(:disabled)');
        }
        const [response,,selection] = await Promise.all([switching, loading, register]);
        assert.equal(response.status(),200);
        assert.ok([200,304].includes(selection.status()));
        await page.waitForFunction((id,name,price)=>location.hash==='#/sales/new' &&
            localStorage.getItem('branch_id_set')===id &&
            document.querySelector('#header_current_branch')?.textContent===name &&
            document.querySelector('#sales_new')?.innerText.includes(price) && jQuery.active===0,
            {timeout:15000},id,branch.branch_name,price);
        if (branch===other) {
            // The original response body is discarded on navigation. Read the same
            // register list again in the destination and verify the lock owner.
            const open = await page.evaluate(id=>new Promise((resolve,reject)=>
                PosnicPro.get({url:'branches/userRegisterBranchSelect',data:{id}},
                    response=>resolve(response.data.open_register),()=>reject(Error('Register lookup failed')))),id);
            assert.equal(open.resume_required,true);
            assert.equal(open.cash_register_id,String(remote._id));
        }
        const summary = await page.evaluate(async()=>({
            text:document.querySelector('#sales_new').innerText,
            branch:(await db.currentbranch.get('1'))?.branch_id,
            register:(await db.currentregister.get('1'))?.register_status,
            mode:!!window.__mobileSafeMode, state:localStorage.getItem('userRegisterStatus'),
            cash:localStorage.getItem('cash_register_id'),
            cart:PosnicPro.sales.addSalesLineTable.length
        }));
        console.log('saved outlet',summary.mode?'touch':'desktop',summary.branch===id,summary.register,summary.state);
        assert.equal(summary.mode,process.env.CHECK_OUTLET_DESKTOP!=='1');
        if (!summary.mode) {
            assert.equal(summary.branch,id);
            assert.equal(summary.register,'closed');
        }
        assert.equal(summary.state,'Closed');
        assert.ok(!summary.cash);
        assert.deepEqual(await db.collection('cashregister').findOne({_id:remote._id}),remote);
        assert.equal(summary.cart,0);
        assert.ok(summary.text.includes(stock+' in stock'));
        assert.equal(directoryReads,0);
        await capture(checkpoint);
        console.log('PASS outlet checkout',checkpoint,price,stock);
    }
    await switchOutlet(other,'75.00',3,'changed',desktop);
    await expectMenu(['Branch: East && West <Station> - Central market','Test Bakery']);
    await page.reload();
    await page.waitForFunction(()=>document.querySelector('#sales_new')?.innerText.includes('75.00') && jQuery.active===0);
    await capture('reopened');
    await switchOutlet(current,'40.00',100,'returned',false);
    const product = await db.collection('items').findOne({branch_id:current.branch_id,name:'Croissant'});
    await page.click('[id="'+product._id+'"][onclick*="addToLineItemsList"]');
    await page.waitForFunction(()=>Number(document.querySelector('#sales_new_items_table .cart-qty')?.value)===1,
        {timeout:6000}).catch(async error=>{await capture('cart-failure');throw error;});
    await page.click('#header_branch_switcher button');
    await page.click('#header_branch_list button:not(:disabled)');
    await page.waitForFunction(()=>Array.from(document.querySelectorAll('.jq-toast-single')).some(el=>
        el.innerText.includes('Finish or hold this sale') && Number(getComputedStyle(el).opacity)===1));
    await capture('guard');
    assert.equal(await page.$eval('#sales_new_items_table .cart-qty',el=>Number(el.value)),1);
    console.log('PASS unfinished Classic cart protected');
    await expectMenu(labels);
    assert.deepEqual(destinations,[String(other.branch_id),String(current.branch_id)]);
    assert.equal(await db.collection('sales').countDocuments(),0);
    assert.deepEqual(errors,[]);
};
