const { ScaleReader } = require('./scale-parser');
const { normalizeScaleOptions } = require('./scale-options');
const { ScaleTcpPort } = require('./scale-tcp-port');
const { BrowserWindow, app } = require('electron');
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const { printPdfFile } = require('./print-pdf');
const { hardenPrintWindow } = require('./print-window-guard');
const { fitDocument, prepareDocument, fitLabelDocument } = require('./receipt-page-layout');
const spooler = require('./windows-spooler');
const printTempFiles = require('./print-temp-files');

/* How long the printer list may be remembered. Long enough that a receipt
   never pays the spooler for it, short enough that a printer plugged in
   during service turns up on its own. Measured at about two seconds per
   enumeration on a till with eight queues installed. */
const LIST_CACHE_MS = 15000;

// Loading the native binding at module scope can prevent the entire till from
// starting. Only serial devices need it. Node caches a successful require.
class SerialDriverUnavailable extends Error {}

function serialDriver() {
  try {
    const { SerialPort } = require('serialport');
    if (typeof SerialPort !== 'function') throw new Error('Invalid serialport export');
    return SerialPort;
  } catch (cause) {
    console.error('[Hardware] Serial driver load failed:', cause.message);
    throw new SerialDriverUnavailable('Serial port support is unavailable. Repair or reinstall Posnic to use serial devices.');
  }
}

class HardwareManager {
  constructor() {
    this.currentPort = null;
    this.lastData = '';
    this.lastWeight = 0;
    this.reconnectTimer = null;
    this.pollTimer = null;
    this.mockInterval = null;
    this.mainWindow = null;
    // Cash drawer
    this.cashDrawerPort = null;
    this.cashDrawerConfigPath = null;
    console.log('HardwareManager initialized');
  }

  setMainWindow(window) {
    this.mainWindow = window;
  }

