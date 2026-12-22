'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');

function fixture(t) {
  const dom = new JSDOM(`<select id="branch_name" class="select-current-branches"></select>
    <div id="change_branch_list"></div><div id="header_branch_list"></div>
    <select class="load-branch" multiple></select><select class="load-select-branch"></select>`,
    { runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const w = dom.window;
  const $ = w.$ = require('jquery')(w);
  $.fn.select2 = function () { return this; };
  w.__posnicDashboardSelects = () => {};
  const calls = [];
  const source = fs.readFileSync('frontend/static/script/js/core/PosnicPro.js', 'utf8');
  const start = source.indexOf('    getBranchDropdownOption:');
  const end = source.indexOf('    getBranchTaxList:', start);
  const p = w.PosnicPro = w.eval('({' + source.slice(start, end) + '})');
  const values = { branch_id_set: 'a', usertype: 'owner' };
  p.authority = { installationOwner: () => true };
  p.local = { get: key => values[key] };
  p.get = (path, ok, fail) => calls.push({ path, ok, fail });
  const reply = label => ({ type: 'success', data: [
    { id: 'a', branch_name: 'Current' },
    { id: 'b', branch_name: label, branch_image: 'icon "2".png' },
  ] });
  return { $, p, values, calls, reply };
}

test('checkout startup shares branch lookup and retains a selection after first paint', t => {
  const { $, p, calls, reply } = fixture(t);
  p.getBranchDropdownOption('startup');
  p.getBranchDropdownOption('startup');
  assert.equal(calls.length, 1);
  const label = 'Tea <Central> & "West"';
  calls[0].ok(reply(label));
  assert.equal($('#branch_name').val(), 'a');
  assert.equal($('#branch_name option').length, 3);
  assert.equal($('#change_branch_list a').text(), label);
  assert.equal($('.load-branch option:last').text(), label);
  assert.equal($('.load-select-branch option:last').attr('data-logo'), 'icon "2".png');
  assert.equal($('.load-branch option').length, 4);
  $('#branch_name').val('b');
  p.getBranchDropdownOption('startup');
  assert.equal(calls.length, 1);
  assert.equal($('#branch_name').val(), 'b');
});

test('manual refresh wins over stale replies and switching outlets invalidates startup state', t => {
  const { $, p, calls, reply, values } = fixture(t);
  p.getBranchDropdownOption('startup');
  p.getBranchDropdownOption();
  calls[1].ok(reply('New'));
  calls[0].ok(reply('Old'));
  assert.equal($('#branch_name option:last').text(), 'New');
  values.branch_id_set = 'b';
  p.getBranchDropdownOption('startup');
  assert.equal(calls.length, 3);
  calls[2].ok(reply('Second'));
  assert.equal($('#branch_name').val(), 'b');
});

test('late report inflation leaves header state alone and literal options reach each selector', t => {
  const { $, p, reply } = fixture(t);
  p.authority.installationOwner = () => false;
  p.setBranchDropdownOption(reply('Central').data);
  assert.equal($('#branch_name option').length, 2);
  const pane = $('<section><select class="load-branch" multiple></select>' +
    '<select class="load-branch" multiple></select><select class="load-select-branch"></select></section>');
  p.setBranchDropdownOption(reply('New & <East>').data, pane);
  assert.equal($('#branch_name option:last').text(), 'Central');
  assert.equal($('#header_branch_list button:last').text(), 'Central');
  assert.equal(pane.find('option[name=selectall]').length, 2);
  assert.equal(pane.find('option[value=b]').length, 3);
  assert.ok(pane.find('option[value=b]').toArray().every(option => option.text === 'New & <East>'));
  assert.deepEqual(pane.find('.load-branch').first().val(), ['a','b']);
});

test('a late response from a different active branch is ignored', t => {
  const { $, p, values, calls, reply } = fixture(t);
  p.getBranchDropdownOption('startup');
  values.branch_id_set = 'b';
  calls[0].ok(reply('Former branch'));
  assert.equal($('#branch_name option').length, 0);
  p.getBranchDropdownOption('startup');
  assert.equal(calls.length, 2);
});

test('a failed branch request can be retried', t => {
  const { p, calls } = fixture(t);
  p.getBranchDropdownOption('startup');
  calls[0].fail();
  p.getBranchDropdownOption('startup');
  assert.equal(calls.length, 2);
});

test('saved labels survive a pending startup reply and preserve the selected outlet', t => {
  const { $, p, calls, reply } = fixture(t);
  p.getBranchDropdownOption('startup');
  p.updateBranchLabel('a', 'Updated Bakery');
  calls[0].ok(reply('Old label'));
  assert.equal($('#header_branch_list [aria-current]').text(), 'Updated Bakery');
  $('#branch_name').val('b');
  $('.load-branch').val(['a']);
  let changes = 0;
  $('select').on('change', () => changes++);
  const label = 'Tea <West>';
  p.updateBranchLabel('b', label);
  assert.equal($('#header_branch_list button:last').text(), label);
  assert.equal($('#change_branch_list a').text(), label);
  assert.equal($('#branch_name option:selected').text(), label);
  assert.equal($('.load-branch option:selected').val(), 'a');
  assert.equal($('#header_branch_list [aria-current]').text(), 'Updated Bakery');
  assert.equal(changes, 0);
  assert.equal(calls.length, 1);
});
