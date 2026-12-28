const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('category styling follows permissions and ignores old branch and role responses', () => {
    const source = fs.readFileSync('frontend/static/script/js/modules/js/sales.js', 'utf8');
    const start = source.indexOf('PosnicPro.sales._catTiles = {};');
    const end = source.indexOf('PosnicPro.resolveTile =', start);
    assert.ok(start > 0 && end > start);
    const values = {branch_id_set: 'A', usertype: 'cashier'};
    const calls = [];
    let read = false;
    const PosnicPro = {
        sales: {},
        local: {get: key => values[key]},
        authority: {moduleAdmin: type => type === 'owner'},
        checkAccess: (module, action) => module === 'category' && action === 'read' && read,
        get: (request, done) => calls.push({request, done})
    };
    vm.runInNewContext(source.slice(start, end), {PosnicPro});
    const sale = PosnicPro.sales;
    const response = {data: {list: [{_id: 'c', tile_color: '#215846'}]}};
    sale.loadCatTiles();
    assert.equal(calls.length, 0);
    read = true;
    sale.loadCatTiles();
    assert.equal(calls[0].request.data.branch_id, 'A');
    values.branch_id_set = 'B';
    calls[0].done(response);
    assert.equal(sale._catTiles.c, undefined);
    sale.loadCatTiles();
    read = false;
    sale.loadCatTiles();
    assert.equal(calls.length, 2);
    calls[1].done(response);
    assert.equal(sale._catTiles.c, undefined);
    values.usertype = 'owner';
    sale.loadCatTiles();
    assert.equal(calls[2].request.data.branch_id, 'B');
    calls[2].done(response);
    assert.equal(sale._catTiles.c.color, '#215846');
    values.usertype = 'cashier';
    sale.loadCatTiles();
    assert.equal(sale._catTiles.c, undefined);
    assert.equal(calls.length, 3);
});
