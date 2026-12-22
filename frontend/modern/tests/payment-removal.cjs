'use strict';
const assert = require('node:assert/strict');

exports.seed = async (db, limited) => {
    const {_id:branch_id,license}=await db.collection('branches').findOne({});
    await db.collection('users').updateOne({username:'bakery'},{$set:{
        usertype:limited?'cashier':'owner','access.branch':{read:true,write:true,delete:!limited}
    }});
    await db.collection('payment_method').insertOne({
        branch_id,license,payment_field:'Test Voucher',payment_value:'Test Voucher',enabled:true,updated_date:new Date()
    });
};
exports.exercise = async ({page,db,capture,key,limited}) => {
    const method=await db.collection('payment_method').findOne({payment_field:'Test Voucher'});
    const id=String(method._id);
    const remove='#setting_payment_delete_'+id;
    const dialog='#delete_payment_modal';
    const confirm=dialog+' .btn-primary';
    const inventory=['/items/stockPreference','/items/expiryReminders','/mobile/v1/inventory/policy'];
    const reads=new Map();
    const sharing=[];
    page.on('response',r=>{
        const path=new URL(r.url()).pathname;
        if(path==='/settings/group/sharing')sharing.push(r.status());
        if(inventory.includes(path))reads.set(path,r.status());
    });
    const requests=[];
    page.on('request',r=>{if(r.url().includes('/setting/deletePayment'))requests.push(r.method());});
    await page.evaluate(()=>{location.hash='#/settings/general';});
    await page.waitForSelector('#core_settings_tabs',{visible:true});
    await page.waitForFunction(()=>!window.jQuery.active);
    const hidden=await page.evaluate(()=>['stock','expiry','mobile'].map(section=>
        document.getElementById('inv-sub-'+section).hidden));
    assert.deepEqual(hidden,[limited,limited,limited]);
    assert.deepEqual(sharing,limited?[]:[200]);
    assert.equal(await page.$eval('#sharing_fieldset',el=>el.hidden&&el.disabled),limited);
    console.log('PASS account sharing reads',sharing.length);
    await page.click('a[href="#core-tab-inventory"]');
    await page.waitForSelector('#inv-sub-general',{visible:true});
    if(!limited){
        await page.click('a[href="#inv-sub-stock"]');
        await page.waitForSelector('#item_stock_preference',{visible:true});
    }
    await capture('inventory-access');
    if(limited){
        assert.equal(reads.size,0);
        for(const url of inventory.slice(0,2)){
            const status=await page.evaluate(url=>new Promise(resolve=>{
                PosnicPro.get({url:url.slice(1),quietStatuses:[403]},()=>resolve(200),xhr=>resolve(xhr.status));
            }),url);
            assert.equal(status,403);
        }
        console.log('PASS restricted inventory panels hidden, no automatic reads, direct requests 403');
    }else{
        assert.deepEqual(inventory.map(path=>reads.get(path)),[200,200,200]);
        assert.equal(await page.$eval('#item_settings_save_stock',button=>button.disabled),false);
        console.log('PASS owner reads stock, expiry and mobile inventory and can edit');
    }
    const payments='a[href="#core-tab-payments"]';
    if(await page.$eval(payments,e=>e.getClientRects().length))await page.click(payments);
    else {
        await page.click('#core_settings_tabs .dropdown-toggle');
        const item=await page.waitForSelector('.core-tabs-more-menu ::-p-text(Payments)',{visible:true});
        await item.click();
    }
    await page.waitForSelector('a[href="#pay-sub-modes"]',{visible:true});
    await page.click('a[href="#pay-sub-modes"]');
    await page.waitForFunction(()=>document.querySelector('#view_payment')?.innerText.includes('Test Voucher'));
    await page.waitForFunction(()=>!window.jQuery.active);
    await capture('methods');
    if(limited){
        assert.equal(await page.evaluate(s=>!!document.querySelector(s)?.getClientRects().length,remove),false);
        assert.equal(requests.length,0);
        const refused=await page.evaluate(id=>new Promise(resolve=>{
            PosnicPro.delete('setting/deletePayment?id='+encodeURIComponent(id),
                ()=>resolve(200),xhr=>resolve(xhr.status));
        }),id);
        assert.equal(refused,403);
        assert.equal(await db.collection('payment_method').countDocuments({_id:method._id}),1);
        assert.equal(await db.collection('recycle_bin').countDocuments({_id:method._id}),0);
        console.log('PASS restricted editor has no delete control, API denied and no marker');
        return;
    }
    await db.collection('recycle_bin').insertOne({_id:method._id,fixture:true});
    await page.focus(remove);
    await key('Enter');
    await page.waitForSelector(confirm,{visible:true});
    await page.waitForFunction(()=>document.activeElement.id==='delete_payment_modal');
    assert.equal(await page.$eval('#payment-delete-name',e=>e.textContent),'Test Voucher');
    assert.equal(await page.$('#pay-sub-modes .loadingSpinner'),null);
    await capture('confirm');
    await key('Escape');
    await page.waitForFunction(s=>document.activeElement===document.querySelector(s),{},remove);
    assert.equal(requests.length,0);
    await key('Enter');
    await page.waitForFunction(()=>document.activeElement.id==='delete_payment_modal');
    const response=()=>page.waitForResponse(r=>r.url().includes('/setting/deletePayment') && r.request().method()==='DELETE');
    const failed=response();
    await page.click(confirm);
    const result=await failed;
    assert.equal(result.status(),503);
    assert.equal((await result.json()).type,'error');
    await page.waitForFunction(s=>document.activeElement===document.querySelector(s),{},remove);
    await page.waitForFunction(()=>!window.jQuery.active);
    await capture('failed');
    assert.equal(await db.collection('payment_method').countDocuments({_id:method._id}),1);
    assert.equal(await page.evaluate(()=>PosnicPro.deleteConfirmation),false);
    await db.collection('recycle_bin').deleteOne({_id:method._id,fixture:true});
    await page.tap(remove);
    await page.waitForSelector(confirm,{visible:true});
    await page.waitForFunction(()=>document.activeElement.id==='delete_payment_modal');
    assert.equal(requests.length,1);
    const retry=response();
    await page.tap(confirm);
    assert.equal((await retry).status(),200);
    await page.waitForFunction(s=>!window.jQuery.active&&!document.querySelector(s),{},remove);
    await page.waitForSelector(dialog,{hidden:true});
    await page.waitForSelector('#pay-sub-modes',{visible:true});
    await page.waitForFunction(()=>document.activeElement.matches('a[href="#pay-sub-modes"]'));
    await capture('removed');
    assert.equal(requests.length,2);
    assert.equal(await db.collection('payment_method').countDocuments({_id:method._id}),0);
    assert.equal(await db.collection('recycle_bin').countDocuments({_id:method._id,document_name:'payment_method'}),1);
    console.log('PASS removal failure, fresh confirmation, retry and one marker');
};
