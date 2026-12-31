const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const { normalizeLines } = require('../api/src/services/document-math');

for (const [mode, rate, visiblePrice, total, tax] of [
  ['Inc', 16, 86.21, 100, 13.79],
  ['Exc', 16, 100, 116, 16],
  ['Inc', 0, 100, 100, 0],
]) {
  test('Save as invoice preserves checkout price and tax: ' + mode + ' ' + rate, () => {
    const dom = new JSDOM('<table id="sales_new_items_table"><tbody><tr>' +
      '<td name="addSalesLineItemId" data-product-id="644000000000000000000001">row1</td>' +
      '<td id="addSalesLineItemName_row1">Hardware</td>' +
      '<td id="addSalesLineItemPrice_row1">' + visiblePrice + '</td>' +
      '<td id="addSalesLineItemSellingPrice_row1">100</td>' +
      '<td id="addSalesLineItemTax_row1">' + rate + '%</td>' +
      '<td id="addSalesLineItemTaxType_row1">' + mode + '</td></tr></tbody></table>',
      { runScripts: 'outside-only' });
    try {
      const w = dom.window;
      w.eval(fs.readFileSync('frontend/static/script/js/jquery.min.js', 'utf8'));
      let request;
      w.PosnicPro = { sales: { SaleTableLineItems: { row1: { tax_name: 'VAT' } } },
        post: (r) => { request = r; } };
      w.PosnicPro.local = { get: () => '' };
      const sales = fs.readFileSync('frontend/static/script/js/modules/js/sales.js', 'utf8');
      w.eval(sales.slice(sales.indexOf('PosnicPro.saleDocument = {'), sales.indexOf('PosnicPro.quotes = {')));
      w.eval(fs.readFileSync('frontend/static/script/js/modules/js/order-journal.js', 'utf8'));
      w.eval(fs.readFileSync('frontend/static/script/js/modules/js/invoices.js', 'utf8'));
      w.PosnicPro.invoices.saveFromSale();
      assert.equal(request.url, 'invoices');
      const line = normalizeLines(JSON.parse(request.data).items).lines[0];
      assert.equal(line.item_id.toString(), '644000000000000000000001');
      assert.equal(line.tax_name, 'VAT');
      assert.equal(line.line_total, total);
      assert.equal(line.tax_amount, tax);
    } finally { dom.window.close(); }
  });
}

test('Invoice retries keep a single key until explicit restart and never clear a later basket', () => {
  const dom = new JSDOM('<div id="sale-header-actions"></div><table id="sales_new_items_table"><tbody><tr>' +
    '<td name="addSalesLineItemId" data-product-id="644000000000000000000001">x</td>' +
    '<td id="addSalesLineItemName_x">Tea</td><td id="addSalesLineItemPrice_x">25</td>' +
    '<td><input id="touchsale_item_qtyx" value="1"></td></tr></tbody></table>',
    { runScripts: 'outside-only', url: 'https://example.invalid/#sales' });
  try {
    const w = dom.window, calls = [], effects = [];
    w.eval(fs.readFileSync('frontend/static/script/js/jquery.min.js', 'utf8'));
    w.hasher = { setHash: route => effects.push(route) };
    w.PosnicPro = {
      sales: { SaleTableLineItems: {}, _quoteBasketGeneration: 1,
        clear: { cartItems: () => effects.push('clear') } },
      i18n: { t: (_, fallback) => fallback }, local: { get: key => key },
      alert() {}, post: (req, ok, fail) => calls.push({ key: JSON.parse(req.data).idempotencyKey, ok, fail })
    };
    const sales = fs.readFileSync('frontend/static/script/js/modules/js/sales.js', 'utf8');
    w.eval(sales.slice(sales.indexOf('PosnicPro.saleDocument = {'), sales.indexOf('PosnicPro.quotes = {')));
    w.eval(fs.readFileSync('frontend/static/script/js/modules/js/order-journal.js', 'utf8'));
    w.eval(fs.readFileSync('frontend/static/script/js/modules/js/invoices.js', 'utf8'));
    const save = w.PosnicPro.invoices.saveFromSale;
    const success = { type: 'success', data: { id: '123', invoice_id: 'INV-123' } };
    save();
    save();
    assert.equal(calls.length, 1);
    calls[0].fail({ status: 0 });
    save();
    assert.equal(calls[1].key, calls[0].key);
    calls[0].ok(success);
    calls[1].fail({ responseJSON: { code: 'INVOICE_REQUEST_CONFLICT' } });
    save();
    assert.equal(calls[2].key, calls[0].key);
    calls[2].fail({ responseJSON: { code: 'INVOICE_REQUEST_CONFLICT' } });
    w.document.querySelector('#basket-invoice-issue button').click();
    assert.notEqual(calls[3].key, calls[0].key);
    w.document.querySelector('#touchsale_item_qtyx').value = '2';
    calls[3].ok(success);
    save();
    w.PosnicPro.sales._quoteBasketGeneration++;
    calls[4].ok(success);
    assert.deepEqual(effects, []);
    save();
    calls[5].ok(success);
    assert.deepEqual(effects, ['clear', 'invoices/123/edit']);
  } finally { dom.window.close(); }
});

