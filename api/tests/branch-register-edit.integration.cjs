'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');
const { ObjectId } = require('mongodb');
process.env.NODE_ENV = 'test';

test('branch and settings saves share register identity and reject stale edits', async (t) => {
  const mongo = await MongoMemoryServer.create();
  t.after(async () => {
    await mongoose.disconnect();
    await mongo.stop();
  });
  await mongoose.connect(mongo.getUri('branch_register_edit'));
  const { db } = mongoose.connection;
  const base = require('../src/models/base.model');
  base.mongoClient = mongoose.connection.getClient();
  base.database = db;
  const { BranchModel } = require('../src/models/branch.model');
  const Settings = require('../src/models/setting.model');
  const [license, home, outlet, foreign, a, b] = Array.from({ length: 6 }, () => new ObjectId());
  const user = { _id: new ObjectId(), license };
  const collection = db.collection('branches');
  const register = [
    { register_id: a, register_name: 'First', printer: 'One' },
    { register_id: b, register_name: 'Second', printer: 'Two' },
  ];
  await collection.insertMany(
    [home, outlet, foreign].map((_id) => ({
      _id,
      license: _id === foreign ? new ObjectId() : license,
      branch_name: 'Outlet',
      register,
    }))
  );
  const branch = new BranchModel();
  const settings = new Settings();
  Object.assign(settings, { licenseId: license, branchId: home, user });
  const read = async (_id) => (await collection.findOne({ _id })).register;
  function payload(rows, names, ids) {
    return {
      name: 'Outlet',
      store_name: 'Outlet',
      target_branch_id: String(outlet),
      register: names,
      register_ids: ids,
      register_before: rows.map((r) => [String(r.register_id), r.register_name]),
    };
  }
  const edit = payload(register, ['West', 'East', 'New'], [String(b), String(a), null]);
  assert.equal((await settings.editGeneralSetting(edit)).status, true);
  const changed = await read(outlet);
  assert.equal(changed.length, 3);
  assert.deepEqual(changed.slice(0, 2), [
    { ...register[1], register_name: 'West' },
    { ...register[0], register_name: 'East' },
  ]);
  assert.ok(changed[2].register_id instanceof ObjectId);
  assert.equal((await branch.updateBranch(String(outlet), edit, user)).code, 409);
  const next = payload(changed, ['Front'], [String(a)]);
  assert.equal((await branch.updateBranch(String(outlet), next, user)).status, true);
  assert.equal((await settings.editGeneralSetting(next)).code, 409);
  assert.deepEqual(await read(outlet), [{ ...register[0], register_name: 'Front' }]);
  assert.equal(
    (await settings.editGeneralSetting({ ...edit, target_branch_id: String(foreign) })).status,
    false
  );
  assert.equal((await branch.updateBranch(String(foreign), edit, user)).status, false);
  assert.deepEqual(await read(foreign), register);
  const first = await read(outlet);
  const ids = [String(a)];
  const concurrent = await Promise.all([
    branch.updateBranch(String(outlet), payload(first, ['Cash'], ids), user),
    settings.editGeneralSetting(payload(first, ['Card'], ids)),
  ]);
  assert.equal(concurrent.filter((r) => r.status).length, 1);
  assert.equal(concurrent.filter((r) => r.code === 409).length, 1);
  assert.deepEqual(await read(outlet), [
    { ...register[0], register_name: concurrent[0].status ? 'Cash' : 'Card' },
  ]);
  assert.deepEqual(await read(home), register);

  // Register edits do not submit the independent stock and checkout switches.
  const switches = { stock_management: true, stock_management_log: true, sale_inline_editor: true };
  const readSwitches = () =>
    collection.findOne(
      { _id: outlet },
      {
        projection: { _id: 0, stock_management: 1, stock_management_log: 1, sale_inline_editor: 1 },
      }
    );
  await collection.updateOne({ _id: outlet }, { $set: switches });
  const rename = payload(await read(outlet), ['Front counter'], ids);
  assert.equal((await branch.updateBranch(String(outlet), rename, user)).status, true);
  assert.deepEqual(await readSwitches(), switches);
  const disable = { name: 'Outlet', stock_management_log: false, sale_inline_editor: false };
  assert.equal((await branch.updateBranch(String(outlet), disable, user)).status, true);
  assert.deepEqual(await readSwitches(), {
    stock_management: true,
    stock_management_log: false,
    sale_inline_editor: false,
  });
});
