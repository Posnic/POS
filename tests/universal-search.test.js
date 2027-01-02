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
  const routes = [];
  w.HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  w.HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
  };
  w.hasher = { setHash: (hash) => routes.push(hash) };
  w.PosnicPro = { authority: require('./helpers/ui-authority'),
    local: { get: key => key === 'branch_id_set' ? '1234567890abcdef12345678' : null },
    userACL: {
      sales: { write: true },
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
    post: () => {},
  };
  w.eval(read('static/script/js/core/command-palette.js'));
  function matches(q) {
    d.getElementById('posnic-header-search').click();
    const input = d.getElementById('cmdk-input');
    input.value = q;
    input.dispatchEvent(new w.Event('input'));
    return [...d.querySelectorAll('#cmdk-list [role=option]')];
  }
  const registerMatches = () => matches('till drawer').filter(row => row.textContent.includes('Cash Register'));
  w.PosnicPro.userACL.sales.read = true;
  let cashRegister = false;
  w.PosnicPro.registers = {canShowPane: () => cashRegister};
  assert.equal(registerMatches().length, 0);
  w.PosnicPro.palette.close();
  cashRegister = true;
  assert.equal(registerMatches().length, 1);
  w.PosnicPro.palette.close();
  delete w.PosnicPro.userACL.sales.read;
  d.getElementById('manage_li_cashregister').hidden = true;
  assert.equal(registerMatches().length, 0);
  w.PosnicPro.palette.close();
  d.getElementById('manage_li_cashregister').hidden = false;
  delete w.PosnicPro.registers;
  const display = () => matches('second screen').find(row => row.textContent.includes('Customer Display'));
  const previousOpen = w.open;
  let opened;
  w.open = url => { opened = url; };
  const catalog = () => matches('catalogue').find(row => row.textContent.includes('Catalog Display'));
  w.PosnicPro.userACL.plan = {read: false};
  assert.equal(catalog(), undefined);
  w.PosnicPro.palette.close();
  w.PosnicPro.userACL.plan.read = true;
  catalog().click();
  assert.equal(opened, 'customersearch.html');
  w.PosnicPro.userACL.plan.read = false;
  assert.equal(catalog(), undefined);
  w.PosnicPro.palette.close();
  w.BroadcastChannel = class {};
  assert.equal(display(), undefined);
  w.PosnicPro.palette.close();
  d.documentElement.dataset.receiptDemo = 'true';
  const returns = () => matches('cash refund').find(row => row.textContent.includes('Return items'));
  w.PosnicPro.posCan = action => action === 'refund';
  assert.equal(returns(), undefined);
  w.PosnicPro.palette.close();
  w.PosnicPro.userACL.sales.read = true;
  returns().click();
  assert.equal(opened, 'keyboard-sale.html#return');
  w.PosnicPro.posCan = () => false;
  assert.equal(returns(), undefined);
  w.PosnicPro.palette.close();
  delete w.PosnicPro.posCan;
  delete w.PosnicPro.userACL.sales.read;
  display().click();
  assert.equal(opened, 'keyboard-sale.html#customer-display');
  w.PosnicPro.userACL.sales.write = false;
  assert.equal(display(), undefined);
  w.PosnicPro.palette.close();
  w.PosnicPro.userACL.sales.write = true;
  delete d.documentElement.dataset.receiptDemo;
  w.open = previousOpen;
  const originalGet = w.PosnicPro.local.get;
  let enabled = true;
  let country = 'India';
  w.PosnicPro.local.get = key => key === 'general_settings' ? JSON.stringify({module_tax_enable:enabled}) :
    key === 'country_setting' ? country : originalGet(key);
  const hasReport = (query, name) => {
    const visible = matches(query).some(row => row.textContent.includes(name));
    w.PosnicPro.palette.close();
    return visible;
  };
  assert.ok(hasReport('GSTR-2B','Tax Summary'));
  assert.ok(!hasReport('GST 2.0','GST 2.0 Readiness'));
  w.PosnicPro.userACL.sales.read = true;
  assert.ok(hasReport('GST 2.0','GST 2.0 Readiness'));
  country = 'US';
  assert.ok(!hasReport('GST 2.0','GST 2.0 Readiness'));
  country = 'India';
  enabled = false;
  assert.ok(!hasReport('Tax Summary','Tax Summary'));
  assert.ok(!hasReport('GST 2.0','GST 2.0 Readiness'));
  enabled = true;
  w.PosnicPro.userACL.report.read = false;
  assert.ok(!hasReport('Tax Summary','Tax Summary'));
  assert.ok(!hasReport('GST 2.0','GST 2.0 Readiness'));
  w.PosnicPro.userACL.report.read = true;
  delete w.PosnicPro.userACL.sales.read;
  w.PosnicPro.local.get = originalGet;
  d.body.insertAdjacentHTML('beforeend','<select id="receipt-output-colour"></select>');
  assert.ok(matches('Receipt colour').some(row=>row.textContent.includes('Receipt colour')));
  w.PosnicPro.palette.close();
  w.PosnicPro.userACL.branch.write=false;
  assert.ok(!matches('Receipt colour').some(row=>row.textContent.includes('Receipt colour')));
  w.PosnicPro.palette.close();
  w.PosnicPro.userACL.branch.write=true;
  for (const verb of ['add', 'new', 'create'])
    for (const noun of ['sale', 'sales']) {
      matches(verb + ' ' + noun)[0].click();
      assert.equal(routes.at(-1), 'sales/new');
    }
  w.PosnicPro.shiftWidget = { _setting: key => key === 'sales_team_enable' };
  const incentives = () => matches('incentive plans').find(row=>row.textContent.includes('Incentive plans'));
  assert.equal(incentives(), undefined);
  w.PosnicPro.palette.close();
  w.PosnicPro.userACL.user = {write:true};
  incentives().click();
  assert.equal(routes.at(-1), 'settings/salesteam');
  matches('Sales Team monthly report')[0].click();
  assert.equal(routes.at(-1), 'settings/salesteamreport');
  w.PosnicPro.shiftWidget._setting = () => false;
  assert.equal(incentives(), undefined);
  w.PosnicPro.palette.close();
  delete w.PosnicPro.userACL.user;
  w.PosnicPro.desktopSettings = { canManageMaintenance: () => true };
  matches('technician access')[0].click();
  assert.equal(routes.at(-1), 'settings/systemstatus');
  w.PosnicPro.desktopSettings.canManageMaintenance = () => false;
  assert.ok(!matches('technician access').some(row => row.textContent.includes('Manage maintenance access')));
  for (const [q, route] of [
    ['sales create', 'sales/new'],
    ['create a client', 'customers/new'],
    ['new purchase', 'receivings/new'],
    ['number format', 'branches/1234567890abcdef12345678/edit'],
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
  for (const phrase of ['Purchase correction limit', 'Spoilage correction limit', 'Sales return limit']) {
    assert.ok(matches(phrase).some((r) => r.textContent.includes(phrase)), phrase);
    w.PosnicPro.palette.close();
  }
  assert.ok(matches('measurement id').some((r) => /Measurement id/i.test(r.textContent)));
  w.PosnicPro.palette.close();
  w.PosnicPro.userACL.sales.write = false;
  assert.equal(matches('new sales').length, 0);
  w.PosnicPro.userACL.branch.write = false;
  w.PosnicPro.palette.close();
  assert.ok(!matches('number format').some(row => row.textContent.includes('Number format')));
  w.PosnicPro.palette.close();
  const restricted = matches('check cloud access').map(row => row.textContent);
  assert.ok(!restricted.some(label => /Cloud Sync/i.test(label)), restricted.join(', '));
  dom.window.close();
});

test('label designer is discoverable from All and Inventory only with item read access', async()=>{
  const root=path.resolve(__dirname,'../frontend');
  const dom=new JSDOM(fs.readFileSync(path.join(root,'layouts/header.html'),'utf8')+'<div id="view_print_lable"></div>',{runScripts:'outside-only',url:'https://example.test/dashboard.html'});
  const w=dom.window,d=w.document;let opened=0;
  w.HTMLDialogElement.prototype.showModal=function(){this.setAttribute('open','');};
  w.HTMLDialogElement.prototype.close=function(){this.removeAttribute('open');};
  w.hasher={setHash:hash=>{w.location.hash='#/'+hash;}};
  w.PosnicShelfLabels={open:()=>opened++};
  w.PosnicPro={ authority: require('./helpers/ui-authority'),local:{get:()=>null},userACL:{item:{read:true}},i18n:{t:(_,fallback)=>fallback},get:()=>{},post:()=>{}};
  w.eval(fs.readFileSync(path.join(root,'static/script/js/core/command-palette.js'),'utf8'));
  const search=()=>{d.getElementById('posnic-header-search').click();const input=d.getElementById('cmdk-input');input.value='QR label';input.dispatchEvent(new w.Event('input'));return [...d.querySelectorAll('#cmdk-list [role=option]')];};
  let rows=search();assert.equal(rows.length,1);assert.match(rows[0].textContent,/Print shelf/);
  rows[0].click();await new Promise(r=>setTimeout(r,250));assert.equal(opened,1);assert.equal(w.location.hash,'#/items');
  w.PosnicPro.userACL.item.read=false;rows=search();assert.equal(rows.length,0);
  dom.window.close();
});
test('Assist fields do not become create links from the header Add menu', () => {
  const dom = new JSDOM('<nav class="vertical-menu"><a href="#/branches" data-module="branch" data-access="read">Branches</a></nav><nav class="add_dropdown"><a href="#/branches/new" data-module="branch" data-access="write">Branch</a><a href="#/users/new" data-module="user" data-access="write">Employee</a></nav>', {runScripts:'outside-only',url:'https://shop.example/dashboard.html'});
  try {
    const w=dom.window;
    w.PosnicPro={branches:{showAdd(){}},userACL:{user:{read:true,write:true},branch:{read:true,write:true}},authority:{installationOwner:()=>false},local:{get:()=>null}};
    w.eval(fs.readFileSync(path.join(__dirname,'../frontend/static/script/js/core/command-palette.js'),'utf8'));
    const answer=w.document.createElement('div');
    const links=text=>{
      answer.textContent=text;
      w.PosnicPro.palette.linkPageMentions(answer);
      assert.equal(answer.textContent,text);
      return Array.from(answer.querySelectorAll('a'),a=>a.hash);
    };
    assert.deepEqual(links('Open Employees → Edit → Choose Branch. Select Employee.'),['#/users']);
    assert.deepEqual(links('Open Add Branch or Add Employee.'),['#/branches/new','#/users/new']);
    w.PosnicPro.userACL.branch.write=false;
    assert.deepEqual(links('Open Add Branch.'),[]);
  } finally {dom.window.close();}
});

test('Inventory logs links to the permitted ledger without falling back to the Inventory report', () => {
  const dom = new JSDOM('<nav class="vertical-menu"><a href="#/itemreport" data-module="report" data-access="read">Inventory</a></nav>', {runScripts:'outside-only',url:'https://shop.example/dashboard.html'});
  try {
    const w = dom.window;
    w.PosnicPro = {userACL:{report:{read:true},branch:{write:true}},authority:{installationOwner:()=>false},local:{get:()=>null}};
    w.eval(fs.readFileSync(path.join(__dirname,'../frontend/static/script/js/core/command-palette.js'),'utf8'));
    const answer=w.document.createElement('div');
    const text='Open Inventory logs. Check Inventory Logs, then open Inventory.';
    for (const write of [true,false]) {
      w.PosnicPro.userACL.branch.write=write;
      answer.textContent=text;
      w.PosnicPro.palette.linkPageMentions(answer);
      assert.equal(answer.textContent,text);
      assert.deepEqual([...answer.querySelectorAll('a')].map(a=>a.hash),
        write?['#/stocklogs','#/stocklogs','#/itemreport']:['#/itemreport']);
    }
  } finally { dom.window.close(); }
});

test('Assist links names to permitted POS pages while preserving the exact reply text', () => {
  const dom = new JSDOM('', {runScripts:'outside-only',url:'https://shop.example/dashboard.html'});
  try {
    const w = dom.window;
    w.PosnicPro = {userACL:{sales:{read:true,write:true}},local:{get:()=>null}};
    w.eval(fs.readFileSync(path.join(__dirname,'../frontend/static/script/js/core/command-palette.js'),'utf8'));
    const answer=w.document.createElement('div');
    const text='1. Open Sales \u2192 New Sale.\n2. Find the saved bill in Sales History. Your sales today. <b>text</b>';
    answer.textContent=text;
    w.PosnicPro.palette.linkPageMentions(answer);
    assert.deepEqual([...answer.querySelectorAll('a')].map(a=>a.hash),['#/sales/new','#/sales']);
    assert.equal(answer.textContent,text);
    assert.equal(answer.querySelector('b'),null);
    answer.textContent='Open Low Stock to see items in this branch.';
    w.PosnicPro.palette.linkPageMentions(answer);
    assert.equal(answer.querySelector('a'),null);
    w.PosnicPro.userACL={item:{read:true}};
    w.PosnicPro.palette.linkPageMentions(answer);
    const tab=JSDOM.fragment(fs.readFileSync(path.join(__dirname,'../frontend/modules/inventoryCounts.html'),'utf8'))
      .querySelector('[data-count-view="lowstock"]');
    assert.equal(answer.querySelector('a').hash,tab.getAttribute('href'));
    const denied='Ask your shop admin for access to Low Stock.';
    answer.textContent=denied;
    w.PosnicPro.palette.linkPageMentions(answer);
    assert.equal(answer.textContent,denied);
    assert.equal(answer.querySelector('a'),null);
    w.PosnicPro.userACL={};
    answer.textContent=text;
    w.PosnicPro.palette.linkPageMentions(answer);
    assert.equal(answer.querySelector('a'),null);
  } finally {dom.window.close();}
});

test('Cash Book actions use the visible recording page and never fall back to the Money report', () => {
  const dom = new JSDOM('<nav class="vertical-menu"><a href="#/settings/cashbook" data-module="expense" data-access="read||write||delete">Cash Book</a><a href="#/paymentreport" data-module="report" data-access="read">Money</a></nav>', {runScripts:'outside-only',url:'https://shop.example/dashboard.html'});
  try {
    const w = dom.window;
    w.PosnicPro = {userACL:{expense:{write:true},report:{read:true}},local:{get:()=>null}};
    w.eval(fs.readFileSync(path.join(__dirname,'../frontend/static/script/js/core/command-palette.js'),'utf8'));
    function links() {
      const answer=w.document.createElement('div');
      const text='Open Cash Book. Choose Money Out or Money In. Open Money. Count the money in your drawer.';
      answer.textContent=text;
      w.PosnicPro.palette.linkPageMentions(answer);
      assert.equal(answer.textContent,text);
      return [...answer.querySelectorAll('a')].map(a=>a.hash);
    }
    assert.deepEqual(links(),['#/settings/cashbook','#/settings/cashbook','#/settings/cashbook','#/paymentreport']);
    w.PosnicPro.userACL.expense.write=false;
    assert.deepEqual(links(),['#/paymentreport']);
    w.PosnicPro.userACL.expense.read=true;
    w.document.querySelector('nav a').hidden=true;
    assert.deepEqual(links(),['#/paymentreport']);
  } finally {dom.window.close();}
});

test('Assist keeps matching menu and settings labels separate on permission changes',()=>{
  const dom=new JSDOM('<nav class="vertical-menu"><a href="#/invoices" data-module="sales" data-access="read||write">Invoices</a><a href="#/settings/invoices" data-module="branch" data-access="write">Invoices</a></nav>',{runScripts:'outside-only',url:'https://shop.example/dashboard.html'});
  try {
    const w=dom.window;
    w.PosnicPro={authority:{installationOwner:()=>false},userACL:{sales:{read:true},branch:{write:true}},local:{get:()=>null}};
    w.eval(fs.readFileSync(path.join(__dirname,'../frontend/static/script/js/core/command-palette.js'),'utf8'));
    const answer=w.document.createElement('div');
    const text='Open Invoices from the POS menu.\nOpen Settings → Invoices.';
    for(const [sales,settings,urls] of [[true,true,['#/invoices','#/settings/invoices']],[true,false,['#/invoices']],[false,true,['#/settings/invoices']],[false,false,[]]]){
      w.PosnicPro.userACL.sales.read=sales;
      w.PosnicPro.userACL.branch.write=settings;
      answer.textContent=text;
      w.PosnicPro.palette.linkPageMentions(answer);
      assert.equal(answer.textContent,text);
      assert.deepEqual([...answer.querySelectorAll('a')].map(a=>a.hash),urls);
    }
  }finally{dom.window.close();}
});

test('Cash Book exposes one write-gated New action even with the embedded heading and empty table hidden', () => {
  const settings = fs.readFileSync(path.join(__dirname, '../frontend/modules/settings_write.html'), 'utf8');
  const ledger = settings.slice(settings.indexOf('<div class="config-embedded-page" id="expenses">'), settings.indexOf('id="expense_import"'));
  const dom = new JSDOM(ledger);
  try {
    const actions = dom.window.document.querySelectorAll('#expenses a[href="#/expenses/new"]');
    assert.equal(actions.length, 1);
    assert.equal(actions[0].closest('.breadcrumbbar, .expense_header, [hidden]'), null);
    assert.equal(actions[0].dataset.module, 'expense');
    assert.equal(actions[0].dataset.access, 'write');
    assert.match(actions[0].getAttribute('onclick'), /addExpensesButton/);
  } finally { dom.window.close(); }
});