test('Classic issue prevents repeated confirmation and keeps errors on the originating invoice', () => {
  const dom = new JSDOM('<div id="invoices_view_head"></div>',
    { runScripts: 'outside-only', url: 'https://example.invalid/#invoices/1' });
  try {
    const w = dom.window, calls = [], effects = [];
    w.eval(fs.readFileSync('frontend/static/script/js/jquery.min.js', 'utf8'));
    w.confirm = () => true;
    w.PosnicPro = { i18n: { t: (_, fallback) => fallback }, alert() {},
      post: (r, ok, fail) => calls.push({ ok, fail }) };
    w.eval(fs.readFileSync('frontend/static/script/js/modules/js/order-journal.js', 'utf8'));
    w.eval(fs.readFileSync('frontend/static/script/js/modules/js/invoices.js', 'utf8'));
    const invoices = w.PosnicPro.invoices;
    invoices.showDetails = id => effects.push(id);
    invoices.load = invoices.loadSummary = () => {};
    invoices._current = { _id: '1', invoice_id: 'A' };
    invoices.issue();
    invoices.issue();
    assert.equal(calls.length, 1);
    calls[0].fail({ status: 0 });
    const error = () => w.document.querySelector('#invoice-issue-error');
    assert.match(error().textContent, /Do not create a second sale/);
    invoices.issue();
    assert.equal(error(), null);
    invoices._current = { _id: '2', invoice_id: 'B' };
    w.location.hash = 'invoices/2';
    calls[1].ok({ type: 'success' });
    assert.deepEqual(effects, []);
    invoices.issue();
    calls[2].fail({ responseJSON: { message: '<b>Changed</b>' } });
    assert.equal(error().textContent, '<b>Changed</b>');
    assert.equal(error().childElementCount, 0);
    invoices.issue();
    calls[3].ok({ type: 'success' });
    assert.equal(error(), null);
    assert.deepEqual(effects, ['2']);
  } finally { dom.window.close(); }
});

