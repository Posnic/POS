const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const BackupManager = require('../src/backup-manager');

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'posnic-backup-integrity-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const manager = new BackupManager({ userDataPath: root, getMongoUri: () => { throw new Error('Database must not be touched'); } });
  manager.grantBackupPath(root);
  manager.saveConfig({ path: root });
  return { manager, root };
}

test('new secondary shops have separate default folders and saved custom paths still win', t => {
  const { root } = setup(t);
  const original = new BackupManager({ userDataPath: root });
  const shops = ['one', 'two'].map(id => {
    const userDataPath = path.join(root, 'shop-profiles', id);
    fs.mkdirSync(userDataPath, { recursive: true });
    return new BackupManager({ userDataPath });
  });
  for (const shop of shops) {
    assert.equal(shop.loadConfig().path,
      path.join(original.defaultConfig.path, 'shops', path.basename(shop.userDataPath)));
  }
  const redirected = new BackupManager({ userDataPath: shops[1].userDataPath, getDocumentsPath: () => root });
  const expected = path.join(root, 'Posnic-Backups', 'shops', 'two');
  assert.equal(redirected.defaultConfig.path, expected);
  assert.equal(redirected.saveConfig({ path: expected }).path, expected);
  shops[0].grantBackupPath(root);
  shops[0].saveConfig({ path: root });
  assert.equal(new BackupManager({ userDataPath: shops[0].userDataPath }).loadConfig().path, root);
});

test('automatic retention leaves other shops, older imports and changed folders intact', async t => {
  const { manager, root } = setup(t);
  const otherRoot = path.join(root, 'other');
  fs.mkdirSync(otherRoot);
  const other = new BackupManager({ userDataPath: otherRoot });
  other.grantBackupPath(root);
  other.saveConfig({ path: root });
  let sequence = 0;
  manager._dumpDatabase = other._dumpDatabase = async () => ({
    collections: [], totalDocs: 0, totalSize: 0, dataHash: String(++sequence)
  });
  const own = await manager.runBackup();
  const foreign = await other.runBackup();
  const changed = await manager.runBackup();
  const mixed = await manager.runBackup();
  const imported = path.join(root, 'posnic-backup-imported');
  fs.mkdirSync(imported);
  fs.copyFileSync(path.join(own.path, 'manifest.json'), path.join(imported, 'manifest.json'));
  fs.appendFileSync(path.join(changed.path, 'manifest.json'), '\n');
  fs.writeFileSync(path.join(mixed.path, 'keep.txt'), 'unrelated');
  const folders = [own.path, foreign.path, changed.path, mixed.path, imported];
  const old = new Date(Date.now() - 10 * 86400000);
  for (const folder of folders) fs.utimesSync(folder, old, old);
  // History rotates after 200 entries. A restart must not forget ownership.
  fs.writeFileSync(manager.historyPath, '[]');
  const restart = new BackupManager({ userDataPath: root });
  restart._cleanupOldBackups(root, 2);
  assert.deepEqual(folders.map(folder => fs.existsSync(folder)), [false, true, true, true, true]);
  assert.ok(restart.listBackups().some(copy => copy.path === imported));
  assert.equal(fs.readdirSync(path.join(root, 'backup-retention')).length, 2);
  other._cleanupOldBackups(root, 2);
  assert.equal(fs.existsSync(foreign.path), false);
});

test('retention reads a bounded ownership receipt through the verified file handle', async t => {
  const { manager, root } = setup(t);
  manager._dumpDatabase = async () => ({
    collections: [], totalDocs: 0, totalSize: 0, dataHash: 'retention'
  });
  const own = await manager.runBackup();
  const receipt = manager._retentionReceipt(own.path);
  const handle = await fs.promises.open(receipt, 'r+');
  t.after(() => handle.close());
  const { ino: receiptInode, size } = await handle.stat({ bigint: true });
  assert.equal(size, 64n);
  const read = fs.readFileSync;
  let receiptsRead = 0;
  // A pathname read would reopen the file after checking its identity.
  t.mock.method(fs, 'readFileSync', function (source, ...args) {
    assert.notEqual(source, receipt);
    if (typeof source === 'number' && fs.fstatSync(source, { bigint: true }).ino === receiptInode) {
      receiptsRead++;
    }
    return read(source, ...args);
  });
  assert.equal(manager._ownsRetentionCopy(root, own.path), true);
  assert.equal(receiptsRead, 1);
  const old = new Date(Date.now() - 10 * 86400000);
  fs.utimesSync(own.path, old, old);
  await handle.write('x', 64);
  await handle.close();
  manager._cleanupOldBackups(root, 2);
  assert.equal(receiptsRead, 1, 'oversized receipt was not read');
  assert.ok(fs.existsSync(own.path));
  fs.unlinkSync(receipt);
  manager._cleanupOldBackups(root, 2);
  assert.ok(fs.existsSync(own.path));
});

