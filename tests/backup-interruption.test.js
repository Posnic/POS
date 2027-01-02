'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const BackupManager = require('../src/backup-manager');

for (const dropExisting of [true, false]) {
  test('preserve interrupted restore source across restart and retention, replace=' + dropExisting, async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'posnic-retry-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const restart = () => new BackupManager({
      userDataPath: root,
      getMongoUri: () => 'mongodb://127.0.0.1:27017'
    });
    const manager = restart();
    manager.grantBackupPath(root);
    manager.saveConfig({ path: root });
    const hash = text => crypto.createHash('sha256').update(text).digest('hex');
    let value = 0;
    manager._dumpDatabase = async folder => {
      const json = JSON.stringify([{ _id: ++value }]);
      const bytes = zlib.gzipSync(json);
      fs.writeFileSync(path.join(folder, 'sales.json.gz'), bytes);
      return { collections: [{ name: 'sales', documents: 1, hash: hash(json) }],
        totalDocs: 1, totalSize: bytes.length, dataHash: hash('sales:' + hash(json)) };
    };
    const source = await manager.runBackup();
    const other = await manager.runBackup();
    const unrelated = await manager.runBackup();
    const old = new Date(Date.now() - 40 * 86400000);
    for (const copy of [source, other]) fs.utimesSync(copy.path, old, old);

    let fail = true;
    const publish = async () => {
      if (fail) throw new Error('Lost acknowledgement');
    };
    const db = {
      collection: () => ({ findOne: async () => null, insertMany: publish }),
      listCollections: ({ name }) => ({
        toArray: async () => [], // No installed extensions on this synthetic till.
        next: async () => name.startsWith('_posnic_restore_')
          ? { info: { uuid: Buffer.alloc(16, 1) } } : null,
      }),
      createCollection: async name => ({
        collectionName: name, insertMany: async () => {}, rename: publish, drop: async () => {},
        async *find(query, options) {
          yield options.raw ? Buffer.from('row') : { _id: 1 };
        }
      })
    };
    const mongo = require('mongodb').MongoClient.prototype;
    t.mock.method(mongo, 'connect', async () => {});
    t.mock.method(mongo, 'db', () => db);
    t.mock.method(mongo, 'close', async () => {});
    manager._checkUniqueIndexes = async () => {};
    assert.equal((await manager.restoreBackup(source.path, { dropExisting })).success, false);
    const next = restart();
    next.appendHistory({ status: 'skipped' });
    next._cleanupOldBackups(root, 30);
    assert.ok(fs.existsSync(source.path));
    assert.equal(fs.existsSync(other.path), false);
    assert.match(next.loadHistory()[0].error, /Restore interrupted/);
    assert.equal((await next.restoreBackup(unrelated.path, { dropExisting: true })).success, false);
    assert.equal((await next.runBackup()).success, false);
    assert.ok(fs.existsSync(next.restorePlan));
    // Simulate an older interruption with only a source-protection marker.
    fs.unlinkSync(next.restorePlan);
    fail = false;
    assert.equal((await next.restoreBackup(unrelated.path, { dropExisting: true })).success, true);
    assert.match(next.loadHistory()[0].error, /Restore interrupted/);
    next._cleanupOldBackups(root, 30);
    assert.ok(fs.existsSync(source.path));
    assert.equal((await next.restoreBackup(source.path, { dropExisting: true })).success, true);
    assert.equal(next.loadHistory()[0].status, 'restored');
    assert.ok(!next.loadHistory().some(row => row.error?.includes('Restore interrupted')));
    next._cleanupOldBackups(root, 30);
    assert.equal(fs.existsSync(source.path), false);
  });
}

