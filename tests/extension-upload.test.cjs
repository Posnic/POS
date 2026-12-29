const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),{JSDOM}=require('jsdom');
test('queued installation explains a real restart instead of closing to tray', async () => {
  const dom = new JSDOM(fs.readFileSync('frontend/modules/extensions.html', 'utf8'), {runScripts:'outside-only', url:'https://example.test'});
  const w = dom.window;
  try {
    w.$ = () => ({hide(){}, show(){}});
    let queueStatus;
    w.PosnicPro = {HideSideBarModal(){}, local:{get:()=> 'branch'}, request(p,ok){
      ok(p.url.endsWith('/installation/status')
        ? {available:true,busy:true,queueStatus,pending:{id:'example.test',version:'1.0.0'}}
        : {canManage:true,extensions:[]});
    }};
    w.eval(fs.readFileSync('frontend/static/script/js/modules/js/extensions.js','utf8'));
    await w.PosnicPro.extensions.showDataTablePage('installation');
    await new Promise(r=>setImmediate(r));
    const text = w.document.getElementById('extensions_content').textContent;
    assert.match(text, /choose Restart App/);
    assert.match(text, /Clicking X only hides Posnic/);
    assert.doesNotMatch(text, /close Posnic and reopen/);
    for (const [hold,expected] of [
      ['waiting-network',/Waiting for assignment confirmation/],
      ['waiting-kit',/Restore a valid signed kit/],
      ['waiting-setup',/Finish setting up this till/],
      ['waiting-checkout',/Resolve pending payments before restarting/],
    ]) {
      queueStatus=hold;
      await w.PosnicPro.extensions.showDataTablePage('installation');
      const message=w.document.getElementById('extensions_content').textContent;
      assert.match(message,expected);
      assert.doesNotMatch(message,/ready to install/);
    }
    w.PosnicPro.i18n = { t: (key, fallback) => key === 'lang_extension_checkout_pending' ? 'تحقق من الدفع' : fallback };
    w.document.documentElement.dir = 'rtl';
    await w.PosnicPro.extensions.showDataTablePage('installation');
    assert.match(w.document.getElementById('extensions_content').textContent, /تحقق من الدفع/);
    assert.ok([...w.document.querySelectorAll('button')].some(b=>b.textContent==='Cancel queued installation' && !b.disabled));
  } finally {w.close();}
});
test('upload requires a valid selection and verification precedes activation',async()=>{const dom=new JSDOM(fs.readFileSync('frontend/modules/extensions.html','utf8'),{runScripts:'outside-only',url:'https://example.test'}),w=dom.window;try{w.$=()=>({hide(){},show(){}});let stages=0,activations=0,activation;w.PosnicPro={HideSideBarModal(){},local:{get:()=> 'branch'},request(p,ok){if(p.url.endsWith('/installation/status'))ok({available:true});else if(p.url.endsWith('/stage')){stages++;ok({id:'example.test',version:'1.0.0',packageDigest:'package-digest',accessRevision:2,accessReview:{digest:'policy-digest',permissions:[{id:'orders.read',label:'Read orders',purpose:'Display saved orders',required:true},{id:'orders.split',label:'Split orders',purpose:'Create separate parcels',required:false}],destinations:[]}});}else if(p.url.endsWith('/activate')){activations++;activation=JSON.parse(p.data);ok({});}else ok({canManage:true,extensions:[]});}};w.eval(fs.readFileSync('frontend/static/script/js/modules/js/extensions.js','utf8'));await w.PosnicPro.extensions.showDataTablePage('installation');await new Promise(r=>setImmediate(r));const input=w.document.querySelector('input[type=file]'),button=[...w.document.querySelectorAll('button')].find(b=>b.textContent==='Verify package');assert.ok(button.disabled);assert.equal(input.closest('.px-upload-area').querySelector('label').control,input);assert.equal(input.closest('section').id,'px-upload');assert.equal(input.closest('.px-installer').style.maxWidth,'none');assert.equal(input.closest('details'),null);const choose=(name,size)=>{Object.defineProperty(input,'files',{configurable:true,value:name?[{name,size}]:[]});input.dispatchEvent(new w.Event('change'));};choose('bad.txt',30);assert.ok(button.disabled);choose('empty.zip',0);assert.ok(button.disabled);choose('large.zip',25*1024*1024);assert.ok(button.disabled);choose('valid.ZIP',100);assert.equal(button.disabled,false);await button.onclick();assert.equal(stages,1);assert.equal(activations,0);assert.equal(button.textContent,'Apply on next restart');assert.ok(input.disabled);const choices=[...w.document.querySelectorAll('input[type=checkbox]')];assert.equal(choices.length,2);assert.equal(choices[0].checked,true);assert.equal(choices[0].disabled,true);assert.equal(choices[1].checked,false);await button.onclick();assert.equal(activations,1);assert.deepEqual(activation.approval,{packageDigest:'package-digest',policyDigest:'policy-digest',expectedRevision:2,permissions:['orders.read']});}finally{w.close();}});