test('scheduled retention only replaces an expired copy after a successful readback', async t => {
  const { manager } = setup(t);
  manager.saveConfig({ enabled: true, frequency: 'hourly', retentionDays: 2 });
  let total = 42, damaged = false;
  manager._dumpDatabase = async folder => {
    const json = JSON.stringify([{ total }]);
    const hash = require('node:crypto').createHash('sha256').update(json).digest('hex');
    const bytes = zlib.gzipSync(damaged ? '[]' : json);
    fs.writeFileSync(path.join(folder, 'sales.json.gz'), bytes);
    return { collections: [{ name: 'sales', documents: 1, hash }], totalDocs: 1,
      totalSize: bytes.length, dataHash: hash };
  };
  const first = await manager.runBackup();
  assert.equal(first.success, true);
  const old = new Date(Date.now() - 10 * 86400000);
  manager._saveConfig({ lastBackup: old.toISOString() });
  const original = manager.loadConfig();
  const run = manager.runBackup.bind(manager);
  let scheduled;
  manager.runBackup = () => (scheduled = run());
  fs.utimesSync(first.path, old, old);
  total = 85;
  damaged = true;
  manager._checkSchedule();
  const failed = await scheduled;
  assert.equal(fs.existsSync(first.path), true, 'previous backup retained');
  assert.equal(failed.success, false);
  assert.match(failed.error, /verification failed/);
  assert.equal(manager.loadConfig().lastBackupHash, original.lastBackupHash);
  assert.equal(manager.loadConfig().lastBackup, original.lastBackup);
  assert.deepEqual(manager.listBackups().map(copy => copy.path), [first.path]);
  damaged = false;
  manager._checkSchedule();
  const retry = await scheduled;
  assert.equal(retry.success, true);
  assert.equal(fs.existsSync(first.path), false);
  assert.deepEqual(manager.listBackups().map(copy => copy.path), [retry.path]);
  scheduled = undefined;
  manager._checkSchedule();
  assert.equal(scheduled, undefined);
});

test('same-timestamp dedup cannot remove the earlier successful backup', async t => {
  const { manager, root } = setup(t);
  manager._formatTimestamp = () => 'same-second';
  manager._dumpDatabase = async () => ({ collections: [], totalDocs: 0, totalSize: 0, dataHash: 'unchanged' });
  const first = await manager.runBackup();
  const second = await manager.runBackup();
  assert.equal(first.success, true);
  assert.equal(second.skipped, true);
  assert.equal(fs.existsSync(path.join(first.path, 'manifest.json')), true);
  assert.equal(fs.readdirSync(root).filter(n => n.startsWith('posnic-backup-')).length, 1);
});

test('restore requires a separate file for each case-distinct collection', async t => {
  const { manager, root } = setup(t);
  const folder = path.join(root, 'posnic-backup-names');
  fs.mkdirSync(folder);
  const collections = ['sales', 'Sales'].map(name => ({ name, documents: 1 }));
  fs.writeFileSync(path.join(folder, 'manifest.json'), JSON.stringify({ version: '2.0', format: 'ejson', collections }));
  fs.writeFileSync(path.join(folder, 'sales.json.gz'), zlib.gzipSync('[{"_id":"sample"}]'));
  const result = await manager.restoreBackup(folder, { dropExisting: true });
  assert.equal(result.success, false);
  assert.equal(result.error, 'Incomplete backup: Sales');
  assert.equal(fs.existsSync(manager.restorePlan), false);
  assert.equal(manager.isRunning, false);
});

