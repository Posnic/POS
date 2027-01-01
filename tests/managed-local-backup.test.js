const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { randomUUID } = require('node:crypto');
const Manager = require('../src/sync-agent-manager');

test('only the running agent can request a fixed local copy and see its result', async () => {
  const calls = [], replies = [];
  const manager = new Manager({ backup: async (...args) => {
    calls.push(args);
    return { success: true, path: 'private', collections: 2 };
  } });
  const child = Object.assign(new EventEmitter(), { connected: true, send: r => replies.push(r) });
  manager.child = child;
  manager._listenForBackup(child, { deviceId: 'till', devicePolicy: { revision: 3 } }, 0);
  const job = { type: 'local-backup-v1', deviceId: 'till', revision: 3, id: randomUUID(),
    expiresAt: Date.now() + 60000, path: 'ignored' };
  for (const patch of [{ type: 'other' }, { deviceId: 'other' }, { revision: 2 }, { expiresAt: 0 }, { id: null }]) {
    child.emit('message', { ...job, ...patch });
  }
  assert.equal(calls.length, 0);
  child.emit('message', job);
  child.emit('message', job);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, [[]]);
  assert.deepEqual(replies, [{ type: 'local-backup-result-v1', id: job.id, outcome: 'completed' }]);
  manager.backup = async () => { throw Error('local detail'); };
  const failed = { ...job, id: randomUUID() };
  child.emit('message', failed);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(replies[1], { type: 'local-backup-result-v1', id: failed.id, outcome: 'failed' });
  manager.backup = async () => ({ success: true, verifiedAtCreation: true, path: 'private' });
  const checked = { ...job, id: randomUUID() };
  child.emit('message', checked);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(replies[2], {
    type: 'local-backup-result-v1', id: checked.id, outcome: 'completed', verifiedAtCreation: true
  });
  manager._generation++;
  child.emit('message', { ...job, id: randomUUID() });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(replies.length, 3);
});

test('an owner copy preserves existing local backups even when retention is enabled', async t => {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'owner-copy-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const BackupManager = require('../src/backup-manager');
  const manager = new BackupManager({ userDataPath: root });
  manager.grantBackupPath(root);
  manager.saveConfig({ path: root, retentionDays: 1 });
  manager._dumpDatabase = async () => ({ collections: [], totalDocs: 0, totalSize: 0, dataHash: 'same' });
  let cleanups = 0;
  manager._cleanupOldBackups = () => { cleanups++; };
  const first = await manager.runBackup({ force: true });
  assert.equal(cleanups, 1);
  const copy = await manager.runBackup({ force: true, _manual: true, _ownerCopy: true });
  assert.equal(cleanups, 1);
  assert.equal(copy.success, true);
  assert.notEqual(first.path, copy.path);
  assert.ok(fs.existsSync(path.join(first.path, 'manifest.json')));
});

test('owner acknowledgement requires a readable copy matching the original dump', async t => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { gzipSync } = require('node:zlib');
  const { createHash } = require('node:crypto');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'owner-readback-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const BackupManager = require('../src/backup-manager');
  const manager = new BackupManager({ userDataPath: root });
  manager.grantBackupPath(root);
  manager.saveConfig({ path: root });
  const text = JSON.stringify([{ amount: 100 }]);
  const hash = data => createHash('sha256').update(data).digest('hex');
  const compressed = gzipSync(text);
  let fault;
  manager._dumpDatabase = async folder => {
    const file = path.join(folder, 'sales.json.gz');
    if (fault !== 'missing') fs.writeFileSync(file,
      fault === 'corrupt' ? Buffer.from('broken') : fault === 'changed' ? gzipSync('[]') : compressed);
    return { collections: [{name:'sales', documents:1, hash:hash(text), size:compressed.length}],
      totalDocs:1, totalSize:compressed.length, dataHash:hash('sales:' + hash(text)) };
  };
  const run = () => manager.runBackup({force:true, _manual:true, _ownerCopy:true});
  const first = await run();
  assert.equal(first.success, true);
  const verify = manager._verifyCopy.bind(manager);
  manager._verifyCopy = (dir, entry, ...args) => {
    if (fault === 'manifest') {
      const file = path.join(entry.path, 'manifest.pending');
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      data.totalDocuments = 0;
      fs.writeFileSync(file, JSON.stringify(data, null, 2));
    }
    return verify(dir, entry, ...args);
  };
  for (fault of ['missing','corrupt','changed','manifest']) {
    const result = await run();
    assert.equal(result.success, false, fault);
    assert.match(result.error, /verification failed/);
    assert.equal(manager.loadHistory().filter(row => row.status === 'success').length, 1);
    assert.deepEqual(fs.readFileSync(path.join(first.path, 'sales.json.gz')), compressed);
  }
  fault = null;
  assert.equal((await run()).success, true);
});

