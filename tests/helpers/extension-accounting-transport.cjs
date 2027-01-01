'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { fork } = require('node:child_process');
const { requestConnector } = require('../../api/src/services/extension-connector');

module.exports = async function exercise({
  db,
  uri,
  descriptor,
  scope,
  till,
  events,
  outbox,
  browserCheck,
}) {
  const folder = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'practice-binding-'));
  const secretFile = path.join(folder, 'binding');
  const secret = crypto.randomBytes(32);
  const actor = { ...till.actor, userId: String(till.actor.userId) };
  const access = require('../../api/src/services/extension-access');
  const grant = {
    packageDigest: descriptor.packageDigest,
    policyDigest: require('../../src/extension-access-policy').digest(descriptor.accessPolicy),
    permissions: descriptor.accessPolicy.permissions.map((p) => p.id),
  };
  const installations = till.db.collection('extension_installations');
  const key = access.key(scope, descriptor);
  if (!browserCheck)
    await installations.insertOne({
      ...key,
      packageDigest: descriptor.packageDigest,
      enabled: true,
    });
  const authorize = () =>
    access.assertCurrent(
      till.db,
      scope,
      descriptor,
      descriptor.accessPolicy.connectorOperations['practice.export']
    );
  const binding = {
    extensionId: descriptor.id,
    packageDigest: descriptor.packageDigest,
    license: String(scope.license),
    branchId: String(scope.branchId),
    userId: actor.userId,
    shop: 'demo-shop',
    company: 'demo-company',
  };
  let child, endpoint, exit;
  const callbacks = {
    readEvent: (id) => events.get(id),
    read: till.read,
    acknowledge: till.acknowledge,
  };
  async function start() {
    child = fork(path.join(__dirname, 'extension-accounting-child.cjs'), [], {
      env: Object.fromEntries(
        ['NODE_PATH', 'SystemRoot', 'PATH', 'TEMP', 'TMP']
          .filter((key) => process.env[key])
          .map((key) => [key, process.env[key]])
      ),
      execArgv: [],
    });
    exit = require('node:events').once(child, 'exit');
    const ready = new Promise((resolve, reject) => {
      child.once('exit', () => reject(Error('Practice connector exited')));
      child.on('message', async ({ port, method, args, id }) => {
        if (port) return resolve('http://127.0.0.1:' + port + '/v1/requests');
        try {
          if (!Object.hasOwn(callbacks, method)) throw Error('Unexpected callback');
          await authorize();
          const result = await callbacks[method](...args);
          if (child.connected) child.send({ id, result });
        } catch {
          if (child.connected) child.send({ id, failed: true });
        }
      });
    });
    child.send({ uri, binding, secret: secret.toString('base64') });
    endpoint = await ready;
  }
  async function stop() {
    if (child?.connected) child.send({ stop: true });
    if (exit) assert.equal((await exit)[0], 0);
    child = exit = null;
  }
  const send = (eventId, options = {}) =>
    requestConnector({
      descriptor,
      scope,
      actor,
      input: eventId
        ? { operation: 'practice.export', payload: { eventId } }
        : { operation: 'practice.reconcile', payload: {} },
      load: async () => [{ ...binding, endpoint, secretFile, enabled: true }],
      ...options,
    });
  const sale = 'demo-sale',
    refund = 'demo-shared-refund';
  const receipts = db.collection('practice_provider_receipts');
  const failed = { code: 'extension_connector_failed' };
  try {
    fs.writeFileSync(secretFile, secret, { flag: 'wx', mode: 0o600 });
    await start();
    if (browserCheck) {
      const file = path.join(folder, 'connector.json');
      const previous = process.env.POSNIC_EXTENSION_CONNECTORS_FILE;
      fs.writeFileSync(file, JSON.stringify([{ ...binding, endpoint, secretFile, enabled: true }]));
      process.env.POSNIC_EXTENSION_CONNECTORS_FILE = file;
      try {
        return await browserCheck(receipts);
      } finally {
        if (previous === undefined) delete process.env.POSNIC_EXTENSION_CONNECTORS_FILE;
        else process.env.POSNIC_EXTENSION_CONNECTORS_FILE = previous;
      }
    }
    await till.preview(sale, 2500);
    await assert.rejects(send(sale), failed);
    await installations.updateOne(key, { $set: { accessConsent: grant } });
    await assert.rejects(send(sale), failed);
    await till.approve(sale);
    await assert.rejects(send(sale, { actor: { ...actor, permissions: ['read'] } }), {
      code: 'extension_connector_permission_denied',
    });
    await assert.rejects(send(sale, { actor: { ...actor, userId: '1'.repeat(24) } }), failed);
    await assert.rejects(send(sale, { scope: { ...scope, branchId: '1'.repeat(24) } }), {
      code: 'extension_connector_not_provisioned',
    });
    await assert.rejects(
      send(sale, {
        input: { operation: 'practice.export', payload: { eventId: sale, amountMinor: 1 } },
      }),
      failed
    );
    assert.equal(await receipts.countDocuments(), 0);
    let captured;
    await assert.rejects(
      send(sale, {
        fetcher: async (url, options) => {
          const response = await fetch(url, options);
          assert.equal(response.status, 200);
          await response.text();
          captured = { method: options.method, headers: options.headers, body: options.body };
          throw Error('Lost response');
        },
      }),
      { code: 'extension_connector_unavailable' }
    );
    assert.ok(captured);
    assert.equal(await receipts.countDocuments(), 1);
    await stop();
    await start();
    assert.equal((await fetch(endpoint, captured)).status, 403);
    await installations.updateOne(key, { $set: { 'accessConsent.revoked': true } });
    await assert.rejects(send(sale), failed);
    await installations.updateOne(key, { $set: { accessConsent: grant } });
    assert.deepEqual(await send(sale), { status: 'posted' });
    await till.preview(refund, 500, sale);
    await till.approve(refund);
    await outbox.disconnect();
    await assert.rejects(send(refund), failed);
    assert.equal(await receipts.countDocuments(), 1);
    await outbox.connect({ consent: true, item: 'demo-item', account: 'demo-account' });
    assert.deepEqual(await send(refund), { status: 'posted' });
    assert.deepEqual(await send(refund), { status: 'posted' });
    assert.equal(await receipts.countDocuments(), 2);
    // A connector bound to one company cannot expose its report after
    // a local disconnect, a switch of company or a change of mapping.
    const original = {
      type: 'connect', company: binding.company, consent: true,
      item: 'demo-item', account: 'demo-account',
    };
    for (const change of [
      { type: 'disconnect' },
      { ...original, company: 'demo-other' },
      { ...original, item: 'demo-other' },
      { ...original, account: 'demo-other' },
    ]) {
      await till.run(change);
      await assert.rejects(send(), failed);
      await till.run(original);
    }
    const readEvent = callbacks.readEvent;
    let changed = false;
    callbacks.readEvent = async (id) => {
      if (!changed) {
        changed = true;
        await till.run({ type: 'disconnect' });
        await till.run(original);
      }
      return readEvent(id);
    };
    await assert.rejects(send(), failed);
    assert.equal(changed, true);
    callbacks.readEvent = readEvent;
    assert.equal(await receipts.countDocuments(), 2);
    assert.deepEqual(
      (await send()).map((row) => row.status),
      ['matched', 'matched']
    );
  } finally {
    await stop();
    fs.rmSync(folder, { recursive: true, force: true });
  }
};
