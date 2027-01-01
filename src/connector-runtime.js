'use strict';
/*
 * Connector runtime (INTEGRATIONS_ROADMAP I5): integrations that need
 * till-side presence run as SIGNED sidecar processes, never in-process.
 *
 * The rules, in order of importance:
 *
 *   1. A connector must never take the till down. Every spawn, exit and
 *      restart is contained here; a connector that keeps dying is parked
 *      ('crashloop') and the shop keeps selling.
 *   2. Nothing runs unless it is signed by the embedded connector key or the
 *      legacy asset key. The connector key cannot authorize frontend or sync updates. A connector manifest's
 *      kind is 'connector:<name>' - the NAME sits inside the signed payload,
 *      so a genuine bundle for one connector cannot be replayed as another.
 *   3. Connectors speak to the local API only, with a scoped token the shop
 *      minted (I2). They get no database URI and no credentials beyond that
 *      token. The API's ACL is the connector's whole world.
 *
 * Distribution mirrors the agent's self-update (U3.5): a downloader that
 * holds the device token leaves bundles in incoming/<name>/<version>/, and
 * THIS side - which is not the process being replaced - verifies, stages and
 * activates them between launches through AssetUpdater, inheriting its
 * boot-attempt accounting and auto-revert.
 *
 * Ships dark: with no connectors installed and no configs written, all of
 * this is inert. Enabling a connector is a deliberate later step (I6+).
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { readExtensionFile } = require('./extension-file');
const { AssetUpdater, MAX_BOOT_ATTEMPTS } = require('./asset-updater');

// Kept outside versions so pruning or reinstalling a package cannot erase a rollback.
function rollbackFile(engine, digest) {
  return path.join(engine.root, 'failed-desktop-builds', digest);
}

function sameDesktopBuild(engine, digest) {
  try {
    const dir = engine.activeDir();
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    if (!engine.verifyManifest(manifest).ok ||
        AssetUpdater.hash(AssetUpdater.signedPayload(manifest)) !== digest) return false;
    const buffer = Buffer.alloc(64 * 1024);
    return manifest.files.every(file => {
      const filename = path.join(dir, file.path);
      if (!fs.lstatSync(filename).isFile()) return false;
      const hash = require('crypto').createHash('sha256');
      const fd = fs.openSync(filename, 'r');
      try {
        let count;
        while ((count = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0)
          hash.update(buffer.subarray(0, count));
        return hash.digest('hex') === file.sha256;
      } finally {
        fs.closeSync(fd);
      }
    });
  } catch {
    return false;
  }
}

const RESTART_DELAY_MS = 15_000;
/* A connector that stays up this long has proven this version boots. */
const HEALTHY_AFTER_MS = 60_000;
/* More exits than this inside the window is a crash loop, not bad luck. */
const CRASH_WINDOW_MS = 10 * 60_000;
const CRASH_LIMIT = 5;

/* Connector names are directory names and env values; keep them boring. */
const NAME_RE = /^[a-z][a-z0-9-]{1,40}$/;

class ConnectorSupervisor {
  /**
   * @param {object}   opts
   * @param {string}   opts.root        directory this owns (userData/connector-runtime)
   * @param {string}   opts.publicKey   PEM Ed25519 key, or null to refuse everything
   * @param {string}   [opts.connectorPublicKey] dedicated embedded connector signer
   * @param {function} opts.apiPort     () => number - the local API's port right now
   * @param {string}   [opts.appVersion]
   * @param {function} [opts.spawnImpl] injected for tests
   * @param {function} [opts.log]
   */
  constructor({ root, publicKey, connectorPublicKey, apiPort, appVersion, spawnImpl, log } = {}) {
    this.root = root;
    this.publicKey = publicKey || null;
    this.connectorPublicKey = connectorPublicKey || null;
    this.apiPort = apiPort || (() => 5555);
    this.appVersion = appVersion || '0.0.0';
    this.spawnImpl = spawnImpl || spawn;
    this.log = log || (() => {});
    this.incomingDir = path.join(root, 'incoming');
    /* name -> { child, state, restarts:[], timers, engine } */
    this.connectors = new Map();
    this.stopped = false;
  }

