'use strict';
const assert = require('node:assert/strict');
const account = { username:'bakery' };
exports.seed = async db => {
    const branch = await db.collection('branches').findOne({});
    const id = new branch._id.constructor();
    const name = 'East & West <Station> - Central market';
    await db.collection('branches').insertOne({...branch,_id:id,branch_name:name});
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
};