for (const issue of ['missing', 'corrupt', 'checksum']) {
  test('restore preflight rejects ' + issue + ' files before connecting to database', async t => {
    const { manager, root } = setup(t);
    const folder = path.join(root, 'posnic-backup-damaged'); fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, 'manifest.json'), JSON.stringify({ version: '2.0', format: 'ejson', collections: [{ name: 'items', documents: 1, hash: 'wrong' }] }));
    if (issue !== 'missing') fs.writeFileSync(path.join(folder, 'items.json.gz'), issue === 'corrupt' ? Buffer.from('broken') : zlib.gzipSync('[{"name":"changed"}]'));
    const result = await manager.restoreBackup(folder, { dropExisting: true });
    assert.equal(result.success, false);
    assert.doesNotMatch(result.error, /Database must not be touched/);
  });
}

test('failed collection export cannot report a successful backup', async t => {
  const { manager } = setup(t);
  manager._dumpDatabase = async () => ({ collections: [{ name: 'sales', error: 'read failed' }], totalDocs: 0, totalSize: 0, dataHash: '' });
  const result = await manager.runBackup();
  assert.equal(result.success, false);
  assert.equal(manager.loadConfig().status, 'failed');
});

for (const problem of ['deleted file', 'damaged data', 'missing manifest entry', 'wrong document total', 'changed destination']) {
  test('unchanged sales keep a fresh backup after ' + problem, async t => {
    const { manager, root } = setup(t);
    const json = '[{"total":42}]';
    const hash = require('node:crypto').createHash('sha256').update(json).digest('hex');
    manager._dumpDatabase = async folder => {
      const bytes = zlib.gzipSync(json);
      fs.writeFileSync(path.join(folder, 'sales.json.gz'), bytes);
      return { collections: [{ name: 'sales', documents: 1, hash }], totalDocs: 1, totalSize: bytes.length,
        dataHash: require('node:crypto').createHash('sha256').update('sales:' + hash).digest('hex') };
    };
    const first = await manager.runBackup();
    assert.equal((await manager.runBackup()).skipped, true);
    const file = path.join(first.path, 'sales.json.gz');
    if (problem === 'deleted file') fs.unlinkSync(file);
    if (problem === 'damaged data') fs.writeFileSync(file, zlib.gzipSync('[]'));
    if (problem === 'missing manifest entry' || problem === 'wrong document total') {
      const manifest = path.join(first.path, 'manifest.json');
      const changes = problem === 'missing manifest entry' ? { collections: [] } : { totalDocuments: 2 };
      fs.writeFileSync(manifest, JSON.stringify({ ...JSON.parse(fs.readFileSync(manifest)), ...changes }));
    }
    if (problem === 'changed destination') {
      const target = fs.mkdtempSync(path.join(root, 'destination-'));
      manager.grantBackupPath(target);
      manager.saveConfig({ path: target });
    }
    const next = await manager.runBackup();
    assert.equal(next.success, true);
    assert.notEqual(next.path, first.path);
    assert.equal(JSON.parse(fs.readFileSync(path.join(next.path, 'manifest.json'))).totalDocuments, 1);
    assert.equal(zlib.gunzipSync(fs.readFileSync(path.join(next.path, 'sales.json.gz'))).toString(), json);
  });
}

for (const change of ['omit empty collection', 'duplicate', 'wrong total', 'reordered', 'legacy']) {
  test('restore checks the complete collection set before writes: ' + change, async t => {
    const { manager, root } = setup(t);
    const digest = text => require('node:crypto').createHash('sha256').update(text).digest('hex');
    const folder = path.join(root, 'posnic-backup-verify');
    fs.mkdirSync(folder);
    const collections = ['sales', 'items'].map(name => {
      const json = name === 'sales' ? '[{"total":42}]' : '[]';
      fs.writeFileSync(path.join(folder, name + '.json.gz'), zlib.gzipSync(json));
      return { name, hash: digest(json), documents: JSON.parse(json).length };
    });
    const manifest = {
      version: '2.0', format: 'ejson', collections, totalDocuments: 1,
      dataHash: digest(collections.map(c => c.name + ':' + c.hash).sort().join('|'))
    };
    if (change === 'omit empty collection') collections.pop();
    if (change === 'duplicate') collections.push(collections[1]);
    if (change === 'wrong total') manifest.totalDocuments++;
    if (change === 'reordered') collections.reverse();
    if (change === 'legacy') {
      manifest.version = '1.0';
      delete manifest.dataHash;
      delete manifest.format;
    }
    fs.writeFileSync(path.join(folder, 'manifest.json'), JSON.stringify(manifest));
    const result = await manager.restoreBackup(folder, { dropExisting: true });
    assert.equal(result.success, false);
    if (change === 'reordered' || change === 'legacy') {
      assert.match(result.error, /Database must not be touched/);
    } else {
      assert.match(result.error, /collection set checksum mismatch|Duplicate backup collection|document total mismatch/);
    }
  });
}

