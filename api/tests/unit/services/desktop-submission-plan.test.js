'use strict';

const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient } = require('mongodb');
const { prepare, lookup } = require('../../../src/services/desktop-submission');
const { _reset } = require('../../../src/db/ensure-index');

test('first checkout and replay use bounded reads in a branch with history', async () => {
  const server = await MongoMemoryServer.create();
  const client = new MongoClient(server.getUri());
  try {
    await client.connect();
    const db = client.db('checkout_history');
    const sales = db.collection('sales');
    const scope = { license: 'shop', branchId: 'till' };
    const base = { license: scope.license, branch_id: scope.branchId };
    const payload = { idempotencyKey: 'test-order', total: 25 };
    await sales.createIndex({ license: 1, branch_id: 1, sales_total: -1 });
    await sales.insertMany(
      Array.from({ length: 5000 }, (_, i) => ({
        ...base,
        sales_total: i,
        idempotency_key: 'previous-' + i,
      }))
    );
    await db.command({ profile: 2, filter: { ns: 'checkout_history.sales', op: 'query' } });
    try {
      expect(await lookup(db, scope, 'cashier', payload)).toBeNull();
      const doc = { ...base };
      expect(await prepare(db, scope, 'cashier', payload, doc)).toBeNull();
      await sales.insertOne(doc);
      expect((await lookup(db, scope, 'cashier', payload))._id).toEqual(doc._id);
      expect(await lookup(db, scope, 'other', payload)).toBeNull();
      const otherBranch = { ...scope, branchId: 'other' };
      const otherShop = { ...scope, license: 'other' };
      expect(await lookup(db, otherBranch, 'cashier', payload)).toBeNull();
      expect(await lookup(db, otherShop, 'cashier', payload)).toBeNull();
      await expect(lookup(db, scope, 'cashier', { ...payload, total: 26 })).rejects.toThrow();
    } finally {
      await db.command({ profile: 0, filter: 'unset' });
    }
    const reads = await db.collection('system.profile').find({ op: 'query' }).toArray();
    expect(reads).toHaveLength(7);
    expect(reads.map((read) => read.docsExamined)).toEqual([0, 0, 1, 0, 0, 0, 1]);
    for (const read of reads) {
      expect(read.planSummary).toContain('idempotency_key');
      expect(read.keysExamined).toBeLessThanOrEqual(2);
    }
  } finally {
    _reset();
    await client.close();
    await server.stop();
  }
}, 60000);
