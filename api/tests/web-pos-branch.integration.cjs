'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');
const { ObjectId } = require('mongodb');
process.env.NODE_ENV = 'test';

test('only an explicit allowed switch moves a registered Web POS till', async (t) => {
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
  // Controllers also use the native driver. Keep both paths on this disposable database.
  const base = require('../src/models/base.model');
  base.mongoClient = mongoose.connection.getClient();
  base.database = db;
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
  const { runWithTenant } = require('../src/db/tenant-context');
  const { open } = require('../src/utils/web-pos-registration');
  const { protect } = require('../src/middleware/auth');
  const controller = require('../src/controllers/users.controller');
  const tenantDb = 'posnic_t_directory_test';
  const old = process.env.POSNIC_WEB_POS_DIRECTORY_DB;
  t.after(() => {
    if (old === undefined) delete process.env.POSNIC_WEB_POS_DIRECTORY_DB;
    else process.env.POSNIC_WEB_POS_DIRECTORY_DB = old;
  });
  process.env.POSNIC_WEB_POS_DIRECTORY_DB = tenantDb;
  await runWithTenant({ tenantDb, db, connection: mongoose.connection }, async () => {
    const rows = db.collection('web_pos_registrations');
    const req = {
      user: await users.findOne({ _id: id }),
      headers: {},
      session: { selectedBranchId: String(north), userId: String(id), save: (done) => done() },
      query: { branch_id: String(south) },
    };
    const key = await open(req, req.user, north);
    req.session.webPosRegistration = key;
    const filter = { _id: new ObjectId(key) };
    const res = {
      status(code) {
        this.code = code;
        return this;
      },
      json(body) {
        this.body = body;
      },
    };
    req.session.selectedRegisterId = 'north-register';
    req.session.register_id = 'north-register';
    let allowed;
    for (const sessionBranches of [true, false]) {
      if (sessionBranches) process.env.POSNIC_SESSION_BRANCH_LICENSE = String(license);
      else delete process.env.POSNIC_SESSION_BRANCH_LICENSE;
      req.query = { branch_id: String(south) };
      allowed = false;
      await protect(req, res, () => {
        allowed = true;
      });
      assert.equal(allowed, true, res.body?.message);
      assert.equal(String(req.tenantContext.branchId), String(south));
      assert.equal((await rows.findOne(filter)).branch, String(north));
      assert.equal(req.session.selectedBranchId, String(north));
      req.query = {};
      allowed = false;
      await protect(req, res, () => {
        allowed = true;
      });
      assert.equal(allowed, true);
      assert.equal(String(req.tenantContext.branchId), String(north));
    }
    assert.equal(req.session.selectedRegisterId, 'north-register');
    req.query = {};
    req.body = { branch_no: String(new ObjectId()) };
    await controller.changeBranch(req, res);
    assert.equal(res.code, 403);
    assert.equal((await rows.findOne(filter)).branch, String(north));
    assert.equal(req.session.register_id, 'north-register');
    // Browser registration alone must isolate the working outlet even when
    // the separate managed-branch rollout is disabled.
    delete process.env.POSNIC_SESSION_BRANCH_LICENSE;
    req.body = { branch_no: String(south) };
    await controller.changeBranch(req, res);
    assert.equal(res.code, 200);
    assert.equal((await rows.findOne(filter)).branch, String(south));
    assert.equal(String((await users.findOne({ _id: id })).branch_id), String(home));
    req.body = { branch_no: String(home) };
    await controller.changeBranch(req, res);
    assert.equal(res.code, 200, res.body?.message);
    assert.equal((await rows.findOne(filter)).branch, String(home));
    assert.equal(req.session.selectedBranchId, String(home));
    assert.equal(req.session.register_id, undefined);
    assert.equal(req.session.selectedRegisterId, undefined);
    const stale = {
      ...req,
      session: { ...req.session, selectedBranchId: String(north), register_id: 'stale' },
      query: { branch_id: String(south) },
    };
    await rows.updateOne(filter, { $set: { last: new Date(0) } });
    allowed = false;
    await protect(stale, res, () => {
      allowed = true;
    });
    assert.equal(allowed, true);
    assert.equal(String(stale.tenantContext.branchId), String(south));
    assert.equal(stale.session.selectedBranchId, String(home));
    assert.equal(stale.session.register_id, undefined);
    const refreshed = await rows.findOne(filter);
    assert.equal(refreshed.branch, String(home));
    assert.ok(refreshed.last > new Date(0));
    // Losing access to the current branch denies ordinary work but must
    // leave the registered browser able to end only its own session.
    await users.updateOne({ _id: id }, { $pull: { branch_access: { branch_id: home } } });
    const express = require('express');
    const app = express();
    let destroyed = 0;
    app.use((request, response, next) => {
      request.session = {
        userId: String(id),
        webPosRegistration: key,
        destroy(done) {
          destroyed++;
          done();
        },
      };
      runWithTenant({ tenantDb, db, connection: mongoose.connection }, next);
    });
    app.use('/users', require('../src/routes/users.routes'));
    const server = await new Promise((done) => {
      const s = app.listen(0, '127.0.0.1', () => done(s));
    });
    t.after(() => new Promise((done) => server.close(done)));
    const origin = 'http://127.0.0.1:' + server.address().port;
    const denied = await fetch(origin + '/users/getUserRegisterList');
    assert.equal(denied.status, 403);
    assert.equal((await denied.json()).code, 'BRANCH_UNAVAILABLE');
    assert.equal(destroyed, 0);
    const exit = await fetch(origin + '/users/logOut', { method: 'POST' });
    assert.equal(exit.status, 200);
    assert.equal((await exit.json()).type, 'success');
    assert.equal(destroyed, 1);
    const ended = await rows.findOne(filter);
    assert.ok(ended.endedAt instanceof Date);
    assert.equal(ended.reason, 'logout');
    await protect(req, res, () => assert.fail('revoked session was accepted'));
    assert.equal(res.code, 401);
    assert.equal((await rows.findOne(filter)).branch, String(home));
  });
});
