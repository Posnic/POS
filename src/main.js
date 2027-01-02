const electron = require('electron');

// Safety: if main.js is loaded as plain Node (not via Electron binary),
// `require('electron')` returns a string path. Detect and bail out clearly.
if (typeof electron === 'string') {
  console.error('❌ main.js was loaded as plain Node, not Electron.');
  console.error('   Please run via: npm run start  OR  electron .');
  process.exit(1);
}

const customUserData = require('./user-data-path').configure(electron.app);

const {
  app, BrowserWindow, ipcMain: rawIpcMain, Menu, Notification, session, dialog, shell, Tray,
  /* The OS keystore, used to unwrap the key that decrypts the database
     password. Available here because this is the main process of a real
     Electron application - a script run under ELECTRON_RUN_AS_NODE cannot even
     require('electron'), which is why scheduled work runs as the app. */
  safeStorage
} = electron;

/*
 * Every ipcMain handler in this file goes through the guard, which refuses a
 * message from any frame that is not one of this application's own pages.
 * rawIpcMain is kept for the places that need to pass the real object on -
 * pin-lock-ipc.js wraps it again itself.
 *
 * There were 78 handlers across this file and three others, and not one looked
 * at event.senderFrame. backup:restore and backup:delete were among them.
 */
const { isPackagedPage } = require('./ipc-guard');
const ipcMain = require('./ipc-guard').guard(rawIpcMain);
require('./billing-windows').register({ ipcMain, BrowserWindow });
const {
  showSplash,
  closeSplash,
  splashIsOpen,
  showShutdown,
  setShutdownProgress,
  showWaitingForPrevious,
} = require('./splash');
const shutdownState = require('./shutdown-state');
const path = require('path');
const http = require('http');
const fs = require('fs');
const {
  hasUnexpiredAuthCookie,
  validateSavedLogin,
  clearStaleLogin
} = require('./startup-auth');

// === SINGLE INSTANCE PROTECTION ===
// Acquire this before loading hardware/database modules so a second launch
// exits before it can start another MongoDB or API server.
const hasSingleInstanceLock = app.requestSingleInstanceLock({
  startedAt: new Date().toISOString(),
  pid: process.pid
});

const profiles = new (require('./shop-profiles').ShopProfiles)(app.getPath('userData'));
const runningProfile = profiles.state.active;
let nextProfile = null;
process.env.POSNIC_MULTIPLE_SHOPS = profiles.state.shops.length > 1 ? '1' : '0';
process.env.POSNIC_ISOLATED_SHOP = runningProfile === 'original' ? '0' : '1';
if (runningProfile !== 'original') {
  const directory = profiles.directory(runningProfile);
  require('./user-data-path').configure(app, { POSNIC_USER_DATA: directory });
  process.env.POSNIC_UPLOADS_DIR = path.join(directory, 'uploads');
  process.env.FILE_UPLOAD_PATH = process.env.POSNIC_UPLOADS_DIR;
}

/*
 * Failing to get the lock means one of two very different things.
 *
 * Either another till is genuinely open - in which case the running instance
 * gets a 'second-instance' event, focuses itself, and this process should go
 * away - or the previous instance is still closing and has not let go yet.
 *
 * The second case used to be handled as if it were the first: exit(0), no
 * window, no message. Closing Posnic and immediately reopening it is an
 * ordinary thing to do, and for the ten seconds mongod takes to close its
 * files the icon simply did nothing. Clicking again did nothing again.
 *
 * So this asks which it is. The answer decides whether to leave, or to wait
 * and start - and waiting is handled after `ready`, because saying so needs a
 * window and there is no window before then.
 */
let waitingForPreviousShutdown = null;
if (!hasSingleInstanceLock) {
  try {
    waitingForPreviousShutdown = shutdownState.findInProgress(app.getPath('userData'));
  } catch (e) {
    waitingForPreviousShutdown = null;
  }

  if (!waitingForPreviousShutdown) {
    console.log('[Main] Another Posnic instance is already running');
    app.exit(0);
  } else {
    console.log(
      `[Main] The previous instance (pid ${waitingForPreviousShutdown.pid}) is still ` +
      'closing; waiting for it rather than exiting',
    );
  }
}

/*
 * posnic:// deep links ("Open my POS" on the website).
 *
 * Only from a packaged build. A development run registers process.execPath,
 * which is electron.exe - so the browser then asks "Open Electron?" and names
 * a program the shop has never heard of, for a link on their own account page.
 * Worse, it persists: the registry entry outlives the dev run, and the machine
 * keeps offering Electron until something overwrites it.
 *
 * The installer registers the scheme properly through build.protocols in
 * package.json, which is where a shop's machine gets it. This line is for the
 * case where the app has been moved or the registration lost, and it can only
 * ever point at a real installed Posnic.
 *
 * A second launch via the protocol lands in the existing second-instance
 * handler, which focuses the window; a cold start just opens the app normally.
 */
try {
  if (app.isPackaged && !customUserData) {
    app.setAsDefaultProtocolClient('posnic');
  }
} catch (err) {
  console.log('[Main] protocol registration skipped:', err.message);
}

// === CRYPTO POLYFILL (for MongoDB driver 7.x in Electron) ===
// Some Electron versions don't expose globalThis.crypto which mongodb 7.x needs
try {
  const nodeCrypto = require('crypto');
  if (!globalThis.crypto && nodeCrypto.webcrypto) {
    globalThis.crypto = nodeCrypto.webcrypto;
  }
} catch (e) {
  console.error('Failed to polyfill crypto:', e.message);
}

const { HardwareManager } = require('./hardware-manager');
const { setupHardwareIPC, readLocalBranches } = require('./hardware-ipc');
const MongoDBManager = require('./mongodb-manager');
const KOTManager = require('./kot-manager');
const BillManager = require('./bill-manager');
const { OrderAlert } = require('./order-alert');
/* Which machine is the one in the kitchen. Per machine, not per shop: only one
   of them has the speaker. See src/kitchen-announce.js. */
const kitchenAnnounce = require('./kitchen-announce');
const SyncAgentManager = require('./sync-agent-manager');
const { cloudServerUrl, validateActivation } = require('./cloud-activation');
const { AssetUpdater } = require('./asset-updater');

// === FILE-BASED LOGGING (for packaged exe debugging) ===
// Title bar height in pixels. Windows draws its own at roughly 32 and
// shrinks it when maximised; 44 keeps the title readable either way.
const TITLEBAR_HEIGHT = Number(process.env.POSNIC_TITLEBAR_HEIGHT) || 44;
const LOG_FILE = path.join(app.getPath('userData'), 'app.log');
const OLD_LOG_FILE = path.join(app.getPath('userData'), 'app-old.log');
const LOG_DATE_FILE = path.join(app.getPath('userData'), '.app-log-date');
const HEALTH_FILE = path.join(app.getPath('userData'), 'health-status.json');
const crypto = require('crypto');
const HEALTH_DISMISS_FILE = path.join(app.getPath('userData'), 'health-dismissed.json');
const MAX_LOG_SIZE_BYTES = 10 * 1024 * 1024;

// Findings the shop chose not to be reminded about, keyed by a hash of the
// finding list, so anything new still surfaces. Errors are never suppressed.
function readHealthDismissals() {
  try { return JSON.parse(fs.readFileSync(HEALTH_DISMISS_FILE, 'utf8')); } catch { return []; }
}
function writeHealthDismissals(list) {
  try { fs.writeFileSync(HEALTH_DISMISS_FILE, JSON.stringify(list.slice(-20), null, 2)); }
  catch (e) { console.warn('[Health] could not save dismissal:', e.message); }
}
const WARNING_SUMMARY_INTERVAL_MS = 60 * 1000;
const WARNING_SUMMARY_COUNT = 25;
const repeatedWarnings = new Map();
const LOG_LEVELS = Object.freeze({
  DEBUG: 10,
  INFO: 20,
  WARN: 30,
  ERROR: 40,
  FATAL: 50
});
const DEFAULT_LOG_LEVEL = app.isPackaged ? 'INFO' : 'DEBUG';
const REQUESTED_LOG_LEVEL = String(
  process.argv.includes('--debug-logs')
    ? 'DEBUG'
    : (process.env.POSNIC_LOG_LEVEL || DEFAULT_LOG_LEVEL)
).toUpperCase();
const ACTIVE_LOG_LEVEL = LOG_LEVELS[REQUESTED_LOG_LEVEL]
  ? REQUESTED_LOG_LEVEL
  : DEFAULT_LOG_LEVEL;
const ACTIVE_LOG_LEVEL_VALUE =
  LOG_LEVELS[ACTIVE_LOG_LEVEL];

function getLocalDateKey(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function redactSecrets(value) {
  return String(value)
    .replace(/(mongodb(?:\+srv)?:\/\/[^:\s/]+:)[^@\s/]+@/gi, '$1[REDACTED]@')
    .replace(/(authorization["']?\s*[:=]\s*["']?bearer\s+)[^\s"',}]+/gi, '$1[REDACTED]')
    .replace(/((?:register_userpassword|db_password|dbPassword|password|passphrase|access_token|refresh_token|api[_-]?key|gh_token|jwt_secret|session_secret|client_secret|cookie)["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, '$1[REDACTED]');
}

function sanitizeLogText(value) {
  return redactSecrets(value)
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
}

function formatLogValue(value, seen = new WeakSet()) {
  if (value instanceof Error) {
    const details = {
      name: value.name,
      message: value.message,
      code: value.code,
      errno: value.errno,
      syscall: value.syscall,
      path: value.path,
      url: value.url,
      stack: value.stack,
      cause: value.cause
    };
    return sanitizeLogText(JSON.stringify(details));
  }

  if (typeof value === 'object' && value !== null) {
    try {
      return sanitizeLogText(JSON.stringify(value, (_key, nestedValue) => {
        if (typeof nestedValue === 'object' && nestedValue !== null) {
          if (seen.has(nestedValue)) return '[Circular]';
          seen.add(nestedValue);
        }
        return nestedValue;
      }));
    } catch (error) {
      return `[Unserializable ${value.constructor?.name || 'Object'}: ${error.message}]`;
    }
  }

  return sanitizeLogText(value);
}

function ensureDailyLog() {
  const today = getLocalDateKey();
  let activeDate = '';
  try {
    activeDate = fs.existsSync(LOG_DATE_FILE)
      ? fs.readFileSync(LOG_DATE_FILE, 'utf8').trim()
      : '';
  } catch (_) { }

  if (activeDate !== today || !fs.existsSync(LOG_FILE)) {
    fs.writeFileSync(
      LOG_FILE,
      `=== Posnic Daily Log: ${today} ===\n`,
      'utf8'
    );
    fs.writeFileSync(LOG_DATE_FILE, today, 'utf8');
  }
}

function rotateLogIfNeeded(incomingBytes = 0) {
  try {
    if (!fs.existsSync(LOG_FILE)) return;

    const currentSize = fs.statSync(LOG_FILE).size;
    if (currentSize + incomingBytes <= MAX_LOG_SIZE_BYTES) return;

    if (fs.existsSync(OLD_LOG_FILE)) {
      fs.unlinkSync(OLD_LOG_FILE);
    }
    fs.renameSync(LOG_FILE, OLD_LOG_FILE);

    fs.writeFileSync(
      LOG_FILE,
      `=== Posnic Daily Log: ${getLocalDateKey()} ===\n` +
      `=== Log rotated at ${new Date().toISOString()} | previous=${path.basename(OLD_LOG_FILE)} | maxSizeMB=10 ===\n`,
      'utf8'
    );
  } catch (error) {
    try {
      // If Windows temporarily blocks rename, preserve logging by truncating
      // the active file and recording the rotation problem.
      fs.writeFileSync(
        LOG_FILE,
        `=== Posnic Daily Log: ${getLocalDateKey()} ===\n` +
        `=== Log rotation fallback at ${new Date().toISOString()} | error=${redactSecrets(error.message)} ===\n`,
        'utf8'
      );
    } catch (_) { }
  }
}

function shouldWriteLog(level) {
  return (LOG_LEVELS[level] || LOG_LEVELS.INFO) >= ACTIVE_LOG_LEVEL_VALUE;
}

function safeStringifyLogArg(value) {
  if (value instanceof Error) return value.message;
  if (typeof value === 'object' && value !== null) {
    // Null-prototype objects (e.g. req.query parsed by qs) have no
    // toString/valueOf, so String() throws "Cannot convert object to
    // primitive value". JSON.stringify works regardless of prototype.
    try {
      return JSON.stringify(value);
    } catch (_) {
      return Object.prototype.toString.call(value);
    }
  }
  try {
    return String(value);
  } catch (_) {
    return Object.prototype.toString.call(value);
  }
}

function inferInfoLevel(args) {
  const text = args
    .map(safeStringifyLogArg)
    .join(' ')
    .trim();

  const isVerboseDiagnostic =
    /(^|\s|\[)(debug|trace)(\]|\s|:|-)/i.test(text) ||
    /\[(dashboard context|pending activities)\]/i.test(text) ||
    /session filter|permission check result|session_applied/i.test(text);

  return isVerboseDiagnostic
    ? 'DEBUG'
    : 'INFO';
}

function getWarningKey(args) {
  const text = args.map(arg => {
    if (arg instanceof Error) {
      return `${arg.name}:${arg.message}`;
    }
    if (typeof arg === 'object' && arg !== null) {
      try {
        return JSON.stringify(arg);
      } catch (_) {
        return String(arg);
      }
    }
    return String(arg);
  }).join(' ');

  return text
    .replace(/\bhttps?:\/\/[^\s"']+/gi, match => {
      try {
        const url = new URL(match.replace(/[),.;]+$/, ''));
        return `${url.origin}${url.pathname}`;
      } catch (_) {
        return match;
      }
    })
    .replace(/\b\d{4}-\d{2}-\d{2}T[\d:.]+Z\b/g, '<timestamp>')
    .replace(/\b\d{6,}\b/g, '<number>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 1000);
}

function writeRepeatedWarningSummary(key, state) {
  if (!state || state.duplicateCount === 0) return;

  writeLog(
    'WARN',
    `${state.label} repeated ${state.duplicateCount} times`,
    {
      firstSeen: state.firstSeen,
      lastSeen: state.lastSeen,
      warningKey: key.slice(0, 300)
    }
  );
  state.duplicateCount = 0;
  state.lastSummaryAt = Date.now();
}

function flushRepeatedWarningSummaries() {
  for (const [key, state] of repeatedWarnings) {
    writeRepeatedWarningSummary(key, state);
  }
}

function writeWarningWithSuppression(args) {
  const key = getWarningKey(args);
  const now = Date.now();
  const existing = repeatedWarnings.get(key);

  if (!existing) {
    repeatedWarnings.set(key, {
      duplicateCount: 0,
      firstSeen: new Date(now).toISOString(),
      lastSeen: new Date(now).toISOString(),
      lastSummaryAt: now,
      label: String(args[0] || 'Warning').slice(0, 160)
    });
    writeLog('WARN', ...args);
    return;
  }

  existing.duplicateCount += 1;
  existing.lastSeen = new Date(now).toISOString();

  if (
    existing.duplicateCount >= WARNING_SUMMARY_COUNT ||
    now - existing.lastSummaryAt >= WARNING_SUMMARY_INTERVAL_MS
  ) {
    writeRepeatedWarningSummary(key, existing);
  }
}

try {
  if (!fs.existsSync(app.getPath('userData'))) {
    fs.mkdirSync(app.getPath('userData'), { recursive: true });
  }
  ensureDailyLog();
  const sessionHeader =
    `\n=== Application session started at ${new Date().toISOString()} | version=${app.getVersion()} | packaged=${app.isPackaged} | pid=${process.pid} | logLevel=${ACTIVE_LOG_LEVEL} ===\n`;
  rotateLogIfNeeded(Buffer.byteLength(sessionHeader, 'utf8'));
  fs.appendFileSync(LOG_FILE, sessionHeader);
} catch (e) {
  // Ignore
}

function writeLog(level, ...args) {
  try {
    if (!shouldWriteLog(level)) return;
    ensureDailyLog();
    const msg = args.map(arg => formatLogValue(arg)).join(' ');
    const entry = `[${new Date().toISOString()}] [${level}] ${msg}\n`;
    rotateLogIfNeeded(Buffer.byteLength(entry, 'utf8'));
    fs.appendFileSync(LOG_FILE, entry);
  } catch (e) {
    // Ignore
  }
}

function updateHealthStatus(patch) {
  try {
    let current = {};
    if (fs.existsSync(HEALTH_FILE)) {
      try {
        current = JSON.parse(fs.readFileSync(HEALTH_FILE, 'utf8'));
      } catch (_) { }
    }

    const next = {
      ...current,
      version: app.getVersion(),
      packaged: app.isPackaged,
      pid: process.pid,
      ...patch,
      updatedAt: new Date().toISOString()
    };
    const tempFile = `${HEALTH_FILE}.tmp`;
    fs.writeFileSync(tempFile, JSON.stringify(next, null, 2), 'utf8');
    if (fs.existsSync(HEALTH_FILE)) {
      fs.unlinkSync(HEALTH_FILE);
    }
    fs.renameSync(tempFile, HEALTH_FILE);
  } catch (error) {
    console.warn('[Health] Could not update health status file:', error.message);
  }
}

// Override console methods to also write to log file
const origLog = console.log;
const origError = console.error;
const origWarn = console.warn;
const origDebug = console.debug;
console.log = (...args) => {
  origLog(...args);
  writeLog(inferInfoLevel(args), ...args);
};
console.info = (...args) => {
  origLog(...args);
  writeLog('INFO', ...args);
};
console.debug = (...args) => {
  origDebug(...args);
  writeLog('DEBUG', ...args);
};
console.error = (...args) => { origError(...args); writeLog('ERROR', ...args); };
console.warn = (...args) => {
  origWarn(...args);
  writeWarningWithSuppression(args);
};

// Catch uncaught errors
process.on('uncaughtException', (err) => {
  require('./diagnostic-session').record('renderer', { stage: 'main-uncaught-exception', success: false, code: err?.code, message: err?.message });
  writeLog('FATAL', 'Uncaught Exception:', err);
  console.error('FATAL Uncaught Exception:', err);
});
process.on('unhandledRejection', (reason, promise) => {
  require('./diagnostic-session').record('renderer', { stage: 'main-unhandled-rejection', success: false, message: reason?.message || String(reason) });
  writeLog('FATAL', 'Unhandled Rejection:', reason, { promise: String(promise) });
  console.error('FATAL Unhandled Rejection:', reason);
});
process.on('warning', warning => {
  console.warn('PROCESS WARNING:', warning);
});

console.log(`📝 Log file: ${LOG_FILE}`);

console.log(`[Health] Status file: ${HEALTH_FILE}`);

updateHealthStatus({
  lastStartup: new Date().toISOString(),
  status: 'starting',
  mongodb: 'starting',
  api: 'pending',
  interface: 'pending',
  dashboard: 'pending',
  login: 'pending',
  lastError: null
});

// === SINGLE PORT CONFIGURATION ===
/*
 * Read the port when it is asked for, never at module load.
 *
 * This was `const API_PORT = process.env.PORT || 5555`. That line runs when
 * main.js is first required, which is long before app.whenReady calls
 * resolveLocalPorts - so PORT was unset and API_PORT froze at 5555 for the
 * life of the process. resolveLocalPorts then derived the real port from the
 * app name, wrote it to .ports.json, printed it at startup... and startServer()
 * set process.env.PORT back to the captured 5555 before handing over to
 * server.js. Stock Posnic advertised 42590 and served 5555.
 *
 * Two things fell out of that. Derived ports exist so two brands can be
 * installed side by side without colliding, and both would have collided on
 * 5555. And 5555 is a common development port, so anything else already using
 * it took the app down on a machine that had done nothing wrong.
 *
 * docs/DEVELOPMENT.md has warned about exactly this shape since three earlier
 * production failures: read process.env inside a function, because a module
 * scope const captures the fallback. This was the fourth.
 */
function apiPort() {
  return Number(process.env.PORT) || 5555;
}

let mainWindow;
let apiServer;
let hardwareManager;
let kotManager;
let billManager;
let orderAlert;
let hardwareWindow;
let backupWindow;
let mongoDBManager;
let syncAgentManager = null;
const supportDiagnostics = require('./diagnostics').setup({ ipcMain,
  hardware: () => hardwareManager, sync: () => syncAgentManager,
  audio: () => ({ enabled: require('./kitchen-audio').enabled() }) });
let connectorSupervisor = null;
let pendingSecondInstanceFocus = false;
let shutdownInProgress = false;
/*
 * Set when the shop asked to restart rather than to quit.
 *
 * app.relaunch() only spawns the replacement on Electron's normal quit
 * sequence, and this application's shutdown ends with app.exit(0), which
 * bypasses it - so Restart App closed the till and started nothing. That is a
 * worse outcome than the button not existing. See the before-quit handler.
 */
let relaunchAfterQuit = false;
const extensionSafeFlag = '--disable-posnic-extensions';
let restartWithoutExtensions = false;
const extensionStartup = require('./extension-startup').createStartupGuard(app.getPath('userData'), {
  manual: process.argv.includes(extensionSafeFlag)
});
/* Set once the update IPC is wired. The quit handler needs it to ask whether a
   downloaded update should be applied as this process exits. */
let updateService = null;
const SHUTDOWN_TIMEOUTS = Object.freeze({
  backupScheduler: 1000,
  apiServer: 4000,
  mongoose: 4000,
  bundledMongoDB: 14000, // clean shutdown: admin command + wait for real exit
  total: 25000
});
const startupPerformance = {
  startedAt: Date.now(),
  mongoStartedAt: null,
  mongoReadyMs: null,
  apiModulesMs: null,
  databaseConnectMs: null,
  interfaceVisibleMs: null,
  summaryWritten: false
};
/*
 * Warm-boot marker. Deliberately NOT keyed on the app version any more: it
 * used to be `.startup-ready-<version>`, which forced the cold-boot experience
 * (visible loading window, slowest path) on the first launch after EVERY
 * update - the opposite of a seamless update. What actually makes a post-
 * update boot slow is the api-runtime re-extraction, and that is now keyed on
 * its own shipped fingerprint (api-runtime.js), so an update that does not
 * change the runtime boots warm. If extraction is needed after all, the
 * loading screen still appears via the reveal fallback with honest progress.
 */
const STARTUP_READY_FILE = path.join(app.getPath('userData'), '.startup-ready');

function focusPrimaryWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    pendingSecondInstanceFocus = true;
    return;
  }

  // During warm startup the window intentionally stays hidden until the
  // dashboard/login DOM is ready. Do not reveal an empty window.
  if (!mainWindow.webContents.getURL()) {
    pendingSecondInstanceFocus = true;
    return;
  }

  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  if (!mainWindow.isVisible()) {
    mainWindow.show();
  }

  mainWindow.setAlwaysOnTop(true);
  mainWindow.focus();
  mainWindow.setAlwaysOnTop(false);
  pendingSecondInstanceFocus = false;
  console.info('[Main] Existing Posnic window focused');
}

if (hasSingleInstanceLock) {
  app.on('second-instance', (_event, argv, workingDirectory, additionalData) => {
    /*
     * Not while closing. The other process is not a duplicate launch to be
     * turned away - it is somebody reopening the till, and it is already
     * waiting for this one to finish and let go. Focusing windows that are
     * hidden or half torn down would fight that, and could bring a dead window
     * back to the screen on the way out.
     */
    if (shutdownInProgress) {
      console.info('[Main] A launch arrived while closing; it will start once this one exits');
      return;
    }

    console.info('[Main] Duplicate launch prevented', {
      workingDirectory,
      requestedPid: additionalData?.pid,
      argumentsCount: Array.isArray(argv) ? argv.length : 0
    });
    global.__posnicStartHidden = false;
    focusPrimaryWindow();
    // Windows Jump List tasks arrive as args on the second instance
    const openArg = (argv || []).find((a) => a.startsWith('--open='));
    if (openArg) {
      const target = openArg.split('=')[1];
      if (target === 'hardware') openHardwareManager();
      else if (target === 'backup') openBackupManager();
      else if (target === 'update') openUpdateManager();
      else if (target === 'cloud') openCloudManager();
    }
  });
}

// Native right-click menus (cut/copy/paste) in every window - Electron
// ships without them, and their absence is the #1 "not a real app" tell.
app.on('web-contents-created', (_event, contents) => {
  contents.on('context-menu', (_e, params) => {
    const template = [];
    if (params.isEditable) {
      template.push(
        { role: 'cut', enabled: params.editFlags.canCut },
        { role: 'copy', enabled: params.editFlags.canCopy },
        { role: 'paste', enabled: params.editFlags.canPaste },
        { type: 'separator' },
        { role: 'selectAll' }
      );
    } else if (params.selectionText && params.selectionText.trim()) {
      template.push({ role: 'copy' });
    }
    if (template.length) {
      Menu.buildFromTemplate(template).popup();
    }
  });
});

function isWarmStartup() {
  return fs.existsSync(STARTUP_READY_FILE);
}

function rememberSuccessfulStartup() {
  try {
    fs.writeFileSync(STARTUP_READY_FILE, `${app.getVersion()} ${new Date().toISOString()}`);
    // Sweep the old per-version markers this file replaces, so userData does
    // not accumulate one stale .startup-ready-1.2.3 per release forever.
    for (const name of fs.readdirSync(app.getPath('userData'))) {
      if (name.startsWith('.startup-ready-')) {
        try { fs.unlinkSync(path.join(app.getPath('userData'), name)); } catch (e) { /* best effort */ }
      }
    }
  } catch (error) {
    console.warn('[Main] Could not save startup state:', error.message);
  }
}

function formatStartupDuration(durationMs) {
  if (!Number.isFinite(durationMs)) return 'not measured';
  if (durationMs < 1000) return `${Math.round(durationMs)}ms`;
  return `${(durationMs / 1000).toFixed(2)}s`;
}

function writeStartupPerformanceSummary(interfaceName) {
  if (startupPerformance.summaryWritten) return;

  startupPerformance.interfaceVisibleMs =
    Date.now() - startupPerformance.startedAt;
  startupPerformance.summaryWritten = true;

  console.info('[Startup Performance Summary]');
  console.info(
    `  MongoDB ready: ${formatStartupDuration(startupPerformance.mongoReadyMs)}`
  );
  console.info(
    `  API modules loaded: ${formatStartupDuration(startupPerformance.apiModulesMs)}`
  );
  console.info(
    `  Database connected: ${formatStartupDuration(startupPerformance.databaseConnectMs)}`
  );
  console.info(
    `  ${interfaceName} visible: ${formatStartupDuration(startupPerformance.interfaceVisibleMs)}`
  );
  console.info(
    `  Total startup: ${formatStartupDuration(startupPerformance.interfaceVisibleMs)}`
  );
}

function markInterfaceReady(interfaceName) {
  const normalized = String(interfaceName).toLowerCase();
  updateHealthStatus({
    status: 'ready',
    interface: 'ready',
    dashboard: normalized.includes('dashboard') ? 'ready' : 'not-active',
    login: normalized.includes('login') ? 'ready' : 'not-active',
    installationWizard: normalized.includes('installation wizard')
      ? 'ready'
      : 'not-active',
    lastReadyAt: new Date().toISOString(),
    startupPerformance: {
      mongodbMs: startupPerformance.mongoReadyMs,
      apiModulesMs: startupPerformance.apiModulesMs,
      databaseConnectMs: startupPerformance.databaseConnectMs,
      totalMs: startupPerformance.interfaceVisibleMs
    }
  });
}

function withTimeout(label, operation, timeoutMs) {
  return new Promise(resolve => {
    let settled = false;
    const startedAt = Date.now();
    const finish = (status, error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const durationMs = Date.now() - startedAt;

      if (status === 'timeout') {
        console.warn(`[Shutdown] ${label} timed out`, { timeoutMs, durationMs });
      } else if (status === 'error') {
        console.error(`[Shutdown] ${label} failed`, error);
      } else {
        console.info(`[Shutdown] ${label} completed`, { durationMs });
      }
      resolve({ label, status, durationMs });
    };

    const timer = setTimeout(() => finish('timeout'), timeoutMs);

    Promise.resolve()
      .then(operation)
      .then(() => finish('completed'))
      .catch(error => finish('error', error));
  });
}

function closeApiServer() {
  process.emit('posnic:api-shutdown');
  const server = global.apiServer || apiServer;
  if (!server || typeof server.close !== 'function') return Promise.resolve();

  return new Promise((resolve, reject) => {
    server.close(error => {
      if (error) reject(error);
      else resolve();
    });

    // Stop waiting for persistent keep-alive connections where supported.
    if (typeof server.closeIdleConnections === 'function') {
      server.closeIdleConnections();
    }
  });
}

/*
 * The shutdown, as a list, so it can be walked and counted.
 *
 * It was five `await withTimeout(...)` calls in a row, which is the same work
 * but cannot be reported on: nothing could say which step was running or how
 * many were left. Written this way, the progress on screen is generated from
 * the same list that does the work, so the two cannot disagree about what
 * Posnic is doing - a screen that says "closing the database" while something
 * else is happening would be worse than no screen.
 *
 * The labels are what a shopkeeper would call these things. "Bundled MongoDB
 * process" is what the log says, and the log is for us.
 */
function shutdownSteps() {
  return [
    {
      label: 'Backup scheduler',
      says:  'Stopping scheduled backups...',
      ms:    SHUTDOWN_TIMEOUTS.backupScheduler,
      run:   () => { if (backupManager) backupManager.stopScheduler(); },
    },
    {
      label: 'Sync agent',
      says:  'Stopping the sync agent...',
      ms:    SHUTDOWN_TIMEOUTS.backupScheduler,
      run:   () => nextProfile ? require('./cloud-local-reset').stopSync(syncAgentManager) : syncAgentManager?.stop(),
    },
    {
      label: 'Connectors',
      says:  'Stopping connectors...',
      ms:    SHUTDOWN_TIMEOUTS.backupScheduler,
      run:   () => connectorSupervisor?.stopAll(),
    },
    {
      label: 'API server',
      says:  'Finishing anything still in progress...',
      ms:    SHUTDOWN_TIMEOUTS.apiServer,
      run:   closeApiServer,
    },
    {
      label: 'MongoDB connection',
      says:  'Disconnecting from the database...',
      ms:    SHUTDOWN_TIMEOUTS.mongoose,
      run:   async () => {
        if (global.mongooseConnection) await global.mongooseConnection.close(false);
      },
    },
    {
      /* The long one, and the one that must not be interrupted: mongod is
         flushing its journal and checkpointing. Everything above it is
         milliseconds. */
      label: 'Bundled MongoDB process',
      says:  'Saving your data and closing the database safely...',
      ms:    SHUTDOWN_TIMEOUTS.bundledMongoDB,
      run:   async () => { if (mongoDBManager) await mongoDBManager.stop(); },
    },
  ];
}

/*
 * Make the application disappear, without ending it.
 *
 * hide() rather than destroy(): a destroyed window fires 'closed' handlers and
 * can re-enter the quit path, and there is nothing to gain from tearing down
 * renderers we are about to exit anyway. Hiding takes them off the screen and
 * out of the taskbar immediately, which is the whole point - the shop should
 * see the till close when they close it, not watch a frozen window for the ten
 * seconds mongod needs.
 */
function hideAllWindowsForQuit() {
  for (const win of BrowserWindow.getAllWindows()) {
    try {
      if (win.isDestroyed()) continue;
      win.setSkipTaskbar(true);
      win.hide();
    } catch (e) { /* one window failing must not stop the others */ }
  }
  try {
    if (process.platform === 'darwin' && app.dock) app.dock.hide();
  } catch (e) { /* not fatal */ }
}

async function performGracefulShutdown(onProgress) {
  const shutdownStartedAt = Date.now();
  console.info('[Shutdown] Graceful shutdown started');
  flushRepeatedWarningSummaries();

  const steps = shutdownSteps();
  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    /* Announced before it runs, not after: the step that takes ten seconds
       should be named while it is taking them. */
    if (onProgress) {
      try { onProgress(i, steps.length, step.says); } catch (e) { /* never stop a shutdown to draw */ }
    }
    const result = await withTimeout(step.label, step.run, nextProfile && step.label === 'Sync agent' ? 5000 : step.ms);
    if (nextProfile && result.status !== 'completed') {
      nextProfile = null;
      relaunchAfterQuit = false;
    }
  }
  if (onProgress) {
    try { onProgress(steps.length, steps.length, 'Closed safely.'); } catch (e) { /* as above */ }
  }

  console.info('[Shutdown] Graceful shutdown finished', {
    totalDurationMs: Date.now() - shutdownStartedAt
  });
  updateHealthStatus({
    status: 'stopped',
    api: 'stopped',
    mongodb: 'stopped',
    interface: 'closed',
    lastShutdown: new Date().toISOString()
  });
  flushRepeatedWarningSummaries();
}

function isExpectedNavigationAbort(error) {
  return error &&
    (error.code === 'ERR_ABORTED' || error.errno === -3);
}

/**
 * Run one scheduled job with no window, then quit.
 *
 * Deliberately does not reuse the normal startup path. That path builds
 * windows, a tray, a menu, hardware IPC and the API server, and a backup needs
 * none of them - it needs MongoDB running and the credentials to reach it.
 * Threading a headless flag through all of that would put a second set of
 * conditions into the code that starts a shop's till every morning, which is
 * the last place to add branches.
 *
 * Exit codes matter here: Task Scheduler records them, and a scheduler that
 * reports success for a backup that did not happen is worse than no scheduler.
 */
async function runScheduledTaskAndExit(taskName) {
  const started = Date.now();
  console.log(`[scheduled] ${taskName} starting`);

  let mongo = null;
  let code = 0;

  try {
    if (taskName !== 'backup') {
      throw new Error(`unknown scheduled task "${taskName}"`);
    }

    mongo = new MongoDBManager();
    if (mongo.checkBundledMongoExists()) {
      await mongo.start();
      console.log('[scheduled] database started');
    } else {
      console.log('[scheduled] no bundled database; using whatever is already running');
      mongo = null;
    }

    /*
     * The credentials, read the way the application reads them.
     *
     * Not via setup-mongodb.js: that runs from resources/, outside the asar,
     * and main.js cannot require it by a relative path. credentials-store is
     * the thing that actually knows how to decrypt the password - which works
     * here precisely because this is a real Electron process with safeStorage,
     * and would not from a plain script.
     *
     * It lives in resources/ rather than the asar, and is reached by an
     * absolute path, because setup-mongodb.js and the API also require it and
     * electron-builder will not put one file on both sides of the asar
     * boundary: listing it in extraResources removes it from the archive.
     */
    const store = require(
      app.isPackaged
        ? path.join(process.resourcesPath, 'credentials-store')
        : path.join(__dirname, 'credentials-store')
    );
    const userData = app.getPath('userData');
    const creds = store.read(
      [
        path.join(userData, '.mongodb-credentials.json'),
        path.join(__dirname, '.mongodb-credentials.json'),
      ],
      userData,
      safeStorage
    );

    if (creds && creds.uri) {
      process.env.MONGODB_URI = creds.uri;
    } else if (!process.env.MONGODB_URI) {
      /* No stored credentials: an install where MongoDB runs without
         authentication. The derived port still has to be right. */
      process.env.MONGODB_URI = `mongodb://127.0.0.1:${process.env.POSNIC_MONGO_PORT || 47017}/PosnicPro`;
    }

    const result = await getBackupManager().runBackup({
      force: true,
      _manual: true,
      reason: 'scheduled-task',
    });

    if (!result || result.success === false) {
      throw new Error(result && result.message ? result.message : 'backup reported failure');
    }
    console.log(`[scheduled] backup finished in ${Date.now() - started}ms`);
  } catch (error) {
    console.error(`[scheduled] ${taskName} failed: ${error.message}`);
    code = 1;
  } finally {
    if (mongo) {
      try {
        await mongo.stop();
        console.log('[scheduled] database stopped');
      } catch (stopError) {
        console.warn(`[scheduled] could not stop the database: ${stopError.message}`);
      }
    }
  }

  /* exit rather than quit: nothing is open to close, and quit would wait for
     window lifecycle events that will never arrive. */
  app.exit(code);
}

function loadPageAndReveal(url) {
  return new Promise((resolve, reject) => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      reject(new Error('Main window is not available'));
      return;
    }

    /* Tell the loading-screen timer to stand down: the real interface is on its
       way, and a loading screen shown now would abort this navigation. */
    global.__posnicInterfaceLoading = true;

    let settled = false;
    const reveal = () => {
      if (settled || !mainWindow || mainWindow.isDestroyed()) return;
      settled = true;
      cleanup();
      rememberSuccessfulStartup();
      if (!global.__posnicStartHidden && !mainWindow.isVisible()) mainWindow.show();
      if (!global.__posnicStartHidden) mainWindow.focus();
      if (pendingSecondInstanceFocus) focusPrimaryWindow();
      resolve();
    };
    const fail = (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame || settled || errorCode === -3) return;
      settled = true;
      cleanup();
      const error = new Error(`${errorDescription} (${errorCode}) loading '${validatedURL}'`);
      error.errno = errorCode;
      reject(error);
    };
    const cleanup = () => {
      clearTimeout(fallback);
      /* Cleared here rather than in reveal(), because every way out of this
         promise - revealed, failed, rejected - passes through cleanup, and a
         flag left set would suppress the loading screen for the rest of the
         session. */
      global.__posnicInterfaceLoading = false;
      if (!mainWindow || mainWindow.isDestroyed()) return;
      mainWindow.webContents.removeListener('dom-ready', revealIfCorrectPage);
      mainWindow.webContents.removeListener('did-fail-load', fail);
    };

    /*
     * dom-ready is enough to paint the application shell. Large dashboard
     * assets and data requests can continue after the user sees the window.
     *
     * But it has to be dom-ready for the page that was asked for. This listened
     * for any dom-ready at all, and the loading screen produces one: a timer
     * further down shows loading.html once startup passes 2.5 seconds, and that
     * aborts whatever navigation is in flight. When startup landed just the
     * wrong side of that line - 2.75s on the run that exposed it - the sequence
     * was:
     *
     *   loading.html replaces the dashboard navigation
     *   loading.html reaches dom-ready
     *   reveal fires and the promise resolves
     *   the log says "Dashboard visible" and "Saved login found"
     *   the till shows a spinner for ever
     *
     * The abort was invisible because did-fail-load ignores error -3, which is
     * exactly what an aborted navigation reports. So every signal said the
     * interface was ready while the user watched a progress ring.
     */
    const wantedPage = (() => {
      try {
        const u = new URL(url);
        return `${u.origin}${u.pathname}`;
      } catch {
        return url;
      }
    })();

    const isTheRequestedPage = () => {
      if (!mainWindow || mainWindow.isDestroyed()) return false;
      try {
        const current = new URL(mainWindow.webContents.getURL());
        return `${current.origin}${current.pathname}` === wantedPage;
      } catch {
        return false;
      }
    };

    const revealIfCorrectPage = () => {
      if (settled) return;
      /* Something else got here first - almost always the loading screen. Keep
         waiting: either the requested page arrives, or the fallback below shows
         whatever is on screen, so the user is never left with nothing. */
      if (!isTheRequestedPage()) return;
      reveal();
    };

    mainWindow.webContents.on('dom-ready', revealIfCorrectPage);
    mainWindow.webContents.on('did-fail-load', fail);

    /* The safety net. If the requested page never arrives, show what there is
       rather than hanging - and say so, because it means this race, or
       something like it, happened again. */
    const fallback = setTimeout(() => {
      if (settled) return;
      if (!isTheRequestedPage()) {
        const showing = mainWindow && !mainWindow.isDestroyed()
          ? mainWindow.webContents.getURL()
          : 'none';
        console.warn(`[Startup] ${url} did not load within 3s; showing ${showing} instead`);
      }
      reveal();
    }, 3000);

    mainWindow.loadURL(url).catch(error => {
      if (!isExpectedNavigationAbort(error) && !settled) {
        settled = true;
        cleanup();
        reject(error);
      }
    });
  });
}

