const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { exportRow } = require('../api/src/utils/linked-variants');

function fixture() {
  let sequence = 0;
  class ObjectId {
    constructor(id) {
      this.value = id || String(++sequence);
    }
    toString() {
      return this.value;
    }
  }
  const state = { stock: new Map(), prices: new Map(), fail: 'stock', writes: 0 };
  const item = {
    _id: '1',
    name: 'Tea S',
    branch_id: 'north',
    variant_group_id: 'group',
    itemid: 'TEA-1',
    variant_value: 'S',
    variant_axis: 'Size',
    variant_parent_name: 'Tea',
    selling_price: 12,
    track_inventory: true,
    available_quantity: 11,
  };
  const collection = {
    findOne: () => ({}),
    countDocuments: async (filter) =>
      Number(item.linked_pending_history?.branch === filter['linked_pending_history.branch']),
    find: () => ({ sort: () => ({ toArray: () => [structuredClone(item)] }) }),
    updateOne: async (filter, update) => {
      if (update.$unset) {
        if (state.fail === 'ack') throw Error('crash before acknowledgement');
        if (state.fail === 'replace') {
          item.linked_pending_history.id = { value: 'newer' };
          return { matchedCount: 0 };
        }
        delete item.linked_pending_history;
      } else {
        assert.equal(filter.available_quantity.$eq, item.available_quantity);
        state.writes++;
        Object.assign(item, update.$set);
      }
      return { matchedCount: 1 };
    },
  };
  const repo = {
    getCollection: () => collection,
    readLinkedCatalogue: () => collection.find().sort().toArray(),
    checkPlan: () => -1,
    logItemChanges: async (_, before, after, context) => {
      if (state.fail === 'prices') throw Error('history unavailable');
      state.prices.set(context.linkedHistory.ids.selling_price.value, { before, after });
    },
  };
  class StockLogs {
    async createStockLog(record) {
      if (state.fail === 'stock') return { status: false };
      state.stock.set(record.operationId.value, record);
      return { status: true };
    }
  }
  function restart() {
    const mod = {};
    const imports = {
      mongodb: { ObjectId },
      '../repositories/stock-log.repository': StockLogs,
      '../sync/nudge': { nudgeSyncAgent() {} },
    };
    const source = readFileSync(require.resolve('../api/src/services/linked-variants'), 'utf8');
    const local = require('node:module').createRequire(
      require.resolve('../api/src/services/linked-variants'),
    );
    Function('module', 'require', source)(mod, (name) => imports[name] || local(name));
    return (mode, rows, token) =>
      mod.exports(
        repo,
        { mode, rows, token },
        { branchId: 'north', licenseId: 'test', loggedUserId: 'qa' },
      );
  }
  return { state, item, restart };
}
for (const failure of ['stock', 'prices', 'ack']) {
  test('history recovery after ' + failure + ' interruption and an intervening sale', async () => {
    const { state, item, restart } = fixture();
    state.fail = failure;
    const run = restart(),
      rows = [{ ...exportRow(item, item), stock: 0, selling_price: 15 }];
    const p = await run('preview', rows);
    assert.ok(p.token);
    const outcome = await run('apply', rows, p.token);
    assert.deepEqual(outcome.applied, [2]);
    assert.equal(outcome.pending, 1);
    assert.equal(item.available_quantity, 0);
    assert.ok(item.linked_pending_history);
    item.available_quantity = -1;
    state.fail = null;
    const again = restart();
    assert.equal((await again('preview', rows)).pending, 1);
    assert.deepEqual(await again('repair'), { repaired: 1, pending: 0 });
    assert.deepEqual(await again('repair'), { repaired: 0, pending: 0 });
    assert.equal(item.available_quantity, -1);
    assert.equal(state.writes, 1);
    assert.equal(state.stock.size, 1);
    assert.equal(state.prices.size, 1);
    const [record] = state.stock.values();
    assert.equal(record.opening_balance, '11');
    assert.equal(record.closing_balance, '0');
    assert.equal(record.count, '-11');
    assert.equal(record.changed_by_userid, 'qa');
    assert.equal((await again('preview', rows)).token, null);
  });
}
test('selling price hold after preview and before write blocks changes; expiry permits a new preview', async () => {
  const { state, item, restart } = fixture();
  const run = restart();
  const rows = [{ ...exportRow(item, item), version: '', selling_price: 40 }];
  const p = await run('preview', rows);
  assert.ok(p.token);
  item.selling_price_hold_until = new Date(Date.now() + 60000);
  await assert.rejects(run('apply', rows, p.token), /changed/);
  assert.equal(state.writes, 0);
  assert.equal(item.selling_price, 12);
  assert.equal((await run('preview', rows)).token, null);
  item.selling_price_hold_until = new Date(0);
  assert.ok((await run('preview', rows)).token);
});

test('a concurrent replacement stays pending and is not counted as repaired', async () => {
  const { state, item, restart } = fixture();
  const run = restart();
  const rows = [{ ...exportRow(item, item), stock: 0 }];
  const preview = await run('preview', rows);
  assert.equal((await run('apply', rows, preview.token)).pending, 1);
  state.fail = 'replace';
  assert.deepEqual(await restart()('repair'), { repaired: 0, pending: 1 });
  assert.equal(item.linked_pending_history.id.value, 'newer');
  assert.equal((await restart()('preview', rows)).pending, 1);
  assert.equal(state.writes, 1);
});
