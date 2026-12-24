const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
test('stock ledger rows and CSV show three-decimal quantities without floating-point noise', () => {
  const dom = new JSDOM('<div id="stocklogs_list_rows"></div><div id="stocklogs_list_paging"></div>', { runScripts: 'outside-only' });
  const w = dom.window;
  try {
    w.eval(fs.readFileSync('frontend/static/script/js/jquery.min.js', 'utf8'));
    const row = { _id: 'test', item_name: 'Onion', count: 98 - 98.395, opening_balance: 98.395, closing_balance: 98, string_date: 'now' };
    w.PosnicPro = { i18n: { t: (k, v) => v }, convertDate: v => v, listDoc: { activeId: () => null }, listFilter: { legacyFilters: () => ({}), request: (k, p, cb) => cb({ data: { list: [row], total: 1 } }) } };
    w.eval(fs.readFileSync('frontend/static/script/js/modules/js/stocklog.js', 'utf8'));
    const logs = w.PosnicPro.stocklogs;
    logs.mountFilters = () => {};
    logs.loadList(1);
    const cells = w.$('#stocklogs_list_rows tbody td');
    assert.equal(cells.eq(5).text(), '98.395');
    assert.equal(cells.eq(6).text(), '-0.395');
    assert.equal(cells.eq(7).text(), '98');
    assert.deepEqual(Array.from(logs._csvSpec().map(row)).slice(6), [98.395, -0.395, 98]);
    assert.equal(logs.quantity('N/A'), 'N/A');
    assert.equal(logs.quantity(null), null);
    assert.equal(logs.quantity(0), 0);
    assert.equal(logs.quantity(1.769000000000001), 1.769);
  } finally { w.close(); }
});

test('All movements opens the selected item by ID across dates without stale text or activity filters', () => {
  const dom = new JSDOM('<div id="i_doc_moves"></div>', { runScripts: 'outside-only' });
  const w = dom.window;
  try {
    w.eval(fs.readFileSync('frontend/static/script/js/jquery.min.js', 'utf8'));
    const id = 'a'.repeat(24);
    const name = 'Tea / Large & "new"';
    const state = { search: 'Old', field: 'process', exact: true, _picked: true, pickedId: 'b'.repeat(24),
      preset: 'today', from: 'yesterday', to: 'today', extra: { process: 'Add Sale' } };
    let destination;
    w.hasher = { setHash: value => { destination = value; } };
    w.PosnicPro = {
      get: (_, done) => done({ data: { list: [{ reference: 'QA1', count: 1 }] } }),
      listFilter: { state: () => state, render() {} },
    };
    const read = file => fs.readFileSync('frontend/static/script/js/modules/js/' + file + '.js', 'utf8');
    w.eval(read('stocklog'));
    const items = read('items');
    w.eval(items.slice(0, items.indexOf('PosnicPro.itemdetails =')));
    const app = w.PosnicPro;
    app.items._openDocId = id;
    app.items.loadStockMoves({ _id: id, name });
    const logs = app.stocklogs;
    logs._chrome = logs.mountFilters = () => {};
    let loads = 0;
    logs.loadList = () => { loads++; };
    assert.equal(w.$('#i_doc_moves a .lang_view_all').length, 1);
    w.$('#i_doc_moves a')[0].click();
    assert.equal(destination, 'stocklogs');
    logs.showDataTablePage();
    assert.equal(loads, 1);
    assert.deepEqual({ ...state.extra }, { view_item_id: id });
    assert.equal(state.itemLabel, name);
    assert.equal(state.search, '');
    assert.equal(state.preset, 'all');
    assert.equal(state.from, null);
    assert.equal(state.to, null);
    assert.ok(!state._picked && !state.exact);
    state.preset = 'last7';
    logs.showDataTablePage();
    assert.equal(state.preset, 'last7');
  } finally { w.close(); }
});