test('managed copies detect stock changes, new sales and added collections between reads', async () => {
  const BackupManager = require('../src/backup-manager');
  const manager = new BackupManager();
  const { EJSON } = require('bson');
  const rows = [{ quantity: 8 }];
  const collections = [{ name: 'stock', type: 'collection' }, { name: 'branch_admin_grants', type: 'collection' }];
  const db = {
    collection: () => ({ find: () => ({ toArray: async () => rows }) }),
    listCollections: () => ({ toArray: async () => collections })
  };
  const hash = require('node:crypto').createHash('sha256').update(EJSON.stringify(rows, { relaxed: false }, 2)).digest('hex');
  const before = [{ name: 'stock', documents: 1, hash }];
  await manager._checkCopySource(db, before);
  rows[0].quantity = 6;
  await assert.rejects(manager._checkCopySource(db, before), /Data changed/);
  rows[0].quantity = 8;
  rows.push({ quantity: 4 });
  await assert.rejects(manager._checkCopySource(db, before), /Data changed/);
  rows.pop();
  collections.push({ name: 'sales', type: 'collection' });
  await assert.rejects(manager._checkCopySource(db, before), /Data changed/);
});

test('late or detached owner copies cannot publish an archive', async t => {
  const now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const before = process.env.POSNIC_PORTABLE_BACKUP_DB;
  process.env.POSNIC_PORTABLE_BACKUP_DB = 'training';
  t.after(() => {
    if (before === undefined) delete process.env.POSNIC_PORTABLE_BACKUP_DB;
    else process.env.POSNIC_PORTABLE_BACKUP_DB = before;
  });
  const replies = [];
  const child = Object.assign(new EventEmitter(), { connected: true, send: msg => replies.push(msg) });
  const result = { success: true, verifiedAtCreation: true, portable: {archive: Buffer.from('sample'), envelope: 'sealed'} };
  const cfg = {deviceId:'till', devicePolicy:{revision:3}};
  let release;
  const manager = new Manager({backup: () => new Promise(resolve => { release = resolve; })});
  manager.child = child;
  manager._listenForBackup(child, cfg, manager._generation);
  const job = {type:'local-backup-v1',deviceId:'till',revision:3,publicKey:'test',expiresAt:now+1000};
  const send = patch => child.emit('message',{...job,id:randomUUID(),...patch});
  send({revision:4});
  assert.equal(release,undefined);
  send();
  Date.now.mock.mockImplementation(() => now+1000);
  release(result);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(replies,[]);
  Date.now.mock.mockImplementation(() => now);
  send();
  child.connected = false;
  release(result);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(replies,[]);
  child.connected = true;
  send();
  release(result);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(replies.length,1);
  assert.equal(replies[0].archive,result.portable.archive.toString('base64'));
  assert.equal(replies[0].envelope,'sealed');
});

test('selected managed tills and servers can request local copies through the running agent', async t => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { once } = require('node:events');
  const { profileBinding } = require('../src/replica-enrolment');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'managed-agent-'));
  const identity = path.join(dir, 'cloud-shop-identity.json');
  const previous = process.env.POSNIC_MANAGED_PROFILE;
  t.after(() => {
    if (previous === undefined) delete process.env.POSNIC_MANAGED_PROFILE;
    else process.env.POSNIC_MANAGED_PROFILE = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  t.mock.method(require('../src/cloud-local-mongo'), 'cloudLocalMongoUri', () => 'mongodb://127.0.0.1');
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src', 'replica.js'), '');
  fs.writeFileSync(path.join(dir, 'src', 'index.js'), `
    if (!process.connected) process.exit(process.env.POSNIC_LOCAL_BACKUP ? 2 : 0);
    if (process.env.POSNIC_LOCAL_BACKUP !== '1') process.exit(3);
    const id = require('node:crypto').randomUUID();
    process.once('message', reply => {
      process.exit(reply.id === id && reply.outcome === 'completed' ? 0 : 4);
    });
    process.send({ type: 'local-backup-v1', id, revision: 1,
      deviceId: process.env.DEVICE_ID, expiresAt: Date.now() + 30000 });
  `);
  const a = 'a'.repeat(24), b = 'b'.repeat(24);
  for (const type of ['standalone', 'connected_desktop', 'branch_server', 'business_server']) {
    const managed = type !== 'standalone';
    const offline = type === 'business_server' ? [a,b] : [a];
    const devicePolicy = managed ? { version:1, revision:1, mode:'selected',
      deviceType:type, operating:offline, offline, registers:[] } : undefined;
    const cfg = { deviceId:'training', deviceToken:'training', gatewayUrl:'https://example.invalid', devicePolicy };
    const config = path.join(dir, 'posnic-cloud.json');
    fs.writeFileSync(config, JSON.stringify(cfg));
    if (managed) {
      process.env.POSNIC_MANAGED_PROFILE = identity;
      fs.writeFileSync(identity, JSON.stringify(profileBinding('training', cfg.deviceId, devicePolicy)));
    } else delete process.env.POSNIC_MANAGED_PROFILE;
    let copies = 0;
    const manager = new Manager({
      app: { getPath: () => dir, getVersion: () => 'test' },
      backup: async () => { copies++; return { success:true }; }
    });
    manager._updatesApplied = true;
    manager._engine = null;
    manager._findAgent = () => dir;
    try {
      assert.equal(await manager.start(), true);
      const [code] = await once(manager.child, 'exit', { signal: AbortSignal.timeout(10000) });
      assert.equal(code, 0, type);
      assert.equal(copies, managed ? 1 : 0, type);
      if (managed) {
        fs.writeFileSync(config, JSON.stringify({...cfg, deviceId:'other'}));
        assert.equal(await manager.start(), false);
      }
    } finally { manager.stop(); }
  }
});
