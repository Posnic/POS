'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE || 'playwright');
test('extension update UI checks published versions and queues one update without uploading a ZIP',async()=>{
  const browser=await chromium.launch({headless:true});
  try {
    const page=await browser.newPage({viewport:{width:1000,height:800}});
    await page.setContent(fs.readFileSync('frontend/modules/extensions.html','utf8'));
    await page.addStyleTag({path:path.resolve('frontend/static/style/css/bootstrap.min.css')});
    await page.evaluate(()=>{
      window.branch='shop-one';window.pending=null;window.updates=0;
      window.$=selector=>({hide(){document.querySelectorAll(selector).forEach(n=>n.style.display='none');},show(){document.querySelectorAll(selector).forEach(n=>n.style.display='block');}});
      window.PosnicPro={HideSideBarModal(){},local:{get:()=>branch},request(p,done){
        if(p.url.endsWith('/installation/status'))done({available:true,busy:!!pending,pending});
        else if(p.url.endsWith('/installation/updates')){
          if(p.method==='POST'){updates++;pending={id:'example.deliveries',version:'1.1.0'};done({restartRequired:true});}
          else done({updates:[{id:'example.deliveries',currentVersion:'1.0.0',version:'1.1.0',compatible:true},{id:'example.accounts',currentVersion:'1.0.0',version:'2.0.0',compatible:false}]});
        }else done({canManage:true,extensions:[]});
      }};
    });
    await page.addScriptTag({path:path.resolve('frontend/static/script/js/modules/js/extensions.js')});
    await page.evaluate(()=>PosnicPro.extensions.showDataTablePage('installation'));
    await page.getByRole('button',{name:'Check for updates',exact:true}).click();
    assert.equal(await page.getByRole('button',{name:'Update',exact:true}).count(),1);
    assert.ok(await page.getByText('Update POSNIC first from the desktop Updates screen.').isVisible());
    if(process.env.PRINT_EVIDENCE_DIR)await page.screenshot({path:path.join(process.env.PRINT_EVIDENCE_DIR,'extension-updates.png'),fullPage:true,animations:'disabled'});
    await page.evaluate(()=>branch='another-shop');
    await page.getByRole('button',{name:'Update',exact:true}).click();
    assert.equal(await page.evaluate(()=>updates),0);
    await page.evaluate(()=>branch='shop-one');
    await page.getByRole('button',{name:'Update',exact:true}).click();
    await page.getByText(/is queued. Finish pending transactions/).waitFor();
    assert.equal(await page.evaluate(()=>updates),1);
    assert.equal(await page.getByRole('button',{name:'Update',exact:true}).count(),0);
  }finally{await browser.close();}
});
