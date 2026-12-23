'use strict';
// Launch with Electron, output path as first argument. Never contacts a printer.
const electron = require('electron');
const fs = require('node:fs');
const path = require('node:path');
if (!electron.app) {
  const output = path.resolve(process.argv[2] || require('node:os').tmpdir() + '/posnic-media-proof.json');
  const env = { ...process.env, POSNIC_PROOF_JSDOM: require.resolve('jsdom'), POSNIC_PROOF_JQUERY: require.resolve('jquery') }; delete env.ELECTRON_RUN_AS_NODE;
  const child = require('node:child_process').spawn(electron, [__filename, output], { env, stdio: 'ignore', windowsHide: true });
  const timer = setTimeout(() => { child.kill(); process.exitCode = 1; }, 60000);
  child.on('error', error => { clearTimeout(timer); console.error(error.message); process.exitCode = 1; });
  child.on('exit', code => {
    clearTimeout(timer);
    try {
      const result = JSON.parse(fs.readFileSync(output, 'utf8'));
      if (code !== 0 || result.passed !== 6 || result.error) throw Error(result.error || 'Proof incomplete');
      console.log(JSON.stringify(result, null, 2));
    } catch (error) { console.error(error.message); process.exitCode = 1; }
  });
  return;
}
const { app, BrowserWindow } = electron;
// Keep independent proof tools off the same Chromium cache and the till's profile.
const proofProfile = path.join(require('node:os').tmpdir(), 'posnic-proof-' + path.basename(__filename, '.cjs'));
fs.mkdirSync(proofProfile, {recursive:true});
app.setPath('userData', proofProfile);
app.setPath('sessionData', proofProfile);
const assert = require('node:assert/strict');

const output = process.argv[2];
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  const proofs = [];
  try {
    const media = require('../../src/receipt-media');
    const { HardwareManager } = require('../../src/hardware-manager');
    const manager = Object.create(HardwareManager.prototype);
    manager._resolvePrintRoute = html => ({secure:false,url:'data:text/html;charset=utf-8,'+encodeURIComponent(html)});
    manager._resolvePrinterName = async name => name;
    manager._printViaPdfFallback = async () => { throw Error('Unexpected retry'); };
    const queue = 'Star TSP100 Cutter (TSP143)';
    for (const [source,width,printable,height,landscape] of [
      ['roll',58,48,0,false],['roll',80,72,0,false],['roll',76,70,0,false],
      ['sheet',100,96,150,true],['sheet',210,200,297,false],['system',80,72,0,false]
    ]) {
      const receiptLayout = {source,width,printable,height,landscape,top:1,bottom:2,left:1,right:1};
      const receiptOutput = width===76 ? {scale:90,background:false,colour:'mono',ask:false} :
        width===210 ? {scale:95,background:true,colour:'colour',ask:false} : undefined;
      const options = media.driverOptions({printMode:'driver',pageSize:'80mm',receiptLayout,receiptOutput}, queue);
      const html = '<style>.rd-document{color:rgb(20,100,180)}</style>' + media.saleDocument({storeName:'Store',billNo:'TEST',items:[{name:'Sample',qty:1,rate:5,amount:5}],total:5,currency:'£'},'80');
      let count = 0;
      manager._sendPrintJob = async (win,opts) => {
        count++;
        assert.equal(opts.deviceName,queue);
        assert.equal(opts.copies,1);
        assert.equal(opts.printBackground,receiptOutput?.background !== false);
        assert.equal(opts.color,receiptOutput ? receiptOutput.colour==='colour' : undefined);
        if(receiptOutput) {
          const style=await win.webContents.executeJavaScript("(()=>{const s=getComputedStyle(document.querySelector('.rd-document'));return [s.zoom,s.color,s.filter]})()");
          assert.equal(Number(style[0]),receiptOutput.scale/100);
          assert.equal(style[1],width===76?'rgb(85, 85, 85)':'rgb(20, 100, 180)');
          assert.equal(style[2],'none');
        }
        const visible = await win.webContents.executeJavaScript('document.body.innerText');
        assert.match(visible,/Sample/);
        assert.equal((visible.match(/£5[.]00/g)||[]).length,2,visible);
        if (source === 'system') {
          assert.equal(opts.usePrinterDefaultPageSize,true);
          assert.equal(opts.pageSize,undefined);
        } else {
          const page = opts.pageSize;
          assert.equal(page.width,(landscape ? height : source==='roll' ? printable : width)*1000);
          const pdf = await win.webContents.printToPDF({pageSize:{width:page.width/25400,height:page.height/25400},
            printBackground:opts.printBackground,preferCSSPageSize:false,margins:{top:0,right:0,bottom:0,left:0}});
          fs.writeFileSync(output+'.'+width+'.pdf',pdf);
          assert.equal((pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)||[]).length,1);
        }
        proofs.push({source,width,landscape,receiptOutput,page:opts.pageSize});
        return {success:true};
      };
      const result = await manager.printHTML(html,options);
      assert.equal(result.success,true,result.error);
      assert.equal(count,1);
    }
    fs.writeFileSync(output,JSON.stringify({passed:proofs.length,proofs}));
    app.exit(0);
  } catch(error) {
    fs.writeFileSync(output,JSON.stringify({error:error.stack,proofs}));
    app.exit(1);
  }
});