const sendStartupProgress = require('./startup-progress').createStartupProgress();
function updateStartupStatus(stage, text, details, progress) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  sendStartupProgress(mainWindow.webContents, [stage, text, details, progress]);
}

// Startup-failure actions used by the loading screen's error state
ipcMain.handle('startup:retry', (event, mode) => {
  if (mode === 'without-extensions') {
    if (shutdownInProgress || !mainWindow || event.sender !== mainWindow.webContents ||
        event.senderFrame !== mainWindow.webContents.mainFrame) return false;
    const page = new URL(event.senderFrame.url);
    if (page.protocol !== 'file:' || !page.pathname.endsWith('/loading.html')) return false;
    restartWithoutExtensions = true;
    relaunchAfterQuit = true;
    app.quit();
    return true;
  }
  app.relaunch();
  app.exit(0);
});
ipcMain.handle('startup:open-log', () => shell.openPath(LOG_FILE));

// ---------------------------------------------------------------------------
// Posnic Cloud activation (used by the install wizard and the settings window)
// ---------------------------------------------------------------------------
const CLOUD_CONFIG_FILE = path.join(app.getPath('userData'), 'posnic-cloud.json');

/*
 * A stable identity for this machine, so re-activating replaces this till's
 * registration instead of adding another.
 *
 * The cloud gives every activation a fresh random device id, so reinstalling
 * used to leave the previous registration behind, still holding a working
 * token for the shop's data. Sending something stable lets the gateway retire
 * the old one.
 *
 * Stored in userData, which survives an uninstall by design, so the common
 * case - uninstall, reinstall, sign in again - is recognised as the same till.
 * A genuinely fresh machine gets a new id and registers separately, which is
 * correct: it is a different till.
 */
/*
 * A identifier for this computer that survives reinstalling the app.
 *
 * This used to be a random UUID kept in a file under app.getPath('userData') -
 * which is precisely the directory an uninstall removes. So the "stable" id was
 * regenerated by the very event it existed to survive: every reinstall produced
 * a new one, the gateway's de-duplication never matched, and one shop's single
 * PC accumulated twenty-two device registrations, each still holding a usable
 * token for that shop's data.
 *
 * A brand build changes userData as well (extraMetadata.name is the slug), so
 * rebranding a till had the same effect.
 *
 * So it is read from the operating system, which is where a machine identity
 * actually lives, and only cached locally. No new dependency: every platform
 * already exposes one.
 */
function osMachineId() {
  const { execFileSync } = require('child_process');
  const run = (cmd, args) =>
    execFileSync(cmd, args, { encoding: 'utf8', timeout: 5000, windowsHide: true });

  /* Read into a local rather than compared inline against process.platform.
     macos-chrome.test.js finds the window-chrome block by searching main.js for
     that comparison written out in full, and a second occurrence earlier in the
     file sent it to the wrong block - including, at one point, this comment
     describing the problem. Not writing it twice is cheaper than making the
     test cleverer about which match it wants. */
  const plat = process.platform;
  try {
    if (plat === 'win32') {
      /* Written at install time by Windows and unchanged by anything we do.
         Read via reg.exe rather than a native module so nothing has to be
         compiled or bundled per architecture. */
      const out = run('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid']);
      const m = out.match(/MachineGuid\s+REG_SZ\s+([0-9a-f-]{36})/i);
      if (m) return m[1].toLowerCase();
    } else if (plat === 'darwin') {
      const out = run('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice']);
      const m = out.match(/"IOPlatformUUID"\s*=\s*"([^"]+)"/);
      if (m) return m[1].toLowerCase();
    } else {
      for (const f of ['/etc/machine-id', '/var/lib/dbus/machine-id']) {
        try {
          const v = fs.readFileSync(f, 'utf8').trim();
          if (v) return v.toLowerCase();
        } catch (e) { /* try the next one */ }
      }
    }
  } catch (e) {
    /* A locked-down machine can refuse any of these. Not worth failing
       activation over - the fallback below is what happened before. */
    console.warn('[cloud] could not read a machine id from the system:', e.message);
  }
  return null;
}

function getMachineId() {
  if (runningProfile !== 'original') return runningProfile;
  const file = path.join(app.getPath('userData'), '.machine-id');

  /* The system's answer wins, every time. The cached file is only consulted
     when the system will not say - otherwise a machine that was once
     unreadable would keep its random id forever. */
  const fromOs = osMachineId();
  if (fromOs) {
    /* Namespaced, so what leaves this machine is not the raw hardware
       identifier: the same value is used by other software, and a shop's till
       has no business publishing it. Stable for the same input, which is all
       that is needed. */
    const id = require('crypto').createHash('sha256')
      .update('posnic-machine:' + fromOs).digest('hex').slice(0, 32);
    try { fs.writeFileSync(file, id, 'utf8'); } catch (e) { /* cache only */ }
    return id;
  }

  try {
    const existing = fs.readFileSync(file, 'utf8').trim();
    if (existing) return existing;
  } catch (e) { /* first run on this machine */ }

  const id = require('crypto').randomUUID();
  try {
    fs.writeFileSync(file, id, 'utf8');
  } catch (e) {
    // Unwritable userData is not worth failing activation over; the shop just
    // registers as a new till, which is what happened before this existed.
    console.warn('[cloud] could not persist machine id:', e.message);
  }
  return id;
}

let cloudConnectionBusy = false;

// A first assignment is not a live connection until both files exist. Only
// an explicit retry may use this private, fully written configuration.
const pendingConnection = CLOUD_CONFIG_FILE + '.pending';
function interruptedConnection() {
  if (fs.existsSync(CLOUD_CONFIG_FILE) || !fs.existsSync(pendingConnection)) return null;
  const file = path.join(app.getPath('userData'), 'cloud-shop-identity.json');
  const stat = fs.lstatSync(pendingConnection);
  if (!stat.isFile() || stat.size > 131072 || !fs.existsSync(file)) return null;
  const config = JSON.parse(fs.readFileSync(pendingConnection, 'utf8'));
  if (!config?.devicePolicy || config.localDb !== 'PosnicPro' ||
      Object.keys(config).some(key => !['gatewayUrl','deviceToken','deviceId','devicePolicy','localDb','statusPort'].includes(key))) return null;
  validateActivation(config, config.gatewayUrl);
  require('./replica-enrolment').verifySyncProfile(file, config);
  return config;
}
const { cloudLocalMongoUri } = require('./cloud-local-mongo');

async function connectCloudDevice(activation, base, recovering = false) {
  if (cloudConnectionBusy) return { ok: false, error: 'A cloud connection is already in progress.' };
  cloudConnectionBusy = true;

  try { return await connectVerifiedCloudDevice(activation, base, recovering); }
  catch (error) {
    if (error.code === 'LOCAL_SHOP_CONFLICT') return { ok: false, code: error.code, error: error.message };
    throw error;
  }
  finally { cloudConnectionBusy = false; }
}

async function connectVerifiedCloudDevice(activation, base, recovering) {
  const { deviceToken, deviceId, gatewayUrl } = validateActivation(activation, base);

  // Local installs enable MongoDB auth during setup; the agent must use
  // the same credentials. Fresh cloud-mode installs have no auth yet.
  const localUri = cloudLocalMongoUri(app);

  // Enrollment must never merge two shops. Staff login itself stays local;
  // this online check only runs when connecting or resuming cloud setup.
  const identityFile = path.join(app.getPath('userData'), 'cloud-shop-identity.json');
  // A fresh sign-in must never downgrade a partially restored managed till
  // to an unrestricted connection or consume an interrupted approval.
  const enrollment = require('./replica-enrolment');
  const hadAssignment = enrollment.managedAtStartup(identityFile, CLOUD_CONFIG_FILE);
  if (!recovering && (fs.existsSync(pendingConnection) ||
      (hadAssignment && (!fs.existsSync(identityFile) || !fs.existsSync(CLOUD_CONFIG_FILE))))) {
    throw Object.assign(new Error('This till has an incomplete connection. Resume setup or open a separate profile.'), {code:'LOCAL_SHOP_CONFLICT'});
  }
  const identityResponse = await fetch(`${gatewayUrl}/v1/device/identity`, {
    headers: { authorization: `Bearer ${deviceToken}` }, redirect: 'error', signal: AbortSignal.timeout(20_000),
  });
  if (!identityResponse.ok) throw new Error('Could not verify which cloud shop this device belongs to. Check your connection and retry.');
  const identity = await identityResponse.json();
  const devicePolicy = require('./replica-enrolment').verifyPolicy(activation, identity);
  if (hadAssignment && !devicePolicy) {
    throw Object.assign(new Error('The shop owner must confirm this till’s branch assignment.'), {code:'LOCAL_SHOP_CONFLICT'});
  }
  if (devicePolicy && devicePolicy.deviceType !== 'connected_desktop' && process.env.POSNIC_MANAGED_SERVER !== '1') {
    throw Object.assign(new Error('This assignment requires a branch server.'), {code:'LOCAL_SHOP_CONFLICT'});
  }
  const existingProfile = profiles.findConnection(gatewayUrl, identity.tenantDb);
  if (existingProfile) throw Object.assign(new Error('This shop is already on this computer. Open ' + existingProfile.name + ' from Shops on this computer.'), { code: 'LOCAL_SHOP_CONFLICT' });
  let savedTenant = null;
  try { savedTenant = JSON.parse(fs.readFileSync(identityFile, 'utf8')).tenantDb; }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const localClient = new (require('mongodb').MongoClient)(localUri, { serverSelectionTimeoutMS: 3000 });
  let verifiedIdentity;
  try {
    await localClient.connect();
    const db = localClient.db('PosnicPro');
    const branches = await db.collection('branches').find({}, { projection: { _id: 1 } }).toArray();
    const userCount = await db.collection('users').countDocuments();
    const businessCounts = await Promise.all(['items', 'sales', 'customers', 'purchases'].map(
      (name) => db.collection(name).countDocuments({}, { limit: 1 })
    ));
    verifiedIdentity = require('./cloud-shop-identity').assertSameShop({
      identity, savedTenant, localBranchIds: branches.map(branch => String(branch._id)), userCount,
      businessDataCount: businessCounts.reduce((sum, count) => sum + count, 0),
    });
    if (devicePolicy) {
      if (recovering) {
        if (!savedTenant || !await emptyReplica(db)) {
          throw Object.assign(new Error('This profile is no longer empty. Contact the shop owner before continuing.'), {code:'LOCAL_SHOP_CONFLICT'});
        }
        require('./replica-enrolment').verifyResume(interruptedConnection(), deviceId, devicePolicy);
      } else if (savedTenant) {
        const old = JSON.parse(fs.readFileSync(CLOUD_CONFIG_FILE, 'utf8'));
        require('./replica-enrolment').verifyResume(old, deviceId, devicePolicy);
      } else if (!await emptyReplica(db)) {
        throw Object.assign(new Error('Use an empty profile to download selected branches.'), {code:'LOCAL_SHOP_CONFLICT'});
      }
    }
    // First-download enrollment can run before the API starts. Repair the old
    // business-wide supplier constraint before the agent pulls branch copies.
    const migrationRoot = app.isPackaged ? process.resourcesPath : path.join(__dirname, '..');
    await require(path.join(migrationRoot, 'api/src/database/migrations/supplier-email-index'))
      .migrateSupplierEmailIndex(db);
  } finally { await localClient.close(); }
  const nextConfig = JSON.stringify({
    gatewayUrl,
    deviceToken,
    deviceId,
    ...(devicePolicy ? {devicePolicy} : {}),
    localDb: 'PosnicPro',
    statusPort: Number(process.env.SYNC_AGENT_PORT)
  }, null, 2);
  // Finish the private config write before claiming an empty profile. Leave
  // the prior connection intact until the shop binding has been verified.
  const firstAssignment = devicePolicy && !savedTenant;
  let staged = pendingConnection;
  if (recovering) {
    if (fs.readFileSync(pendingConnection,'utf8') !== JSON.stringify(activation, null, 2)) {
      throw Object.assign(new Error('Setup changed. Restart setup.'), {code:'LOCAL_SHOP_CONFLICT'});
    }
  } else {
    staged = CLOUD_CONFIG_FILE + '.' + require('node:crypto').randomUUID() + '.tmp';
    const fd = fs.openSync(staged, 'wx', 0o600);
    try {
      try {
        fs.writeFileSync(fd, nextConfig);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      if (firstAssignment) {
        fs.renameSync(staged, pendingConnection);
        staged = pendingConnection;
      }
    } catch (error) {
      fs.rmSync(staged, { force: true });
      throw error;
    }
  }
  let bound = false;
  try {
    require('./replica-enrolment').persistBinding(
      fs, identityFile, verifiedIdentity.tenantDb, deviceId, devicePolicy
    );
    bound = true;
    if (devicePolicy) process.env.POSNIC_MANAGED_PROFILE = identityFile;
    fs.renameSync(staged, CLOUD_CONFIG_FILE);
  } catch (error) {
    if (bound && staged === pendingConnection) {
      return {ok:false,canResume:true,error:'Could not finish saving this connection. Close other copies of Posnic and retry.'};
    }
    if (!recovering) fs.rmSync(staged, { force: true });
    throw error;
  }

  if (!syncAgentManager) syncAgentManager = new SyncAgentManager({ app, backup: runOwnerBackup });
  syncAgentManager.stop();
  syncAgentManager.stopped = false;
  try {
    const started = await syncAgentManager.start();
    if (!started) throw new Error('Cloud sync could not start. Please retry or contact support.');
  } catch (error) {
    return { ok: false, canResume: true, error: error.message || 'Cloud sync could not start. Please retry.' };
  }
  if (devicePolicy && devicePolicy.deviceType !== 'connected_desktop') {
    global.apiServer?.startTerminalListener?.();
  }
  console.log('[Cloud] Device activated:', deviceId);
  createMenu(); // refresh: local-only entries (e.g. Backup Manager) hide
  if (tray && tray.rebuildMenu) tray.rebuildMenu();
  refreshBrand().catch(() => {});  // white label, if this shop has one
  refreshLimits().catch(() => {}); // how many outlets they may run
  refreshCaptainDiscovery().catch(() => {});
  return { ok: true, deviceId };
}


ipcMain.handle('cloud:resume', async () => {
  try {
    const pending = interruptedConnection();
    if (pending) return await connectCloudDevice(pending, pending.gatewayUrl, true);
    const config = JSON.parse(fs.readFileSync(CLOUD_CONFIG_FILE, 'utf8'));
    return await connectCloudDevice(config, config.gatewayUrl);
  } catch (error) {
    return { ok: false, error: 'Could not resume cloud setup. Check your connection and retry. If this continues, contact the shop owner.' };
  }
});

ipcMain.handle('cloud:activate', async (_event, { serverUrl, email, password, waitForShopMs } = {}) => {
  try {
    if (!serverUrl || !email || !password) {
      return { ok: false, error: 'Server, email and password are required' };
    }
    const base = cloudServerUrl(String(serverUrl).trim());
    const deviceName = require('os').hostname();

    /*
     * An account created a moment ago has a shop that is still being built.
     *
     * Signing in normally must fail fast - somebody who mistyped a password
     * should be told so, not left watching a bar. But straight after creating
     * an account there is nothing wrong: the shop simply does not exist yet,
     * and the right behaviour is to wait for it. So the caller asks for that
     * explicitly, and only a wrong password still ends it immediately, since
     * no amount of waiting fixes that one.
     */
    const deadline = Date.now() + Math.max(0, Number(waitForShopMs) || 0);
    let response;
    for (;;) {
      response = await fetch(`${base}/v1/activate`, {
        method: 'POST', redirect: 'error',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password, deviceName, machineId: getMachineId() }),
        signal: AbortSignal.timeout(20_000)
      });
      if (response.ok || response.status === 401 || Date.now() >= deadline) break;
      await new Promise((r) => setTimeout(r, 5000));
    }
    if (!response.ok) {
      const msg = response.status === 401
        ? 'Invalid email or password'
        : (deadline > Date.now() - 1000 && waitForShopMs
          ? 'Your shop is still being set up. Please try again in a few minutes.'
          : `Cloud server error (${response.status})`);
      return { ok: false, error: msg };
    }
    return await connectCloudDevice(await response.json(), base);
  } catch (error) {
    console.error('[Cloud] Activation failed:', error.message);
    const friendly = /abort|fetch failed|ENOTFOUND|ECONNREFUSED/i.test(String(error.message))
      ? 'Could not reach the cloud server. Check the address and your internet connection.'
      : error.message;
    return { ok: false, error: friendly };
  }
});

/*
 * White label. The shop's logo and name come from the cloud and are cached
 * here, so changing a logo costs a relaunch rather than a reinstall. The API
 * reads this folder and serves the images on the stock logo paths.
 *
 * Never allowed to break startup: a shop with no branding, or no internet, or
 * a cloud that is down, simply keeps whatever it already had.
 */
const BRAND_DIR = path.join(app.getPath('userData'), 'brand');

/*
 * Frontend files applied after install, and the machinery to undo them.
 *
 * The public key is the whole security model: without it this refuses every
 * update rather than trusting them, so a build that ships without one is inert
 * rather than dangerous. Signing keys are generated per product and only the
 * public half is ever in the repository.
 */
const ASSET_PUBLIC_KEY_FILE = path.join(process.resourcesPath || __dirname, 'asset-signing-key.pub');
const assetUpdater = new AssetUpdater({
  updateGuard: () => require('./extension-update-policy').getExtensionUpdateHold(
    process.env.POSNIC_EXTENSIONS_ROOT || path.join(app.getPath('userData'), 'extensions')),
  root: path.join(app.getPath('userData'), 'assets'),
  baseline: path.join(process.resourcesPath || path.join(__dirname, '..'), 'frontend', 'public'),
  publicKey: (() => {
    try {
      return fs.existsSync(ASSET_PUBLIC_KEY_FILE)
        ? fs.readFileSync(ASSET_PUBLIC_KEY_FILE, 'utf8') : null;
    } catch (e) { return null; }
  })(),
  log: (m) => console.log(m),
});
const BRAND_FILE = path.join(BRAND_DIR, 'brand.json');

