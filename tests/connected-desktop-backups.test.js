const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('desktop can back up but exposes no restore handler', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main.js'), 'utf8');
  const handlers = new Map();
  const frame = {}, contents = { mainFrame: frame };
  let backups = 0;
  vm.runInNewContext(source.slice(source.indexOf('function requireBackupWindow('), source.indexOf('// Open backup manager window')), {
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    backupWindow: { isDestroyed: () => false, webContents: contents },
    mainWindow: null,
    fs: { existsSync: () => true },
    CLOUD_CONFIG_FILE: '/test/cloud.json',
    getBackupManager: () => ({
      runBackup: async () => { backups++; return { success: true }; },
    }),
  });
  const event = { sender: contents, senderFrame: frame };
  assert.equal((await handlers.get('backup:run-now')(event, true)).success, true);
  assert.equal(backups, 1);
  assert.equal(handlers.has('backup:restore'), false);
});
