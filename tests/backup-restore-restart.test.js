const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../src/main.js'), 'utf8');
const start = source.indexOf("ipcMain.handle('backup:restore'");
const end = source.indexOf('// Delete a backup', start);
assert.ok(start > 0 && end > start);

function fixture({ connected = false, success = true } = {}) {
  const calls = [];
  const ctx = {
    ipcMain: { handle(name, handler) { assert.equal(name, 'backup:restore'); ctx.restore = handler; } },
    requireBackupWindow(event, managerOnly) { assert.equal(managerOnly, true); },
    fs: { existsSync: () => connected },
    CLOUD_CONFIG_FILE: 'training',
    getBackupManager: () => ({ restoreBackup: async () => { calls.push('restore'); return { success }; } }),
    setTimeout(fn, delay) { assert.equal(delay, 2000); ctx.restart = fn; },
    shutdownInProgress: false,
    relaunchAfterQuit: false,
    mainWindow: { isDestroyed: () => false, webContents: { session: {
      clearStorageData: () => new Promise(resolve => { ctx.finishClear = resolve; })
    } } },
    app: { quit() { calls.push(ctx.relaunchAfterQuit ? 'restart' : 'quit'); } },
    calls
  };
  vm.runInNewContext(source.slice(start, end), ctx);
  return ctx;
}

test('restore returns before clearing storage and requests one graceful restart', async () => {
  const ctx = fixture();
  assert.equal((await ctx.restore({}, 'backup')).success, true);
  assert.deepEqual(ctx.calls, ['restore']);
  const pending = ctx.restart();
  assert.deepEqual(ctx.calls, ['restore']);
  ctx.finishClear();
  await pending;
  assert.deepEqual(ctx.calls, ['restore', 'restart']);
});

test('restore does not interrupt shutdown during browser cleanup', async () => {
  const ctx = fixture();
  await ctx.restore({}, 'backup');
  const pending = ctx.restart();
  ctx.shutdownInProgress = true;
  ctx.finishClear();
  await pending;
  assert.deepEqual(ctx.calls, ['restore']);
  assert.equal(ctx.relaunchAfterQuit, false);
});

test('connected or failed restore never requests a restart', async () => {
  for (const options of [{ connected: true }, { success: false }]) {
    const ctx = fixture(options);
    assert.equal((await ctx.restore({}, 'backup')).success, false);
    assert.deepEqual(ctx.calls, options.connected ? [] : ['restore']);
    assert.equal(ctx.restart, undefined);
  }
});