// Desktop workers and windows share one paired agent and its durable decision.
async function pairedCloudPaused() {
  if (!fs.existsSync(CLOUD_CONFIG_FILE)) return false;
  try {
    const response = await fetch(`http://127.0.0.1:${process.env.SYNC_AGENT_PORT}/cloud-access`, {
      signal: AbortSignal.timeout(1500)
    });
    if (response.status === 404) return false; // previous agent protocol
    return !response.ok || (await response.json()).cloudPaused !== false;
  } catch { return true; } // wait for this profile's agent to read its persisted state
}
async function observeCloudDenial(response) {
  if (response.status !== 403 || !fs.existsSync(CLOUD_CONFIG_FILE)) return;
  const body = await response.clone().json().catch(() => null);
  if (body?.code !== 'TRIAL_EXPIRED') return;
  await fetch(`http://127.0.0.1:${process.env.SYNC_AGENT_PORT}/verify-cloud-denial`, {
    method: 'POST', headers: { 'x-posnic-local': '1' }, signal: AbortSignal.timeout(12000)
  }).catch(() => {});
}
async function pairedFetch(url, options) {
  const response = await fetch(url, { ...options, redirect: 'error' });
  await observeCloudDenial(response);
  return response;
}
let captainDiscoveryBusy = false;
async function refreshCaptainDiscovery() {
  if (captainDiscoveryBusy) return;
  captainDiscoveryBusy = true;
  let client;
  try {
    let config;
    try { config = JSON.parse(fs.readFileSync(CLOUD_CONFIG_FILE, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return; throw error; }
    if (!config.gatewayUrl || !config.deviceToken || await pairedCloudPaused()) return;
    let savedTenant;
    try { savedTenant = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'cloud-shop-identity.json'), 'utf8')).tenantDb; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    client = new (require('mongodb').MongoClient)(cloudLocalMongoUri(app, config.localUri), { serverSelectionTimeoutMS: 3000 });
    await client.connect();
    await require('./cloud-captain-discovery').refresh({ config, savedTenant, db: client.db(config.localDb || 'PosnicPro'), fetchImpl: pairedFetch });
  } finally {
    try { if (client) await client.close(); }
    finally { captainDiscoveryBusy = false; }
  }
}

async function refreshBrand() {
  if (!fs.existsSync(CLOUD_CONFIG_FILE)) return;
  const cfg = JSON.parse(fs.readFileSync(CLOUD_CONFIG_FILE, 'utf8'));
  if (!cfg.gatewayUrl || !cfg.deviceToken || await pairedCloudPaused()) return;
  const base = String(cfg.gatewayUrl).replace(/\/+$/, '');
  const headers = { authorization: 'Bearer ' + cfg.deviceToken };

  const response = await pairedFetch(`${base}/v1/brand`, { headers, signal: AbortSignal.timeout(15_000) });
  if (!response.ok) return;                       // suspended, or an older gateway
  const brand = await response.json();

  fs.mkdirSync(BRAND_DIR, { recursive: true });
  const files = ['brand.json', 'brand-logo.png', 'brand-login-logo.png']
    .map((f) => path.join(BRAND_DIR, f));

  if (!brand.enabled) {
    for (const f of files) if (fs.existsSync(f)) fs.unlinkSync(f);
    console.log('[Brand] no white label for this shop');
    return;
  }

  let previous = {};
  try { previous = JSON.parse(fs.readFileSync(BRAND_FILE, 'utf8')); } catch (e) { /* first run */ }

  // Images are only re-fetched when the cloud says they changed.
  if (previous.version !== brand.version) {
    for (const [flag, which, file] of [
      [brand.hasLogo, 'app', 'brand-logo.png'],
      [brand.hasLoginLogo, 'login', 'brand-login-logo.png'],
    ]) {
      const target = path.join(BRAND_DIR, file);
      if (!flag) { if (fs.existsSync(target)) fs.unlinkSync(target); continue; }
      const img = await pairedFetch(`${base}/v1/brand/logo?which=${which}`, { headers, signal: AbortSignal.timeout(20_000) });
      if (!img.ok) continue;
      fs.writeFileSync(target, Buffer.from(await img.arrayBuffer()));
    }
  }

  fs.writeFileSync(BRAND_FILE, JSON.stringify(brand, null, 2));
  console.log(`[Brand] applied "${brand.name}"`);
}

/*
 * How many outlets this shop may run. Cached next to the brand so the API can
 * read it without a network call on every branch screen. A shop that has never
 * connected to the cloud has no file here and no limit, which is what the free
 * edition means.
 */
async function refreshLimits() {
  if (!fs.existsSync(CLOUD_CONFIG_FILE)) return;
  const cfg = JSON.parse(fs.readFileSync(CLOUD_CONFIG_FILE, 'utf8'));
  if (!cfg.gatewayUrl || !cfg.deviceToken || await pairedCloudPaused()) return;
  const base = String(cfg.gatewayUrl).replace(/\/+$/, '');

  const response = await pairedFetch(`${base}/v1/limits`, {
    headers: { authorization: 'Bearer ' + cfg.deviceToken },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) return;              // suspended, or an older gateway
  const limits = await response.json();
  fs.mkdirSync(BRAND_DIR, { recursive: true });
  fs.writeFileSync(path.join(BRAND_DIR, 'limits.json'), JSON.stringify(limits, null, 2));
  console.log(`[Limits] outlets: ${limits.branches ?? 'unlimited'} (${limits.source})`);
}

/*
 * The page telling the window what colour it just became.
 *
 * Called on every theme change and once on load, so the bar follows a theme
 * switched in Config without a restart.
 */
ipcMain.handle('theme:chrome', async (_event, theme) => applyWindowChrome(theme));

/*
 * What the settings windows ask for.
 *
 * Hardware Manager and friends are separate windows with their own stylesheets
 * and no sight of the app's, which is why they were fixed blue while the till
 * was dark. They read the palette the app last applied and dress themselves.
 */
/*
 * The title bar's buttons, now that the page draws them.
 *
 * close() honours the existing close handler, so it still hides to the tray and
 * still locks on the way out rather than quitting behind the shop's back.
 */
ipcMain.handle('window:minimize', async () => { if (mainWindow) mainWindow.minimize(); });
ipcMain.handle('window:maximize', async () => {
  if (!mainWindow) return;
  if (mainWindow.isMaximized()) mainWindow.unmaximize();
  else mainWindow.maximize();
});

/*
 * Whether the window is maximised, so the page can draw the right button.
 *
 * The title bar is drawn by the page, and its middle button was a fixed square
 * whatever the window was doing. Every other application on the machine shows
 * two overlapping squares once maximised, because that button then means
 * "restore", not "maximise" - so ours was telling the shop the wrong thing
 * about what the click would do.
 *
 * Asked for on load, and pushed on change, because a window can be maximised by
 * double-clicking the bar or by Windows snapping it - not only by this button.
 */
ipcMain.handle('window:is-maximized', async () => Boolean(mainWindow && mainWindow.isMaximized()));
ipcMain.handle('window:close', async () => { if (mainWindow) mainWindow.close(); });

ipcMain.handle('theme:palette', async () => {
  try {
    if (fs.existsSync(CHROME_FILE)) {
      const saved = JSON.parse(fs.readFileSync(CHROME_FILE, 'utf8'));
      if (saved && saved.palette) return saved.palette;
    }
  } catch (err) { /* the window falls back to its own colours */ }
  return null;
});

ipcMain.handle('cloud:status', async (_event, setupOnly) => {
  if (setupOnly === true) {
    try { return { interrupted: !!interruptedConnection() }; }
    catch { return { interrupted: false }; }
  }
  const connected = fs.existsSync(CLOUD_CONFIG_FILE);
  let sync = null;
  try {
    const response = await fetch(`http://127.0.0.1:${process.env.SYNC_AGENT_PORT}/status`, {
      signal: AbortSignal.timeout(2000)
    });
    if (response.ok) sync = await response.json();
  } catch (e) {
    // agent not running - connected but no live status
  }
  return { connected, sync, running: !!(syncAgentManager && syncAgentManager.child) };
});

ipcMain.handle('cloud:check-access', async () => {
  try {
    const response = await fetch(`http://127.0.0.1:${process.env.SYNC_AGENT_PORT}/check-cloud-access`, {
      method: 'POST', headers: { 'x-posnic-local': '1' }, signal: AbortSignal.timeout(12000)
    });
    return response.ok ? await response.json() : null;
  } catch { return null; }
});
ipcMain.handle('cloud:signup', () => shell.openExternal('https://www.posnic.com/cloud'));
ipcMain.handle('cloud:password-recovery', async () => {
  try {
    const config = JSON.parse(fs.readFileSync(CLOUD_CONFIG_FILE, 'utf8'));
    const identity = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'cloud-shop-identity.json'), 'utf8'));
    const url = await require('./cloud-login-recovery').recoveryAddress({ config, identity });
    if (!url) return { ok: false, error: 'This local shop is not connected to cloud. Use its offline recovery options.' };
    await shell.openExternal(url);
    return { ok: true };
  } catch (_) {
    return { ok: false, error: 'Could not open the linked cloud shop. Check your internet connection and cloud connection, then try again.' };
  }
});
ipcMain.handle('cloud:plans', () => shell.openExternal('https://www.posnic.com/pricing.html'));
/*
 * Pairing this till with a code, instead of the shop's password.
 *
 * A code is issued by somebody allowed to add a device, read out once, and
 * dead in ten minutes. That is a different thing from the owner's password,
 * which is shared with staff and never expires - and which, entered here,
 * currently downloads the whole business onto whatever machine asked.
 *
 * The gateway address is not asked for and never was: the reply carries where
 * this shop syncs, exactly as activation does.
 */
ipcMain.handle('cloud:pair', async (_event, { serverUrl, code, waitForShopMs } = {}) => {
  try {
    if (!code) return { ok: false, error: 'Enter the pairing code' };
    const base = cloudServerUrl(String(serverUrl || 'https://gateway.posnic.com').trim());
    const deadline = Date.now() + Math.max(0, Number(waitForShopMs) || 0);
    let response;
    for (;;) {
      response = await fetch(`${base}/v1/pairing/redeem`, {
        method: 'POST', redirect: 'error',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          code: String(code).trim(),
          deviceName: require('os').hostname(),
          machineId: getMachineId(),
        }),
        signal: AbortSignal.timeout(20_000),
      });
      /* A refused code is refused for good - it is single use and short
         lived, so retrying only burns the customer's ten minutes. */
      if (response.ok || response.status === 401 || Date.now() >= deadline) break;
      await new Promise((r) => setTimeout(r, 5000));
    }
    if (!response.ok) {
      let msg = `Cloud server error (${response.status})`;
      if (response.status === 401) {
        const b = await response.json().catch(() => ({}));
        msg = b.message || 'That code is not valid any more. Ask for a new one.';
      }
      return { ok: false, error: msg };
    }
    return await connectCloudDevice(await response.json(), base);
  } catch (e) {
    return { ok: false, error: 'Could not reach Posnic. Check the internet connection.' };
  }
});


/*
 * Opening an account without leaving the till.
 *
 * The old answer to "I do not have an account yet" was to open posnic.com in a
 * browser, which ends the installation: they sign up somewhere else, wait for
 * an email, and come back later if they come back at all. Somebody standing in
 * front of a machine they just installed should be able to finish on it.
 *
 * Only what a shopkeeper knows is asked - the shop's name, their name, an
 * email and a password. The web address is derived from the business name by
 * the server, which already does exactly that when the website omits one, and
 * the sync address was never a question here: the gateway decides it at
 * activation and hands it back.
 *
 * The spam check is kept. It is the same one-sum challenge the website uses,
 * and dropping it for anything claiming to be the installer would put an
 * unauthenticated create-a-shop call on the public internet, since the flag
 * saying "I am the desktop app" is trivially forged.
 */
const WEBSITE_API = process.env.POSNIC_WEBSITE_API || 'https://www.posnic.com';
async function emptyReplica(db) {
  const root = app.isPackaged ? process.resourcesPath : path.join(__dirname, '..');
  const {synced} = require(path.join(root, 'api/src/sync/collections.json'));
  return require('./replica-enrolment').isEmpty(db, Object.keys(synced));
}

async function freshReplicaCandidate() {
  if (fs.existsSync(CLOUD_CONFIG_FILE) || fs.existsSync(pendingConnection) ||
      fs.existsSync(path.join(app.getPath('userData'),'cloud-shop-identity.json'))) return false;
  let client;
  try {
    client = new (require('mongodb').MongoClient)(cloudLocalMongoUri(app), {serverSelectionTimeoutMS:2000});
    await client.connect();
    return await emptyReplica(client.db('PosnicPro'));
  } catch { return false; }
  finally { if (client) await client.close().catch(()=>{}); }
}

const browserCloudAuth = new (require('./browser-cloud-auth').BrowserCloudAuth)({
  website: WEBSITE_API,
  openExternal: (url) => shell.openExternal(url),
});
ipcMain.handle('cloud:authorize-browser', async (_event, { intent = 'login', serverUrl } = {}) => {
  try {
    const website = serverUrl ? cloudServerUrl(serverUrl) : WEBSITE_API;
    const activation = await browserCloudAuth.authorize({
      website, intent, machineId: getMachineId(), deviceName: require('os').hostname(),
      emptyReplica: (intent === 'login' || intent === 'signup') && await freshReplicaCandidate(),
    });
    // Return to the exact window that started approval, including first-run setup.
    // Focusing is best-effort and must never turn a valid authorization into a failure.
    try {
      const authorizationWindow = BrowserWindow.fromWebContents(_event.sender);
      if (authorizationWindow && !authorizationWindow.isDestroyed()) {
        if (authorizationWindow.isMinimized()) authorizationWindow.restore();
        authorizationWindow.show();
        authorizationWindow.focus();
        if (!authorizationWindow.isFocused()) authorizationWindow.flashFrame(true);
      }
    } catch (error) {
      console.warn('[Cloud] Could not foreground the authorization window:', error.message);
    }
    return await connectCloudDevice(activation, serverUrl ? cloudServerUrl(serverUrl) : 'https://gateway.posnic.com');
  } catch (error) {
    return { ok: false, error: /fetch failed|ENOTFOUND|abort/i.test(error.message)
      ? 'Could not reach Posnic Cloud. Check your internet connection and try again.' : error.message };
  }
});
ipcMain.handle('cloud:cancel-authorization', () => { browserCloudAuth.cancel(); return { ok: true }; });
ipcMain.handle('cloud:reopen-authorization', async () => {
  try { await browserCloudAuth.reopen(); return { ok: true }; }
  catch (error) { return { ok: false, error: error.message }; }
});

ipcMain.handle('cloud:captcha', async () => {
  try {
    const r = await fetch(`${WEBSITE_API}/api/captcha`, { headers: { accept: 'application/json' } });
    if (!r.ok) return { ok: false, error: `spam check unavailable (${r.status})` };
    return { ok: true, challenge: await r.json() };
  } catch (e) {
    return { ok: false, error: 'Could not reach Posnic. Check the internet connection.' };
  }
});

ipcMain.handle('cloud:create-account', async (_event, details = {}) => {
  const { name, businessName, email, password, captchaToken, captchaAnswer, phone } = details;
  if (!name || !businessName || !email || !password) {
    return { ok: false, error: 'Shop name, your name, email and password are required' };
  }
  if (String(password).length < 8) {
    return { ok: false, error: 'Password must be at least 8 characters' };
  }
  try {
    const r = await fetch(`${WEBSITE_API}/api/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        name, businessName, email, password, phone: phone || '',
        captchaToken, captchaAnswer,
        /* Start the shop now rather than on a click in an email nobody at this
           counter can reach. The address is still verified, in its own time. */
        startTrialNow: true,
        tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
      }),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, error: body.error || `Could not create the account (${r.status})` };
    if (body.trialStarted === false) {
      return { ok: false, error: 'The account was created but the shop could not be started. Please contact support.' };
    }
    return { ok: true, subdomain: body.subdomain, webUrl: body.webUrl };
  } catch (e) {
    return { ok: false, error: 'Could not reach Posnic. Check the internet connection.' };
  }
});

// Does the local database contain an actual business (post-download check)?
ipcMain.handle('cloud:check-data', async event => {
  try {
    const { MongoClient } = require('mongodb');
    const client = new MongoClient(cloudLocalMongoUri(app), { serverSelectionTimeoutMS: 3000 });
    let users, branches;
    try {
      await client.connect();
      const db = client.db('PosnicPro');
      users = await db.collection('users').countDocuments();
      branches = await db.collection('branches').countDocuments();
    } finally {
      await client.close();
    }
    // A downloaded shop opens login directly, without the local wizard's
    // load-page event. Empty accounts still need to create their shop.
    if (users > 0 && pendingExtensionStartup) {
      assertSetupPage(event);
      finishExtensionSetup();
    }
    return { ok: true, users, branches };
  } catch (error) {
    return { ok: false, error: error.message };
  }
});

/*
 * Connector runtime surface (I6 enable flow). The frontend's Integrations
 * screen mints the scoped token (it owns that flow already); THIS side only
 * stores the enable decision and supervises. The token is written to the
 * connector's config file, which is exactly as private as the rest of
 * userData - same trust level as the cloud device token beside it.
 */
const CONNECTOR_NAME_RE = /^[a-z][a-z0-9-]{1,40}$/;

ipcMain.handle('connectors:status', async () => {
  try {
    return { ok: true, connectors: connectorSupervisor ? connectorSupervisor.status() : [] };
  } catch (error) {
    return { ok: false, error: error.message, connectors: [] };
  }
});

ipcMain.handle('connectors:enable', async (event, payload) => {
  try {
    const { name, token, settings } = payload || {};
    if (!CONNECTOR_NAME_RE.test(String(name || ''))) {
      return { ok: false, error: 'Not a valid connector name' };
    }
    if (connectorSupervisor?.desktopGrants?.has(name)) return {ok:false,error:'Use the installed extension to manage this connection.'};
    if (typeof token !== 'string' || !token.startsWith('posnic_')) {
      return { ok: false, error: 'That does not look like a Posnic API token' };
    }
    if (!connectorSupervisor) return { ok: false, error: 'Connector runtime unavailable' };
    const file = path.join(app.getPath('userData'), 'connector-runtime', name + '.config.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({
      enabled: true,
      token,
      settings: settings && typeof settings === 'object' ? settings : {},
      enabledAt: new Date().toISOString(),
    }, null, 2));
    connectorSupervisor.restart(name);
    return { ok: true, connectors: connectorSupervisor.status() };
  } catch (error) {
    return { ok: false, error: error.message };
  }
});

ipcMain.handle('connectors:disable', async (event, payload) => {
  try {
    const { name } = payload || {};
    if (!CONNECTOR_NAME_RE.test(String(name || ''))) {
      return { ok: false, error: 'Not a valid connector name' };
    }
    if (!connectorSupervisor) return { ok: false, error: 'Connector runtime unavailable' };
    const file = path.join(app.getPath('userData'), 'connector-runtime', name + '.config.json');
    /* Keep the token so re-enabling does not force a fresh mint; enabled:false
       is the whole decision - no config match, no start. */
    let fd;
    try {
      fd = fs.openSync(file, 'r+');
      const cfg = JSON.parse(fs.readFileSync(fd, 'utf8'));
      const disabled = JSON.stringify({ ...cfg, enabled: false }, null, 2);
      fs.ftruncateSync(fd, 0);
      fs.writeFileSync(fd, disabled, 'utf8');
    } catch (e) {
      if (e.code !== 'ENOENT') fs.rmSync(file, { force: true });
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
    if(connectorSupervisor.desktopGrants?.has(name)){
      connectorSupervisor.registerDesktop(name,null);
      fs.writeFileSync(file,JSON.stringify({enabled:false}),{mode:0o600});
    }
    if (await connectorSupervisor.stop(name) === false)
      return { ok: false, error: 'Connector shutdown unconfirmed. Retry stop before restarting.' };
    return { ok: true, connectors: connectorSupervisor.status() };
  } catch (error) {
    return { ok: false, error: error.message };
  }
});

ipcMain.handle('cloud:disconnect', async () => {
  try {
    if (syncAgentManager) syncAgentManager.stop();
    if (fs.existsSync(CLOUD_CONFIG_FILE)) fs.unlinkSync(CLOUD_CONFIG_FILE);
    createMenu();
    if (tray && tray.rebuildMenu) tray.rebuildMenu();
    console.log('[Cloud] Device disconnected from cloud');
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error.message };
  }
});

// Desktop tools — lets the web UI open the same managers the File menu and
// tray expose (discoverability; menu/tray remain the crash-safe fallback).
ipcMain.handle('desktop:open', (_event, target) => {
  if (typeof target === 'string' && /^hardware:(receipt|cash|weight|scanner|kot|screen|sound|mobile)$/.test(target)) {
    openHardwareManager(target.split(':')[1]);
    return true;
  }
  if (['shop:print', 'shop:captainapp', 'shop:devices', 'shop:tableorder'].includes(target)) {
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    openAppSettings(target);
    return true;
  }
  switch (target) {
    case 'hardware': openHardwareManager(); break;
    case 'backup': openBackupManager(); break;
    case 'update': openUpdateManager(); break;
    case 'cloud': openCloudManager(); break;
    /* The viewer rather than the file. shell.openPath handed a 40,000 line
       log to whatever the machine associates with .log - Notepad on Windows,
       often nothing at all on Linux - which is not a thing a shopkeeper can
       use. openLogViewer keeps a way out to the folder. */
    case 'log': openLogViewer(); break;
    /*
     * ABOUT, REACHABLE WITHOUT KNOWING ABOUT THE ALT KEY.
     *
     * This window has held the version, the platform and the cloud it
     * syncs with for as long as it has existed, and it sat behind a menu
     * bar that is hidden by default. Owner: "i asked which version using.
     * now way to tell." The window was never the problem; the only route
     * to it was.
     */
    case 'about': openAboutWindow(); break;
    /* The renderer names an intent and this decides the address. Letting a page
       pass its own URL here would turn an allowlist into an open redirect for
       anything that can reach this channel. */
    case 'releases': shell.openExternal('https://github.com/Posnic/POS/releases'); break;
    /*
     * WHERE MORE VOICES COME FROM.
     *
     * Owner: "voice are as per system. if user can install more show the way
     * to do."
     *
     * The kitchen reads tickets with whatever voices Windows has, and a shop
     * that wants an Indian English voice has to add the language pack. The
     * note under the picker said so in words, which is a sentence somebody
     * reads and then does not know where to go.
     *
     * ms-settings:speech opens the page that installs them. It is a Windows
     * address and nothing else answers it, so the other platforms are sent to
     * the page that explains their own way; a button that does nothing on Mac
     * is worse than one that explains.
     */
    case 'voices':
      if (process.platform === 'win32') shell.openExternal('ms-settings:speech');
      else if (process.platform === 'darwin') shell.openExternal('x-apple.systempreferences:com.apple.preference.universalaccess?TextToSpeech');
      else shell.openExternal('https://www.posnic.com/help/kitchen-voices');
      break;
    default: return false;
  }
  return true;
});
ipcMain.handle('desktop:capabilities', () => ({
  desktop: true,
  /*
   * THE NUMBER A SHOP IS ASKED FOR ON THE TELEPHONE.
   *
   * Owner, after a customer reported a printing fault: "i asked which
   * version using. now way to tell."
   *
   * It was here all along and nowhere a shopkeeper could see it: Help >
   * About holds it, and that menu bar is hidden until somebody presses
   * Alt. This bridge is already called on every desktop start, so the
   * page can put the number on screen without a new round trip.
   */
  version: app.getVersion(),
  backup: true,
  cloudConnected: fs.existsSync(CLOUD_CONFIG_FILE)
}));

// Startup is an operating-system preference, shared by Settings and the shell.
ipcMain.handle('desktop:behaviour-get', () => ({
  supported: process.platform === 'win32' || process.platform === 'darwin',
  openAtLogin: (process.platform === 'win32' || process.platform === 'darwin')
    ? app.getLoginItemSettings().openAtLogin : false,
}));
ipcMain.handle('desktop:behaviour-save', (_event, patch) => {
  if (process.platform !== 'win32' && process.platform !== 'darwin') {
    return { success: false, error: 'Manage startup applications in your operating system settings.' };
  }
  if (!patch || typeof patch.openAtLogin !== 'boolean') {
    return { success: false, error: 'Choose whether to start Posnic at login.' };
  }
  app.setLoginItemSettings({ openAtLogin: patch.openAtLogin, args: ['--hidden'] });
  return { success: true };
});

function openAppSettings(section = 'app') {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.show();
  mainWindow.focus();
  mainWindow.webContents.send('desktop:navigate', section);
}

async function clearStartupBrowserCache() {
  try {
    await session.defaultSession.clearCache();
    await session.defaultSession.clearStorageData({
      storages: ['cachestorage']
    });
    console.log('[Main] Browser cache cleaned before startup');
  } catch (error) {
    console.warn('[Main] Browser cache cleanup skipped:', error.message);
  }
}

// Check if API server is ready
function waitForApiServer(callback, attempts = 0) {
  if (attempts === 0) {
    console.log('Waiting for API server to start...\n');
  }

  if (attempts >= 60) {
    console.error('\nERROR: API server failed to start after 60 attempts');
    console.error('Please check if MongoDB is running and accessible\n');
    return;
  }

  http.get(`http://localhost:${apiPort()}/api`, (res) => {
    if (res.statusCode === 200 || res.statusCode === 404) {
      console.log('\nAPI server is ready!');
      console.log(`API Endpoint: http://localhost:${apiPort()}/api\n`);
      callback();
    } else {
      setTimeout(() => waitForApiServer(callback, attempts + 1), 500);
    }
  }).on('error', () => {
    if (attempts === 0 || attempts % 10 === 0) {
      console.log(`Waiting for API server... (${attempts + 1}/60)`);
    }
    setTimeout(() => waitForApiServer(callback, attempts + 1), 500);
  });
}

// First successful launch shows progress. Later launches initialize in the
// background and reveal the window only when login/dashboard is ready.
function createWindow(showStartupLoader = !isWarmStartup()) {
  console.log('Creating Electron window...');

  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 1024,
    minHeight: 640,
    /*
     * Opened in the colours this shop chose, not in white.
     *
     * The window is painted by Windows before a single line of the app runs,
     * so a default here is a white flash on every launch of a dark till - and
     * the window controls stayed white permanently, which read as a light
     * application wearing a dark skin. Remembered from the last run, because
     * the renderer that knows the theme has not started yet.
     */
    backgroundColor: rememberedChrome().background,
    autoHideMenuBar: true, // clean chrome; menu on Alt, tools in tray + in-app
    icon: appIconPath(),
    /*
     * Hidden, and with no overlay at all.
     *
     * The OS title bar is whatever height Windows decides and shrinks when
     * maximised, which is why no stylesheet ever changed it. Hiding it and
     * letting Windows overlay only the buttons handed the height back - but
     * that overlay is a surface Windows paints its own way, so the strip showed
     * two shades however carefully it was handed one colour, and a shop
     * reported it three times.
     *
     * The page draws the buttons instead, in PosnicPro.js, so the strip is one
     * element with one background and there is nothing left to disagree.
     */
    /*
     * On macOS this leaves the traffic lights in place and removes only the
     * title strip - which is why the window had two sets of controls: Apple's
     * three circles top-left, and ours top-right, drawn by the page because
     * Windows needed them.
     *
     * hiddenInset keeps the single-colour strip the comment above is about and
     * insets the native buttons so they sit level with the bar rather than
     * crowding its edge. The page hides its own set - see the
     * window:native-controls flag below - so there is one way to close the
     * window, in the place a Mac user already looks for it.
     */
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
    /* Room for the traffic lights, so the page's own toolbar does not start
       underneath them. */
    ...(process.platform === 'darwin'
      ? { trafficLightPosition: { x: 14, y: (TITLEBAR_HEIGHT - 16) / 2 } }
      : {}),
    show: showStartupLoader && !global.__posnicStartHidden,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      /* sandbox and webSecurity match the main window. They were absent here,
         which made these the weakest renderers in the application. */
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      preload: path.join(__dirname, 'preload.js'),
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false
    }
  });

  /*
   * The splash goes as soon as there is a real window to look at.
   *
   * On 'show' rather than 'ready-to-show': a warm start creates the window
   * hidden and reveals it later, and taking the splash down at creation would
   * leave the screen empty again for the gap in between.
   *
   * The timeout is the backstop. If startup fails in a way that never shows a
   * window, a splash that sits there forever with a moving bar is a worse
   * failure than the one underneath it.
   */
  mainWindow.once('show', closeSplash);
  /* A cold start creates the window with show: true, so that event has
     already fired by the time this listener is attached. */
  if (mainWindow.isVisible()) closeSplash();
  setTimeout(closeSplash, 90 * 1000);

  /*
   * One set of window buttons on macOS, not two.
   *
   * The page draws minimise, maximise and close itself because Windows needed
   * that - see the titleBarStyle comment in createWindow. macOS keeps its own
   * traffic lights whatever the title bar style, so a Mac showed Apple's three
   * circles top-left and ours top-right, and neither looked like a mistake on
   * its own.
   *
   * Injected from here rather than changed in the page: the page is shared
   * with the browser build, where there is no native chrome to defer to and
   * its buttons are the only ones there are. A stylesheet applied only to this
   * window says "this window has native controls" without teaching the page
   * about operating systems.
   */
  if (process.platform === 'darwin') {
    const macChrome = `
      .posnic-window-controls { display: none !important; }
      /* Clear the traffic lights, which sit at the left of the same strip. */
      .posnic-titlebar, .posnic-topbar { padding-left: 78px !important; }
    `;
    const applyMacChrome = () => {
      mainWindow.webContents.insertCSS(macChrome).catch(() => { /* page gone */ });
    };
    /* Every navigation, not just the first: the till moves between pages and a
       stylesheet inserted once does not survive that. */
    mainWindow.webContents.on('dom-ready', applyMacChrome);
  }

  // Prevent "Not Responding" by responding to system events
  mainWindow.webContents.on('did-start-loading', () => {
    console.log('[Renderer] Main window started loading:', mainWindow.webContents.getURL());
  });

  mainWindow.webContents.on(
    'did-fail-load',
    (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (errorCode === -3) {
        console.log('[Renderer] Navigation replaced/aborted:', validatedURL);
        return;
      }
      console.error('[Renderer] Page load failed:', {
        errorCode,
        errorDescription,
        validatedURL,
        isMainFrame
      });
    }
  );

  mainWindow.webContents.on('preload-error', (_event, preloadPath, error) => {
    console.error('[Renderer] Preload script failed:', { preloadPath }, error);
  });

  mainWindow.webContents.on('did-finish-load', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    try {
      const page = new URL(mainWindow.webContents.getURL());
      if (page.origin === 'http://localhost:' + apiPort() &&
          ['/public/login.html', '/public/dashboard.html'].includes(page.pathname)) {
        extensionStartup.interfaceReady();
      }
    } catch { /* loading and recovery pages are not readiness signals */ }
  });

  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    if (!shutdownInProgress) extensionStartup.rendererFailed();
    console.error('[Renderer] Render process gone:', details);
  });

  mainWindow.webContents.on(
    'console-message',
    (event) => {
      const { level, message, lineNumber: line, sourceId } = event;
      if (level === 'warning' || level === 'error') {
        console.warn('[Renderer console]', { level, message, line, sourceId });
      }
    }
  );

  mainWindow.on('unresponsive', () => {
    extensionStartup.setResponsive(false);
    console.error('[Renderer] Main window became unresponsive', {
      url: mainWindow?.webContents?.getURL()
    });
  });

  mainWindow.on('responsive', () => {
    extensionStartup.setResponsive(true);
    console.log('[Renderer] Main window became responsive again');
  });

  // Close-to-tray (Slack behavior): X hides the window, the app and its
  // database keep running. Quit via tray or File menu performs the real
  // graceful shutdown.
  mainWindow.on('close', (event) => {
    if (shutdownInProgress) return; // real quit in progress - allow close
    event.preventDefault();

    /*
     * Lock on the way to the tray.
     *
     * Pressing X hides the window rather than quitting, so the page is never
     * reloaded and the lock that runs on load never gets a chance to. Somebody
     * stepping away and closing the till reasonably believes they have put it
     * away; without this anyone could restore it from the tray and carry on in
     * their session. The page ignores this when the shop has the lock off.
     */
    try { mainWindow.webContents.send('lock:now'); } catch (e) { /* window gone */ }

    mainWindow.hide();
    if (tray && !closeToTrayHintShown) {
      closeToTrayHintShown = true;
      try {
        tray.displayBalloon({
          title: 'Posnic is still running',
          content: 'Billing and sync continue in the background. Right-click this icon to open or quit.'
        });
      } catch (e) { /* balloon unsupported - fine */ }
    }
  });

  if (showStartupLoader) {
    mainWindow.loadFile('src/loading.html');
    console.log('Electron window created with loading screen\n');
  } else {
    console.log('Warm startup - checks running in background\n');

    /*
     * Do not stay invisible for a whole minute.
     *
     * A warm start keeps the window hidden and reveals it once login is
     * ready, which is fine when that takes a second. It does not: measured
     * startups here run 27 to 58 seconds, and every new build re-extracts the
     * dependency archive on top of that. All the shop sees in that time is a
     * tray icon, so the app looks like it failed to open - which is exactly
     * what it was reported as.
     *
     * If we are still hidden after a couple of seconds, show the loading
     * screen. Someone waiting on a progress bar is waiting; someone staring at
     * an empty desktop is filing a bug or double-clicking again.
     */
    setTimeout(() => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      if (mainWindow.isVisible() || global.__posnicStartHidden) return;

      /*
       * Not if the real interface is already on its way.
       *
       * The only guard here was isVisible(), and a page that is loading is not
       * yet visible - so when startup finished at almost exactly this timeout,
       * loading.html aborted the dashboard navigation, satisfied the dom-ready
       * that loadPageAndReveal was waiting for, and left the till showing a
       * spinner while every log line claimed success.
       *
       * loadPageAndReveal sets this before it navigates. If it is set, the
       * interface is seconds away and the loading screen would only get in
       * front of it.
       */
      if (global.__posnicInterfaceLoading) {
        console.log('Startup is taking a moment, but the interface is already loading');
        return;
      }

      mainWindow.loadFile('src/loading.html').catch(() => {});
      mainWindow.show();
      console.log('Startup is taking a moment; showing the loading screen');
    }, 2500);
  }

  // Initialize update system (production-only, electron-updater based)
  const { setupUpdateIPC } = require('./update-integration');
  /* Kept so the quit handler can ask whether an update is waiting. */
  updateService = setupUpdateIPC({
    extensionRoots: () => [...new Set([
      ...profiles.state.shops.map(shop => path.join(profiles.directory(shop.id), 'extensions')),
      ...(process.env.POSNIC_EXTENSIONS_ROOT ? [process.env.POSNIC_EXTENSIONS_ROOT] : [])
    ])],
    beforeInstall: async () => {
      const result = await getBackupManager().runBackup({
        force: true,
        _manual: true,
        reason: 'before-update-install'
      });

      if (!result || !result.success) {
        throw new Error(result?.error || 'Backup failed before update install');
      }

      return result;
    },

    /* So the Updates window can offer "go back" beside the button that applied
       the update, rather than only from a menu a shopkeeper never opens. */
    assetUpdater,
  });

  // Make updateMenuBadge available globally for UpdateService
  global.updateMenuBadge = updateMenuBadge;

  // Handle new window requests - allow downloads but prevent empty windows
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    // For PDF URLs, trigger download and prevent window
    if (url.includes('Pdf') || url.includes('pdf') || url.includes('PDF')) {
      // Download the file using Electron's download manager
      mainWindow.webContents.downloadURL(url);
      return { action: 'deny' };
    }

    let parsed = null;
    try { parsed = new URL(url); } catch (e) { parsed = null; }
    const isLocalApp =
      parsed && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');

    // Internal app pages opened with target="_blank" (Customer Display,
    // Catalog Display, etc.) must open as a real second window pointing at
    // the bundled server instead of being blocked.
    if (isLocalApp) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 1024,
          height: 768,
          autoHideMenuBar: true,
          webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
            webSecurity: true,
            allowRunningInsecureContent: false,
            preload: path.join(__dirname, 'preload.js')
          }
        }
      };
    }

    // Any genuinely external link opens in the user's default browser.
    if (parsed && (parsed.protocol === 'http:' || parsed.protocol === 'https:')) {
      shell.openExternal(url);
    }

    // Deny other popup windows
    return { action: 'deny' };
  });

  /*
   * Deny every permission, and every navigation away from our own pages.
   *
   * Neither of these existed. Electron's default is to hand a permission
   * request straight to Chromium's own logic, which for a desktop application
   * means a page could ask for the camera, the microphone, geolocation,
   * notifications or clipboard-read and get them - and the pages loaded here
   * include a legacy frontend served with 'unsafe-eval' in its CSP.
   *
   * A point of sale needs none of them. Printing goes through IPC to the main
   * process; it is not a browser permission.
   */
  const ALLOWED_PERMISSIONS = new Set([
    /* Fullscreen: the customer display uses it, and it grants no access to
       anything. */
    'fullscreen',
    /* Clipboard and notifications: a copy button or a toast is ordinary POS
       behaviour, and a library may reach for the permissioned API rather than
       document.execCommand. Neither can read anything the page cannot. */
    'clipboard-read',
    'clipboard-sanitized-write',
    'notifications',
    'pointerLock',
  ]);

  /*
   * What is deliberately NOT on that list: camera, microphone, geolocation,
   * display-capture, serial, usb, hid, midi and idle-detection. A point of sale
   * grants microphone only to the enabled Kitchen Sound page below. The scale and printer are driven from the main
   * process through IPC rather than through the Web Serial API - denying
   * 'serial' here does not touch them.
   *
   * Every refusal is logged with its name, so if some page turns out to need
   * one, it says so in app.log rather than failing silently.
   */

  function kitchenAudioPermission(webContents, permission, details = {}) {
    try {
      const url = new URL(webContents.getURL());
      if (url.protocol !== 'file:') return false;
      if (details.isMainFrame === false) return false;
      if (details.requestingUrl && new URL(details.requestingUrl).pathname !== url.pathname) return false;
      const file = require('url').fileURLToPath(url);
      const hardware = file === path.join(__dirname, 'hardware-manager.html');
      const player = file === path.join(__dirname, 'kitchen-audio.html');
      if (permission === 'speaker-selection') return hardware || player;
      if (permission === 'media' && hardware && kitchenAnnounce.settings().talkEnabled) {
        return details.mediaType === 'audio' || (Array.isArray(details.mediaTypes) && details.mediaTypes.length === 1 && details.mediaTypes[0] === 'audio');
      }
    } catch (e) { /* deny */ }
    return false;
  }

  mainWindow.webContents.session.setPermissionRequestHandler(
    (webContents, permission, callback, details) => {
      const allowed = ALLOWED_PERMISSIONS.has(permission) || kitchenAudioPermission(webContents, permission, details);
      if (!allowed) {
        console.log(`[Security] denied permission request: ${permission}`);
      }
      callback(allowed);
    }
  );

  /* The synchronous sibling. Some permissions are checked rather than
     requested, and a handler that only covers the asynchronous path leaves
     those at Chromium's default. */
  mainWindow.webContents.session.setPermissionCheckHandler(
    (webContents, permission, requestingOrigin, details) => ALLOWED_PERMISSIONS.has(permission) || kitchenAudioPermission(webContents, permission, details)
  );

  /*
   * Top-level navigation may only go to pages this application serves. Without
   * this, one crafted link - or one injected script in a frontend that allows
   * inline JavaScript - can move the main window to a remote origin while
   * keeping the preload bridge alive.
   */
  mainWindow.webContents.on('will-navigate', (event, url) => {
    let parsed = null;
    try { parsed = new URL(url); } catch { parsed = null; }

    /* Any loopback port, not only the API's. A second local port - a customer
       display, a catalog window - is ordinary, and pinning this to one port
       would break it for no security gain: anything already running on this
       machine's loopback interface can reach the API anyway. */
    const local =
      parsed &&
      ((parsed.protocol === 'http:' &&
        (parsed.hostname === 'localhost' ||
          parsed.hostname === '127.0.0.1' ||
          parsed.hostname === '[::1]')) ||
        isPackagedPage(parsed));

    if (!local) {
      console.log(`[Security] blocked navigation to ${url}`);
      event.preventDefault();
      /* Somewhere to go is better than a dead click: send it to the browser,
         which is where an external link belonged in the first place. */
      if (parsed && (parsed.protocol === 'https:' || parsed.protocol === 'http:')) {
        shell.openExternal(url).catch(() => {});
      }
    }
  });

  /* Attaching a webview would create a renderer this file never configured. */
  mainWindow.webContents.on('will-attach-webview', (event) => {
    console.log('[Security] blocked a webview attachment');
    event.preventDefault();
  });

  // Handle downloads - show save dialog
  mainWindow.webContents.session.on('will-download', (event, item, webContents) => {
    // Let Chromium own the asynchronous chooser. A synchronous dialog here
    // blocks the embedded Captain API and KOT polling until somebody closes it.
    const filename = item.getFilename ? item.getFilename() : path.basename(item.getURL());
    const defaultPath = path.join(app.getPath('downloads'), filename || 'download');
    const ext = path.extname(filename || '').replace('.', '');
    const filters = ext
      ? [
          { name: `${ext.toUpperCase()} files`, extensions: [ext] },
          { name: 'All files', extensions: ['*'] }
        ]
      : [{ name: 'All files', extensions: ['*'] }];

    item.setSaveDialogOptions({
      title: 'Save file',
      defaultPath,
      buttonLabel: 'Save',
      filters
    });

    item.on('updated', (evt, state) => {
      if (state === 'interrupted') {
        console.warn('Download interrupted:', filename);
      }
    });

    item.once('done', (evt, state) => {
      if (state === 'completed') {
        console.log('Download completed:', item.getSavePath());
      } else {
        console.error('Download failed:', state);
      }
    });
  });

  // Chromium does not show its normal beforeunload prompt inside Electron.
  // Surface an explicit native warning for protected unsaved forms instead.
  mainWindow.webContents.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(mainWindow, {
      type: 'warning',
      buttons: ['Stay', 'Leave'],
      defaultId: 0,
      cancelId: 0,
      title: 'Unsaved Changes',
      message: 'You have unsaved changes.',
      detail: 'Leave this page without saving your changes?',
      noLink: true,
    });
    if (choice === 1) {
      // In Electron, preventDefault here means ignore the renderer's block
      // and allow the requested close/navigation to continue.
      event.preventDefault();
    }
  });

  /*
   * Tell the page whenever the window is maximised or restored.
   *
   * Not only when its own button is pressed: double-clicking the title bar, the
   * Windows snap gesture and Win+Up all do it too, and a button that only knew
   * about its own clicks would go out of step the first time a shop used any of
   * them.
   */
  for (const [event, maximized] of [['maximize', true], ['unmaximize', false]]) {
    mainWindow.on(event, () => {
      try {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('window:maximize-changed', maximized);
        }
      } catch (e) { /* the page will ask again on its next load */ }
    });
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// Redirect to installation wizard for first time setup
async function redirectToWizard() {
  if (mainWindow) {
    // Use the current display's usable area (already adjusted for Windows DPI
    // scaling and taskbar), rather than leaving setup in the fixed 800px shell.
    if (!mainWindow.isMaximized()) {
      const area = electron.screen.getDisplayMatching(mainWindow.getBounds()).workArea;
      const width = Math.min(1200, area.width - 24);
      const height = Math.min(960, area.height - 24);
      mainWindow.setMinimumSize(Math.min(760, width), Math.min(540, height));
      mainWindow.setBounds({ x: area.x + Math.floor((area.width - width) / 2),
        y: area.y + Math.floor((area.height - height) / 2), width, height });
    }
    await mainWindow.loadFile('src/install-wizard.html');
    if (!mainWindow.isVisible()) mainWindow.show();
    mainWindow.focus();
    writeStartupPerformanceSummary('Installation wizard');
    markInterfaceReady('Installation wizard');
    extensionStartup.interfaceReady();
    console.log('Redirected to installation wizard\n');

    // Print setup message
    console.log('=======================================================');
    console.log('   FIRST TIME SETUP - INSTALLATION WIZARD');
    console.log('=======================================================');
    console.log(`Server:          http://localhost:${apiPort()}`);
    console.log(`  - API Endpoint:  http://localhost:${apiPort()}/api`);
    console.log('Please complete the installation wizard to continue');
    console.log('=======================================================\n');
  }
}

