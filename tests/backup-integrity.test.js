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
