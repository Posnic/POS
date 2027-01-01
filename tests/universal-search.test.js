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
