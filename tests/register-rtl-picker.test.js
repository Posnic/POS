'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

test('RTL register history contains closed date pickers even after the plugin writes an inline offset', t => {
  const read = file => fs.readFileSync(path.join(__dirname, '../frontend', file), 'utf8');
  const dom = new JSDOM('<html dir="rtl"><body><input id="day"></body></html>', { runScripts: 'outside-only' });
  const w = dom.window;
  t.after(() => w.close());
  const doc = w.document;
  doc.body.insertAdjacentHTML('beforeend', read('modules/registerReport.html'));
  const style = doc.createElement('style');
  style.textContent = read('static/style/css/rtl.css');
  doc.head.append(style);
  w.eval(read('static/script/js/jquery.min.js'));
  w.eval(read('static/style/plugins/datepicker/datepicker.js'));
  const picker = w.$('#day').datepicker().data('datepicker');
  const popup = picker.$datepicker[0];
  // JSDOM has no layout engine. Check the actual cascade priority against the plugin's inline left.
  const contained = () => Array.from(style.sheet.cssRules).some(rule =>
    rule.selectorText && rule.style.getPropertyPriority('left') === 'important' &&
    ['0', '0px'].includes(rule.style.left) && popup.matches(rule.selectorText));
  picker.show();
  assert.equal(contained(), false);
  picker.hide();
  assert.equal(popup.style.left, '-100000px');
  assert.ok(contained(), 'hidden picker must stay within the RTL viewport');
  doc.documentElement.dir = 'ltr';
  assert.equal(contained(), false);
  doc.documentElement.dir = 'rtl';
  assert.ok(contained());
  doc.querySelector('#view_registerreport').remove();
  assert.equal(contained(), false);
  doc.body.insertAdjacentHTML('beforeend', read('modules/registerReport.html'));
  picker.show();
  assert.equal(contained(), false);
});