test('Classic payment status never re-submits money or crosses an outlet switch', () => {
  const dom = new JSDOM('<div id="invoices_pay_strip"><strong>Record</strong>' +
    '<input id="ie_pay_amount"><span><span id="ie_pay_balance"></span></span>' +
    '<input id="ie_pay_reference"><select id="ie_pay_method"><option>Cash</option></select>' +
    '<button id="ie_pay_confirm"></button></div>', { runScripts: 'outside-only', url: 'https://example.invalid/' });
  try {
    const w = dom.window, calls = [];
    let branch = 'original';
    w.eval(fs.readFileSync('frontend/static/script/js/jquery.min.js', 'utf8'));
    w.PosnicPro = { i18n: { t: (_, fallback) => fallback },
      local: { get: field => field === 'branch_id_set' ? branch : 'test' },
      post: (r, ok, fail) => calls.push({ url: r.url, body: JSON.parse(r.data), ok, fail }) };
    w.eval(fs.readFileSync('frontend/static/script/js/modules/js/order-journal.js', 'utf8'));
    w.eval(fs.readFileSync('frontend/static/script/js/modules/js/invoices.js', 'utf8'));
    const invoices = w.PosnicPro.invoices;
    invoices._current = { _id: '1', balance: 188, total: 188, sale_id: 'sale' };
    invoices._money = String;
    invoices.payOpen();
    w.$('#ie_pay_amount').val('50');
    invoices.payConfirm();
    invoices.payOpen();
    invoices.payConfirm();
    assert.equal(calls.length, 1);
    calls[0].fail({ status: 0 });
    invoices.payClose();
    invoices.payOpen();
    assert.equal(w.$('#ie_pay_amount').val(), '50');
    assert.equal(w.$('#ie_pay_amount').prop('disabled'), true);
    assert.equal(w.$('#ie_pay_reference').prop('hidden'), true);
    assert.ok(w.$('#invoices_pay_strip').hasClass('is-checking-payment'));
    assert.equal(w.$('#ie_pay_balance').parent().prop('hidden'), true);
    branch = 'other';
    invoices.payConfirm();
    assert.equal(calls.length, 1);
    branch = 'original';
    invoices.payOpen();
    invoices.payConfirm();
    assert.equal(calls[1].url, 'invoices/1/payment-status');
    assert.deepEqual(calls[1].body, { request_id: calls[0].body.request_id, register_id: 'test' });
    calls[1].fail({ status: 409 });
    invoices.payConfirm();
    assert.equal(calls[2].url, calls[1].url);
    calls[2].ok({ type: 'success' });
    assert.equal(invoices._pendingPayments.size, 0);
    invoices._current = { _id: '2', balance: 30, total: 30, sale_id: 'other' };
    invoices.payOpen();
    assert.equal(w.$('#ie_pay_reference').prop('hidden'), false);
    assert.equal(w.$('#ie_pay_amount').val(), '30.00');
    w.$('#ie_pay_reference').val('QA transfer');
    invoices.payConfirm();
    calls[3].fail({ status: 0 });
    invoices.payOpen();
    assert.equal(w.$('#ie_pay_reference').prop('hidden'), false);
    assert.equal(w.$('#ie_pay_reference').val(), 'QA transfer');
    assert.equal(w.$('#ie_pay_reference').prop('disabled'), true);
  } finally { dom.window.close(); }
});

