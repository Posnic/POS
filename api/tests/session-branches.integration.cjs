'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');
const { ObjectId } = require('mongodb');
process.env.NODE_ENV = 'test';

test('two tills switch independently, recheck assignments and preserve the shared default', async (t) => {
  const mongo = await MongoMemoryServer.create();
  const previous = process.env.POSNIC_SESSION_BRANCH_LICENSE;
  t.after(async () => {
    if (previous === undefined) delete process.env.POSNIC_SESSION_BRANCH_LICENSE;
    else process.env.POSNIC_SESSION_BRANCH_LICENSE = previous;
    await mongoose.disconnect();
    await mongo.stop();
  });
  await mongoose.connect(mongo.getUri('session_branch_test'));
  const { db } = mongoose.connection;
  const service = require('../src/services/user.service');
  const { attachTenantContext, setActiveTenantContext } = require('../src/utils/tenant-context');
  const license = new ObjectId();
  const id = new ObjectId();
  const [home, north, south] = Array.from({ length: 3 }, () => new ObjectId());
  const users = db.collection('users');
  const branches = db.collection('branches');
  await branches.insertMany(
    [home, north, south].map((_id, i) => ({
      _id,
      license,
      branch_name: 'Outlet ' + i,
    }))
  );
  await users.insertOne({
    _id: id,
    license,
    branch: home,
    branch_id: home,
    branch_access: [home, north, south].map((branch_id) => ({ branch_id })),
  });
  process.env.POSNIC_SESSION_BRANCH_LICENSE = String(license);
  const switchTill = async (branchId) => {
    const req = {
      user: await users.findOne({ _id: id }),
      session: { selectedBranchId: String(home), register_id: 'old', selectedRegisterId: 'old' },
      headers: {},
      query: {},
      body: {},
    };
    const result = await service.changeBranch(branchId, id, license);
    assert.equal(result.status, true, result.message);
    setActiveTenantContext(req, { branchId: result.data.branch_id, licenseId: license });
    assert.equal(req.session.register_id, undefined);
    assert.equal(req.session.selectedRegisterId, undefined);
    return req;
  };
  const [left, right] = await Promise.all([switchTill(north), switchTill(south)]);
  assert.equal(String((await users.findOne({ _id: id })).branch_id), String(home));
  left.query.branch_id = String(south);
  assert.equal(String((await attachTenantContext(left, left.user)).branchId), String(south));
  assert.equal(left.session.selectedBranchId, String(north));
  assert.equal(right.session.selectedBranchId, String(south));
  await branches.updateOne({ _id: north }, { $set: { disabled: true } });
  assert.equal((await service.changeBranch(north, id, license)).status, false);
  await users.updateOne({ _id: id }, { $pull: { branch_access: { branch_id: south } } });
  assert.equal((await service.changeBranch(south, id, license)).status, false);
  await assert.rejects(attachTenantContext(right, right.user), { code: 'BRANCH_UNAVAILABLE' });
  await branches.updateOne({ _id: north }, { $unset: { disabled: '' } });
  delete process.env.POSNIC_SESSION_BRANCH_LICENSE;
  assert.equal((await service.changeBranch(north, id, license)).status, true);
  assert.equal(String((await users.findOne({ _id: id })).branch_id), String(north));
});
