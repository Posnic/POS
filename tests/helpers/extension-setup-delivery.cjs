'use strict';
// Run the desktop's own startup and wizard IPC handlers without opening a window.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');
const src = path.resolve(__dirname, '../../src');
const main = fs.readFileSync(path.join(src, 'main.js'), 'utf8').replace(/\r\n/g, '\n');
function section(start, end) {
  const from = main.indexOf(start);
  const to = main.indexOf(end, from);
  if (from < 0 || to < 0) throw Error('Desktop setup handler moved');
  return main.slice(from, to);
}
module.exports = function setup({ root, db, env, needsWizard = true, provision, watch, window }) {
  const calls = [];
  const events = new Map();
  const webContents = window?.webContents || { mainFrame: { url: pathToFileURL(path.join(src, 'install-wizard.html')).href } };
  const state = {
    __dirname: src, path, fs, process: { env, platform: 'win32' }, setTimeout, clearTimeout,
    result: { needsWizard }, global: { mongooseConnection: { db } },
    app: { getPath: () => root, once: (event, handler) => events.set(event, handler) },
    mainWindow: window || { webContents, isDestroyed: () => false },
    cloudLocalMongoUri: () => 'fixture',
    ipcMain: {
      on: (event, listener) => events.set(event, listener),
      handle: (event, listener) => events.set(event, listener),
    },
    shutdownInProgress: false, extensionStartup: {}, adopt: {},
    dedicatedConnectorKeyFile: path.join(root, 'absent.pub'),
    connectorSupervisor: { async startAll() { calls.push('connectors'); } },
    redirectToLogin() { calls.push('login'); },
    console: { warn: () => calls.push('warning') },
    require(name) {
      if (name.endsWith('extension-offline-kit')) return { provision };
      if (name.endsWith('extension-device-policy')) return { watch };
      if (name.endsWith('extension-runtime')) return require(name);
      if (name === 'mongodb') return { MongoClient: class {
        async connect() {}
        db() { return db; }
        async close() {}
      } };
      if (name === 'url') return require('node:url');
      throw Error('Unexpected setup dependency');
    },
  };
  vm.runInNewContext([
    section('let setupExistingShop = false;', "ipcMain.handle('install:state'"),
    section("ipcMain.handle('cloud:check-data'", "/*\n * Connector runtime surface"),
    section("ipcMain.on('load-page'", '// IPC handler to expose API port'),
    section('const startExtensionServices = async', '} catch (connErr)'),
  ].join('\n'), state);
  return {
    calls, state, events,
    check(frame = webContents.mainFrame) {
      return events.get('cloud:check-data')({ sender: webContents, senderFrame: frame });
    },
    finish(frame = webContents.mainFrame) {
      events.get('load-page')({ sender: webContents, senderFrame: frame }, 'login');
    },
  };
};
