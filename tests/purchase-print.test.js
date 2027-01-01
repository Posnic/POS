const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const read = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const source = read('frontend/static/script/js/modules/js/receiving_view.js');
function setup(format = 'standard', options = {}) {
  const dom = new JSDOM('<div class="print-modal-body"><div id="receipt_wrapper" class="import-standard-print"><!-- empty until Settings opens --></div></div><div class="print-modal-a4-body"><div class="import-print"></div></div>', {runScripts: 'outside-only'});
  const w = dom.window, $ = require('jquery')(w);
  w.$ = w.jQuery = $;
  $.fn.number = function () { return this; };
  const calls = [], alerts = [], requests = [];
  const item = {item_name: 'Purchase rice', item_quantity: 2, item_unit: 'bag', item_price: 125, total_amount: 250, item_total_amount: 250, tax: 0, item_tax: 0, tax_type: 'exclusive', item_tax_type: 'exclusive', tax_fields: [], item_tax_fields: [], igst_tax: 0, cgst_tax: 0, item_igst_tax: 0, item_cgst_tax: 0, item_discount: 0, item_discount_percentage: 0};
  const data = {supplier_invoice_number: options.invoice || '', receiving_id: 'PUR-7', items_subtotal: 250, items_total: 250, tax: 0, return_tax: 0, items: [item], items_return: [], receipt_barcode: !!options.barcode, supplier_name: 'Supply shop', created_date: '01/10/2026'};
  if (options.legacy) {
    data.items = ['Rice', 'Tea'].map(item_name => Object.freeze({
      item_name, item_price: 125, item_quantity: 1, total_amount: 125, tax_rate: 0, tax_amount: 0
    }));
    delete data.items_return;
    Object.freeze(data);
  }
  const p = w.PosnicPro = {
    receivings: {}, i18n: {t: (key, fallback) => fallback}, roundoff: false,
    local: {get: key => ({branch_id_set: 'branch-1', currencySign: 'Rs', receiving_title: 'Purchase Invoice', receiving_return_title: 'Purchase Return', printing_size: 'receipt_medium'})[key]},
    resolvePrintType: () => format, alert: (...args) => alerts.push(args),
    printBarcode: () => { const canvas = w.document.getElementById('canvasTarget'); if (!canvas) throw Error('Missing barcode canvas'); canvas.toDataURL = () => 'data:image/png;base64,test'; },
    textOverflowPrintEllipsis: text => text, formatQuantity: qty => String(qty), nestedTaxCalculation: () => [], toggleVisibility: () => {},
    printView: (...args) => calls.push(args),
    get: (url, done, fail) => {
      requests.push(url);
      if (typeof url === 'object' && url.url === 'branches/getOneStore') {
        if (options.layoutFailure) return fail();
        return done({type: 'success', data: {branch_name: 'Test branch', print_standard_html: options.empty ? '' : read('api/src/json/print_standard_html.txt'), print_a4html: options.empty ? '' : read('api/src/json/print_a4html.txt')}});
      }
      if (options.apiFailure) return fail();
      if (options.badData) data.items_subtotal = null;
      if (typeof url === 'object') done({type: 'success', data: {custom_data: data, return_data: [item]}});
      else done({type: 'success', data});
    }
  };
  w.eval(source);
  return {dom, p, calls, alerts, requests};
}
for (const format of ['standard', 'a4']) {
  test(`${format} prints received purchases without split tax fields`, () => {
    const s = setup(format, {legacy: true});
    try {
      s.p.receivings.view.printReceivings('id', 'receiving');
      assert.deepEqual(s.alerts, []);
      assert.equal(s.calls.length, 1);
      const html = s.calls[0][0];
      assert.match(html, /Rice/);
      assert.match(html, /Tea/);
      assert.match(html, /250.00/);
      assert.doesNotMatch(html, /NaN|undefined/);
    } finally { s.dom.window.close(); }
  });
  for (const returns of [false, true]) {
    test(`${format} ${returns ? 'purchase return' : 'purchase'} prints on fresh page without opening Settings`, () => {
      const s = setup(format);
      try {
        s.p.printBarcode = () => { throw Error('Disabled barcode must not be rendered'); };
        if (returns) s.p.receivings.view.returnPrintReceivings('id');
        else s.p.receivings.view.printReceivings('id', 'receiving');
        assert.deepEqual(s.alerts, []);
        assert.equal(s.calls.length, 1);
        assert.match(s.calls[0][0], /Purchase rice/);
        assert.match(s.calls[0][0], /250/);
        assert.match(s.calls[0][0], /Test branch/);
        assert.equal(s.calls[0][1], '');
      } finally { s.dom.window.close(); }
    });
  }
  test(`${format} barcode enabled renders only after template exists`, () => {
    const s = setup(format, {barcode: true});
    try { s.p.receivings.view.printReceivings('id', 'receiving'); assert.deepEqual(s.alerts, []); assert.equal(s.calls[0][1], 'data:image/png;base64,test'); }
    finally { s.dom.window.close(); }
  });
}
for (const option of ['layoutFailure', 'empty', 'apiFailure', 'badData']) {
  test(`${option} shows an error and sends no print`, () => {
    const s = setup('standard', {[option]: true});
    try { s.p.receivings.view.printReceivings('id', 'receiving'); assert.equal(s.calls.length, 0); assert.equal(s.alerts.length, 1); assert.equal(s.alerts[0][0], 'error'); }
    finally { s.dom.window.close(); }
  });
}

