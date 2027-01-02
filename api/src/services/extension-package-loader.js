'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const runtime = require('./extension-runtime');
const { readExtensionFile } = require('../../../src/extension-file');
// Advisory status only. Follow the staged manifest digest to its metadata
// without loading workers or hashing the full contents of up to 50 archives.
// Activation still verifies every file and signature independently.
function checkPinnedHost(root, { id, version, packageDigest }) {
  const { compatibleHost, MAX_BYTES } = require('../../../src/extension-package');
  const changed = () => {
    throw new Error('extension_incompatible');
  };
  if (!/^[a-z][a-z0-9.-]{2,99}$/.test(id) || !/^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/.test(version))
    changed();
  let directory = root;
  for (const part of [id, 'versions', version]) {
    directory = path.join(directory, part);
    if (!fs.lstatSync(directory).isDirectory()) changed();
  }
  function readPinned(name, limit, digest) {
    const bytes = readExtensionFile(path.join(directory, name), limit);
    if (crypto.createHash('sha256').update(bytes).digest('hex') !== digest) changed();
    return JSON.parse(bytes.toString('utf8'));
  }
  const manifest = readPinned('manifest.json', 128 * 1024, packageDigest);
  const files = manifest.files.filter((file) => file.path === 'extension.json');
  if (files.length !== 1 || manifest.kind !== 'extension:' + id || manifest.version !== version)
    changed();
  const metadata = readPinned('extension.json', MAX_BYTES, files[0].sha256);
  if (metadata.id !== id || metadata.version !== version) changed();
  if (!compatibleHost(metadata.posnicVersions))
    throw Object.assign(new Error('Incompatible Posnic version'), {
      code: 'extension_host_mismatch',
    });
}

function loadVerifiedDirectory(directory, publicKey, capabilities = runtime.capabilities) {
  const {
    verifyExtensionPackage,
    safePath,
    MAX_BYTES,
    MAX_FILES,
  } = require('../../../src/extension-package');
  const { callWorker } = require('../../../src/extension-worker');
  const root = path.resolve(directory);
  if (fs.lstatSync(root).isSymbolicLink()) throw new Error('extension_directory_link_forbidden');
  const read = (relative, limit) => {
    if (!safePath(relative)) throw new Error('extension_path_invalid');
    const resolved = path.resolve(root, relative);
    if (!resolved.startsWith(root + path.sep)) throw new Error('extension_path_invalid');
    let current = root;
    for (const part of relative.split('/')) {
      current = path.join(current, part);
      if (fs.lstatSync(current).isSymbolicLink()) throw new Error('extension_file_link_forbidden');
    }
    return readExtensionFile(resolved, limit);
  };
  const manifestBytes = read('manifest.json', 128 * 1024);
  const manifest = JSON.parse(manifestBytes.toString('utf8'));
  if (!Array.isArray(manifest.files) || manifest.files.length > MAX_FILES)
    throw new Error('extension_manifest_invalid');
  let remaining = MAX_BYTES;
  const contents = new Map();
  for (const file of manifest.files) {
    const bytes = read(file.path, remaining);
    remaining -= bytes.length;
    if (contents.has(file.path)) throw new Error('extension_duplicate_file');
    contents.set(file.path, bytes);
  }
  const metadata = verifyExtensionPackage(manifest, contents, { publicKey, capabilities });
  let inspected = 0;
  const walk = (relative = '') => {
    for (const entry of fs.readdirSync(path.join(root, relative), { withFileTypes: true })) {
      if (++inspected > MAX_FILES * 10) throw new Error('extension_entry_limit');
      const name = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) throw new Error('extension_file_link_forbidden');
      if (entry.isDirectory()) walk(name);
      else if (!entry.isFile() || (name !== 'manifest.json' && !contents.has(name)))
        throw new Error('extension_unlisted_file');
    }
  };
  walk();
  if (
    !safePath(metadata.initialState) ||
    !contents.has(metadata.initialState) ||
    !metadata.commands ||
    typeof metadata.commands !== 'object'
  )
    throw new Error('extension_contract_invalid');
  for (const [name, permissions] of Object.entries(metadata.commands)) {
    if (
      !/^[a-z][a-zA-Z0-9.-]{1,80}$/.test(name) ||
      !Array.isArray(permissions) ||
      !permissions.length ||
      permissions.some((permission) => !['read', 'write', 'manage'].includes(permission))
    )
      throw new Error('extension_permissions_invalid');
  }
  const initialState = JSON.parse(contents.get(metadata.initialState).toString('utf8'));
  if (!initialState || typeof initialState !== 'object' || Array.isArray(initialState))
    throw new Error('extension_state_invalid');
  for (const [command, resources] of Object.entries(metadata.contextNeeds || {})) {
    if (
      !metadata.commands[command] ||
      !Array.isArray(resources) ||
      resources.some((name) => name !== 'catalog.products')
    )
      throw new Error('extension_context_invalid');
  }
  let view;
  if (metadata.ui !== undefined) {
    if (!metadata.ui || typeof metadata.ui !== 'object' || Array.isArray(metadata.ui))
      throw new Error('extension_ui_invalid');
    view = {};
    for (const key of ['html', 'css', 'script']) {
      const name = metadata.ui[key];
      if (!safePath(name) || !contents.has(name) || contents.get(name).length > 1024 * 1024)
        throw new Error('extension_ui_invalid');
      view[key] = contents.get(name).toString('utf8');
    }
    Object.freeze(view);
  }
  const descriptor = {
    id: metadata.id,
    desktopConnector: require('../../../src/extension-desktop-connector').declaration(
      metadata.desktopConnector
    ),
    packageDirectory: root,
    accessPolicy: require('../../../src/extension-access-policy').normalize(
      metadata.accessPolicy,
      metadata
    ),
    version: metadata.version,
    initialState,
    search: require('./extension-search').contribution(metadata.contributes?.search),
    commands: metadata.commands,
    connectorOperations: require('./extension-connector').connectorOperations(
      metadata.connectorOperations
    ),
    contextNeeds: metadata.contextNeeds || {},
    permissionModule: 'extensions',
    ...require('./extension-ui-contributions').uiContributions(
      metadata.contributes,
      Boolean(view),
      metadata.id
    ),
    salesWorkspace: require('./extension-sales-workspace').salesWorkspace(
      metadata.contributes?.salesWorkspace,
      metadata.commands
    ),
    requiredCapabilities: metadata.requiredCapabilities,
    entityContributions: require('./extension-entity-contributions').declarations(
      metadata.contributes?.entities,
      Boolean(view),
      require('../../../src/extension-access-policy').normalize(metadata.accessPolicy, metadata)
    ),
    displayName:
      typeof metadata.displayName === 'string' ? metadata.displayName.slice(0, 100) : metadata.id,
    ...(view ? { view } : {}),
    ...(metadata.contextProjection === true
      ? { readContext: (payload) => callWorker(root, metadata.entrypoint, 'context', payload) }
      : {}),
    ...(metadata.receiptProjection === true
      ? {
          readReceipt: (payload) => callWorker(root, metadata.entrypoint, 'receipt', payload),
        }
      : {}),
    plan: (payload) => callWorker(root, metadata.entrypoint, 'plan', payload),
    finalize: (state, results) =>
      callWorker(root, metadata.entrypoint, 'finalize', { state, results }),
  };
  return {
    descriptor,
    packageDigest: crypto.createHash('sha256').update(manifestBytes).digest('hex'),
  };
}

