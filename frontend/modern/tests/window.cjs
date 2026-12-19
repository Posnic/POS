const { app, BrowserWindow } = require('electron');
app.whenReady().then(() => {
    const window = new BrowserWindow({ show: false, width: 1366, height: 768, useContentSize: true,
        webPreferences: { sandbox: true, backgroundThrottling: false, offscreen: true } });
    window.loadURL('about:blank');
});
app.on('window-all-closed', () => app.quit());