test('thermal purchase rows survive the real receipt extractor and ESC/POS renderer', () => {
  const s = setup('standard', {invoice: '0007/HK-2026'});
  try {
    s.p.receivings.view.printReceivings('id', 'receiving');
    s.dom.window.eval(read('frontend/static/script/js/core/receipt-data.js'));
    const receipt = s.p.receiptData(s.calls[0][0]);
    assert.equal(receipt.items.length, 1);
    assert.equal(receipt.items[0].name, 'Purchase rice');
    assert.equal(receipt.items[0].qty, '2 bag');
    assert.equal(receipt.items[0].amount, 250);
    const bytes = require('../src/escpos-receipt').renderSale(receipt, {columns: 48});
    assert.match(bytes.toString('ascii'), /Purchase rice/);
    assert.match(bytes.toString('ascii'), /250/);
    assert.match(bytes.toString('ascii'), /0007\/HK-2026/);
  } finally { s.dom.window.close(); }
});

for (const format of ['standard', 'a4']) {
  test(`${format} preserves supplier invoice text and clears it for the next receipt`, () => {
    const s = setup(format, {invoice: '0007/HK-2026 <b>supplier</b>'});
    try {
      s.p.receivings.view.printReceivings('id', 'receiving');
      assert.deepEqual(s.alerts, []);
      const printed = new JSDOM(s.calls[0][0]);
      assert.match(printed.window.document.body.textContent, /Supplier invoice number: 0007\/HK-2026 <b>supplier<\/b>/);
      assert.equal(printed.window.document.querySelector('.purchase-supplier-invoice b'), null);
      printed.window.close();
      s.p.receivings.view._renderSupplierInvoice({});
      assert.equal(s.dom.window.document.querySelector('.purchase-supplier-invoice'), null);
    } finally { s.dom.window.close(); }
  });
}

test('starting the next purchase clears the previous supplier invoice', async () => {
  const dom = new JSDOM('<input id="receiving_supplier_invoice_number" value="0007/HK-2026">', {runScripts: 'outside-only'});
  const w = dom.window;
  w.$ = w.jQuery = require('jquery')(w);
  w.$.fn.scannerDetection = function () { return this; };
  w.PosnicPro = {receivings: {}, purchaseorders: {}, i18n: {t: (key, fallback) => fallback}};
  w.db = {recevingAutoFocus: {get: async () => ({addReceiving: false})}};
  try {
    w.eval(read('frontend/static/script/js/modules/js/receiving_add.js'));
    w.PosnicPro.receivings.clearReceivingForm();
    assert.equal(w.document.querySelector('#receiving_supplier_invoice_number').value, '');
  } finally { await Promise.resolve(); dom.window.close(); }
});

