'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

test('header search resolves action wording, settings and role changes through the normal click path', () => {
  const frontend = path.resolve(__dirname, '../frontend');
  const read = (file) => fs.readFileSync(path.join(frontend, file), 'utf8');
  const dom = new JSDOM(
    read('layouts/header.html') + read('layouts/sidebar.html') + read('modules/settings_write.html'),
    { runScripts: 'outside-only', url: 'http://localhost/dashboard.html' },
  );
  const w = dom.window,
    d = w.document;
  const routes = [], posts = [];
  w.HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  w.HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
  };
  w.hasher = { setHash: (hash) => routes.push(hash) };
  w.PosnicPro = {
    local: { get: () => null },
    userACL: {
      sales: { write: true, read: true },
      customer: { write: true },
      receiving: { write: true },
      branch: { write: true },
      report: { read: true },
    },
    i18n: { t: (_, s) => s },
    get: (params, done) => {
      if (params.url === 'extensions/v1') done({extensions:[{
        id:'rewards', displayName:'Rewards', searchPages:[
          {target:'ledger', label:'Points history', keywords:['points ledger'], action:'open'},
          {target:'issue', label:'Issue points', keywords:['points'], action:'create'},
        ],
      }]});
    },
    post: (request) => posts.push(request),
  };
  w.eval(read('static/script/js/core/command-palette.js'));
  function matches(q) {
    d.getElementById('posnic-header-search').click();
    const input = d.getElementById('cmdk-input');
    input.value = q;
    input.dispatchEvent(new w.Event('input'));
    return [...d.querySelectorAll('#cmdk-list [role=option]')];
  }
  for (const verb of ['add', 'new', 'create'])
    for (const noun of ['sale', 'sales']) {
      matches(verb + ' ' + noun)[0].click();
      assert.equal(routes.at(-1), 'sales/new');
    }
  for (const [q, route] of [
    ['sales create', 'sales/new'],
    ['create a client', 'customers/new'],
    ['new purchase', 'receivings/new'],
    ['configure invoice', 'settings/invoices'],
    ['check cloud access', 'settings/cloudsync'],
  ]) {
    matches(q)[0].click();
    assert.equal(routes.at(-1), route);
  }
  for (const phrase of ['view sales','show sale','list the sales','sales view','open sales history']) {
    const rows = matches(phrase);
    assert.equal(rows.length,1,phrase);
    assert.match(rows[0].textContent,/Sales History/i);
    d.getElementById('cmdk-input').dispatchEvent(new w.KeyboardEvent('keydown',{key:'Enter'}));
    assert.equal(routes.at(-1),'sales');
  }
  for (const [phrase,label] of [['view sales report','Sales Report'],['view points ledger','Points history'],['add points','Issue points']]) {
    const rows = matches(phrase);
    assert.equal(rows.length,1,phrase);
    assert.ok(rows[0].textContent.includes(label),phrase);
    w.PosnicPro.palette.close();
  }
  assert.equal(matches('Books connection setup').length,0,'web must not offer local preparation');
  w.PosnicPro.palette.close();
  assert.equal(matches('Books cloud pairing').length,0);w.PosnicPro.palette.close();
  assert.equal(matches('Books transfers').length,0);w.PosnicPro.palette.close();
  assert.equal(matches('Collect sales for Books').length,0);w.PosnicPro.palette.close();
  w.electronAPI={};
  w.eval(read('static/script/js/modules/js/books-transfers.js'));const capacityRequests=[];const capacityView=w.createBooksTransfers({container:d.getElementById('books_transfers'),currentScope:()=>1,request:async(...args)=>{capacityRequests.push(args);return {type:'success',data:[]};}});
  for(const phrase of ['Books transfer storage','Books queue capacity','تخزين تحويلات بوكس']){const rows=matches(phrase);assert.equal(rows.length,1);rows[0].click();assert.equal(routes.at(-1),'settings/integrations');assert.ok(d.getElementById('books_transfer_capacity'));w.PosnicPro.palette.close();}for(const phrase of ['Save Books transfer evidence','Export Books transfer evidence','Check saved Books evidence','التحقق من الأدلة المحفوظة','حفظ أدلة التحويلات']){const rows=matches(phrase);assert.equal(rows.length,1);rows[0].click();assert.equal(routes.at(-1),'settings/integrations');assert.ok(d.getElementById('books_transfer_export'));w.PosnicPro.palette.close();}for(const phrase of ['Review Books queue retention','Recover Books cleanup','مراجعة الاحتفاظ بالقائمة']){const rows=matches(phrase);assert.equal(rows.length,1);rows[0].click();assert.equal(routes.at(-1),'settings/integrations');assert.ok(d.getElementById('books_transfer_retention'));w.PosnicPro.palette.close();}assert.equal(capacityRequests.length,0);

  w.PosnicPro.sales={_openDocId:'a'.repeat(24)};w.location.hash='#/sales/'+w.PosnicPro.sales._openDocId;
  assert.equal(matches('review sale for Books').length,1);matches('review sale for Books')[0].click();assert.equal(routes.at(-1),'sales/'+w.PosnicPro.sales._openDocId);
  w.PosnicPro.userACL.sales.read=false;assert.equal(matches('review sale for Books').length,0);w.PosnicPro.palette.close();w.PosnicPro.userACL.sales.read=true;
  w.location.hash='#/dashboard';assert.equal(matches('review sale for Books').length,0);w.PosnicPro.palette.close();

  for(const phrase of ['Collect sales for Books','automatic Books collection','جمع المبيعات لبوكس']){const rows=matches(phrase);assert.equal(rows.length,1);rows[0].click();assert.equal(routes.at(-1),'settings/integrations');assert.equal(d.getElementById('books_automatic_capture').tabIndex,-1);w.PosnicPro.palette.close();}
  w.PosnicPro.userACL.sales.read=false;assert.equal(matches('Collect sales for Books').length,0);w.PosnicPro.palette.close();w.PosnicPro.userACL.sales.read=true;
  assert.equal(matches('Automatic transfers').length,1);w.PosnicPro.palette.close();const manualTransfer=matches('Books transfers').find(row=>row.textContent.includes('Books transfers'));assert.ok(manualTransfer);manualTransfer.click();assert.equal(routes.at(-1),'settings/integrations');assert.equal(d.getElementById('books_transfers').tabIndex,-1);
  w.PosnicPro.userACL.sales.read=false;assert.equal(matches('Books transfers').length,0);w.PosnicPro.palette.close();w.PosnicPro.userACL.sales.read=true;
  for(const phrase of ['Books cloud pairing','pair Books cloud','دعوة بوكس السحابي']){
    const rows=matches(phrase);assert.equal(rows.length,1,phrase);rows[0].click();
    assert.equal(routes.at(-1),'settings/integrations');assert.equal(d.getElementById('books_cloud_pairing').tabIndex,-1);
  }
  for(const phrase of ['Books connection setup','prepare Books connection','ربط بوكس']) {
    const rows=matches(phrase);
    assert.equal(rows.length,1,phrase);
    d.getElementById('cmdk-input').dispatchEvent(new w.KeyboardEvent('keydown',{key:'Enter'}));
    assert.equal(routes.at(-1),'settings/integrations');
    assert.equal(d.getElementById('books_installation_setup').tabIndex,-1);
  }
  assert.ok(posts.every(request=>request.url==='search/history'),'search navigation must not prepare the installation');
  w.PosnicPro.i18n.t=(key,fallback)=>key==='lang_books_connection_setup'?'إعداد الاتصال ببوكس':fallback;
  assert.ok(matches('إعداد بوكس')[0].textContent.includes('إعداد الاتصال ببوكس'));
  w.PosnicPro.palette.close();
  w.PosnicPro.userACL.branch.write=false;
  assert.equal(matches('Save Books transfer evidence').length,0);w.PosnicPro.palette.close();assert.equal(matches('Review Books queue retention').length,0);w.PosnicPro.palette.close();assert.equal(matches('Books transfer storage').length,0);w.PosnicPro.palette.close();
  assert.equal(matches('Collect sales for Books').length,0);w.PosnicPro.palette.close();
  assert.equal(matches('Books cloud pairing').length,0);w.PosnicPro.palette.close();
  assert.equal(matches('Books connection setup').length,0,'revoked permission must hide setup');
  w.PosnicPro.palette.close();
  w.PosnicPro.userACL.branch.write=true;
  assert.ok(matches('measurement id').some((r) => /Measurement id/i.test(r.textContent)));
  w.PosnicPro.palette.close();
  w.PosnicPro.userACL.sales.write = false;
  assert.equal(matches('new sales').length, 0);
  w.PosnicPro.userACL.branch.write = false;
  w.PosnicPro.palette.close();
  const restricted = matches('check cloud access').map(row => row.textContent);
  assert.ok(!restricted.some(label => /Cloud Sync/i.test(label)), restricted.join(', '));
  dom.window.close();
});

