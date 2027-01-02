const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');

test('accounts selects a delivery and submits its original invoice file through Purchases', async t => {
  const dom = new JSDOM(fs.readFileSync('frontend/modules/purchaseOrders.html', 'utf8'), {runScripts:'outside-only'});
  t.after(() => dom.window.close());
  const w = dom.window;
  w.eval(fs.readFileSync('frontend/static/script/js/jquery.min.js','utf8'));
  let complete;
  const submission = new Promise(resolve => { complete = resolve; });
  w.PosnicPro = {
    i18n:{t:(_key, fallback) => fallback},
    purchaseorders:{_detail:{_id:'order'}},
    get(_params, done) {
      done({data:{ supplierBalances:[], bills:[], grants:{invoice:true,pay:true},
        receipts:[{_id:'delivery',receiving_id:'GR-1',payment_mode:'On account',total_amount:100},
          {_id:'cash',receiving_id:'GR-2',payment_mode:'Cash',total_amount:25}] }});
    },
    post:complete
  };
  const src = fs.readFileSync('frontend/static/script/js/modules/js/receiving_add.js','utf8').replace(/\r\n/g,'\n');
  w.eval(src.slice(src.lastIndexOf('(function () {\n    function input(')));
  const panel = w.document.getElementById('po_bill_panel');
  panel.open = true;
  panel.dispatchEvent(new w.Event('toggle'));
  const form = panel.querySelector('form');
  assert.equal(form.querySelectorAll('[name=receiptIds]').length,1);
  form.elements.receiptIds.checked = true;
  const file = new w.File(['%PDF-1.4\n%%EOF'], 'invoice.pdf', {type:'application/pdf'});
  Object.defineProperty(form.elements.attachment, 'files', { value:[file] });
  form.dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));
  const request = await submission;
  assert.equal(request.url,'purchaseOrders/order/bills');
  const payload = JSON.parse(request.data);
  assert.deepEqual(payload.receiptIds,['delivery']);
  assert.deepEqual(payload.attachment,{name:'invoice.pdf',content:Buffer.from('%PDF-1.4\n%%EOF').toString('base64')});
});
