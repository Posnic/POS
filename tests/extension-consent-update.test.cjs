'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { ObjectId } = require('mongodb');
const { AssetUpdater } = require('../src/asset-updater');
const policy = require('../src/extension-access-policy');
const access = require('../api/src/services/extension-access');
const device = require('../api/src/services/extension-device-policy');
const queue = require('../api/src/services/extension-install-queue');
const { loadVerifiedDirectory } = require('../api/src/services/extension-package-loader');
const { zip, publicKey, privateKey, id, version } = require('./helpers/extension-github-fixture.cjs');

const read = { id: 'orders.read', required: true, purpose: 'Read saved orders' };
const split = { id: 'orders.split', required: false, purpose: 'Split orders' };
const manager = { userId: 'c'.repeat(24), permissions: ['manage'] };
function declaration(permissions, origin) {
  return policy.normalize({
    version: 1, permissions, destinations: [{ origin, purpose: 'Orders' }],
  }, {});
}

test('provider substitution and permissions outside the signed declaration cannot reuse consent', () => {
  const previous = declaration([read], 'https://first.example');
  const descriptor = {
    id, packageDigest: 'a'.repeat(64), accessPolicy: declaration([read], 'https://second.example'),
  };
  const grant = {
    packageDigest: descriptor.packageDigest, policyDigest: policy.digest(previous), permissions: [read.id],
  };
  const denied = () => assert.throws(() => access.authorize(descriptor, { accessConsent: grant }),
    { code: 'extension_access_approval_required' });
  denied();
  grant.policyDigest = policy.digest(descriptor.accessPolicy);
  access.authorize(descriptor, { accessConsent: grant }, [read.id]);
  descriptor.accessPolicy = declaration([read, split], 'https://second.example');
  denied();
  grant.policyDigest = policy.digest(descriptor.accessPolicy);
  for (const permissions of [[read.id, 'payments.refund'], [read.id, read.id], [read.id, [split.id]], []]) {
    grant.permissions = permissions;
    denied();
  }
  assert.throws(() => declaration([{ ...read, id: [read.id] }], 'https://first.example'),
    { code: 'extension_access_policy_invalid' });
});