// A manager can leave a staged ZIP or assignment awaiting access review.
// Never suppress a missing pointer for a previously installed package,
// including an installation belonging to a different branch.
async function awaitingFirstApproval(db, directory, extensionId) {
  if (
    fs.lstatSync(path.join(directory, 'current'), { throwIfNoEntry: false }) ||
    fs.lstatSync(path.join(directory, 'previous'), { throwIfNoEntry: false })
  )
    return false;
  const marker = path.join(directory, '.first-stage.json');
  const staged = fs.lstatSync(marker, { throwIfNoEntry: false });
  if (!staged && !db) return false;
  // Older paired assignments predate the on-disk first-stage record.
  const row = staged
    ? JSON.parse(readExtensionFile(marker, 1024).toString('utf8'))
    : await db
        .collection('extension_device_assignments')
        .findOne(
          { extensionId, state: 'needs-approval' },
          { projection: { version: 1, packageDigest: 1, releaseId: 1 } }
        );
  if (
    !row ||
    typeof row.packageDigest !== 'string' ||
    typeof row.releaseId !== 'string' ||
    typeof row.version !== 'string' ||
    !/^[a-f0-9]{64}$/.test(row.packageDigest) ||
    !/^[a-f0-9]{64}$/.test(row.releaseId) ||
    !/^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/.test(row.version)
  )
    return false;
  if (
    !fs.lstatSync(path.join(directory, 'versions'), { throwIfNoEntry: false })?.isDirectory() ||
    !fs
      .lstatSync(path.join(directory, 'versions', row.version), { throwIfNoEntry: false })
      ?.isDirectory() ||
    !fs
      .lstatSync(path.join(directory, '.archive-receipts', row.packageDigest, row.releaseId), {
        throwIfNoEntry: false,
      })
      ?.isFile() ||
    !fs
      .lstatSync(path.join(directory, 'versions', row.version, 'manifest.json'), {
        throwIfNoEntry: false,
      })
      ?.isFile()
  )
    return false;
  if (staged) {
    const manifest = readExtensionFile(
      path.join(directory, 'versions', row.version, 'manifest.json'),
      128 * 1024
    );
    if (crypto.createHash('sha256').update(manifest).digest('hex') !== row.packageDigest)
      return false;
  }
  if (!db) return true;
  return !(await db.collection('extension_installations').findOne(
    {
      extensionId,
      $or: [
        { enabled: true },
        { packageDigest: { $exists: true } },
        { accessConsent: { $exists: true } },
      ],
    },
    { projection: { _id: 1 } }
  ));
}

