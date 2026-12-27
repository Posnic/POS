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
  manager._generation++;
  child.emit('message', { ...job, id: randomUUID() });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(replies.length, 2);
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
