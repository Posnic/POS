'use strict';
const path = require('node:path');
const {BrowserWindow} = require('electron');

function registerAssistDictation(ipcMain,getMainWindow) {
  let dictationWindow;
  ipcMain.handle('assist:cancel-dictation', (event) => {
    if (event.sender === getMainWindow()?.webContents && event.senderFrame === event.sender.mainFrame) dictationWindow?.close();
  });
  ipcMain.handle('assist:dictate', async (event) => {
    const mainWindow = getMainWindow();
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame || dictationWindow) return '';
    const file = path.join(__dirname, 'ai-assist-dictation.html');
    const origin = require('url').pathToFileURL(file).href;
    const win = new BrowserWindow({width:420,height:275,parent:mainWindow,modal:true,autoHideMenuBar:true,
      webPreferences:{partition:'ai-assist-dictation',sandbox:true,nodeIntegration:false,contextIsolation:true}});
    dictationWindow=win;
    const wc=win.webContents;
    wc.setWindowOpenHandler(()=>({action:'deny'}));
    wc.on('will-navigate',e=>e.preventDefault());
    wc.session.setPermissionRequestHandler((sender,permission,reply,details)=>reply(sender===wc && wc.getURL()===origin && permission==='media' && details.mediaTypes?.length===1 && details.mediaTypes[0]==='audio'));
    wc.session.setPermissionCheckHandler((sender,permission,_origin,details)=>sender===wc && wc.getURL()===origin && permission==='media' && details.mediaType==='audio');
    const expires=Date.now()+60000;
    try {
      await win.loadFile(file);
      while (!win.isDestroyed() && Date.now()<expires) {
        const ready=await wc.executeJavaScript("typeof window.dictationResult === 'string'");
        if(ready)return await wc.executeJavaScript('window.dictationResult');
        await new Promise(resolve=>setTimeout(resolve,200));
      }
      return '';
    }catch{return '';}finally{if(!win.isDestroyed())win.destroy();dictationWindow=null;}
  });
}

module.exports = {registerAssistDictation};
