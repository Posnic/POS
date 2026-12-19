'use strict';
const assert=require('node:assert/strict');

module.exports=async function checkOutput({page,desktop,compact,capture,recorded}){
    const select='#saved-receipt .receipt-output select';
    const button='#saved-receipt .receipt-output button';
    const feedback=async value=>{
        await page.waitForFunction(value=>document.querySelector('#saved-receipt [role=alert]').textContent.includes(value),
            {timeout:8000},value);
    };
    await page.waitForSelector(button,{visible:true});
    if(desktop){
        const jobs=()=>page.evaluate(()=>electronAPI.preferences.get('test-print-jobs'));
        assert.equal((await jobs()).length,0);
        assert.deepEqual(await page.$$eval(select+' option',els=>els.map(e=>e.text)),['Office · Copies 2','PDF · save to file']);
        await page.$eval(button,el=>{el.click();el.click();});
        await feedback('Print failed');
        await capture('output-failed');
        assert.equal((await jobs()).length,1);
        await page.click(button);
        await feedback('Sent to printer');
        await capture('output-sent');
        await page.select(select,'PDF · save to file');
        await page.click(button);
        await feedback('Cancelled');
        await capture('output-cancel');
        await page.click(button);
        await feedback('PDF saved');
        await capture('output-file');
        const calls=await jobs();
        assert.deepEqual(calls.map(c=>c.options.printerName),['Office','Office','','']);
        assert.deepEqual(calls.map(c=>c.options.copies),[2,2,1,1]);
        assert.ok(calls.every(c=>c.content && c.options.strictPrinter && c.options.pageSize==='a4' &&
            c.options.receiptLog.saleId===recorded.sales_id));
        console.log('PASS isolated printer IPC failure, double click, explicit retry, PDF cancel and PDF render');
    } else {
        // Replace the browser dialog in the off-screen frame before its load listener runs.
        await page.evaluate(()=>{
            window.testReceiptDialogs=[];
            document.addEventListener('load',event=>{
                const frame=event.target;
                if(!frame.matches?.('iframe[data-t-title="lang_receipt_print"]'))return;
                frame.contentWindow.print=()=>{
                    window.testReceiptDialogs.push(frame.contentDocument.body.innerText);
                    frame.contentWindow.dispatchEvent(new Event('afterprint'));
                };
            },true);
        });
        if(compact)await page.select('#saved-receipt label select','58');
        await page.click(button);
        await feedback('Print dialog closed');
        const dialogs=await page.evaluate(()=>window.testReceiptDialogs);
        assert.equal(dialogs.length,1);
        assert.ok(dialogs[0].includes(recorded.sales_id) && dialogs[0].includes('72.00'));
        await capture('output-dialog');
        console.log('PASS isolated browser print dialog, receipt and total, no physical confirmation');
    }
};
