'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { readExtensionFile } = require('./extension-file');
const { deviceAuthorization } = require('./cloud-activation');

const fail = (code) => {
  throw Object.assign(new Error(code), { code });
};
// The declaration is covered by the extension signature. It identifies a
// dependency; it cannot supply executable install hooks, secrets or URLs.
function declaration(value) {
  if (value === undefined) return null;
  if (
    !value ||
    Object.keys(value).some((k) => !['name', 'version', 'archive', 'manifest'].includes(k)) ||
    !/^[a-z][a-z0-9-]{1,40}$/.test(value.name || '') ||
    !/^\d+\.\d+\.\d+$/.test(value.version || '') ||
    value.archive !== 'desktop/connector.zip' ||
    value.manifest !== 'desktop/connector.json'
  )
    fail('extension_desktop_dependency_invalid');
  return Object.freeze({ ...value });
}

function atomicWrite(filename, bytes) {
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  const tmp = filename + '.' + crypto.randomUUID() + '.tmp';
  try {
    fs.writeFileSync(tmp, bytes, { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, filename);
  } finally {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
  }
}

function stage({ profile, dependency, archive, manifest, publicKey }) {
  const dep = declaration(dependency);
  if (
    !dep ||
    !path.isAbsolute(profile) ||
    !Buffer.isBuffer(archive) ||
    archive.length < 4 ||
    archive.length > 2 * 1024 * 1024 ||
    archive.readUInt32LE(0) !== 0x04034b50
  )
    fail('extension_desktop_bundle_invalid');
  // A signed extension cannot elevate its own signer to a native-code signer.
  const { AssetUpdater } = require('./asset-updater');
  if (
    manifest.kind !== 'connector:' + dep.name ||
    manifest.version !== dep.version ||
    !AssetUpdater.prototype.verifyManifest.call({ publicKey }, manifest).ok
  )
    fail('extension_desktop_signature_invalid');
  const target = path.join(profile, 'connector-runtime', 'incoming', dep.name, dep.version);
  // Mark the delivery before the ZIP appears. An interrupted handoff cannot
  // later be mistaken for an independently provisioned connector.
  const digest = AssetUpdater.hash(AssetUpdater.signedPayload(manifest));
  atomicWrite(path.join(target, '.extension-delivery'), digest);
  // The supervisor independently verifies every archive member before running it.
  atomicWrite(path.join(target, 'bundle.zip'), archive);
  atomicWrite(path.join(target, 'manifest.json'), JSON.stringify(manifest));
  return { name: dep.name, version: dep.version, digest };
}

async function provision({ cloud, identity, extensionId, packageDigest, branchId, fetcher = fetch }) {
  if (!cloud?.deviceToken || !cloud.deviceId || !identity?.tenantDb)
    fail('extension_desktop_cloud_connection_required');
  const gateway = new URL(cloud.gatewayUrl);
  if (gateway.protocol !== 'https:' || gateway.username || gateway.password || gateway.search || gateway.hash)
    fail('extension_desktop_gateway_invalid');
  const response = await fetcher(new URL('/v1/extension-desktop/setup', gateway), {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    headers: {
      authorization: deviceAuthorization(cloud.deviceToken),
      'content-type': 'application/json',
    },
    body: JSON.stringify({ extensionId, packageDigest, branchId }),
  });
  if (!response.ok) fail('extension_desktop_setup_unavailable');
  const chunks = [];
  let length = 0;
  for await (const part of response.body) {
    length += part.length;
    if (length > 32768) fail('extension_desktop_setup_invalid');
    chunks.push(Buffer.from(part));
  }
  const bytes = Buffer.concat(chunks);
  const result = JSON.parse(bytes.toString());
  if (
    result.tenantDb !== identity.tenantDb ||
    result.cloudDeviceId !== cloud.deviceId ||
    result.extensionId !== extensionId ||
    result.packageDigest !== packageDigest ||
    result.branchId !== branchId
  )
    fail('extension_desktop_setup_scope_mismatch');
  return result;
}
// Retire only the old Desktop-generated files belonging to this installation.
// Keep the config until last so an interrupted migration can safely resume.
async function retireLegacy({ profile, name, binding, db, storage }) {
  const invalid = () => fail('extension_desktop_migration_required');
  if (!/^[a-z][a-z0-9-]{1,40}$/.test(name)) invalid();
  const root = path.join(profile, 'connector-runtime');
  if (fs.lstatSync(root).isSymbolicLink()) invalid();
  const config = path.join(root, name + '.config.json');
  const secret = path.join(root, name + '.transport-secret');
  const list = path.join(profile, 'extension-connectors.json');
  function read(file) {
    try {
      const bytes = readExtensionFile(file, 1048576);
      if (fs.lstatSync(file).nlink !== 1) invalid();
      return bytes;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return null;
    }
  }
  const raw = read(config);
  const prior = JSON.parse(raw?.toString() || 'null');
  const key = read(secret);
  if (!prior?.token && !prior?.settings && !key?.length) return;
  const old = prior?.settings;
  const scope = old?.binding;
  if (
    !scope ||
    prior.enabled !== true ||
    scope.extensionId !== binding.extensionId ||
    scope.license !== binding.license ||
    scope.branchId !== binding.branchId ||
    !/^[a-f0-9]{64}$/.test(scope.packageDigest) ||
    !/^[a-f0-9]{64}$/.test(old.deviceSecret) ||
    prior.token !== 'posnic_' + old.deviceSecret ||
    !Number.isInteger(old.localPort) ||
    !key ||
    (key.length && key.toString('hex') !== old.deviceSecret)
  )
    invalid();
  const original = read(list);
  const entries = JSON.parse(original?.toString() || 'null');
  if (!Array.isArray(entries)) invalid();
  const related = entries.filter(
    (g) =>
      g.extensionId === scope.extensionId && g.license === scope.license && g.branchId === scope.branchId,
  );
  const match = related[0];
  const other = entries.filter((g) => g !== match);
  if (
    related.length > 1 ||
    (match &&
      (match.enabled !== true ||
        match.packageDigest !== scope.packageDigest ||
        match.endpoint !== 'http://127.0.0.1:' + old.localPort + '/v1/requests' ||
        path.resolve(match.secretFile) !== path.resolve(secret))) ||
    other.some(
      (g) => !g.secretFile || path.resolve(g.secretFile).toLowerCase() === path.resolve(secret).toLowerCase(),
    )
  )
    invalid();
  const collection = db.collection('extension_desktop_grants');
  const _id = 'retired-' + crypto.createHash('sha256').update(raw).digest('hex');
  if (match && key.length) {
    const text = JSON.stringify({ config: prior, grant: match });
    const payload = storage.encryptString(text).toString('base64');
    await collection.updateOne({ _id }, { $setOnInsert: { payload } }, { upsert: true });
  }
  const saved = await collection.findOne({ _id });
  if (
    !saved ||
    JSON.stringify(JSON.parse(storage.decryptString(Buffer.from(saved.payload, 'base64'))).config) !==
      JSON.stringify(prior)
  )
    invalid();
  if (!read(config)?.equals(raw) || !read(list)?.equals(original) || !read(secret)?.equals(key)) invalid();
  if (match) atomicWrite(list, JSON.stringify(other));
  if (key.length) atomicWrite(secret, Buffer.alloc(0));
  atomicWrite(config, JSON.stringify({ enabled: true, managedBy: 'extension' }));
}

async function prepare({ profile, db, descriptors, publicKey, storage, register, fetcher = fetch }) {
  const outcomes = [];
  // Resolve ownership before requesting credentials or staging files. Multiple
  // packages can be present on disk, but a process name has only one owner.
  const groups = new Map();
  for (const descriptor of descriptors) {
    if (!descriptor.desktopConnector) continue;
    const name = descriptor.desktopConnector.name;
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(descriptor);
  }
  for (const [name, candidates] of groups) {
    const claims = [];
    let affected = candidates;
    try {
      const configFile = path.join(profile, 'connector-runtime', name + '.config.json');
      let prior = null;
      try {
        prior = JSON.parse(readExtensionFile(configFile, 1048576));
      } catch (e) {
        if (e.code !== 'ENOENT') {
          register?.(name, null);
          throw e;
        }
      }
      // An independent connector may already own this name. Never replace
      // its configuration, download a new build for it or suppress its start.
      const independent = prior?.token && !prior.settings?.binding?.extensionId &&
        prior.managedBy !== 'extension';
      if (!independent) register?.(name, null);
      const access = require('../api/src/services/extension-access');
      for (const descriptor of candidates) {
        const rows = await db.collection('extension_installations').find({
          extensionId: descriptor.id,
          packageDigest: descriptor.packageDigest,
          enabled: true,
        }).toArray();
        const installs = [];
        for (const row of rows) {
          // Removed packages retain data for recovery. A retained record
          // cannot keep a different installed package from owning the name.
          if (candidates.length > 1 || rows.length > 1) {
            const key = access.key({ license: row.license, branchId: row.branch_id }, descriptor);
            const saved = await db.collection('extension_namespaces').findOne(
              key, { projection: { 'lifecycle.installed': 1 } }
            );
            if (saved?.lifecycle?.installed === false) continue;
          }
          installs.push(row);
        }
        if (installs.length) claims.push({ descriptor, installs });
      }
      if (!claims.length) continue;
      affected = claims.map(({ descriptor }) => descriptor);
      if (independent || claims.length > 1) fail('extension_desktop_name_conflict');
      const [{ descriptor, installs }] = claims;
      // A connector is configured for exactly one branch; never guess among shops.
      if (installs.length !== 1) fail('extension_desktop_branch_selection_required');
      access.authorize(descriptor, installs[0], ['background.run']);
      const scope = { license: installs[0].license, branchId: installs[0].branch_id };
      const checkInstallation = async () => {
        const key = access.key(scope, descriptor);
        const branch = await db.collection('branches').findOne(
          { _id: key.branch_id, license: key.license }, { projection: { _id: 1 } }
        );
        if (!branch) fail('extension_desktop_branch_selection_required');
        await access.assertCurrent(db, scope, descriptor, ['background.run']);
      };
      // Lifecycle disable retains the installation and its data. Never use
      // that retained record alone as permission to provision a background job.
      await checkInstallation();
      if (typeof descriptor.assertRelease !== 'function') fail('extension_execution_review_required');
      const dep = descriptor.desktopConnector;
      if (prior?.enabled === false) {
        outcomes.push({ id: descriptor.id, state: 'disabled' });
        continue;
      }
      const cloud = JSON.parse(readExtensionFile(path.join(profile, 'posnic-cloud.json'), 65536));
      const identity = JSON.parse(readExtensionFile(path.join(profile, 'cloud-shop-identity.json'), 65536));
      const setup = await provision({
        cloud,
        identity,
        extensionId: descriptor.id,
        packageDigest: descriptor.packageDigest,
        branchId: String(installs[0].branch_id),
        fetcher,
      });
      if (setup.connector !== dep.name) fail('extension_desktop_setup_scope_mismatch');
      const settings = setup.settings;
      if (
        !settings ||
        Object.keys(settings).some(
          (k) => !['deviceSecret', 'deviceId', 'storeCode', 'relayEndpoint', 'requestEndpoint'].includes(k),
        )
      )
        fail('extension_desktop_setup_invalid');
      if (
        !settings ||
        !/^[a-f0-9]{64}$/.test(settings.deviceSecret || '') ||
        !/^[a-f0-9-]{36}$/.test(settings.deviceId || '') ||
        !/^[A-Za-z0-9_-]{1,80}$/.test(settings.storeCode || '')
      )
        fail('extension_desktop_setup_invalid');
      for (const [name, route] of [
        ['relayEndpoint', '/v1/desktop-provider'],
        ['requestEndpoint', '/v1/desktop-requests'],
      ]) {
        const url = new URL(settings[name]);
        if (
          url.protocol !== 'https:' ||
          url.username ||
          url.password ||
          url.search ||
          url.hash ||
          url.pathname !== route
        )
          fail('extension_desktop_setup_invalid');
      }
      if (new URL(settings.relayEndpoint).origin !== new URL(settings.requestEndpoint).origin)
        fail('extension_desktop_setup_invalid');
      const port = await new Promise((resolve, reject) => {
        const server = require('node:net').createServer();
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
          const p = server.address().port;
          server.close(() => resolve(p));
        });
      });
      if (!Number.isInteger(port) || port < 1024 || port > 65535) fail('extension_desktop_setup_invalid');
      await checkInstallation();
      const staged = stage({
        profile,
        dependency: dep,
        archive: readExtensionFile(path.join(descriptor.packageDirectory, dep.archive), 2 * 1024 * 1024),
        manifest: JSON.parse(readExtensionFile(path.join(descriptor.packageDirectory, dep.manifest), 128 * 1024)),
        publicKey,
      });
      if (typeof register !== 'function') fail('extension_desktop_registration_required');
      const binding = {
        extensionId: descriptor.id,
        packageDigest: descriptor.packageDigest,
        license: String(installs[0].license),
        branchId: setup.branchId,
      };
      const grant = await require('../api/src/services/extension-desktop-grants').enroll({
        db,
        storage,
        binding,
        assertRelease: descriptor.assertRelease,
        checkInstallation,
        settings,
        port,
      });
      try {
        await retireLegacy({ profile, name, binding, db, storage });
        await checkInstallation();
        register(name, { ...grant, connectorVersion: dep.version, connectorDigest: staged.digest });
      } catch (error) {
        grant.revoke();
        throw error;
      }
      outcomes.push({ id: descriptor.id, state: 'ready' });
    } catch (error) {
      for (const descriptor of affected) outcomes.push({
        id: descriptor.id,
        state: error.code === 'extension_access_revoked' ? 'disabled' : 'setup-required',
        code: /^extension_[a-z_]+$/.test(error.code || '')
          ? error.code
          : 'extension_desktop_setup_unavailable',
      });
    }
  }
  // This diagnostic file is never a source of authorization. Keep independent
  // connectors running and return the actual outcomes if the file is locked.
  try {
    atomicWrite(path.join(profile, 'extension-desktop-status.json'), JSON.stringify(outcomes));
  } catch {
    console.warn('[extension desktop] Could not save connector setup status.');
  }
  return outcomes;
}
module.exports = {
  declaration,
  stage,
  provision,
  prepare,
  atomicWrite,
  retireLegacy,
};