// Redirect to login page when server is ready
async function redirectToLogin() {
  if (mainWindow) {
    const origin = `http://localhost:${apiPort()}`;
    // Refresh credentials before trusting either a remembered session or a
    // typed password. The API skips this for standalone Community shops.
    await require('./startup-auth').refreshUsersBeforeLogin(origin);
    const cookies = await session.defaultSession.cookies.get({ url: origin });
    const hasSavedCookie = hasUnexpiredAuthCookie(cookies);
    const hasSavedLogin = hasSavedCookie
      ? await validateSavedLogin(origin, cookies)
      : false;

    if (hasSavedCookie && hasSavedLogin === false) {
      console.warn('[Auth] Saved login is no longer valid; clearing stale session');
      await clearStaleLogin(session.defaultSession.cookies, origin, console);
    }

    const targetUrl = hasSavedLogin
      ? `${origin}/public/dashboard.html#/dashboard`
      : `${origin}/public/login.html`;

    await loadPageAndReveal(targetUrl);
    if (hasSavedLogin === false) {
      require('./startup-progress').clearLoginRenderer(mainWindow.webContents, targetUrl, console);
    }
    writeStartupPerformanceSummary(hasSavedLogin ? 'Dashboard' : 'Login');
    markInterfaceReady(hasSavedLogin ? 'Dashboard' : 'Login');
    console.log(hasSavedLogin
      ? 'Saved login found - redirected directly to dashboard\n'
      : 'Redirected to login page\n');

    // Start backup scheduler now that everything is ready
    try {
      const mgr = getBackupManager();
      const config = mgr.loadConfig();
      if (config.enabled) {
        mgr.startScheduler();
        console.log('📦 Backup scheduler started');
      } else {
        console.log('📦 Backup scheduler disabled in config');
      }
    } catch (e) {
      console.error('Failed to start backup scheduler:', e.message);
    }

    // Print success message
    console.log('=======================================================');
    console.log('   APPLICATION STARTED SUCCESSFULLY!');
    console.log('=======================================================');
    console.log(`Server:          http://localhost:${apiPort()}`);
    console.log(`  - API Endpoint:  http://localhost:${apiPort()}/api`);
    console.log(`  - web:      http://localhost:${apiPort()}/public/login.html`);
    console.log('Database:        PosnicPro');
    console.log('=======================================================\n');
  }
}

// Stop servers
function stopServers() {
  console.log('\nStopping servers...');
  if (apiServer && apiServer.close) {
    apiServer.close(() => {
      console.log('Server stopped');
    });
  }
}

// Global variable to track update status for menu badge
let _updateMenuStatus = {
  available: false,
  downloaded: false,
  version: null
};

// Create application menu
function createMenu() {
  const template = [
    {
      label: 'File',
      submenu: [
        { label: 'Shops on this computer', click: openShopProfiles },
        { label: 'App Settings', click: () => openAppSettings('app') },
        { type: 'separator' },
        {
          label: 'Hardware Manager',
          accelerator: 'CmdOrCtrl+H',
          click: () => {
            openHardwareManager();
          }
        },
        // A connected desktop still holds local data and unsent work. Backups
        // remain available when cloud access expires or the network is down.
        {
          label: 'Backup Manager',
          accelerator: 'CmdOrCtrl+B',
          click: () => {
            openBackupManager();
          }
        },
        {
          label: getUpdateMenuLabel(),
          accelerator: 'CmdOrCtrl+U',
          click: () => {
            openUpdateManager();
          }
        },
        {
          label: 'Posnic Cloud...',
          click: () => {
            openCloudManager();
          }
        },
        // Cache, sign-out, DevTools and the reset now live under Maintenance,
        // together, rather than scattered down File where nobody found them.
        { type: 'separator' },
        {
          label: 'Reload',
          accelerator: 'CmdOrCtrl+R',
          click: (item, focusedWindow) => {
            if (focusedWindow) focusedWindow.reload();
          }
        },
        { type: 'separator' },
        {
          label: 'Exit',
          accelerator: 'Alt+F4',
          click: () => {
            app.quit();
          }
        }
      ]
    },
    {
      label: 'View',
      submenu: [
        {
          label: 'Reload',
          accelerator: 'F5',
          click: (item, focusedWindow) => {
            if (focusedWindow) focusedWindow.reload();
          }
        },
        {
          label: 'Toggle Full Screen',
          accelerator: 'F11',
          click: (item, focusedWindow) => {
            if (focusedWindow) {
              focusedWindow.setFullScreen(!focusedWindow.isFullScreen());
            }
          }
        }
      ]
    },
    {
      /*
       * Maintenance lives in the shell, not in a page.
       *
       * Every item here is for the case where the app itself is misbehaving -
       * a stuck cache, a window dragged off a screen that is no longer
       * attached, a log somebody needs to send. A page inside the app cannot
       * be relied on to open at exactly the moment these are wanted.
       */
      label: 'Maintenance',
      submenu: [
        {
          label: 'Clear Cache',
          click: () => { clearHistoryAndCache(); }
        },
        {
          label: 'Clear Cookies && Sign-in',
          click: () => { clearCookiesAndStorage(); }
        },
        { type: 'separator' },
        {
          label: 'Open Log Folder',
          click: () => { openLogFolder(); }
        },
        {
          label: 'Copy Diagnostics',
          click: () => {
            const { clipboard, dialog } = require('electron');
            clipboard.writeText(JSON.stringify(collectDiagnostics(), null, 2));
            dialog.showMessageBox(mainWindow, {
              type: 'info',
              title: 'Diagnostics Copied',
              message: 'System information copied to the clipboard.',
              detail: 'Paste it into your support message. It contains the app '
                + 'version, this machine\'s details and its device id - no sales, '
                + 'customer or item data.',
            });
          }
        },
        {
          /*
           * One file to attach to a support message.
           *
           * The alternative is asking a shopkeeper to find %APPDATA%, copy a
           * log, and separately describe their version and platform. This is
           * the offline half of reporting a problem: it works with no cloud
           * account and no network, and the shop can read the file before
           * sending it, which is the honest way to ask for someone's logs.
           */
          label: 'Save Support Bundle...',
          click: async () => {
            const { dialog } = require('electron');
            const stamp = new Date().toISOString().replace(/[:.]/g, '-');
            const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
              title: 'Save Support Bundle',
              defaultPath: path.join(app.getPath('desktop'), `support-${stamp}.txt`),
              filters: [{ name: 'Text', extensions: ['txt'] }],
            });
            if (canceled || !filePath) return;
            try {
              const body = '=== SYSTEM INFORMATION ===\n'
                + JSON.stringify(collectDiagnostics(), null, 2)
                + '\n\n=== APPLICATION LOG (most recent) ===\n'
                + tailLog();
              fs.writeFileSync(filePath, body, 'utf8');
              require('electron').shell.showItemInFolder(filePath);
            } catch (e) {
              dialog.showErrorBox('Could not save', e.message);
            }
          }
        },
        {
          label: 'Toggle DevTools',
          accelerator: 'CmdOrCtrl+Shift+I',
          click: (item, focusedWindow) => {
            if (focusedWindow) focusedWindow.webContents.toggleDevTools();
          }
        },
        { type: 'separator' },
        {
          /*
           * Undo the last update, without needing a network.
           *
           * A pointer move and a restart. The machine most likely to need this
           * is the one that cannot reach us, so it must not depend on being
           * able to download anything.
           */
          label: 'Revert Last Update',
          click: async () => {
            const { dialog } = require('electron');
            const status = assetUpdater.status();
            if (!status.active) {
              dialog.showMessageBox(mainWindow, {
                type: 'info',
                title: 'Nothing to Revert',
                message: 'This installation is running the version it was installed with.',
              });
              return;
            }
            const target = status.previous || 'the installed version';
            const answer = await dialog.showMessageBox(mainWindow, {
              type: 'warning',
              buttons: ['Revert & Restart', 'Cancel'],
              defaultId: 1,
              title: 'Revert Last Update',
              message: `Go back to ${target}?`,
              detail: `Currently running ${status.active}.\n\n`
                + 'Only the application files change. Sales, items, customers '
                + 'and settings are not touched.',
            });
            if (answer.response !== 0) return;
            const result = assetUpdater.revert();
            if (!result.ok) {
              dialog.showErrorBox('Could not revert', result.reason || 'unknown');
              return;
            }
            app.relaunch();
            app.exit(0);
          }
        },
        {
          label: 'Reset Window Size && Position',
          click: () => { resetWindowState(); }
        },
        {
          label: 'Remove Account && Reset Installation',
          click: () => { confirmFullAccountRemoval(); }
        }
      ]
    },
    {
      label: 'Help',
      submenu: [
        {
          label: 'Contact Support…',
          click: () => { openSupportRequest(); }
        },
        { label: 'Support diagnostics…', click: () => supportDiagnostics.open() },
        {
          /* The first thing support asks for, so it is one click from the
             menu bar rather than a path somebody has to be talked through. */
          label: 'View Application Log',
          click: () => { openLogViewer(); }
        },
        { type: 'separator' },
        {
          label: 'About',
          click: () => { openAboutWindow(); }
        }
      ]
    }
  ];

  // Keep the independent tools available when the page fails, in one place.
  const fileMenu = template.find(item => item.label === 'File');
  const recoveryMenu = template.find(item => item.label === 'Maintenance');
  const recoveryItems = fileMenu.submenu.filter(item => item.label && !['App Settings', 'Exit'].includes(item.label));
  fileMenu.submenu = fileMenu.submenu.filter(item => ['App Settings', 'Exit'].includes(item.label));
  recoveryMenu.label = 'Help && Recovery';
  recoveryMenu.submenu.unshift(...recoveryItems, { type: 'separator' });
  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
}

// Get dynamic label for Software Updates menu item
function getUpdateMenuLabel() {
  if (_updateMenuStatus.downloaded) {
    return `Software Updates  🔄 Restart to Update`;
  } else if (_updateMenuStatus.available) {
    return `Software Updates  🔴 New Version Available`;
  } else {
    return 'Software Updates';
  }
}

// Update menu when update status changes
function updateMenuBadge(status) {
  _updateMenuStatus.available = (status === 'available' || status === 'downloading' || status === 'downloaded');
  _updateMenuStatus.downloaded = (status === 'downloaded');

  // Recreate menu with new badge
  createMenu();
}

/* ------------------------------------------------------------------ *
 * Window chrome that follows the shop's theme
 *
 * The title bar is drawn by Windows, before the app has run, so it cannot ask
 * the page what colour to be. It is told after each theme change and remembers
 * the answer for next launch - which is why a dark till now opens dark instead
 * of flashing white and then settling.
 * ------------------------------------------------------------------ */

const CHROME_FILE = path.join(app.getPath('userData'), 'window-chrome.json');
const { chromeFor, CHROME_FALLBACK } = require('./window-chrome');

function rememberedChrome() {
  try {
    if (fs.existsSync(CHROME_FILE)) {
      const saved = JSON.parse(fs.readFileSync(CHROME_FILE, 'utf8'));
      if (saved && saved.color && saved.symbolColor) {
        return { ...CHROME_FALLBACK, ...saved };
      }
    }
  } catch (err) { /* first run, or unreadable - the default is fine */ }
  return CHROME_FALLBACK;
}

/*
 * Take the colours the page just applied.
 *
 * Wrapped so that a theme this cannot parse leaves the window exactly as it
 * was. A wrong-coloured title bar is a blemish; a crash here would be a till
 * that will not open, and the two are not close.
 */
function applyWindowChrome(theme) {
  try {
    const chrome = chromeFor(theme || {});
    // This window uses custom controls, not a native titlebar overlay.
    fs.writeFileSync(CHROME_FILE, JSON.stringify({ ...chrome, palette: theme || null }));
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('theme:changed', theme || null);
    }
    return { ok: true, ...chrome };
  } catch (err) {
    console.warn('[chrome] could not apply theme to the window:', err.message);
    return { ok: false, error: err.message };
  }
}

/*
 * About: what build is this, and where do I get help.
 *
 * The old one was a hardcoded "Posnic" gradient with a version number, which
 * told a white-labelled shop the wrong product name and told support nothing
 * it could act on. This carries the brand the build actually shipped with, the
 * numbers a support call opens with, and the one button that saves the call
 * ten minutes.
 */
/* ---- asking for help, from inside the till ------------------------------
 *
 * Where a support request goes is derived from the cloud the till is already
 * talking to, rather than hardcoded to ours.
 *
 * This is open source and people run their own. A shop whose till syncs to
 * gateway.theirsupplier.com should reach *their* supplier when they press
 * Contact Support - not us, who have never heard of them and cannot help.
 * Hardcoding posnic.com would make the button actively misleading for every
 * deployment that is not ours.
 *
 * The rule is: take the host the till syncs to and drop the leftmost label.
 *
 *   gateway.posnic.com      -> posnic.com
 *   sync.theirsupplier.com  -> theirsupplier.com
 *   posnic.com              -> posnic.com      (already the bare domain)
 *
 * Two labels are left alone, so a gateway that is already the apex is not
 * reduced to a public suffix. A till with no cloud configured falls back to
 * ours, because a Community Edition user has nobody else to ask and we would
 * rather hear from them.
 */
const SUPPORT_FALLBACK = 'https://www.posnic.com';

function supportBaseUrl() {
  try {
    if (!fs.existsSync(CLOUD_CONFIG_FILE)) return SUPPORT_FALLBACK;
    const cfg = JSON.parse(fs.readFileSync(CLOUD_CONFIG_FILE, 'utf8'));
    if (!cfg.gatewayUrl) return SUPPORT_FALLBACK;

    const url = new URL(cfg.gatewayUrl);
    const labels = url.hostname.split('.');
    /* An IP address or a single-label host has no subdomain to strip. */
    const isIp = /^\d+(\.\d+){3}$/.test(url.hostname);
    const host = (isIp || labels.length <= 2) ? url.hostname : labels.slice(1).join('.');
    return `${url.protocol}//${host}${url.port ? ':' + url.port : ''}`;
  } catch (err) {
    return SUPPORT_FALLBACK;
  }
}

/*
 * What the machine can say about itself, so the shop does not have to.
 *
 * Asking a shopkeeper for their operating system version and how much memory
 * they have is asking them to do our job badly. This is the same information
 * we would end up requesting over three emails, gathered in one step - and
 * shown to them before it is sent, because a support form that quietly
 * collects things is not one people should trust.
 */
