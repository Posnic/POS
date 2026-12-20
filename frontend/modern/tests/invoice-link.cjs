'use strict';
const assert=require('node:assert/strict');

// Isolate both storage operations and external navigation. No network bucket,
// real clipboard or WhatsApp account is involved.
exports.intercept=function(){
    const storage=require('../../../api/src/utils/s3');
    const original={...storage};
    const uploads=[],removed=[];
    const fixture={uploads,removed,restore:()=>Object.assign(storage,original)};
    storage.s3Config=()=>({bucket:fixture.off?'':'example'});
    storage.uploadObject=async input=>{
        uploads.push(input);
        await fixture.duringUpload?.();
        return {Location:'https://files.example.test/'+input.key};
    };
    storage.deleteObject=async key=>removed.push(key);
    return fixture;
};

exports.exercise=async({page,press,visible,key,capture,desktop,themes,reopen,invoices,sample,files,bytes})=>{
    await page.evaluate(()=>{
        window.opened=[];
        window.links=[];
        window.open=url=>window.opened.push(url);
        Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
            async writeText(value){window.links.push(value);}
        }});
    });
    const link='#invoice-link',publish='#invoice-publish',copy='#invoice-copy-link';
    const read=()=>invoices.findOne({_id:sample._id});
    await press(link);
    await visible(publish);
    await capture('link-warning');
    await key('Escape');
    assert.equal(files.uploads.length,0);
    assert.equal((await read()).share,undefined);
    await press(link);
    await visible(publish);
    await page.$eval(publish,el=>{el.click();el.click();});
    await visible(copy);
    assert.equal(files.uploads.length,1);
    const first=await read();
    const url=first.share.url;
    assert.equal(url,'https://files.example.test/'+files.uploads[0].key);
    assert.equal(first.share.rev,1);
    assert.ok(first.sent_date instanceof Date);
    assert.equal(first.status,'partial');
    assert.equal(first.balance,50);
    assert.deepEqual(files.uploads[0].body,bytes);
    assert.equal(files.uploads[0].contentType,'application/pdf');
    assert.deepEqual(await page.evaluate(()=>[window.links,window.opened]),[[],[]]);
    if(desktop)await themes('link',['#invoice-message h2','#invoice-message textarea',copy,'#invoice-whatsapp']);
    await capture('link-ready');
    if(desktop)await press(copy);
    else{await page.focus(copy);await key('Enter');}
    await page.waitForFunction(()=>window.links.length===1,{timeout:6000});
    assert.deepEqual(await page.evaluate(()=>window.links),[url]);
    await capture('link-copied');
    if(desktop)await press('#invoice-whatsapp');
    else{await page.focus('#invoice-whatsapp');await key('Enter');}
    await page.waitForFunction(()=>window.opened.length===1,{timeout:6000});
    const draft=new URL(await page.evaluate(()=>window.opened[0]));
    assert.equal(draft.origin,'https://wa.me');
    const text=draft.searchParams.get('text');
    for(const value of ['INV-0098','INR 50.00',url])assert.ok(text.includes(value));
    assert.doesNotMatch(text,/Croissant|orders@example|Test office/);
    await capture('link-whatsapp');
    await invoices.updateOne({_id:sample._id},{$set:{paid_amount:32,balance:48}});
    await press(copy);
    await page.waitForSelector(copy,{hidden:true,timeout:6000});
    assert.deepEqual(await page.evaluate(()=>window.links),[url]);
    assert.equal(await page.$eval('#invoice-message textarea',el=>el.value),'');
    await invoices.updateOne({_id:sample._id},{$set:{paid_amount:30,balance:50}});
    const closeDraft=async()=>{
        await key('Escape');
        await page.waitForFunction(()=>!document.querySelector('#invoice-message') &&
            document.activeElement?.id==='invoice-link',{timeout:6000});
    };
    await closeDraft();
    await press(link);
    await visible(copy);
    assert.equal(files.uploads.length,1);
    await closeDraft();
    await reopen();
    files.duringUpload=()=>invoices.updateOne({_id:sample._id},{$set:{paid_amount:40,balance:40}});
    await press(link);
    await visible(publish);
    await press(publish);
    await page.waitForSelector('#invoice-paper canvas',{hidden:true,timeout:6000});
    await capture('link-conflict');
    assert.equal(files.uploads.length,2);
    assert.deepEqual(files.removed,[files.uploads[1].key]);
    const latest=await read();
    assert.deepEqual(latest.share,first.share);
    assert.equal(latest.balance,40);
    assert.deepEqual(latest.sent_date,first.sent_date);
    assert.deepEqual(await page.evaluate(()=>window.links),[url]);
    files.duringUpload=null;
    await invoices.updateOne({_id:sample._id},{$set:{paid_amount:30,balance:50}});
    console.log('PASS hosted snapshot, double click, exact bytes, copy and reviewed WhatsApp, raced payment removed only unpublished object');
};