test('restore flags only queued changes from copies with sync history', () => {
  const count = (documents, history) => BackupManager._queuedForReview([
    { name: 'sync_outbox', documents }, { name: '_posnic_sync', documents: history }
  ]);
  assert.equal(count(2, 61), 2);
  assert.equal(count(0, 1), 0);
  assert.equal(count(2, 0), 0);
  assert.equal(count('2', 1), 0);
  assert.equal(BackupManager._queuedForReview([]), 0);
});

test('restore retains the chosen copy on failure and disables duplicate requests while busy', async t => {
  const { JSDOM } = require('jsdom');
  const html = fs.readFileSync(path.resolve(__dirname, '../src/backup-manager.html'), 'utf8');
  const { window } = new JSDOM(html, { runScripts: 'outside-only' });
  t.after(() => window.close());
  const calls = [];
  let finish;
  window.electron = {
    getBackupConfig: async () => ({ success: true, config: {} }),
    listBackups: async () => ({ success: true, backups: [] }),
    restoreBackup: (folder, options) => {
      calls.push([folder, options.dropExisting]);
      return new Promise(resolve => { finish = resolve; });
    },
  };
  window.eval(window.document.querySelector('script:not([src])').textContent);
  const el = id => window.document.getElementById(id);
  window.openRestoreModal('pending', new Date().toISOString(), 2);
  assert.equal(el('restoreQueue').hidden, false);
  assert.match(el('restoreQueue').textContent, /2 records were queued/);
  const row = window._buildHistoryRow({ status: 'restored', queuedForReview: 1 });
  assert.match(row, /1 record was queued/);
  assert.doesNotMatch(window._buildHistoryRow({ status: 'restored' }), /queued/);
  el('restoreCancelBtn').click();
  window.openRestoreModal('copy-a', new Date().toISOString());
  assert.equal(el('restoreQueue').hidden, true);
  assert.equal(el('restoreQueue').textContent, '');
  assert.equal(window.document.activeElement, el('restoreKeepExisting'));
  assert.equal(el('restoreConfirmBtn').disabled, true);
  el('restoreConfirmBtn').click();
  assert.deepEqual(calls, []);
  el('restoreDropExisting').click();
  assert.equal(el('restoreConfirmBtn').textContent, 'Replace and restore');
  el('restoreConfirmBtn').click();
  el('restoreConfirmBtn').click();
  assert.equal(el('restoreCancelBtn').disabled, true);
  assert.equal(el('restoreDropExisting').disabled, true);
  assert.deepEqual(calls, [['copy-a', true]]);
  finish({ success: false, error: 'Backup collection set checksum mismatch' });
  await new Promise(resolve => setImmediate(resolve));
  assert.match(el('restoreError').textContent, /No data was replaced/);
  assert.equal(el('restoreError').hidden, false);
  assert.equal(el('restoreCancelBtn').disabled, false);
  el('restoreKeepExisting').click();
  el('restoreConfirmBtn').click();
  assert.deepEqual(calls[1], ['copy-a', false]);
  finish({ success: true, restored: [], size: 0, totalDocuments: 0, durationMs: 1 });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(el('restoreModal').classList.contains('show'), false);
  window.openRestoreModal('copy-b', new Date().toISOString());
  assert.equal(el('restoreConfirmBtn').disabled, true);
  assert.equal(el('restoreKeepExisting').checked, false);
  assert.equal(el('restoreDropExisting').checked, false);
  el('restoreCancelBtn').click();
  el('restoreConfirmBtn').click();
  assert.equal(calls.length, 2);
});

