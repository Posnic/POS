"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const playwright = require(process.env.PLAYWRIGHT_MODULE || "playwright");

test('desktop labels require an explicit device and paper and remember them separately', async () => {
  const server=http.createServer((_req,res)=>res.end('<!doctype html><main></main>'));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const browser=await playwright.chromium.launch({headless:true});
  try {
    const page=await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.addScriptTag({path:path.resolve(__dirname,'../frontend/static/script/js/core/extension-frame.js')});
    await page.evaluate(()=>{
      window.jobs=[];
      window.electronAPI={printer:{list:async()=>[{name:'EPSON A4',isDefault:true},{name:'Label printer'}],print:async(html,options)=>{jobs.push({html,options});return {success:true};}}};
      window.preview=()=>PosnicExtensionFrame.showDocument({printPurpose:'shipping-label',html:'<style>@page{margin:10mm}</style><div>1234567890</div>'});
      preview();
    });
    const print=page.getByRole('button',{name:'Print',exact:true});
    await print.click();
    assert.equal(await page.evaluate(()=>jobs.length),0);
    assert.match(await page.getByRole('status').innerText(),/Choose/);
    await page.getByLabel('Shipping label printer').selectOption('Label printer');
    await page.getByLabel('Shipping label paper size').selectOption('100x150');
    await print.click();
    await page.getByRole('status').filter({hasText:'Labels sent'}).waitFor();
    const job=await page.evaluate(()=>jobs[0]);
    assert.equal(job.options.printerName,'Label printer');
    assert.deepEqual(job.options.pageSize,{width:100000,height:150000});
    assert.equal(job.options.exactPageSize,true);
    assert.equal(job.options.fitLabelWidth,true);
    assert.equal(job.options.silent,true);
    assert.match(job.html,/1234567890/);
    assert.match(job.html,/@page\{size:100mm 150mm;margin:0\}/);
    await page.getByRole('button',{name:'Close preview'}).click();
    await page.evaluate(()=>preview());
    await page.getByLabel('Shipping label printer').locator('option').filter({hasText:/^Label printer$/}).waitFor({state:'attached'});
    assert.equal(await page.getByLabel('Shipping label printer').evaluate(el=>el.value),'Label printer');
    await page.getByRole('button',{name:'Close preview'}).click();
    await page.evaluate(()=>{electronAPI.printer.list=async()=>[{name:'EPSON A4',isDefault:true}];preview();});
    await page.getByLabel('Shipping label printer').locator('option').filter({hasText:'EPSON A4'}).waitFor({state:'attached'});
    await print.click();
    assert.equal(await page.evaluate(()=>jobs.length),1,'missing saved printer must not fall back to A4');
    const close = page.getByRole('button', {name:'Close preview'});
    await close.click();
    await page.evaluate(() => {
      window.submissions = [];
      window.PosnicPro = {printSettings:{
        resolveDocument: () => 'sample:shipping-label',
        printDocument: async (_, html, pdf) => {
          if (pdf) return {success:true, saved:true};
          submissions.push(html);
          return new Promise(resolve => { window.completePrint = resolve; });
        }
      }};
      window.label = () => PosnicExtensionFrame.showDocument({
        printPurpose:'shipping-label', orderId:'demo', trackingId:'001', html:'<div>Demo</div>'
      });
      label();
    });
    await print.click();
    await close.click();
    await page.evaluate(() => label());
    await page.getByRole('button', {name:'Save PDF'}).click();
    await print.click();
    assert.match(await page.getByRole('status').innerText(), /already in progress/);
    assert.equal(await page.evaluate(() => submissions.length), 1);
    await page.evaluate(() => completePrint({success:false, error:'Printer offline'}));
    await print.click();
    assert.equal(await page.evaluate(() => submissions.length), 2);
    await page.evaluate(() => completePrint({success:true}));
    assert.match(await page.getByRole('status').innerText(), /Submitted/);
    await close.click();
    await page.evaluate(() => {
      window.pdfCalls = 0;
      window.restricted = () => PosnicExtensionFrame.showDocument({
        html:'<div>Reviewed document</div>',
        authorizePrint:async()=>{throw Error('Access withdrawn');}
      });
      PosnicPro.printSettings.printDocument = async () => { pdfCalls++; return {success:true}; };
      restricted();
    });
    await page.getByRole('button', {name:'Save PDF'}).click();
    assert.match(await page.getByRole('status').innerText(), /Access withdrawn/);
    assert.equal(await page.evaluate(() => pdfCalls), 0);
    await close.click();
    await page.evaluate(() => {
      window.reservations = 0;
      window.finishes = 0;
      window.coordinated = () => PosnicExtensionFrame.showDocument({
        printPurpose:'shipping-label', orderId:'demo', trackingId:'001', html:'<div>Demo</div>',
        reservePrint: async () => {
          reservations++;
          return async () => { finishes++; };
        },
      });
      PosnicPro.printSettings.printDocument = async (_, html, pdf) =>
        pdf ? {success:true,saved:true} : {success:false};
      coordinated();
    });
    await page.getByRole('button', {name:'Save PDF'}).click();
    assert.equal(await page.evaluate(() => reservations), 0);
    await print.click();
    assert.match(await page.getByRole('status').innerText(), /outcome unknown/);
    assert.deepEqual(await page.evaluate(() => [reservations, finishes]), [1, 0]);
    await close.click();
    await page.evaluate(() => {
      var checks = 0;
      window.abandoned = false;
      PosnicExtensionFrame.showDocument({
        printPurpose:'shipping-label', trackingId:'002', html:'<div>Changed</div>',
        authorizePrint:async () => { if (++checks === 2) throw Error('Access changed'); },
        reservePrint:async () => async () => { abandoned = true; },
      });
    });
    await print.click();
    assert.match(await page.getByRole('status').innerText(), /Access changed/);
    assert.equal(await page.evaluate(() => abandoned), true);
    await close.click();
    await page.evaluate(() => { delete window.electronAPI; coordinated(); });
    const child = page.frames().find(frame => frame.parentFrame());
    await child.evaluate(() => {
      window.print = () => { window.opened = true; };
    });
    await print.click();
    await child.waitForFunction(() => window.opened);
    assert.deepEqual(await page.evaluate(() => [reservations, finishes]), [2, 0]);
    await child.evaluate(() => window.dispatchEvent(new Event('afterprint')));
    await page.waitForFunction(() => window.finishes === 1);
    await close.click();
    await page.evaluate(() => { restricted(); });
    await print.click();
    assert.match(await page.getByRole('status').innerText(), /Access withdrawn/);
  } finally {await browser.close();await new Promise(resolve=>server.close(resolve));}
});

