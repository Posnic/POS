const { contextBridge, ipcRenderer } = require('electron');
// Capture failure metadata, never event arguments, DOM content or request bodies.
window.addEventListener('error', event => {
  ipcRenderer.invoke('diagnostics:event', 'renderer', { stage: 'javascript-error', status: 'error', message: event.message }).catch(() => {});
});
window.addEventListener('unhandledrejection', event => {
  ipcRenderer.invoke('diagnostics:event', 'renderer', { stage: 'unhandled-rejection', status: 'error', message: event.reason?.message || 'Unhandled renderer rejection' }).catch(() => {});
});

// Expose hardware and printer APIs to renderer
contextBridge.exposeInMainWorld('electronAPI', {
  diagnostics: {
    state: () => ipcRenderer.invoke('diagnostics:state'),
    start: () => ipcRenderer.invoke('diagnostics:start'),
    stop: () => ipcRenderer.invoke('diagnostics:stop'),
    capture: value => ipcRenderer.invoke('diagnostics:capture', value),
    snapshot: () => ipcRenderer.invoke('diagnostics:snapshot'),
    report: () => ipcRenderer.invoke('diagnostics:report'),
    preview: () => ipcRenderer.invoke('diagnostics:preview'),
    export: () => ipcRenderer.invoke('diagnostics:export'),
    connect: value => ipcRenderer.invoke('diagnostics:connect', value),
    upload: () => ipcRenderer.invoke('diagnostics:upload'),
    event: (type, fields) => ipcRenderer.invoke('diagnostics:event', type, fields),
  },
  billing: {
    openOutlet: value => ipcRenderer.invoke('billing:open-outlet', value)
  },
  kitchenAudio: {
    voices: () => ipcRenderer.invoke('kitchen-audio:voices'),
    preview: (kind, which) => ipcRenderer.invoke('kitchen-audio:preview', kind, which),
    next: () => ipcRenderer.invoke('kitchen-audio:next'),
    ack: value => ipcRenderer.invoke('kitchen-audio:ack', value),
    paused: () => ipcRenderer.invoke('kitchen-audio:paused'),
    synthesize: (text, voice) => ipcRenderer.invoke('kitchen-audio:synthesize', text, voice),
    status: () => ipcRenderer.invoke('kitchen-audio:status'),
    start: () => ipcRenderer.invoke('kitchen-audio:start'),
    cancel: id => ipcRenderer.invoke('kitchen-audio:cancel', id),
    voice: (id, data) => ipcRenderer.invoke('kitchen-audio:voice', id, data),
    test: id => ipcRenderer.invoke('kitchen-audio:test', id),
  },
  /*
   * Which operating system this is.
   *
   * The pages had no way to ask, so they assumed. The hardware screen offered
   * "Windows default printer" on a Mac, and warned that a receipt could not be
   * sent to "the Windows default" - naming a thing that does not exist there,
   * which makes a shop wonder what else the software has misunderstood about
   * their machine.
   *
   * A plain string rather than a boolean, so a page can say the right word for
   * each of the three rather than "Windows or not".
   */
  platform: process.platform,          // 'win32' | 'darwin' | 'linux'

  startup: {
    retry:   () => ipcRenderer.invoke('startup:retry'),
    openLog: () => ipcRenderer.invoke('startup:open-log')
  },
  // The setup wizard needs this machine's own install key: the API refuses
  // /api/install/* without one, and it is generated per installation rather
  // than shipped in the source.
  install: {
    currentShop: () => ipcRenderer.invoke('shops:current'),
    manageShops: () => ipcRenderer.invoke('shops:manage'),
    shops: () => ipcRenderer.invoke('shops:list'),
    openShop: id => ipcRenderer.invoke('shops:open', id),
    credentials: () => ipcRenderer.invoke('install:credentials'),
    state: () => ipcRenderer.invoke('install:state'),
    continueExisting: () => ipcRenderer.invoke('install:continue'),
    startFresh: (options) => ipcRenderer.invoke('install:fresh', options)
  },
  cloud: {
    authorize: (intent, serverUrl) => ipcRenderer.invoke('cloud:authorize-browser', { intent, serverUrl }),
    cancelAuthorization: () => ipcRenderer.invoke('cloud:cancel-authorization'),
    reopenAuthorization: () => ipcRenderer.invoke('cloud:reopen-authorization'),
    activate:   (details) => ipcRenderer.invoke('cloud:activate', details),
    resume: () => ipcRenderer.invoke('cloud:resume'),
    manageShops: () => ipcRenderer.invoke('cloud:manage-shops'),
    status:     () => ipcRenderer.invoke('cloud:status'),
    passwordRecovery: () => ipcRenderer.invoke('cloud:password-recovery'),
    signup:     () => ipcRenderer.invoke('cloud:signup'),
    checkAccess: () => ipcRenderer.invoke('cloud:check-access'),
    plans:      () => ipcRenderer.invoke('cloud:plans'),
    /* Opening an account from inside the installer, so "I do not have one yet"
       stops being the end of the installation. */
    captcha:       () => ipcRenderer.invoke('cloud:captcha'),
    createAccount: (details) => ipcRenderer.invoke('cloud:create-account', details),
    /* Pairing with a code issued by somebody allowed to add a device. */
    pair: (details) => ipcRenderer.invoke('cloud:pair', details),
    disconnect: () => ipcRenderer.invoke('cloud:disconnect'),
    checkData:  () => ipcRenderer.invoke('cloud:check-data')
  },
  desktop: {
    open:         (target) => ipcRenderer.invoke('desktop:open', target),
    capabilities: () => ipcRenderer.invoke('desktop:capabilities'),
    getBehaviour: () => ipcRenderer.invoke('desktop:behaviour-get'),
    saveBehaviour: (patch) => ipcRenderer.invoke('desktop:behaviour-save', patch),
    onNavigate: (callback) => {
      const handler = (_event, section) => callback(section);
      ipcRenderer.on('desktop:navigate', handler);
      return () => ipcRenderer.removeListener('desktop:navigate', handler);
    }
  },
  /* The log viewer reads the file through the main process rather than a
     file:// URL, so the page keeps the same sandbox as every other window. */
  logs: {
    read:   () => ipcRenderer.invoke('logs:read'),
    reveal: () => ipcRenderer.invoke('logs:reveal')
  },
  /* Contact support from inside the till. context() gathers what the machine
     can say about itself so the shop does not have to; submit() posts it to
     the provider this till actually syncs with, not necessarily to us. */
  support: {
    context:   () => ipcRenderer.invoke('support:context'),
    submit:    (payload) => ipcRenderer.invoke('support:submit', payload),
    /* Community Edition reports go to the public issue tracker instead. */
    openIssue: (details) => ipcRenderer.invoke('support:open-issue', details)
  },
  tray: {
    setBranches: (data) => ipcRenderer.invoke('tray:set-branches', data),
    onSwitchBranch: (callback) => ipcRenderer.on('tray:switch-branch', (_e, id) => callback(id))
  },
  hardware: {
    scanSerialPorts: (enableSimulation) => ipcRenderer.invoke('hardware:scan-ports', enableSimulation),
    connectPort: (portPath, isMock) => ipcRenderer.invoke('hardware:connect-port', portPath, isMock),
    disconnectPort: () => ipcRenderer.invoke('hardware:disconnect-port'),
    getStatus: () => ipcRenderer.invoke('hardware:get-status'),
    broadcastWeight: () => ipcRenderer.invoke('hardware:broadcast-weight'),
    onScaleRaw: (callback) => {
      const handler = (event, raw) => callback(raw);
      ipcRenderer.on('scale-raw', handler);
      return () => ipcRenderer.removeListener('scale-raw', handler);
    },
    // Returns an unsubscribe function: a page that asks for one weight must be
    // able to stop listening, or every reading piles up another handler.
    onUsbData: (callback) => {
      const handler = (event, data) => callback(data);
      ipcRenderer.on('usb-data', handler);
      return () => ipcRenderer.removeListener('usb-data', handler);
    },
    // Essae network scale (TCP/IP)
    essae: {
      connect: (options) => ipcRenderer.invoke('essae:connect', options),
      disconnect: () => ipcRenderer.invoke('essae:disconnect'),
      status: () => ipcRenderer.invoke('essae:status'),
      saveConfig: (options) => ipcRenderer.invoke('essae:save-config', options),
    },
    onPortError: (callback) => {
      const handler = (event, error) => callback(error);
      ipcRenderer.on('port-error', handler);
      return () => ipcRenderer.removeListener('port-error', handler);
    }
  },
  printer: {
    recoveryStatus: () => ipcRenderer.invoke('printer:recovery-status'),
    recoverUnsubmitted: (id) => ipcRenderer.invoke('printer:recover-unsubmitted', id),
    configureRecovery: (printer, binding) => ipcRenderer.invoke('printer:recovery-configure', printer, binding),
    onJobStatus: callback => {
      const handler = (_event, status) => callback(status);
      ipcRenderer.on('printer:job-status', handler);
      return () => ipcRenderer.removeListener('printer:job-status', handler);
    },
    list:       () => ipcRenderer.invoke('printer:list'),
    getDefault: () => ipcRenderer.invoke('printer:get-default'),
    describeQueue: name => ipcRenderer.invoke('printer:describe-queue', name),
    getPaperSizes: () => ipcRenderer.invoke('printer:get-paper-sizes'),
    setDefault: (name) => ipcRenderer.invoke('printer:set-default', name),
    print:      (htmlContent, options) => ipcRenderer.invoke('printer:print', htmlContent, options),
    printPdf:   (bytes, kind, paperSize) => ipcRenderer.invoke('printer:print-pdf', bytes, kind, paperSize),
    getDocumentSettings: () => ipcRenderer.invoke('printer:get-document-settings'),
    saveDocumentSettings: (settings) => ipcRenderer.invoke('printer:save-document-settings', settings),
    // Receipts go as ESC/POS on the desktop: no page, no scaling, no driver
    // rendering. The browser keeps using print() above.
    printReceipt: (sale, options) => ipcRenderer.invoke('printer:print-receipt', sale, options),
    previewReceipt: (sale, options) => ipcRenderer.invoke('printer:preview-receipt', sale, options),
    // Roll reports declare their sections; sheet PDFs use printPdf above.
    printReport: (doc, options) => ipcRenderer.invoke('printer:print-report', doc, options)
  },
  /*
   * The PIN lock. Everything about the PIN - the encrypted session, the key
   * derivation, the attempt limit - stays in the main process; a page can ask
   * to unlock and is given a session or refused, never anything it could use
   * to guess faster.
   */
  lock: {
    users:      () => ipcRenderer.invoke('lock:users'),
    isEnrolled: (username) => ipcRenderer.invoke('lock:is-enrolled', username),
    enroll:     (details) => ipcRenderer.invoke('lock:enroll', details),
    unlock:     (details) => ipcRenderer.invoke('lock:unlock', details),
    forget:     (username) => ipcRenderer.invoke('lock:forget', username),
    forgetAll:  () => ipcRenderer.invoke('lock:forget-all'),

    /*
     * The main process asking the page to lock.
     *
     * Needed because closing the window hides it to the tray rather than
     * quitting: the page is never reloaded, so nothing that runs on load can
     * notice. Without this, pressing X looked like putting the till away and
     * anybody could bring it back from the tray untouched.
     */
    onLockRequest: (handler) => ipcRenderer.on('lock:now', () => handler())
  },
  /*
   * Telling the window what colour the app just became.
   *
   * The title bar is drawn by Windows before any of this runs, so it has to be
   * told rather than asked. Colours only - nothing here can move, resize or
   * close the window.
   */
  theme: {
    setChrome: (theme) => ipcRenderer.invoke('theme:chrome', theme),
    /* The palette the app is wearing, for the settings windows, which have
       their own stylesheets and cannot see the app's. */
    palette: () => ipcRenderer.invoke('theme:palette'),
    onChange: (callback) => {
      const handler = (_event, palette) => callback(palette);
      ipcRenderer.on('theme:changed', handler);
      return () => ipcRenderer.removeListener('theme:changed', handler);
    },
  },
  /*
   * The title bar's own buttons.
   *
   * The page draws minimise, maximise and close itself so the strip is one
   * surface in one colour; these are the only three things it needs to be able
   * to do to the window, and nothing here can move or resize it arbitrarily.
   */
  window: {
    minimize: () => ipcRenderer.invoke('window:minimize'),
    maximize: () => ipcRenderer.invoke('window:maximize'),
    close:    () => ipcRenderer.invoke('window:close'),
    // So the title bar can draw "restore" rather than "maximise" once the
    // window is maximised, the way every other application on the machine does.
    isMaximized: () => ipcRenderer.invoke('window:is-maximized'),
    onMaximizeChange: (handler) => {
      const h = (_e, maximized) => handler(maximized);
      ipcRenderer.on('window:maximize-changed', h);
      return () => ipcRenderer.removeListener('window:maximize-changed', h);
    }
  },
  preferences: {
    get: (key) => ipcRenderer.invoke('preferences:get', key),
    set: (key, value) => ipcRenderer.invoke('preferences:set', key, value)
  },
  connectors: {
    status:  () => ipcRenderer.invoke('connectors:status'),
    enable:  (name, token, settings) => ipcRenderer.invoke('connectors:enable', { name, token, settings }),
    disable: (name) => ipcRenderer.invoke('connectors:disable', { name })
  },
  cashDrawer: {
    afterSale: (id) => ipcRenderer.invoke('cashDrawer:after-sale', id),
    manual: () => ipcRenderer.invoke('cashDrawer:manual'),
    loadConfig:     () => ipcRenderer.invoke('cashDrawer:load-config'),
    saveConfig:     (config) => ipcRenderer.invoke('cashDrawer:save-config', config),
    openViaPrinter: (printerName, pin) => ipcRenderer.invoke('cashDrawer:open-via-printer', printerName, pin)
  },
  kot: {
    printTicket: (sale) => ipcRenderer.invoke('kot:print-ticket', sale),
    getConfig:    () => ipcRenderer.invoke('kot:get-config'),
    startPolling: (config) => ipcRenderer.invoke('kot:start-polling', config),
    stopPolling:  () => ipcRenderer.invoke('kot:stop-polling'),
    getStatus:    () => ipcRenderer.invoke('kot:get-status'),
    getLogs:      (date) => ipcRenderer.invoke('kot:get-logs', date),
    deleteLog:    (date, logId) => ipcRenderer.invoke('kot:delete-log', date, logId),
    reprint:      (logEntry) => ipcRenderer.invoke('kot:reprint', logEntry)
  },
  /*
   * The bill printer, which has two doors and can fail at either.
   *
   * Read-only on purpose: Hardware Manager shows what is happening, it does
   * not drive it. The poller starts with the app and stopping it would leave a
   * shop wondering why bills stopped without anybody touching a setting.
   */
  bill: {
    getStatus:     () => ipcRenderer.invoke('bill:get-status'),
    /* Answering a bill the queue parked for a person: it printed, or print it
       again. See api/src/repositories/print-job.repository resolveAttention. */
    answerWaiting: (id, printed) => ipcRenderer.invoke('bill:answer-waiting', id, printed),
    /* What the kitchen queue has been watching, for the panel that decides
       whether it is safe to cut the kitchen over to it. */
    shadowSummary: (days) => ipcRenderer.invoke('kot:shadow-summary', days),
    /* This machine's own key, for pasting into the shop so it will accept
       bills from here. See api/src/models/print-till.model.js. */
    getPrintingKey: () => ipcRenderer.invoke('bill:get-printing-key'),
    /* A day of receipt prints, tried as well as done - the same shape the KOT
       log already has, so one screen reads both. */
    getReceiptLogs: (date) => ipcRenderer.invoke('receipt:get-logs', date),
    deleteReceiptLog: (date, id) => ipcRenderer.invoke('receipt:delete-log', date, id)
  },
  /*
   * The sound an online order makes.
   *
   * Every other way this till learns about a sale has a person standing in
   * front of it. An online order is the one that arrives when nobody is
   * looking, and a badge on a screen nobody is facing is not a notification -
   * it is a record of something that was missed.
   *
   * The main process cannot play audio; only a renderer can. So it sends the
   * tone here, already synthesised, and the page plays it. A shop with no
   * window open makes no sound, which is correct: there is nobody to hear it.
   *
   * One way only. Nothing the page does through this can reach the machine.
   */
  orderAlert: {
    on: (handler) => {
      const h = (_e, payload) => handler(payload);
      ipcRenderer.on('posnic:order-alert', h);
      return () => ipcRenderer.removeListener('posnic:order-alert', h);
    },
    /* Somebody dealt with the queue, so stop the alarm repeating. */
    resolve: (saleId) => ipcRenderer.invoke('order-alert:resolve', saleId),
    clear: () => ipcRenderer.invoke('order-alert:clear'),
  },

  /*
   * A TICKET ARRIVING IN THE KITCHEN.
   *
   * Same reason as the alert above: the main process has neither an audio
   * device nor a speech engine, so it hands over a tone and a sentence and the
   * page does both. One way only - nothing the page does through this reaches
   * the machine.
   */
  kitchenCall: {
    on: (handler) => {
      const h = (_e, payload) => handler(payload);
      ipcRenderer.on('posnic:kitchen-call', h);
      return () => ipcRenderer.removeListener('posnic:kitchen-call', h);
    },
    /*
     * Whether THIS machine is the one by the pass, and which half it wants.
     *
     *   electronAPI.kitchenCall.get()                    -> { ting, speak }
     *   electronAPI.kitchenCall.set({ ting: true })      -> chime only
     *   electronAPI.kitchenCall.set({ speak: true })     -> and read it out
     *   electronAPI.kitchenCall.setOn(true)              -> both, the short way
     *
     * A value left out is left as it was, so turning the reading off does not
     * silently take the chime with it.
     */
    get: () => ipcRenderer.invoke('kitchen-announce:get'),
    set: (next) => ipcRenderer.invoke('kitchen-announce:set', next),
    /* Kept: it is what the kitchen machine was told to type. */
    isOn: () => ipcRenderer.invoke('kitchen-announce:get'),
    setOn: (on) => ipcRenderer.invoke('kitchen-announce:set', on === true),
    /*
     * Make the noise now, so somebody standing by the speaker can say whether
     * it works, instead of sending a real order to find out.
     *
     *   -> { played, reason, ting, speak }
     *
     * reason is 'off' when both switches are down, 'no-window' when there is
     * no page to play it, and 'ok' when it was sent.
     */
    test: () => ipcRenderer.invoke('kitchen-announce:test'),
    /*
     * The bells a shop can choose between, and one of them as playable audio.
     *
     *   electronAPI.kitchenCall.bells()                  -> { arrival: [...], item: [...] }
     *   electronAPI.kitchenCall.preview('item', 'tick')  -> a data: URL
     *
     * The names are the stored setting, so a settings page never has to know
     * how any of them are made.
     */
    bells: () => ipcRenderer.invoke('kitchen-announce:bells'),
    preview: (kind, which) => ipcRenderer.invoke('kitchen-announce:preview', kind, which),
  },
  mobile: {
    getInfo:       () => ipcRenderer.invoke('mobile:get-info'),
    getDevices:    () => ipcRenderer.invoke('mobile:get-devices'),
    getLogs:       () => ipcRenderer.invoke('mobile:get-logs'),
    blockDevice:   (ip) => ipcRenderer.invoke('mobile:block-device', ip),
    removeDevice:  (ip) => ipcRenderer.invoke('mobile:remove-device', ip),
    getBlocked:    () => ipcRenderer.invoke('mobile:get-blocked'),
    unblockDevice: (ip) => ipcRenderer.invoke('mobile:unblock-device', ip),
    clear:          () => ipcRenderer.invoke('mobile:clear'),
    /* Whether Windows is letting handsets in at all. The startup check asks
       this once and can be dismissed; this is the place somebody looks when a
       phone has stopped finding the till. */
    checkFirewall: () => ipcRenderer.invoke('handsets:check'),
    allowThroughFirewall: () => ipcRenderer.invoke('handsets:allow')
  }
});

