const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('node:path');
app.whenReady().then(() => {
    const controls = process.argv.includes('--controls');
    const window = new BrowserWindow({ show: false, width: 1366, height: 768, useContentSize: true,
        titleBarStyle:'hidden',
        webPreferences: { sandbox: true, backgroundThrottling: false, offscreen: true,
            ...(controls ? {preload:path.resolve(__dirname,'../../../src/preload.js')} : {}) } });
    // Simulate the operator accepting the unsaved-cart prompt for this test only.
    if(process.argv.includes('--confirm-reload'))
        window.webContents.once('will-prevent-unload',event=>event.preventDefault());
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
        const scenario=process.argv.find(arg=>arg.startsWith('--drawer-case='))?.split('=')[1];
        ipcMain.handle('printer:get-document-settings',()=>scenario==='wallet-debt-collect'
            ? require('../../../src/device-preferences').documentPrintSettings({receipt_printers:profile.sales})
            : profile);
        let queueReads=0;
        if(scenario==='wallet-debt-collect'){
            ipcMain.handle('printer:preview-receipt',async(_,sale,{paperWidth,symbolGlyphs})=>{
                const {COLUMNS}=require('../../../src/escpos-receipt');
                const {renderReceipt}=require('../../../src/escpos-unicode');
                const {parse}=require('../../../src/escpos-preview');
                const doc=parse(await renderReceipt(sale,{paperWidth,symbolGlyphs}),COLUMNS[paperWidth]);
                preferences.set('test-tender-preview',{paperWidth,
                    lines:doc.rows.map(row=>row.text||'').join(' ')});
                return doc;
            });
            ipcMain.handle('printer:list',()=>{
                queueReads++;
                return [{name:'Counter',isDefault:true},{name:'Office'}];
            });
            ipcMain.handle('printer:get-default',()=>({name:'Counter'}));
        }
        const drawerConfig={method:'printer',printerName:'Test drawer',autoOpenOnSale:scenario!=='compact',
            manualOpen:scenario!=='retry'};
        const drawerEvents=[];
        const dir=require('node:fs').mkdtempSync(path.join(process.env.PROOF || require('node:os').tmpdir(),'drawer-'));
        const drawer=require('../../../src/cash-drawer-actions')({
            loadCashDrawerConfig:()=>drawerConfig,
            openCashDrawerViaPrinter:async()=>{
                drawerEvents.push('pulse');
                return {success:scenario!=='retry'};
            }
        },dir);
        ipcMain.handle('cashDrawer:load-config',()=>drawerConfig);
        ipcMain.handle('cashDrawer:manual',()=>{
            drawerEvents.push('manual');
            return drawer.manual();
        });
        ipcMain.handle('cashDrawer:after-sale',(_,id)=>{
            drawerEvents.push(id);
            return drawer.afterSale(id);
        });
        const jobs=[];
        if(scenario==='quotation-list-touch'){
            profile.quotation={paperSize:'a5',printerName:'Quote fixture',copies:1};
            ipcMain.handle('printer:print-pdf',(_,bytes,kind,paperSize)=>{
                const pdf=Buffer.from(bytes);
                if(kind!=='quotation'||paperSize!=='a5'||pdf.subarray(0,5).toString()!=='%PDF-')throw Error('Unexpected job');
                jobs.push({kind,paperSize,bytes:pdf.length});
                if(jobs.length===1)return {success:false,error:'Fixture offline'};
                if(process.env.PROOF)require('node:fs').writeFileSync(path.join(process.env.PROOF,'test-quotation.pdf'),pdf);
                return {success:true};
            });
        }
        if(scenario==='invoices-paper'){
            profile.invoice={paperSize:'a5',printerName:'Test Office',copies:1};
            ipcMain.handle('printer:print-pdf',(_,bytes,kind,paperSize)=>{
                const pdf=Buffer.from(bytes);
                if(kind!=='invoice'||paperSize!=='a5'||pdf.subarray(0,5).toString()!=='%PDF-')throw Error('Unexpected job');
                if(process.env.PROOF)require('node:fs').writeFileSync(path.join(process.env.PROOF,jobs.length?'test-regional.pdf':'test-invoice.pdf'),pdf);
                jobs.push({kind,paperSize,bytes:pdf.length});
                return {success:true};
            });
        }
        ipcMain.handle('printer:print',async(_,html,options)=>{
            if(scenario==='units-touch' && process.env.CHECK_DECIMAL_PACK==='return'){
                // Use the actual hidden Electron renderer. Replace only the save
                // dialog and never accept a printer, driver or direct queue.
                if(options.outputMethod!=='save-pdf'||options.thermalRaster||options.printerName||
                    !['58mm','80mm','a4'].includes(options.pageSize))throw Error('Unexpected receipt destination');
                const pdf=require('../../../src/print-pdf');
                const save=pdf.printPdfDocument;
                const {HardwareManager}=require('../../../src/hardware-manager');
                const hardware=new HardwareManager();
                pdf.printPdfDocument=async(bytes,job)=>{
                    if(job.method!=='save-pdf'||bytes.subarray(0,5).toString()!=='%PDF-')throw Error('Unexpected PDF');
                    if(process.env.PROOF)require('node:fs').writeFileSync(
                        path.join(process.env.PROOF,'returns-'+options.pageSize+'.pdf'),bytes);
                    jobs.push({paper:options.pageSize,bytes:bytes.length});
                    return {success:true,saved:true};
                };
                try {
                    return await hardware.printHTML(html,{pageSize:options.pageSize,fitReceipt:options.fitReceipt,
                        outputMethod:'save-pdf',copies:1});
                } finally { pdf.printPdfDocument=save; }
            }
            if(scenario==='receipt-editor'){
                jobs.push({options,sample:html.includes('SAMPLE-001') && html.includes('SAMPLE - Not a sale'),
                    draft:html.includes('Test sample heading'),items:html.includes('Everyday notebook')});
                await new Promise(resolve=>setTimeout(resolve,180));
                if(jobs.length===1)return {success:false,error:'Test queue offline'};
                if(jobs.length===3)return {success:false,cancelled:true};
                return {success:true};
            }
            jobs.push({options,content:html.includes('Croissant') && html.includes('72.00')});
            await new Promise(resolve=>setTimeout(resolve,180));
            if(jobs.length===1 && scenario!=='hold-settle-touch')return {success:false,error:'Test queue offline'};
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
        if (process.argv.includes('--drawer-case=branch-tray')) {
            // Build a real Electron Menu in memory. No system tray or desktop input.
            const { Menu } = require('electron');
            const host = {webContents:window.webContents, isDestroyed:()=>window.isDestroyed(),
                show(){}, focus(){}};
            let menu;
            const branches = require('../../../src/branch-tray').createBranchTray(()=>host,()=>{
                menu = Menu.buildFromTemplate(branches.items());
                const current = menu.items[0];
                preferences.set('test-branches',current ? [current.label,...current.submenu.items.map(b=>b.label)] : []);
            });
            branches.watch(window.webContents);
            ipcMain.handle('tray:set-branches',branches.receive);
            ipcMain.handle('preferences:set',(_,key,value)=>{
                if (key==='test-switch') menu.items[0].submenu.items[value].click();
                else preferences.set(key,value);
            });
        } else ipcMain.handle('preferences:set',(_,key,value) => { preferences.set(key,value); });
        ipcMain.handle('preferences:get',(_,key) => key==='test-queue-reads'?queueReads:key==='test-drawer-events'?drawerEvents:key==='test-print-jobs'?jobs:preferences.get(key));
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