test('restart only finishes validated stages and never repeats a published replacement', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'posnic-staged-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const restart = () => new BackupManager({ userDataPath: root });
  const digest = 'a'.repeat(64);
  const marker = path.join(root, 'restore-' + digest + '.pending');
  fs.writeFileSync(marker, '');
  const names = [1, 2].map(i => '_posnic_restore_' + String(i).repeat(32));
  const calls = [];
  const entries = new Map();
  const db = {
    listCollections: ({ name }) => ({ next: async () => entries.get(name) && {
      info: { uuid: entries.get(name).uuid }
    } }),
    collection: name => ({
      collectionName: name,
      findOne: async () => null,
      async *find() { yield entries.get(name).bytes; },
      async rename(target, options) {
        assert.equal(options.writeConcern.j, true);
        calls.push(target);
        entries.set(target, entries.get(name));
        entries.delete(name);
      }
    })
  };
  const mongo = require('mongodb').MongoClient.prototype;
  t.mock.method(mongo, 'connect', async () => {});
  t.mock.method(mongo, 'db', () => db);
  t.mock.method(mongo, 'close', async () => {});
  const stages = names.map((name, i) => {
    entries.set(name, { uuid: Buffer.alloc(16, i + 1), bytes: Buffer.from('verified') });
    return { collection: db.collection(name), target: ['sales', 'items'][i], documents: 1 };
  });
  await restart()._recordPublication(db, stages, true, digest);
  await restart()._publishStage(db, stages[0], true);
  const reader = restart();
  const read = reader._readBackupFile.bind(reader);
  let reads = 0;
  reader._readBackupFile = (...args) => {
    reads++;
    return read(...args);
  };
  const second = entries.get(names[1]);
  second.bytes = Buffer.from('changed');
  await assert.rejects(reader.recoverPublication(), /Keep the shop closed/);
  assert.equal(reads, 1);
  second.bytes = Buffer.from('verified');
  second.uuid = Buffer.alloc(16, 9);
  await assert.rejects(restart().recoverPublication(), /Keep the shop closed/);
  assert.deepEqual(calls, ['sales']);
  second.uuid = Buffer.alloc(16, 2);
  await assert.rejects(restart().recoverPublication(async () => { throw Error('Interrupted'); }));
  assert.ok(fs.existsSync(marker));
  assert.deepEqual(await restart().recoverPublication(async () => calls.push('session')), { needsWizard: true });
  assert.deepEqual(calls, ['sales', 'items', 'session']);
  assert.equal(fs.existsSync(marker), false);
  assert.equal(await restart().recoverPublication(), undefined);
});

test('Keep recovery skips an identical row and refuses to overwrite a changed one', async () => {
  const manager = new BackupManager();
  const rows = [{ _id: 1, stock: 10 }, { _id: 2, stock: 20 }];
  const stage = { target: 'items', collection: { async *find() { yield* rows; } } };
  let stock = 5;
  const writes = [];
  const db = { collection: () => ({
    findOne: async query => query._id.$eq === 1 ? { _id: 1, stock } : null,
    insertMany: async (batch, options) => {
      assert.equal(options.writeConcern.j, true);
      writes.push(...batch);
    }
  }) };
  await assert.rejects(manager._publishStage(db, stage, false, true), /record changed/);
  assert.equal(writes.length, 0);
  stock = 10;
  await manager._publishStage(db, stage, false, true);
  assert.deepEqual(writes, [rows[1]]);
});

test('an incomplete publication plan is removed after ENOSPC and retry can publish', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'posnic-plan-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const manager = new BackupManager({ userDataPath: root });
  manager._checkPendingWork = async () => {};
  const write = fs.writeFileSync;
  const fault = t.mock.method(fs, 'writeFileSync', (file, data, options) => {
    write(file, data.slice(0, 10), options);
    throw Object.assign(new Error('Simulated disk full'), { code: 'ENOSPC' });
  });
  const save = () => manager._recordPublication({}, [], true, 'a'.repeat(64));
  await assert.rejects(save(), { code: 'ENOSPC' });
  fault.mock.restore();
  assert.deepEqual(fs.readdirSync(root).filter(name => name.startsWith('restore-publication')), []);
  await save();
  const plan = fs.readFileSync(manager.restorePlan, 'utf8');
  assert.equal(JSON.parse(plan).digest, 'a'.repeat(64));
  await assert.rejects(save(), { code: 'EEXIST' });
  assert.equal(fs.readFileSync(manager.restorePlan, 'utf8'), plan);
});