for (const change of ['branch', 'user', 'register', 'next invoice', 'A-B-A', 'wrong invoice', 'open edit', 'late edit', 'change route', 'ordinary']) {
  test('Classic invoice payment ownership: ' + change, () => {
    const dom = new JSDOM('<div id="invoices_view_card"><div id="invoices_view_body"></div>' +
      '<div id="invoices_view_actions"></div><div id="invoices_pay_strip"><strong>Record</strong>' +
      '<input id="ie_pay_amount"><span><span id="ie_pay_balance"></span></span><input id="ie_pay_reference">' +
      '<button id="ie_pay_confirm"></button></div></div>', { runScripts: 'outside-only', url: 'https://example.invalid/' });
    try {
      const w = dom.window, reads = [], writes = [], alerts = [];
      const scope = { branch_id_set: 'Outlet A', userid: 'cashier', cash_register_id: 'till1' };
      w.eval(fs.readFileSync('frontend/static/script/js/jquery.min.js', 'utf8'));
      w.$.expr.pseudos.visible = el => el.isConnected && el.style.display !== 'none';
      w.PosnicPro = { i18n: { t: (_, fallback) => fallback }, local: { get: key => scope[key] },
        get: (r, ok, fail) => reads.push({ r, ok, fail }), ACLForModule() {},
        alert: (_, text) => alerts.push(text),
        post: (r, ok, fail) => writes.push({ r, ok, fail }) };
      w.eval(fs.readFileSync('frontend/static/script/js/modules/js/order-journal.js', 'utf8'));
      w.eval(fs.readFileSync('frontend/static/script/js/modules/js/invoices.js', 'utf8'));
      const invoices = w.PosnicPro.invoices;
      Object.assign(invoices, { _inSplit: () => true, _sheet: inv => inv.customer_name,
        _money: String, _actions: inv => inv._id, _editable: () => false, load() {}, loadSummary() {} });
      const record = (_id, customer_name) => ({ _id, customer_name, total: 188, balance: 188, sale_id: 'sale' });
      invoices.showDetails('A');
      if (change === 'open edit' || change === 'late edit' || change === 'change route') {
        if (change === 'change route') w.location.hash = '/sales/new';
        else invoices.showEdit('B');
        if (change === 'late edit') {
          invoices.showDetails('C');
          reads[2].ok({ data: record('C', 'Current') });
          reads[1].fail();
          assert.equal(w.$('#invoices_view_body').text(), 'Current');
          assert.equal(alerts.length, 0);
        } else {
          reads[0].ok({ data: record('A', 'Earlier') });
          assert.equal(w.$('#invoices_view_body').text(), '');
        }
        return;
      }
      if (change === 'A-B-A' || change === 'wrong invoice') {
        if (change === 'A-B-A') {
          invoices.showDetails('B');
          invoices.showDetails('A');
          reads[2].ok({ data: record('A', 'Latest') });
          reads[1].fail();
          reads[0].ok({ data: record('A', 'Earlier') });
          assert.equal(w.$('#invoices_view_body').text(), 'Latest');
          assert.equal(alerts.length, 0);
        } else {
          reads[0].ok({ data: record('B', 'Wrong') });
          assert.equal(w.$('#invoices_view_body').text(), '');
          assert.ok(!invoices._current);
        }
        return;
      }
      reads[0].ok({ data: record('A', 'First') });
      invoices.payOpen();
      w.$('#ie_pay_amount').val('50');
      if (change === 'register') scope.cash_register_id = 'till2';
      invoices.payConfirm();
      if (change === 'register') return assert.equal(writes.length, 0);
      assert.equal(writes.length, 1);
      if (change === 'branch') scope.branch_id_set = 'Outlet B';
      if (change === 'user') scope.userid = 'other';
      if (change === 'next invoice') invoices.showDetails('B');
      writes[0].ok({ type: 'success', message: 'Recorded' });
      assert.equal(alerts.length, change === 'ordinary' ? 1 : 0);
      assert.equal(reads.length, ['ordinary', 'next invoice'].includes(change) ? 2 : 1);
      if (change === 'next invoice') {
        reads[1].ok({ data: record('B', 'Second') });
        assert.equal(w.$('#invoices_view_body').text(), 'Second');
      }
      assert.equal(writes.length, 1);
    } finally { dom.window.close(); }
  });
}

