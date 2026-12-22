'use strict';

const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const { MongoClient, ObjectId } = require('mongodb');
const parked = require('../src/services/parked-sales');

// Interpose only on the test database's marker writes. Use the real driver
// and let the first batch commit before simulating an interruption.
function afterFirstBatch(db, interrupt) {
  const settings = db.collection('settings');
  const write = settings.bulkWrite.bind(settings);
  let first = true;
  settings.bulkWrite = async operations => {
    const result = await write(operations);
    if (first) {
      first = false;
      assert.equal(result.upsertedCount, 500);
      await interrupt();
    }
    return result;
  };
  return { collection: name => name === 'settings' ? settings : db.collection(name) };
}

if (require.main === module && process.send) {
  process.once('message', async ({ uri, scope }) => {
    const client = await MongoClient.connect(uri);
    const db = afterFirstBatch(client.db('batch_a'), () => process.exit(73));
    await parked.clearAll(db, scope);
    throw new Error('Expected interruption after the first batch');
  });
}

module.exports = async function interruptedClear({
  uri, client, apiClient, branch, otherBranch, license, cfg, SyncState, pushCollection, pullCollection,
}) {
  const origin = client.db('batch_a'), peer = client.db('batch_b');
  const cloud = client.db('batch_cloud'), outside = client.db('batch_foreign');
  const local = apiClient.db('batch_a');
  const state = new SyncState(origin);
  const scope = { branchId: String(branch), licenseId: String(license), userId: String(new ObjectId()) };
  const push = name => pushCollection(origin, state, cfg('batch-a'), name);
  const pull = name => pullCollection(peer, new SyncState(peer), cfg('batch-b'), name);
  const visible = async name => (await parked.reviewClear(apiClient.db(name), scope)).count;
  const markers = db => db.collection('settings').countDocuments({ kind: 'parked_sale_clearance' });
  await cloud.collection('branches').insertMany([{ _id: branch, license }, { _id: otherBranch, license }]);
  const rows = Array.from({ length: 1025 }, (_, i) => ({
    sales_id: 'Batch-' + i, branch_id: branch, license, sale_process: 'Hold',
    payment_status: 'Unpaid', sales_total: 40, updated_date: new Date(),
  }));
  await origin.collection('sales').insertMany(rows);
  assert.equal(await push('sales'), 1025);
  assert.equal(await pull('sales'), 1025);
  const first = await parked.reviewClear(local, scope);
  assert.equal(first.count, 1025);
  const child = fork(__filename, [], { execArgv: [], timeout: 30000 });
  const exited = once(child, 'exit');
  child.send({ uri, scope: { ...scope, revision: first.revision } });
  assert.deepEqual(await exited, [73, null]);
  assert.equal(await markers(origin), 500);
  assert.equal(await push('settings'), 500);
  assert.equal(await visible('batch_b'), 1025);
  assert.equal(await pull('settings'), 500);
  for (const db of [origin, peer, cloud]) assert.equal(await visible(db.databaseName), 525);
  assert.deepEqual(await parked.clearAll(local, { ...scope, revision: first.revision }), { changed: true });
  console.log('PASS process exit after 500, offline peer caught up, stale confirmation rejected');
  const second = await parked.reviewClear(local, scope);
  const db = afterFirstBatch(local, async () => {
    // A different settings write advances the checkpoint while this action is still running.
    await origin.collection('settings').insertOne({
      _id: 'test-branch-setting', branch_id: branch, license, updated_date: new Date(),
    });
    assert.equal(await push('settings'), 501);
  });
  assert.deepEqual(await parked.clearAll(db, { ...scope, revision: second.revision }), { cleared: 525 });
  const sent = await push('settings');
  console.log('Final batch pushed', sent, 'markers on origin and cloud', await markers(origin), await markers(cloud));
  assert.equal(sent, 25);
  assert.equal(await pull('settings'), 526);
  assert.equal(await pull('settings'), 0);
  assert.equal(await push('settings'), 0);
  for (const replica of [origin, peer, cloud]) {
    assert.equal(await markers(replica), 1025);
    assert.equal(await visible(replica.databaseName), 0);
    assert.equal(await replica.collection('sales').countDocuments({
      sale_process: 'Hold', payment_status: 'Unpaid', sales_total: 40,
    }), 1025);
  }
  // The ordinary tenant preference is shared. Neither sales nor their
  // visibility markers should be delivered to the other outlet.
  const denied = new SyncState(outside);
  const shared = await pullCollection(outside, denied, cfg('batch-foreign'), 'settings');
  console.log('Other branch settings', shared, 'clearance markers', await markers(outside));
  assert.equal(shared, 1);
  assert.ok(await outside.collection('settings').findOne({ _id: 'test-branch-setting' }));
  assert.equal(await markers(outside), 0);
  assert.equal(await pullCollection(outside, denied, cfg('batch-foreign'), 'sales'), 0);
  console.log('PASS 1025 hidden, all sales intact, no repeats, foreign branch excluded');

  // A pre-upgrade till can already contain settings from other outlets.
  // A misplaced marker cannot hide a local hold or get silently reassigned.
  const misplaced = await peer.collection('settings').findOne({ kind: 'parked_sale_clearance' });
  const key = { _id: misplaced._id };
  await peer.collection('settings').updateOne(key, { $set: { branch_id: otherBranch } });
  const peerApi = apiClient.db('batch_b');
  const remaining = await parked.reviewClear(peerApi, scope);
  assert.equal(remaining.count, 1);
  assert.deepEqual(await parked.clearAll(peerApi, { ...scope, revision: remaining.revision }), { changed: true });
  assert.deepEqual((await peer.collection('settings').findOne(key)).branch_id, otherBranch);
  console.log('PASS stale foreign marker neither hides nor changes ownership');
};