  /* ---------------------------------------------------------------- *
   * What exists on this till
   * ---------------------------------------------------------------- */

  async _readDesktopBundle(filename, manifest) {
    // In packaged Electron the API lives alongside the application archive.
    const packaged = process.versions.electron && require('electron').app?.isPackaged;
    const host = packaged ? process.resourcesPath : path.resolve(__dirname, '..');
    const { readConnectorArchive } = require(path.join(host, 'api/src/services/extension-archive'));
    return readConnectorArchive(readExtensionFile(filename, 2 * 1024 * 1024), manifest);
  }

  _engine(name) {
    const entry = this._entry(name);
    if (!entry.engine) {
      entry.engine = new AssetUpdater({
        root: path.join(this.root, 'engines', name),
        /* No installer baseline: a connector that reverts past its last
           good version reverts to NOT INSTALLED, which is the safe floor. */
        baseline: null,
        publicKey: this.publicKey,
        log: (m) => this.log(`[connector:${name}] ${m}`),
      });
    }
    // Additional trust is confined to connector engines, never frontend or agent assets.
    const keys = [this.publicKey, this.connectorPublicKey].filter(Boolean);
    entry.engine.verifyManifest = (manifest) => {
      let verdict = { ok: false, reason: 'no-public-key' };
      for (const publicKey of keys) {
        verdict = AssetUpdater.prototype.verifyManifest.call({ publicKey }, manifest);
        if (verdict.ok) return verdict;
      }
      return verdict;
    };
    return entry.engine;
  }

  _entry(name) {
    if (!this.connectors.has(name)) {
      this.connectors.set(name, {
        child: null,
        state: 'stopped',
        restarts: [],
        engine: null,
        startedAt: null,
      });
    }
    return this.connectors.get(name);
  }

  _configFile(name) {
    return path.join(this.root, name + '.config.json');
  }

  /*
   * A connector runs only when the shop said so: the enable flow writes
   * <root>/<name>.config.json with the scoped token it minted. No file,
   * no start - and a file without a token is a misconfiguration, not a
   * licence to run without one.
   */
  registerDesktop(name, grant) {
    this.desktopGrants ??= new Map();
    this.desktopGrants.get(name)?.revoke();
    grant?.onRevoke?.(() => {
      if (this.desktopGrants.get(name) !== grant) return;
      // Keep the name reserved so a legacy config cannot restart this child.
      this.desktopGrants.set(name, null);
      this.stop(name);
    });
    this.desktopGrants.set(name,grant);
  }

  // Describe the process we actually launched. A new disk pointer or grant
  // must not make an existing process look like the replacement.
  desktopState(name, version) {
    const entry = this.connectors.get(name);
    const grant = this.desktopGrants?.get(name);
    if (entry?.state === 'stop-failed') return 'failed';
    if (entry?.state === 'stopping') return 'unknown';
    if (!grant) return 'setup-required';
    if (this.stopped) return 'stopped';
    if (grant.connectorDigest && fs.existsSync(rollbackFile(this._engine(name), grant.connectorDigest)))
      return 'failed';
    if (!entry) return 'stopped';
    if (entry.state === 'running') {
      if (!entry.child || grant !== entry.launchGrant) return 'setup-required';
      return entry.launchVersion === version ? 'running' : 'version-mismatch';
    }
    if (entry.state === 'version-mismatch') return 'version-mismatch';
    if (entry.state === 'crashloop' || entry.state === 'broken') return 'failed';
    if (entry.state === 'restarting' || entry.state === 'disabled') return entry.state;
    return 'stopped';
  }

