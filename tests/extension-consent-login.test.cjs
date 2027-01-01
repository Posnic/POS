'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const express = require('express');
const policy = require('../src/extension-access-policy');
const queue = require('../api/src/services/extension-install-queue');
// Substitute directory and branch storage before auth captures the lookup functions.
// The protected-login binding, session comparison and denial audit run unchanged.
const directory = require('../api/src/utils/findUserByIdentifier');
const tenant = require('../api/src/utils/tenant-context');
const { mock } = require('node:test');
// The audit service writes to req.db. Disable the model's unrelated connection warmup.
mock.method(require('../api/src/models/audit.model').prototype, 'initializeDB', async () => {});
const license = 'b'.repeat(24), branchId = 'c'.repeat(24);
const owner = { _id: 'a'.repeat(24), license, usertype: 'owner' };
let current;
mock.method(directory, 'findUserByIdentifier', async () => current.user);
mock.method(tenant, 'attachTenantContext', async req => {
  req.tenantContext = { validated: true, licenseId: license, branchId: current.branchId };
  return req.tenantContext;
});
const { createRouter } = require('../api/src/routes/extensions.routes');

const descriptor = {
  id: 'example.consent', version: '1.0.0', packageDigest: 'e'.repeat(64),
  accessPolicy: policy.normalize({
    version: 1, permissions: [{ id: 'state.read', required: true, purpose: 'Read settings' }],
    destinations: [],
  }, {}),
};
const approval = {
  packageDigest: descriptor.packageDigest, policyDigest: policy.digest(descriptor.accessPolicy),
  permissions: ['state.read'], expectedRevision: 0,
};

for (const mode of ['new', 'update', 'access', 'revoke']) {
  test('manager authority is checked after the last installation read / ' + mode, async t => {
    const pending = mode === 'new' || mode === 'update';
    const writes = [], audit = [];
    let queued = 0, reads, decision, checks;
    const installations = {
      async findOne() {
        reads++;
        if (reads === (pending ? 2 : 1)) {
          if (decision === 'demoted') current.user = { ...owner, usertype: 'cashier' };
          if (decision === 'disabled') current.user = { ...owner, activate: false };
          if (decision === 'inactive') current.user = { ...owner, isActive: false };
          if (decision === 'reset') current.user = { ...owner, authVersion: 1 };
          if (decision === 'branch') current.branchId = 'd'.repeat(24);
          if (decision === 'shop') current.user = { ...owner, license: 'd'.repeat(24) };
        }
        return mode === 'new' ? null : { enabled: true, packageDigest: descriptor.packageDigest };
      },
      async insertOne(doc) { writes.push(doc); },
      async updateOne(filter, change) { writes.push(change); return { matchedCount: 1 }; },
    };
    // Keep the real HTTP handlers, policy selection and consent writer.
    // Substitute the already verified package and the restart queue.
    t.mock.method(queue, 'configuration', () => ({}));
    t.mock.method(queue, 'read', () => null);
    t.mock.method(queue, 'queue', async ({ beforeQueue }) => {
      await beforeQueue(descriptor);
      queued++;
      return { id: descriptor.id, version: descriptor.version };
    });
    t.mock.method(queue, 'checkSource', async () => true);
    // Model an unchanged, reviewed GitHub release up to the final manager check.
    t.mock.method(require('../api/src/services/extension-github'), 'checkSelection',
      async () => '7'.repeat(64));
    t.mock.method(require('../api/src/services/extension-shared-update'), 'inspect', async () => null);
    t.mock.method(require('../api/src/services/extension-device-policy'), 'assertPinned', async () => {});
    t.mock.method(require('../api/src/services/extension-release-review'), 'assertApprovedPackage', () => {});
    const app = express();
    app.use(express.json());
    app.use((req, res, next) => {
      req.sessionID = 'synthetic-private-session';
      req.session = { userId: owner._id };
      req.sessionStore = { get(id, done) {
        checks.push(reads);
        if (decision === 'outage') return done(Error('synthetic-private-session-detail'));
        if (decision === 'expired') return done(null, null);
        if (decision === 'switched') return done(null, { userId: 'f'.repeat(24) });
        if (decision === 'relogin') return done(null, {
          userId: owner._id, restoredLogin: { user: owner._id, digest: 'f'.repeat(64) },
        });
        done(null, req.session);
      } };
      req.db = { collection(name) {
        if (name === 'branches') return { findOne: async () => ({}) };
        if (name === 'audit_log') return { insertOne: async doc => audit.push(doc) };
        assert.equal(name, 'extension_installations');
        return installations;
      } };
      next();
    });
    app.use('/api/extensions/v1', createRouter({ registry: { get: () => descriptor } }));
    const server = app.listen(0, '127.0.0.1');
    t.after(() => new Promise(resolve => server.close(resolve)));
    await once(server, 'listening');
    const path = pending ? 'installation/activate' : descriptor.id + '/access';
    const body = pending ? { id: descriptor.id, version: descriptor.version, approval, selectionDigest: '7'.repeat(64) }
      : mode === 'revoke' ? { ...approval, revoke: true } : approval;
    for (decision of ['expired', 'outage', 'demoted', 'disabled', 'inactive', 'reset',
      'switched', 'relogin', 'branch', 'shop', 'valid']) {
      current = { user: owner, branchId };
      audit.length = 0;
      reads = 0;
      checks = [];
      const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/extensions/v1/' + path, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const text = await response.text();
      const valid = decision === 'valid';
      assert.equal(response.status, valid ? 200 : 403, text);
      assert.doesNotMatch(text, /synthetic-private-session-detail/);
      assert.deepEqual(checks, [pending ? 2 : 1]);
      assert.equal(audit.length, Number(!valid));
      if (!valid) {
        assert.deepEqual(audit[0].details, { method: 'POST', status: 403 });
        assert.equal(String(audit[0].actor_user_id), owner._id);
        assert.equal(String(audit[0].branch_id), branchId);
        assert.equal(String(audit[0].license), license);
        assert.doesNotMatch(JSON.stringify(audit[0]), /synthetic-private|example.consent|state.read|eeeeeeee/);
      }
      assert.equal(writes.length, Number(valid));
      assert.equal(queued, Number(valid && pending));
    }
    const saved = writes[0].$set || writes[0];
    const grant = saved[pending ? 'pendingAccessConsent' : 'accessConsent'];
    assert.deepEqual(grant.permissions, mode === 'revoke' ? [] : approval.permissions);
  });
}
