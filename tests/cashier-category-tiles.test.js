'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('optional category tiles wait for permissions and discard stale replies', () => {
  const src = fs.readFileSync(require.resolve('../frontend/static/script/js/modules/js/sales.js'), 'utf8');
  const html = fs.readFileSync(require.resolve('../frontend/dashboard.html'), 'utf8');
  assert.match(html, /PosnicPro\.sales\.loadCatTiles\(response\.categoryTiles\)/);
  assert.doesNotMatch(src, /PosnicPro\.sales\.loadCatTiles\(\)/);
  let branch = 'north';
  const reads = [];
  const PosnicPro = { sales: {}, local: { get: () => branch },
    get: (params, done) => reads.push({params, done}) };
  vm.runInNewContext(src.slice(src.indexOf('PosnicPro.sales._catTiles = {};'),
    src.indexOf('PosnicPro.resolveTile = function')), {PosnicPro});
  const sales = PosnicPro.sales;
  const reply = {data:[{id:'tea',tile_color:'green'}]};
  sales.loadCatTiles(false);
  assert.equal(reads.length, 0);
  sales.loadCatTiles(true);
  assert.equal(reads[0].params.data.branch_id, branch);
  branch = 'south';
  reads[0].done(reply);
  assert.equal(sales._catTiles.tea, undefined);
  sales.loadCatTiles(true);
  sales.loadCatTiles(false);
  reads[1].done(reply);
  assert.equal(sales._catTiles.tea, undefined);
  sales.loadCatTiles();
  reads[2].done(reply);
  assert.equal(sales._catTiles.tea.color, 'green');
  sales.loadCatTiles(false);
  assert.equal(sales._catTiles.tea, undefined);
});
