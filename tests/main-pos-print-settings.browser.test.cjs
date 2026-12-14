'use strict';
const {test}=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE || 'playwright');
test('main POS settings and print paths work with no installed extension', async()=>{
  const server=require('node:http').createServer((_req,res)=>res.end('<!doctype html>'));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const browser=await chromium.launch({headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1100,height:850}}),errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto('http://127.0.0.1:'+server.address().port);
    await page.setContent('<main style="padding:24px;font:14px Arial;background:#f5f7fb;color:#19324e"><div id="document-print-settings"></div></main>');
    await page.addStyleTag({path:path.resolve('frontend/static/style/css/bootstrap.min.css')});
    await page.addScriptTag({path:require.resolve('jquery')});
    await page.evaluate(()=>{
      const values={},saved={sales:[{name:'Counter receipt',pageSize:'80mm',copies:1}],invoice:{printerName:'Office A4',paperSize:'a4',copies:1},quotation:{printerName:'Office A4',paperSize:'a4',copies:1}};
      window.jobs=[];
      window.PosnicPro={escapeHtml:v=>$('<i>').text(v).html(),i18n:{t:(_k,text)=>text},local:{get:k=>values[k],set:(k,v)=>values[k]=v},alert:(_level,message)=>{throw Error(message);},afterPrint:()=>{}};
      window.electronAPI={preferences:{},printer:{getDocumentSettings:async()=>structuredClone(saved),saveDocumentSettings:async v=>{Object.assign(saved,v);return{success:true,settings:structuredClone(saved)};},list:async()=>[{name:'Counter receipt'},{name:'Office A4'}],print:async(html,options)=>{jobs.push({html,options});return{success:true,saved:options.outputMethod==='save-pdf'};}}};
    });
    // All scripts are shipped by core POS. No extension package or worker loaded.
    for(const file of ['api/src/helpers/sale-payment-summary.js','api/src/helpers/receipt-design.js','frontend/static/script/js/core/receipt-designer.js','frontend/static/script/js/core/print-settings.js','frontend/static/script/js/core/extension-frame.js'])await page.addScriptTag({path:path.resolve(file)});
    await page.evaluate(async()=>{PosnicPro.printSettings.configureExtensions([]);await PosnicPro.printSettings.mount({invoices_enable:true,quotes_enable:true});});
    assert.deepEqual(await page.locator('[data-print-tab]').allTextContents(),['Sales receipts','Invoices','Quotations','Reports','Product labels']);
    for(const mode of ['exact','fast','driver','pdf','save-pdf']){
      await page.locator('[data-profile=sales] [data-setting=mode]').selectOption(mode);
      await page.locator('[data-profile=sales] [data-print-test]').click();
      assert.equal(await page.getByRole('dialog').count(),1,await page.locator('[data-print-status]').innerText());
      const receiptPreview=page.frameLocator('iframe[title="Receipt print test"]');
      await receiptPreview.getByText('Sample item',{exact:true}).waitFor({state:'visible'});
      assert.match(await receiptPreview.locator('article').innerText(),/500\.00/);
      await page.getByRole('button',{name:'Print',exact:true}).click();
      await page.getByRole('status').filter({hasText:mode==='save-pdf'?'PDF saved.':'Submitted to the printer.'}).waitFor();
      const job=await page.evaluate(()=>jobs.at(-1));
      assert.equal(job.options.outputMethod,mode);
      assert.equal(job.options.thermalRaster,['exact','fast'].includes(mode));
      if(mode!=='save-pdf')assert.equal(job.options.printerName,'Counter receipt');
      assert.match(job.html,/Sample item/);
      await page.getByRole('button',{name:'Close preview'}).click();
    }
    await page.locator('[data-setting=mode]').selectOption('exact');
    for(const kind of ['invoice','quotation']){
      await page.locator('[data-print-tab='+kind+']').click();
      const section=page.locator('[data-profile='+kind+']');
      await section.locator('[data-setting=paper]').selectOption('a5');
      await section.locator('[data-setting=copies]').fill('2');
      await section.locator('[data-print-test]').click();
      await page.getByRole('button',{name:'Print',exact:true}).click();
      await page.getByRole('status').filter({hasText:'Submitted to the printer.'}).waitFor();
      const job=await page.evaluate(()=>jobs.at(-1));
      assert.equal(job.options.printerName,'Office A4');assert.equal(job.options.pageSize,'a5');assert.equal(job.options.copies,2);assert.equal(job.options.outputMethod,'pdf');
      await page.getByRole('button',{name:'Close preview'}).click();
    }
    await page.locator('[data-print-save]').click();
    await page.evaluate(()=>PosnicPro.printSettings.mount({invoices_enable:true,quotes_enable:true}));
    assert.equal(await page.locator('[data-profile=invoice] [data-setting=paper]').inputValue(),'a5');
    assert.equal(await page.locator('[data-profile=quotation] [data-setting=copies]').inputValue(),'2');
    await page.locator('[data-print-tab=sales]').click();
    if(process.env.PRINT_EVIDENCE_DIR){fs.mkdirSync(process.env.PRINT_EVIDENCE_DIR,{recursive:true});await page.screenshot({path:path.join(process.env.PRINT_EVIDENCE_DIR,'main-pos-settings.png'),fullPage:true,animations:'disabled'});}
    await page.setViewportSize({width:390,height:850});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.evaluate(()=>PosnicPro.printSettings.features({invoices_enable:false,quotes_enable:false}));
    assert.equal(await page.locator('[data-print-tab=invoice]').isVisible(),false);
    assert.equal(await page.locator('[data-print-tab=quotation]').isVisible(),false);
    assert.deepEqual(errors,[]);
  }finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
});