test('Classic invoice restart before reply restores only an owner-scoped status check', () => {
  const dom = new JSDOM(fs.readFileSync('frontend/modules/invoices.html', 'utf8'),
    { runScripts: 'outside-only', url: 'https://example.invalid/' });
  try {
    const w = dom.window, calls = [];
    const fields = { userid: 'u1', branch_id_set: 'b1', cash_register_id: 'old' };
    w.eval(fs.readFileSync('frontend/static/script/js/jquery.min.js', 'utf8'));
    function reopen() {
      w.PosnicPro = { i18n: { t: (_, fallback) => fallback }, local: { get: k => fields[k] },
        post: (options, ok, fail) => calls.push({ options, ok, fail }), alert() {} };
      w.eval(fs.readFileSync('frontend/static/script/js/modules/js/order-journal.js', 'utf8'));
      w.eval(fs.readFileSync('frontend/static/script/js/modules/js/invoices.js', 'utf8'));
      const ui = w.PosnicPro.invoices;
      ui._esc = String;
      ui._current = { _id: 'bill', total: 188, balance: 138, sale_id: 's' };
      ui._money = String;
      ui.payOpen();
      return ui;
    }
    const first = reopen();
    w.$('#ie_pay_amount').val('50');
    w.$('#ie_pay_reference').val('private-reference');
    first.payConfirm();
    const request = JSON.parse(calls[0].options.data);
    fields.userid = 'u2';
    assert.equal(reopen()._paymentAttempt.check, undefined);
    fields.userid = 'u1';
    fields.cash_register_id = 'new';
    const retry = reopen();
    const paid = { _id: 'bill', status: 'paid', balance: 0, sale_id: 's' };
    assert.match(retry._actions(paid), /payOpen\(true\)/);
    assert.doesNotMatch(retry._actions(paid), /Record payment/);
    assert.equal(w.$('#ie_pay_amount').prop('disabled'), true);
    assert.equal(w.$('#ie_pay_amount').prop('hidden'), true);
    assert.equal(w.$('#ie_pay_method').prop('hidden'), true);
    assert.equal(w.document.activeElement.id, 'ie_pay_confirm');
    const key = w.localStorage.key(0);
    const expected = { request_id: request.request_id, register_id: 'old' };
    assert.deepEqual(JSON.parse(w.localStorage.getItem(key)), expected);
    retry.payConfirm();
    assert.equal(calls[1].options.url, 'invoices/bill/payment-status');
    assert.deepEqual(JSON.parse(calls[1].options.data), expected);
    calls[1].fail({ status: 409 });
    reopen().payConfirm();
    assert.equal(calls[2].options.url, calls[1].options.url);
    calls[2].ok({ type: 'success' });
    assert.equal(w.localStorage.length, 0);
    assert.doesNotMatch(retry._actions(paid), /payOpen/);
    const stale = reopen();
    let refreshed;
    stale.showDetails = id => { refreshed = id; };
    stale.payOpen(true);
    assert.equal(refreshed, 'bill');
    const blocked = reopen();
    const set = w.Storage.prototype.setItem;
    w.Storage.prototype.setItem = () => { throw new Error('quota'); };
    blocked.payConfirm();
    assert.equal(calls.length, 3);
    w.Storage.prototype.setItem = set;
    const anotherWindow = reopen();
    // A different window submits between opening this form and confirming it.
    w.localStorage.setItem(key, JSON.stringify(expected));
    anotherWindow.payConfirm();
    assert.equal(calls.length, 3);
    assert.equal(anotherWindow._paymentAttempt.check, true);
    w.localStorage.removeItem(key);
    const next = reopen();
    assert.equal(w.$('#ie_pay_amount').prop('hidden'), false);
    next.payConfirm();
    const replacement = w.localStorage.getItem(key);
    assert.ok(replacement);
    calls[0].ok({ type: 'success' });
    assert.equal(w.localStorage.getItem(key), replacement);
    w.localStorage.setItem(key, 'corrupt');
    reopen().payConfirm();
    assert.equal(calls.length, 4);
    assert.equal(w.localStorage.getItem(key), 'corrupt');
  } finally { dom.window.close(); }
});


test('Classic second till reads the invoice without collecting or sharing an unresolved balance', () => {
  const dom = new JSDOM(fs.readFileSync('frontend/modules/invoices.html', 'utf8'),
    { runScripts: 'outside-only', url: 'https://example.invalid/#/invoices/bill' });
  try {
    const w = dom.window, requests = [], notices = [];
    w.eval(fs.readFileSync('frontend/static/script/js/jquery.min.js', 'utf8'));
    w.PosnicPro = {
      local: { get: key => ({ userid: 'cashier', branch_id_set: 'branch', cash_register_id: 'other' })[key] },
      i18n: { t: (_, value) => value }, alert: (_, text) => notices.push(text),
      post: request => requests.push(request), ACLForModule() {},
      reportExport: { email: () => requests.push('email') },
      lazy: { load: () => { throw Error('must not generate a document'); } },
    };
    w.eval(fs.readFileSync('frontend/static/script/js/modules/js/order-journal.js', 'utf8'));
    w.eval(fs.readFileSync('frontend/static/script/js/modules/js/invoices.js', 'utf8'));
    const ui = w.PosnicPro.invoices;
    const inv = { _id: 'bill', invoice_id: 'INV-01', sale_id: 'sale', status: 'unpaid', total: 50,
      balance: 50, is_overdue: true, payment_confirmation_pending: true };
    Object.assign(ui, { _esc: String, _money: String, _rows: [inv], _current: inv });
    ui.renderList();
    assert.equal(w.$('#invoices_summary').prop('hidden'), true);
    const row = w.$('#invoices_list_rows tr.invoices-row');
    assert.match(row.text(), /Check payment status/);
    assert.doesNotMatch(row.text(), /Overdue/);
    assert.doesNotMatch(row.find('.i-col-balance').text(), /50/);
    const actions = ui._actions(inv);
    assert.match(actions, /original till/i);
    assert.match(actions, /Reload/);
    assert.doesNotMatch(actions, /Record payment|Share|Print|Download|Refresh from sale/);
    ui.payOpen();
    ui.payConfirm();
    ui.printNow();
    ui.print();
    ui.emailInvoice();
    ui.whatsappInvoice();
    ui.shareLink();
    assert.equal(requests.length, 0);
    assert.ok(notices.length);
    delete inv.payment_confirmation_pending;
    assert.match(ui._actions(inv), /Record payment/);
    assert.match(ui._actions(inv), /Download PDF/);
    ui.renderList();
    assert.equal(w.$('#invoices_summary').prop('hidden'), false);
    assert.match(w.$('#invoices_list_rows tr.invoices-row .i-col-balance').text(), /50/);
  } finally { dom.window.close(); }
});