  broadcastScale(data) {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('usb-data', data);
    }
  }

  broadcastLastWeight() {
    const fresh = this.isConnected() && Number.isFinite(this.lastWeight) && this.lastReadingAt && Date.now() - this.lastReadingAt <= (this.scaleOptions?.idleMs || 3000);
    this.broadcastScale({ weight: fresh ? this.lastWeight : null, stable: fresh && this.lastWeightStable === true,
      isValid: !!fresh, timestamp: this.lastReadingAt ? new Date(this.lastReadingAt).toISOString() : null,
      raw: this.lastData || '', error: fresh ? '' : 'No recent scale reading' });
  }

  async scanSerialPorts(enableSimulation = false) {
    try {
      const ports = await serialDriver().list();
      console.log(`Found ${ports.length} serial ports`);

      // If no real ports and simulation enabled, return mock ports
      if (ports.length === 0 && enableSimulation) {
        console.log('No real ports found, returning mock ports for simulation');
        return [
          {
            path: 'COM1',
            manufacturer: 'Mock Scale Manufacturer',
            serialNumber: 'MOCK001',
            pnpId: 'MOCK\\VID_1234&PID_5678',
            locationId: '1-1',
            productId: '5678',
            vendorId: '1234',
            isMock: true
          },
          {
            path: 'COM3',
            manufacturer: 'Mock USB Device',
            serialNumber: 'MOCK002',
            pnpId: 'MOCK\\VID_ABCD&PID_EF01',
            locationId: '2-1',
            productId: 'EF01',
            vendorId: 'ABCD',
            isMock: true
          }
        ];
      }

      return ports.map(port => ({
        path: port.path,
        manufacturer: port.manufacturer,
        serialNumber: port.serialNumber,
        pnpId: port.pnpId,
        locationId: port.locationId,
        productId: port.productId,
        vendorId: port.vendorId,
        isMock: false
      }));
    } catch (error) {
      console.error('Failed to scan serial ports:', error);
      return [];
    }
  }

  /*
   * Retry a dropped scale, backing off so a scale that is simply switched off
   * does not spin the port open every second all day. Caps at half a minute,
   * which is well inside the time it takes someone to plug a cable back in.
   */
  scheduleReconnect(portPath) {
    if (this.reconnectTimer) return;
    this.reconnectAttempt = (this.reconnectAttempt || 0) + 1;
    const delay = Math.min(30000, 1000 * Math.pow(2, this.reconnectAttempt - 1));

    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;
      if (this.deliberateDisconnect) return;
      if (this.currentPort && this.currentPort.isOpen) return;

      const result = await this.connectPort(portPath, this.scaleOptions || {}).catch((err) => ({
        success: false, error: err.message,
      }));
      if (result && result.success) {
        console.log('[Scale] reconnected to', portPath);
        if (this.mainWindow && !this.mainWindow.isDestroyed()) {
          this.mainWindow.webContents.send('port-error', '');
        }
      } else if (result?.retryable !== false) {
        this.scheduleReconnect(portPath);
      }
    }, delay);
    // The retry must never be the reason an idle app stays awake.
    if (this.reconnectTimer.unref) this.reconnectTimer.unref();
  }

  /*
   * Reopen the scale the shop last chose, at startup.
   *
   * Hardware Manager has always saved the port "for auto-reconnect on next
   * startup" - but nothing ever read it back, so every restart of the app left
   * the till with no scale until someone reconnected it by hand.
   */
  async autoConnectSaved(saved) {
    if (!saved || !saved.port) return { success: false, error: 'no saved scale' };
    console.log('[Scale] reopening saved port', saved.port);
    const result = await this.connectPort(saved.port, { ...(saved.options || {}), isMock: saved.isMock === true }).catch((err) => ({
      success: false, error: err.message,
    }));
    if (!result || !result.success) {
      // Not an error worth a dialog: the scale may simply not be plugged in
      // yet. Keep retrying quietly, and the till works without it meanwhile.
      console.warn('[Scale] saved port not available:', result && result.error);
      if (result?.retryable !== false) this.scheduleReconnect(saved.port);
    }
    return result;
  }

  async connectPort(portPath, input = false) {
    let options;
    try { options = normalizeScaleOptions(input); } catch (error) { return { success: false, error: error.message }; }
    if (typeof portPath !== 'string' || !portPath.trim()) return { success: false, error: 'Choose a serial port' };
    const requestId = this._connectRequestId = (this._connectRequestId || 0) + 1;
    await this.disconnectPort(true);
    if (requestId !== this._connectRequestId) return { success: false, error: 'Connection cancelled' };
    this.deliberateDisconnect = false;
    this.scaleOptions = options;
    const generation = this._scaleGeneration;
    if (options.isMock) {
      this.currentPort = { path: portPath, isOpen: true, isMock: true };
      this.mockInterval = setInterval(() => {
        this.lastWeight = 0.375; this.lastWeightStable = true; this.lastReadingAt = Date.now();
        this.broadcastScale({ raw: 'SIMULATION 0.375 kg', weight: 0.375, stable: true, timestamp: new Date().toISOString(), isValid: true, isMock: true });
      }, 1000);
      return { success: true, options };
    }
    try {
      const port = options.transport === 'tcp' ? new ScaleTcpPort(options) : new (serialDriver())({ path: portPath, baudRate: options.baudRate, dataBits: options.dataBits,
        stopBits: options.stopBits, parity: options.parity, rtscts: options.rtscts, lock: true, autoOpen: false });
      this.currentPort = port;
      const reader = new ScaleReader(options); this.scaleReader = reader;
      const invalidate = (error, raw = '') => {
        if (this.currentPort !== port) return;
        this.lastWeight = null; this.lastWeightStable = false;
        this.broadcastScale({ weight: null, stable: false, isValid: false, raw, error, timestamp: new Date().toISOString() });
      };
      reader.on('weight', ({ kg, stable, raw, how }) => {
        if (this.currentPort !== port) return;
        this.lastWeight = kg; this.lastWeightStable = stable; this.lastData = raw; this.lastReadingAt = Date.now();
        this.broadcastScale({ raw, weight: kg, stable, parsedBy: how, timestamp: new Date().toISOString(), isValid: true });
      });
      reader.on('invalid', ({ reason, raw }) => invalidate(reason, raw));
      port.on('data', chunk => {
        if (this.currentPort !== port) return;
        const raw = chunk.toString('latin1').slice(0, 256);
        for (const win of BrowserWindow.getAllWindows()) {
          if (!win.isDestroyed()) win.webContents.send('scale-raw', raw);
        }
        reader.push(chunk);
      });
      port.on('error', error => invalidate(error.message));
      port.on('close', () => {
        reader.stopIdleWatch();
        if (this.currentPort !== port) return;
        if (this.pollTimer) { clearInterval(this.pollTimer); this.pollTimer = null; }
        invalidate('Scale disconnected. Reconnecting automatically.');
        if (!this.deliberateDisconnect) this.scheduleReconnect(portPath);
      });
      await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => { if (options.transport === 'tcp') port.close(); reject(new Error('Opening the scale connection timed out')); }, 5000);
        port.open(error => {
          clearTimeout(timeout);
          if (generation !== this._scaleGeneration && port.isOpen) port.close();
          error ? reject(error) : resolve();
        });
      });
      if (generation !== this._scaleGeneration) {
        if (port.isOpen) port.close();
        return { success: false, error: 'Connection cancelled' };
      }
      reader.startIdleWatch();
      if (options.pollHex) {
        const command = Buffer.from(options.pollHex, 'hex');
        const request = () => { if (port.isOpen) port.write(command, error => { if (error) invalidate(error.message); }); };
        request(); this.pollTimer = setInterval(request, options.pollIntervalMs);
      }
      this.reconnectAttempt = 0;
      return { success: true, options };
    } catch (error) {
      if (generation === this._scaleGeneration) {
        await this.disconnectPort();
        this.deliberateDisconnect = false;
      }
      // Reconnecting a cable cannot repair a missing native dependency.
      if (error instanceof SerialDriverUnavailable) {
        return { success: false, error: error.message, retryable: false };
      }
      return { success: false, error: error.message };
    }
  }

  async disconnectPort(internal = false) {
    if (!internal) this._connectRequestId = (this._connectRequestId || 0) + 1;
    this._scaleGeneration = (this._scaleGeneration || 0) + 1;
    this.deliberateDisconnect = true;
    for (const key of ['reconnectTimer', 'mockInterval', 'pollTimer']) {
      if (this[key]) { clearTimeout(this[key]); clearInterval(this[key]); this[key] = null; }
    }
    if (this.scaleReader) { this.scaleReader.stopIdleWatch(); this.scaleReader.reset(); }
    const port = this.currentPort; this.currentPort = null;
    this.lastData = ''; this.lastWeight = null; this.lastWeightStable = false; this.lastReadingAt = 0;
    if (port && (port.isOpen || port instanceof ScaleTcpPort) && !port.isMock) {
      await new Promise(resolve => { try { port.close(() => resolve()); } catch (_) { resolve(); } });
    }
    this.broadcastScale({ weight: null, stable: false, isValid: false, error: 'Scale disconnected' });
    return { success: true };
  }

  isConnected() {
    return this.currentPort !== null && this.currentPort.isOpen;
  }

  getConnectionStatus() {
    if (this.isConnected() && this.currentPort) {
      return { 
        connected: true, 
        port: this.currentPort.path, options: this.scaleOptions
      };
    }
    return { connected: false };
  }

  /*
   * THE PRINTER LIST, WHICH IS NOT FREE.
   *
   * getPrintersAsync goes to the Windows spooler and asks every installed
   * queue about itself. Measured on a machine with eight printers installed -
   * two thermal, a fax, an XPS writer, a PDF writer, a label printer - it
   * takes about two seconds, and it was being paid on the way to the paper: a
   * receipt with no chosen printer asks for the default, the default comes
   * from this list, and nothing cached it.
   *
   * Fifteen seconds of memory takes that off every print without making the
   * list stale to a person. Anyone CHOOSING a printer asks for a fresh one,
   * because somebody who has just plugged a printer in is standing there
   * waiting for it to appear.
   */
  async listPrinters({ fresh = false } = {}) {
    const now = Date.now();
    if (!fresh && this._printerCache && now - this._printerCache.at < LIST_CACHE_MS) {
      return this._printerCache.list;
    }
    const list = await this._listPrintersUncached();
    this._printerCache = { at: now, list };
    return list;
  }

  async _listPrintersUncached() {
    try {
      const { webContents } = require('electron');
      
      if (!this.mainWindow || this.mainWindow.isDestroyed()) {
        const allWindows = BrowserWindow.getAllWindows();
        if (allWindows.length > 0) {
          this.mainWindow = allWindows[0];
        } else {
          console.warn('No window available for printer listing');
          return [];
        }
      }
      
      let printers;
      if (typeof this.mainWindow.webContents.getPrintersAsync === 'function') {
        printers = await this.mainWindow.webContents.getPrintersAsync();
      } else {
        printers = this.mainWindow.webContents.getPrinters();
      }
      console.log(`Found ${printers.length} printers`);
      
      const result = printers.map((printer) => ({
        name: printer.name,
        displayName: printer.displayName || printer.name,
        description: printer.description || '',
        driver: printer.options?.['printer-make-and-model'] || printer.options?.driverName || '',
        port: printer.options?.portName || '',
        status: printer.status || 0,
        isDefault: printer.isDefault || false,
        options: {
          name: printer.name,
          description: printer.description,
          status: printer.status,
          isDefault: printer.isDefault
        }
      }));
      
      return result;
    } catch (error) {
      console.error('Failed to list printers:', error);
      return [];
    }
  }

  async _resolvePrinterName(printerName) {
    if (!printerName) return '';

    const requested = String(printerName).trim();
    if (!requested) return '';
    /*
     * POS-80C used to be discarded here and replaced by the Windows default.
     * It is the factory name on most generic 80mm units, so a shop whose
     * printer is genuinely called that could not address it by name: the job
     * went somewhere else and a console warning was the only trace. The same
     * rewrite was found and removed from the kitchen path, and
     * tests/printer-targets.test.js has pinned it gone there ever since. It
     * was left here, on the path that prints A4 receipts, reports and the
     * drawer kick.
     */

    const printers = await this.listPrinters();
    const normalized = requested.toLowerCase();
    const exact = printers.find(p => String(p.name || '').toLowerCase() === normalized);
    const aliases = printers.filter(p => String(p.displayName || '').toLowerCase() === normalized);
    if (!exact && aliases.length > 1) throw new Error('Several printers share that display name. Choose the exact queue.');
    const match = exact || aliases[0];

    if (!match) {
      const available = printers.map(p => p.displayName || p.name).filter(Boolean).join(', ');
      throw new Error(`Printer not found: ${requested}${available ? `. Available printers: ${available}` : ''}`);
    }

    return match.name;
  }

  async _waitForPrintPage(webContents) {
    await webContents.executeJavaScript(`
      new Promise((resolve, reject) => {
        if (document.readyState === 'complete') return resolve();
        const timeout = setTimeout(() => reject(new Error('Receipt loading timed out.')), 10000);
        window.addEventListener('load', () => {
          clearTimeout(timeout);
          resolve();
        }, { once: true });
      })
    `);
    // Hidden windows can suspend animation frames indefinitely. Asset decoding
    // and layout measurement below provide readiness without waiting for one.
  }

  async _sendPrintJob(printWindow, printOpts) {
    const submit = () => new Promise((resolve) => {
      // Allow time for large batches and the PDF driver's filename dialog.
      // A timeout is ambiguous: never submit a duplicate automatically.
      const timeoutMs = /^Microsoft Print to PDF$/i.test(String(printOpts.deviceName || '')) ? 120000 : 60000;
      const timer = setTimeout(() => resolve({ success: false, retryable: false,
        error: 'The printer has not confirmed this job yet. Check the Windows print queue before printing again.' }), timeoutMs);
      printWindow.webContents.print(printOpts, (success, errorType) => {
        clearTimeout(timer);
        resolve({ success, error: errorType || '' });
      });
    });
    // A native dialog may redirect the job. Never reconcile it against the
    // original queue or retry it as a silent receipt.
    if (process.platform !== 'win32' || printOpts.silent === false) return submit();
    const printerName = printOpts.deviceName || (await this.getDefaultPrinter())?.name;
    printOpts = { ...printOpts, deviceName: printerName };
    const documentName = 'Posnic-' + require('crypto').randomUUID();
    await printWindow.webContents.executeJavaScript(`document.title = ${JSON.stringify(documentName)}`);
    return spooler.submit({ printerName, documentName, submit, observe: true });
  }

  async _printViaPdfFallback(printWindow, deviceName, options = {}) {
    const tmpPdf = path.join(
      app.getPath('temp'),
      `posnic-print-${Date.now()}-${Math.random().toString(16).slice(2)}.pdf`
    );

    try {
      const pdfBuffer = await printWindow.webContents.printToPDF({
        printBackground: true,
        marginsType: 1
      });
      fs.writeFileSync(tmpPdf, pdfBuffer);

      const result = await this._printPdfFile(tmpPdf, {
        printer: deviceName,
        copies: parseInt(options.copies, 10) || 1,
      });
      if (!result || result.success) console.log('PDF print submission confirmed');
      return result || { success: true };
    } catch (error) {
      console.error('PDF print fallback failed:', error.message);
      return { success: false, error: error.message || 'PDF print fallback failed' };
    } finally {
      printTempFiles.retain(tmpPdf);
    }
  }

  /*
   * Decide where the print window will load the document from.
   *
   * Preferred: the local API, at http://127.0.0.1:<port>/print/<token>. The
   * page is then same-origin with print.css and the shop's logo, so nothing is
   * cross-origin and the window runs with web security on.
   *
   * Fallback: the document inline as a data: URL, which is what this always did.
   * That origin is opaque and cannot fetch the stylesheet, so the window needs
   * web security off. It is used only when the API is not there to serve from -
   * during startup, or in a build where the store did not ship.
   *
   * Chosen before the window is created, because webPreferences cannot be
   * changed afterwards.
   */
  _resolvePrintRoute(htmlContent) {
    const inline = {
      url: `data:text/html;charset=utf-8,${encodeURIComponent(htmlContent)}`,
      secure: false,
      how: 'inline data: URL',
    };

    const port = Number(process.env.PORT);
    if (!port) return inline;

    try {
      /* Packaged, this sits in resources/ beside the API that serves it -
         both sides need the same instance, so it cannot live in the asar.
         See tests/credential-store-packaging.test.js for the same pattern. */
      const store = require(
        app.isPackaged
          ? require('path').join(process.resourcesPath, 'print-document-store')
          : './print-document-store'
      );
      const token = store.put(htmlContent);
      return {
        url: `http://127.0.0.1:${port}/print/${token}`,
        secure: true,
        how: 'local print route',
      };
    } catch (e) {
      console.warn('[Print] falling back to the inline document:', e.message);
      return inline;
    }
  }

  async printHTML(htmlContent, options = {}) {
    let printWindow;
    const receiptAttempts = [];
    let receiptPrinter = options.printerName;
    let capturedOnly = false;
    const diagnostics = this.diagnostic?.();
    const trace = diagnostics?.active ? require('crypto').randomUUID() : undefined;
    const started = Date.now();
    diagnostics?.record('print.request', { trace, format: options.pageSize, printer: options.printerName, copies: options.copies, bytes: Buffer.byteLength(String(htmlContent || '')) });
    try {
      if (options.exactPageSize && !options.printerName && options.outputMethod !== 'save-pdf') throw new Error('Choose a printer in Print settings.');
      const output = options.receiptOutput === undefined ? null :
        require('./receipt-media').validateOutput(options.receiptOutput, options.outputMethod);
      if (output && options.thermalRaster) throw Error('Driver options cannot be applied to direct printing.');
      const media = options.receiptLayout === undefined ? null :
        require('./receipt-media').validate(options.receiptLayout, options.outputMethod);
      if (media && options.thermalRaster) throw new Error('Custom receipt layout requires driver output.');
      // Designed rolls use the same raw queue as Hardware Manager's test.
      // A text-only thermal driver may accept HTML/GDI and still feed blank paper.
      // Render the complete design before submitting; never fall back after RAW acceptance.
      if (options.thermalRaster === true && ['58mm', '80mm', '112mm'].includes(options.pageSize)) {
        const deviceName = await this._resolvePrinterName(options.printerName) || (await this.getDefaultPrinter())?.name;
        if (!deviceName) throw new Error('No default printer is available. Choose a sales receipt printer in Printer Settings.');
        receiptPrinter = deviceName;
        const paper = options.pageSize.replace('mm', '');
        const fast = require('./receipt-fast');
        const prepared = options.fastReceiptDesign !== undefined
          ? fast.renderFastDesign(options.fastReceiptDesign, paper, options)
          : options.fastReceiptLines && fast.renderFastReceipt(options.fastReceiptLines, paper, options.fastReceiptBoldRows);
        const bytes = prepared || await require('./escpos-unicode').renderDesignedReceipt(htmlContent, paper, undefined, { cut: options.cut !== false, rollDots: options.rollDots });
        diagnostics?.record('print.rendered', { trace, bytes: bytes.length, durationMs: Date.now() - started });
        if (diagnostics?.holdPrint()) {
          capturedOnly = true;
          diagnostics.setPreview?.(htmlContent);
          diagnostics.record('print.result', { trace, diagnosticOnly: true, submitted: false, stage: 'captured' });
          return { success: false, diagnosticOnly: true, error: 'Receipt captured for diagnostics. Nothing was sent to the printer.' };
        }
        const copies = Math.max(1, Math.min(20, parseInt(options.copies, 10) || 1));
        const requestId = require('crypto').randomUUID();
        for (let copy = 0; copy < copies; copy++) {
          const result = await this.sendRawToPrinter(deviceName, bytes, 'Posnic Receipt', { jobId: requestId + '-' + copy });
          diagnostics?.record('print.result', { trace, jobId: requestId + '-' + copy, success: result.success, status: result.status, submitted: result.submitted, retryable: result.retryable, message: result.error });
          receiptAttempts.push({ name: deviceName, status: result.success ? 'success' : 'failed', reason: result.error, jobId: result.jobId, bytes: bytes.length });
          if (!result.success) return result;
        }
        return { success: true };
      }
      // Paper size dimensions in microns (1mm = 1000 microns)
      // Window width in pixels at 96dpi: px = mm / 25.4 * 96
      const paperSizes = {
        '50mm':  { width: 50000,  height: 1000000, windowWidth: 189 },
        '58mm':  { width: 58000,  height: 1000000, windowWidth: 220 },
        '80mm':  { width: 80000,  height: 1000000, windowWidth: 302 },
        '112mm': { width: 112000, height: 1000000, windowWidth: 423 },
        '100mm': { width: 100000, height: 1000000, windowWidth: 378 },
        'a4':    { width: 210000, height: 297000,  windowWidth: 794 },
        'a5':    { width: 148000, height: 210000,  windowWidth: 559 },
        'letter':{ width: 215900, height: 279400,  windowWidth: 816 }
      };

      // Get pageSize from options or default to 80mm (3inch)
      const customSize = options.pageSize && typeof options.pageSize === 'object';
      if (customSize && (!Number.isInteger(options.pageSize.width) || !Number.isInteger(options.pageSize.height) ||
          options.pageSize.width < 15000 || options.pageSize.width > 300000 || options.pageSize.height < 15000 || options.pageSize.height > 1000000)) {
        throw new Error('Invalid custom print dimensions.');
      }
      const sizeKey = customSize ? 'custom' : (options.pageSize || '80mm').toLowerCase();
      if (!customSize && !paperSizes[sizeKey] && !media && options.salesReceipt) {
        throw new Error('Choose a supported receipt layout or custom paper.');
      }
      const pageSize = customSize ? { width: options.pageSize.width, height: options.pageSize.height,
        windowWidth: Math.ceil(options.pageSize.width / 25400 * 96) } : { ...(paperSizes[sizeKey] || paperSizes['80mm']) };

      /*
       * Where the document is going to be loaded from, decided before the
       * window exists - because webSecurity cannot be changed afterwards.
       *
       * The invoice markup links print.css and the shop's logo from the local
       * API. Loaded as a data: URL the page has an opaque origin, which may not
       * fetch either, so that path needs web security off; served from the API
       * the page is same-origin with both, and needs no exception at all.
       *
       * The second is the real fix and is preferred. The first stays as a
       * fallback, because a shop that cannot print cannot trade, and "the
       * printing path is more secure now" is no comfort at a till with a queue.
       */
      const route = this._resolvePrintRoute(htmlContent);

      printWindow = new BrowserWindow({
        show: false,
        width: media ? Math.ceil((media.landscape ? media.height : media.printable) * 96 / 25.4) : pageSize.windowWidth,
        height: 600,
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
          /* True whenever the document is served from the local origin. Only
             the data: fallback needs the exception. */
          webSecurity: route.secure
        }
      });

      hardenPrintWindow(printWindow);

      const deviceName = options.outputMethod === 'save-pdf' ? '' : await this._resolvePrinterName(options.printerName);
      receiptPrinter = deviceName;

      const expectedReceipt = /data-receipt-design\s*=/.test(htmlContent);
      const prepare = async () => {
        await this._waitForPrintPage(printWindow.webContents);
        await printWindow.webContents.executeJavaScript(
          `(${prepareDocument.toString()})(document, ${expectedReceipt})`
        );
      };
      try {
        await printWindow.loadURL(route.url);
        await prepare();
        diagnostics?.record('print.document', { trace, stage: 'loaded', status: 'ready' });
      } catch (loadError) {
        /* The local route was reachable a moment ago and is not now. Rather
           than fail the job, fall back to the document itself - the window was
           created with web security matching the route we chose, so this only
           costs the stylesheet, not the print. */
        if (route.secure) {
          console.warn('[Print] local print route failed, using the inline document:', loadError.message);
          await printWindow.loadURL(
            `data:text/html;charset=utf-8,${encodeURIComponent(htmlContent)}`
          );
          await prepare();
          diagnostics?.record('print.document', { trace, stage: 'inline-recovery', status: 'ready' });
        } else {
          throw loadError;
        }
      }
      if (output) {
        const { applyOutput } = require('./receipt-media');
        await printWindow.webContents.executeJavaScript(
          `(${applyOutput.toString()})(document, ${JSON.stringify(output)})`
        );
      }
      // Designed thermal receipts end at their content instead of feeding a
      // metre of paper (the fallback page size used by older HTML templates).
      const roll = options.fitReceipt === true && ['58mm', '80mm', '100mm', '112mm'].includes(sizeKey);
      if (media) {
        const { fitReceiptMedia } = require('./receipt-media');
        const fitted = await printWindow.webContents.executeJavaScript(
          `(${fitReceiptMedia.toString()})(document, ${JSON.stringify(media)})`
        );
        Object.assign(pageSize, fitted);
      } else if (roll) {
        const fitted = await printWindow.webContents.executeJavaScript(
          `(${fitDocument.toString()})(document, { roll: ${JSON.stringify(sizeKey.slice(0, -2))}, rollDots: ${options.rollDots === 512 ? 512 : 'null'} })`
        );
        if (fitted) Object.assign(pageSize, fitted);
      }

      if (!roll && options.fitLabelWidth === true) {
        await printWindow.webContents.executeJavaScript(
          `(${fitLabelDocument.toString()})(document, ${pageSize.width})`
        );
      }
      const printOpts = {
        silent: options.silent !== false,
        printBackground: true,
        scaleFactor: 100,
        margins: { marginType: 'none' },
        pageSize: { width: pageSize.width, height: pageSize.height },
        ...(customSize ? { landscape: options.landscape === true } : {}),
        copies: Math.max(1, parseInt(options.copies, 10) || 1)
      };

      if (output) {
        printOpts.printBackground = output.background;
        if (output.colour !== 'default') printOpts.color = output.colour === 'colour';
        if (output.ask) printOpts.silent = false;
      }
      if (media?.source === 'system') {
        delete printOpts.pageSize;
        printOpts.usePrinterDefaultPageSize = true;
        delete printOpts.margins;
      }
      if (deviceName) {
        printOpts.deviceName = deviceName;
      }

      if (diagnostics?.holdPrint()) {
        capturedOnly = true;
        diagnostics.setPreview?.(htmlContent);
        diagnostics.record('print.result', { trace, diagnosticOnly: true, submitted: false, stage: 'captured' });
        return { success: false, diagnosticOnly: true, error: 'Receipt captured for diagnostics. Nothing was sent to the printer.' };
      }
      // The Windows PDF driver can acknowledge a job while its filename dialog
      // is still open. Spooler reconciliation then closes this source window
      // before the file is rendered. Save the rendered PDF directly instead.
      const outputPrinter = deviceName || (!options.outputMethod && (await this.getDefaultPrinter())?.name);
      let outputMethod = options.outputMethod ||
        (/^Microsoft Print to PDF$/i.test(String(outputPrinter || '')) ? 'save-pdf' : undefined);
      // The Windows PDF helper uses the queue form at actual size. A
      // shorter form cuts off the bottom. Route the original HTML with
      // measured dimensions before any submission, never retry a PDF.
      // A rotated label or additional feed can exceed the queue's short default form.
      const posRollLabel = options.productLabel === true && customSize && pageSize.width <= 72000 &&
        /^POS-80C(?:$|\s)/i.test(deviceName);
      if (outputMethod === 'pdf' && (roll || posRollLabel) && process.platform === 'win32' &&
          (!media || media.source === 'roll') && deviceName) {
        const form = await spooler.describeQueue(deviceName).catch(() => null);
        if (require('./receipt-media').shortRollForm(form, pageSize)) {
          console.info('[Print] PDF form too short. Using the measured Windows receipt page.');
          diagnostics?.record('print.route', { trace, format: sizeKey, method:'driver', reason:'short-pdf-form' });
          outputMethod = 'driver';
        }
      }
      if (['pdf', 'save-pdf'].includes(outputMethod)) {
        const pdf = await printWindow.webContents.printToPDF({
          // print() uses microns; printToPDF() uses inches.
          pageSize: { width: pageSize.width / 25400, height: pageSize.height / 25400 },
          landscape: options.landscape === true, preferCSSPageSize: false,
          printBackground: output?.background !== false, margins: { top: 0, bottom: 0, left: 0, right: 0 }
        });
        const pdfResult = await require('./print-pdf').printPdfDocument(pdf, {
          printerName: deviceName, copies: printOpts.copies, method: outputMethod,
          paperSize: 'document', landscape: options.landscape === true,
          ...(options.productLabel === true && customSize ? {
            wideLabel: pageSize.width > pageSize.height,
            scaling: options.fitLabelWidth === true ? 'shrink' : 'actual'
          } : {})
        });
        if (!pdfResult.cancelled) receiptAttempts.push({ name: deviceName, status: pdfResult.success ? 'success' : 'failed', reason: pdfResult.error });
        else capturedOnly = true;
        return pdfResult;
      }
      // Shelf sheets retain their physical layout through PDF at actual size.
      // This is the primary A4 path, never a retry after an ambiguous submission.
      if (options.exactPageSize && !options.outputMethod && pageSize.width === 210000 && pageSize.height === 297000) {
        const pdf = await printWindow.webContents.printToPDF({
          pageSize: 'A4', preferCSSPageSize: true, printBackground: true,
          margins: { top: 0, bottom: 0, left: 0, right: 0 }
        });
        return await require('./print-pdf').printPdfDocument(pdf, {
          printerName: deviceName, paperSize: 'a4', copies: printOpts.copies
        });
      }
      diagnostics?.record('print.submit', { trace, printer: deviceName, format: sizeKey });
      const submittedAt = Date.now();
      if (output?.ask) {
        printWindow.setTitle('Receipt · choose a printer');
        printWindow.show();
      }
      let result = await this._sendPrintJob(printWindow, printOpts);
      if (output?.ask && !result.success && /cancel/i.test(result.error || '')) {
        capturedOnly = true;
        return {success:false, cancelled:true, error:'Printing cancelled.'};
      }
      diagnostics?.record('print.result', { trace, durationMs: Date.now() - submittedAt, success: result.success, message: result.error, retryable: result.retryable, submitted: result.submitted });

      if (!result.success && !options.salesReceipt && !media && result.retryable !== false && !options.exactPageSize) {
        console.warn('Print failed with receipt page size, retrying with printer defaults:', result.error || 'unknown');
        const fallbackOpts = {
          silent: printOpts.silent,
          printBackground: true,
          margins: { marginType: 'none' },
          copies: printOpts.copies
        };
        if (deviceName) fallbackOpts.deviceName = deviceName;
        result = await this._sendPrintJob(printWindow, fallbackOpts);
      }

      if (!result.success && !options.salesReceipt && !media && result.retryable !== false && !options.exactPageSize) {
        console.warn('Electron print failed, retrying through PDF fallback:', result.error || 'unknown');
        result = await this._printViaPdfFallback(printWindow, deviceName, options);
      }


      receiptAttempts.push({ name: deviceName, status: result.success ? 'success' : 'failed', reason: result.error, jobId: result.jobId });
      if (result.success) {
        console.log('Print job sent successfully');
        return { success: true };
      }

      if (result.state === 'unknown' && result.submitted) {
        return { ...result, error: 'Receipt sent to Windows. Check the paper before printing another copy.' };
      }
      console.error('Print failed:', result.error || 'Print job failed');
      return { success: false, error: result.error || 'Print job failed' };
    } catch (error) {
      diagnostics?.record('print.result', { trace, success: false, message: error.message, code: error.code, durationMs: Date.now() - started });
      receiptAttempts.push({ name: receiptPrinter, status: 'failed', reason: error.message });
      console.error('Failed to print:', error);
      return { success: false, error: error.message };
    } finally {
      if (options.receiptLog && !capturedOnly) {
        try {
          require('./receipt-log').record({
            saleId: options.receiptLog.saleId, total: options.receiptLog.total,
            title: options.receiptLog.title, source: 'Till', ms: Date.now() - started,
            printers: receiptAttempts.length ? receiptAttempts : [{ name: receiptPrinter, status: 'failed', reason: 'Receipt was not submitted' }],
          });
        } catch (_) { /* A log failure must never change the printing outcome. */ }
      }
      if (printWindow && !printWindow.isDestroyed()) printWindow.destroy();
    }
  }

  async getDefaultPrinter() {
    try {
      const printers = await this.listPrinters();
      // Electron can omit isDefault on Windows. Enumeration order is not a
      // default: its first entry may be an offline or kitchen printer.
      if (process.platform === 'win32') {
        const name = await spooler.defaultPrinterName();
        return name ? printers.find(p => p.name === name) || { name, displayName: name, isDefault: true } : null;
      }
      const defaultPrinter = printers.find(p => p.isDefault);
      if (defaultPrinter) {
        console.log('Default printer:', defaultPrinter.name);
        return defaultPrinter;
      }
      console.warn('No default printer found');
      return null;
    } catch (error) {
      console.error('Failed to get default printer:', error);
      return null;
    }
  }

  // ─────────────────────────────────────────────
  // CASH DRAWER
  // ─────────────────────────────────────────────

  _getConfigPath() {
    if (!this.cashDrawerConfigPath) {
      const base = app.getPath('userData');
      this.cashDrawerConfigPath = path.join(base, 'cash-drawer-config.json');
    }
    return this.cashDrawerConfigPath;
  }

  loadCashDrawerConfig() {
    try {
      const cfgPath = this._getConfigPath();
      if (fs.existsSync(cfgPath)) {
        return JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      }
    } catch (e) {
      console.warn('[CashDrawer] Could not load config:', e.message);
    }
    return {
      method: 'serial',     // 'serial' | 'printer'
      port: '',
      baudRate: 9600,
      pin: 0,               // 0 = pin2, 1 = pin5
      printerName: '',
      autoOpenOnSale: false
    };
  }

  saveCashDrawerConfig(config) {
    try {
      fs.writeFileSync(this._getConfigPath(), JSON.stringify(config, null, 2));
      return { success: true };
    } catch (e) {
      console.error('[CashDrawer] Could not save config:', e.message);
      return { success: false, error: e.message };
    }
  }

  async connectCashDrawer(portPath, baudRate = 9600) {
    // Close previous port if open
    if (this.cashDrawerPort && this.cashDrawerPort.isOpen) {
      try { this.cashDrawerPort.close(); } catch (_) {}
      await new Promise(r => setTimeout(r, 400));
    }
    try {
      this.cashDrawerPort = new (serialDriver())({ path: portPath, baudRate: Number(baudRate), lock: true });
      await new Promise((resolve, reject) => {
        this.cashDrawerPort.on('open', resolve);
        this.cashDrawerPort.on('error', reject);
        setTimeout(resolve, 2000); // fallback
      });
      console.log(`[CashDrawer] Connected to ${portPath} @ ${baudRate}`);
      return { success: true, port: portPath };
    } catch (err) {
      console.error('[CashDrawer] Connect failed:', err.message);
      return { success: false, error: err.message };
    }
  }

  async disconnectCashDrawer() {
    if (this.cashDrawerPort && this.cashDrawerPort.isOpen) {
      try {
        this.cashDrawerPort.close();
        this.cashDrawerPort = null;
        console.log('[CashDrawer] Disconnected');
        return { success: true };
      } catch (err) {
        return { success: false, error: err.message };
      }
    }
    this.cashDrawerPort = null;
    return { success: true };
  }

  getCashDrawerStatus() {
    const connected = !!(this.cashDrawerPort && this.cashDrawerPort.isOpen);
    return { connected, port: connected ? this.cashDrawerPort.path : null };
  }

  // Build ESC/POS open-drawer byte sequence
  // ESC p m t1 t2  (m=pin, t1=on-time×2ms, t2=off-time×2ms)
  _drawerCommand(pin = 0) {
    return Buffer.from([0x1b, 0x70, pin & 0x01, 0x19, 0xfa]);
  }

  async openCashDrawer(pin = 0) {
    if (!this.cashDrawerPort || !this.cashDrawerPort.isOpen) {
      return { success: false, error: 'Cash drawer not connected. Please connect first.' };
    }
    return new Promise((resolve) => {
      const cmd = this._drawerCommand(pin);
      this.cashDrawerPort.write(cmd, (err) => {
        if (err) {
          console.error('[CashDrawer] Write error:', err.message);
          resolve({ success: false, error: err.message });
        } else {
          this.cashDrawerPort.drain(() => {
            console.log(`[CashDrawer] Opened (pin ${pin === 0 ? 2 : 5})`);
            resolve({ success: true });
          });
        }
      });
    });
  }

  /*
   * Send bytes to a printer untouched.
   *
   * The same winspool RAW path the cash drawer already proved, lifted out so
   * receipts can use it too. RAW means the spooler hands the bytes to the
   * device without a driver rendering anything, which is the only way ESC/POS
   * reaches the printer intact.
   *
   * Works for USB, network and local queues without needing the printer
   * shared, which the alternatives all require.
   */
  async sendRawToPrinter(printerName, buffer, docName = 'Posnic Receipt', options = {}) {
    const diagnostics = this.diagnostic?.();
    diagnostics?.record('raw.request', { printer: printerName, bytes: buffer?.length, jobId: options.jobId });
    if (!printerName) return { success: false, error: 'No printer chosen' };
    if (!buffer || !buffer.length) return { success: false, error: 'Nothing to print' };

    /*
     * Windows spools RAW through winspool; everything else goes through CUPS.
     *
     * This method was PowerShell and nothing else, so on macOS and Linux every
     * receipt failed with a message about a command the machine does not have.
     * `lp -o raw` is the same idea in CUPS terms: hand the bytes to the device
     * with no driver rendering anything, which is the only way ESC/POS arrives
     * intact. CUPS is installed by default on macOS and on any Linux desktop
     * that can already see a printer.
     */
    if (process.platform !== 'win32') {
      return this._sendRawViaCups(printerName, buffer, docName);
    }

    try {
      const result = await this.getWindowsPrintQueue().enqueue({ printer: printerName, bytes: buffer,
        jobId: options.jobId, binding: options.binding });
      diagnostics?.record('raw.result', { jobId: options.jobId, printer: printerName, success: result.success, status: result.status, submitted: result.submitted, retryable: result.retryable, message: result.error });
      return result;
    } catch (error) {
      return { success: false, status: 'Failed', error: error.message };
    }
  }

  getWindowsPrintQueue() {
    if (process.platform !== 'win32') return null;
    if (!this.windowsPrintQueue) {
      const { WindowsPrintQueue } = require('./windows-print-queue');
      this.windowsPrintQueue = new WindowsPrintQueue({
        dir: path.join(app.getPath('userData'), 'windows-print-queue'),
        transport: require('./windows-printer-transport'),
        configured: () => {
          const prefs = require('./device-preferences').all();
          let receipts = prefs.receipt_printers || [];
          if (typeof receipts === 'string') { try { receipts = JSON.parse(receipts); } catch (_) { receipts = []; } }
          let kitchen = {};
          try { kitchen = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'kot-config.json'), 'utf8')); } catch (_) { /* not configured */ }
          const { normalizeTargets, PAPER_SIZES } = require('./printer-targets');
          const targets = [...normalizeTargets({ printers: Array.isArray(receipts) ? receipts : [],
            printerName: prefs.receipt_printer, pageSize: prefs.print_width }), ...normalizeTargets(kitchen)];
          // Office sheet printers must never receive ESC/POS idle bytes.
          // Also stop idle traffic when a saved printer is no longer selected.
          const sheets = new Set(targets.filter(item => !PAPER_SIZES[item.pageSize]?.roll).map(item => item.name.toLowerCase()));
          return targets.filter(item => item.name && PAPER_SIZES[item.pageSize]?.roll && !sheets.has(item.name.toLowerCase())).map(item => item.name);
        },
        onStatus: status => {
          for (const win of BrowserWindow.getAllWindows()) {
            if (!win.isDestroyed()) win.webContents.send('printer:job-status', status);
          }
        },
      });
      this.windowsPrintQueue.start();
      app.once('before-quit', () => this.windowsPrintQueue.stop());
    }
    return this.windowsPrintQueue;
  }

  diagnostic() { return require('./diagnostic-session').get(); }

  reconcilePrintLogs(rows) {
    if (!this.windowsPrintQueue) return rows;
    return rows.map(row => {
      const printers = (row.printers || []).map(printer => {
        const job = this.windowsPrintQueue.jobs.get(printer.jobId);
        if (!job) return printer;
        const result = this.windowsPrintQueue.result(job);
        return { ...printer, status: result.success ? 'success' : (result.pending ? 'pending' : 'failed'),
          printStatus: result.status, reason: result.error || '' };
      });
      const tracked = printers.filter(printer => printer.printStatus);
      if (!tracked.length) return row;
      const outstanding = printers.find(printer => printer.status !== 'success');
      return { ...row, printers, status: outstanding ? (outstanding.status === 'pending' ? 'pending' : 'failed') : 'printed',
        printStatus: outstanding ? outstanding.printStatus || 'Failed' : 'Sent to printer' };
    });
  }

  /*
   * The same job on macOS and Linux.
   *
   * `-o raw` is the part that matters: without it CUPS runs the bytes through
   * a filter that tries to interpret them as text, and an ESC/POS receipt
   * comes out as pages of control characters.
   *
   * execFile rather than a shell string, so a printer name with a space or a
   * quote in it is an argument and not something the shell gets to read.
   */
  _sendRawViaCups(printerName, buffer, docName) {
    let rawTempDir;
    try {
      rawTempDir = fs.mkdtempSync(path.join(app.getPath('temp'), 'posnic-raw-'));
      const tmpBin = path.join(rawTempDir, 'receipt.bin');
      fs.writeFileSync(tmpBin, buffer, { mode: 0o600, flag: 'wx' });
      const { execFileSync } = require('child_process');
      execFileSync(
        'lp',
        ['-d', String(printerName), '-o', 'raw', '-t', String(docName || 'Posnic Receipt'), tmpBin],
        { timeout: 20000 },
      );
      return { success: true, bytes: buffer.length };
    } catch (err) {
      /* ENOENT means CUPS is not installed at all, which is worth saying
         plainly rather than reporting as a printer fault. */
      const missing = err && (err.code === 'ENOENT' || /not found/i.test(err.message || ''));
      console.error('[Print] raw send via CUPS failed:', err.message);
      return {
        success: false,
        error: missing
          ? 'CUPS printing is not available on this computer (the "lp" command is missing)'
          : err.message,
      };
    } finally {
      try { if (rawTempDir) fs.rmSync(rawTempDir, { recursive: true, force: true }); } catch (e) { /* a printed receipt must not fail on cleanup */ }
    }
  }

  /*
   * Send a PDF to a printer, whatever the machine is.
   *
   * The platform branch moved into print-pdf.js when kot-manager turned out to
   * need the same thing and had been calling the Windows-only library directly.
   * Kept as a method so every caller here reads the same, and so this stays the
   * one place printing behaviour is described for receipts.
   */
  async _printPdfFile(file, opts = {}) {
    return printPdfFile(file, opts);
  }

  async openCashDrawerViaPrinter(printerName, pin = 0) {
    /*
     * A drawer kick is raw ESC/POS bytes sent to the receipt printer, which is
     * exactly what sendRawToPrinter does - so off Windows it goes through the
     * same CUPS path rather than repeating it. The PowerShell below stays for
     * Windows, where it is the proven route.
     */
    if (process.platform !== 'win32') {
      const result = this._sendRawViaCups(printerName, this._drawerCommand(pin), 'Posnic Cash Drawer');
      return result.success
        ? { success: true }
        : { success: false, error: result.error };
    }

    try {
      const cmd = this._drawerCommand(pin);
      const tmpBin = path.join(app.getPath('temp'), 'drawer_open.bin');
      const tmpPs1 = path.join(app.getPath('temp'), 'drawer_open.ps1');
      fs.writeFileSync(tmpBin, cmd);

      // Use Windows winspool API via PowerShell to send raw ESC/POS bytes
      // Works for USB, network, and local printers without requiring printer sharing
      const safePrinter = printerName.replace(/'/g, "''");
      const safeBin = tmpBin.replace(/\\/g, '\\\\');

      // Marshal struct to IntPtr for StartDocPrinter (correct approach)
      const psContent = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class RawPrint {
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    public struct DOCINFO {
        [MarshalAs(UnmanagedType.LPTStr)]
        public string pDocName;
        [MarshalAs(UnmanagedType.LPTStr)]
        public string pOutputFile;
        [MarshalAs(UnmanagedType.LPTStr)]
        public string pDataType;
    }
    [DllImport("winspool.Drv", CharSet=CharSet.Unicode)]
    public static extern bool OpenPrinter(string n, out IntPtr h, IntPtr p);
    [DllImport("winspool.Drv")]
    public static extern bool ClosePrinter(IntPtr h);
    [DllImport("winspool.Drv", CharSet=CharSet.Unicode)]
    public static extern int StartDocPrinter(IntPtr h, int lvl, IntPtr pDocInfo);
    [DllImport("winspool.Drv")]
    public static extern bool StartPagePrinter(IntPtr h);
    [DllImport("winspool.Drv")]
    public static extern bool WritePrinter(IntPtr h, IntPtr buf, int len, out int written);
    [DllImport("winspool.Drv")]
    public static extern bool EndPagePrinter(IntPtr h);
    [DllImport("winspool.Drv")]
    public static extern bool EndDocPrinter(IntPtr h);
}
"@
$bytes = [System.IO.File]::ReadAllBytes('${safeBin}')
$ptr = [System.Runtime.InteropServices.Marshal]::AllocHGlobal($bytes.Length)
[System.Runtime.InteropServices.Marshal]::Copy($bytes, 0, $ptr, $bytes.Length)
$hPrinter = [IntPtr]::Zero
$di = New-Object RawPrint+DOCINFO
$di.pDocName = 'CashDrawer'
$di.pDataType = 'RAW'
$diPtr = [System.Runtime.InteropServices.Marshal]::AllocHGlobal([System.Runtime.InteropServices.Marshal]::SizeOf($di))
[System.Runtime.InteropServices.Marshal]::StructureToPtr($di, $diPtr, $false)
try {
    if ([RawPrint]::OpenPrinter('${safePrinter}', [ref]$hPrinter, [IntPtr]::Zero)) {
        $docId = [RawPrint]::StartDocPrinter($hPrinter, 1, $diPtr)
        if ($docId -gt 0) {
            [RawPrint]::StartPagePrinter($hPrinter) | Out-Null
            $w = 0
            [RawPrint]::WritePrinter($hPrinter, $ptr, $bytes.Length, [ref]$w) | Out-Null
            [RawPrint]::EndPagePrinter($hPrinter) | Out-Null
            [RawPrint]::EndDocPrinter($hPrinter) | Out-Null
            [RawPrint]::ClosePrinter($hPrinter) | Out-Null
            Write-Output 'OK'
        } else {
            [RawPrint]::ClosePrinter($hPrinter) | Out-Null
            Write-Error "StartDocPrinter failed (docId=$docId)"; exit 1
        }
    } else {
        Write-Error 'Cannot open printer: ${safePrinter}'; exit 1
    }
} finally {
    [System.Runtime.InteropServices.Marshal]::FreeHGlobal($diPtr)
    [System.Runtime.InteropServices.Marshal]::FreeHGlobal($ptr)
}
`;

      fs.writeFileSync(tmpPs1, psContent, 'utf8');
      const out = execSync(
        `powershell -NoProfile -ExecutionPolicy Bypass -File "${tmpPs1}"`,
        { timeout: 10000 }
      ).toString().trim();

      if (out.includes('OK')) {
        console.log(`[CashDrawer] Opened via printer "${printerName}" (pin ${pin === 0 ? 2 : 5})`);
        return { success: true };
      }
      return { success: false, error: 'PowerShell winspool did not confirm success' };
    } catch (err) {
      console.error('[CashDrawer] Via-printer open failed:', err.message);
      return { success: false, error: err.message };
    }
  }

  async _openDrawerViaElectronPrint(printerName, pin = 0) {
    try {
      const pinHex = pin === 0 ? '\\x1B\\x70\\x00\\x19\\xFA' : '\\x1B\\x70\\x01\\x19\\xFA';
      const html = `<html><body>
        <script>
          document.write(String.fromCharCode(0x1B,0x70,${pin},0x19,0xFA));
        <\/script>
      </body></html>`;
      const result = await this.printHTML(html, { printerName, silent: true });
      return result;
    } catch (err) {
      return { success: false, error: err.message };
    }
  }
}

module.exports = { HardwareManager };
