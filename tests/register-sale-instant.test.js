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

test('opening the picker keeps the selected outlet date instead of resetting it to terminal time', () => {
  const core = read('core/PosnicPro.js');
  const body = core.slice(core.indexOf('commonDate: function'), core.indexOf('okButtonClickListener: function'));
  let selected = '2026/12/25 09:14 PM';
  let options;
  let click;
  const field = {
    datepicker(config) { options = config; },
    click(handler) { click = handler; },
    show() {},
    val() { return selected; },
    data() { return { selectDate() { selected = 'overwritten'; } }; }
  };
  const $ = () => field;
  $.fn = field;
  const context = vm.createContext({ $, PosnicPro: { timeZone: () => 'America/New_York' } });
  for (const script of ['moment.js', 'moment-timezone-with-data.min.js']) vm.runInContext(read(script), context);
  vm.runInContext('({' + body.slice(0, body.indexOf("$('.field:last-child')")) + '}}).commonDate()', context);
  options.onShow?.();
  click();
  assert.equal(selected, '2026/12/25 09:14 PM');
});

test('a locked date uses checkout time even when the cart was opened earlier', () => {
  const now = '2026-12-26T03:10:45.231Z';
  assert.deepEqual(dates('2026/12/25 09:14 PM', 'America/New_York', now, false, true), Array(4).fill(now));
});

test('retry keeps the journalled instant while edits still need reconciliation', () => {
  const start = sales.indexOf('    saveSubmission: function');
  const end = sales.indexOf('    submissionJournal: function', start);
  const storage = new Map();
  const journal = require('../frontend/static/script/js/modules/js/order-journal').create({
    getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value)
  }, () => ({ server: 'shop', branch: 'outlet', user: 'staff' }));
  let picker = '2026/12/28 11:00 AM';
  const context = { API_URL: 'shop', PosnicPro: { sales: {}, local: { get: key => key } },
    $: () => ({ val: () => picker }) };
  const counter = vm.runInNewContext('({' + sales.slice(start, end) + '})', context);
  context.PosnicPro.sales = counter;
  counter.submissionJournal = () => journal;
  const submit = (date, total = 7, idempotencyKey = 'one') => {
    const params = { data: JSON.stringify({ idempotencyKey, date, total }) };
    counter.saveSubmission(params);
    return JSON.parse(params.data).date;
  };
  assert.equal(submit('2026-12-28T11:00:01Z'), '2026-12-28T11:00:01Z');
  assert.equal(submit('2026-12-28T11:00:07Z'), '2026-12-28T11:00:01Z');
  assert.throws(() => submit('2026-12-28T11:00:08Z', 8), /Resolve the previous/);
  picker = '2026/12/28 11:01 AM';
  assert.throws(() => submit('2026-12-28T11:01:00Z'), /Resolve the previous/);
  assert.equal(submit('2026-12-28T11:01:00Z', 7, 'two'), '2026-12-28T11:01:00Z');
});
