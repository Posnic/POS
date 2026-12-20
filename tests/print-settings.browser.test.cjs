'use strict';
const { test }=require('node:test'), assert=require('node:assert/strict');
const path=require('node:path'), fs=require('node:fs');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE || 'playwright');
test('organized printing settings route samples, save PDF and fit narrow screens',async()=>{
  const browser=await chromium.launch({headless:true});
  const server=require('node:http').createServer((_req,res)=>res.end('<!doctype html>'));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try {
    const page=await browser.newPage({viewport:{width:1100,height:950}}), errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto('http://127.0.0.1:'+server.address().port);
    await page.setContent('<main style="padding:24px;font:14px Arial;background:#f5f7fb;color:#19324e"><div id="document-print-settings"></div></main>');
    await page.addStyleTag({path:path.resolve('frontend/static/style/css/bootstrap.min.css')});
    await page.addScriptTag({path:require.resolve('jquery')});
    await page.evaluate(()=>{
      const stored={sales:[{name:'Invoice Printer_Retail',pageSize:'80mm',copies:1}],invoice:{printerName:'EPSON L3250 Series',paperSize:'a4',copies:1},quotation:{printerName:'',paperSize:'a4',copies:1},documents:{}};
      window.jobs=[];window.PosnicPro={escapeHtml:v=>$('<i>').text(v).html(),i18n:{t:(_key,fallback)=>fallback},local:{get:()=>null,set:()=>{}}};
      window.electronAPI={preferences:{},printer:{list:async()=>[{name:'Invoice Printer_Retail'},{name:'EPSON L3250 Series'},{name:'HKTVMALL LABEL PRINTER'}],getDocumentSettings:async()=>structuredClone(stored),saveDocumentSettings:async value=>{Object.assign(stored,value);return{success:true,settings:structuredClone(stored)};},print:async(html,options)=>{jobs.push({html,options});return{success:true,saved:options.outputMethod==='save-pdf'};}}};
    });
    for(const name of ['print-settings','extension-frame'])await page.addScriptTag({path:path.resolve('frontend/static/script/js/core/'+name+'.js')});
    const declarations=[{id:'shipping-label',label:'Shipping labels',paperSize:'100x150',methods:['html','pdf','save-pdf']},{id:'order-invoice',label:'Order slips',paperSize:'80mm',methods:['exact','html','save-pdf']},{id:'gogox-handover',label:'GOGOX handover',paperSize:'a4',methods:['html','pdf','save-pdf']}];
    await page.evaluate(async printProfiles=>{
      PosnicPro.printSettings.configureExtensions([{id:'posnic.hktvmall-gogox',displayName:'HKTVmall & GOGOX',enabled:true,printProfiles}]);
      await PosnicPro.printSettings.mount({invoices_enable:true,quotes_enable:true});
    },declarations);
    // A background registry refresh is never a Save, even if the form
    // contains valid edits. A partially entered number must survive it too.
    const refresh=profiles=>page.evaluate(printProfiles=>PosnicPro.printSettings.configureExtensions([{
      id:'posnic.hktvmall-gogox',displayName:'HKTVmall & GOGOX',enabled:true,printProfiles
    }]),profiles);
    const copies=page.locator('[data-profile=sales] [data-setting=copies]');
    await copies.fill('3');
    await refresh(declarations);
    assert.equal(await page.evaluate(()=>PosnicPro.printSettings.get('sales')[0].copies),1);
    assert.equal(await copies.inputValue(),'3');
    assert.ok(await copies.evaluate(el=>el===document.activeElement));
    await copies.fill('');
    await refresh(declarations.slice(0,2));
    assert.equal(await copies.inputValue(),'');
    assert.equal(await page.locator('[data-doc-profile$=":gogox-handover"]').count(),0);
    assert.equal(await page.evaluate(()=>PosnicPro.printSettings.resolveDocument({
      printProfileId:'posnic.hktvmall-gogox:gogox-handover'})),null);
    await copies.fill('2');
    const oldCopies=await copies.elementHandle();
    await page.evaluate(()=>document.querySelector('[data-print-refresh]').click());
    await page.waitForFunction(el=>!el.isConnected,oldCopies);
    assert.equal(await page.locator('[data-print-status]').textContent(),'Unsaved changes');
    assert.equal(await copies.inputValue(),'2');
    assert.equal(await page.evaluate(()=>PosnicPro.printSettings.get('sales')[0].copies),1);
    await page.evaluate(()=>document.querySelector('[data-print-add]').click());
    assert.equal(await copies.count(),2);
    assert.deepEqual(await page.evaluate(()=>PosnicPro.printSettings.get('sales').map(v=>v.copies)),[1]);
    await page.locator('[data-reset-print]').click();
    await page.waitForFunction(()=>document.querySelectorAll('[data-profile=sales]').length===1);
    assert.equal(await copies.inputValue(),'1');
    await refresh(declarations);
    assert.equal(await page.locator('[data-doc-profile$=":gogox-handover"]').count(),1);
    const handover=page.locator('[data-print-tab$=":gogox-handover"]');
    await handover.click();
    await page.locator('[data-doc-profile$=":gogox-handover"] [data-doc-setting=copies]').focus();
    await refresh([]);
    assert.equal(await page.evaluate(()=>document.activeElement.dataset.printTab),'sales');
    assert.equal(await page.locator('[data-document-picker]').inputValue(),'sales');
    await refresh(declarations);
    assert.equal(await handover.count(),1);
    await page.locator('[data-print-tab="posnic.hktvmall-gogox:shipping-label"]').click();
    const panel=page.locator('[data-doc-profile="posnic.hktvmall-gogox:shipping-label"]');
    await panel.locator('[data-doc-setting=printerName]').selectOption('HKTVMALL LABEL PRINTER');
    await panel.locator('[data-doc-setting=method]').selectOption('pdf');
    await panel.locator('[data-doc-setting=paperSize]').selectOption('custom');
    await panel.locator('[data-doc-setting=widthMm]').fill('80');
    await panel.locator('[data-doc-setting=heightMm]').fill('130');
    await refresh(declarations.slice(0,2));
    assert.equal(await panel.locator('[data-doc-setting=heightMm]').inputValue(),'130');
    assert.equal(await page.evaluate(()=>PosnicPro.printSettings.documentProfile('posnic.hktvmall-gogox:shipping-label')),null);
    await refresh(declarations);
    await refresh([declarations[2],declarations[0],declarations[1]]);
    assert.deepEqual((await page.locator('[data-print-tab]').allTextContents()).slice(-3),
      ['GOGOX handover','Shipping labels','Order slips']);
    assert.equal(await panel.locator('[data-doc-setting=heightMm]').inputValue(),'130');
    await panel.locator('summary').click();
    await page.locator('[data-print-save]').click();
    await page.getByText('Print settings saved.',{exact:true}).waitFor();
    if(process.env.PRINT_EVIDENCE_DIR){fs.mkdirSync(process.env.PRINT_EVIDENCE_DIR,{recursive:true});await page.screenshot({path:path.join(process.env.PRINT_EVIDENCE_DIR,'settings-desktop.png'),fullPage:true});}
    await panel.getByRole('button',{name:'Preview & test'}).click();
    await page.getByRole('button',{name:'Save PDF',exact:true}).click();
    await page.getByText('PDF saved.',{exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>jobs[0].options.outputMethod),'save-pdf');
    assert.deepEqual(await page.evaluate(()=>jobs[0].options.pageSize),{width:80000,height:130000});
    assert.match(await page.evaluate(()=>jobs[0].html),/@page\{size:80mm 130mm/);
    await page.evaluate(()=>PosnicPro.printSettings.ready());
    assert.equal(await page.evaluate(()=>PosnicPro.printSettings.documentProfile('posnic.hktvmall-gogox:shipping-label').widthMm),80);
    assert.equal(await page.evaluate(()=>PosnicPro.printSettings.documentProfile('posnic.hktvmall-gogox:shipping-label').heightMm),130);
    await page.getByRole('button',{name:'Close preview'}).click();
    await page.locator('[data-print-tab="posnic.hktvmall-gogox:order-invoice"]').click();
    const slip=page.locator('[data-doc-profile="posnic.hktvmall-gogox:order-invoice"]');
    await slip.locator('[data-doc-setting=printerName]').selectOption('Invoice Printer_Retail');
    await slip.locator('[data-doc-setting=paperSize]').selectOption('80mm-512');
    await slip.locator('[data-doc-setting=method]').selectOption('exact');
    await page.locator('[data-print-save]').click();
    await page.evaluate(async()=>{
      await PosnicPro.printSettings.ready();
      await PosnicPro.printSettings.printDocument('posnic.hktvmall-gogox:order-invoice','<p>Order</p>',false);
    });
    const job=await page.evaluate(()=>jobs.at(-1).options);
    assert.equal(job.rollDots,512);
    assert.equal(job.thermalRaster,true);
    assert.equal(job.pageSize,'80mm');
    await slip.locator('[data-doc-setting=paperSize]').selectOption('58mm');
    await slip.locator('[data-doc-setting=copies]').fill('3');
    await slip.getByRole('button',{name:'Preview & test'}).click();
    const preview=await page.locator('[role=dialog] iframe').getAttribute('srcdoc');
    assert.match(preview,/width:48mm!important/);
    assert.match(preview,/>Left<.*>Right</);
    await page.getByRole('button',{name:'Print',exact:true}).click();
    await page.getByText(/Submitted to the printer/).waitFor();
    const trial=await page.evaluate(()=>jobs.at(-1));
    assert.equal(trial.options.copies,1);
    assert.equal(trial.options.pageSize,'58mm');
    assert.match(trial.html,/width:48mm!important/);
    await page.getByRole('button',{name:'Close preview'}).click();
    assert.equal(await page.evaluate(()=>PosnicPro.printSettings.documentProfile('posnic.hktvmall-gogox:order-invoice').paperSize),'80mm-512');
    await page.locator('[data-print-tab=sales]').click();
    await page.locator('[data-setting=mode]').selectOption('fast');
    await page.locator('[data-print-save]').click();
    await page.setViewportSize({width:390,height:900});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    if(process.env.PRINT_EVIDENCE_DIR)await page.screenshot({path:path.join(process.env.PRINT_EVIDENCE_DIR,'settings-narrow.png'),fullPage:true});
    assert.deepEqual(errors,[]);
  } finally {await browser.close();await new Promise(resolve=>server.close(resolve));}
});