for (const change of ['missing', 'replaced']) {
  test('restore stops before dropping a collection when validated data is ' + change, async t => {
    const { manager, root } = setup(t);
    const folder = path.join(root, 'posnic-backup-recheck');
    fs.mkdirSync(folder);
    const collections = ['sales', 'items'].map(name => ({ name, documents: 1 }));
    fs.writeFileSync(path.join(folder, 'manifest.json'), JSON.stringify({ collections }));
    for (const { name } of collections) {
      fs.writeFileSync(path.join(folder, name + '.json.gz'), zlib.gzipSync('[{"total":42}]'));
    }
    const writes = [];
    const collection = {
      findOne: async () => null,
      drop: async () => writes.push('drop'),
      insertMany: async () => writes.push('insert')
    };
    const mongo = require('mongodb').MongoClient.prototype;
    t.mock.method(mongo, 'connect', async () => {
      const file = path.join(folder, 'sales.json.gz');
      if (change === 'missing') fs.unlinkSync(file);
      else fs.writeFileSync(file, zlib.gzipSync('[{"total":12}]'));
    });
    t.mock.method(mongo, 'db', () => ({ collection: () => collection }));
    t.mock.method(mongo, 'close', async () => {});
    manager.getMongoUri = () => 'mongodb://127.0.0.1:27017';
    const result = await manager.restoreBackup(folder, { dropExisting: true });
    assert.equal(result.success, false);
    assert.match(result.error, /Restore incomplete/);
    assert.equal(result.restored.length, 1);
    assert.equal(result.restored[0].name, 'sales');
    assert.equal(manager.loadHistory()[0].collections, 0);
    assert.deepEqual(writes, []);
  });
}

test('recovery keeps original reply routing without cached notices or terminal authority', () => {
  const reply = {
    _id: 'queued', type: 'counter-v1', tenantDb: 'training', deviceId: 'till',
    revision: 2, key: 'branch-register', responses: [{ id: 'notice', action: 'close' }]
  };
  const before = { ...reply, messages: [{ text: 'Old' }], fetchedAt: new Date(), activeUntil: new Date() };
  const ready = { _id: '__status', initialSyncComplete: true, replicaReady: { revision: 2 } };
  const checkpoint = { _id: 'sales', last: 12 };
  assert.deepEqual(BackupManager._restoreSyncState([
    before, { ...before, _id: 'empty', responses: [] }, { _id: '__lan_authority' }, ready, checkpoint
  ]), [reply, { _id: '__status', initialSyncComplete: false }, checkpoint]);
  assert.equal(before.messages.length, 1);
  assert.equal(ready.initialSyncComplete, true);
});

test('keep checks every collection for existing IDs before inserting any batch', async t => {
  const { manager, root } = setup(t);
  const folder = path.join(root, 'posnic-backup-overlap');
  fs.mkdirSync(folder);
  const collections = [{ name: 'sales', documents: 1 }, { name: 'items', documents: 501 }];
  fs.writeFileSync(path.join(folder, 'manifest.json'), JSON.stringify({ version: '2.0', format: 'ejson', collections }));
  for (const { name, documents } of collections) {
    const rows = Array.from({ length: documents }, (_, i) => ({ _id: i, stock: 14 }));
    fs.writeFileSync(path.join(folder, name + '.json.gz'), zlib.gzipSync(JSON.stringify(rows)));
  }
  const writes = [], batches = [];
  const mongo = require('mongodb').MongoClient.prototype;
  t.mock.method(mongo, 'connect', async () => {});
  t.mock.method(mongo, 'db', () => ({ collection: name => ({
    listIndexes: () => ({ toArray: async () => [] }),
    findOne: async query => {
      if (name === '_posnic_sync') return null;
      const ids = query._id.$in;
      batches.push([name, ids.length]);
      return name === 'items' && ids.some(id => Number(id) === 500) ? { _id: 500 } : null;
    },
    drop: async () => writes.push(name),
    insertMany: async () => writes.push(name)
  }) }));
  t.mock.method(mongo, 'close', async () => {});
  manager.getMongoUri = () => 'mongodb://127.0.0.1:27017';
  const result = await manager.restoreBackup(folder, { dropExisting: false });
  assert.equal(result.success, false);
  assert.match(result.error, /already exist.*No records were added/);
  assert.deepEqual(batches, [['sales', 1], ['items', 500], ['items', 1]]);
  assert.deepEqual(writes, []);
});