function supportSystemInfo() {
  const os = require('os');
  let cloud = null;
  try {
    if (fs.existsSync(CLOUD_CONFIG_FILE)) {
      const cfg = JSON.parse(fs.readFileSync(CLOUD_CONFIG_FILE, 'utf8'));
      /* The gateway and device id, never the device token - that is a
         credential and has no business in a support email. */
      cloud = { gatewayUrl: cfg.gatewayUrl || null, deviceId: cfg.deviceId || null };
    }
  } catch (err) { /* not connected */ }

  return {
    app: app.getVersion(),
    electron: process.versions.electron,
    node: process.versions.node,
    platform: `${process.platform} ${os.release()} (${process.arch})`,
    osName: { win32: 'Windows', darwin: 'macOS', linux: 'Linux' }[process.platform] || process.platform,
    memoryGB: Math.round((os.totalmem() / 1024 ** 3) * 10) / 10,
    locale: app.getLocale(),
    uptimeMinutes: Math.round(process.uptime() / 60),
    cloud,
  };
}

const SUPPORT_LOG_LINES = 300;
const SUPPORT_ATTACH_MAX = 8 * 1024 * 1024;   // per request, across all files

ipcMain.handle('support:context', () => {
  let logTail = [];
  try {
    if (fs.existsSync(LOG_FILE)) {
      const text = fs.readFileSync(LOG_FILE, 'utf8');
      logTail = text.split(/\r?\n/).filter(Boolean).slice(-SUPPORT_LOG_LINES);
    }
  } catch (err) { /* a missing log must not stop somebody asking for help */ }

  const system = supportSystemInfo();

  return {
    endpoint: `${supportBaseUrl()}/api/support`,
    baseUrl: supportBaseUrl(),
    system,
    logTail,
    logLines: logTail.length,
    /*
     * Which door this shop should be sent to.
     *
     * A Cloud subscriber is paying for someone to answer, so their report goes
     * to that someone by email. Community Edition has no such contract - and
     * pretending otherwise, by taking their report into an inbox nobody has
     * promised to read, is worse than saying so. Their problem belongs on the
     * issue tracker, where it is public, searchable, and where the next person
     * with the same problem finds the answer.
     */
    isCloud: Boolean(system.cloud && system.cloud.gatewayUrl),
  };
});

/*
 * A GitHub issue, opened with everything already filled in.
 *
 * A Community Edition user reporting a bug should not have to work out what
 * version they are on or which platform - that is the part they get wrong,
 * and the part that makes an issue unanswerable.
 *
 * The log is deliberately not in the URL. A few hundred lines will not fit in
 * a query string, and half a log is worse than none; the window offers it as
 * a copy instead, so they can paste what matters.
 */
