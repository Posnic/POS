const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

test('item CSV preserves location order and escapes spreadsheet text on both export paths', async () => {
  const src = fs.readFileSync(path.join(__dirname, '../frontend/static/script/js/core/PosnicPro.js'), 'utf8');
  const dom = new JSDOM('', { runScripts: 'outside-only' });
  try {
    const w = dom.window;
    const start = src.indexOf('JSONToCSVConvertor: function');
    w.eval('window.P = {' + src.slice(start, src.indexOf('    importTableFile:', start)) +
      src.slice(src.indexOf('importTableHeader: function'), src.indexOf('/*** Common Function For LocalStorage', start)));
    const sample = fs.readFileSync(path.join(__dirname, '../frontend/static/Import_sample_files/items.csv'), 'utf8');
    const [headers, first] = w.P.parseImportCsv(sample);
    assert.ok(w.P.importTableHeader('items').includes('stock_locations'));
    assert.equal(first[headers.indexOf('stock_locations')], 'Rack 5 / Shelf 2');
    for (const header of ['Location', 'Item Location', 'Stock Location', 'Locations', 'stock_location']) {
      assert.equal(w.P.importHeaderAlias('items')[header.toLowerCase()], 'stock_locations');
    }
    let blob;
    w.Blob = Blob;
    w.PosnicPro = { reportExport: { _download(value) { blob = value; } } };
    const labels = ['Rack #3, "Red"', '\u7bb1 04 / Shelf B'];
    w.P.JSONToCSVConvertor([{ name: 'Old' }, { name: 'New', stock_locations: labels }], 'items', true);
    assert.deepEqual(JSON.parse(JSON.stringify(w.P.parseImportCsv(await blob.text()))), [
      ['name', 'stock_locations'], ['Old', ''], ['New', labels.join('\n')]
    ]);
    w.P.JSONToCSVConvertor([{ name: 'Safe', stock_locations: ['=1+2'] }], 'items', true);
    assert.equal(w.P.parseImportCsv(await blob.text())[1][1], "'=1+2");
    const mapStart = src.indexOf('var headers = lines[0];', src.indexOf('try { lines = PosnicPro.parseImportCsv'));
    const mapEnd = src.indexOf('var params = {', src.indexOf('var resultData = result.filter', mapStart));
    const map = Function('lines', 'PosnicPro', '$', 'var result=[];' + src.slice(mapStart, mapEnd) + 'return resultData;');
    const jq = { map: (a, fn) => a.map(fn), inArray: (key, arr) => arr.indexOf(key) };
    w.P.importAction = 'items';
    const external = map([['SKU', 'Location'], ["'@SKU", "'=Bin"]], w.P, jq);
    assert.equal(external[0].itemid, "'@SKU");
    assert.equal(external[0].stock_locations, "'=Bin");
    const values = ['=1+2', '+SUM(A1)', '-A2', '@Shelf', "'=literal", "O'Brien", '  =A1', '-42'];
    const rows = values.map((v) => ({ name: v, itemid: v, stock_locations: [v, 'Bin B'] }));
    w.P.JSONToCSVConvertor(rows, 'items', true);
    const standard = w.P.parseImportCsv(await blob.text());
    let listBlob;
    w.Blob = Blob;
    w.URL.createObjectURL = (value) => { listBlob = value; return 'blob:test'; };
    w.URL.revokeObjectURL = () => {};
    w.HTMLAnchorElement.prototype.click = () => {};
    w.PosnicPro = w.P;
    const list = src.indexOf('PosnicPro.listExport = {');
    w.eval(src.slice(list, src.indexOf('    all: function (cfg)', list)) + '};');
    w.P.listExport.save([['Name', 'SKU', 'Stock locations'], ...rows.map((r) => [r.name, r.itemid, r.stock_locations.join('\n')])], 'items.csv');
    for (const parsed of [standard, w.P.parseImportCsv(await listBlob.text())]) {
      for (const record of parsed.slice(1)) {
        for (const value of record) {
          if (value !== '-42') assert.doesNotMatch(value, /^\s*[=+@-]/);
        }
      }
      const imported = map(parsed, w.P, jq);
      assert.deepEqual(Array.from(imported, (r) => r.name), values);
      assert.deepEqual(Array.from(imported, (r) => r.itemid), values);
      const renamed = [['Product Name', 'Item Code', 'Location', 'posnic_csv_escapes'], ...parsed.slice(1)];
      const aliased = map(renamed, w.P, jq);
      assert.deepEqual(Array.from(aliased, (r) => r.name), values);
      assert.deepEqual(Array.from(aliased, (r) => r.itemid), values);
      assert.deepEqual(Array.from(aliased, (r) => r.stock_locations), rows.map((r) => r.stock_locations.join('\n')));
      assert.deepEqual(Array.from(imported, (r) => r.stock_locations), rows.map((r) => r.stock_locations.join('\n')));
    }
  } finally { dom.window.close(); }
});