test('saved deletion search opens read-only sales control and respects access',async()=>{
 const read=file=>fs.readFileSync(path.resolve(__dirname,'../frontend',file),'utf8');
 const dom=new JSDOM(read('layouts/header.html')+'<button id="sales_deletion_history">Review</button>',{runScripts:'outside-only',url:'http://localhost/dashboard.html'});
 const w=dom.window,d=w.document;let opened=0;
 w.HTMLDialogElement.prototype.showModal=function(){this.setAttribute('open','');};w.HTMLDialogElement.prototype.close=function(){this.removeAttribute('open');};
 const button=d.getElementById('sales_deletion_history');button.onclick=()=>opened++;button.getClientRects=()=>[{}];button.scrollIntoView=()=>{};
 w.hasher={setHash:hash=>{w.location.hash='#/'+hash;}};
 w.PosnicPro={local:{get:()=>null},userACL:{sales:{read:true,delete:true}},i18n:{t:(_,fallback)=>fallback},get:()=>{},post:()=>{}};
 w.eval(read('static/script/js/core/command-palette.js'));
 const matches=()=>{d.getElementById('posnic-header-search').click();const input=d.getElementById('cmdk-input');input.value='Saved deletion requests';input.dispatchEvent(new w.Event('input'));return [...d.querySelectorAll('#cmdk-list [role=option]')];};
 try{assert.equal(matches().length,1);matches()[0].click();await new Promise(r=>setTimeout(r,120));assert.equal(opened,1);assert.equal(w.location.hash,'#/sales');
  w.PosnicPro.userACL.sales.delete=false;assert.equal(matches().length,0);
 }finally{w.close();}
});

