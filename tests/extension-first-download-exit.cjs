'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const { zip, id, version, publicKey, privateKey } = require('./helpers/extension-github-fixture.cjs');
const policy = require('../api/src/services/extension-device-policy');
const queue = require('../api/src/services/extension-install-queue');

async function interrupted() {
  const fs = require('node:fs');
  const { MongoClient } = require('mongodb');
  const { uri, root, row, authorization, pem, prefix } = JSON.parse(fs.readFileSync(0, 'utf8'));
  const client = await MongoClient.connect(uri);
  const fetcher = async () => ({
    ok: true, headers: new Headers(),
    body: (async function* () {
      yield Buffer.from(prefix, 'base64');
      fs.writeSync(1, 'partial');
      process.kill(process.pid, 'SIGKILL');
    })(),
  });
  const publicKey = require('node:crypto').createPublicKey(pem);
  await require('./api/src/services/extension-device-policy').reconcile(
    client.db('fixture'), row, { publicKey, authorization, fetcher }, { root, publicKey }
  );
}

test('first required transfer remains visible after process exit without granting access', async t => {
  assert.ok(process.env.MONGOMS_SYSTEM_BINARY);
  process.env.MONGOMS_RUNTIME_DOWNLOAD = 'false';
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'first-download-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const server = await MongoMemoryServer.create();
  t.after(() => server.stop());
  const client = await MongoClient.connect(server.getUri());
  t.after(() => client.close());
  const db = client.db('fixture');
  const scope = { license: new ObjectId(), branchId: new ObjectId() };
  const { license, branchId } = scope;
  await db.collection('branches').insertOne({ _id: branchId, license });
  const managed = require('./helpers/extension-managed-fixture.cjs')(root, db, [branchId]);
  t.after(managed.restore);
  await managed.ready([branchId]);
  const bytes = await zip();
  const releaseId = crypto.createHash('sha256').update(bytes).digest('hex');
  const origin = 'https://example.test/v1/extension-releases/';
  const authorization = { url: origin + 'catalogue', token: 'synthetic-no-persist' };
  const payload = JSON.stringify({
    schemaVersion: 1, appReleases: [], expiresAt: new Date(Date.now() + 60000),
    extensions: [{ id, version, sha256: releaseId, posnicVersions: '*', url: origin + id + '/' + releaseId + '/bundle' }],
  });
  const row = {
    license: String(license), branchId: String(branchId), extensionId: id,
    revision: 2, mode: 'required', releaseId,
    catalogue: { payload, signature: crypto.sign(null, Buffer.from(payload), privateKey).toString('base64') },
  };
  const child = spawnSync(process.execPath, ['-e', '(' + interrupted.toString() + ')()'], {
    windowsHide: true, encoding: 'utf8', timeout: 15000,
    input: JSON.stringify({ uri: server.getUri(), root, row, authorization,
      pem: publicKey.export({ type: 'spki', format: 'pem' }), prefix: bytes.subarray(0, 128).toString('base64') }),
  });
  assert.ifError(child.error);
  assert.equal(child.stdout, 'partial', child.stderr);
  assert.notEqual(child.status, 0);
  const assignments = db.collection('extension_device_assignments');
  assert.deepEqual(await policy.pending(db, scope), [{ id, version, mode: 'required', state: 'unavailable' }]);
  assert.equal(await policy.required(db, scope, id), true);
  assert.deepEqual(await policy.pending(db, { license, branchId: new ObjectId() }), []);
  const saved = await assignments.findOne({ extensionId: id });
  assert.equal(saved.revision, 2);
  assert.equal(saved.transferPending, true);
  assert.equal(JSON.stringify(saved).includes(authorization.token), false);
  assert.equal(saved.packageDigest, undefined);
  assert.equal(saved.stagingDigest, undefined);
  assert.equal(saved.accessReview, undefined);
  assert.equal(queue.read(root), null);
  assert.equal(fs.existsSync(path.join(root, id)), false);
  await assert.rejects(policy.review(db, scope, id), /assignment_unavailable/);
  await assert.rejects(policy.assertPinned(db, scope, { id, packageDigest: 'b'.repeat(64) }), /assigned/);
  let downloads = 0;
  const source = { publicKey, authorization, fetcher: async () => { downloads++; return new Response(bytes); } };
  const retry = changes => policy.reconcile(db, { ...row, ...changes }, source, { root, publicKey });
  assert.equal(await retry({ revision: 1, mode: 'optional' }), 'conflict');
  assert.equal(downloads, 0);
  assert.equal(await retry(), 'needs-approval');
  assert.equal(await retry(), 'needs-approval');
  assert.equal(downloads, 1);
  assert.equal(await assignments.countDocuments(), 1);
  assert.equal((await assignments.findOne({ extensionId: id })).transferPending, undefined);
  assert.equal(await db.collection('extension_installations').countDocuments(), 0);
  assert.equal(queue.read(root), null);

  // A concurrent central removal must win even if the initial transfer then
  // loses device authorization. The first request cannot remove its successor.
  const second = new ObjectId();
  await db.collection('branches').insertOne({ _id: second, license });
  await managed.ready([branchId, second]);
  const next = { ...row, branchId: String(second) };
  const secondScope = { license, branchId: second };
  let removal;
  const changing = { ...source, fetcher: async () => {
    removal = await policy.reconcile(db, {
      ...next, mode: 'optional', revision: 3, releaseId: null, catalogue: null,
    }, source, { root, publicKey });
    await managed.ready([branchId]);
    return new Response(bytes);
  } };
  await assert.rejects(policy.reconcile(db, next, changing, { root, publicKey }),
    { code: 'extension_assignment_changed' });
  assert.equal(removal, 'optional');
  const retained = await assignments.findOne({ extensionId: id, branch_id: second });
  assert.equal(retained.revision, 3);
  assert.equal(retained.mode, 'optional');
  assert.equal(retained.transferPending, undefined);
  assert.equal(await policy.required(db, secondScope, id), false);
  assert.equal(await policy.required(db, scope, id), true);
  assert.equal(queue.read(root), null);
});
