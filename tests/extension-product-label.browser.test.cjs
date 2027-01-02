'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const playwright=require(process.env.PLAYWRIGHT_MODULE || 'playwright');
test('product ticket uses the selected product, branch and label profile, never the receipt queue',async()=>{
  const browser=await playwright.chromium.launch();
  try {
    const page=await browser.newPage();
    await page.route('http://localhost/',route=>route.fulfill({contentType:'text/html',body:'<body></body>'}));
    await page.goto('http://localhost/');
    const js=path.join(__dirname,'../frontend/static/script/js');
    await page.evaluate(()=>{
      window.code='5034753053216';
      window.branch="A";
      window.jobs=[];
      window.profile={printerName:'Labels',paperSize:'custom',widthMm:50,heightMm:30,copies:4,method:'html'};
      window.PosnicPro={i18n:{t:(_,v)=>v},local:{get:k=>k==='currencySign'?'£':window.branch,set:()=>{}},
        get:(url,cb)=>cb({type:'success',data:{name:'Dark brown <cream>',barcode_id:window.code}})};
      window.electronAPI={preferences:{},printer:{
        getDocumentSettings:async()=>({sales:[{name:'Receipts',pageSize:'80mm'}],documents:{'product-label':window.profile}}),
        list:async()=>[{name:'Labels'},{name:'Receipts'}],
        print:async(html,options)=>{window.jobs.push({html,options});return {success:true};}
      }};
    });
    for(const file of ['JsBarcode.all.min.js','core/print-settings.js','core/extension-frame.js'])
      await page.addScriptTag({path:path.join(js,file)});
    await page.addScriptTag({path:path.join(js,'modules/js/extensions.js')});
    await page.evaluate(async()=>{
      document.body.innerHTML='<div id="extensions_title"></div><div id="extensions_status"></div>';
      PosnicPro.request=(_,done)=>done({displayName:'Checkout'});
      PosnicPro.extensions.refreshMenu=()=>{};
      PosnicExtensionFrame.mount=options=>{window.request=options.request;return {destroy(){}};};
      window.productId='123456789012345678901234';
      await PosnicPro.extensions.showDetails('test.workspace',{workspace:{
        presentation:'compact',lines:[{productId:window.productId,sellingPrice:1.5}]
      }});
    });
    const preview=()=>page.evaluate(()=>window.request('productLabel',{productId:window.productId}));
    await assert.rejects(page.evaluate(()=>window.request('productLabel',{productId:'000000000000000000000000'})),/current sale/);
    await preview();
    const frame=page.frameLocator('iframe');
    await frame.getByText('£1.50').waitFor({timeout:3000});
    assert.equal(await frame.locator('img').evaluate(async img=>{await img.decode();return img.naturalWidth>250;}),true);
    assert.equal(await frame.locator('article').innerText(),'Dark brown <cream>\n£1.50\n5034753053216');
    assert.equal(await page.evaluate(()=>jobs.length),0);
    await page.getByRole('button',{name:'Print',exact:true}).click();
    const jobs=await page.evaluate(()=>jobs);
    assert.equal(jobs.length,1);
    assert.equal(jobs[0].options.printerName,'Labels');
    assert.equal(jobs[0].options.copies,1);
    assert.deepEqual(jobs[0].options.pageSize,{width:50000,height:30000});
    const proof=await browser.newPage();
    await proof.setContent(jobs[0].html);
    const pdf=await proof.pdf({preferCSSPageSize:true});
    assert.equal((pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)||[]).length,1);
    await page.evaluate(()=>window.branch='B');
    await page.getByRole('button',{name:'Print',exact:true}).click();
    await page.getByText(/sale or shop changed/).waitFor({timeout:2000});
    await page.evaluate(()=>{window.branch='A';window.code='';});
    await assert.rejects(preview(),/Add a barcode/);
    await page.evaluate(()=>{window.code='000125';window.profile.paperSize='a4';});
    await assert.rejects(preview(),/custom width/);
    assert.equal(await page.evaluate(()=>jobs.length),1);
  } finally {await browser.close();}
});
