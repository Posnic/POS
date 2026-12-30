const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

test('item CSV keeps later rowsâ€™ stock locations, punctuation and picking order', async () => {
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
    const labels = ['Rack #3, "Red"', 'ç®± 04 / Shelf B'];
    w.P.JSONToCSVConvertor([{ name: 'Old' }, { name: 'New', stock_locations: labels }], 'items', true);
    assert.deepEqual(JSON.parse(JSON.stringify(w.P.parseImportCsv(await blob.text()))), [
      ['name', 'stock_locations'], ['Old', ''], ['New', labels.join('\n')]
    ]);
    w.P.JSONToCSVConvertor([{ name: 'Safe', stock_locations: ['=1+2'] }], 'items', true);
    assert.equal(w.P.parseImportCsv(await blob.text())[1][1], "'=1+2");
  } finally { dom.window.close(); }
});