test('A4 purchase and return use the sheet template when legacy print type is standard', () => {
  for (const returns of [false, true]) {
    const s = setup('standard', { invoice: '0007/HK-2026' });
    try {
      s.p.resolvePaperWidth = () => 'a4';
      if (returns) s.p.receivings.view.returnPrintReceivings('id');
      else s.p.receivings.view.printReceivings('id', 'receiving');
      assert.equal(s.calls[0][2], 'a4');
      assert.match(s.calls[0][0], /print-invoice-a4-table-content/);
      assert.match(s.calls[0][0], /Purchase rice/);
    } finally { s.dom.window.close(); }
  }
});

for (const returns of [false,true]) {
  for (const paperSize of ['58mm','80mm','112mm','a4']) {
    test('independent purchase paper and content '+paperSize+' return='+returns, () => {
      const shop=setup(paperSize==='a4'?'standard':'a4',{invoice:'SECRET-REF',barcode:true});
      try {
        const profile={printerName:'Office',copies:2,paperSize,method:'html',barcode:false,supplierReference:false};
        shop.p.printSettings={purchase:()=>profile};
        if (returns) shop.p.receivings.view.returnPrintReceivings('id');
        else shop.p.receivings.view.printReceivings('id','receiving');
        assert.deepEqual(shop.alerts,[]);
        assert.equal(shop.calls.length,1);
        const [html,image,layout,target]=shop.calls[0];
        assert.match(html,/Purchase rice/);
        assert.doesNotMatch(html,/SECRET-REF/);
        assert.equal(image,'');
        assert.equal(layout,paperSize==='a4'?'a4':'standard');
        assert.equal(target,profile);
        const {profiles}=require('../src/document-print-profile');
        assert.equal(profiles({purchase:profile}).purchase.barcode,false);
        assert.throws(()=>profiles({purchase:{...profile,copies:0}}));
      } finally {shop.dom.window.close();}
    });
  }
}

test('a chosen purchase printer receives one driver job with the selected size and copies',async t=>{
  const {dom,p,alerts}=setup();
  t.after(()=>dom.window.close());
  const w=dom.window, jobs=[]; w.setTimeout=fn=>fn();
  Object.defineProperty(w.navigator,'userAgent',{value:'Electron'});
  w.electronAPI={printer:{print:async(html,opts)=>{jobs.push({html,opts});return {success:true};},
    printReceipt:()=>assert.fail('Unexpected raw output')}};
  Object.assign(p,{baseUrl:'https://example.invalid/',escapeHtml:x=>x,receiptData:{},afterPrint:()=>{},
    paperCss:width=>'paper-'+width,resolveReceiptPrinter:()=>assert.fail('Unexpected sales routing')});
  const core=read('frontend/static/script/js/core/PosnicPro.js');
  p.printView=w.eval('({'+core.slice(core.indexOf('    printView: function'),core.indexOf('    printBarcode: function'))+'}).printView');
  p.printSettings={purchase:()=>({paperSize:'58mm',printerName:'Goods desk',copies:2})};
  p.receivings.view.printReceivings('id','receiving');
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(alerts,[]);
  assert.equal(jobs.length,1);
  assert.match(jobs[0].html,/paper-58/);
  assert.equal(jobs[0].opts.printerName,'Goods desk');
  assert.equal(jobs[0].opts.pageSize,'58mm');
  assert.equal(jobs[0].opts.copies,2);
  assert.equal(jobs[0].opts.strictPrinter,true);
});