test('saved wallet search opens read-only sales control and respects access',async()=>{
 const read=file=>fs.readFileSync(path.resolve(__dirname,'../frontend',file),'utf8');
 const dom=new JSDOM(read('layouts/header.html')+'<button id="customer_wallet_history">Review</button>',{runScripts:'outside-only',url:'http://localhost/dashboard.html'});
 const w=dom.window,d=w.document;let opened=0;
 w.HTMLDialogElement.prototype.showModal=function(){this.setAttribute('open','');};w.HTMLDialogElement.prototype.close=function(){this.removeAttribute('open');};
 const button=d.getElementById('customer_wallet_history');button.onclick=()=>opened++;button.getClientRects=()=>[{}];button.scrollIntoView=()=>{};
 w.hasher={setHash:hash=>{w.location.hash='#/'+hash;}};
 w.PosnicPro={local:{get:()=>null},userACL:{customer:{read:true,write:true}},i18n:{t:(_,fallback)=>fallback},get:()=>{},post:()=>{}};
 w.location.hash='#/customers/aaaaaaaaaaaaaaaaaaaaaaaa';
 w.eval(read('static/script/js/core/command-palette.js'));
 const matches=()=>{d.getElementById('posnic-header-search').click();const input=d.getElementById('cmdk-input');input.value='Saved wallet settlements';input.dispatchEvent(new w.Event('input'));return [...d.querySelectorAll('#cmdk-list [role=option]')];};
 try{assert.equal(matches().length,1);matches()[0].click();await new Promise(r=>setTimeout(r,120));assert.equal(opened,1);assert.equal(w.location.hash,'#/customers/aaaaaaaaaaaaaaaaaaaaaaaa');
  w.PosnicPro.userACL.customer.write=false;assert.equal(matches().length,0);
 }finally{w.close();}
});

