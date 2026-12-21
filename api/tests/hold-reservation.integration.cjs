'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const ItemRepository = require('../src/repositories/item.repository');
const { begin, pending, recoverRelease } = require('../src/services/hold-reservation');

test('keyed holds recover inventory on standalone MongoDB', async t => {
  const mongo = await MongoMemoryServer.create();
  const client = new MongoClient(mongo.getUri());
  t.after(async () => { await client.close(); await mongo.stop(); });
  const db = client.db('holds');
  // Bind only the disposable database, never the default connection.
  const repository = Object.create(ItemRepository.prototype);
  repository.collectionName = 'items';
  repository.getCollection = async name => db.collection(name);
  const items = db.collection('items');
  const commands = db.collection('sale_hold_commands');
  const scope = { license: new ObjectId(), branch_id: new ObjectId() };
  const context = { branchId: scope.branch_id, licenseId: scope.license, userId: new ObjectId() };
  const payload = { idempotencyKey: 'one' };
  const sale = { ...scope, submission_payload_hash: require('../src/utils/order-request-fingerprint')(payload),
    idempotency_key: require('../src/services/desktop-submission').identity(context, String(context.userId), payload) };
  const a = new ObjectId(), b = new ObjectId();
  const plan = new Map([[String(a), { quantity: 1 }], [String(b), { quantity: 2 }]]);
  const read = id => items.findOne({ _id: id });
  await items.insertMany([a, b].map(_id => ({
    _id, ...scope, available_quantity: 1, track_inventory: true,
  })));

  await t.test('a second item runs out after the first acknowledgement was lost', async () => {
    const original = await begin(db, sale, plan);
    await original.deduct(repository, 0);
    assert.equal(await pending(db, context, payload), true);
    assert.equal(await pending(db, { ...context, userId: new ObjectId() }, payload), false);
    assert.equal(await pending(db, { ...context, branchId: new ObjectId() }, payload), false);
    assert.equal((await read(a)).available_quantity, 0);
    await assert.rejects(begin(db, { ...sale, submission_payload_hash: 'changed' }, plan));
    await assert.rejects(begin(db, sale, new Map([[String(a), { quantity: 3 }]])));
    const retry = await begin(db, sale, plan);
    assert.equal((await retry.deduct(repository, 0)).available_quantity, 0);
    assert.equal(await retry.deduct(repository, 1), null);
    await retry.finish(true, 1);
    assert.equal(await pending(db, context, payload), false);
    await assert.rejects(original.finish(true, 1));
    assert.equal((await read(a)).available_quantity, 1);
    assert.equal((await read(b)).available_quantity, 1);
    assert.equal(await commands.countDocuments({ state: 'released' }), 1);
    await assert.rejects(begin(db, sale, plan));
    const refusal = await recoverRelease(db, { ...context, license: scope.license }, String(context.userId), payload);
    assert.equal(refusal.data.code, 'hold_stock_short');
  });

  await t.test('one insert winner, original closing quantities and no duplicate deductions', async () => {
    await items.updateOne({ _id: b }, { $set: { available_quantity: 2 } });
    payload.idempotencyKey = 'fresh';
    sale.idempotency_key = require('../src/services/desktop-submission').identity(context, String(context.userId), payload);
    const first = await begin(db, sale, plan);
    const second = await begin(db, sale, plan);
    await Promise.allSettled([first.deduct(repository, 0), second.deduct(repository, 0)]);
    assert.equal((await read(a)).available_quantity, 0);
    await items.updateOne({ _id: a }, { $inc: { available_quantity: 5 } });
    assert.equal((await second.deduct(repository, 0)).available_quantity, 0);
    await second.deduct(repository, 1);
    assert.equal((await first.deduct(repository, 1)).available_quantity, 0);
    const claims = await Promise.allSettled([first.lock(), second.lock()]);
    assert.equal(claims.filter(r => r.status === 'fulfilled').length, 1);
    const winner = claims[0].status === 'fulfilled' ? first : second;
    await db.collection('sales').insertOne({ ...sale, _id: winner.saleId });
    await winner.finish(false);
    assert.equal(await pending(db, context, payload), true);
    await assert.rejects(begin(db, sale, plan));
    assert.equal(await commands.countDocuments({ state: { $ne: 'released' } }), 0);
    for (const id of [a, b]) assert.deepEqual((await read(id)).extension_stock_effects, {});
    assert.equal((await read(a)).available_quantity, 5);
    assert.equal((await read(b)).available_quantity, 0);
  });

  for (const stop of ['first item', 'terminal write', 'cleanup']) {
    await t.test('new process recovers interrupted release after ' + stop, async () => {
      const request = { idempotencyKey: stop, items: ['first', 'second'] };
      const actor = String(context.userId);
      const branch = { license: scope.license, branchId: scope.branch_id };
      const input = { ...scope, submission_payload_hash: require('../src/utils/order-request-fingerprint')(request),
        idempotency_key: require('../src/services/desktop-submission').identity(branch, actor, request) };
      const ids = [new ObjectId(), new ObjectId()];
      await items.insertMany(ids.map(_id => ({ _id, ...scope, available_quantity: 10, track_inventory: true })));
      const lines = new Map(ids.map(id => [String(id), { quantity: 3 }]));
      const interrupted = {
        collection(name) {
          const collection = db.collection(name);
          const update = collection.updateOne.bind(collection);
          collection.updateOne = async (filter, change) => {
            const result = await update(filter, change);
            if ((stop === 'first item' && change.$inc?.available_quantity === 3) ||
                (stop === 'terminal write' && change.$set?.state === 'released') ||
                (stop === 'cleanup' && name === 'items' && change.$unset))
              throw new Error('lost reply');
            return result;
          };
          return collection;
        },
      };
      const command = await begin(interrupted, input, lines);
      for (let i = 0; i < ids.length; i++) await command.deduct(repository, i);
      await command.lock();
      await assert.rejects(command.finish(true), /lost reply/);
      assert.equal((await read(ids[0])).available_quantity, 10);
      assert.equal((await read(ids[1])).available_quantity, stop === 'first item' ? 7 : 10);
      assert.equal((await recoverRelease(db, branch, actor, { ...request, items: [] })).data.submission_outcome, 'unknown');
      assert.equal(await recoverRelease(db, branch, String(new ObjectId()), request), null);
      // Recover using independent clients in a fresh process, without any
      // reference to the executing command or its original connection.
      const script = `
        const { MongoClient, ObjectId } = require('mongodb');
        const { recoverRelease } = require('./src/services/hold-reservation');
        const [uri, license, branchId, actor, payload] = process.argv.slice(1);
        async function retry() {
          const client = new MongoClient(uri);
          try {
            const result = await recoverRelease(client.db('holds'), {
              license: new ObjectId(license), branchId: new ObjectId(branchId),
            }, actor, JSON.parse(payload));
            if (result.data.code !== 'hold_insert_rejected') throw new Error('unresolved hold');
          } finally { await client.close(); }
        }
        Promise.all([retry(), retry()]).catch(error => { console.error(error); process.exitCode = 1; });
      `;
      require('node:child_process').execFileSync(process.execPath,
        ['-e', script, mongo.getUri(), String(scope.license), String(scope.branch_id), actor, JSON.stringify(request)],
        { cwd: require('node:path').resolve(__dirname, '..'), windowsHide: true, timeout: 30000 });
      for (const id of ids) {
        assert.equal((await read(id)).available_quantity, 10);
        assert.deepEqual((await read(id)).extension_stock_effects, {});
      }
      assert.equal(await pending(db, context, request), false);
      assert.equal((await commands.findOne({ saleId: command.saleId })).plan, undefined);
      await assert.rejects(begin(db, input, lines));
    });
  }

  await t.test('legacy release without a count or a missing item receipt stays unresolved', async () => {
    const item = new ObjectId();
    const request = { idempotencyKey: 'legacy' };
    const actor = String(context.userId);
    const branch = { license: scope.license, branchId: scope.branch_id };
    const key = require('../src/services/desktop-submission').identity(branch, actor, request);
    const command = { ...scope, _id: String(scope.license) + ':' + key, saleId: new ObjectId(),
      payload: require('../src/utils/order-request-fingerprint')(request), state: 'releasing',
      plan: [{ id: String(item), quantity: 1 }], next: 1 };
    await items.insertOne({ ...scope, _id: item, available_quantity: 7 });
    await commands.insertOne(command);
    assert.equal((await recoverRelease(db, branch, actor, request)).data.submission_outcome, 'unknown');
    await commands.updateOne({ _id: command._id }, { $set: { reason: 'rejected', releaseCount: 1 } });
    await assert.rejects(recoverRelease(db, branch, actor, request), /Missing hold release evidence/);
    assert.equal(await pending(db, context, request), true);
    assert.equal((await read(item)).available_quantity, 7);
  });

  await t.test('fractional packs sell once, preserve a real shortage and replay the exact held balance', async () => {
    const id = new ObjectId();
    const deduct = qty => repository.deductStockIfAvailable(id, qty);
    await items.insertOne({ _id: id, ...scope, available_quantity: 0.3, track_inventory: true });
    const request = { ...sale, idempotency_key: 'fractional' };
    const fractional = new Map([[String(id), { quantity: 0.1 }]]);
    const hold = await begin(db, request, fractional);
    assert.equal((await hold.deduct(repository, 0)).available_quantity, 0.2);
    const retry = await begin(db, request, fractional);
    assert.equal((await retry.deduct(repository, 0)).available_quantity, 0.2);
    const results = await Promise.all([deduct(0.2), deduct(0.2)]);
    assert.equal(results.filter(Boolean).length, 1);
    assert.equal((await read(id)).available_quantity, 0);
    await hold.lock();
    await hold.finish(true, 1);
    assert.equal((await read(id)).available_quantity, 0.1);
    await items.updateOne({ _id: id }, { $set: { available_quantity: 0.199999999 } });
    assert.equal(await deduct(0.2), null);
    assert.equal((await read(id)).available_quantity, 0.199999999);
    await items.updateOne({ _id: id }, { $set: { available_quantity: 0.3 - 0.1 } });
    assert.equal((await deduct(0.2)).available_quantity, 0);
    assert.equal((await read(id)).available_quantity, 0);
  });

  await t.test('missing proof or another branch cannot authorize a deduction', async () => {
    const single = new Map([[String(a), { quantity: 1 }]]);
    const request = { ...sale, idempotency_key: 'two' };
    const foreign = await begin(db, { ...request, branch_id: new ObjectId(), idempotency_key: 'foreign' }, single);
    assert.equal(await foreign.deduct(repository, 0), null);
    await foreign.finish(true, 0);
    const attempt = await begin(db, request, single);
    await attempt.deduct(repository, 0);
    await items.updateOne({ _id: a }, { $unset: { extension_stock_effects: '' } });
    const retry = await begin(db, request, single);
    await assert.rejects(retry.deduct(repository, 0));
    assert.equal((await read(a)).available_quantity, 4);
  });
});
