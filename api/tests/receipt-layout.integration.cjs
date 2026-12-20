'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const { formats } = require('../src/helpers/receipt-design');
const { edit } = require('../src/services/receipt-layout');

test('receipt editor scopes edits and preserves Classic layouts across competing saves', async t => {
  const mongo = await MongoMemoryServer.create();
  const client = new MongoClient(mongo.getUri());
  t.after(async () => {
    await client.close();
    await mongo.stop();
  });
  const db = client.db('layouts');
  const branches = db.collection('branches');
  const scope = { branchId: new ObjectId(), licenseId: new ObjectId() };
  const other = { _id: new ObjectId(), license: scope.licenseId, branch_name: 'Other' };
  await branches.insertMany([
    { _id: scope.branchId, license: scope.licenseId, branch_name: 'Test', unrelated: true },
    other,
  ]);
  const { data } = await edit(db, scope, null);
  assert.equal(data.presentation.unrelated, undefined);
  assert.equal((await edit(db, { ...scope, licenseId: new ObjectId() }, null)).status, 403);
  const layouts = {};
  const sizes = {};
  for (const format of Object.keys(formats)) {
    layouts[format] = {
      fontSize: 12,
      blocks: ['store', 'transaction', 'items', 'totals'].map(type => ({ id: type, type })),
    };
    sizes[format] = 12;
  }
  const input = {
    revision: data.revision, paper: '80', sizes, heading: 'Test',
    initial: { version: 1, defaultFormat: '80', layouts },
  };
  assert.equal((await edit(db, scope, { ...input, paper: 'other' })).status, 400);
  assert.equal((await edit(db, scope, { ...input, sizes: { ...sizes, a5: 200 } })).status, 400);
  assert.equal((await edit(db, { ...scope, branchId: other._id }, input)).status, 409);
  const results = await Promise.all(['A', 'B'].map(heading => edit(db, scope, { ...input, heading })));
  assert.equal(results.filter(r => r.status === 409).length, 1);
  const winner = results.find(r => r.data).data;
  assert.equal(winner.revision, (await edit(db, scope, null)).data.revision);
  const legacy = winner.presentation.receipt_designs;
  delete legacy.layouts.a5;
  delete legacy.layouts['112'];
  legacy.layouts.a4.blocks[0].extra = 'preserve';
  await branches.updateOne({ _id: scope.branchId }, { $set: { receipt_designs: legacy } });
  const fresh = (await edit(db, scope, null)).data;
  const saved = await edit(db, scope, { ...input, revision: fresh.revision, paper: 'a5',
    sizes: { ...sizes, a5: 16 }, initial: { invalid: true } });
  assert.equal(saved.data.presentation.print_type, 'a4');
  const row = await branches.findOne({ _id: scope.branchId });
  assert.equal(row.receipt_designs.layouts.a5.fontSize, 16);
  assert.deepEqual(row.receipt_designs.layouts.a4, legacy.layouts.a4);
  assert.deepEqual(row.receipt_designs.layouts.a5.blocks, legacy.layouts.a4.blocks);
  assert.equal(row.unrelated, true);
  assert.ok(row.updated_date instanceof Date);
  assert.deepEqual(await branches.findOne({ _id: other._id }), other);
});