test('original wallet recovery opens read-only customer control and respects access',async()=>{
 const read=file=>fs.readFileSync(path.resolve(__dirname,'../frontend',file),'utf8');
 const dom=new JSDOM(read('layouts/header.html')+'<button id="customer_wallet_entry_recovery">Review</button>',{runScripts:'outside-only',url:'http://localhost/dashboard.html'});
 const w=dom.window,d=w.document;let opened=0;
 w.HTMLDialogElement.prototype.showModal=function(){this.setAttribute('open','');};w.HTMLDialogElement.prototype.close=function(){this.removeAttribute('open');};
 const button=d.getElementById('customer_wallet_entry_recovery');button.onclick=()=>opened++;button.getClientRects=()=>[{}];button.scrollIntoView=()=>{};
 w.hasher={setHash:hash=>{w.location.hash='#/'+hash;}};
 w.PosnicPro={local:{get:()=>null},userACL:{customer:{read:true,write:true}},i18n:{t:(_,fallback)=>fallback},get:()=>{},post:()=>{}};
 w.location.hash='#/customers/aaaaaaaaaaaaaaaaaaaaaaaa';
 w.eval(read('static/script/js/core/command-palette.js'));
 const matches=()=>{d.getElementById('posnic-header-search').click();const input=d.getElementById('cmdk-input');input.value='Original wallet entry';input.dispatchEvent(new w.Event('input'));return [...d.querySelectorAll('#cmdk-list [role=option]')];};
 try{assert.equal(matches().length,1);matches()[0].click();await new Promise(r=>setTimeout(r,120));assert.equal(opened,1);assert.equal(w.location.hash,'#/customers/aaaaaaaaaaaaaaaaaaaaaaaa');
  w.PosnicPro.userACL.customer.write=false;assert.equal(matches().length,0);
 }finally{w.close();}
});

test('connector backup search opens its owner-only desktop control without submitting',async()=>{
 const read=file=>fs.readFileSync(path.resolve(__dirname,'../frontend',file),'utf8');
 const dom=new JSDOM(read('layouts/header.html')+'<button id="books_connector_backup">Backup</button>',{runScripts:'outside-only',url:'http://localhost/dashboard.html'}),w=dom.window,d=w.document;let opened=0,role='admin';
 w.HTMLDialogElement.prototype.showModal=function(){this.setAttribute('open','');};w.HTMLDialogElement.prototype.close=function(){this.removeAttribute('open');};
 const button=d.getElementById('books_connector_backup');button.onclick=()=>opened++;button.getClientRects=()=>[{}];button.scrollIntoView=()=>{};
 w.hasher={setHash:hash=>{w.location.hash='#/'+hash;}};w.electronAPI={};
 w.PosnicPro={local:{get:key=>key==='usertype'?role:null},userACL:{sales:{read:true},branch:{write:true}},i18n:{t:(_,fallback)=>fallback},get:()=>{},post:request=>{assert.equal(request.url,'search/history');}};
 w.eval(read('static/script/js/core/command-palette.js'));
 const matches=()=>{d.getElementById('posnic-header-search').click();const input=d.getElementById('cmdk-input');input.value='Save Books connector backup';input.dispatchEvent(new w.Event('input'));return [...d.querySelectorAll('#cmdk-list [role=option]')];};
 try{assert.ok(matches().length>=1);assert.equal(matches()[0].textContent,'Save Books connector backupSettings');matches()[0].click();await new Promise(r=>setTimeout(r,120));assert.equal(opened,1);assert.equal(w.location.hash,'#/settings/integrations');role='cashier';assert.equal(matches().length,0);role='admin';delete w.electronAPI;assert.equal(matches().length,0);}finally{w.close();}
});