async function initializeInstalledExtensions({
  db,
  safeMode = false,
  desktopPolicy,
  root = process.env.POSNIC_EXTENSIONS_ROOT,
  publicKey,
} = {}) {
  const startup = runtime.beginStartup();
  if (safeMode) {
    return { loaded: [], failures: [], safeMode: true };
  }
  if (!root) return { loaded: [], failures: [] };
  // Recovery must not depend on a readable signing key or package directory.
  if (publicKey === undefined) {
    publicKey =
      process.env.POSNIC_EXTENSIONS_PUBLIC_KEY ||
      (process.env.POSNIC_EXTENSIONS_PUBLIC_KEY_FILE &&
        fs.readFileSync(process.env.POSNIC_EXTENSIONS_PUBLIC_KEY_FILE, 'utf8'));
  }
  if (!publicKey) return { loaded: [], failures: [{ code: 'extension_trust_key_missing' }] };
  const queueFailures = [];
  if (db) {
    try {
      await require('./extension-install-queue').apply({ root, publicKey, db, desktopPolicy });
    } catch (error) {
      queueFailures.push({ code: error.code || error.message });
    }
  }
  startup.check();
  const lock = await require('./extension-runtime-lock').acquireRuntimeLock(root);
  const release = async () => {
    startup.stop();
    await lock.release();
  };
  try {
    startup.check();
    if (
      queueFailures.some(({ code }) =>
        ['extension_github_selection_changed', 'extension_release_withdrawn'].includes(code)
      )
    ) {
      try {
        await require('./extension-activation').restoreUncommitted({
          root,
          publicKey,
          db,
          startup,
        });
      } catch {
        // An unverified prior release stays behind the activation journal.
        // The scan reports that package separately and can load unrelated tools.
      }
      startup.check();
    }
    const result = await scanInstalled({ root, publicKey, db, queueFailures, startup });
    startup.check();
    return { ...result, release };
  } catch (error) {
    await release();
    throw error;
  }
}
async function scanInstalled({ root, publicKey, db, queueFailures, startup }) {
  const pending = [];
  const loaded = [],
    failures = queueFailures;
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^[a-z][a-z0-9.-]{2,99}$/.test(entry.name)) continue;
    try {
      const directory = path.join(root, entry.name);
      if (fs.existsSync(path.join(directory, 'activation.pending.json')))
        throw new Error('extension_activation_recovery_required');
      const pointer = path.join(directory, 'current');
      if (!fs.existsSync(pointer) && (await awaitingFirstApproval(db, directory, entry.name)))
        continue;
      const version = readExtensionFile(pointer, 100).toString('utf8').trim();
      if (!/^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/.test(version))
        throw new Error('extension_version_invalid');
      const verified = loadVerifiedDirectory(path.join(directory, 'versions', version), publicKey);
      if (verified.descriptor.id !== entry.name || verified.descriptor.version !== version)
        throw new Error('extension_identity_mismatch');
      const { packageDigest } = verified;
      const identity = { id: entry.name, version, packageDigest };
      const changed = (code = 'extension_install_digest_changed') => {
        throw Object.assign(new Error(code), { code, status: 409 });
      };
      const assertRelease = () => {
        startup.check();
        require('./extension-release-review').assertApprovedPackage(root, identity);
        let active, journal;
        try {
          journal = fs.lstatSync(path.join(directory, 'activation.pending.json'), {
            throwIfNoEntry: false,
          });
          active = readExtensionFile(pointer, 100).toString('utf8').trim();
        } catch {
          changed();
        }
        if (journal) changed('extension_activation_recovery_required');
        if (active !== version) changed();
      };
      const verifyInstalled = () => {
        assertRelease();
        let current;
        try {
          current = loadVerifiedDirectory(path.join(directory, 'versions', version), publicKey);
        } catch (error) {
          if (/^extension_[a-z_]+$/.test(error.code)) changed(error.code);
          // Do not expose filesystem paths or fragments of unreadable package files.
          changed();
        }
        if (current.packageDigest !== packageDigest) changed();
        return current.descriptor;
      };
      assertRelease();
      const descriptor = { ...verified.descriptor, assertRelease };
      for (const method of ['plan', 'finalize', 'readContext', 'readReceipt']) {
        if (typeof descriptor[method] !== 'function') continue;
        descriptor[method] = async (...args) => {
          const current = verifyInstalled();
          const reply = await current[method](...args);
          // Recovery or a disk failure during execution invalidates the reply.
          verifyInstalled();
          return reply;
        };
      }
      pending.push({ descriptor, packageDigest });
      loaded.push(entry.name);
    } catch (error) {
      failures.push({ id: entry.name, code: error.code || error.message });
    }
  }
  // No partial registry is visible while awaiting database checks.
  startup.check();
  for (const { descriptor, packageDigest } of pending)
    runtime.registerVerified(descriptor, packageDigest);
  return { loaded, failures };
}
module.exports = { checkPinnedHost, loadVerifiedDirectory, initializeInstalledExtensions };