ipcMain.handle('support:open-issue', (_event, details) => {
  try {
    const d = details && typeof details === 'object' ? details : {};
    const s = supportSystemInfo();
    const body = [
      '### What happened',
      String(d.detail || '').slice(0, 4000) || '_Describe the problem here._',
      '',
      '### This computer',
      '```',
      `Posnic   ${s.app}`,
      `System   ${s.osName} ${s.platform}`,
      `Memory   ${s.memoryGB} GB`,
      `Electron ${s.electron} / Node ${s.node}`,
      `Locale   ${s.locale}`,
      'Edition  Community (no cloud connected)',
      '```',
      '',
      '### Log',
      '_Paste the log here — the Contact Support window has a button that copies it._',
    ].join('\n');

    const url = 'https://github.com/Posnic/POS/issues/new'
      + '?title=' + encodeURIComponent(String(d.subject || '').slice(0, 120))
      + '&body=' + encodeURIComponent(body);

    /* Only ever our issue tracker, whatever the page asked for. */
    shell.openExternal(url);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('support:submit', async (_event, payload) => {
  try {
    const body = payload && typeof payload === 'object' ? payload : {};
    const size = JSON.stringify(body.attachments || []).length;
    if (size > SUPPORT_ATTACH_MAX) {
      return { ok: false, error: 'Those attachments are too large. Please keep them under 8 MB.' };
    }

    const res = await fetch(`${supportBaseUrl()}/api/support`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(45_000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: data.error || `The server replied ${res.status}` };
    return { ok: true, reference: data.reference || null };
  } catch (err) {
    /* Named plainly: a shop with no internet needs to know to phone instead,
       not to keep pressing a button. */
    return {
      ok: false,
      error: /fetch failed|ENOTFOUND|ECONNREFUSED|timeout/i.test(err.message)
        ? 'Could not reach the support server. Check the internet connection, or call the helpline.'
        : err.message,
    };
  }
});

let supportWindow = null;

function openSupportRequest() {
  if (supportWindow && !supportWindow.isDestroyed()) {
    supportWindow.focus();
    return;
  }
  supportWindow = new BrowserWindow({
    width: 760,
    height: 700,
    icon: appIconPath(),
    title: 'Contact Support',
    autoHideMenuBar: true,
    parent: mainWindow || undefined,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      preload: path.join(__dirname, 'preload.js'),
    },
  });
  supportWindow.setMenuBarVisibility(false);
  supportWindow.loadFile('src/support-request.html');
  supportWindow.on('closed', () => { supportWindow = null; });
}

/*
 * Somewhere a shop can read their own log.
 *
 * The only route in was "Open Log", which called shell.openPath on a file that
 * can be tens of thousands of lines. On Windows that is Notepad; on a Linux
 * desktop with no handler for .log it is nothing at all, so the button did
 * visibly nothing. Neither helps somebody trying to tell us what went wrong.
 *
 * The window reads the file through IPC rather than loading it with a file://
 * URL, so the page keeps the same restrictions as every other window here -
 * no node integration, sandboxed, and a preload that exposes two calls.
 */
let logWindow = null;

function openLogViewer() {
  if (logWindow && !logWindow.isDestroyed()) {
    logWindow.focus();
    return;
  }
  logWindow = new BrowserWindow({
    width: 900,
    height: 640,
    icon: appIconPath(),
    title: 'Application Log',
    autoHideMenuBar: true,
    parent: mainWindow || undefined,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      preload: path.join(__dirname, 'preload.js'),
    },
  });
  logWindow.setMenuBarVisibility(false);
  logWindow.loadFile('src/log-viewer.html');
  logWindow.on('closed', () => { logWindow = null; });
}

/*
 * Hand the log to the viewer.
 *
 * Capped rather than streamed: a log that has been running for months is
 * larger than a renderer should be asked to hold, and the part anybody wants
 * is the end. The cap is reported so the page can say it is showing a portion
 * rather than implying the file is short.
 */
const LOG_VIEW_MAX_BYTES = 2 * 1024 * 1024;

ipcMain.handle('logs:read', () => {
  let fd;
  try {
    fd = fs.openSync(LOG_FILE, 'r');
    const size = fs.fstatSync(fd).size;
    const truncated = size > LOG_VIEW_MAX_BYTES;
    const bytes = truncated ? LOG_VIEW_MAX_BYTES : size;
    const buf = Buffer.alloc(bytes);
    fs.readSync(fd, buf, 0, bytes, truncated ? size - bytes : 0);
    let text = buf.toString('utf8');
    if (truncated) text = text.slice(text.indexOf('\n') + 1);
    return {
      ok: true,
      path: LOG_FILE,
      truncated,
      lines: text.split(/\r?\n/).filter((l) => l.length),
    };
  } catch (err) {
    if (err.code === 'ENOENT') {
      return { ok: true, lines: [], path: LOG_FILE, truncated: false };
    }
    return { ok: false, error: err.message };
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
});

ipcMain.handle('logs:reveal', () => {
  try {
    shell.showItemInFolder(LOG_FILE);
    return true;
  } catch (err) {
    return false;
  }
});

function openAboutWindow() {
  const d = collectDiagnostics();
  /*
   * Whoever runs this shop's cloud, not necessarily us.
   *
   * The same reasoning as the support form: a till syncing to
   * gateway.theirsupplier.com should offer their supplier's support page, not
   * ours. Sending a white-label customer to a helpline that has never heard
   * of them is worse than offering no link at all.
   */
  const provider = supportBaseUrl();
  const win = new BrowserWindow({
    width: 480,
    /* Taller than it was: the content is grouped into three sections now, and
       a fixed window that clips its own footer is worse than one extra inch. */
    height: 660,
    icon: appIconPath(),
    resizable: false,
    minimizable: false,
    maximizable: false,
    autoHideMenuBar: true,
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true },
  });
  win.setMenuBarVisibility(false);

  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  const row = (k, v) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`;

  /* Inlined: this window is a data: URL, so it has no origin to resolve a
     file path against. */
  let logoTag = '';
  try {
    const mark = path.join(__dirname, '..', 'builds', 'icon-256.png');
    if (fs.existsSync(mark)) {
      logoTag = `<img alt="" src="data:image/png;base64,${fs.readFileSync(mark).toString('base64')}">`;
    }
  } catch (e) { /* the window is still useful without the mark */ }

  /* Links leave for the shop's browser. Navigating this window instead would
     point a window that has a preload at a page we do not control. */
  /*
   * An allowlist, extended to whoever runs this shop's cloud.
   *
   * It was posnic.com and github.com only - so the moment the links above
   * started following the provider, a white-label customer's support link
   * would have been silently dropped and the link would have done nothing.
   * A silent no-op is the worst of the three outcomes here.
   *
   * Still an allowlist rather than "any https": this window has a preload,
   * and the point is that it never navigates to a page we did not choose.
   */
  const allowedOrigins = new Set(['https://www.posnic.com', 'https://github.com']);
  try { allowedOrigins.add(new URL(provider).origin); } catch (e) { /* keep the defaults */ }
  const opensExternally = (url) => {
    try { return allowedOrigins.has(new URL(url).origin); } catch (e) { return false; }
  };
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (opensExternally(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    event.preventDefault();
    if (opensExternally(url)) shell.openExternal(url);
  });
  /*
   * Grouped rather than one flat table.
   *
   * It was eight rows of unlabelled facts, which reads as a debug dump: the
   * version a shop is asked for on the phone sat between "Electron" and
   * "Build", equally weighted, so the one number that matters was the hardest
   * to find. Now the version is the headline, the rest is grouped under what
   * it is about, and the repository address is shown in full and copyable -
   * a link is no use to somebody reading it out or typing it on another
   * machine, which is exactly what an AGPL notice is for.
   */
  /* A value is escaped unless it is explicitly marked as markup we built
     ourselves - which is only ever the status pills below. Escaping by
     default and opting out once is safer than escaping and then unescaping
     with a regular expression, which is how a shop's own brand name could
     end up as markup in this window. */
  const asHtml = (markup) => ({ __html: markup });
  const rows = (pairs) => pairs
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => {
      const cell = v && v.__html !== undefined ? v.__html : esc(v);
      return `<tr><th>${esc(k)}</th><td>${cell}</td></tr>`;
    })
    .join('');

  const REPO = 'https://github.com/Posnic/POS';

  // About has no privileged preload. Inline only bundled styles and validated
  // colour tokens so it still follows the shop without granting it IPC access.
  let aboutStyles = '';
  try {
    aboutStyles = fs.readFileSync(path.join(__dirname, 'window-theme.css'), 'utf8')
      + fs.readFileSync(path.join(__dirname, 'desktop-design.css'), 'utf8').replace(/@font-face\s*\{[^}]*\}/g, '');
    const palette = JSON.parse(fs.readFileSync(CHROME_FILE, 'utf8')).palette || {};
    const tokens = { bodyBg: 'body-bg', cardBg: 'card-bg', topbarBg: 'header-bg', textPrimary: 'text', textSecondary: 'muted', borderColor: 'border', primaryColor: 'accent' };
    const declarations = Object.entries(tokens).filter(([key]) => /^#[0-9a-f]{6}$/i.test(palette[key] || ''))
      .map(([key, token]) => `--w-${token}:${palette[key]};`).join('');
    aboutStyles += `:root{${declarations}--w-raised:color-mix(in srgb,var(--w-card-bg) 92%,var(--w-text) 8%);}`;
  } catch (_) { /* Bundled default styles remain useful before the first login. */ }

  const html = `<!doctype html><html><head><meta charset="utf-8">
    <style>
      :root { color-scheme: light dark; }
      * { box-sizing: border-box; }
      body { font-family: system-ui, "Segoe UI", sans-serif; margin: 0;
             background: #0f1420; color: #e8ecf5; font-size: 13px; }

      .hero { padding: 26px 24px 22px; text-align: center;
              background: linear-gradient(160deg, #223055, #131a2b);
              border-bottom: 1px solid rgba(255,255,255,.07); }
      .hero img { width: 58px; height: 58px; margin-bottom: 11px; background: #fff;
                  border-radius: 15px; padding: 7px; }
      .hero h1 { margin: 0; font-size: 23px; letter-spacing: -.01em; font-weight: 650; }
      .hero .ver { display: inline-block; margin-top: 8px; padding: 3px 12px;
                   border-radius: 999px; background: rgba(127,178,232,.16);
                   color: #9ec9f2; font-size: 12.5px; font-weight: 600;
                   font-variant-numeric: tabular-nums; }
      .hero .by { margin: 9px 0 0; font-size: 11.5px; opacity: .5; }

      .body { padding: 4px 0 0; }
      .sec { padding: 14px 24px 4px; }
      .sec h2 { margin: 0 0 7px; font-size: 10.5px; letter-spacing: .09em;
                text-transform: uppercase; color: #7f8ba3; font-weight: 700; }
      table { width: 100%; border-collapse: collapse; }
      th, td { text-align: left; padding: 5px 0; vertical-align: top; }
      th { color: #97a1b5; font-weight: 400; width: 44%; }
      td { font-variant-numeric: tabular-nums; }

      .pill { display: inline-block; padding: 1px 9px; border-radius: 999px;
              font-size: 11.5px; font-weight: 600; }
      .pill.on  { background: rgba(52,199,123,.16); color: #6ee7a8; }
      .pill.off { background: rgba(255,255,255,.08); color: #a9b3c6; }

      .repo { margin: 6px 24px 0; padding: 10px 12px; border-radius: 9px;
              background: rgba(255,255,255,.04); border: 1px solid rgba(255,255,255,.07); }
      .repo .u { font-family: ui-monospace, Consolas, monospace; font-size: 12px;
                 color: #9ec9f2; user-select: all; word-break: break-all; }
      .repo .n { margin-top: 5px; font-size: 11.5px; color: #8d97ab; line-height: 1.5; }

      .links { display: flex; flex-wrap: wrap; gap: 6px 16px;
               padding: 16px 24px 6px; border-top: 1px solid rgba(255,255,255,.07);
               margin-top: 14px; }
      .links a { color: #7fb2e8; text-decoration: none; font-size: 12.5px; }
      .links a:hover { text-decoration: underline; }

      .foot { padding: 6px 24px 22px; font-size: 11.5px; color: #8d97ab; line-height: 1.6; }
    </style><style>${aboutStyles}</style></head><body class="desktop-window" data-desktop-window="about">
    <div class="hero">
      ${logoTag}
      <h1>${esc(d.app.name)}</h1>
      <div class="ver">Version ${esc(d.app.version)}</div>
      ${d.app.name === 'Posnic'
        ? '<p class="by">by Posnic Innovations Private Limited &middot; Tamil Nadu, India</p>'
        : `<p class="by">powered by Posnic &middot; ${esc(new URL(provider).hostname)}</p>`}
    </div>

    <div class="body">
      <div class="sec">
        <h2>Your licence</h2>
        <table>${rows([
          ['Edition', d.cloud.connected ? 'Posnic Cloud' : 'Community Edition (free)'],
          ['Cloud sync', asHtml(d.cloud.connected
            ? '<span class="pill on">connected</span>'
            : '<span class="pill off">not connected</span>')],
          ['Outlets allowed', d.limits ? (d.limits.branches ?? 'unlimited') : null],
          ['Device id', d.cloud.connected ? d.cloud.deviceId : null],
        ])}</table>
      </div>

      <div class="sec">
        <h2>This computer</h2>
        <table>${rows([
          ['Operating system', d.machine.platform + ' ' + d.machine.release + ' (' + d.machine.arch + ')'],
          ['Timezone', d.machine.timezone],
          ['Build', d.app.packaged ? 'packaged release' : 'development'],
          ['Electron / Node', d.app.electron + ' / ' + d.app.node],
        ])}</table>
      </div>

      <div class="sec">
        <h2>Source code</h2>
      </div>
      <div class="repo">
        <div class="u">${esc(REPO)}</div>
        <div class="n">Posnic is free software under the <b>GNU AGPL-3.0</b>. Every line running
          on this computer is published there — you may read it, change it and pass it on.
          Select the address above to copy it.</div>
      </div>

      <div class="links">
        <a href="${provider}/support.html">Support &amp; helpline</a>
        <a href="${provider}/privacy.html">Privacy</a>
        <a href="${provider}/terms.html">Terms</a>
        <a href="${REPO}">Repository</a>
        <a href="${REPO}/issues">Report a problem</a>
        <a href="${REPO}/releases">Releases</a>
      </div>
      <div class="foot">
        Your sales and customers stay on this computer. Nothing here is sent anywhere
        unless you connect Posnic Cloud.<br>
        <b>Help &rarr; Contact Support</b> gathers all of this for you when you report a problem.
      </div>
    </div>
  </body></html>`;

  win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
}

/*
 * What a support person needs before they can help.
 *
 * A shop reporting "it stopped working" cannot be expected to find a version
 * number, a log file and a device id. This gathers the things that are asked
 * for on every single support call, so the answer to "what have you got?" is
 * one button rather than a conversation.
 *
 * Deliberately does not include the database, customer records or anything a
 * shop would be uncomfortable sending: version, platform, and its own settings.
 */
function collectDiagnostics() {
  const os = require('os');
  let brand = {};
  try {
    if (fs.existsSync(BRAND_FILE)) brand = JSON.parse(fs.readFileSync(BRAND_FILE, 'utf8'));
  } catch (e) { /* unbranded build */ }

  let cloud = { connected: false };
  try {
    if (fs.existsSync(CLOUD_CONFIG_FILE)) {
      const cfg = JSON.parse(fs.readFileSync(CLOUD_CONFIG_FILE, 'utf8'));
      // The device id identifies the till to support. The token never leaves.
      cloud = { connected: true, gatewayUrl: cfg.gatewayUrl, deviceId: cfg.deviceId };
    }
  } catch (e) { /* not connected */ }

  let limits = null;
  try {
    const f = path.join(BRAND_DIR, 'limits.json');
    if (fs.existsSync(f)) limits = JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch (e) { /* free edition */ }

  let assets = null;
  try { assets = assetUpdater.status(); } catch (e) { /* never blocks a report */ }

  return {
    app: {
      name: brand.name || app.getName(),
      version: app.getVersion(),
      electron: process.versions.electron,
      node: process.versions.node,
      packaged: app.isPackaged,
    },
    // Which frontend is actually running, which is not always the one the
    // installer put there - the first question worth asking about a bug that
    // only one shop can reproduce.
    assets: assets && {
      active: assets.active || '(as installed)',
      previous: assets.previous,
      verifiesSignatures: assets.verifies,
      bootAttempts: assets.boot && assets.boot.attempts,
    },
    machine: {
      platform: os.platform(),
      release: os.release(),
      arch: os.arch(),
      memoryGB: Math.round(os.totalmem() / 1024 / 1024 / 1024),
      locale: app.getLocale(),
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      machineId: getMachineId(),
    },
    cloud,
    limits,
    paths: { userData: app.getPath('userData'), log: LOG_FILE },
    collectedAt: new Date().toISOString(),
  };
}

/* The last of the log, capped so a report stays sendable. */
function tailLog(bytes = 200_000) {
  let fd;
  try {
    fd = fs.openSync(LOG_FILE, 'r');
    const stat = fs.fstatSync(fd);
    const start = Math.max(0, stat.size - bytes);
    const buf = Buffer.alloc(stat.size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    return buf.toString('utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return '(no log file)';
    return '(log unreadable: ' + e.message + ')';
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/*
 * Show the folder the log lives in.
 *
 * Support asks for the log on most calls, and talking somebody through
 * %APPDATA% over the phone is its own small ordeal.
 */
function openLogFolder() {
  const { shell } = require('electron');
  try {
    if (fs.existsSync(LOG_FILE)) shell.showItemInFolder(LOG_FILE);
    else shell.openPath(app.getPath('userData'));
  } catch (e) {
    console.warn('[Maintenance] could not open log folder:', e.message);
  }
}

/*
 * Put the window back to a sane size and position.
 *
 * For the case where a till is left with a window dragged half off a screen
 * that is no longer attached, which cannot be fixed from inside the window.
 */
function resetWindowState() {
  if (!mainWindow) return;
  try {
    mainWindow.unmaximize();
    mainWindow.setFullScreen(false);
    mainWindow.setSize(1280, 800);
    mainWindow.center();
    mainWindow.show();
    mainWindow.focus();
  } catch (e) {
    console.warn('[Maintenance] could not reset window:', e.message);
  }
}

/*
 * Sign this machine out without touching anything else.
 *
 * Separate from Clear History & Cache because the two are wanted at different
 * times: cache is a "it is behaving oddly" fix, cookies is "somebody else needs
 * to sign in here".
 */
function clearCookiesAndStorage() {
  const { dialog, session } = require('electron');
  dialog.showMessageBox(mainWindow, {
    type: 'warning',
    buttons: ['Clear & Restart', 'Cancel'],
    defaultId: 1,
    title: 'Clear Cookies & Sign-in',
    message: 'Sign this machine out?',
    detail: 'Clears cookies and stored sign-in for this device.\n\n'
      + 'Sales, items and settings are NOT affected - nothing is deleted from '
      + 'the database. Whoever uses the till next will need to sign in.',
  }).then(async (result) => {
    if (result.response !== 0) return;
    try {
      await session.defaultSession.clearStorageData({
        storages: ['cookies', 'localstorage', 'indexdb', 'websql', 'serviceworkers'],
      });
      console.log('[Maintenance] cookies and storage cleared');
    } catch (e) {
      console.error('[Maintenance] clear failed:', e.message);
    }
    app.relaunch();
    app.exit(0);
  });
}

// Clear history and cache (only Electron cache, NOT database)
function clearHistoryAndCache() {
  const { dialog } = require('electron');

  dialog.showMessageBox(mainWindow, {
    type: 'warning',
    buttons: ['Clear & Restart', 'Cancel'],
    defaultId: 1,
    title: 'Clear History & Cache',
    message: 'Clear application cache?',
    detail: 'This will:\n• Clear application cache\n• Clear local storage\n• Clear session data\n• Restart the application\n\nNote: Database will NOT be affected.'
  }).then(async result => {
    if (result.response !== 0) return;

    // User clicked "Clear & Restart"
    try {
      console.log('🧹 Clearing cache and local storage...');
      await clearRendererStorage();
      console.log('✅ Cache and storage cleared');

      // app.exit() below skips 'before-quit', so the API server, mongoose
      // connection and bundled MongoDB process are never released here.
      // The relaunched instance then fails to rebind those same ports.
      // Run the same graceful shutdown used by account reset / app quit
      // before relaunching so the new instance starts on a clean slate.
      console.log('🛑 Shutting down services before restart...');
      await performGracefulShutdown();

      console.log('🔄 Restarting application...');
      app.relaunch();
      app.exit(0);
    } catch (error) {
      console.error('❌ Error clearing history:', error);
      dialog.showErrorBox('Error', 'Failed to clear history and cache: ' + error.message);
    }
  });
}

function removePathIfExists(targetPath) {
  if (!targetPath || !fs.existsSync(targetPath)) return false;
  fs.rmSync(targetPath, { recursive: true, force: true });
  return true;
}

function assertResetPathIsSafe(targetPath, allowedRoots) {
  const resolvedTarget = path.resolve(targetPath);
  const isAllowed = allowedRoots
    .filter(Boolean)
    .map(root => path.resolve(root))
    .some(root => resolvedTarget === root || resolvedTarget.startsWith(root + path.sep));

  if (!isAllowed) {
    throw new Error(`Refusing to remove unexpected path: ${resolvedTarget}`);
  }
}

async function clearRendererStorage() {
  if (!mainWindow || mainWindow.isDestroyed()) return;

  await Promise.all([
    mainWindow.webContents.session.clearCache(),
    mainWindow.webContents.session.clearStorageData({
      storages: ['appcache', 'cookies', 'localstorage', 'sessionstorage', 'websql', 'indexdb']
    })
  ]);
}

async function dropPosnicDatabase(resetUri) {
  const { MongoClient } = require('mongodb');
  const uri = resetUri || process.env.MONGODB_URI || `mongodb://127.0.0.1:${process.env.POSNIC_MONGO_PORT || 47017}/PosnicPro`;
  const client = new MongoClient(uri, {
    serverSelectionTimeoutMS: 5000,
    connectTimeoutMS: 5000
  });

  await client.connect();
  try {
    await client.db('PosnicPro').dropDatabase();
  } finally {
    await client.close();
  }
}

async function removeFullAccountData(resetUri) {
  console.log('[AccountReset] Full account removal started');

  if (backupManager) backupManager.stopScheduler();
  await clearRendererStorage();
  await withTimeout(
    'Account reset API server',
    closeApiServer,
    SHUTDOWN_TIMEOUTS.apiServer
  );

  if (global.mongooseConnection) {
    await withTimeout(
      'Account reset MongoDB connection',
      () => global.mongooseConnection.close(false),
      SHUTDOWN_TIMEOUTS.mongoose
    );
  }

  try {
    await dropPosnicDatabase(resetUri);
    console.log('[AccountReset] PosnicPro database dropped');
  } catch (error) {
    if (resetUri) throw error;
    console.warn('[AccountReset] Database drop failed; local data files will still be removed if available:', error.message);
  }

  if (mongoDBManager) {
    await withTimeout(
      'Account reset bundled MongoDB process',
      () => mongoDBManager.stop(),
      SHUTDOWN_TIMEOUTS.bundledMongoDB
    );
  }

  const userDataPath = app.getPath('userData');
  const safeRoots = [
    path.join(userDataPath, 'mongodb'),
    path.join(__dirname, '..', 'mongodb')
  ];

  const pathsToRemove = [
    path.join(userDataPath, '.mongodb-credentials.json'),
    path.join(userDataPath, '.mongodb-setup-done'),
    path.join(__dirname, '.mongodb-credentials.json'),
    path.join(__dirname, '.mongodb-setup-done'),
    path.join(__dirname, '..', 'api', '.mongodb-credentials.json'),
    mongoDBManager?.dataPath,
    mongoDBManager?.logPath ? path.dirname(mongoDBManager.logPath) : null
  ].filter(Boolean);

  for (const targetPath of pathsToRemove) {
    const isMongoFolder = targetPath.includes(`${path.sep}mongodb${path.sep}`);
    if (isMongoFolder) {
      assertResetPathIsSafe(targetPath, safeRoots);
    }

    if (removePathIfExists(targetPath)) {
      console.log('[AccountReset] Removed:', targetPath);
    }
  }

  console.log('[AccountReset] Full account removal finished; relaunching');
}

ipcMain.handle('cloud:manage-shops', event => {
  const page = require('url').fileURLToPath(event.senderFrame.url);
  if (event.senderFrame !== event.sender.mainFrame || !['install-wizard.html', 'cloud-setup.html'].some(name => page === path.join(__dirname, name))) {
    throw new Error('Open cloud setup to manage shops.');
  }
  openShopProfiles();
});

function confirmFullAccountRemoval() {
  const { dialog } = require('electron');
  const focused = BrowserWindow.getFocusedWindow() || mainWindow;

  dialog.showMessageBox(focused, {
    type: 'warning',
    buttons: ['Cancel', 'Continue'],
    defaultId: 0,
    cancelId: 0,
    title: 'Remove Account & Reset Installation',
    message: 'Remove this Posnic account and database?',
    detail: 'This will permanently remove the local Posnic database, login/session data, and installation setup state. Backup folders in Documents\\Posnic-Backups will not be deleted.'
  }).then(first => {
    if (first.response !== 1) return;

    return dialog.showMessageBox(focused, {
      type: 'error',
      buttons: ['Cancel', 'Remove Account'],
      defaultId: 0,
      cancelId: 0,
      title: 'Final Confirmation',
      message: 'This action cannot be undone.',
      detail: 'After removal, Posnic will restart and show the installation wizard again. Use this only when you intentionally want a fresh account.'
    });
  }).then(second => {
    if (!second || second.response !== 1) return;

    removeFullAccountData()
      .then(() => {
        app.relaunch();
        app.exit(0);
      })
      .catch(error => {
        console.error('[AccountReset] Failed:', error);
        dialog.showErrorBox('Account Removal Failed', error.message);
      });
  }).catch(error => {
    console.error('[AccountReset] Confirmation failed:', error);
    dialog.showErrorBox('Account Removal Failed', error.message);
  });
}

// Only the local setup page can initiate a fresh setup. No business data is synced
// by these handlers; recovery files stay local and outside the active database.
let setupExistingShop = false;
let pendingExtensionStartup = null;
function finishExtensionSetup() {
  fs.rmSync(path.join(app.getPath('userData'), '.setup-review'), { force: true });
  const start = pendingExtensionStartup;
  pendingExtensionStartup = null;
  if (start) start();
}
function assertSetupPage(event) {
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents ||
      event.senderFrame !== event.sender.mainFrame) {
    throw new Error('Open setup to continue.');
  }
  let page;
  try { page = require('url').fileURLToPath(event.senderFrame.url); } catch { /* refused below */ }
  if (page !== path.join(__dirname, 'install-wizard.html')) throw new Error('Open setup to continue.');
}
ipcMain.handle('install:state', async event => {
  assertSetupPage(event);
  return { existing: setupExistingShop, connected: fs.existsSync(CLOUD_CONFIG_FILE), addingShop: runningProfile !== 'original' && !fs.existsSync(CLOUD_CONFIG_FILE) };
});
ipcMain.handle('install:continue', async event => {
  assertSetupPage(event);
  if (!setupExistingShop || cloudConnectionBusy) return { ok: false };
  fs.rmSync(path.join(app.getPath('userData'), '.setup-review'), { force: true });
  setupExistingShop = false;
  // Restart normal startup so sync and connectors resume only after this choice.
  relaunchAfterQuit = true;
  app.quit();
  return { ok: true };
});
async function saveAndResetLocalSetup(keepHardware, resetUri) {
    if (!mongoDBManager || mongoDBManager.usingExternal) throw new Error('Fresh setup requires this application’s own database.');
    const uri = resetUri || process.env.MONGODB_URI;
    await require('./cloud-local-reset').verifyLocalDatabase({ uri, dataPath: mongoDBManager.dataPath, MongoClient: require('mongodb').MongoClient });
    if (backupManager) backupManager.stopScheduler();
    await require('./cloud-local-reset').stopSync(syncAgentManager);
    if (connectorSupervisor) await connectorSupervisor.stopAll();
    await closeApiServer();
    if (global.mongooseConnection) await global.mongooseConnection.close(false);
    const databaseProcess = mongoDBManager.mongoProcess;
    await mongoDBManager.stop();
    if (!databaseProcess || (databaseProcess.exitCode === null && databaseProcess.signalCode === null)) throw new Error('The database is still closing. Restart and retry.');
    const userData = app.getPath('userData');
    const recovery = await require('./setup-recovery').resetSavedData({
      userData, recoveryRoot: path.join(app.getPath('documents'), app.getName() + '-Recovery'), keepHardware,
      verifyRestore: archive => require('./verify-shop-recovery').verifyShopRecovery({
        archive, binary: mongoDBManager.mongoPath, uri, MongoClient: require('mongodb').MongoClient
      })
    });
    await clearRendererStorage();
    fs.rmSync(path.join(userData, '.setup-review'), { force: true });
    console.log('[Setup] Recovery copy verified:', recovery);
}
ipcMain.handle('install:fresh', async (event, options = {}) => {
  assertSetupPage(event);
  if (!setupExistingShop || cloudConnectionBusy || typeof options.keepHardware !== 'boolean') return { ok: false, error: 'Setup is not ready. Please retry.' };
  cloudConnectionBusy = true;
  try {
    await saveAndResetLocalSetup(options.keepHardware);
    relaunchAfterQuit = true;
    app.quit();
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error.message + ' Close and reopen the app before retrying.' };
  } finally { cloudConnectionBusy = false; }
});

// IPC handler for page navigation from install wizard
ipcMain.on('load-page', (event, page) => {
  if (page === 'login' && mainWindow) {
    if (pendingExtensionStartup) {
      try { assertSetupPage(event); } catch { return; }
    }
    finishExtensionSetup();
    redirectToLogin();
  }
});

// IPC handler to expose API port to renderer
ipcMain.handle('get-api-port', () => apiPort());

// =====================================================
// BACKUP MANAGER - Initialize and IPC handlers
// =====================================================
const BackupManager = require('./backup-manager');

let backupManager = null;

function runOwnerBackup(request) {
  if (!process.env.POSNIC_MANAGED_PROFILE) return { success: false };
  let portable;
  if (request) {
    const binding = JSON.parse(fs.readFileSync(process.env.POSNIC_MANAGED_PROFILE, 'utf8'));
    require('./replica-enrolment').verifySyncProfile(process.env.POSNIC_MANAGED_PROFILE, JSON.parse(fs.readFileSync(CLOUD_CONFIG_FILE,'utf8')));
    if (!binding.managed || !binding.tenantDb || binding.tenantDb !== process.env.POSNIC_PORTABLE_BACKUP_DB ||
        binding.deviceId !== request.deviceId || binding.devicePolicy?.revision !== request.revision ||
        binding.devicePolicy.mode !== 'selected') return { success: false };
    portable = { publicKey: request.publicKey, branches: binding.devicePolicy.offline };
  }
  return getBackupManager().runBackup({ force: true, _manual: true, _ownerCopy: true, _portable: portable });
}

function getBackupManager() {
  if (!backupManager) {
    backupManager = new BackupManager({
      userDataPath: app.getPath('userData'),
      getDocumentsPath: () => app.getPath('documents'),
      getMongoUri: () => process.env.MONGODB_URI || `mongodb://127.0.0.1:${process.env.POSNIC_MONGO_PORT || 47017}/PosnicPro`,
      dbName: 'PosnicPro'
    });

    // Wrap runBackup to add notifications for scheduled (auto) backups
    const originalRunBackup = backupManager.runBackup.bind(backupManager);
    backupManager.runBackup = async function (options = {}) {
      const isManual = !!options._manual;
      const result = await originalRunBackup(options);

      // Only show OS notification for scheduled (non-manual) backups
      // Manual backups get toast in the backup-manager.html
      if (!isManual) {
        try {
          showBackupNotification(result);
        } catch (e) {
          console.error('Failed to show backup notification:', e.message);
        }
      }

      // A manual run already returns its result to the requesting window.
      try {
        if (!isManual && backupWindow && !backupWindow.isDestroyed()) {
          backupWindow.webContents.send('backup:result', result);
        }
      } catch (e) { }

      return result;
    };
  }
  return backupManager;
}

function showBackupNotification(result) {
  if (!Notification || !Notification.isSupported || !Notification.isSupported()) return;

  let title, body, icon;
  if (result.success) {
    if (result.skipped) {
      title = '💾 Backup Skipped';
      body = 'No data changes since last backup (deduplication)';
    } else {
      title = '✅ Backup Complete';
      const sizeMB = ((result.size || 0) / 1024 / 1024).toFixed(2);
      body = `${result.collections} collections, ${result.totalDocuments} docs, ${sizeMB} MB`;
    }
  } else {
    title = '❌ Backup Failed';
    body = result.error || 'Unknown error';
  }

  const notification = new Notification({ title, body, silent: false });
  notification.show();
}

function requireBackupWindow(event, managerOnly = false) {
  // Setup and desktop settings live in the main window. Restore and deletion
  // belong exclusively to the dedicated manager; subframes never qualify.
  const windows = managerOnly ? [backupWindow] : [backupWindow, mainWindow];
  const allowed = windows.some(win => win && !win.isDestroyed() &&
    event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame);
  if (!allowed) throw new Error('Open Backup Manager to use this action');
}

// Get default backup path (Documents/Posnic-Backups)
ipcMain.handle('backup:get-default-path', (event) => {
  requireBackupWindow(event);
  return getBackupManager().defaultConfig.path;
});

// Open folder picker
ipcMain.handle('backup:browse-folder', async (event) => {
  requireBackupWindow(event);
  const { dialog } = require('electron');
  const focused = BrowserWindow.getFocusedWindow() || mainWindow;

  const result = await dialog.showOpenDialog(focused, {
    title: 'Select Backup Folder',
    defaultPath: app.getPath('documents'),
    properties: ['openDirectory', 'createDirectory'],
    buttonLabel: 'Use This Folder'
  });

  if (result.canceled || !result.filePaths.length) return null;

  /*
   * Remember that the person at the keyboard chose this folder.
   *
   * Restore reads a database out of whatever folder it is handed and writes it
   * over the shop's data, and it is reachable from renderer IPC - so a page
   * that managed to run someone else's script could point it at a prepared
   * folder and replace the till's books. Restricting it to the configured
   * backup root would close that, and would also stop the legitimate case this
   * dialog exists for: restoring from a USB stick after a machine dies.
   *
   * So the main process keeps the paths that came back from its own dialog.
   * A renderer cannot add to this list; it can only name something already on
   * it. See backupManager.grantRestorePath.
   */
  getBackupManager().grantRestorePath(result.filePaths[0]);
  getBackupManager().grantBackupPath(result.filePaths[0]);
  return result.filePaths[0];
});

// Save backup config
ipcMain.handle('backup:save-config', (event, config) => {
  requireBackupWindow(event);
  try {
    const mgr = getBackupManager();
    const saved = mgr.saveConfig(config);

    // Restart scheduler with new config
    mgr.stopScheduler();
    if (saved.enabled) {
      mgr.startScheduler();
    }

    return { success: true, config: saved };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Get backup config
ipcMain.handle('backup:get-config', (event) => {
  requireBackupWindow(event);
  try {
    return { success: true, config: getBackupManager().loadConfig() };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

/*
 * The commands for scheduling a backup with the operating system, with this
 * machine's real paths already in them.
 *
 * Backups are a timer inside the application, so a shop that shuts the till
 * down every evening never gets an overnight one. The scheduler is the only
 * thing that can run it with the app closed, and "point a scheduled task at
 * your Node installation" is not an instruction a shopkeeper can follow - so
 * the exact line is generated here to be copied rather than typed.
 */
ipcMain.handle('backup:schedule-instructions', (event, options) => {
  requireBackupWindow(event);
  try {
    const scheduled = require('./scheduled-task');
    const config = getBackupManager().loadConfig();

    /* Default to whatever the shop already chose for the in-app schedule, so
       the printed command and the setting on screen agree. */
    const described = scheduled.describe({
      task: 'backup',
      frequency: (options && options.frequency) || config.frequency || 'daily',
      time: (options && options.time) || config.time || '22:00',
    });

    return {
      success: true,
      instructions: { ...described, destination: config.path },
      text: scheduled.asText(described),
    };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Run backup now (manual trigger)
ipcMain.handle('backup:run-now', async (event, force) => {
  requireBackupWindow(event);
  try {
    return await getBackupManager().runBackup({ force: !!force, _manual: true });
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// List all backups
ipcMain.handle('backup:list', (event) => {
  requireBackupWindow(event);
  try {
    return { success: true, backups: getBackupManager().listBackups(), receiptComparison: process.env.POSNIC_OWNER_RECOVERY_COMPARE === '1' };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Paths come only from native dialogs. Do not grant restore or deletion access.
let exportingReceipt = false;
ipcMain.handle('backup:compare-receipt', async (event, number) => {
  requireBackupWindow(event, true);
  if (exportingReceipt || process.env.POSNIC_OWNER_RECOVERY_COMPARE !== '1' ||
      typeof number !== 'string' || !/^[A-Za-z0-9_./-]{1,128}$/.test(number)) return 'unavailable';
  exportingReceipt = true;
  try {
    const pick = await dialog.showOpenDialog(backupWindow, {
      title: 'Choose the dated Posnic backup folder', properties: ['openDirectory'],
      buttonLabel: 'Check receipt'
    });
    if (pick.canceled || pick.filePaths.length !== 1) return 'cancelled';
    requireBackupWindow(event, true);
    const folder = pick.filePaths[0];
    const hostRoot = app.isPackaged ? process.resourcesPath : path.join(__dirname, '..');
    const manager = getBackupManager();
    const facts = await manager.comparisonFile(folder, number, path.join(hostRoot, 'api/src/services'));
    if (!facts) return 'unsupported';
    requireBackupWindow(event, true);
    const save = await dialog.showSaveDialog(backupWindow, {
      title: 'Save a new receipt comparison file',
      defaultPath: 'posnic-receipt-' + facts.saleId.slice(-8) + '.json',
      filters: [{ name: 'JSON', extensions: ['json'] }]
    });
    if (save.canceled || !save.filePath) return 'cancelled';
    requireBackupWindow(event, true);
    if (path.extname(save.filePath).toLowerCase() !== '.json' ||
        manager._isInside(folder, path.dirname(save.filePath))) return 'location';
    fs.writeFileSync(save.filePath, JSON.stringify(facts), { flag: 'wx', mode: 0o600 });
    return 'saved';
  } catch (error) {
    return error.code === 'EEXIST' ? 'location' : 'unavailable';
  } finally {
    exportingReceipt = false;
  }
});

ipcMain.handle('backup:restore', async (event, folderPath, options) => {
  requireBackupWindow(event, true);
  try {
    // Restoring an older local snapshot while connected could upload stale
    // records into the cloud. Make a backup freely, but detach deliberately
    // before replacing local data. Never silently unlink or reset a device.
    if (fs.existsSync(CLOUD_CONFIG_FILE)) {
      return { success: false, error: 'Disconnect this device from Cloud before restoring a local backup. Restoring while connected could overwrite newer cloud data.' };
    }
    const result = await getBackupManager().restoreBackup(folderPath, options || {});

    // After successful restore: full app restart for a clean state.
    // Why a full restart? Because the live app has cached state at multiple layers:
    //   • web: JWT token in localStorage, in-memory React/JS state
    //   • API server: Mongoose connection pool, query caches, schema validators
    //   • Auth: JWT tokens signed pre-restore that reference old user IDs
    // Clearing only browser storage is not enough; the API server keeps stale
    // mongoose models/connections that cause 401s and crashes.
    // A clean restart guarantees everything reloads with the restored data.
    if (result.success) {
      // Schedule restart AFTER returning the success response to the renderer,
      // so the UI can show the success toast first.
      setTimeout(async () => {
        if (shutdownInProgress) return;
        try {
          if (mainWindow && !mainWindow.isDestroyed()) {
            await mainWindow.webContents.session.clearStorageData({
              storages: ['localstorage', 'sessionstorage', 'cookies', 'indexdb', 'cachestorage']
            });
          }
        } catch (e) {
          console.error('Failed to clear browser data after restore:', e.message);
        }
        // Use the same shutdown as Restart so the API and bundled MongoDB
        // release the profile before Electron starts the replacement process.
        if (shutdownInProgress) return;
        relaunchAfterQuit = true;
        app.quit();
      }, 2000); // 2 second delay so user sees the success toast
    }

    return result;
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Delete a backup
ipcMain.handle('backup:delete', (event, folderPath) => {
  requireBackupWindow(event, true);
  try {
    return getBackupManager().deleteBackup(folderPath);
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Get backup history
ipcMain.handle('backup:get-history', (event) => {
  requireBackupWindow(event);
  try {
    return { success: true, history: getBackupManager().loadHistory() };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Open backup manager window
let tray = null;
let trayBranches = { branches: [], currentName: null };
let closeToTrayHintShown = false;
global.__posnicStartHidden = process.argv.includes('--hidden');

// 16x16 red status dot, drawn in code (BGRA) - no image asset needed
function makeStatusDot() {
  const size = 16;
  const buf = Buffer.alloc(size * size * 4, 0);
  const cx = 8, cy = 8, r = 6;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.sqrt((x - cx) ** 2 + (y - cy) ** 2);
      if (d <= r) {
        const i = (y * size + x) * 4;
        buf[i] = 60;      // B
        buf[i + 1] = 60;  // G
        buf[i + 2] = 235; // R
        buf[i + 3] = 255; // A
      }
    }
  }
  return electron.nativeImage.createFromBitmap(buf, { width: size, height: size });
}

// Taskbar overlay dot when cloud sync is offline (cloud-activated devices only)
let syncBadgeTimer = null;
function startSyncBadgeWatcher() {
  const redDot = makeStatusDot();
  const check = async () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (!fs.existsSync(CLOUD_CONFIG_FILE)) {
      mainWindow.setOverlayIcon(null, '');
      return;
    }
    try {
      const response = await fetch(`http://127.0.0.1:${process.env.SYNC_AGENT_PORT}/status`, { signal: AbortSignal.timeout(2000) });
      const status = response.ok ? await response.json() : null;
      if (status && status.online === false) {
        mainWindow.setOverlayIcon(redDot, 'Cloud sync offline');
      } else {
        mainWindow.setOverlayIcon(null, '');
      }
    } catch (e) {
      // agent not running yet - no badge
      mainWindow.setOverlayIcon(null, '');
    }
  };
  check();
  syncBadgeTimer = setInterval(check, 60_000);
}

function showMainWindowIfAllowed() {
  if (global.__posnicStartHidden) return;
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.show();
}

// The web UI reports the logged-in user's branch list (and reacts to switch
// requests) so the tray can offer one-click branch switching.
ipcMain.handle('tray:set-branches', (_event, data) => {
  trayBranches = {
    branches: Array.isArray(data?.branches) ? data.branches.slice(0, 20) : [],
    currentName: data?.currentName || null
  };
  if (tray && tray.rebuildMenu) tray.rebuildMenu();
  return true;
});

/*
 * The application icon, in a format this operating system can read.
 *
 * .ico is a Windows container. macOS and Linux cannot load one, so every place
 * that asked for app.ico got nothing off Windows - the tray silently failed
 * with "Failed to load image from path", and the windows fell back to a
 * generic icon. A shop on Ubuntu had an unbranded application and no tray at
 * all, which is also how the "close to tray" behaviour quietly stopped
 * existing there.
 *
 * PNG works on all three, so only Windows needs the .ico - and it genuinely
 * does, because that is what Windows wants for a taskbar and tray at multiple
 * sizes from one file.
 */
function appIconPath() {
  const file = process.platform === 'win32' ? 'app.ico' : 'app.png';
  const candidates = app.isPackaged
    ? [path.join(process.resourcesPath, file), path.join(process.resourcesPath, 'app.ico')]
    : [
        path.join(__dirname, '..', 'builds', file === 'app.png' ? 'icon-256.png' : 'app.ico'),
        path.join(__dirname, '..', 'builds', 'app.ico'),
      ];
  /* The .ico is kept as a last resort rather than returning nothing: a wrong
     icon is better than a missing window. */
  return candidates.find((p) => { try { return fs.existsSync(p); } catch (e) { return false; } }) || candidates[0];
}

function createTray() {
  try {
    const iconPath = appIconPath();
    if (!fs.existsSync(iconPath)) return;

    tray = new Tray(iconPath);
    tray.setToolTip('Posnic');

    const rebuild = () => {
      const branchItems = trayBranches.branches.length
        ? [
            {
              label: trayBranches.currentName
                ? `Branch: ${trayBranches.currentName}`
                : 'Switch Branch',
              submenu: trayBranches.branches.map((b) => ({
                label: b.name,
                type: 'radio',
                checked: !!b.current,
                click: () => {
                  if (mainWindow) {
                    mainWindow.show();
                    mainWindow.focus();
                    mainWindow.webContents.send('tray:switch-branch', b.id);
                  }
                }
              }))
            },
            { type: 'separator' }
          ]
        : [];

      tray.setContextMenu(Menu.buildFromTemplate([
        {
          label: 'Open Posnic',
          click: () => { global.__posnicStartHidden = false; if (mainWindow) { mainWindow.show(); mainWindow.focus(); } }
        },
        { type: 'separator' },
        ...branchItems,
        { label: 'App Settings', click: () => openAppSettings('app') },
        { label: 'Hardware Manager', click: () => openHardwareManager() },
        { label: 'Backup Manager', click: () => openBackupManager() },
        { label: 'Updates & Recovery', click: () => openUpdateManager() },
        { label: 'Posnic Cloud...', click: () => openCloudManager() },
        { type: 'separator' },
        {
          label: extensionStartup.reason ? 'Exit extension safe mode' : 'Restart without extensions',
          click: () => {
            restartWithoutExtensions = !extensionStartup.reason;
            if (extensionStartup.reason && !extensionStartup.exitSafeMode()) {
              dialog.showErrorBox('Extension safe mode', 'Could not reset the startup safety record. Check profile storage before restarting.');
              return;
            }
            relaunchAfterQuit = true;
            app.quit();
          }
        },
        {
          label: 'Restart App',
          /* The flag rather than app.relaunch() here: the graceful shutdown has to
             run first, stopping the API and the database, and the relaunch is armed
             at the end of it on the quit path that actually honours it. */
          click: () => { relaunchAfterQuit = true; app.quit(); }
        },
        { label: 'Quit Posnic', click: () => app.quit() }
      ]));
    };
    rebuild();
    tray.rebuildMenu = rebuild;
    tray.on('click', () => { global.__posnicStartHidden = false; if (mainWindow) { mainWindow.show(); mainWindow.focus(); } });
  } catch (err) {
    console.warn('[Tray] Could not create tray icon:', err.message);
  }
}

let cloudWindow = null;
let profilesWindow = null;
function openShopProfiles() {
  if (profilesWindow && !profilesWindow.isDestroyed()) return profilesWindow.focus();
  profilesWindow = new BrowserWindow({ width: 640, height: 570, title: 'Shops on this computer', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true } });
  profilesWindow.on('closed', () => { profilesWindow = null; });
  profilesWindow.loadFile(path.join(__dirname, 'shop-profiles.html'));
}
function assertProfilesWindow(event) {
  if (!profilesWindow || event.sender !== profilesWindow.webContents || event.senderFrame !== event.sender.mainFrame ||
      require('url').fileURLToPath(event.senderFrame.url) !== path.join(__dirname, 'shop-profiles.html')) throw new Error('Open Shops on this computer.');
}
async function currentShopName() {
  const db = global.mongooseConnection?.db;
  if (db) {
    const branch = await db.collection('branches').findOne({}, { projection: { branch_name: 1 } });
    profiles.rename(branch?.branch_name);
  }
  return profiles.state.shops.find(shop => shop.id === runningProfile).name;
}
ipcMain.handle('shops:current', async event => {
  if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) throw new Error('Open the main shop window.');
  return { name: await currentShopName(), multiple: profiles.state.shops.length > 1 };
});
ipcMain.handle('shops:manage', event => {
  if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) throw new Error('Open the main shop window.');
  openShopProfiles();
});
ipcMain.handle('shops:list', async event => {
  assertProfilesWindow(event);
  await currentShopName();
  return { ...profiles.state, connected: fs.existsSync(CLOUD_CONFIG_FILE) };
});
ipcMain.handle('shops:open', async (event, id) => {
  assertProfilesWindow(event);
  if (nextProfile || cloudConnectionBusy || id === runningProfile) throw new Error('Shop switch unavailable.');
  if (id === 'connect') { openCloudManager(); profilesWindow.close(); return; }
  if (id === 'add' && (mongoDBManager?.usingExternal || !mongoDBManager?.mongoProcess)) {
    throw new Error('A separate shop requires the desktop-managed database.');
  }
  if (id !== 'add') profiles.directory(id);
  nextProfile = id === 'add' ? profiles.add() : id;
  relaunchAfterQuit = true;
  app.quit();
});
function openCloudManager() {
  if (cloudWindow && !cloudWindow.isDestroyed()) {
    cloudWindow.focus();
    return;
  }
  cloudWindow = new BrowserWindow({
    width: 620,
    height: 780,
    minWidth: 480,
    minHeight: 560,
    icon: appIconPath(),
    title: 'Posnic Cloud',
    autoHideMenuBar: true,
    resizable: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      /* sandbox and webSecurity match the main window. They were absent here,
         which made these the weakest renderers in the application. */
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      preload: path.join(__dirname, 'preload.js')
    }
  });
  cloudWindow.setMenuBarVisibility(false);
  cloudWindow.on('closed', () => { cloudWindow = null; });
  cloudWindow.loadFile('src/cloud-setup.html').catch((error) => {
    console.error('Failed to load Posnic Cloud window:', error);
  });
}

function openBackupManager() {
  if (backupWindow) {
    backupWindow.focus();
    return;
  }

  backupWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    icon: appIconPath(),
    title: 'Backup Manager',
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      /* sandbox and webSecurity match the main window. They were absent here,
         which made these the weakest renderers in the application. */
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      preload: path.join(__dirname, 'preload.js')
    }
  });
  backupWindow.setMenuBarVisibility(false);

  backupWindow.loadFile('src/backup-manager.html').catch((error) => {
    console.error('Failed to load Backup Manager:', error);
    if (backupWindow && !backupWindow.isDestroyed()) {
      backupWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(`
        <html>
          <body style="font-family:Arial;padding:40px;background:#f5f6fa">
            <h2>Backup Manager could not be opened</h2>
            <p>${String(error.message || error)}</p>
            <p>Please install the latest Posnic build.</p>
          </body>
        </html>
      `)}`);
    }
  });

  backupWindow.on('closed', () => {
    backupWindow = null;
  });
}

// Open hardware manager window
function openHardwareManager(section) {
  if (hardwareWindow) {
    if (section) hardwareWindow.webContents.send('desktop:navigate', section);
    hardwareWindow.focus();
    return;
  }

  hardwareWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    icon: appIconPath(),
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      /* sandbox and webSecurity match the main window. They were absent here,
         which made these the weakest renderers in the application. */
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      preload: path.join(__dirname, 'preload.js')
    }
  });
  hardwareWindow.setMenuBarVisibility(false);

  hardwareWindow.loadFile('src/hardware-manager.html', section ? { hash: section } : {});

  hardwareWindow.on('closed', () => {
    hardwareWindow = null;
  });

  if (hardwareManager) {
    hardwareManager.setMainWindow(hardwareWindow);
  }
}

// Open update manager window
let updateWindow = null;
function openUpdateManager() {
  if (updateWindow) {
    updateWindow.focus();
    return;
  }

  updateWindow = new BrowserWindow({
    width: 700,
    height: 800,
    icon: appIconPath(),
    title: 'Software Update Manager',
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      /* sandbox and webSecurity match the main window. They were absent here,
         which made these the weakest renderers in the application. */
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      preload: path.join(__dirname, 'preload.js')
    },
    parent: mainWindow,
    modal: false
  });
  updateWindow.setMenuBarVisibility(false);

  updateWindow.loadFile('src/update-manager.html');

  updateWindow.on('closed', () => {
    updateWindow = null;
  });
}

// App ready
/**
 * Wait for the closing instance to actually go, then take the lock.
 *
 * @returns {Promise<boolean>} true if this process may now start
 *
 * Two things have to become true, and they are not the same thing: the old
 * process has to exit, and this one has to succeed in acquiring the lock it
 * previously failed to get. Checking only the pid would race - the process can
 * be gone a moment before the lock is released - so this asks for the lock
 * each time round and only believes it when it is granted.
 */
async function awaitPreviousShutdown(previous) {
  showWaitingForPrevious(require('electron'));

  const deadline = Date.now() + 45_000;   // longer than the 25s shutdown budget
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 250));

    if (app.requestSingleInstanceLock({ startedAt: new Date().toISOString(), pid: process.pid })) {
      const waited = Math.round((45_000 - (deadline - Date.now())) / 100) / 10;
      console.log(`[Main] The previous instance has closed after ${waited}s; starting`);
      return true;
    }

    /* If the old process has gone but the lock is still not ours, something
       else holds it - a genuinely separate instance - and waiting longer will
       not help. */
    if (!shutdownState.isAlive(previous.pid)) {
      console.log('[Main] The previous process has gone but the lock is held elsewhere');
      return false;
    }
  }
  return false;
}

/*
 * SOUND WITHOUT SOMEBODY TOUCHING THE MACHINE FIRST.
 *
 * Chromium refuses to play audio until the page has been interacted with. On a
 * counter till that is invisible - somebody is clicking it all day. On the
 * machine at the pass it is the whole problem: it sits untouched for hours,
 * which is exactly when a ticket needs announcing, and the chime would be
 * refused with nothing in any log to say why.
 *
 * Set before the app is ready, because a command line switch after that is
 * ignored.
 */
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

app.whenReady().then(async () => {
  require('./print-temp-files').cleanup(app.getPath('temp'));
  console.log('='.repeat(55));
  /* Named the platform it is actually on. The banner said "Windows" in
     every log, including the ones a Linux and macOS shop send us when
     something is wrong - which is a small thing that makes a support
     reader doubt everything under it. */
  const PLATFORM_NAME = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' }[process.platform]
    || process.platform;
  console.log(`   Posnic for ${PLATFORM_NAME}`);
  console.log('='.repeat(55));
  console.log('');

  /*
   * Before anything else, so a double-click has something to show for itself.
   *
   * Ports, the database and the API take a few seconds, and with nothing on
   * screen the shop assumes the click missed and clicks again. It is closed by
   * closeSplash() as soon as a real window is up - see createWindow.
   */
  showSplash(require('electron'), {
    /* Not for a scheduled backup, which runs with nobody watching and must
       not put a window on the screen of whoever is logged in at ten at
       night; nor for a start minimised to the tray. */
    hidden: global.__posnicStartHidden
      || process.argv.some((a) => a.startsWith('--scheduled-task=')),
  });

  /*
   * If the last session is still closing, wait for it here.
   *
   * Nothing below this can run until it has finished: it still holds the
   * database files and the ports. So this blocks startup deliberately - but it
   * blocks it with a window on screen saying why, which is the entire
   * difference between this and what happened before.
   */
  if (waitingForPreviousShutdown) {
    const opened = await awaitPreviousShutdown(waitingForPreviousShutdown);
    if (!opened) {
      /* It never let go. Two instances sharing one database is far worse than
         a launch that gives up, so this gives up - loudly, in the log, and
         with the splash taken down rather than left spinning. */
      console.error('[Main] The previous instance never released the lock; exiting');
      closeSplash();
      app.exit(0);
      return;
    }
  }

  /*
   * Settle the local ports before anything tries to bind one.
   *
   * Everything downstream - the bundled database, the API, the sync agent and
   * the saved credentials - reads these from the environment, so this is the
   * only place the numbers are decided.
   */
  try {
    const { resolveLocalPorts, resolveSyncStatusPort } = require('./local-ports');
    const ports = await resolveLocalPorts({
      appName: app.getName(),
      userDataPath: app.getPath('userData'),
      isolated: customUserData,
      ownsMongo: port => new MongoDBManager()._ownsRunningMongo(port),
    });
    process.env.SYNC_AGENT_PORT = String(await resolveSyncStatusPort(ports));
    process.env.POSNIC_MONGO_PORT = String(ports.mongoPort);
    process.env.POSNIC_RESOLVED_MONGO_PORT = String(ports.mongoPort);
    if (process.env.MONGODB_URI) {
      process.env.MONGODB_URI = require('./cloud-local-mongo').resolvedLocalUri(process.env.MONGODB_URI);
    }
    process.env.PORT = String(ports.apiPort);
    if (!process.env.MONGODB_URI) {
      /* mongod is deliberately bound to IPv4 loopback only. `localhost` may
         resolve to ::1 first on Linux, which leaves a healthy bundled database
         unreachable and makes first launch look like an installation failure. */
      process.env.MONGODB_URI = `mongodb://127.0.0.1:${ports.mongoPort}/PosnicPro`;
    }
    console.log(`  - database port: ${ports.mongoPort}${ports.reused ? ' (as before)' : ''}`);
    console.log(`  - application port: ${ports.apiPort}`);
    if (ports.movedFromPreferred) {
      console.log('    (something else held the usual port, so a free one was taken)');
    }
  } catch (err) {
    // Nothing can work without ports, so say so plainly and stop rather than
    // failing later with a stack trace about a socket.
    //
    // Only a genuine port clash gets the "close the other program" advice.
    // Everything else that can go wrong here - a module missing from the
    // package, a read-only data folder - is our problem, not the shop's, and
    // telling them to close another program sends them hunting for something
    // that is not there.
    console.error('[startup] ' + (err && err.stack ? err.stack : err));
    const isPortClash = err && err.code === 'NO_FREE_PORT';
    dialog.showErrorBox(
      'Cannot start',
      isPortClash
        ? `${err.message}\n\nClose the other program and start again, or contact support.`
        : `${err && err.message ? err.message : err}\n\nThis is a fault in the application, not ` +
          `something you can fix. Please contact support and quote the message above.`
    );
    app.quit();
    return;
  }
  console.log('');
  console.log('Environment:');
  console.log('  - isPackaged:', app.isPackaged);
  console.log('  - __dirname:', __dirname);
  console.log('  - process.resourcesPath:', process.resourcesPath);
  console.log('  - app.getAppPath():', app.getAppPath());
  console.log('');

  // Clearing cache every time forces the frontend to reload every asset.
  // Keep it available as an opt-in troubleshooting operation.
  if (process.env.POSNIC_CLEAR_CACHE === '1') {
    await clearStartupBrowserCache();
  }

  // POS product names trigger squiggles everywhere - not a document editor
  try { session.defaultSession.setSpellCheckerEnabled(false); } catch (e) { /* older electron */ }

  // Windows taskbar Jump List (right-click the taskbar icon)
  try {
    if (!customUserData) app.setUserTasks([
      { program: process.execPath, arguments: '--open=hardware', title: 'Hardware Manager', description: 'Printers, scanners, scales', iconPath: process.execPath, iconIndex: 0 },
      { program: process.execPath, arguments: '--open=backup', title: 'Backup Manager', description: 'Local backups', iconPath: process.execPath, iconIndex: 0 },
      { program: process.execPath, arguments: '--open=update', title: 'Software Update', description: 'Check for updates', iconPath: process.execPath, iconIndex: 0 },
      { program: process.execPath, arguments: '--open=cloud', title: 'Posnic Cloud', description: 'Sync status', iconPath: process.execPath, iconIndex: 0 }
    ]);
  } catch (e) { /* non-Windows or unsupported */ }

  /*
   * A scheduled run: do the job and leave, without ever showing a window.
   *
   * Backups are a setInterval inside this application, so they only happen
   * while it is open. A shop that closes at nine and opens at nine gets no
   * overnight backup, and the morning that matters is the one where the disk
   * does not come back. The Cloud edition has no such problem - that work runs
   * on the server - so this is for the local edition, where the operating
   * system's scheduler is the only thing that can do it.
   *
   * It runs as the real application rather than as a bare script, and that is
   * the point. ELECTRON_RUN_AS_NODE would be lighter, but under it
   * require('electron') fails, so safeStorage is unreachable - and the database
   * password is wrapped with safeStorage. A plain script could not decrypt its
   * own credentials. Started this way, everything that normally works works.
   *
   * scheduled-task.js generates the exact command with the real paths filled
   * in; docs/USER_GUIDE.md explains it for a shopkeeper.
   */
  const scheduledArg = process.argv.find((a) => a.startsWith('--scheduled-task='));
  if (scheduledArg) {
    await runScheduledTaskAndExit(scheduledArg.split('=')[1]);
    return;
  }

  // Show UI immediately while MongoDB and the API initialize.
  createWindow();
  createMenu();
  createTray();
  startSyncBadgeWatcher();

  // Initialize MongoDB manager
  mongoDBManager = new MongoDBManager();
  startupPerformance.mongoStartedAt = Date.now();
  updateStartupStatus('mongo', 'Starting database...', 'Preparing local data', 15);

  // Try to start bundled MongoDB first
  if (mongoDBManager.checkBundledMongoExists()) {
    console.log(' Bundled MongoDB found');
    try {
      await mongoDBManager.start();
      startupPerformance.mongoReadyMs =
        Date.now() - startupPerformance.mongoStartedAt;
      updateHealthStatus({
        mongodb: 'ready',
        mongodbReadyAt: new Date().toISOString(),
        mongodbReadyMs: startupPerformance.mongoReadyMs,
        api: 'starting'
      });
      updateStartupStatus('api', 'Starting API Server...', 'Loading application services', 45);
      console.log(' Bundled MongoDB is running\n');
    } catch (error) {
      updateHealthStatus({
        status: 'error',
        mongodb: 'failed',
        lastError: {
          name: error.name,
          message: error.message,
          code: error.code
        }
      });
      console.error('  Failed to start bundled MongoDB:', error.message);
      console.log('Checking for a system MongoDB service...\n');
      // Fail fast with an actionable screen instead of hanging on a dead DB.
      const systemMongoAvailable = await mongoDBManager._ownsRunningMongo();
      if (!systemMongoAvailable) {
        updateStartupStatus(
          'error',
          'Database could not be started',
          error.code === 'MONGODB_PROFILE_MISMATCH' ? error.message :
            error.message + ' Check available disk space and the database log before retrying. Your data has not been repaired or reset.'
        );
        return; // do not start the API against a dead database
      }
      console.log(` System MongoDB responding on ${process.env.POSNIC_MONGO_PORT} - continuing\n`);
    }
    // If the database process dies mid-session (power event, OOM), restart it
    // once automatically instead of leaving the POS frozen.
    mongoDBManager.onUnexpectedExit = require('./database-restart')({
      stopping: () => shutdownInProgress,
      start: () => mongoDBManager.start({ allowRepair: false }),
      status: state => updateHealthStatus({ mongodb: state, mongodbRecoveryAt: new Date().toISOString() }),
      failed: error => {
        console.error('MongoDB recovery stopped:', error.code || error.name);
        dialog.showErrorBox('Posnic - Database stopped', error.message + '\nYour data has not been reset or repaired.');
      }
    });
  } else {
    console.log(' Bundled MongoDB not found');
    const systemMongoAvailable = await mongoDBManager._ownsRunningMongo();
    if (!systemMongoAvailable) {
      updateStartupStatus(
        'error',
        'Database not found',
        'This installation is missing its database component. Please reinstall Posnic.'
      );
      return;
    }
    console.log(` Using system MongoDB on ${process.env.POSNIC_MONGO_PORT}\n`);
  }

  // Initialize hardware manager
  hardwareManager = new HardwareManager();
  if (process.platform === 'win32') {
    try { hardwareManager.getWindowsPrintQueue(); }
    catch (error) { console.error('[Print] Recovery state needs attention:', error.message); }
  }
  console.log('HardwareManager initialized');

  /*
   * Start the raw print helper before the first sale, not on it.
   *
   * Starting PowerShell and compiling its interop class costs 350 to 550 ms.
   * Paid here it is paid once, while nobody is waiting; paid on the first
   * receipt it is paid in front of a customer. Failure is not fatal: the
   * print path falls back to a per-job spawn exactly as it always did.
   */
  require('./raw-print-service').warm().then((ok) => {
    console.log(ok ? 'Raw print helper warm' : 'Raw print helper unavailable; pending jobs remain in recovery');
  });

  // Initialize KOT manager
  /* Given the printer, a kitchen ticket goes out as ESC/POS like a receipt
     instead of through a window and a PDF. See src/escpos-kot.js. */
  kotManager = new KOTManager({ hardware: hardwareManager });
  console.log('KOTManager initialized');

  /*
   * AND START IT, if this till has already been told where its kitchen is.
   *
   * Constructing the manager is not the same as running it. The only thing
   * that ever called startPolling was the Hardware Manager window, so after
   * every restart, update or power cut a restaurant printed NOTHING in the
   * kitchen until somebody happened to open that window and land on the KOT
   * tab - not by the event, which returns early unless isPolling, and not by
   * the safety-net poll, which was not running either. To a kitchen that
   * presents as "printing is very slow", because tickets arrive whenever
   * someone opens a settings screen.
   *
   * The saved config is complete and sitting on disk; it was only ever being
   * read back by that window. A till that has never been given a kitchen
   * printer starts nothing, exactly as before. Same reasoning as BillManager
   * below, which has always started itself.
   */
  (async () => {
    try {
      const kotConfig = await kotManager.loadConfig();
      const printers = Array.isArray(kotConfig && kotConfig.printerNames)
        ? kotConfig.printerNames.filter((n) => n && String(n).trim())
        : [];
      if (kotConfig && kotConfig.enabled !== false && kotConfig.branchId && printers.length) {
        await kotManager.startPolling(kotConfig);
        console.log('KOT polling restored from saved settings at startup');
      } else {
        console.log('KOT polling not started: no kitchen printer is configured on this till');
      }
    } catch (error) {
      /* A kitchen printer that cannot be started must never stop the till
         from opening. The Hardware Manager window can still start it. */
      console.error('KOT polling could not be started at startup:', error && error.message);
    }
  })();

  /*
   * THE BILL A WAITER ASKED FOR FROM THE FLOOR.
   *
   * Started unconditionally, unlike the KOT poller, because there is nothing
   * to configure: the bill goes to the same printer a receipt already goes to,
   * and the branch is the one this till serves. A shop that never uses the
   * handset simply finds nothing waiting, ten seconds at a time, against its
   * own API on localhost.
   *
   * The branch is looked up rather than asked for. Hardware Manager had to
   * demand a 24 character ObjectId typed by hand once, and that was a leftover
   * from when it was a separate application that could not know which shop it
   * served. This one runs inside the till, so it looks.
   */
  billManager = new BillManager(hardwareManager, {
    observeCloudDenial,
    /*
     * WHETHER TO ASK THE CLOUD AT ALL, read fresh on every pass.
     *
     * Off unless a shop turned it on. A handset on the shop's own Wi-Fi is
     * served in-process by the API running inside this very executable, so the
     * near path needs nothing configured and no packet leaves the building.
     * The far path is for the shop whose waiters are on mobile data, and a
     * till that polls a tenant it never uses is pure waste.
     *
     * A function rather than a value so the switch takes effect on the next
     * tick instead of the next restart.
     */
    findCloudPrint: async () => {
      try {
        const relay = require('./device-preferences').cloudPrintRelay();
        if (relay.enabled && (relay.apiUrl || process.env.POSNIC_CLOUD_API) && await pairedCloudPaused()) {
          return { ...relay, enabled: false };
        }
        return relay;
      } catch (e) {
        return { enabled: false, apiUrl: '', key: '' };
      }
    },
    /* The counter's roll, not whatever Windows calls the default. See
       src/device-preferences.js for why this had to be readable from here. */
    findReceiptPrinter: async () => {
      try {
        return require('./device-preferences').receiptPrinterName();
      } catch (e) {
        return null;
      }
    },
    findBranchId: async () => {
      /* Whatever the kitchen printer was told, if anything - the same shop
         either way - and otherwise the only branch there is. */
      try {
        const kotConfig = kotManager ? await kotManager.loadConfig() : null;
        if (kotConfig && kotConfig.branchId) return kotConfig.branchId;
      } catch (e) {
        /* no kitchen config yet; fall through and look for ourselves */
      }
      try {
        const branches = await readLocalBranches();
        if (branches.length === 1) return branches[0].id;
      } catch (e) {
        /* the database is not up yet; the next poll will try again */
      }
      return '';
    },
  });
  // Polling begins after the local API has successfully started.

  /*
   * The sound an online order makes.
   *
   * Constructed here, before any window exists, because it listens on the
   * process event bus - the API runs in this process and emits there when an
   * order arrives - and hands the tone to whatever window is open at the time.
   * A till with no window open makes no sound, which is right: there is nobody
   * standing there to hear it.
   */
  orderAlert = new OrderAlert({
    getWindow: () => mainWindow,
    onAccepted: (payload) => {
      // A configured printer announces its own ticket once it claims the job.
      // A speaker-only kitchen must not depend on that printer poller running.
      if (kotManager && kotManager.isPolling) return false;
      const wants = kitchenAnnounce.settings();
      if (!wants.ting && !wants.speak) return false;
      return require('./order-alert').announceKitchenTicket(
        () => require('./order-alert').speakingWindow(BrowserWindow), payload.ticket, wants
      );
    },
  });
  /* So the per-machine switch can find userData without importing electron
     itself, which is what lets it be read in a test. */
  kitchenAnnounce.useApp(app);
  require('./kitchen-audio').install({app, BrowserWindow, ipcMain});
  console.log('OrderAlert initialized');

  /*
   * AND THE SHOP'S OWN RULE CAN STOP IT TOO.
   *
   * "Auto cancel after ten minutes" is an answer, so the alarm has nothing
   * left to ask about. The API is what carries the rule out - it is where the
   * order lives, and a shop served from the cloud has no till - and it says so
   * on the same process bus the arrival came in on.
   *
   * Only ever AFTER the order has actually moved. The till used to silence
   * itself the moment its own policy spoke, with nothing acting on it, and a
   * stopped alarm is a promise that somebody dealt with it.
   */
  try {
    process.on('posnic:order-resolved', (payload) => {
      if (orderAlert && payload && payload.saleId) orderAlert.resolve(payload.saleId);
    });
  } catch (e) {
    /* A shop with a noise it stops by hand is where this was before. */
  }

  /* Somebody dealt with the queue. The alarm repeats until it is empty, and
     this is how the page says an order stopped waiting. */
  /* Turned on once, on the machine by the pass. Off everywhere else, so an
     update never makes a counter till start talking in front of customers. */
  /* Two switches: the chime and the reading. A kitchen that knows to look at
     the printer wants the first and comes to resent the second. */
  ipcMain.handle('kitchen-announce:get', () => kitchenAnnounce.settings());
  ipcMain.handle('kitchen-announce:set', (_event, next) => kitchenAnnounce.set(next));

  /*
   * A BUTTON THAT PROVES IT.
   *
   * Until this existed, the only way to learn whether a kitchen would hear
   * anything was to send a real order to a real kitchen. Nobody is going to do
   * that on a shop's opening night, so nobody did, and the feature sat unheard
   * for its whole life. Both faults in it were found by reading a log, not by
   * listening.
   *
   * It goes down the road a real ticket takes: the same switches, the same
   * tone, the same sentence, the same window. A test that took a shortcut
   * would be the thing that passes while the kitchen stays silent.
   *
   * It says WHY when nothing happens, because "I pressed it and nothing
   * happened" is exactly where this feature has spent its life.
   */
  /*
   * WHICH BELLS A SHOP CAN PICK FROM, and how to hear one.
   *
   * Owner: "how about user picks the bell sound as choice how you gave me."
   *
   * The names come from the file that makes the sounds, so the list on the
   * settings page and the setting it writes cannot drift apart: a bell that is
   * not offered cannot be chosen, and one that is chosen is always offered.
   */
  ipcMain.handle('kitchen-announce:bells', () => require('./order-alert').bellChoices());
  ipcMain.handle('kitchen-announce:preview', (_event, kind, which) =>
    require('./order-alert').bellSound(kind, which)
  );

  ipcMain.handle('kitchen-announce:test', () => {
    const wants = kitchenAnnounce.settings();
    if (!wants.ting && !wants.speak) return { played: false, reason: 'off' };

    const played = require('./order-alert').announceKitchenTicket(
      () => require('./order-alert').speakingWindow(BrowserWindow),
      {
        table: '5',
        items: [
          { item_name: 'Chicken Biryani', item_quantity: 1 },
          { item_name: 'Butter Naan', item_quantity: 2 },
        ],
      },
      wants
    );

    return { played, reason: played ? 'ok' : 'no-window', ting: wants.ting, speak: wants.speak };
  });

  ipcMain.handle('order-alert:resolve', (_event, saleId) => {
    if (orderAlert) orderAlert.resolve(saleId);
    return true;
  });
  ipcMain.handle('order-alert:clear', () => {
    if (orderAlert) orderAlert.clear();
    return true;
  });

  // Setup IPC handlers
  setupHardwareIPC(hardwareManager, kotManager, billManager);
  console.log('Hardware IPC handlers registered');

  /*
   * KEEP THE MACHINE AWAKE WHILE THE SHOP IS TRADING, and catch up the moment
   * it wakes.
   *
   * Owner: "desktop app system got logged out or screen lock, then also our app
   * should keep wake." A sleeping till stops printing while the screen still
   * says Posnic and nothing reports a fault - the waiter's phone says sent and
   * no paper comes out.
   *
   * The drain is registered rather than called on a timer: a till asleep for two
   * hours wakes with a queue behind it and a thirty second poll that did not
   * run. Thirty seconds at a pass with no ticket is how a cook reprints by hand,
   * and that is how a wake-up becomes a duplicate.
   */
  try {
    const power = require('./till-stays-awake');
    power.start(!!kotManager?.isPolling);
    power.whenWokenUp(() => {
      /* Every path that collects work, not only the local one: a till that
         slept through a cloud-relayed bill has to ask for that too. */
      if (kotManager && typeof kotManager._poll === 'function') kotManager._poll();
      if (billManager && typeof billManager._poll === 'function') billManager._poll();
      if (billManager && typeof billManager._pollCloud === 'function') billManager._pollCloud();
    });
  } catch (e) {
    console.warn('[power] did not start:', e && e.message);
  }

  /*
   * Bring back any kitchen screen this machine was told to drive.
   *
   * Wrapped, and deliberately after everything that matters. A kitchen screen
   * is an accessory; the till is the shop, and nothing about a second display
   * may stop a sale. A shop that has configured none opens none.
   */
  try {
    require('./kitchen-screen').start();
  } catch (e) {
    console.warn('[kitchen-screen] did not start:', e && e.message);
  }

  /*
   * AND SOMETHING TO PUT ON THEM.
   *
   * `setTickets` is the only way anything reaches a kitchen screen and it was
   * called from nowhere, so a screen on a wall showed an empty list for ever
   * while setup mode filled itself with samples and looked perfect. This is
   * the feed. Resolve the branch lazily: the local server may not be ready
   * yet and a kitchen screen does not require a configured kitchen printer.
   */

  // Start server
  startServer();
});

/*
 * Tell the shop when a handset cannot reach this till, and offer to fix it.
 *
 * The Captain app finds the till by sweeping the shop Wi-Fi, so everything it
 * does depends on Windows letting this machine answer. When Windows does not,
 * it does not refuse - it drops the packet. The handset shows an empty screen,
 * the till shows a working one, and nobody can tell that apart from a dead
 * router. See handset-reachability.js for the two ways a correctly installed
 * till ends up in that state.
 *
 * Three rules this follows, none of them optional:
 *
 *   NOTHING IS CHANGED WITHOUT BEING ASKED. The repair needs an administrator,
 *   and a machine-level firewall rule is not something to add to a shop's till
 *   while they are looking the other way.
 *
 *   SILENT UNLESS THE SHOP USES HANDSETS. module_captain_enable, read with the
 *   explicit opt-in and restaurant settings.
 *
 *   SILENT UNLESS SOMETHING IS ACTUALLY WRONG. A machine that cannot be read
 *   produces no dialog at all; see verdict().
 */
async function reportHandsetReachability() {
  if (process.platform !== 'win32') return;

  const handsets = require('./handset-reachability');
  const branches = await readLocalBranches();
  if (!branches.length) return;                 // still setting up
  if (!handsets.captainIsOn(branches)) return;  // no handsets in this shop

  const exePath = process.execPath;
  const result = await handsets.check({ exePath, port: apiPort(), lanIp: require('./hardware-ipc').getLocalIP() });
  console.log(`[Handsets] ${result.kind} on ${result.network || 'this network'} (${result.category || 'unknown'})`);
  if (result.ok) return;

  /*
   * Keyed on the fault and the network profile, not on the network name. A
   * shop that has said "we do not use handsets" should stay quiet on every
   * network; a shop whose firewall then develops a different fault should not.
   */
  const fingerprint = `handsets:${result.kind}:${result.category}`;
  const dismissed = readHealthDismissals() || [];
  if (dismissed.includes(fingerprint)) {
    console.log('[Handsets] known finding, dialog suppressed:', fingerprint);
    return;
  }

  const target = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  const answer = await dialog.showMessageBox(target, {
    type: 'warning',
    title: 'Handsets cannot reach this till',
    message: 'Staff phones running the Captain app will not be able to send orders to this computer.',
    detail: `${handsets.explain(result)}\n\n`
      + 'Posnic itself is running normally. Allowing it through Windows Firewall needs an '
      + 'administrator, so Windows will ask for permission first.',
    buttons: ['Allow through Windows Firewall', 'Not now', 'We do not use handsets'],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });

  if (answer.response === 2) {
    writeHealthDismissals([...dismissed, fingerprint]);
    console.log('[Handsets] dismissed; a different problem will still be reported');
    return;
  }
  if (answer.response !== 0) return;

  const fixed = await handsets.applyFix({ exePath });
  if (!fixed.ok) {
    console.warn('[Handsets] the firewall rule was not created:', fixed.error);
    await dialog.showMessageBox(target, {
      type: 'info',
      title: 'Firewall repair did not complete',
      message: 'Windows did not complete the requested firewall repair.',
      detail: 'Permission may have been declined, or Windows could not apply the rule. '
        + 'The repair may be incomplete. Please share the support log if help is needed.',
      buttons: ['OK'],
      noLink: true,
    });
    return;
  }

  /* Say whether it worked, by looking again rather than by assuming. */
  const after = await handsets.check({ exePath, port: apiPort(), lanIp: require('./hardware-ipc').getLocalIP() });
  console.log(`[Handsets] after repair: ${after.kind}`);
  await dialog.showMessageBox(target, {
    type: after.ok ? 'info' : 'warning',
    title: after.kind === 'reachable' ? 'Firewall rule verified' : 'Firewall check incomplete',
    message: after.kind === 'reachable'
      ? 'A Windows Firewall allow rule was found for this network.'
      : 'The repair finished, but access from staff phones has not been verified.',
    detail: after.kind === 'reachable'
      ? 'Try connecting the Captain app from a staff phone on the same shop network.'
      : `${handsets.explain(after)}\n\nThis check is for Captain staff phones, not the weighing scale. Please share the support log if help is needed.`,
    buttons: ['OK'],
    noLink: true,
  });
}

/*
 * Put the brand shipped inside the installer in place, once.
 *
 * refreshBrand() fetches branding from the cloud, but gives up immediately
 * when the till has not paired yet -- which is every fresh install. So a
 * customer who paid for white label, uploaded their logo and built their own
 * installer still met a Posnic sign-in screen, the first thing their staff
 * ever see. A branded build now carries the same three files the cloud would
 * have sent, and this copies them across on first launch.
 *
 * Only when there is nothing there already: the cloud is the authority once a
 * till is paired, and this must never overwrite a newer logo with the one
 * baked in months ago.
 */
function seedBrandFromBuild() {
  try {
    const seedDir = app.isPackaged
      ? path.join(process.resourcesPath, 'brand-seed')
      : path.join(__dirname, '..', 'builds', 'brand-seed');
    if (!fs.existsSync(path.join(seedDir, 'brand.json'))) return;   // stock build

    /*
     * Re-seed when the installer carries different artwork to what is on disk.
     *
     * This used to return the moment a brand file existed, so reinstalling
     * with corrected logos changed nothing: the first install's artwork stayed
     * for ever and the only way out was deleting the folder by hand.
     *
     * A brand fetched from the cloud still wins and is never touched. The
     * cloud is the authority once a shop connects, and its descriptor is
     * recognisable: it carries a numeric version and an updatedAt, where a
     * seed's version is the string written when the installer was branded.
     */
    if (fs.existsSync(BRAND_FILE)) {
      let current = null;
      try { current = JSON.parse(fs.readFileSync(BRAND_FILE, 'utf8')); } catch { /* rewrite it */ }

      const fromCloud = current && (typeof current.version === 'number' || current.updatedAt);
      if (fromCloud) return;

      const seeded = JSON.parse(fs.readFileSync(path.join(seedDir, 'brand.json'), 'utf8'));
      const sameArtwork = ['brand-logo.png', 'brand-login-logo.png'].every((f) => {
        const a = path.join(seedDir, f);
        const b = path.join(BRAND_DIR, f);
        if (fs.existsSync(a) !== fs.existsSync(b)) return false;
        if (!fs.existsSync(a)) return true;
        return fs.readFileSync(a).equals(fs.readFileSync(b));
      });
      if (sameArtwork && current && current.name === seeded.name && current.version === seeded.version) {
        return;
      }
      console.log('[Brand] installer carries different artwork; re-seeding');
    }

    fs.mkdirSync(BRAND_DIR, { recursive: true });
    for (const f of ['brand.json', 'brand-logo.png', 'brand-login-logo.png']) {
      const from = path.join(seedDir, f);
      if (fs.existsSync(from)) fs.copyFileSync(from, path.join(BRAND_DIR, f));
    }
    console.log('[Brand] applied the brand shipped with this installer');
  } catch (err) {
    // Branding must never be the reason a till fails to start.
    console.warn('[Brand] seed failed:', err.message);
  }
}

/*
 * Credentials for this machine's own setup endpoint.
 *
 * /api/install/add seeds a shop and /api/install/cleanup erases one, so the
 * API refuses both unless a key and secret are configured. That is right for
 * the cloud - the previous build shipped a fixed key in a public repository,
 * which meant anyone who read it could wipe any shop - but the desktop had no
 * key at all, so the API turned away its own setup wizard with "Installation
 * is not configured on this server" and no shop could be created.
 *
 * Generate a pair per installation and keep it in userData. Random, so it is
 * useless anywhere else, and never in the repository.
 */
function getInstallCredentials() {
  const file = path.join(app.getPath('userData'), '.install-credentials.json');
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (saved && saved.key && saved.secret) return saved;
  } catch (e) { /* first run, or the file was removed */ }

  const crypto = require('crypto');
  const creds = {
    key: crypto.randomBytes(24).toString('hex'),
    secret: crypto.randomBytes(24).toString('hex'),
  };
  try {
    fs.writeFileSync(file, JSON.stringify(creds), { mode: 0o600 });
  } catch (e) {
    // Not fatal: the pair still works for this run, it just is not reused.
    console.warn('[install] could not persist setup credentials:', e.message);
  }
  return creds;
}

// The wizard runs in a renderer and has to send the same pair the API checks.
ipcMain.handle('install:credentials', event => {
  assertSetupPage(event);
  return getInstallCredentials();
});

/*
 * Secrets this installation signs and encrypts with.
 *
 * These used to be constants in api/src/config/config.js, which meant every
 * Posnic in the world signed its tokens with the same string and guarded its
 * kiosk endpoints with the same key. Anyone reading the source could mint a
 * valid session for any till. Publishing the repository turns that from a
 * latent problem into an open door.
 *
 * Generated once per machine, kept beside the install credentials. Nothing to
 * configure, nothing shared between shops, and a copy of the source tells an
 * attacker nothing about anybody's installation.
 */
function getLocalSecrets() {
  const file = path.join(app.getPath('userData'), '.local-secrets.json');
  const NEEDED = ['jwtSecret', 'sessionSecret', 'encryptionKey', 'encryptionIv', 'kioskKey'];

  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (saved && NEEDED.every((k) => saved[k])) return saved;
  } catch (e) { /* first run, or the file was removed */ }

  const crypto = require('crypto');
  const secrets = {
    jwtSecret: crypto.randomBytes(48).toString('hex'),
    sessionSecret: crypto.randomBytes(48).toString('hex'),
    // AES-256-CBC wants a 32 byte key and a 16 byte IV. The shipped defaults
    // were an 18 character word and a 12 character one - the IV was not even a
    // legal length, so something downstream must have been padding it.
    encryptionKey: crypto.randomBytes(16).toString('hex'),
    encryptionIv: crypto.randomBytes(8).toString('hex'),
    kioskKey: crypto.randomBytes(32).toString('hex'),
  };
  try {
    fs.writeFileSync(file, JSON.stringify(secrets), { mode: 0o600 });
  } catch (e) {
    // Not fatal, but worth saying: regenerating these on every launch signs
    // every device out each time the app restarts.
    console.warn('[secrets] could not persist local secrets:', e.message);
  }
  return secrets;
}

function startServer() {
  // process.env.PORT already holds the port resolveLocalPorts derived and wrote
  // to .ports.json. It used to be overwritten here with a constant captured at
  // module load, which is how a build that advertised 42590 served 5555.

  // The setup endpoint checks these; without them it refuses every request,
  // including the wizard's own.
  const installCreds = getInstallCredentials();
  process.env.POSNIC_KEY = installCreds.key;
  process.env.POSNIC_SECRET = installCreds.secret;

  /*
   * Hand this machine's own secrets to the API before it reads its config.
   *
   * Set here rather than shipped in the source, so no two installations share
   * a signing key and reading the published repository reveals nothing about
   * any running till.
   */
  const localSecrets = getLocalSecrets();
  process.env.JWT_SECRET = localSecrets.jwtSecret;
  process.env.SESSION_SECRET = localSecrets.sessionSecret;
  process.env.ENCRYPTION_KEY = localSecrets.encryptionKey;
  process.env.ENCRYPTION_IV = localSecrets.encryptionIv;
  process.env.KIOSK_API_KEY = localSecrets.kioskKey;

  /*
   * The PIN lock, tied to this machine.
   *
   * The install secret goes into the key derivation, so the encrypted session
   * blob carried to another computer decrypts to nothing there even with the
   * right PIN.
   */
  /* rawIpcMain, not the guarded one: pin-lock-ipc.js wraps what it is given,
     and wrapping a wrapper would only validate the same frame twice. */
  require('./pin-lock-ipc').registerPinLockIPC(rawIpcMain, app, localSecrets.encryptionKey);

  // Where the API looks for this shop's white-label logo and name. Seeded
  // before the API reads it, so the very first page load is already branded.
  seedBrandFromBuild();
  process.env.POSNIC_BRAND_DIR = BRAND_DIR;

  /*
   * Record urgent sync work as it happens.
   *
   * When a sale changes stock the API writes a marker into a local collection,
   * so the agent can push that row within seconds instead of waiting for its
   * lane timer - 15 seconds for the sale, 60 for the item whose quantity
   * changed. See api/src/sync/outbox.js.
   *
   * Set here because this process is a till. The same API code also runs in the
   * cloud serving many shops from one process, where there is nobody to upload
   * to and the markers would be noise - that side is already refused by
   * multi-tenant mode, so this is the second of two independent reasons it
   * stays off there.
   *
   * Left overridable so support can switch it off on one machine without
   * waiting for an installer. Turning it off costs only speed: the periodic
   * scan still finds every change, which is exactly how every till works today.
   */
  process.env.SYNC_OUTBOX_ENABLED = process.env.SYNC_OUTBOX_ENABLED || 'true';

  /*
   * Runtime identity for the in-process API (GET /api/runtime-info): this
   * process IS the desktop shell, and the version users and the updater see is
   * the root app version - the api's own package version is meaningless here.
   */
  process.env.POSNIC_DESKTOP = '1';
  const identityFile = path.join(app.getPath('userData'), 'cloud-shop-identity.json');
  if (require('./replica-enrolment').managedAtStartup(identityFile, CLOUD_CONFIG_FILE)) {
    process.env.POSNIC_MANAGED_PROFILE = identityFile;
  }
  process.env.POSNIC_APP_VERSION = app.getVersion();

  /*
   * Is this till enrolled with Posnic Cloud?
   *
   * The API cannot work this out for itself. resolveMode() answers 'desktop'
   * before it looks at anything else, so a paying Cloud customer's till reports
   * edition 'community' - correct for the update channel, wrong for "show me my
   * account". Only the shell knows, because only the shell reads this file.
   *
   * Read once at startup rather than per request: /api/runtime-info is
   * unauthenticated and is hit before login, so it must stay cheap. A till that
   * pairs later gets the flag on its next start, which is the same restart the
   * sync agent needs anyway.
   */
  try {
    const cloud = JSON.parse(fs.readFileSync(CLOUD_CONFIG_FILE, 'utf8'));
    if (cloud && cloud.gatewayUrl && cloud.deviceToken) process.env.POSNIC_SYNC_PAIRED = '1';
  } catch (e) {
    /* No file, or unreadable: not paired, which is the safe answer. */
  }

  /*
   * Decide which frontend to serve, before the API starts serving it.
   *
   * beginBoot counts this start. A version that has already failed to reach a
   * working state twice is put back here, before any of its code runs - which
   * is the only recovery a shop staring at a blank till actually has, because
   * there is nothing on the screen for them to click.
   *
   * With no update ever applied, activeDir() is the directory that shipped in
   * the installer and this changes nothing.
   */
  try {
    // A fresh installer's baseline must never be shadowed by assets staged
    // from an older release (asset-channel.js explains the ordering).
    const { reconcileWithInstaller } = require('./asset-channel');
    reconcileWithInstaller(assetUpdater, app.getVersion(), console.log);

    const boot = assetUpdater.beginBoot();
    if (boot.reverted) {
      console.warn(`[assets] ${boot.from} would not start - reverted to `
        + (boot.to || 'the installed version'));
    }
    process.env.POSNIC_ASSET_DIR = assetUpdater.activeDir() || '';
  } catch (err) {
    // Never let the update mechanism be the reason a till will not open.
    console.error('[assets] boot check failed, serving installed assets:', err.message);
    process.env.POSNIC_ASSET_DIR = '';
  }
  console.log('Starting api Node.js Server...');
  console.log('MongoDB URI: ' + (process.env.MONGODB_URI || '(not set)'));
  console.log('Connecting to local database...\n');

  // Determine correct path to server.js (now in extraResources)
  let serverPath;
  if (app.isPackaged) {
    // server.js stays outside ASAR; api dependencies use a dedicated archive.
    serverPath = path.join(process.resourcesPath, 'server.js');
    console.log('Loading server from extraResources:', serverPath);

    if (!require('fs').existsSync(serverPath)) {
      console.error('ERROR: server.js not found at:', serverPath);
      console.error('Trying fallback locations...');
      const candidates = [
        path.join(process.resourcesPath, 'app', 'server.js'),
        path.join(process.resourcesPath, 'app.asar', 'server.js'),
        path.join(__dirname, 'server.js')
      ];
      serverPath = candidates.find(p => require('fs').existsSync(p)) || serverPath;
      console.log('Using fallback:', serverPath);
    }
  } else {
    // In dev mode, use relative path
    serverPath = './server';
  }

  // Server startup is now async due to MongoDB setup
  const startServerFn = require(serverPath);
  startServerFn({
    checkoutMachine: osMachineId,
    checkoutProfile: runningProfile,
    beginExtensionStartup: (root) => {
      const reason = extensionStartup.begin(root);
      if (reason) {
        console.warn('[Extensions] Safe mode:', reason);
        try { tray?.rebuildMenu?.(); } catch { /* safe mode does not depend on the tray */ }
      }
      return reason;
    },
    restoreManager: getBackupManager(),
    retirementGate: require('./retirement-gate')(app.getPath('userData')),
    maintenanceAccess: require('./maintenance-access').createMaintenanceAccess(
      app.getPath('userData'), (action, input) => require('./maintenance-access').runMaintenanceAction(
        { manager: getBackupManager(), updateService, version: app.getVersion() }, action, input
      )
    ),
    onProgress: ({ stage, text, details, progress }) => {
      if (stage === 'timing' && details) {
        if (details.name === 'apiModulesLoaded') {
          startupPerformance.apiModulesMs = details.durationMs;
          updateHealthStatus({
            api: 'loading-modules',
            apiModulesMs: details.durationMs
          });
        } else if (details.name === 'databaseConnected') {
          startupPerformance.databaseConnectMs = details.durationMs;
          updateHealthStatus({
            database: 'ready',
            databaseConnectMs: details.durationMs
          });
        }
        return;
      }
      if (stage === 'database-health-result' && details) {
        updateHealthStatus({ databaseHealth: details });
        updateStartupStatus(
          stage,
          text,
          details.status === 'healthy'
            ? 'Connection, indexes and settings verified'
            : `${details.warnings.length} warning(s), ${details.errors.length} error(s)`,
          progress
        );
        return;
      }
      updateStartupStatus(stage, text, details, progress);
    }
  }).then(async (result) => {
    if (result && result.success) {
      if (!shutdownInProgress) {
        if (billManager) billManager.start();
  try {
    const feed = require('./kitchen-screen-feed');
    feed.start({ resolveBranch: async () => {
      const cfg = kotManager ? await kotManager.loadConfig() : null;
      if (cfg && cfg.branchId) return String(cfg.branchId);
      const branches = await require('./hardware-ipc').readLocalBranches();
      return branches.length === 1 ? branches[0].id : '';
    } });
    console.log('Kitchen screen feed started');
  } catch (e) {
    console.warn('[kitchen-screen] nothing to show on it:', e && e.message);
  }

      }
      updateHealthStatus({
        api: 'ready',
        apiReadyAt: new Date().toISOString()
      });

      /*
       * This version works. Clear its strikes.
       *
       * Recorded here rather than when the window opens, because a version
       * that paints a blank screen and then dies would otherwise clear its own
       * record and never be abandoned. The API answering means the app got far
       * enough to actually be a till.
       */
      try { assetUpdater.markHealthy(); } catch (e) { /* not fatal */ }

      /*
       * Silent asset updates between installer releases (asset-channel.js):
       * checked shortly after a healthy boot and daily after that, staged in
       * the background, live on the next launch. Packaged builds only - dev
       * trees serve their own working copy.
       */
      if (app.isPackaged) {
        const runAssetCheck = () => {
          try {
            const { checkAndApply } = require('./asset-channel');
            checkAndApply({
              assetUpdater,
              appVersion: app.getVersion(),
              sevenZipPath: path.join(
                process.resourcesPath,
                'tools',
                process.platform === 'win32' ? '7za.exe' : '7za',
              ),
              log: console.log,
            }).then((r) => {
              if (r.applied) {
                BrowserWindow.getAllWindows().forEach((w) => {
                  if (!w.isDestroyed()) w.webContents.send('update:assets-ready', { version: r.version });
                });
              }
            }).catch((e) => console.warn('[assets] check failed:', e.message));
          } catch (e) {
            console.warn('[assets] check could not start:', e.message);
          }
        };
        setTimeout(runAssetCheck, 2 * 60 * 1000);
        setInterval(runAssetCheck, 24 * 60 * 60 * 1000);
      }

      require('./user-data-path').clearUpgradeReview(app.getPath('userData'), result.needsWizard);

      // Start optional cloud sync agent (no-op unless installed + activated).
      // start() is async since the self-update apply step (U3.5); a rejection
      // must not become an unhandled one.
      try {
        syncAgentManager = new SyncAgentManager({ app, backup: runOwnerBackup });
        if (!fs.existsSync(path.join(app.getPath('userData'), '.setup-review'))) Promise.resolve(syncAgentManager.start()).catch((e) =>
          console.warn('[SyncAgent] failed to start:', e.message)
        );
      } catch (syncErr) {
        console.warn('[SyncAgent] failed to start:', syncErr.message);
      }

      /*
       * Connector runtime (I5): signed sidecar integrations. Inert until a
       * connector is installed AND the shop enabled it - which today is
       * nobody; the runtime ships ahead of its first connector so the
       * trust chain is proven before anything rides it.
       */
      try {
        const { ConnectorSupervisor } = require('./connector-runtime');
        const resourcesRoot = app.isPackaged ? process.resourcesPath : __dirname;
        const connectorKeyFile = path.join(resourcesRoot, 'asset-signing-key.pub');
        const dedicatedConnectorKeyFile = path.join(resourcesRoot, 'connector-signing-key.pub');
        connectorSupervisor = new ConnectorSupervisor({
          root: path.join(app.getPath('userData'), 'connector-runtime'),
          publicKey: fs.existsSync(connectorKeyFile)
            ? fs.readFileSync(connectorKeyFile, 'utf8')
            : null,
          connectorPublicKey: fs.existsSync(dedicatedConnectorKeyFile)
            ? fs.readFileSync(dedicatedConnectorKeyFile, 'utf8')
            : null,
          apiPort: () => apiPort(),
          appVersion: app.getVersion(),
          log: (m) => console.log(m),
        });
        const sevenZip = path.join(
          resourcesRoot, 'tools', process.platform === 'win32' ? '7za.exe' : '7za'
        );
        const { extractZip, loadTree } = require('./asset-channel');
        const adopt = fs.existsSync(sevenZip)
          ? { extract: (zip, dest) => extractZip(sevenZip, zip, dest), loadTree: (d) => loadTree(d, d) }
          : {};
        const startExtensionServices = async () => {
          if (shutdownInProgress || extensionStartup.reason ||
              fs.existsSync(path.join(app.getPath('userData'), '.setup-review'))) return;
          const hostRoot = app.isPackaged ? process.resourcesPath : path.join(__dirname, '..');
          const registry = require(path.join(hostRoot, 'api/src/services/extension-runtime'));
          if (global.mongooseConnection?.db && process.env.POSNIC_EXTENSION_KIT_DIR && process.env.POSNIC_EXTENSION_POLICY_SYNC !== '1') {
            require(path.join(hostRoot, 'api/src/services/extension-offline-kit')).provision(global.mongooseConnection.db)
              .catch(() => console.warn('[Extensions] Offline setup pending. Check the signed kit and branch.'));
          }
          const disabledConnectors = new Set();
          let markPrepared, preparationFinished = false;
          const prepared = new Promise(resolve => { markPrepared = resolve; });
          const localState = (dependency, binding) => {
            if (!preparationFinished || shutdownInProgress || extensionStartup.reason) return 'unknown';
            if (disabledConnectors.has(binding.extensionId)) return 'disabled';
            return connectorSupervisor.desktopState(dependency.name, dependency.version);
          };
          if (global.mongooseConnection?.db)
            registry.bindDesktopObserver?.(global.mongooseConnection.db, localState);
          if (global.mongooseConnection?.db && process.env.POSNIC_EXTENSION_POLICY_SYNC === '1') {
            const policies = require(path.join(hostRoot, 'api/src/services/extension-device-policy'));
            // Start policy sync immediately. Wait only for connector observations,
            // with one bounded wait shared by all assignments on this startup.
            const preparationDeadline = new Promise(resolve => {
              const timer = setTimeout(resolve, 15000);
              timer.unref();
              prepared.then(() => { clearTimeout(timer); resolve(); });
            });
            const watcher = policies.watch(global.mongooseConnection.db, {
              manual: process.platform === 'win32' && !!process.env.POSNIC_EXTENSION_CLOUD_CONFIG,
              run: (db, scope) => policies.sync(db, fetch, async (dependency, binding) => {
                await preparationDeadline;
                return localState(dependency, binding);
              }, scope),
              active: () => !shutdownInProgress && !extensionStartup.reason && !fs.existsSync(path.join(app.getPath('userData'), '.setup-review'))
            });
            app.once('will-quit', watcher.stop);
          }
          try {
            if (global.mongooseConnection?.db && fs.existsSync(dedicatedConnectorKeyFile)) {
              const results = await require(path.join(hostRoot, 'src/extension-desktop-connector')).prepare({
                profile: app.getPath('userData'), db: global.mongooseConnection.db, storage:safeStorage,
                register:(name,grant)=>connectorSupervisor.registerDesktop(name,grant),
                descriptors: registry.list(), publicKey: fs.readFileSync(dedicatedConnectorKeyFile,'utf8'),
              });
              for (const result of results) {
                if (result.state === 'disabled') disabledConnectors.add(result.id);
                console.log('[extension desktop]', result.id, result.state, result.code || '');
              }
            }
            await connectorSupervisor.startAll(adopt);
          } finally {
            preparationFinished = true;
            markPrepared();
          }
        };
        const launch = () => startExtensionServices().catch((e) =>
          console.warn('[connectors] failed to start:', e.message)
        );
        // A new shop has no branch to match until the wizard finishes.
        // Retain one launch for the wizard, including when polling is off.
        if (result.needsWizard && (process.env.POSNIC_EXTENSION_KIT_DIR ||
            process.env.POSNIC_EXTENSION_POLICY_SYNC === '1')) {
          pendingExtensionStartup = launch;
        } else {
          launch();
        }
      } catch (connErr) {
        console.warn('[connectors] runtime unavailable:', connErr.message);
      }
      // Pick up a changed logo or name without needing a reinstall. Hourly is
      // plenty: branding is not something a shop changes mid-shift.
      refreshBrand().catch((e) => console.warn('[Brand] refresh failed:', e.message));
      refreshLimits().catch((e) => console.warn('[Limits] refresh failed:', e.message));
      refreshCaptainDiscovery().catch(() => console.warn('[Captain] Cloud address refresh unavailable; keeping saved address'));
      setInterval(() => refreshCaptainDiscovery().catch(() => {}), 5 * 60_000).unref();
      setInterval(() => {
        refreshBrand().catch(() => {});
        refreshLimits().catch(() => {});
      }, 3600_000);
      // Check if installation wizard is needed
      if (result.needsWizard) {
        console.log('\n First time setup - showing installation wizard...\n');
        await redirectToWizard();
      } else {
        updateStartupStatus('ready', 'Loading Interface...', 'Preparing login screen', 95);
        if (fs.existsSync(path.join(app.getPath('userData'), '.setup-review'))) {
          setupExistingShop = true;
          await redirectToWizard();
        } else await redirectToLogin();
      }
      if (result.databaseHealth && result.databaseHealth.status !== 'healthy') {
        const health = result.databaseHealth;
        const lines = [
          ...health.errors.map((entry) => `Error: ${entry}`),
          ...health.warnings.map((entry) => `Warning: ${entry}`),
          ...health.repairs.filter((entry) => entry.repaired).map((entry) => `Repaired: ${entry.repaired} ${entry.type}`),
        ];
        const summary = lines.slice(0, 8).join('\n');

        // Some findings (legacy duplicate bill numbers, for instance) are real
        // but not actionable day to day. Once the shop has dismissed a given
        // set of findings, stay quiet unless something new appears. Errors are
        // never silenced.
        const fingerprint = health.findingFingerprint || crypto.createHash('sha1')
          .update(lines.slice().sort().join('|')).digest('hex');
        const dismissed = health.errors.length ? [] : (readHealthDismissals() || []);
        if (!dismissed.includes(fingerprint)) {
          const buttons = health.errors.length
            ? ['OK', 'Open Diagnostic File']
            : ['OK', 'Open Diagnostic File', "Don't show this again"];
          const response = await dialog.showMessageBox(mainWindow, {
            type: health.errors.length ? 'error' : 'warning',
            title: 'Database Health Diagnostic',
            message: health.errors.length ? 'Database requires attention' : 'Database check completed with warnings',
            detail: `${summary}\n\nFull diagnostic: ${HEALTH_FILE}`,
            buttons,
            defaultId: 0,
            cancelId: 0,
          });
          if (response.response === 1) shell.showItemInFolder(HEALTH_FILE);
          if (response.response === 2) {
            writeHealthDismissals([...dismissed, fingerprint]);
            console.log('[Health] findings dismissed; new problems will still be reported');
          }
        } else {
          console.log('[Health] known findings, dialog suppressed:', fingerprint.slice(0, 8));
        }
      }

      /*
       * And whether a handset can reach this till at all.
       *
       * Off the startup path on purpose: it spawns PowerShell and reads the
       * Windows Firewall, which takes a few seconds, and nothing about a till
       * that is already serving should wait on it.
       */
      setTimeout(() => {
        reportHandsetReachability().catch((e) =>
          console.warn('[Handsets] reachability check failed:', e.message));
      }, 25_000);
    } else {
      updateHealthStatus({
        status: 'error',
        api: 'failed',
        lastError: 'API server failed to start'
      });
      console.error(' Server failed to start - MongoDB not available');
      if (mainWindow) {
        if (!mainWindow.isVisible()) mainWindow.show();
        mainWindow.loadFile(path.join(__dirname, 'loading.html'), {
          query: { startupError: 'Posnic could not start its local database', details: 'Posnic includes its own database. Your data has not been removed. Open Log for details or restart Posnic to try again.' }
        }).catch(error => console.error('Could not display startup recovery:', error));
      }
    }
  }).catch((error) => {
    if (isExpectedNavigationAbort(error)) {
      console.log('[Main] Expected page redirect completed');
      return;
    }
    updateHealthStatus({
      status: 'error',
      api: 'failed',
      lastError: {
        name: error.name,
        message: error.message,
        code: error.code
      }
    });
    console.error('Failed to start server:', error);
    console.error('Error stack:', error.stack);
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (!mainWindow.isVisible()) mainWindow.show();
      mainWindow.loadFile(path.join(__dirname, 'loading.html'), {
        query: { startupError: 'Posnic could not start', details: String(error.message || error) }
      }).catch(loadError => console.error('Could not display startup recovery:', loadError));
    }
  });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('child-process-gone', (_event, details) => {
  console.error('[Electron] Child process gone:', details);
});

app.on('before-quit', async event => {
  browserCloudAuth.cancel();
  if (shutdownInProgress) return;
  billManager?.stop();
  kotManager?.stopPolling();

  /* Let the machine sleep again. Holding a power block past shutdown is how a
     till that looks off still refuses to suspend. */
  try {
    require('./till-stays-awake').stop();
  } catch (e) {
    /* ignored: never delay a shutdown for this */
  }

  /* The kitchen screens go first: they own nothing and hold nothing, and a
     frameless window left on a second display outlives the tray icon. */
  try {
    try {
      require('./kitchen-screen-feed').stop();
    } catch (e) {
      /* nothing to stop */
    }
    require('./kitchen-screen').closeAll();
  } catch (e) {
    /* ignored: never delay a shutdown for a screen */
  }

  event.preventDefault();
  shutdownInProgress = true;
  extensionStartup.cleanQuit();

  /*
   * Say something, because this takes a while.
   *
   * Stopping the API and closing mongod cleanly is the better part of a
   * minute. Restart was the worst of it: the window vanished, nothing happened
   * for thirty or forty seconds, and then the till came back - which reads as a
   * crash, and invites clicking the icon again in the middle of it.
   *
   * The main window is already going, so this is its own small window. It dies
   * with the process, so nothing has to remember to close it.
   */
  /* Asked before the shutdown runs, because prepareQuitInstall is what clears
     it - by the time the installer is actually handed control this would
     answer false and the screen would have said the wrong thing for the whole
     of the wait. */
  const installingOnQuit = !!(updateService && updateService.shouldInstallOnQuit());

  /*
   * Closing shows nothing. Restarting and updating show everything.
   *
   * They are different acts. Somebody closing the till has finished with it and
   * wants it gone - a window that hangs around afterwards saying "closing down
   * safely" is asking them to watch a progress bar for something they have
   * already stopped caring about. The work still has to finish, but it can
   * finish out of sight; the windows are gone, the taskbar entry is gone, and
   * the process exits when mongod has closed its files.
   *
   * Restarting is the opposite. The till is expected back, and between the
   * window going and the window returning there is half a minute of nothing.
   * That is when people conclude it has crashed and start clicking, so that is
   * where the screen and the step-by-step progress go.
   *
   * Updating always shows, whichever way it was triggered. Replacing the
   * application is the one thing here where turning the machine off at the
   * wrong moment does real damage, so it says so.
   *
   * Nothing is silent about the *work*: the shutdown is identical either way,
   * and the marker below is written either way. Only the window differs.
   */
  const showProgress = relaunchAfterQuit || installingOnQuit;

  try {
    if (showProgress) {
      showShutdown(require('electron'), {
        restarting: relaunchAfterQuit,
        updating: installingOnQuit
      });
    } else {
      /*
       * Take the windows away now, so closing feels like closing.
       *
       * Without this the main window lingers, unresponsive, for as long as the
       * database takes - which is the thing that gets a till force-quit
       * mid-checkpoint.
       */
      hideAllWindowsForQuit();
    }
  } catch (e) { /* never let this stop the shutdown */ }

  /*
   * Leave a note for the next launch, whether or not anything is on screen.
   *
   * This is what stops the icon looking broken. The lock is held until this
   * process actually exits, so a double-click during the wait would otherwise
   * open nothing and say nothing.
   */
  try {
    shutdownState.begin(app.getPath('userData'));
  } catch (e) { /* the launch simply behaves as it did before */ }

  const forceExitTimer = setTimeout(() => {
    console.error('[Shutdown] Total shutdown timeout reached - forcing exit', {
      timeoutMs: SHUTDOWN_TIMEOUTS.total
    });
    flushRepeatedWarningSummaries();
    /* The note has to go even on the way out badly. findInProgress would
       eventually discard it anyway once it saw the pid was gone, but a pid the
       operating system has since reused would read as alive and make the next
       launch wait forty-five seconds for a process that is not Posnic. */
    try { shutdownState.clear(app.getPath('userData')); } catch (e) { /* best effort */ }
    app.exit(0);
  }, SHUTDOWN_TIMEOUTS.total);

  /*
   * If an update is downloaded and waiting, this is the moment to apply it.
   *
   * The order matters and is the whole reason this is not left to
   * electron-updater's autoInstallOnAppQuit. The pre-update backup has to run
   * while the database is still up; the shutdown below stops it. Doing this
   * afterwards would produce a backup that fails, or - worse - one that looks
   * like it worked and holds nothing.
   *
   * A failed backup cancels the update rather than the shutdown. The shop keeps
   * the version it has and is asked again tomorrow, which is the safe
   * direction to fail in.
   */
  const installOnQuit = !nextProfile && updateService && updateService.shouldInstallOnQuit();
  const readyToInstall = installOnQuit
    ? (async () => {
        const prepared = await updateService.prepareQuitInstall();
        if (!prepared.ok) {
          console.warn('[Shutdown] Update not applied this time:', prepared.error);
        }
        return prepared.ok;
      })()
    : Promise.resolve(false);

  readyToInstall
    .catch(() => false)
    .then((install) =>
      performGracefulShutdown(
        showProgress
          ? (done, total, says) => setShutdownProgress(done, total, says)
          : null,
      )
        .catch(error => {
          console.error('[Shutdown] Unexpected shutdown coordinator error', error);
        })
        .finally(() => {
          clearTimeout(forceExitTimer);
          flushRepeatedWarningSummaries();

          /* The work is done, so the note goes. A launch from here on is a
             normal cold start, not a wait. */
          try { shutdownState.clear(app.getPath('userData')); } catch (e) { /* best effort */ }

          /* Hand over to the installer as the last thing this process does.
             Silent and without relaunching - the shop closed the application,
             so it stays closed and opens next time on the new version. */
          if (install) {
            const handed = updateService.finishQuitInstall();
            if (handed.ok) return; // quitAndInstall ends the process itself
          }
          /*
           * Restarting takes the long way round on purpose.
           *
           * app.exit() does not emit 'quit', and Electron spawns the replacement process
           * from that event - so relaunching through app.exit() closes the till and
           * starts nothing. Quitting again instead re-enters this handler, which returns
           * early because shutdownInProgress is set, and the quit then proceeds normally
           * with the relaunch armed. Everything is already stopped by this point, so the
           * second pass has nothing left to do.
           */
          if (relaunchAfterQuit) {
              if (nextProfile) {
                profiles.activate(nextProfile);
                for (const name of ['MONGODB_URI', 'POSNIC_SYNC_PAIRED', 'POSNIC_EXTENSIONS_ROOT', 'POSNIC_KEY', 'POSNIC_SECRET',
                  'JWT_SECRET', 'SESSION_SECRET', 'ENCRYPTION_KEY', 'ENCRYPTION_IV', 'KIOSK_API_KEY', 'POSNIC_BRAND_DIR', 'POSNIC_ASSET_DIR',
                  'POSNIC_UPLOADS_DIR', 'FILE_UPLOAD_PATH']) delete process.env[name];
              }
              console.log('[Shutdown] Restarting');
              if (restartWithoutExtensions || process.argv.includes(extensionSafeFlag)) {
                const args = process.argv.slice(1).filter(arg => arg !== extensionSafeFlag);
                if (restartWithoutExtensions) args.push(extensionSafeFlag);
                app.relaunch({ args });
              } else app.relaunch();
              app.quit();
              return;
          }
          app.exit(0);
        })
    );
  /*
   * Legacy shutdown sequence retained only as historical context.
   * The timeout-bounded coordinator above replaces it.
  
  // Stop backup scheduler
  if (backupManager) {
    backupManager.stopScheduler();
    console.log('✅ Backup scheduler stopped');
  }
  
  // Stop API server
  if (global.apiServer) {
    global.apiServer.close(() => {
      console.log('✅ API server stopped');
    });
  }
  
  // Close mongoose connection
  if (global.mongooseConnection) {
    await global.mongooseConnection.close();
    console.log('✅ MongoDB connection closed');
  }
  
  // Stop bundled MongoDB if running
  if (mongoDBManager) {
    await mongoDBManager.stop();
  }
  
  // Stop any other servers
  stopServers();
  */
});

app.on('activate', () => {
  if (mainWindow === null) {
    createWindow();
  }
});

/*
 * The 'open-hardware-manager' channel was here, with a comment saying it was
 * for opening the window from a renderer. No renderer could send it: preload.js
 * never exposed it, and context isolation means a page has no ipcRenderer of
 * its own. It was a door with no handle on the outside.
 *
 * Nothing was lost by removing it. The Hardware Manager is reachable from the
 * application menu, from the settings deep-link target, and from the tray, all
 * of which call openHardwareManager() directly.
 *
 * tests/every-handler-has-a-door.test.js now refuses a handler nothing can
 * reach, because "it exists but nobody can call it" is how the kitchen switch
 * and the sold-out endpoint both sat finished and unusable.
 */