// Expose navigation API for install wizard + backup APIs
contextBridge.exposeInMainWorld('electron', {
  loadPage: (page) => ipcRenderer.send('load-page', page),
  getApiPort: () => ipcRenderer.invoke('get-api-port'),
  
  // Backup-related APIs
  getDefaultBackupPath: () => ipcRenderer.invoke('backup:get-default-path'),
  browseBackupFolder: () => ipcRenderer.invoke('backup:browse-folder'),
  saveBackupConfig: (config) => ipcRenderer.invoke('backup:save-config', config),
  getBackupConfig: () => ipcRenderer.invoke('backup:get-config'),
  runBackupNow: (force) => ipcRenderer.invoke('backup:run-now', force),
  listBackups: () => ipcRenderer.invoke('backup:list'),
  restoreBackup: (folderPath, options) => ipcRenderer.invoke('backup:restore', folderPath, options),
  deleteBackup: (folderPath) => ipcRenderer.invoke('backup:delete', folderPath),
  getBackupHistory: () => ipcRenderer.invoke('backup:get-history'),
  // The operating-system scheduler commands, with this machine's real paths in
  // them. Backups only run while Posnic is open; this is how a shop that closes
  // the till every evening still gets an overnight one.
  getScheduleInstructions: (options) => ipcRenderer.invoke('backup:schedule-instructions', options),
  
  // Subscribe to scheduled backup events
  onBackupResult: (callback) => {
    const handler = (_event, result) => callback(result);
    ipcRenderer.on('backup:result', handler);
    return () => ipcRenderer.removeListener('backup:result', handler);
  },
  
  // Update-related APIs (electron-updater based)
  update: {
    getStatus:  () => ipcRenderer.invoke('update:get-status'),
    check:      () => ipcRenderer.invoke('update:check'),
    download:   () => ipcRenderer.invoke('update:download'),
    install:    () => ipcRenderer.invoke('update:install'),
    getConfig:  () => ipcRenderer.invoke('update:config-get'),
    saveConfig: (patch) => ipcRenderer.invoke('update:config-save', patch),
    // No token bridge. Releases are public, and a point of sale should never
    // be asking a shopkeeper for a GitHub credential. See update-service.js.
    // Going back to the previous version: a pointer move and a restart, so it
    // works on a machine that cannot reach the network.
    revertStatus: () => ipcRenderer.invoke('update:revert-status'),
    revert:       () => ipcRenderer.invoke('update:revert'),

    onStatus: (cb) => {
      const h = (_e, d) => cb(d);
      ipcRenderer.on('update:status', h);
      return () => ipcRenderer.removeListener('update:status', h);
    },
    onProgress: (cb) => {
      const h = (_e, d) => cb(d);
      ipcRenderer.on('update:progress', h);
      return () => ipcRenderer.removeListener('update:progress', h);
    }
  }
});

