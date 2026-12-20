/**
 * Update Integration
 *
 * Wires UpdateService into the Electron main process via IPC.
 * UpdateService already broadcasts events to all open windows itself,
 * so no mainWindow reference is needed here.
 */

const { ipcMain: rawIpcMain } = require('electron');
/*
 * Every handler below is registered through the guard, which refuses a message
 * from any frame that is not one of this application's own pages. See
 * ipc-guard.js for what counts as one.
 */
const ipcMain = require('./ipc-guard').guard(rawIpcMain);
const UpdateService = require('./update-service');

let _svc = null;

function setupUpdateIPC(options = {}) {
  if (_svc) return _svc; // guard against double-init
  _svc = new UpdateService(options);

  // ── IPC handlers ────────────────────────────────────────────────────────

  ipcMain.handle('update:get-status', () => _svc.getStatus());

  ipcMain.handle('update:check', async () => {
    try { return await _svc.checkForUpdates(); }
    catch (e) { return { success: false, error: e.message }; }
  });

  ipcMain.handle('update:download', async () => {
    try { return await _svc.downloadUpdate(); }
    catch (e) { return { success: false, error: e.message }; }
  });

  ipcMain.handle('update:install', async () => {
    try { return await _svc.quitAndInstall(); }
    catch (e) { return { success: false, error: e.message }; }
  });

  ipcMain.handle('update:config-get', () => ({
    success: true, config: _svc.loadConfig()
  }));

  ipcMain.handle('update:config-save', (_e, patch) => _svc.saveConfig(patch));

  /*
   * update:save-token and update:has-token are gone.
   *
   * They let the Updates window ask a shopkeeper for a GitHub token so the
   * updater could reach a private repository. Releases are public, so the token
   * bought nothing; it asked for a credential no shop has; and it wrote that
   * credential to disk in plain text. See update-service.js for the full
   * reasoning. A private channel, if ever needed, belongs in a separate build.
   */


  return _svc;
}

module.exports = { setupUpdateIPC };
