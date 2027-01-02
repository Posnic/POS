const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../frontend/static/script/js/modules/js/items.js'), 'utf8');

function fixture() {
  let html = '';
  const requests = [];
  const app = { get(options, done, fail) { requests.push({ options, done, fail }); } };
  const $ = (selector) => selector === '<span>'
    ? { text: value => ({ html: () => String(value).replaceAll('<', '&lt;') }) }
    : { html: value => { html = value; }, on() {} };
  vm.runInNewContext(source.slice(0, source.indexOf('PosnicPro.itemdetails =')), { PosnicPro: app, $, FormData });
  const select = id => {
    app.items._openDocId = id;
    app.items.loadStockMoves({ _id: id, name: 'Rice' });
    return requests.at(-1);
  };
  return { select, read: () => html };
}

test('item history uses the selected ID and ignores late responses for an identically named item', () => {
  const { select, read } = fixture();
  const old = select('a'.repeat(24));
  const current = select('b'.repeat(24));
  assert.deepEqual(JSON.parse(current.options.data.filters), { view_item_id: 'b'.repeat(24) });
  current.done({ data: { list: [{ reference: 'S-000014', count: -1 }] } });
  const saved = read();
  assert.match(saved, /S-000014/);
  old.done({ data: { list: [] } });
  old.fail();
  assert.equal(read(), saved);
});

test('machine references can be expanded, ordinary bill numbers stay visible and escaped', () => {
  const { select, read } = fixture();
  const ref = 'f'.repeat(64);
  select('a'.repeat(24)).done({ data: { list: [
    { reference: ref }, { reference: 'S-000014' }, { reference: '<unsafe>' }
  ] } });
  assert.match(read(), /<summary[^>]*>ffffff…ffff<\/summary>f{64}<\/details>/);
  assert.match(read(), />S-000014<\/td>/);
  assert.doesNotMatch(read(), /<unsafe>/);
});

test('opening an item refreshes only its stale stock cell and current-page export', () => {
  const cells = [];
  const app = {};
  const $ = selector => selector === '<span>'
    ? { text: value => ({ html: () => String(value).replaceAll('<', '&lt;') }) }
    : { html: value => cells.push([selector, value]) };
  vm.runInNewContext(source.slice(0, source.indexOf('PosnicPro.itemdetails =')), { PosnicPro: app, $, FormData });
  const items = app.items;
  items._openDocId = 'abc';
  items._lastRows = ['abc','def'].map(_id => ({ _id, name: 'Tea', available_quantity: 1, track_inventory: true, unit: 'box' }));
  items.refreshRowStock({ _id: 'def', available_quantity: 8 });
  assert.equal(cells.length, 0);
  items.refreshRowStock({ _id: 'abc', track_inventory: true, available_quantity: 0, unit: 'box' });
  assert.equal(cells.length, 1);
  assert.match(cells[0][0], /data-id="abc".*i-col-stock/);
  assert.match(cells[0][1], /rs-pill unpaid.*0 box/);
  assert.deepEqual(items._lastRows.map(row => row.available_quantity), [0, 1]);
  items.refreshRowStock({ _id: 'abc', available_quantity: 3, unit: '<box>' });
  assert.match(cells[1][1], /3 &lt;box>/);
  assert.doesNotMatch(cells[1][1], /unpaid/);
  items.refreshRowStock({ _id: 'abc', track_inventory: false });
  assert.match(cells[2][1], /q-muted/);
});
