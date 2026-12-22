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
  let receiptFields;
  w.PosnicPro = { authority: require('./helpers/ui-authority'),
    local: { get: key => key === 'branch_id_set' ? '1234567890abcdef12345678' : null },
    userACL: {
      sales: { write: true, delete: true },
      customer: { write: true },
      receiving: { write: true },
      branch: { write: true },
      report: { read: true },
    },
    i18n: { t: (_, s) => s },
    get: (params, done) => {
      if (params.url === 'search/history' && receiptFields) done({data:{events:[],records:[],receiptFields}});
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
  d.body.insertAdjacentHTML('beforeend','<select id="receipt-output-colour"></select>');
  assert.ok(matches('Receipt colour').some(row=>row.textContent.includes('Receipt colour')));
  w.PosnicPro.palette.close();
  for (const phrase of ['receipt designer', 'receipt font size', 'receipt heading', 'receipt blocks', 'edit receipt section', 'add receipt text', 'add receipt divider', 'receipt separator', 'add receipt qr code', 'add receipt image', 'receipt date format', 'receipt time format', 'receipt footer text', 'receipt tax display', 'receipt store name', 'receipt quotes', 'my receipt quotes', 'receipt quote qr size', 'receipt quote order', 'reset receipt template', 'print sample receipt', 'receipt preview zoom', 'receipt designer full screen', 'auto print after sale']) {
    matches(phrase)[0].click();
    assert.equal(routes.at(-1), 'settings/print');
  }
  for(const [fssai,restaurant,hsn] of [[true,false,true],[false,true,false],[true,true,true],[false,false,false]]){
    receiptFields={fssai,restaurant,hsn};
    for(const [phrase,allowed] of [['branch fssai',fssai],['receipt fssai header',fssai],['guest bill copies',restaurant],['receipt hsn sac',hsn]]){
      const rows=matches(phrase);
      assert.equal(rows.some(row=>row.textContent.includes('Receipt Design')),allowed,phrase);
      w.PosnicPro.palette.close();
    }
  }
  receiptFields={fssai:true,restaurant:true,hsn:true};
  w.PosnicPro.userACL.branch.write=false;
  for(const phrase of ['branch fssai','guest bill copies']){
    assert.ok(!matches(phrase).some(row=>row.textContent.includes('Receipt Design')));
    w.PosnicPro.palette.close();
  }
  receiptFields=undefined;
  for (const phrase of ['receipt designer', 'receipt font size', 'receipt heading', 'receipt blocks', 'edit receipt section', 'add receipt text', 'add receipt divider', 'receipt separator', 'add receipt qr code', 'add receipt image', 'receipt date format', 'receipt time format', 'receipt footer text', 'receipt tax display', 'receipt store name', 'receipt quotes', 'my receipt quotes', 'receipt quote qr size', 'receipt quote order', 'reset receipt template', 'print sample receipt', 'receipt preview zoom', 'receipt designer full screen', 'auto print after sale']) {
    assert.ok(!matches(phrase).some(row=>row.textContent.includes('Receipt Design')));
    w.PosnicPro.palette.close();
  }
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
  w.PosnicPro.userACL.sales.read=true;
  w.PosnicPro.posCan = action => action === 'reprint_receipt';
  for (const phrase of ['take payment from receipt','collect receipt balance','return from receipt','refund from receipt','correct payment method','fix receipt split','change recorded payment','review correction','finish payment correction','resume receipt correction','blocked register correction','pending receipt correction','payment correction history','payment change history','receipt audit history','correct quantities','correct paid bill','change receipt quantity','exchange items','swap an item','return items','refund sale','cash refund','return by receipt number','find receipt for refund', 'record card refund', 'wallet refund', 'reprint returned sale', 'browse receipts', 'find receipt by customer', 'find receipt', 'reprint receipt', 'payment receipt','view sales','show sale','list the sales','sales view','open sales history']) {
    const rows = matches(phrase);
    if (phrase === 'correct payment method') {
      // The branch opt-in also matches. Enter must prefer the receipt workflow.
      assert.equal(rows.length, 2);
      assert.match(rows[1].textContent, /Allow correction of collected payment methods.*Settings/i);
    } else assert.equal(rows.length,1,phrase);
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
  w.PosnicPro.canReadItemSettings = () => !!w.PosnicPro.userACL.item?.read;
  for (const read of [false, true, false]) {
    w.PosnicPro.userACL.item = { read };
    assert.equal(matches('Days before expiry').some(row=>/Days before expiry/i.test(row.textContent)),read);
    w.PosnicPro.palette.close();
  }
  delete w.PosnicPro.userACL.item;
  assert.ok(matches('measurement id').some((r) => /Measurement id/i.test(r.textContent)));
  w.PosnicPro.palette.close();
  for (const phrase of ['find invoice','check invoice payment','record invoice payment','issue invoice','edit invoice', 'edit invoice items', 'add invoice item', 'add item to invoice', 'remove invoice item', 'invoice discount', 'invoice charges', 'custom invoice line', 'invoice item tax', 'print invoice', 'invoice pdf', 'download invoice', 'invoice message', 'copy invoice message', 'email invoice pdf', 'send invoice by email', 'copy invoice link', 'share invoice', 'whatsapp invoice', 'refresh invoice from sale', 'linked invoice sale', 'open invoice sale', 'delete draft invoice', 'delete invoice', 'cancel invoice', 'cancel draft invoice', 'change invoice customer', 'change invoice buyer', 'invoice contact', 'invoice email', 'invoice address', 'invoice phone', 'invoice deductions', 'edit invoice price', 'invoice quantity','invoice due date','saved invoices','overdue invoices','outstanding invoices']) {
    assert.match(matches(phrase)[0].textContent,/Invoices/i);
    d.getElementById('cmdk-input').dispatchEvent(new w.KeyboardEvent('keydown',{key:'Enter'}));
    assert.equal(routes.at(-1),'invoices');
  }
  w.PosnicPro.userACL.customer.read=true;
  w.PosnicPro.palette.close();
  assert.match(matches('quotation pricing')[0].textContent,/Pricing for new quotations/i);
  w.PosnicPro.palette.close();
  for (const phrase of ['copy quote message','preview quotation message','share quotation','copy quotation link','check quote sale','quote sale status','convert quote to sale','sell quotation', 'quotation checkout', 'sale from quote','delete quote','delete quotation','remove quote','accept quote','decline quote','cancel quotation','cancel quote','record quote decision','quotation layout','reorder quote sections','custom quotation sections','quotation footer','print quotation','download quote PDF','preview quote PDF','pricing for this quote','edit quote pricing','saved quote pricing', 'change quote pricing mode', 'show quotation markup', 'hide quote markup', 'edit quote items', 'quotation markup', 'quote discount', 'quotation charges', 'quote address','quote email','quote phone','quotation tax ID','quote bank details','quote payment instructions','edit quote details','quote validity','quotation terms','change quote expiry','find quotation','saved quotes','view estimate','convert quote to invoice','view linked invoice']) {
    assert.match(matches(phrase)[0].textContent,/Quotes/i,phrase);
    d.getElementById('cmdk-input').dispatchEvent(new w.KeyboardEvent('keydown',{key:'Enter'}));
    assert.equal(routes.at(-1),'quotes');
  }
  const previousMessaging=w.PosnicPro.userACL.messaging;
  w.PosnicPro.userACL.messaging={send_email:true,send_whatsapp:true};
  for(const phrase of ['email quote pdf','send quotation by email','whatsapp quotation']){
    w.PosnicPro.palette.close();
    assert.match(matches(phrase)[0].textContent,/Quotes/i,phrase);
  }
  w.PosnicPro.userACL.messaging=previousMessaging;
  delete w.PosnicPro.userACL.customer.read;
  w.PosnicPro.palette.close();
  for (const term of ['copy quote message','preview quotation message','share quotation','copy quotation link','check quote sale','quote sale status','convert quote to sale','sell quotation', 'quotation checkout', 'sale from quote','delete quote','delete quotation','remove quote','accept quote','decline quote','cancel quotation','cancel quote','record quote decision','quotation layout','reorder quote sections','custom quotation sections','quotation footer','print quotation','download quote PDF','preview quote PDF','pricing for this quote','edit quote pricing','saved quote pricing','show quotation markup','hide quote markup','edit quote items','quotation markup','quotation charges','quote validity','quote contact','quote bank details','quote payment instructions']) {
    assert.ok(!matches(term).some(row=>/Quotes/i.test(row.textContent)),term);
    w.PosnicPro.palette.close();
  }
  w.PosnicPro.palette.close();
  const english = w.PosnicPro.i18n.t;
  const savedUser = w.PosnicPro.userACL.user;
  for (const pack of [require('../languages/ar.json'), require('../languages/ta.json')]) {
    w.PosnicPro.i18n.t = (key, fallback) => pack[key] || fallback;
    w.PosnicPro.userACL.user = {read:true};
    for (const [term, key, hash] of [
      ['New Sale', 'lang_addnewsale_title', 'sales/new'],
      [pack.lang_addnewsale_title, 'lang_addnewsale_title', 'sales/new'],
      ['save invoice', 'lang_new_invoice', 'invoices/new'],
      [pack.lang_new_invoice, 'lang_new_invoice', 'invoices/new']
    ]) {
      const before = routes.length;
      const rows = matches(term);
      assert.equal(routes.length, before);
      assert.equal(rows[0]?.firstChild.textContent, pack[key], term);
      d.getElementById('cmdk-input').dispatchEvent(new w.KeyboardEvent('keydown',{key:'Enter',isComposing:true}));
      assert.equal(routes.length, before, 'Confirming composed text does not open a route');
      assert.equal(d.querySelector('#cmdk-tabs [data-group="All"]').textContent, pack.lang_fg_all);
      assert.equal(d.querySelector('#cmdk-tabs [data-group="Settings"]').textContent, pack.lang_setting);
      assert.ok(d.querySelector('#cmdk-tabs [data-group="Employees"]'));
      d.getElementById('cmdk-input').dispatchEvent(new w.KeyboardEvent('keydown',{key:'Enter'}));
      assert.equal(routes.at(-1), hash);
    }
    w.PosnicPro.userACL.user = {read:false};
    w.PosnicPro.userACL.sales.write = false;
    for (const term of [pack.lang_addnewsale_title, pack.lang_new_invoice]) {
      assert.ok(!matches(term).some(row => row.firstChild.textContent === term));
      assert.equal(d.querySelector('#cmdk-tabs [data-group="Employees"]'), null);
      assert.equal(d.querySelector('#cmdk-group option[value="Employees"]'), null);
      w.PosnicPro.palette.close();
    }
    w.PosnicPro.userACL.sales.write = true;
  }
  w.PosnicPro.i18n.t = english;
  w.PosnicPro.userACL.user = savedUser;
  for (const phrase of ['save invoice','save as invoice','create draft invoice']) {
    assert.match(matches(phrase)[0].textContent,/New invoice/i);
    d.getElementById('cmdk-input').dispatchEvent(new w.KeyboardEvent('keydown',{key:'Enter'}));
    assert.equal(routes.at(-1),'invoices/new');
  }
  for (const phrase of ['save quotation','prepare estimate','make a quote']) {
    assert.match(matches(phrase)[0].textContent,/New quotation/i);
    d.getElementById('cmdk-input').dispatchEvent(new w.KeyboardEvent('keydown',{key:'Enter'}));
    assert.equal(routes.at(-1),'quotes/new');
  }
  w.PosnicPro.userACL.sales.delete = false;
  assert.ok(!matches('delete quote').some(row=>/Quotes/i.test(row.textContent)));
  w.PosnicPro.palette.close();
  assert.ok(!matches('delete draft invoice').some(row=>/Invoices/i.test(row.textContent)));
  w.PosnicPro.palette.close();
  w.PosnicPro.userACL.sales.write = false;
  for (const phrase of ['add invoice item','add item to invoice','remove invoice item','edit invoice items']) {
    assert.ok(!matches(phrase).some(row=>/Invoices/i.test(row.textContent)),phrase);
    w.PosnicPro.palette.close();
  }
  assert.ok(!matches('convert quote to invoice').some(row=>row.textContent.includes('Quotes')));
  assert.ok(!matches('save invoice').some(row=>/New invoice/i.test(row.textContent)));
  assert.ok(!matches('prepare estimate').some(row=>/New quotation/i.test(row.textContent)));
  w.PosnicPro.palette.close();
  assert.equal(matches('new sales').length, 0);
  w.PosnicPro.palette.close();
  for (const phrase of ['take payment from receipt','collect receipt balance','return from receipt','refund from receipt','correct payment method','fix receipt split','change recorded payment','review correction','finish payment correction','resume receipt correction','blocked register correction','pending receipt correction','payment correction history','payment change history','receipt audit history','correct quantities','correct paid bill','change receipt quantity','exchange items','swap an item','refund sale','return by receipt number','find receipt for refund', 'record card refund', 'wallet refund']) {
    assert.ok(!matches(phrase).some(row=>row.textContent.includes('Sales History')),phrase);
  }
  // Viewing existing receipts does not grant permission to change a sale.
  assert.match(matches('reprint receipt')[0].textContent,/Sales History/);
  w.PosnicPro.palette.close();
  w.PosnicPro.posCan = () => false;
  w.PosnicPro.userACL.sales.write=true;
  for(const phrase of ['take payment from receipt','collect receipt balance','return from receipt','refund from receipt','correct payment method','fix receipt split','change recorded payment','review correction','finish payment correction','resume receipt correction','blocked register correction','pending receipt correction','payment correction history','payment change history','receipt audit history','correct quantities','correct paid bill','change receipt quantity','reprint returned sale','reprint receipt','browse receipts','find receipt','find receipt by customer']){
    assert.ok(!matches(phrase).some(row=>row.textContent.includes('Sales History')),phrase);
  }
  w.PosnicPro.palette.close();
  w.PosnicPro.userACL.sales.write=false;
  w.PosnicPro.userACL.sales.read=false;
  assert.ok(!matches('overdue invoices').some(row=>row.textContent.includes('Invoices')));
  assert.ok(!matches('view linked invoice').some(row=>row.textContent.includes('Quotes')));
  assert.ok(!matches('view estimate').some(row=>row.textContent.includes('Quotes')));
  w.PosnicPro.palette.close();
  for(const phrase of ['find receipt','payment receipt','reprint receipt']){
    assert.ok(!matches(phrase).some(row=>row.textContent.includes('Sales History')),phrase);
  }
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
