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
    page.setDefaultTimeout(4500);
    await page.goto('http://127.0.0.1:'+server.address().port);
    await page.setContent('<main style="padding:24px;font:14px Arial;background:#f5f7fb;color:#19324e"><form id="tax_discount_add"><div id="core-tab-print" class="active"><div id="document-print-settings"></div><div id="receipt-print-behaviour"><label><input id="printall" type="checkbox"> Auto Print</label></div></div><div class="card-footer"><button id="settings_edit_reset">Reset</button><button>Save</button></div></form></main>');
    await page.addStyleTag({path:path.resolve('frontend/static/style/css/bootstrap.min.css')});
    await page.addScriptTag({path:require.resolve('jquery')});
    await page.evaluate(()=>{
      const values={},saved={sales:[{name:'Counter receipt',pageSize:'80mm',copies:1}],invoice:{printerName:'Office A4',paperSize:'a4',copies:1},quotation:{printerName:'Office A4',paperSize:'a4',copies:1}};
      window.jobs=[];
      window.PosnicPro={escapeHtml:v=>$('<i>').text(v).html(),i18n:{t:(_k,text)=>text},local:{get:k=>values[k],set:(k,v)=>values[k]=v},alert:(_level,message)=>{throw Error(message);},afterPrint:()=>{}};
      window.electronAPI={preferences:{},printer:{getDocumentSettings:async()=>structuredClone(saved),saveDocumentSettings:async v=>{Object.assign(saved,v);return{success:true,settings:structuredClone(saved)};},list:async()=>[{name:'Counter receipt'},{name:'Office A4'}],print:async(html,options)=>{jobs.push({html,options});return{success:true,saved:options.outputMethod==='save-pdf'};}}};
    });
    // All scripts are shipped by core POS. No extension package or worker loaded.
    for(const file of ['api/src/helpers/sale-payment-summary.js','api/src/helpers/receipt-design.js','frontend/static/script/js/core/receipt-designer.js','frontend/static/script/js/core/printer-catalog.js','frontend/static/script/js/core/print-settings.js','frontend/static/script/js/core/extension-frame.js'])await page.addScriptTag({path:path.resolve(file)});
    await page.evaluate(async()=>{PosnicPro.printSettings.configureExtensions([]);await PosnicPro.printSettings.mount({invoices_enable:true,quotes_enable:true});});
    assert.deepEqual(await page.locator('[data-print-tab]').allTextContents(),['Sales receipts','Purchases','Invoices','Quotations','Reports','Product labels']);
    assert.equal(await page.getByRole('button',{name:/^Save/}).count(),1);
    assert.equal(await page.locator('#printall').isVisible(),true);
    assert.equal(await page.locator('[data-advanced]').evaluate(el=>el.open),false);
    await page.evaluate(()=>{
      window.electronAPI.printer.describeQueue=async name=>name==='Office A4'?{form:'A4',paperWidthMm:210,paperHeightMm:297}:{driver:'Thermal printer',form:'80mm receipt',printableMm:72};
    });
    const salesPrinter=page.locator('[data-profile=sales] [data-setting=printer]');
    await salesPrinter.selectOption('Office A4');
    await page.getByText('A4 selected.',{exact:false}).waitFor();
    await salesPrinter.selectOption('Counter receipt');
    await page.getByText('80 mm roll · 72 mm printable selected.',{exact:false}).waitFor();
    assert.equal(await page.locator('[data-profile=sales] [data-setting=paper]').inputValue(),'80mm');
    assert.equal(await page.evaluate(()=>jobs.length),0);
    if(process.env.PRINT_EVIDENCE_DIR){
      fs.mkdirSync(process.env.PRINT_EVIDENCE_DIR,{recursive:true});
      await page.screenshot({path:path.join(process.env.PRINT_EVIDENCE_DIR,'auto-printer.png'),fullPage:true});
    }
    await page.locator('[data-print-tab=purchase]').click();
    await page.locator('[data-purchase=printerName]').selectOption('Office A4');
    assert.equal(await page.locator('[data-purchase=paperSize]').inputValue(),'a4');
    await page.locator('[data-purchase=copies]').fill('2');
    await page.locator('[data-purchase=barcode]').uncheck();
    assert.equal(await page.locator('[data-barcode-example]').isVisible(),false);
    await page.locator('[data-print-save]').click();
    await page.evaluate(()=>PosnicPro.printSettings.mount({invoices_enable:true,quotes_enable:true}));
    assert.equal(await page.locator('[data-purchase=paperSize]').inputValue(),'a4');
    assert.equal(await page.locator('[data-purchase=copies]').inputValue(),'2');
    assert.equal(await page.locator('[data-purchase=printerName]').inputValue(),'Office A4');
    assert.equal(await page.locator('[data-purchase=barcode]').isChecked(),false);
    await page.locator('[data-print-tab=sales]').click();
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
    const details = page.locator('[data-receipt-advanced]');
    const paper = page.locator('[data-profile=sales] [data-setting=paper]');
    await paper.selectOption('custom');
    assert.ok(await page.locator('[data-custom-card]').isVisible());
    assert.equal(await page.locator('[data-print-save]').count(),1);
    assert.equal(await page.locator('[data-paper-preset]').count(),0);
    assert.equal(await page.locator('[data-output=scale]').isVisible(),false);
    await page.locator('[data-advanced] > summary').click();
    await details.locator('summary').click();
    await page.locator('[data-output-panel] summary').click();
    await page.locator('[data-output=colour]').selectOption('mono');
    await page.locator('[data-output=scale]').fill('95');
    await page.locator('[data-output=dialog]').selectOption('ask');
    await page.locator('[data-output=background]').uncheck();

    const input = key => page.locator('[data-media='+key+']');
    await page.getByText('Margins',{exact:true}).click();
    await input('left').fill('1.5');
    await page.locator('[data-print-save]').click();
    await page.evaluate(()=>PosnicPro.printSettings.mount({invoices_enable:true,quotes_enable:true}));
    assert.equal(await paper.inputValue(),'custom');
    await page.locator('[data-advanced] > summary').click();
    await page.getByText('Margins',{exact:true}).click();
    await details.locator('summary').click();
    assert.equal(await input('printable').inputValue(),'72');
    assert.equal(await input('left').inputValue(),'1.5');
    assert.equal(await page.locator('[data-setting=mode]').inputValue(),'driver');
    const media = require('../src/receipt-media');
    const proof = await browser.newPage();
    for (const source of ['roll','sheet','system']) {
      await input('source').selectOption(source);
      if (source === 'sheet') await input('orientation').selectOption('landscape');
      if (source === 'roll' && process.env.PRINT_EVIDENCE_DIR)
        await page.screenshot({path:path.join(process.env.PRINT_EVIDENCE_DIR,'advanced-paper.png'),fullPage:true});
      await page.locator('[data-profile=sales] [data-print-test]').click();
      assert.equal(await page.getByRole('dialog').count(),1,await page.locator('[data-print-status]').innerText());
      await page.getByRole('button',{name:'Print',exact:true}).click();
      await page.getByRole('status').filter({hasText:'Submitted to the printer.'}).waitFor();
      const job=await page.evaluate(()=>jobs.at(-1));
      assert.equal(job.options.salesReceipt,true);
      assert.deepEqual(job.options.receiptOutput,{colour:'mono',scale:95,ask:true,background:false});
      const layout=media.validate(job.options.receiptLayout,job.options.outputMethod);
      assert.equal(layout.source,source);
      assert.equal(job.options.thermalRaster,false);
      await proof.setContent(job.html);
      await proof.addScriptTag({content:'window.applyOutput='+media.applyOutput.toString()});
      await proof.evaluate(settings=>window.applyOutput(document,settings),job.options.receiptOutput);
      await proof.addScriptTag({content:'window.fitReceiptMedia='+media.fitReceiptMedia.toString()});
      const size=await proof.evaluate(m=>window.fitReceiptMedia(document,m),layout);
      assert.equal(size.width,source==='sheet'?150000:72000);
      const width = await proof.evaluate(() =>
        (document.querySelector('.rd-document') || document.body).getBoundingClientRect().width * 25.4 / 96);
      const available = (layout.landscape ? layout.height : layout.printable) - layout.left - layout.right;
      assert.ok(Math.abs(width - available) < 0.1, source + ' measured ' + width + ' mm');
      const previewWidth = await page.locator('[data-geometry] div').filter({hasText:'Content width'}).locator('b').textContent();
      assert.equal(previewWidth, Number(available.toFixed(1)) + ' mm', source + ' at 95%');
      if(source==='sheet') assert.equal(size.height,80000);
      if(source!=='system'){
        const pdf=await proof.pdf({width:size.width/1000+'mm',height:size.height/1000+'mm',printBackground:true});
        if(process.env.PRINT_EVIDENCE_DIR)fs.writeFileSync(path.join(process.env.PRINT_EVIDENCE_DIR,source+'.pdf'),pdf);
        assert.equal((pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)||[]).length,1,source);
      }
      await page.getByRole('button',{name:'Close preview'}).click();
    }
    await proof.close();
    await page.evaluate(()=>{
      const api=window.electronAPI.printer;
      api.getDefault=async()=>({name:'Counter receipt'});
      api.describeQueue=async name=>({driver:'Star test driver',port:'USB001',status:'Normal',jobs:0,forms:['72mm x Receipt']});
    });
    await page.locator('[data-reset-print]').click();
    await page.locator('[data-profile=sales] [data-setting=printer]').selectOption('default');
    await page.locator('[data-advanced] > summary').click();
    await page.getByText('Printer diagnostics',{exact:true}).click();
    await page.locator('[data-pin-queue]').click();
    assert.equal(await page.locator('[data-profile=sales] [data-setting=printer]').inputValue(),'Counter receipt');
    await page.locator('[data-read-queue]').click();
    await page.getByText(/Star test driver.*USB001.*72mm x Receipt/).waitFor({timeout:3000});
    await paper.selectOption('a4');
    await input('orientation').selectOption('landscape');
    assert.equal(await input('height').inputValue(),'297');
    assert.equal(await input('source').inputValue(),'sheet');
    await page.evaluate(async()=>{delete window.electronAPI;await PosnicPro.printSettings.mount({invoices_enable:true,quotes_enable:true});});
    await page.locator('[data-print-tab=purchase]').click();
    await page.locator('[data-purchase=paperSize]').selectOption('80mm');
    await page.locator('[data-purchase=barcode]').check();
    await page.locator('[data-print-save]').click();
    await page.evaluate(()=>PosnicPro.printSettings.mount({invoices_enable:true,quotes_enable:true}));
    assert.equal(await page.locator('[data-purchase=paperSize]').inputValue(),'80mm');
    if(process.env.PRINT_EVIDENCE_DIR)await page.screenshot({path:path.join(process.env.PRINT_EVIDENCE_DIR,'purchases.png'),fullPage:true});
    await page.locator('[data-print-tab=sales]').click();
    await page.locator('[data-advanced] > summary').click();
    await page.getByText('Find paper by printer model',{exact:true}).click();
    await page.locator('#receipt-model').fill('TM-T20III');
    await page.locator('[data-find-model]').click();
    await page.locator('[data-detection] button').filter({hasText:'58 mm'}).click();
    assert.equal(await input('printable').inputValue(),'52.5');
    await page.locator('[data-advanced] > summary').click();
    await paper.selectOption('105/105/148');
    assert.equal(await input('height').inputValue(),'148');
    assert.equal(await input('width').inputValue(),'105');
    await paper.selectOption('80mm');
    if(process.env.PRINT_EVIDENCE_DIR)await page.screenshot({path:path.join(process.env.PRINT_EVIDENCE_DIR,'web-basic.png'),fullPage:true});
    await paper.selectOption('custom');
    await page.locator('[data-roll-choice="sheet"]').click();
    await input('height').fill('155');
    await input('orientation').selectOption('landscape');
    await page.locator('[data-print-save]').click();
    await page.evaluate(()=>PosnicPro.printSettings.mount({invoices_enable:true,quotes_enable:true}));
    assert.equal(await input('height').inputValue(),'155');
    assert.equal(await input('orientation').inputValue(),'landscape');
    await page.locator('[data-roll-choice="roll"]').click();
    await page.locator('[data-profile=sales] [data-print-test]').click();
    await page.getByRole('button',{name:'Close preview'}).click();
    if(process.env.PRINT_EVIDENCE_DIR)await page.screenshot({path:path.join(process.env.PRINT_EVIDENCE_DIR,'web-print.png'),fullPage:true});
    await page.setViewportSize({width:390,height:850});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.evaluate(()=>PosnicPro.printSettings.features({invoices_enable:false,quotes_enable:false}));
    assert.equal(await page.locator('[data-print-tab=invoice]').isVisible(),false);
    assert.equal(await page.locator('[data-print-tab=quotation]').isVisible(),false);
    // Use the same local Select2 assets as the dashboard, including after a remount.
    await page.addStyleTag({path:path.resolve('frontend/static/style/plugins/select2/select2.min.css')});
    await page.addScriptTag({path:path.resolve('frontend/static/script/js/plugins/select2/select2.min.js')});
    await page.evaluate(async()=>{
      window.electronAPI={preferences:{},printer:{
        getDocumentSettings:async()=>({sales:[{name:'Counter 01',pageSize:'80mm',copies:1}],invoice:{paperSize:'a4',copies:1},quotation:{paperSize:'a4',copies:1}}),
        list:async()=>Array.from({length:15},(_,i)=>({name:'Counter '+String(i+1).padStart(2,'0')}))
      }};
      await PosnicPro.printSettings.mount({});
    });
    const pick=field=>page.locator('[data-profile=sales] [data-setting='+field+'] + .select2 [role=combobox]');
    const search=page.locator('.select2-container--open .select2-search--dropdown input');
    await pick('printer').click();
    assert.ok(await page.locator('.select2-results__option').count()>10);
    await search.fill('TER 1');
    await search.press('ArrowDown');
    await search.press('Enter');
    assert.equal(await salesPrinter.inputValue(),'Counter 11');
    await pick('printer').press('Enter');
    await search.fill('ter 03');
    await search.press('Escape');
    assert.equal(await salesPrinter.inputValue(),'Counter 11');
    assert.equal(await pick('printer').evaluate(el=>el===document.activeElement),true);
    await pick('paper').click();
    assert.ok(await page.locator('.select2-results__option').count()>10);
    await search.fill('mm roll · FULL');
    await page.getByRole('treeitem',{name:/80 mm roll/}).click();
    assert.equal(await paper.inputValue(),'custom');
    assert.match(await pick('paper').innerText(),/Custom size/);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    const compactPicker=page.locator('[data-document-picker] + .select2');
    assert.ok(await compactPicker.isVisible());
    await page.setViewportSize({width:1100,height:850});
    await compactPicker.waitFor({state:'hidden'});
    assert.ok(await page.locator('[data-print-tab=sales]').isVisible());
    await pick('printer').click();
    await page.evaluate(()=>PosnicPro.printSettings.mount({}));
    await pick('printer').waitFor();
    assert.equal(await search.count(),0);
    assert.equal(await pick('printer').count(),1);
    assert.deepEqual(errors,[]);
  }finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
});
