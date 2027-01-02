'use strict';

/*
 * Send a PDF to a printer, whatever the machine is.
 *
 * pdf-to-printer bundles SumatraPDF-3.4.6-32.exe and has no platform branch of
 * its own - it is a Windows library wearing a cross-platform name. Calling it
 * on macOS or Linux fails, because there is no .exe to run.
 *
 * hardware-manager.js already knew that and used CUPS off Windows. kot-manager
 * did not: it called printPdf directly, so on a Mac or a Linux till every
 * kitchen ticket that fell back to PDF printing failed - caught and reported,
 * so nothing crashed and nothing printed. The build targets those platforms
 * (build:mac, build:linux), so that was a real hole rather than a theoretical
 * one.
 *
 * The fix is one function rather than the same branch written twice. This
 * codebase has already paid for the alternative: a helper that existed as five
 * copies, where each fix only ever landed in whichever copy bit that week.
 *
 * SumatraPDF is signed along with everything else in the Windows build. It is
 * third-party software we redistribute, and Windows checks the signature of
 * what actually runs - an unsigned helper launched by a signed application
 * still trips SmartScreen on a locked-down till.
 */

const { execFile } = require('child_process');
const printTempFiles = require('./print-temp-files');

/*
 * Print `file` on `printer`, `copies` times.
 *
 * Rejects with a message a shopkeeper could act on. "ENOENT" tells somebody
 * standing at a counter nothing; "CUPS is not available on this computer" tells
 * them who to ask.
 */
async function printPdfFile(file, { printer, copies = 1 } = {}) {
  const count = Math.max(1, Number(copies) || 1);

  if (process.platform === 'win32') {
    /* Required lazily so a Mac or Linux build never loads a Windows-only
       library it will not use - and so a broken install of it cannot stop
       those platforms starting at all. */
    const { print: printPdf } = require('pdf-to-printer');
    const opts = { silent: true, copies: count, scale: 'fit' };
    if (printer) opts.printer = printer;
    const spooler = require('./windows-spooler');
    const documentName = require('path').basename(file);
    return spooler.submit({ printerName: printer, documentName, submit: async () => {
      await printPdf(file, opts);
      return { success: true };
    } });
  }

  const args = [];
  if (printer) args.push('-d', String(printer));
  args.push('-n', String(count), file);

  await new Promise((resolve, reject) => {
    execFile('lp', args, { timeout: 30000 }, (err) => {
      if (!err) return resolve();
      reject(
        err.code === 'ENOENT'
          ? new Error('CUPS printing is not available on this computer (the "lp" command is missing)')
          : err
      );
    });
  });
}

/* PDFs made by the invoice, quotation and report screens already have a page
   layout. Print those bytes with a printer chooser instead of turning them
   into a receipt or asking Electron to open a blocked browser popup. */
async function printPdfDocument(bytes, { parent, printerName = '', paperSize = 'a4', copies = 1, method, landscape = false, wideLabel = false, scaling = 'actual' } = {}) {
  const fs = require('fs');
  const path = require('path');
  const { randomUUID } = require('crypto');
  const { app, BrowserWindow } = require('electron');
  let file;
  try {
    if (!(bytes instanceof Uint8Array) || bytes.byteLength > 25 * 1024 * 1024) {
      throw new Error('Invalid PDF document');
    }
    const pdf = Buffer.from(bytes);
    if (pdf.subarray(0, 5).toString('ascii') !== '%PDF-') {
      throw new Error('Invalid PDF document');
    }
    if (method === 'save-pdf') {
      const { dialog } = require('electron');
      // Use the till's local date, so late-night downloads are not dated in UTC.
      // Include time for repeated exports on the same day. The native chooser
      // still confirms overwriting if the operator selects an existing file.
      const now = new Date();
      const pad = (value, length = 2) => String(value).padStart(length, '0');
      const stamp = `${pad(now.getDate())}-${pad(now.getMonth() + 1)}-${now.getFullYear()}_${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}-${pad(now.getMilliseconds(), 3)}`;
      const result = await dialog.showSaveDialog({ title: 'Save PDF', defaultPath: `Posnic-document-${stamp}.pdf`,
        filters: [{ name: 'PDF document', extensions: ['pdf'] }] });
      if (result.canceled || !result.filePath) return { cancelled: true };
      fs.writeFileSync(result.filePath, pdf);
      return { success: true, saved: true };
    }
    file = path.join(app.getPath('temp'), `posnic-document-${randomUUID()}.pdf`);
    fs.writeFileSync(file, pdf, { flag: 'wx', mode: 0o600 });
    if (process.platform === 'win32') {
      const { print } = require('pdf-to-printer');
      // Sumatra rotates a wide page into portrait before applying the print
      // orientation. Keep a roll label across the head, not down the feed.
      const orientation = landscape || wideLabel ? 'landscape' : 'portrait';
      await print(file, { printDialog: !printerName, printer: printerName === 'default' ? undefined : printerName || undefined,
        ...(paperSize !== 'document' ? { paperSize: paperSize === 'letter' ? 'letter' : paperSize.toUpperCase() } : {}), copies, scale: scaling === 'shrink' ? 'shrink' : 'noscale', orientation });
      // The native chooser can be cancelled; returning means it closed, not
      // that paper was confirmed. The frontend must not announce "printed".
      return { success: true };
    }
    return await new Promise((resolve) => {
      const win = new BrowserWindow({
        parent: parent || undefined, width: 900, height: 750, show: false,
        autoHideMenuBar: true,
        webPreferences: {
          nodeIntegration: false, contextIsolation: true, sandbox: true,
          webSecurity: true, plugins: true,
        },
      });
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      win.webContents.on('will-navigate', (event) => event.preventDefault());
      const finish = (result) => {
        resolve(result);
        if (!win.isDestroyed()) win.destroy();
      };
      win.once('closed', () => resolve({ cancelled: true }));
      win.loadFile(file).then(() => {
        if (win.isDestroyed()) return;
        win.show();
        win.webContents.print({ silent: !!printerName, deviceName: printerName === 'default' ? '' : printerName,
          ...(paperSize !== 'document' ? { pageSize: paperSize === 'letter' ? 'Letter' : paperSize.toUpperCase() } : {}), landscape, copies, printBackground: true }, (success, reason) => {
          finish(success ? { success: true } : /cancel/i.test(reason || '')
            ? { cancelled: true } : { success: false, error: reason || 'Printing failed' });
        });
      }).catch((err) => finish({ success: false, error: err.message }));
    });
  } catch (err) {
    return { success: false, error: err.message };
  } finally {
    if (file) {
      if (process.platform === 'win32') printTempFiles.retain(file);
      else try { fs.unlinkSync(file); } catch (_) { /* a driver may still hold it */ }
    }
  }
}

module.exports = { printPdfFile, printPdfDocument };