test('Keep checks unique fields in bounded batches and cleans up after a conflict', async t => {
  const { manager } = setup(t);
  const batches = [];
  const spec = { name: 'code', key: { code: 1 }, unique: true, sparse: true,
    collation: { locale: 'en', strength: 2 }, expireAfterSeconds: 10 };
  let dropped = false;
  const db = {
    collection: () => ({
      listIndexes: () => ({ toArray: async () => [spec, { name: 'other', key: { qty: 1 } }] }),
      async *find() { for (let i = 0; i < 501; i++) yield { code: i }; }
    }),
    createCollection: async name => {
      assert.equal(manager._includedCollection({ name, type: 'collection' }), false);
      return {
        createIndex: async (key, options) => {
          assert.deepEqual(key, spec.key);
          assert.deepEqual(options, { name: 'code', unique: true, sparse: true, collation: spec.collation });
        },
        insertMany: async rows => {
          batches.push(rows.length);
          if (batches.length === 3) throw Object.assign(Error('private value'), { code: 11000 });
        },
        drop: async () => { dropped = true; }
      };
    }
  };
  await assert.rejects(manager._checkUniqueIndexes(db, 'items', [{ code: 5 }]), error =>
    error.message.includes('No records were added') && !error.message.includes('private value'));
  assert.deepEqual(batches, [500, 1, 1]);
  assert.equal(dropped, true);
});

for (const replace of [false, true]) {
  test(`restore publishes business records before queued work (replace=${replace})`, async t => {
    const { manager } = setup(t);
    const published = [];
    const db = {
      collection: name => ({
        findOne: async () => null,
        insertMany: async () => published.push(name)
      }),
      listCollections: () => ({ next: async () => null }),
      createCollection: async () => ({
        insertMany: async () => {},
        async *find() { yield { _id: 1 }; },
        rename: async name => published.push(name),
        drop: async () => {}
      })
    };
    const names = ['_posnic_sync', 'items', 'sync_outbox', 'sales'];
    const manifest = names.map(name => Object.freeze({ name }));
    const result = await manager._writeRestore(db, Object.freeze(manifest), () => [{ _id: 1 }], replace);
    assert.equal(result.length, 4);
    assert.deepEqual(published.slice(0, 2), ['items', 'sales']);
    assert.deepEqual(published.slice(2).sort(), ['_posnic_sync', 'sync_outbox']);
  });
}

for (const fault of ['last batch', 'pending reply', 'none']) {
  test('replace prepares every collection before switching: ' + fault, async t => {
    const { manager } = setup(t);
    const events = [];
    let batches = 0;
    const db = {
      collection: name => ({
        findOne: async () => fault === 'pending reply' && name === '_posnic_sync' ? { _id: 1 } : null
      }),
      listCollections: () => ({ next: async () => null }),
      createCollection: async name => {
        assert.equal(manager._includedCollection({ name, type: 'collection' }), false);
        return {
          insertMany: async rows => {
            batches++;
            events.push('insert ' + rows.length);
            if (fault === 'last batch' && batches === 4) throw Error('copy interrupted');
          },
          rename: async (target, options) => {
            assert.equal(options.dropTarget, true);
            events.push('switch ' + target);
          },
          drop: async () => events.push('discard')
        };
      }
    };
    const results = await manager._writeRestore(db,
      [{ name: 'sales' }, { name: 'branch_admin_grants' }, { name: 'items' }],
      () => Array.from({ length: 501 }, (_, _id) => ({ _id })), true);
    assert.deepEqual(events.slice(0, 4), ['insert 500', 'insert 1', 'insert 500', 'insert 1']);
    if (fault === 'none') {
      assert.deepEqual(events.slice(4), ['switch sales', 'switch items']);
      assert.equal(results.reduce((sum, row) => sum + row.documents, 0), 1002);
    } else {
      assert.deepEqual(events.slice(4), ['discard', 'discard']);
      assert.equal(results.length, 1);
      assert.ok(results[0].error);
    }
  });
}