/*
 * THE KITCHEN SCREEN, both sides of it.
 *
 * Two audiences, one bridge. Hardware Manager asks what displays exist and
 * writes what the shop chose; the screen on the wall listens for its own
 * configuration and its tickets. Neither is given anything it does not need -
 * the screen cannot write settings, and the manager cannot push tickets.
 */
contextBridge.exposeInMainWorld('posnicKitchenScreen', {
  /* Hardware Manager: choosing and placing a screen. */
  list:      ()                 => ipcRenderer.invoke('kitchen-screen:list'),
  refresh:   ()                 => ipcRenderer.invoke('kitchen-screen:refresh'),
  configure: (displayId, patch) => ipcRenderer.invoke('kitchen-screen:configure', displayId, patch),
  preview:   (displayId, on)    => ipcRenderer.invoke('kitchen-screen:preview', displayId, on),

  /* The screen on the wall. It only ever receives. */
  ready:     (displayId)        => ipcRenderer.invoke('kitchen-screen:ready', displayId),
  onConfig:  (cb) => {
    const h = (_e, d) => cb(d);
    ipcRenderer.on('kitchen-screen:config', h);
    return () => ipcRenderer.removeListener('kitchen-screen:config', h);
  },
  onTickets: (cb) => {
    const h = (_e, d, receipt) => { cb(d); if(receipt) ipcRenderer.invoke('kitchen-screen:rendered',receipt).catch(()=>{}); };
    ipcRenderer.on('kitchen-screen:tickets', h);
    return () => ipcRenderer.removeListener('kitchen-screen:tickets', h);
  }
});