test("signed presentation is isolated from host DOM, network and arbitrary gateway methods", async () => {
  const server = http.createServer((req, res) =>
    res.end('<!doctype html><div id="secret">Host session</div><main></main>'),
  );
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  let browser;
  try {
    browser = await playwright.chromium.launch({ headless: true });
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.addScriptTag({
      path: path.resolve(
        __dirname,
        "../frontend/static/script/js/core/extension-frame.js",
      ),
    });
    await page.evaluate(() => {
      window.calls = [];
      window.mounted = PosnicExtensionFrame.mount({
        container: document.querySelector("main"),
        extensionId: "posnic.example",
        title: "Example extension",
        view: {
          html: '<h1>Extension</h1><output id="result"></output>',
          css: "body { font-family: sans-serif }",
          script: `
            const checks = {};
            try { window.parent.document.querySelector('#secret'); checks.parentBlocked = false; }
            catch { checks.parentBlocked = true; }
            try { localStorage.setItem('token', 'x'); checks.storageBlocked = false; }
            catch { checks.storageBlocked = true; }
            window.addEventListener('message', async event => {
              if (event.source !== window.parent || event.data.type !== 'posnic-extension-connect') return;
              const port = event.ports[0];
              port.onmessage = event => {
                checks[event.data.id] = event.data;
                document.querySelector('#result').textContent = JSON.stringify(checks);
              };
              port.start();
              port.postMessage({ id: 'bootstrap', method: 'bootstrap' });
              port.postMessage({ id: 'forbidden', method: 'fetch', input: { url: '/api/users' } });
              port.postMessage({ id: 'command', method: 'command', input: { command: { type: 'basket.create' } } });
              port.postMessage({ id: 'invoice', method: 'invoiceDocument', input: { printPurpose:'order-invoice', html:'<p>' + 'x'.repeat(70000) + '</p>' } });
              try { await fetch('http://127.0.0.1:1/private'); checks.networkBlocked = false; }
              catch { checks.networkBlocked = true; }
              document.querySelector('#result').textContent = JSON.stringify(checks);
            });`,
        },
        request: async (method, input) => {
          window.calls.push({ method, input });
          return { actor: "Staff", revision: 1 };
        },
      });
    });
    const frame = page.frameLocator("iframe");
    await frame
      .locator("#result")
      .filter({ hasText: "networkBlocked" })
      .waitFor();
    await frame.locator("#result").filter({ hasText: "forbidden" }).waitFor();
    const result = JSON.parse(await frame.locator("#result").innerText());
    assert.equal(result.parentBlocked, true);
    assert.equal(result.storageBlocked, true);
    assert.equal(result.networkBlocked, true);
    assert.equal(result.bootstrap.ok, true);
    assert.equal(result.command.ok, true);
    assert.equal(result.invoice.ok, true);
    assert.equal(result.forbidden.ok, false);
    assert.deepEqual(
      (await page.evaluate(() => window.calls)).map((call) => call.method),
      ["bootstrap", "command", "invoiceDocument"],
    );
    assert.equal(
      await page.locator("iframe").getAttribute("sandbox"),
      "allow-scripts",
    );
    await page.evaluate(() => window.mounted.destroy());
    assert.equal(await page.locator("iframe").count(), 0);
    const download = await Promise.all([
      page.waitForEvent('download'),
      page.evaluate(() => PosnicExtensionFrame.downloadDocument({format:'docx',filename:'GOGOX-delivery-2026-12-03.docx',base64:btoa('test document')})),
    ]);
    assert.equal(download[0].suggestedFilename(), 'GOGOX-delivery-2026-12-03.docx');
    for (const value of [
      {format:'docx',filename:'bad.xlsx'},
      {format:'exe',filename:'bad.exe'},
      {format:'docx',filename:'../bad.docx'},
    ]) {
      assert.equal(await page.evaluate(value => {
        try { PosnicExtensionFrame.downloadDocument({...value,base64:'dGVzdA=='}); return false; }
        catch { return true; }
      }, value), true);
    }
  } finally {
    await browser?.close();
    await new Promise((resolve) => server.close(resolve));
  }
});