test('Classic checks a reopened invoice before output and refuses a stale balance or lost selection', async () => {
  const dom = new JSDOM('<main></main>', { runScripts: 'outside-only', url: 'https://example.invalid/#/invoices/bill' });
  try {
    const w = dom.window, reads = [], output = [], changes = [], shares = [], messages = [];
    w.PosnicPro = {
      i18n: { t: (_, value) => value }, local: { get: k => ({ userid: 'A', branch_id_set: 'shop' })[k] },
      get: (request, ok, fail) => reads.push({ request, ok, fail }),
      post: (request, ok, fail) => shares.push({ request, ok, fail }),
      lazy: { load: async () => {} }, alert() {},
      quotes: { _seller: () => ({}), _buildPdf: (_, invoice) => ({
        save: () => output.push(invoice._id), output: () => 'data:application/pdf;base64,c3ludGhldGlj',
      }) },
    };
    w.eval(fs.readFileSync('frontend/static/script/js/jquery.min.js', 'utf8'));
    w.open = value => messages.push(value);
    w.jsPDF = function () {};
    for (const module of ['order-journal','invoices']) {
      w.eval(fs.readFileSync('frontend/static/script/js/modules/js/' + module + '.js', 'utf8'));
    }
    const ui = w.PosnicPro.invoices;
    const invoice = { _id:'bill', invoice_id:'INV-01', sale_id:'s', status:'partial', payment_revision:1,
      balance:35, paid_amount:15, total:50 };
    Object.assign(ui, { _current:invoice, _pdfOpts:()=>({}), _refreshReview:()=>changes.push('refresh') });
    async function start(action='print') {
      ui[action]();
      await new Promise(resolve=>setImmediate(resolve));
      assert.equal(reads.length,1);
      const read=reads.shift();
      assert.equal(read.request.url,'invoices/bill');
      return read;
    }
    for (const change of [{payment_confirmation_pending:true},{balance:20},{payment_revision:2},{_id:'other'}]) {
      (await start()).ok({data:{...invoice,...change}});
    }
    assert.equal(changes.length,4);
    const navigation=await start();
    ui._current={...invoice,_id:'other'};
    navigation.ok({data:invoice});
    ui._current=invoice;
    const switched=await start();
    w.location.hash='#/invoices/other';
    switched.ok({data:invoice});
    w.location.hash='#/invoices/bill';
    (await start()).fail();
    assert.deepEqual(output,[]);
    (await start()).ok({data:{...invoice}});
    assert.deepEqual(output,['bill']);
    (await start('whatsappInvoice')).ok({data:{...invoice}});
    assert.equal(shares.length,1);
    shares[0].fail({status:409});
    assert.deepEqual(messages,[]);
    assert.equal(changes.length,5);
    async function share() {
      (await start('whatsappInvoice')).ok({data:{...invoice}});
      return shares.pop();
    }
    const success = {type:'success',data:{url:'https://example.invalid/receipt'}};
    const late = await share();
    ui._current = {...invoice,_id:'other'};
    late.ok(success);
    assert.equal(invoice.share,undefined);
    ui._current = invoice;
    const lost = await share();
    w.location.hash='#/invoices/other';
    lost.fail({status:503});
    w.location.hash='#/invoices/bill';
    const pending = await share();
    invoice.payment_confirmation_pending = true;
    pending.ok(success);
    delete invoice.payment_confirmation_pending;
    assert.deepEqual(messages,[]);
    (await share()).ok(success);
    assert.equal(messages.length,1);
    assert.ok(decodeURIComponent(messages[0]).includes(success.data.url));
  } finally { dom.window.close(); }
});
