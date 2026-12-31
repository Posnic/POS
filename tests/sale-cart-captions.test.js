const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');

test('compact cart uses translated headers without changing monetary values or hidden data', () => {
    const dom = new JSDOM(fs.readFileSync('frontend/modules/sales_write.html', 'utf8'));
    try {
        const document = dom.window.document;
        const table = document.querySelector('#sales_table table');
        const labels = ['Qty', 'Unit', 'விலை', 'Disc', 'Tax', 'Total'];
        labels.forEach((label, i) => { table.tHead.rows[0].cells[i + 1].textContent = label; });
        const line = table.tBodies[0].insertRow();
        line.id = 'touch_row_demo';
        const values = ['Long product name', '2', 'ea', '12.00', '0%', '0%', '24.00', 'Edit', 'data'];
        values.forEach(value => { line.insertCell().textContent = value; });
        const source = fs.readFileSync('frontend/static/script/js/modules/js/sales.js', 'utf8');
        const start = source.indexOf('const cartLine = document.getElementById(row)');
        const end = source.indexOf('$("#" + row', start);
        assert.ok(start >= 0 && end > start);
        Function('document', 'row', source.slice(start, end))(document, line.id);
        assert.ok(line.hasAttribute('data-cart-captions'));
        assert.deepEqual(Array.from(line.cells, cell => cell.dataset.caption), [undefined, ...labels, undefined, undefined]);
        assert.deepEqual(Array.from(line.cells, cell => cell.textContent), values);
    } finally {
        dom.window.close();
    }
});
