'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');

const read = name => fs.readFileSync('frontend/static/script/js/' + name, 'utf8');

test('the first keystroke replaces the discount and a second keystroke appends', async t => {
  const dom = new JSDOM(`<button id="sale_add_discount">Discount</button>
    <div class="addDisc-hide-show"><a id="extraDisc">0.00</a></div>
    <div class="editable-input"><input id="other" value="Notes"></div>`, { runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const w = dom.window;
  w.eval(read('jquery.min.js'));
  const $ = w.$;
  $.expr.pseudos.visible = el => el.isConnected && el.style.display !== 'none';
  $.fx.off = true;
  w.eval(read('bootstrap.min.js'));
  w.eval(read('plugins/bootstrap-xeditable/js/bootstrap-editable.min.js'));
  w.PosnicPro = { sales: { SaleAction: 'add', calculation: { extraDiscoundCalculation() {} } } };
  const config = read('custom/custom-form-xeditable.js');
  const setup = config.indexOf("$('#extraDisc').editable({");
  w.eval(config.slice(setup, config.indexOf('\n    });', config.indexOf("on('shown'", setup)) + 8));
  const source = read('modules/js/sales.js');
  const start = source.indexOf("$(document).on('click', '#sale_add_discount', function ()");
  w.eval(source.slice(start, source.indexOf('\n});', start) + 4));
  const ready = new Promise(resolve => $('#extraDisc').one('shown', () => resolve()));
  $('#sale_add_discount').trigger('click');
  await ready;
  await Promise.resolve();
  const input = w.document.activeElement;
  assert.ok(input.matches(".editable-input input#extraDisc"));

  function type(value) {
    input.setRangeText(value, input.selectionStart, input.selectionEnd, 'end');
    $(input).trigger('input');
  }
  type('1');
  assert.equal(input.value, '1');
  await new Promise(resolve => setTimeout(resolve, 170));
  assert.ok(w.document.activeElement === input);
  type('0');
  assert.equal(input.value, '10');
  assert.equal($('#other').val(), 'Notes');
  $('body').append('<span id="percentIcon"></span>');
  const validate = $('a#extraDisc').data('editable').options.validate;
  assert.match(validate('200'), /100%/);
  assert.equal(validate('100'), undefined);
  assert.equal(validate('16.67'), undefined);
  $(input).trigger($.Event('keydown', { key: 'Enter', which: 13 }));
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal($('a#extraDisc').text(), '10');
  $('#percentIcon').addClass('d-none');
  assert.equal(validate('200'), undefined);
});