test('mandatory update pauses after access changes and cannot reactivate an older approval', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'consent-change-'));
  const previousEnv = process.env;
  process.env = { ...previousEnv };
  delete process.env.POSNIC_MANAGED_PROFILE;
  t.after(() => {
    process.env = previousEnv;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const scope = { license: new ObjectId(), branchId: new ObjectId() };
  const local = { id: 'state.read', required: true, purpose: 'Read local settings' };
  const current = { id, version: '1.0.0', packageDigest: 'a'.repeat(64),
    accessPolicy: declaration([local, split], 'https://first.example') };
  const installation = {
    ...access.key(scope, current), enabled: true, accessRevision: 1, accessHistory: [],
    version: current.version, packageDigest: current.packageDigest,
    accessConsent: { packageDigest: current.packageDigest, policyDigest: policy.digest(current.accessPolicy),
      permissions: [local.id, split.id], revision: 1 },
  };
  let saved;
  const db = { collection(name) {
    if (name === 'branches') return { findOne: async () => ({}) };
    if (name === 'extension_device_assignments') return {
      findOne: async () => saved,
      replaceOne: async (_, row) => { saved = row; return { matchedCount: 1 }; },
    };
    if (name === 'extension_namespaces' || name === 'extension_release_pins')
      return { findOne: async () => null };
    assert.equal(name, 'extension_installations');
    return {
      findOne: async query => query.packageDigest && query.packageDigest !== installation.packageDigest
        ? null : installation,
      find(query) {
        const digest = query['pendingAccessConsent.packageDigest'];
        return { toArray: async () => !digest || installation.pendingAccessConsent?.packageDigest === digest
          ? [installation] : [] };
      },
      async updateOne(query, update) {
        assert.equal(query.accessRevision, installation.accessRevision);
        Object.assign(installation, update.$set);
        if (update.$unset) delete installation.pendingAccessConsent;
        installation.accessHistory.push(update.$push.accessHistory);
        return { matchedCount: 1 };
      },
    };
  } };
  const bytes = await zip();
  const releaseId = AssetUpdater.hash(bytes);
  const payload = JSON.stringify({
    schemaVersion: 1, expiresAt: new Date(Date.now() + 60000), appReleases: [],
    extensions: [{ id, version, sha256: releaseId, posnicVersions: '*',
      url: 'https://example.test/orders.zip', allowOfflineKit: true }],
  });
  const assignment = {
    license: String(scope.license), branchId: String(scope.branchId), extensionId: id,
    revision: 4, mode: 'required', releaseId,
    catalogue: { payload, signature: crypto.sign(null, Buffer.from(payload), privateKey).toString('base64') },
  };
  const config = { root, publicKey };
  const sync = () => device.reconcile(db, assignment, { publicKey, offlineBytes: bytes }, config);
  assert.equal(await sync(), 'needs-approval');
  const loaded = loadVerifiedDirectory(path.join(root, id, 'versions', version), publicKey);
  const target = { ...loaded.descriptor, packageDigest: loaded.packageDigest };
  t.mock.method(require('../api/src/services/extension-release-review'), 'approvals', () => [
    { id, version, packageDigest: loaded.packageDigest, sha256: releaseId,
      status: 'approved', execution: 'trusted-node-v1' },
  ]);
  const approve = expectedRevision => access.save(db, scope, target, manager, {
    packageDigest: target.packageDigest, policyDigest: policy.digest(target.accessPolicy),
    permissions: [read.id], expectedRevision,
  }, { pending: true });
  await approve(1);
  assert.equal(await sync(), 'queued');
  const request = queue.read(root);
  assert.equal(request.requiresConsent, true);
  assert.equal(await queue.reviewPending(db, root, request), undefined);
  installation.quarantinedDigests = [target.packageDigest];
  assert.equal(await queue.reviewPending(db, root, request), 'review-required');
  assert.equal(await sync(), 'quarantined');
  await assert.rejects(queue.apply({ ...config, db }), { code: 'extension_version_quarantined' });
  assert.ok(!fs.existsSync(path.join(root, id, 'current')));
  assert.equal(installation.packageDigest, current.packageDigest);
  // Reset the simulated interruption so the stale-consent scenario remains independent.
  delete installation.quarantinedDigests;
  const stale = installation.pendingAccessConsent;
  await access.save(db, scope, current, manager, {
    packageDigest: current.packageDigest, policyDigest: policy.digest(current.accessPolicy),
    permissions: [local.id], expectedRevision: 2,
  });
  assert.equal(installation.pendingAccessConsent, undefined);
  assert.equal(installation.accessHistory.at(-1).supersededPendingApproval, true);
  assert.equal(await queue.reviewPending(db, root, request), 'review-required');
  assert.equal(await sync(), 'needs-approval');
  installation.pendingAccessConsent = stale;
  assert.equal(await sync(), 'needs-approval');
  assert.equal(await queue.reviewPending(db, root, request), 'review-required');
  await assert.rejects(queue.apply({ ...config, db }),
    { code: 'extension_access_approval_required' });
  assert.ok(!fs.existsSync(path.join(root, id, 'current')));
  assert.ok(!fs.existsSync(path.join(root, id, 'activation.pending.json')));
  assert.equal(installation.packageDigest, current.packageDigest);
  assert.deepEqual(installation.accessConsent.permissions, [local.id]);
  assert.throws(() => access.authorize(current, installation, [read.id]),
    { code: 'extension_access_not_granted' });
  await assert.rejects(approve(2), { code: 'extension_access_revision_conflict' });
  queue.cancel({ root, scope });
  await approve(3);
  assert.equal(await sync(), 'queued');
  assert.equal(queue.read(root).packageDigest, loaded.packageDigest);
  await access.save(db, scope, current, manager, {
    packageDigest: current.packageDigest, policyDigest: policy.digest(current.accessPolicy),
    revoke: true, expectedRevision: 4,
  });
  assert.equal(installation.accessConsent.revoked, true);
  assert.equal(installation.pendingAccessConsent, undefined);
  assert.equal(await sync(), 'needs-approval');
  await assert.rejects(queue.apply({ ...config, db }), { code: 'extension_access_approval_required' });
  assert.equal(installation.accessHistory.at(-1).event, 'access-revoked');
  assert.ok(!fs.existsSync(path.join(root, id, 'current')));
});

