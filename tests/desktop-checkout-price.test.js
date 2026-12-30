'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const source = fs.readFileSync('frontend/static/script/js/modules/js/sales.js', 'utf8');

test('new desktop rows render the actual selling price when there is no inline override', () => {
  const line = source.split('\n').find((row) => row.includes('<td id="saleInlineItemPrice_'));
  const render = new Function('params', 'id', 'return ' + line.trim().replace(/\+$/, '') + ';');
  assert.match(render({ selling_price: 65 }, 'item'), />65<\/td>/);
  assert.match(render({ selling_price: 65, sale_inline_item_price: 70 }, 'item'), />70<\/td>/);
  assert.match(render({ selling_price: 65, sale_inline_item_price: 0 }, 'item'), />0<\/td>/);
});

test('journal conflict enables correction without showing save progress or sending', () => {
  const start = source.indexOf('            var savedSubmission;');
  const end = source.indexOf('            PosnicPro.post(params', start);
  let busy = false, enabled = false, unlocked = false, message;
  const sales = { submissionInProgress: true, submissionJournal() { return { save() { throw new Error('pending'); } }; } };
  const $ = (selector) => ({
    val() { return ''; },
    attr(name) { if (name === 'aria-busy') busy = true; },
    prop(name, value) { if (selector === '#save_btn' && name === 'disabled' && value === false) enabled = true; },
    removeClass(name) { if (selector === '#save_submit' && name === 'disabled') unlocked = true; }
  });
  const context = { sales, local: { get: () => 'test' }, alert(type, value) { message = value; } };
  const helper = source.slice(source.indexOf('saveSubmission: function'), source.indexOf('submissionJournal: function'));
  sales.saveSubmission = new Function('PosnicPro', '$', 'API_URL', 'return ({' + helper + '}).saveSubmission;')(
    context, $, 'http://localhost'
  );
  new Function('PosnicPro', '$', 'params', source.slice(start, end))(
    context, $, { data: '{}' }
  );
  assert.equal(sales.submissionInProgress, false);
  assert.equal(busy, false);
  assert.equal(enabled && unlocked, true);
  assert.equal(message, 'pending');
});
