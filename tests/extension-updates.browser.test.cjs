'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {renderer}=require('./helpers/extension-renderer.cjs');
test('extension update UI checks published versions and queues one update without uploading a ZIP',async(t)=>{
    const page=await renderer(t,{width:1000,height:800});
    await page.setContent(fs.readFileSync('frontend/modules/extensions.html','utf8'));
    await page.addStyleTag({path:path.resolve('frontend/static/style/css/bootstrap.min.css')});
    await page.addScriptTag({path:path.resolve('frontend/static/script/js/jquery.min.js')});
    await page.evaluate(()=>{
      window.branch='shop-one';window.pending=null;window.updates=0;window.checks=0;window.failUpdates=false;window.manage=true;
      window.PosnicPro={i18n:{t:(key,fallback)=>fallback},HideSideBarModal(){},local:{get:()=>branch},request(p,done,fail){
        if(p.url.endsWith('/installation/status'))done({available:true,busy:!!pending,pending});
        else if(p.url.endsWith('/installation/activate')){
          window.activation=JSON.parse(p.data);if(window.shared)return done({waiting:1});pending={id:activation.id,version:activation.version};done({restartRequired:true});
        }else if(p.url.endsWith('/installation/withdraw-shared')){
          window.withdrawal=JSON.parse(p.data);done({cancelled:true});
        }else if(p.url.endsWith('/installation/updates')){
          if(p.method==='POST' && window.needsReview){
            done({id:'example.deliveries',version:'1.1.0',packageDigest:'signed',accessRevision:3,shared:window.shared,rollbackUnavailable:!!window.shared,
              accessReview:{digest:'policy',changes:window.shared ? {unavailable:true} : {
                version:'1.0.0',permissions:[{id:'state.read',reasons:['ungranted','required','purpose'],previousPurpose:'Display delivery totals.'},{id:'state.write',reasons:['added']}],
                destinations:[{origin:'https://delivery.example',reason:'added'}],
                removed:['Read sales history and report data'],removedOrigins:['https://old.example']
              },destinations:[{origin:'https://delivery.example',purpose:'Send delivery requests.'}],permissions:[
                {id:'state.read',label:'Read records',required:true,purpose:'Show records.'},
                {id:'state.write',label:'Edit records',required:false,purpose:'Update records.'}
              ]}});
          }else if(p.method==='POST'){updates++;pending={id:'example.deliveries',version:'1.1.0'};done({restartRequired:true});}
          else {checks++;if(failUpdates)fail({responseJSON:{error:{message:'Offline'}}});else done({updates:[{id:'example.deliveries',currentVersion:'1.0.0',version:'1.1.0',compatible:true},{id:'example.accounts',currentVersion:'1.0.0',version:'2.0.0',compatible:false}]});}
        }else done({canManage:manage,extensions:window.testExtensions || [{id:'example.deliveries',displayName:'Deliveries',version:'1.0.0',enabled:true},{id:'example.accounts',displayName:'Accounts',version:'1.0.0',enabled:true}]});
      }};
    });
    await page.addScriptTag({path:path.resolve('frontend/static/script/js/modules/js/extensions.js')});
    await page.evaluate(()=>PosnicPro.extensions.showDataTablePage());
    await page.getByText('Updates available: 2', {exact:false}).waitFor();
    if(process.env.PRINT_EVIDENCE_DIR)await page.screenshot({path:path.join(process.env.PRINT_EVIDENCE_DIR,'extension-updates-available.png'),fullPage:true,animations:'disabled'});
    await page.getByRole('button',{name:'View updates',exact:true}).click();
    await page.getByRole('button',{name:'Update',exact:true}).waitFor();
    assert.equal(await page.getByRole('button',{name:'Update',exact:true}).count(),1);
    assert.ok(await page.getByText('Update POSNIC first from the desktop Updates screen.').isVisible());
    if(process.env.PRINT_EVIDENCE_DIR)await page.screenshot({path:path.join(process.env.PRINT_EVIDENCE_DIR,'extension-updates.png'),fullPage:true,animations:'disabled'});
    await page.evaluate(()=>branch='another-shop');
    await page.getByRole('button',{name:'Update',exact:true}).click();
    assert.equal(await page.evaluate(()=>updates),0);
    await page.evaluate(()=>branch='shop-one');
    await page.getByRole('button',{name:'Update',exact:true}).click();
    await page.getByText(/is ready to install. Finish any open sale/).waitFor();
    assert.equal(await page.evaluate(()=>updates),1);
    assert.equal(await page.getByRole('button',{name:'Update',exact:true}).count(),0);
    await page.evaluate(()=>{pending=null;window.needsReview=true;return PosnicPro.extensions.showDataTablePage('installation');});
    await page.getByRole('button',{name:'Update',exact:true}).click();
    const apply=page.getByRole('button',{name:'Apply on next restart',exact:true});
    await apply.waitFor({timeout:5000});
    assert.equal(await page.getByText(/restore the current version/).count(),0);
    assert.equal(await page.evaluate(()=>pending),null);
    assert.ok(await page.getByRole('checkbox',{name:/Read records/}).isDisabled());
    assert.equal(await page.getByRole('checkbox',{name:/Edit records/}).isChecked(),false);
    for(const label of ['Compared with version 1.0.0','Previously off · Now required · Purpose changed','Previous purpose · Display delivery totals.','New permission','New destination',
      'No longer requested · Read sales history and report data','Destination removed · https://old.example'])
      assert.equal(await page.getByText(label,{exact:false}).count(),1);
    if(process.env.PRINT_EVIDENCE_DIR)await page.screenshot({path:path.join(process.env.PRINT_EVIDENCE_DIR,'Local-access-changes.png'),fullPage:true});
    const staleApply = await apply.elementHandle();
    await page.evaluate(() => {
      window.branch = 'other';
      window.jQuery(document).trigger('posnic:branch-changed');
      window.branch = 'shop-one';
      window.jQuery(document).trigger('posnic:branch-changed');
    });
    assert.equal(await apply.count(), 0);
    assert.equal(await page.getByText(/Display delivery totals/).count(), 0);
    await staleApply.evaluate(node => node.click());
    assert.equal(await page.evaluate(() => window.activation), undefined);
    const reopen = page.getByRole('button', { name: 'Reopen Extensions' });
    assert.ok(await reopen.evaluate(node => node === document.activeElement));
    await reopen.press('Enter');
    await page.getByRole('button',{name:'Update',exact:true}).click();
    await apply.click();
    await page.getByText(/is ready to install/).waitFor({timeout:5000});
    assert.deepEqual(await page.evaluate(()=>activation.approval),{packageDigest:'signed',policyDigest:'policy',expectedRevision:3,permissions:['state.read']});
    await page.getByRole('button', { name: 'Cancel queued installation' }).waitFor();
    const queued = await page.evaluate(() => pending);
    assert.equal(queued.version, '1.1.0');
    await page.evaluate(() => {
      window.branch = 'other';
      window.dispatchEvent(new Event('storage'));
    });
    assert.equal(await page.getByRole('button', { name: 'Cancel queued installation' }).count(), 0);
    assert.deepEqual(await page.evaluate(() => pending), queued);
    await page.evaluate(()=>{branch='shop-one';pending=null;window.shared={plan:'scope',branch:'North',count:3,branches:[{name:'North',current:true,approved:false},{name:'South',current:false,approved:true}]};return PosnicPro.extensions.showDataTablePage('installation');});
    await page.getByRole('button',{name:'Update',exact:true}).click();
    await page.getByText(/Previous access could not be verified/).waitFor({timeout:5000});
    assert.equal(await page.getByText('New permission').count(),0);
    await page.getByText(/3 branches must approve/).waitFor({timeout:5000});
    await page.getByRole('alert').filter({hasText:/restore the current version/}).waitFor({timeout:5000});
    assert.equal(await page.evaluate(()=>pending),null);
    const inventory=page.getByRole('region',{name:'Affected installations'});
    const rows=inventory.getByRole('listitem');
    assert.deepEqual(await rows.allTextContents(),['North · This branch · Waiting for approval','South · Approved','1 other installation outside this view']);
    if(process.env.PRINT_EVIDENCE_DIR)await page.screenshot({path:path.join(process.env.PRINT_EVIDENCE_DIR,'Local-shared-update.png'),fullPage:true});
    await page.getByRole('button',{name:'Approve for this branch'}).click();
    await page.getByText(/Waiting for 1 more branch approval/).waitFor({timeout:5000});
    assert.equal(await rows.first().textContent(),'North · This branch · Approved');
    assert.equal(await page.evaluate(()=>activation.sharedPlan),'scope');
    await page.getByRole('button',{name:'Withdraw branch approval'}).click();
    await page.getByText(/Branch approval withdrawn/).waitFor({timeout:5000});
    assert.equal(await rows.first().textContent(),'North · This branch · Waiting for approval');
    assert.equal(await page.evaluate(()=>withdrawal.expectedRevision),4);
    await page.evaluate(()=>{pending=null;failUpdates=true;return PosnicPro.extensions.showDataTablePage();});
    await page.getByText(/Unable to check updates/).waitFor();
    assert.equal(await page.getByRole('link',{name:'Deliveries · 1.0.0'}).count(),1);
    const checks=await page.evaluate(()=>window.checks);
    await page.evaluate(()=>{manage=false;return PosnicPro.extensions.showDataTablePage();});
    assert.equal(await page.evaluate(()=>window.checks),checks,'restricted staff must not query management updates');
    assert.equal(await page.getByRole('button',{name:'View updates',exact:true}).count(),0);
    await page.evaluate(()=>{manage=true;window.testExtensions=[];return PosnicPro.extensions.showDataTablePage();});
    assert.equal(await page.evaluate(()=>window.checks),checks,'empty shop must skip the feed');
    assert.ok(await page.getByText('No extensions are enabled for this shop.').isVisible());
    assert.equal(await page.getByText(/Unable to check updates/).count(),0);
    await page.evaluate(()=>{window.testExtensions=[{id:'example.removed',displayName:'Removed app',version:'1.0.0',installed:false,enabled:false}];return PosnicPro.extensions.showDataTablePage();});
    assert.equal(await page.evaluate(()=>window.checks),checks,'removed packages must skip the feed');

    // A delayed directory response must not repopulate a closed review.
    await page.evaluate(async () => {
      const api = window.PosnicPro;
      let release;
      api.request = (params, done) => { release = done; };
      const view = api.extensions.showDataTablePage();
      window.branch = 'another';
      window.dispatchEvent(new Event('pageshow'));
      window.branch = 'shop-one';
      release({ canManage: false, extensions: [{id:'example.old',displayName:'Old branch',version:'1.0.0'}] });
      await view;
    });
    assert.equal(await page.getByText(/Old branch/).count(), 0);
    assert.ok(await reopen.isVisible());

});