test('older delivery and later mandates cannot undo removal or branch quarantine', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quarantine-reconnect-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const previousEnv = process.env;
  process.env = { ...previousEnv };
  delete process.env.POSNIC_MANAGED_PROFILE;
  t.after(() => { process.env = previousEnv; });
  const scope = { license: new ObjectId(), branchId: new ObjectId() };
  const key = access.key(scope, { id });
  const config = { root, publicKey };
  const bytes = await zip();
  const releaseId = AssetUpdater.hash(bytes);
  const base = 'https://example.test/v1/extension-releases/';
  const url = base + id + '/' + releaseId + '/bundle';
  const payload = JSON.stringify({
    schemaVersion: 1, expiresAt: new Date(Date.now() + 60000), appReleases: [],
    extensions: [{ id, version, sha256: releaseId, posnicVersions: '*', url }],
  });
  const mandate = {
    license: String(scope.license), branchId: String(scope.branchId), extensionId: id,
    revision: 2, mode: 'required', releaseId,
    catalogue: { payload, signature: crypto.sign(null, Buffer.from(payload), privateKey).toString('base64') },
  };
  const removed = { ...mandate, revision: 3, mode: 'optional', releaseId: null };
  let saved, active, downloads = 0, delayed = true;
  const db = { collection(name) {
    if (name === 'branches') return { findOne: async query =>
      String(query.license) === mandate.license && String(query._id) === mandate.branchId ? {} : null };
    if (name === 'extension_device_assignments') return {
      findOne: async () => saved,
      replaceOne: async (filter, next) => {
        if (saved && filter.revision !== saved.revision) return { matchedCount: 0 };
        saved = next;
        return { matchedCount: 1 };
      },
    };
    if (name === 'extension_namespaces') return { findOne: async () => null };
    assert.equal(name, 'extension_installations');
    return { findOne: async () => active };
  } };
  const source = {
    publicKey, authorization: { url: base + 'catalogue', token: 'synthetic' },
    async fetcher(target) {
      assert.equal(target, url);
      downloads++;
      if (delayed) {
        delayed = false;
        assert.equal(await sync(removed), 'optional');
      }
      return new Response(bytes);
    },
  };
  const sync = row => device.reconcile(db, row, source, config);
  assert.equal(await sync({ ...removed, revision: 1 }), 'optional');
  await assert.rejects(sync(mandate), /assignment_changed/);
  assert.equal(saved.revision, 3);
  assert.equal(saved.mode, 'optional');
  assert.equal(await sync(mandate), 'conflict');
  assert.equal(await sync({ ...mandate, revision: 3 }), 'conflict');
  await assert.rejects(sync({ ...mandate, branchId: String(new ObjectId()) }), /branch_not_linked/);
  assert.equal(downloads, 1);
  assert.equal(fs.existsSync(path.join(root, id, 'versions', version)), false);
  const current = { ...mandate, revision: 4 };
  assert.equal(await sync(current), 'needs-approval');
  const loaded = loadVerifiedDirectory(path.join(root, id, 'versions', version), publicKey);
  const descriptor = { ...loaded.descriptor, packageDigest: loaded.packageDigest };
  t.mock.method(require('../api/src/services/extension-runtime'), 'get', () => descriptor);
  active = { ...key, enabled: true, version, packageDigest: loaded.packageDigest };
  assert.equal(await sync(current), 'installed');
  active.quarantinedDigests = [loaded.packageDigest];
  assert.equal(await sync(current), 'quarantined');
  assert.equal(await sync({ ...current, revision: 5 }), 'quarantined');
  await assert.rejects(device.assertPinned(db, scope, descriptor), { status: 409 });
  assert.equal(await sync(removed), 'conflict');
  assert.equal(downloads, 2);
  assert.equal(saved.state, 'quarantined');
  assert.ok(!queue.read(root));
});
