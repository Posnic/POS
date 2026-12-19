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
        // Static test queues. This isolated host never contacts a system printer.
        const profile={sales:[
            {name:'Counter',copies:1,printMode:'exact',pageSize:'80mm'},
            {name:'Office',copies:2,printMode:'driver',pageSize:'a4'}
        ]};
        ipcMain.handle('printer:get-document-settings',()=>profile);
        const jobs=[];
        ipcMain.handle('printer:print',async(_,html,options)=>{
            jobs.push({options,content:html.includes('Croissant') && html.includes('72.00')});
            await new Promise(resolve=>setTimeout(resolve,180));
            if(jobs.length===1)return {success:false,error:'Test queue offline'};
            if(options.outputMethod!=='save-pdf')return {success:true};
            if(jobs.length===3)return {success:false,cancelled:true};
            const view=new BrowserWindow({show:false,webPreferences:{sandbox:true,javascript:false}});
            try {
                await view.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(html));
                const pdf=await view.webContents.printToPDF({pageSize:'A4',printBackground:true});
                if(!pdf.subarray(0,5).equals(Buffer.from('%PDF-')))throw Error('Invalid receipt PDF');
                if(process.env.PROOF)require('node:fs').writeFileSync(path.join(process.env.PROOF,'test-receipt.pdf'),pdf);
                return {success:true,saved:true};
            } finally { view.destroy(); }
        });
        let maximized = false;
        const preferences = new Map();
        ipcMain.handle('preferences:set',(_,key,value) => { preferences.set(key,value); });
        ipcMain.handle('preferences:get',(_,key) => key==='test-print-jobs'?jobs:preferences.get(key));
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
