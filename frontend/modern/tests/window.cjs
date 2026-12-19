const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('node:path');
app.whenReady().then(() => {
    const controls = process.argv.includes('--controls');
    const window = new BrowserWindow({ show: false, width: 1366, height: 768, useContentSize: true,
        titleBarStyle:'hidden',
        webPreferences: { sandbox: true, backgroundThrottling: false, offscreen: true,
            ...(controls ? {preload:path.resolve(__dirname,'../../../src/preload.js')} : {}) } });
    if (controls) {
        // Real preload, isolated host. Never show, move or close the user's desktop.
        if (process.argv.includes('--scale-fixture')) {
            ipcMain.handle('hardware:broadcast-weight',event=>{
                const sender=event.sender;
                sender.send('usb-data',{isValid:true,stable:false,weight:.499});
                setTimeout(()=>{ if (!sender.isDestroyed()) sender.send('usb-data',{isValid:true,stable:true,weight:.305}); },500);
            });
        }
        let maximized = false;
        const preferences = new Map();
        ipcMain.handle('preferences:set',(_,key,value) => { preferences.set(key,value); });
        ipcMain.handle('preferences:get',(_,key) => preferences.get(key));
        ipcMain.handle('theme:chrome',(_,theme) => { preferences.set('chrome',theme); });
        ipcMain.handle('window:is-maximized',() => maximized);
        ipcMain.handle('window:maximize',() => {
            maximized = !maximized;
            window.webContents.send('window:maximize-changed',maximized);
        });
        ipcMain.handle('shops:current',() => ({multiple:true,name:'Test Bakery'}));
        for (const action of ['window:minimize','window:close','shops:manage'])
            ipcMain.handle(action,() => window.webContents.executeJavaScript(
                'console.info(' + JSON.stringify('Test host received ' + action) + ')'));
    }
    window.loadURL('about:blank');
});
app.on('window-all-closed', () => app.quit());
