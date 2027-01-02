'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const Manager = require('../src/mongodb-manager');
const { resolveLocalPorts, resolveSyncStatusPort, DISCOVERY_PORT } = require('../src/local-ports');

function profile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'profile-mongo-'));
  const previous = process.env.POSNIC_USER_DATA;
  process.env.POSNIC_USER_DATA = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.POSNIC_USER_DATA;
    else process.env.POSNIC_USER_DATA = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

test('source launches sharing a binary isolate profile files and retain their chosen ports', async t => {
  const root = profile(t);
  const setup = async name => {
    const userDataPath = path.join(root, name);
    fs.mkdirSync(userDataPath, { recursive: true });
    const db = new Manager({ isPackaged: false, getPath: key => {
      assert.equal(key, 'userData');
      return userDataPath;
    } });
    assert.equal(db.dataPath, path.join(userDataPath, 'mongodb', 'data'));
    assert.equal(db.logPath, path.join(userDataPath, 'mongodb', 'log', 'mongodb.log'));
    assert.equal(db.credentialsPath, path.join(userDataPath, '.mongodb-credentials.json'));
    const ports = await resolveLocalPorts({ appName: 'Test', userDataPath, isolated: true });
    assert.notEqual(ports.apiPort, DISCOVERY_PORT);
    return [db.mongoPath, ports.mongoPort, ports.apiPort, await resolveSyncStatusPort(ports)];
  };
  const a = await setup('one');
  const b = await setup('two');
  assert.equal(a[0], b[0]);
  assert.deepEqual(await setup('one'), a);
  assert.deepEqual(await setup('two'), b);
});

test('an existing profile without its database cannot start a blank shop', async t => {
  const root = profile(t);
  const db = new Manager({ getPath: () => root });
  fs.writeFileSync(db.credentialsPath, '{}');
  db.isPortOpen = async () => false;
  db.checkBundledMongoExists = () => true;
  await assert.rejects(db.start(), { code: 'MONGODB_PROFILE_RECOVERY' });
  assert.equal(fs.existsSync(db.dataPath), false);
});

test('profile lookup errors cannot fall back to the shared checkout', t => {
  profile(t);
  assert.throws(() => new Manager({ getPath() { throw Error('unavailable'); } }), /unavailable/);
});

test('a second profile with copied settings replaces occupied ports without touching the first', async t => {
  const root = profile(t);
  const net = require('node:net');
  const { once } = require('node:events');
  const options = { appName: 'Test', isolated: true };
  const a = await resolveLocalPorts({ ...options, userDataPath: root });
  const sync = await resolveSyncStatusPort(a);
  const first = path.join(root, '.ports.json');
  const before = fs.readFileSync(first, 'utf8');
  const other = path.join(root, 'other');
  fs.mkdirSync(other);
  fs.copyFileSync(first, path.join(other, '.ports.json'));
  const listeners = [];
  try {
    for (const port of [a.mongoPort, a.apiPort, sync]) {
      const listener = net.createServer().listen(port, '127.0.0.1');
      listeners.push(listener);
      await once(listener, 'listening');
    }
    const b = await resolveLocalPorts({ ...options, userDataPath: other });
    assert.equal(new Set([a.mongoPort, a.apiPort, sync, b.mongoPort, b.apiPort, await resolveSyncStatusPort(b)]).size, 6);
    assert.equal(fs.readFileSync(first, 'utf8'), before);
    const saved = JSON.parse(fs.readFileSync(path.join(other, '.ports.json'), 'utf8'));
    assert.equal(saved.mongoPort, b.mongoPort);
    assert.equal(saved.apiPort, b.apiPort);
  } finally {
    await Promise.all(listeners.map(server => new Promise(resolve => server.close(resolve))));
  }
});