// Activated only by the trusted desktop host in an isolated synthetic review.
ipcRenderer.once('privacy:ready', async () => {
  if (window.top !== window || !location.pathname.endsWith('/dashboard.html')) return;
  const review = () => ipcRenderer.invoke('privacy:review');
  try { await review(); } catch { return; }
  let dialog;
  async function show(source) {
    if (dialog) return;
    let info;
    try { info = await review(); } catch { return; }
    if (dialog || (source !== 'settings' && !info.offer)) return;
    const view = document.createElement('dialog');
    dialog = view;
    view.setAttribute('aria-labelledby','sharing-title');
    view.style.cssText = 'margin:auto;padding:22px;max-width:min(94vw,560px);max-height:90vh;overflow:auto;box-sizing:border-box;border:1px solid #9aa9bb;border-radius:12px;font:16px/1.45 system-ui;color:CanvasText;background:Canvas';
    view.innerHTML = `<small>Synthetic review · Policy v2</small>
    <h2 id="sharing-title">Help improve Posnic</h2>
    <p>Choose what this shop shares with Posnic for analytics. Your choices help us improve the product and make it easier to use with your equipment. AI Assist works either way.</p>
    <p><strong>We won’t sell your information or use it for marketing.</strong></p>
    <label style="display:block;padding:8px"><input type="checkbox" value="shop"> Share shop information<br>Shop name, type, business email, phone, address, IP address and approximate location by country.</label>
    <label style="display:block;padding:8px"><input type="checkbox" value="equipment"> Share equipment details<br>Computer, operating system, storage and display ranges, peripherals and configured printer types, drivers, paper sizes and connections.</label>
    <p>Reports wait on this device for up to 7 days. Posnic keeps them for up to 30 days. Withdraw in Privacy settings anytime. Queued reports clear immediately and deletion reaches Posnic when online.</p>
    <button id="decline" type="button" autofocus>Continue without sharing</button>
    <button id="save" type="button">Save choices</button>
    <button id="withdraw" type="button">Withdraw all</button>
    <button id="close" type="button">Close</button>
    <p role="status"></p><h3>Queued reports</h3><pre style="white-space:pre-wrap;overflow-wrap:anywhere"></pre>`;
    const find = selector => view.querySelector(selector);
    const boxes = [...view.querySelectorAll('input')];
    let saving = false;
    function display(state) {
      const receipt = state.receipt;
      for (const box of boxes) box.checked = receipt?.selected.includes(box.value) || false;
      find('pre').textContent = state.pending.length ? JSON.stringify(state.pending,null,2) : 'Nothing queued';
      find('[role=status]').textContent = (receipt ? 'Saved · v' + receipt.version + ' · ' + receipt.source + ' · ' + new Date(receipt.at).toISOString() : 'Sharing is off') + (state.deletionPending ? ' · Deletion requested' : '');
      find('#decline').hidden = source === 'settings';
      find('#withdraw').hidden = !receipt?.selected.length;
      find('#close').hidden = source !== 'settings';
    }
    async function save(selected,dismiss=false) {
      if (saving) return;
      saving = true;
      const controls = view.querySelectorAll('button,input');
      controls.forEach(el => { el.disabled = true; });
      try {
        const state = await ipcRenderer.invoke('privacy:choose',selected,source);
        source = 'settings';
        if (dismiss) view.close();
        else display(state);
      } catch {
        find('pre').textContent = '';
        find('[role=status]').textContent = 'Could not confirm your choices. Check access and try again.';
      } finally {
        saving = false;
        controls.forEach(el => { el.disabled = false; });
      }
    }
    find('#save').onclick = () => save(boxes.filter(b=>b.checked).map(b=>b.value));
    find('#decline').onclick = () => save([],true);
    find('#withdraw').onclick = () => save([]);
    find('#close').onclick = () => view.close();
    view.oncancel = e => { if (saving || source !== 'settings') { e.preventDefault(); if (!saving) save([],true); } };
    view.onclose = () => { view.remove(); dialog = null; };
    display(info);
    document.body.append(view);
    view.showModal();
  }
  contextBridge.exposeInMainWorld('optionalDiagnostics', { enabled: () => show('assist') });
  function attachPrivacy() {
    const pane = document.getElementById('settings_page_title');
    if (!pane || document.getElementById('privacy-reporting')) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.id = 'privacy-reporting';
    button.className = 'btn btn-outline-primary';
    button.textContent = 'Privacy settings';
    button.onclick = () => show('settings');
    pane.after(button);
  }
  attachPrivacy();
  const observer = new MutationObserver(attachPrivacy);
  observer.observe(document.body,{childList:true,subtree:true});
  window.addEventListener('pagehide',()=>{ observer.disconnect(); dialog?.close(); },{once:true});
});
