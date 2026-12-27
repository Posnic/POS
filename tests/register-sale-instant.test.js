'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = name => fs.readFileSync(path.join(__dirname, '../frontend/static/script/js', name), 'utf8');
const sales = read('modules/js/sales.js');
function dates(value, zone, now, editing = false, locked = false) {
  const context = vm.createContext({
    PosnicPro: { sales: {}, timeZone: () => zone, local: { get: () => String(!locked) } },
    $: () => ({ val: () => value, hasClass: name => name === 'commonEditDate' && editing })
  });
  for (const script of ['moment.js', 'moment-timezone-with-data.min.js']) vm.runInContext(read(script), context);
  context.moment.now = () => Date.parse(now);
  const start = sales.indexOf('PosnicPro.sales.checkoutDate = function');
  if (start >= 0) vm.runInContext(sales.slice(start, sales.indexOf('\n};', start) + 3), context);
  const fields = [...sales.matchAll(/^\s*date: (.*(?:#time-format|checkoutDate).*),\s*$/gm)];
  assert.equal(fields.length, 4);
  return fields.map(([, expression]) => vm.runInContext(expression, context));
}

test('Classic sends an unambiguous instant across UTC midnight on every checkout path', () => {
  const instant = '2026-12-26T02:14:38.241Z';
  assert.deepEqual(dates('2026/12/25 09:14 PM', 'America/New_York', instant), Array(4).fill(instant));
});

test('the current minute in both occurrences of a repeated hour uses its actual offset', () => {
  for (const hour of ['05', '06']) {
    const instant = '2026-11-01T' + hour + ':24:34.101Z';
    assert.deepEqual(dates('2026/11/01 1:24 AM', 'America/New_York', instant), Array(4).fill(instant));
  }
});

test('backdating uses the offset on the chosen day and supports fractional zones', () => {
  const now = '2026-12-26T02:14:10Z';
  assert.deepEqual(dates('2026/07/15 12:05 AM', 'America/New_York', now), Array(4).fill('2026-07-15T04:05:00.000Z'));
  assert.deepEqual(dates('2026/12/26 12:05 PM', 'Asia/Kolkata', now), Array(4).fill('2026-12-26T06:35:00.000Z'));
});

test('keep the separate edit picker contract and already qualified timestamps intact', () => {
  const now = '2026-12-26T02:14:10Z';
  const edit = '2026/12/26 07:44 AM';
  assert.deepEqual(dates(edit, 'America/New_York', now, true), Array(4).fill(edit));
  assert.deepEqual(dates(now, 'America/New_York', now), Array(4).fill(now));
});

test('outlet clock refresh preserves edits, calendar ownership and unrelated controls', t => {
  const { JSDOM } = require('jsdom');
  const dom = new JSDOM('<input class="commonDate" id="sale"><input class="commonDate" id="purchase">' +
    '<input id="other"><section><input class="field" value="keep"></section>', { runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const w = dom.window, $ = w.$ = w.jQuery = require('jquery')(w);
  for (const script of ['moment.js', 'moment-timezone-with-data.min.js',
    '../../style/plugins/datepicker/datepicker.js', '../../style/plugins/datepicker/i18n/datepicker.en.js']) {
    w.eval(read(script));
  }
  const core = read('core/PosnicPro.js');
  const body = core.slice(core.indexOf('commonDate: function'), core.indexOf('commonEditDate: function'));
  w.PosnicPro = w.eval('({' + body + '})');
  w.PosnicPro.timeZone = () => 'America/New_York';
  $('#other').datepicker({ language: 'en' });
  const other = $('#other').data('datepicker');
  const field = $('.field')[0];
  w.PosnicPro.commonDate();
  w.PosnicPro.commonDate();
  const picker = $('#sale').data('datepicker');
  const button = picker.$datepicker.find('[data-outlet-date-ok]')[0];
  assert.equal($('[data-outlet-date-ok]').length, 2);
  assert.equal(other.$datepicker.find('button[data-outlet-date-ok]').length, 0);
  const selected = '2026/12/25 09:14 PM';
  $('#sale').val(selected).trigger('focus').trigger('click');
  assert.equal($('#sale').val(), selected);
  assert.equal(picker.visible, true);
  assert.equal(other.visible, false);
  w.PosnicPro.commonDate(true);
  assert.equal($('#sale').val(), selected);
  button.click();
  assert.equal(picker.visible, false);
  $('#purchase').val('previous').attr('data-outlet-clock', 'previous');
  w.PosnicPro.commonDate(true);
  assert.equal($('#sale').val(), selected);
  assert.notEqual($('#purchase').val(), 'previous');
  assert.equal($('.field')[0], field);
  assert.equal(field.getAttribute('style'), null);
  w.PosnicPro.commonDate();
  assert.equal(picker.$datepicker.find('[data-outlet-date-ok]')[0], button);
  assert.equal($('[data-outlet-date-ok]').length, 2);
});

test('a locked date uses checkout time even when the cart was opened earlier', () => {
  const now = '2026-12-26T03:10:45.231Z';
  assert.deepEqual(dates('2026/12/25 09:14 PM', 'America/New_York', now, false, true), Array(4).fill(now));
});
