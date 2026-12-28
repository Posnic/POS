'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');

test('Return all submits the receipt line once and excludes the empty cart message', t => {
  const dom = new JSDOM(`<input id="sales_new_customer_name" value="Walk-in">
    <input id="time-format" class="commonDate" value="2025/12/25 09:14 PM">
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
    local: { get: () => null }, escapeHtml: String, timeZone: () => 'America/New_York',
    request: params => { request = params; },
    sales: {
      refundSaleAction: true, refundSaleId: 'receipt',
      EditRecentSaleParams: { payment_pending: 0 }, extraDiscount: { sales_round_off: 0 },
      saleRegisterId: () => 'register', calculation: { returnDiscoundCalculation() {} }
    }
  };
  const source = fs.readFileSync('frontend/static/script/js/modules/js/sales.js', 'utf8');
  for (const script of ['moment.js', 'moment-timezone-with-data.min.js']) {
    w.eval(fs.readFileSync('frontend/static/script/js/' + script, 'utf8'));
  }
  const holdReview = source.indexOf('    reviewChangedHold: function');
  const tender = source.indexOf('    openTenderModel: function', holdReview);
  assert.ok(holdReview >= 0 && tender > holdReview);
  w.eval('Object.assign(PosnicPro.sales, {' + source.slice(holdReview, tender) + '});');
  const checkoutDate = source.indexOf('PosnicPro.sales.checkoutDate = function');
  w.eval(source.slice(checkoutDate, source.indexOf('\n};', checkoutDate) + 3));
  for (const name of ['quantity', 'editSale']) {
    const start = source.indexOf('PosnicPro.sales.' + name + ' = {');
    w.eval(source.slice(start, source.indexOf('\n};', start) + 3));
  }
  w.PosnicPro.sales.quantity.removeReturnAllLineRowItems();
  w.PosnicPro.sales.editSale.cartOrderSubmit();
  assert.equal(request.url, 'sales/returnSales');
  const payload = JSON.parse(request.data);
  assert.equal(payload.date, '2025-12-26T02:14:00.000Z');
  assert.deepEqual(payload.items, []);
  assert.equal(payload.sale_process, 'FullReturn');
  assert.equal(payload.items_return.length, 1);
  const [line] = payload.items_return;
  assert.equal(line.item_id, 'bolt');
  assert.equal(line.line_id, 'line1');
  assert.equal(Number(line.item_quantity), 1);
  assert.equal(Number(line.total_amount), 125);
});

test('return summary counts selected lines and weighted units without counting the sale cart', t => {
  const dom = new JSDOM(`<span class="sale-cart-quantity">9</span><span class="sale-cart-lines">9</span>
    <table><tr><td id="returnSalesLineItemQty_other">7</td></tr></table>
    <table id="sales_return_items_table"><tbody><tr><td>Empty</td></tr></tbody></table>`, { runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const w = dom.window;
  w.eval(fs.readFileSync('frontend/static/script/js/jquery.min.js', 'utf8'));
  w.PosnicPro = {sales:{}};
  const source = fs.readFileSync('frontend/static/script/js/modules/js/sales.js', 'utf8');
  const start = source.indexOf('PosnicPro.sales.calculation = {');
  w.eval(source.slice(start, source.indexOf('\n};', start) + 3));
  const check = (quantity, lines) => {
    w.PosnicPro.sales.calculation.updateReturnCounts();
    assert.equal(w.$('.sale-cart-quantity').text(), quantity);
    assert.equal(w.$('.sale-cart-lines').text(), lines);
  };
  check('0', '0');
  const body = w.$('#sales_return_items_table tbody');
  [0.1, 0.2, 2, 0, ''].forEach((n,i) => body.append(`<tr><td id="returnSalesLineItemQty_${i}">${n}</td></tr>`));
  check((2.3).toLocaleString(), '3');
  body.empty();
  check('0', '0');
});
