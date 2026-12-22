'use strict';
const assert=require('node:assert/strict');

module.exports=async function exercise({page,press,desktop,capture,themes,db,input,read,wait}){
    await page.select('#re-paper','a4');
    await page.select('#re-size','18');
    await input('Test sample heading');
    if(!desktop)await page.evaluate(()=>{
        window.sampleJobs=[];
        document.addEventListener('load',event=>{
            const frame=event.target;
            if(!frame.matches?.('iframe[data-t-title="lang_receipt_print"]'))return;
            frame.contentWindow.print=()=>{
                window.sampleJobs.push(frame.contentDocument.body.innerText);
                frame.contentWindow.dispatchEvent(new Event('afterprint'));
            };
        },true);
    });
    const feedback=value=>page.waitForFunction(value=>document.querySelector('#receipt-sample [role=status]').innerText.includes(value),{timeout:8000},value);
    await press('#re-print');
    await page.waitForSelector('#receipt-sample[open] #rs-send:enabled',{visible:true,timeout:6000});
    await themes('sample',['#rs-title','#rs-route','#rs-send']);
    await page.$eval('#rs-send',el=>{el.click();el.click();});
    if(desktop){
        const jobs=()=>page.evaluate(()=>electronAPI.preferences.get('test-print-jobs'));
        await feedback('Print failed');
        await capture('sample-failed');
        assert.equal((await jobs()).length,1);
        await press('#rs-send');
        await feedback('Sample sent');
        await capture('sample-sent');
        await page.select('#rs-route','PDF · save to file');
        await press('#rs-send');
        await feedback('Cancelled');
        await capture('sample-cancel');
        const calls=await jobs();
        assert.deepEqual(calls.map(job=>job.options.printerName),['Office','Office','']);
        assert.ok(calls.every(job=>job.options.copies===1 && job.options.pageSize==='a4' &&
            !job.options.receiptLog && job.sample && job.draft && job.items));
        assert.deepEqual(await page.evaluate(()=>electronAPI.preferences.get('test-drawer-events')),[]);
    }else{
        await feedback('Print dialog closed');
        await capture('sample-dialog');
        const calls=await page.evaluate(()=>window.sampleJobs);
        assert.equal(calls.length,1);
        for(const text of ['SAMPLE-001','SAMPLE - Not a sale','Test sample heading','Everyday notebook'])assert.ok(calls[0].includes(text),text);
    }
    await press('#rs-close');
    assert.equal(await read(),undefined);
    assert.equal(await db.collection('sales').countDocuments(),0);
    console.log('PASS one-copy draft sample, marked document, no sale or saved layout, double submission prevented');
    return async before=>{
        await page.select('#re-paper','a4');
        await press('#re-reset');
        assert.ok(await page.$eval('#re-reset-confirm',dialog=>{
            const buttons=[...dialog.querySelectorAll('button')];
            return document.activeElement===buttons[0] && buttons.every(button=>{
                const r=button.getBoundingClientRect();
                return r.height>=44 && r.left>=0 && r.right<=innerWidth &&
                    document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)===button;
            });
        }));
        // Capture again after Chromium's touch highlight has faded.
        await capture('reset-touch');
        await new Promise(resolve=>setTimeout(resolve,350));
        await capture('reset-confirm');
        await press('#re-keep');
        const size=()=>page.$eval('#re-size',el=>el.value);
        assert.equal(await size(),'18');
        await press('#re-reset');
        await press('#re-apply-reset');
        assert.equal(await size(),'12');
        await capture('reset');
        await press('#re-undo');
        assert.equal(await size(),'18');
        assert.ok(await page.$eval('#re-save',el=>el.disabled));
        await press('#re-reset');
        await press('#re-apply-reset');
        assert.deepEqual(await read(),before);
        await press('#re-save');
        await wait('All designs saved');
        const after=await read();
        assert.equal(after.layouts.a4.fontSize,12);
        assert.equal(after.layouts.a4.blocks.filter(b=>b.field?.startsWith('customer_')).length,4);
        assert.deepEqual({...after,layouts:{...after.layouts,a4:before.layouts.a4}},before);
        await capture('reset-saved');
        await page.select('#re-paper','112');
        console.log('PASS cancel, reset, undo, save A4 with five papers and global settings unchanged');
        return after;
    };
};
