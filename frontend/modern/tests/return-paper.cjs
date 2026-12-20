'use strict';

const assert=require('node:assert/strict');

module.exports=async({page,db,key,capture,bill,net})=>{
    const prefix=net?'partial':'full';
    const before=await db.collection('sales').findOne({_id:bill._id});
    const project=require('../../../api/src/services/return-receipt').project;
    const original=project(before);
    assert.ok(original,'Missing return receipt');
    assert.equal(original.items[0].item_quantity,2);
    assert.equal(original.items_total,72);
    assert.equal(original.receipt_returns.net,net);
    await page.click('#refund .return-reprint button');
    await page.waitForSelector('#saved-receipt iframe',{timeout:5000});
    for(const size of ['58','80','a4']){
        await page.select('#saved-receipt label select',size);
        const frame=await (await page.$('#saved-receipt iframe')).contentFrame();
        await frame.waitForSelector('[data-receipt-design="'+size+'"] .rd-returns',{timeout:4000});
        const text=await frame.evaluate(()=>document.body.innerText);
        assert.ok(text.includes(bill.sales_id)&&text.includes('72.00')&&text.includes('Croissant'),text);
        for(const row of bill.items_return)assert.ok(text.includes(row.returnArray.returnId),text);
        assert.ok(await frame.$eval('.rd-returns', (el,value)=>{
            el.scrollIntoView({block:'end'});
            return el.scrollWidth<=el.clientWidth+1&&el.innerText.includes('Total refunded')&&
                el.querySelector('.rd-grand-total').innerText.includes(value);
        },net.toFixed(2)),text);
        assert.ok(await frame.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1),'paper width '+size);
        await capture('return-'+prefix+'-'+size);
    }
    const desktop=await page.evaluate(()=>!!window.electronAPI);
    const output='#saved-receipt .receipt-output';
    if(desktop)await page.select(output+' select','PDF · save to file');
    await page.click(output+' button');
    await page.waitForFunction(message=>document.querySelector('#saved-receipt [role=alert]').textContent.includes(message),
        {timeout:9000},desktop?'PDF saved':'Print dialog closed');
    if(desktop){
        if(process.env.PROOF){
            const file=name=>require('node:path').join(process.env.PROOF,name+'.pdf');
            require('node:fs').copyFileSync(file('test-receipt'),file('printed-'+prefix));
        }
    }else{
        const copy=await page.evaluate(()=>window.testReceiptDialogs.at(-1));
        assert.ok(copy.includes('Total after returns')&&copy.includes(net.toFixed(2)),copy);
    }
    await key('Escape');
    await page.waitForSelector('#saved-receipt:not([open])');
    assert.ok(await page.$('#refund[open]'));
    assert.deepEqual(await db.collection('sales').findOne({_id:bill._id}),before);
    if(process.env.PROOF){
        const { PassThrough }=require('node:stream');
        const sink=new PassThrough();
        sink.setHeader=()=>{};
        const chunks=[];
        sink.on('data',data=>chunks.push(data));
        const done=require('node:events').once(sink,'end');
        require('../../../api/src/utils/pdfGenerator').generateInvoicePDF({
            data:original,branch:{branch_name:'Test Bakery',currency_type:'INR'},res:sink,
        });
        await done;
        const pdf=Buffer.concat(chunks);
        assert.equal(pdf.subarray(0,5).toString(),'%PDF-');
        const client=await page.evaluate(()=>window.electronAPI?'electron':'chrome');
        require('node:fs').writeFileSync(require('node:path').join(process.env.PROOF,client+'-'+prefix+'.pdf'),pdf);
    }
    console.log('PASS reprint',prefix,'58 80 a4, original 72, net',net,'no writes');
};
