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
      listCollections: () => ({ next: async () => null }),
      createCollection: async () => ({ insertMany: async () => {}, rename: publish, drop: async () => {} })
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
