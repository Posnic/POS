'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const read = file => fs.readFileSync(path.join(__dirname, '..', 'frontend/static', file), 'utf8');

test('dashboard Select2 uses stylesheet widths and retains selection and placeholder on late pane load', t => {
  const dom = new JSDOM(`<div dir="rtl">
    <select class="select2" multiple id="branches" data-placeholder="Select branch">
      <option value="a">Shop A</option><option value="b">Shop B</option>
    </select>
    <select class="select2" id="currency"><option value="INR">Rupee</option></select>
    <select id="custom" multiple></select>
  </div>`, {runScripts:'outside-only'});
  const w = dom.window;
  t.after(() => w.close());
  w.eval(read('script/js/jquery.min.js'));
  w.eval(read('script/js/plugins/select2/select2.min.js'));
  const $ = w.jQuery;
  const core = read('script/js/core/PosnicPro.js');
  const start = core.indexOf('function __posnicDashboardSelects(');
  const mount = w.eval('(' + core.slice(start, core.indexOf('\n}', start) + 2) + ')');
  const width = $.fn.css;
  const writes = [];
  $.fn.css = function(name, value) {
    if (name === 'width' && value !== undefined) writes.push(value);
    return width.apply(this, arguments);
  };
  mount();
  const branches = $('#branches');
  const original = branches.data('select2');
  const search = branches.next().find('input');
  assert.equal(search.attr('placeholder'), 'Select branch');
  assert.equal(branches.next().attr('dir'), 'rtl');
  assert.equal($('#currency').select2('data')[0].id, 'INR');
  let changes = 0;
  branches.on('change', () => changes++);
  branches.select2('val', ['b']);
  assert.equal(changes, 1);
  assert.equal(branches.select2('data')[0].text, 'Shop B');
  assert.equal(branches.next().find('.select2-selection__choice').length, 1);
  branches.val([]).trigger('change');
  assert.equal(search.attr('placeholder'), 'Select branch');
  $('body').append('<select class="select2" id="late" multiple><option selected>x</option></select>');
  mount();
  assert.equal($('#late').select2('data')[0].text, 'x');
  assert.equal(original, branches.data('select2'));
  assert.equal($('#custom').data('select2'), undefined);
  const panel = $('<dialog open>').appendTo('body');
  panel.append(branches);
  mount(branches, panel);
  assert.equal(branches.data('select2').options.get('dropdownParent')[0], panel[0]);
  assert.equal(branches.next().find('input').attr('placeholder'), 'Select branch');
  assert.deepEqual(writes, []);
  $('#custom').select2();
  assert.ok(writes.length, 'independently configured widgets retain stock sizing');
});
