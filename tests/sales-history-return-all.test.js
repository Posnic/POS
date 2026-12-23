'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');

test('Return all submits the receipt line once and excludes the empty cart message', t => {
  const dom = new JSDOM(`<input id="sales_new_customer_name" value="Walk-in">
    <table id="sales_new_items_table"><tbody><tr id="touch_row_line1">
    <td id="addSalesLineItemName_line1">Bolt</td><td id="addSalesLineItemPrice_line1">125</td>
    <td><input id="touchsale_item_return_qtyline1" value="1"></td><td id="returndecreSales_line1">0</td>
    <td id="addSalesLineItemSellingPrice_line1">125</td><td id="addSalesLineItemTax_line1">0</td>
    <td></td><td></td><td id="addSalesLineItemId_line1" data-line-id="line1" data-product-id="bolt">line1</td>
    </tr></tbody></table><table id="sales_return_items_table"><tbody>
    <tr class="sales_new_tablerow_content_area" id="sales_new_tablerow_content_area"><td>Return Items Order Empty</td></tr>
    </tbody></table>`, { runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const w = dom.window;
  w.eval(fs.readFileSync('frontend/static/script/js/jquery.min.js', 'utf8'));
  w.$.fn.number = w.$.fn.modal = function () { return this; };
  let request;
  w.PosnicPro = {
    local: { get: () => null }, escapeHtml: String,
    request: params => { request = params; },
    sales: {
      refundSaleAction: true, refundSaleId: 'receipt',
      EditRecentSaleParams: { payment_pending: 0 }, extraDiscount: { sales_round_off: 0 },
      saleRegisterId: () => 'register', calculation: { returnDiscoundCalculation() {} }
    }
  };
  const source = fs.readFileSync('frontend/static/script/js/modules/js/sales.js', 'utf8');
  for (const name of ['quantity', 'editSale']) {
    const start = source.indexOf('PosnicPro.sales.' + name + ' = {');
    w.eval(source.slice(start, source.indexOf('\n};', start) + 3));
  }
  w.PosnicPro.sales.quantity.removeReturnAllLineRowItems();
  w.PosnicPro.sales.editSale.cartOrderSubmit();
  assert.equal(request.url, 'sales/returnSales');
  const payload = JSON.parse(request.data);
  assert.deepEqual(payload.items, []);
  assert.equal(payload.sale_process, 'FullReturn');
  assert.equal(payload.items_return.length, 1);
  const [line] = payload.items_return;
  assert.equal(line.item_id, 'bolt');
  assert.equal(line.line_id, 'line1');
  assert.equal(Number(line.item_quantity), 1);
  assert.equal(Number(line.total_amount), 125);
});