test('comparison worker exports only a verified queued receipt and never alters the backup', async t => {
  const { manager, root } = setup(t);
  const { ObjectId, BSON } = require('mongodb');
  const digest = value => require('node:crypto').createHash('sha256').update(value).digest('hex');
  const services = path.resolve(__dirname, '../api/src/services');
  const folder = path.join(root, 'posnic-backup-test');
  fs.mkdirSync(folder);
  const base = { branch_id: new ObjectId(), license: new ObjectId(), currencyCode: 'INR', currencyDigits: 2, date: new Date() };
  const drawer = { ...base, _id: new ObjectId(), register_status: 'Closed', closing_expected: 424, closing_counted: 422, over_short: -2 };
  const item = new ObjectId();
  const sale = { ...base, _id: new ObjectId(), sales_id: 'TEST-11', customer_name: 'private',
    cashregister_id: String(drawer._id), items: [{ item_id: String(item), item_quantity: 3 }],
    items_return: [], items_return_total: 0, tax: 0, sales_total: 414, payment_status: 'Paid',
    payment_mode: 'Cash', sale_process: 'Add' };
  const movement = { ...base, _id: new ObjectId(), view_item_id: item, reference: sale.sales_id,
    action: 'subtract', process: 'Add Sale', count: '-3' };
  const rows = { sales: [sale], stocklogs: [movement], cashregister: [drawer], _posnic_sync: [{_id:'state'}],
    sync_outbox: [{ collection: 'sales', documentId: sale._id }] };
  function write() {
    const collections = Object.entries(rows).map(([name, docs]) => {
      const bytes = BSON.EJSON.stringify(docs);
      fs.writeFileSync(path.join(folder, name + '.json.gz'), zlib.gzipSync(bytes));
      return { name, documents: docs.length, hash: digest(bytes) };
    });
    const dataHash = digest(collections.map(c => c.name + ':' + c.hash).sort().join('|'));
    fs.writeFileSync(path.join(folder, 'manifest.json'), JSON.stringify({ version:'2.0', format:'ejson',
      dbName:manager.dbName, collections, dataHash, totalDocuments:collections.reduce((n,c)=>n+c.documents,0) }));
  }
  const read = () => manager.comparisonFile(folder, sale.sales_id, services);
  write();
  const pending = read();
  assert.equal(await read(), null);
  const result = await pending;
  assert.equal(result.version, 'cash-sale-v1');
  assert.equal(result.billedMinor, 41400);
  assert.equal(result.countedMinor - result.expectedMinor, -200);
  assert.equal(Object.keys(result).length, 17);
  assert.ok(!JSON.stringify(result).includes('private'));
  assert.equal(await manager.comparisonFile(folder, 'other', services), null);
  fs.writeFileSync(path.join(folder, 'sales.json.gz'), zlib.gzipSync('[]'));
  assert.equal(await read(), null);
  rows.stocklogs.push({...movement, _id:new ObjectId()});
  write();
  assert.equal(await read(), null);
  rows.stocklogs.pop();
  rows.sync_outbox.length = 0;
  write();
  assert.equal(await read(), null);
  assert.equal(manager.isRunning, false);
});

test('restart after an interrupted export keeps the last verified copy and allows retry', async t => {
  const { manager, root } = setup(t);
  const pathToCopy = path.join(root, 'posnic-backup-training');
  fs.mkdirSync(pathToCopy);
  fs.writeFileSync(path.join(pathToCopy, 'manifest.pending'), '{"collections":[]}');
  manager._saveConfig({
    status: 'running', lastBackup: '2026-01-01T00:00:00.000Z', lastBackupHash: 'previous'
  });
  const restarted = new BackupManager({ userDataPath: root });
  const config = restarted.loadConfig();
  assert.equal(config.status, 'failed');
  assert.match(config.lastError, /interrupted/i);
  assert.equal(config.lastBackupHash, 'previous');
  assert.equal(config.lastBackup, '2026-01-01T00:00:00.000Z');
  assert.deepEqual(restarted.listBackups(), []);
  assert.ok(fs.existsSync(path.join(pathToCopy, 'manifest.pending')));
  restarted._dumpDatabase = async () => {
    assert.equal(restarted.loadConfig().status, 'running');
    assert.equal((await restarted.runBackup()).success, false);
    return { collections: [], totalDocs: 0, totalSize: 0, dataHash: 'new' };
  };
  assert.equal((await restarted.runBackup({ force: true })).success, true);
  assert.equal(restarted.loadConfig().status, 'success');
  assert.equal(restarted.loadConfig().lastError, null);
  assert.equal(restarted.listBackups().length, 1);
});

test('a failed initial status write releases the backup lock', async t => {
  const { manager } = setup(t);
  const save = manager._saveConfig.bind(manager);
  manager._saveConfig = () => { throw new Error('Training drive unavailable'); };
  manager._dumpDatabase = async () => {
    throw new Error('Unexpected export');
  };
  const result = await manager.runBackup();
  assert.equal(result.success, false);
  assert.match(result.error, /Training drive unavailable/);
  assert.equal(manager.isRunning, false);
  manager._saveConfig = save;
  manager._dumpDatabase = async () => ({ collections: [], totalDocs: 0, totalSize: 0, dataHash: 'retry' });
  assert.equal((await manager.runBackup()).success, true);
});
