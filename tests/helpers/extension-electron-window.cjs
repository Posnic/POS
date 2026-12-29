'use strict';
// Test process only. Use the same renderer boundary and preload as the till
// without invoking the desktop setup wizard, profile manager or tray.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const profile = process.env.POSNIC_TEST_EXTENSION_PROFILE;
if (!profile || !path.isAbsolute(profile) || !fs.statSync(profile).isDirectory())
  throw Error('Missing isolated test profile');
app.setPath('userData', profile);
app.setPath('sessionData', profile);
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');
ipcMain.handle('diagnostics:event', () => {
  process.exitCode = 1;
});
let win;
app.whenReady().then(() => {
  win = new BrowserWindow({
    width: 1000,
    height: 800,
    useContentSize: true,
    show: false,
    focusable: false,
    skipTaskbar: true,
    webPreferences: {
      offscreen: true,
      backgroundThrottling: false,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      preload: path.resolve(__dirname, '../../src/preload.js'),
    },
  });
  app.setupDelivery = (options) =>
    require('./extension-setup-delivery.cjs')({ ...options, window: win, root: profile });
  let complete;
  app.expectDownload = () => {
    app.testDownload = new Promise((resolve) => { complete = resolve; });
  };
  win.webContents.session.on('will-download', (event, item, source) => {
    const name = item.getFilename();
    const lock = name === 'posnic-extensions.lock.json';
    if (!complete || source !== win.webContents || (!lock && !name.endsWith('.zip')))
      return event.preventDefault();
    item.setSavePath(path.join(profile, lock ? 'version-lock.json' : 'verified-download.zip'));
    const finish = complete;
    complete = undefined;
    item.once('done', (_event, state) => finish({ state, name }));
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.on('show', () => app.exit(1));
  win.on('focus', () => app.exit(1));
  win.loadURL('about:blank');
});