  _loadConfig(name) {
    try {
      if(this.desktopGrants?.has(name))return this.desktopGrants.get(name)?.config()||null;
      const file = this._configFile(name);
      if (!fs.existsSync(file)) return null;
      const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (cfg.managedBy === 'extension' || cfg.settings?.binding?.extensionId ||
          cfg.enabled !== true || !cfg.token) return null;
      return cfg;
    } catch (err) {
      this.log(`[connector:${name}] invalid config: ${err.message}`);
      return null;
    }
  }

  installedNames() {
    const names = new Set();
    try {
      const enginesDir = path.join(this.root, 'engines');
      if (fs.existsSync(enginesDir)) {
        for (const e of fs.readdirSync(enginesDir, { withFileTypes: true })) {
          if (e.isDirectory() && NAME_RE.test(e.name)) names.add(e.name);
        }
      }
    } catch (err) { /* an unreadable dir is an empty estate */ }
    return [...names].filter((n) => this._engine(n).activeVersion());
  }

  /* ---------------------------------------------------------------- *
   * Adopting downloads
   * ---------------------------------------------------------------- */

  /*
   * Verify + activate whatever a downloader left in incoming/<name>/<version>.
   * Same contract as the agent's applyIncoming, plus the identity rule: the
   * manifest's kind must be 'connector:<name>' for the directory it sits in,
   * and that kind is inside the signed payload. Every attempt consumes its
   * directory - a refused bundle is not retried forever.
   */
  async applyIncoming({ extract, loadTree }) {
    const applied = [];
    if (!this.publicKey && !this.connectorPublicKey) return { applied, reason: 'no-key' };
    if (!fs.existsSync(this.incomingDir)) return { applied };

    const names = fs
      .readdirSync(this.incomingDir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);

    for (const name of names) {
      if (!NAME_RE.test(name)) {
        this.log(`[connectors] refusing incoming name '${name}'`);
        fs.rmSync(path.join(this.incomingDir, name), { recursive: true, force: true });
        continue;
      }
      if ((!extract || !loadTree) && !this.desktopGrants?.has(name)) continue;
      const nameDir = path.join(this.incomingDir, name);
      const versions = fs
        .readdirSync(nameDir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.name.endsWith('.partial'))
        .map((e) => e.name)
        .sort();

      for (const version of versions) {
        const dir = path.join(nameDir, version);
        try {
          const delivery = path.join(dir, '.extension-delivery');
          if (fs.lstatSync(delivery, { throwIfNoEntry: false })) {
            const assigned = this.desktopGrants?.get(name)?.connectorDigest;
            if (!assigned || readExtensionFile(delivery, 64).toString('utf8') !== assigned) continue;
          }
          const manifestFile = path.join(dir, 'manifest.json');
          const zipFile = path.join(dir, 'bundle.zip');
          if (!fs.existsSync(manifestFile) || !fs.existsSync(zipFile)) {
            this.log(`[connector:${name}] ${version}: incomplete download, discarding`);
            continue;
          }
          const manifest = JSON.parse(this.desktopGrants?.has(name)
            ? readExtensionFile(manifestFile, 128 * 1024)
            : fs.readFileSync(manifestFile, 'utf8'));
          if (manifest.kind !== 'connector:' + name || String(manifest.version) !== String(version)) {
            this.log(`[connector:${name}] ${version}: manifest does not describe this release, discarding`);
            continue;
          }
          const engine = this._engine(name);
          const verdict = engine.verifyManifest(manifest);
          if (!verdict.ok) {
            this.log(`[connector:${name}] refusing ${version}: ${verdict.reason}`);
            continue;
          }
          const digest = AssetUpdater.hash(AssetUpdater.signedPayload(manifest));
          // A registered name with no grant is disabled or awaiting setup.
          // Unregistered names retain the independent connector update flow.
          const grant = this.desktopGrants?.get(name);
          if (this.desktopGrants?.has(name) && !grant) continue;
          const pin = grant?.connectorDigest;
          if (fs.existsSync(rollbackFile(engine, digest)) || (pin && digest !== pin)) {
            this.log(`[connector:${name}] skipping blocked or unassigned build ${version}`);
            continue;
          }
          // Replaying the same dependency must not reset the boot counter.
          if (pin && engine.activeVersion() === version && sameDesktopBuild(engine, pin)) continue;
          let contents;
          if (grant) {
            // No external extractor or filesystem tree for extension dependencies.
            contents = await this._readDesktopBundle(zipFile, manifest);
          } else {
            const treeDir = path.join(dir, 'tree');
            fs.mkdirSync(treeDir, { recursive: true });
            await extract(zipFile, treeDir);
            if (this.stopped || this.desktopGrants?.get(name) !== grant) continue;
            contents = loadTree(treeDir);
          }
          // Disabling or reassigning a connector while the extractor runs
          // invalidates this delivery, even when the versions are identical.
          if (this.stopped || this.desktopGrants?.get(name) !== grant) continue;
          const staged = engine.stage(manifest, contents);
          if (!staged.ok) {
            this.log(`[connector:${name}] stage refused ${version}: ${staged.reason}`);
            continue;
          }
          const active = engine.activate(version);
          if (!active.ok) {
            this.log(`[connector:${name}] activate refused ${version}: ${active.reason}`);
            continue;
          }
          applied.push(name + '@' + version);
          this.log(`[connector:${name}] ${version} verified and active`);
        } catch (err) {
          this.log(`[connector:${name}] ${version} failed: ${err.message}`);
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      }
    }
    return { applied };
  }

  /* ---------------------------------------------------------------- *
   * Running
   * ---------------------------------------------------------------- */

  start(name) {
    if (this.stopped) return false;
    if (!NAME_RE.test(String(name))) return false;
    const entry = this._entry(name);
    if (entry.child) return entry.state === 'running';

    const engine = this._engine(name);
    const pin = this.desktopGrants?.get(name)?.connectorDigest;
    if (pin && fs.existsSync(rollbackFile(engine, pin))) {
      entry.state = 'broken';
      return false;
    }
    if (!engine.activeVersion()) {
      entry.state = 'not-installed';
      return false;
    }
    // Failed adoption can leave the previous engine active. Do not unlock
    // settings for a different version of this extension's connector.
    const required = this.desktopGrants?.get(name)?.connectorVersion;
    if (required && engine.activeVersion() !== required) {
      entry.state = 'version-mismatch';
      return false;
    }
    if (pin && !sameDesktopBuild(engine, pin)) {
      entry.state = 'broken';
      return false;
    }
    const cfg = this._loadConfig(name);
    if (!cfg) {
      entry.state = 'disabled';
      return false;
    }

    /* Crash-loop breaker: parked connectors stay parked until someone
       starts them deliberately (which clears the history below). */
    const now = Date.now();
    entry.restarts = entry.restarts.filter((t) => now - t < CRASH_WINDOW_MS);
    if (entry.restarts.length >= CRASH_LIMIT) {
      if (entry.state !== 'crashloop') {
        entry.state = 'crashloop';
        this.log(`[connector:${name}] kept dying - parked until restarted manually`);
      }
      return false;
    }

    /* Boot accounting - but only until this version first proves itself.
       A NEW version that cannot stay up twice reverts (and with no baseline
       behind it, reverting past the last good version means "not
       installed", the safe floor). A version that has already run healthy
       is a different story: its crashes are operational, and uninstalling
       a proven connector because the network blinked twice would be worse
       than the fault. Those are the breaker's to park, above. */
    try {
      const bootState = engine._readBootState();
      const proven = bootState
        && bootState.version === engine.activeVersion()
        && bootState.healthyAt;
      if (!proven) {
        if (pin && bootState.version === required && bootState.attempts >= MAX_BOOT_ATTEMPTS) {
          // Persist the block before the updater replaces the active pointer.
          const marker = rollbackFile(engine, pin);
          fs.mkdirSync(path.dirname(marker), { recursive: true });
          fs.writeFileSync(marker, required, { flag: 'wx' });
        }
        const boot = engine.beginBoot();
        if (boot && boot.reverted) {
          this.log(`[connector:${name}] update kept dying - reverted`);
          if (pin) {
            entry.state = 'broken';
            return false;
          }
          if (!engine.activeVersion()) {
            entry.state = 'not-installed';
            return false;
          }
        }
      }
    } catch (e) {
      if (pin) {
        entry.state = 'broken';
        return false;
      }
      // Legacy connectors retain their previous best-effort health accounting.
    }

    const dir = engine.activeDir();
    // beginBoot may have restored an earlier version. Check the launch path.
    if (required && dir !== path.join(engine.versionsDir, required)) {
      entry.state = 'version-mismatch';
      return false;
    }
    const mainFile = path.join(dir, 'src', 'index.js');
    if (!fs.existsSync(mainFile)) {
      entry.state = 'broken';
      this.log(`[connector:${name}] active version has no src/index.js`);
      return false;
    }

    /* Session state (WhatsApp auth, caches) must OUTLIVE version swaps -
       a connector update that lost its login would page the shop for a QR
       scan on every release. Versions are disposable; data is not. */
    const dataDir = path.join(this.root, 'data', name);
    try { fs.mkdirSync(dataDir, { recursive: true }); } catch (e) { /* spawn will surface it */ }

    const env = {
      ...Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(SystemRoot|WINDIR|PATH|HOME|USERPROFILE|TEMP|TMP|LANG|TZ|APPDATA|LOCALAPPDATA)$/i.test(k))),
      ELECTRON_RUN_AS_NODE: '1',
      CONNECTOR_NAME: name,
      /* The whole world a connector gets: the local API and one token. */
      LOCAL_API_URL: 'http://127.0.0.1:' + this.apiPort(),
      CONNECTOR_TOKEN: cfg.token,
      CONNECTOR_SETTINGS: JSON.stringify(cfg.settings || {}),
      CONNECTOR_DATA_DIR: dataDir,
      POSNIC_APP_VERSION: this.appVersion,
      POSNIC_CONNECTOR_VERSION: engine.activeVersion(),
    };