test('legacy scope search expands the backup panel before opening confirmation',async()=>{
 const read=file=>fs.readFileSync(path.resolve(__dirname,'../frontend',file),'utf8');
 const dom=new JSDOM(read('layouts/header.html')+'<details id="outer-backup"><details><summary id="books_backup_scope">Confirm shop</summary></details></details>',{runScripts:'outside-only',url:'http://localhost/dashboard.html'}),w=dom.window,d=w.document;let opened=0,role='admin';
 w.HTMLDialogElement.prototype.showModal=function(){this.setAttribute('open','');};w.HTMLDialogElement.prototype.close=function(){this.removeAttribute('open');};
 const button=d.getElementById('books_backup_scope');button.onclick=()=>opened++;button.getClientRects=()=>[{}];button.scrollIntoView=()=>{};
 w.hasher={setHash:hash=>{w.location.hash='#/'+hash;}};w.electronAPI={};
 w.PosnicPro={local:{get:key=>key==='usertype'?role:null},userACL:{sales:{read:true},branch:{write:true}},i18n:{t:(_,fallback)=>fallback},get:()=>{},post:request=>{assert.equal(request.url,'search/history');}};
 w.eval(read('static/script/js/core/command-palette.js'));
 const matches=()=>{d.getElementById('posnic-header-search').click();const input=d.getElementById('cmdk-input');input.value='Confirm Books backup shop';input.dispatchEvent(new w.Event('input'));return [...d.querySelectorAll('#cmdk-list [role=option]')];};
 try{assert.equal(matches().length,1);matches()[0].click();await new Promise(r=>setTimeout(r,120));assert.equal(opened,1);assert.equal(d.getElementById('outer-backup').open,true);assert.equal(w.location.hash,'#/settings/integrations');role='cashier';assert.equal(matches().length,0);role='admin';delete w.electronAPI;assert.equal(matches().length,0);}finally{w.close();}
});

test('recovery search opens review without submitting and respects owner and desktop gates',async()=>{
 const read=file=>fs.readFileSync(path.resolve(__dirname,'../frontend',file),'utf8');
 const dom=new JSDOM(read('layouts/header.html')+'<details id="outer-backup"><details><summary id="books_connector_recovery">Confirm shop</summary></details></details>',{runScripts:'outside-only',url:'http://localhost/dashboard.html'}),w=dom.window,d=w.document;let opened=0,role='admin';
 w.HTMLDialogElement.prototype.showModal=function(){this.setAttribute('open','');};w.HTMLDialogElement.prototype.close=function(){this.removeAttribute('open');};
 const button=d.getElementById('books_connector_recovery');button.onclick=()=>opened++;button.getClientRects=()=>[{}];button.scrollIntoView=()=>{};
 w.hasher={setHash:hash=>{w.location.hash='#/'+hash;}};w.electronAPI={};
 w.PosnicPro={local:{get:key=>key==='usertype'?role:null},userACL:{sales:{read:true},branch:{write:true}},i18n:{t:(_,fallback)=>fallback},get:()=>{},post:request=>{assert.equal(request.url,'search/history');}};
 w.eval(read('static/script/js/core/command-palette.js'));
 const matches=(query='Recover Books connection')=>{d.getElementById('posnic-header-search').click();const input=d.getElementById('cmdk-input');input.value=query;input.dispatchEvent(new w.Event('input'));return [...d.querySelectorAll('#cmdk-list [role=option]')].filter(row=>row.textContent.includes('Recover Books connection'));};
 try{for(const phrase of ['Review Books recovery coverage','Find Books recovery coverage confirmation','مراجعة نطاق استعادة بوكس'])assert.equal(matches(phrase).length,1);assert.equal(matches('Approve replacement Books connection').length,1);assert.equal(matches('Check saved Books approval').length,1);assert.equal(matches('Prepare replacement Books connection').length,1);assert.equal(matches('Check prepared Books connection').length,1);assert.equal(matches('تجهيز اتصال بوكس بديل').length,1);assert.equal(matches('Compare Books backup').length,1);assert.equal(matches('Sign in to Books recovery').length,1);assert.equal(matches('Check pending Books transfers').length,1);assert.equal(matches('Update Books recovery copy').length,1);assert.equal(matches('Compare updated Books copy').length,1);assert.equal(matches('التحقق من التحويلات المعلقة').length,1);assert.equal(matches().length,1);matches()[0].click();await new Promise(r=>setTimeout(r,120));assert.equal(opened,1);assert.equal(d.getElementById('outer-backup').open,true);assert.equal(w.location.hash,'#/settings/integrations');role='cashier';assert.equal(matches().length,0);role='admin';delete w.electronAPI;assert.equal(matches().length,0);}finally{w.close();}
});