    this.log(`[connector:${name}] starting ${engine.activeVersion()} from ${dir}`);
    let child;
    try {
      child = this.spawnImpl(process.execPath, [mainFile], {
        env,
        cwd: dir,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (err) {
      /* Rule 1: a connector that cannot even spawn is parked, not fatal. */
      entry.state = 'broken';
      this.log(`[connector:${name}] spawn failed: ${err.message}`);
      return false;
    }
    entry.launchVersion = path.basename(dir);
    entry.launchGrant = this.desktopGrants?.get(name);
    entry.child = child;
    entry.state = 'running';
    entry.startedAt = new Date().toISOString();

    if (child.stdout && child.stdout.on) {
      child.stdout.on('data', (d) => this.log(`[connector:${name}] ${String(d).trim()}`));
    }
    if (child.stderr && child.stderr.on) {
      child.stderr.on('data', (d) => this.log(`[connector:${name}] ${String(d).trim()}`));
    }

    entry.healthTimer = setTimeout(() => {
      try { engine.markHealthy(); } catch (e) { /* not fatal */ }
    }, HEALTHY_AFTER_MS);

    // A failed kill can emit an asynchronous error. Keep the original
    // process tracked until exit, even if a subsequent grant replaces it.
    child.on('error', () => {
      if (entry.child !== child) return;
      if (entry.pendingStop) entry.pendingStop.finish(false);
      else if (!child.pid && entry.state === 'running') {
        clearTimeout(entry.healthTimer);
        entry.state = 'broken';
        entry.launchGrant = null;
        entry.child = null;
        entry.startedAt = null;
      }
      this.log(`[connector:${name}] process operation failed`);
    });
    child.on('exit', (code) => {
      if (entry.child !== child) return;
      entry.launchGrant = null;
      entry.child = null;
      entry.startedAt = null;
      clearTimeout(entry.healthTimer);
      if (entry.state === 'stopping' || entry.state === 'stop-failed') {
        entry.pendingStop?.finish(true);
        entry.state = 'stopped';
        this.log(`[connector:${name}] stopped`);
        return;
      }
      if (this.stopped || entry.state === 'stopped') return;
      entry.restarts.push(Date.now());
      entry.state = 'restarting';
      this.log(`[connector:${name}] exited (code ${code}) - restarting in ${RESTART_DELAY_MS / 1000}s`);
      entry.restartTimer = setTimeout(() => {
        try {
          this.start(name);
        } catch (e) {
          this.log(`[connector:${name}] restart failed: ${e.message}`);
        }
      }, RESTART_DELAY_MS);
    });
    return true;
  }

  /* Everything installed AND enabled, after adopting downloads. */
  async startAll({ extract, loadTree } = {}) {
    if ((extract && loadTree) || this.desktopGrants?.size) {
      try {
        await this.applyIncoming({ extract, loadTree });
      } catch (err) {
        this.log('[connectors] update apply failed: ' + err.message);
      }
    }
    const started = [];
    for (const name of this.installedNames()) {
      try {
        if (this.start(name)) started.push(name);
      } catch (err) {
        this.log(`[connector:${name}] start failed: ${err.message}`);
      }
    }
    return started;
  }

  stop(name) {
    const entry = this.connectors.get(name);
    if (!entry) return;
    clearTimeout(entry.restartTimer);
    clearTimeout(entry.healthTimer);
    if (entry.pendingStop) return entry.pendingStop.done;
    if (entry.child && entry.launchGrant) {
      const child = entry.child;
      entry.state = 'stopping';
      let settle;
      const done = new Promise(resolve => { settle = resolve; });
      const finish = confirmed => {
        if (entry.pendingStop?.done !== done) return;
        clearTimeout(deadline);
        entry.pendingStop = null;
        if (!confirmed) {
          entry.state = 'stop-failed';
          this.log(`[connector:${name}] stop unconfirmed`);
        }
        settle(confirmed);
      };
      // Finish before the desktop shutdown step's one second limit. A late
      // exit remains authoritative, but cannot trigger an automatic restart.
      const deadline = setTimeout(() => finish(false), 850);
      entry.pendingStop = { done, finish };
      try {
        if (child.kill() === false) finish(false);
      } catch {
        finish(false);
      }
      return done;
    }
    entry.state = 'stopped';
    entry.launchGrant = null;
    if (entry.child) {
      try { entry.child.kill(); } catch (e) { /* already gone */ }
      entry.child = null;
      entry.startedAt = null;
      this.log(`[connector:${name}] stopped`);
    }
  }

  /* A deliberate start clears the crash history - that is what makes
     'parked until restarted manually' true. */
  restart(name) {
    const entry = this._entry(name);
    this.stop(name);
    if (entry.child) return false;
    entry.restarts = [];
    entry.state = 'stopped';
    return this.start(name);
  }

  async stopAll() {
    this.stopped = true;
    const results = await Promise.all([...this.connectors.keys()].map(name => this.stop(name)));
    if (results.includes(false)) throw Error('Connector shutdown unconfirmed. Check the till and retry.');
  }

  /* One call for the Integrations screen and support. */
  status() {
    const names = new Set([...this.installedNames(), ...this.connectors.keys()]);
    return [...names].map((name) => {
      const entry = this._entry(name);
      const engine = this._engine(name);
      return {
        name,
        installed: Boolean(engine.activeVersion()),
        version: engine.activeVersion(),
        enabled: Boolean(this._loadConfig(name)),
        managed: Boolean(this.desktopGrants?.has(name)),
        state: entry.state,
        startedAt: entry.startedAt,
        recentExits: entry.restarts.length,
      };
    });
  }
}

module.exports = {
  ConnectorSupervisor,
  RESTART_DELAY_MS,
  HEALTHY_AFTER_MS,
  CRASH_WINDOW_MS,
  CRASH_LIMIT,
};
