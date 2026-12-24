'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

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
  // The supervisor independently verifies every archive member before running it.
  atomicWrite(path.join(target, 'bundle.zip'), archive);
  atomicWrite(path.join(target, 'manifest.json'), JSON.stringify(manifest));
  return { name: dep.name, version: dep.version };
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
    headers: { authorization: 'Bearer ' + cloud.deviceToken, 'content-type': 'application/json' },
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
async function prepare({ profile, db, descriptors, publicKey, storage, register, fetcher = fetch }) {
  const outcomes = [];
  for (const descriptor of descriptors) {
    if (!descriptor.desktopConnector) continue;
    const name = descriptor.desktopConnector.name;
    register?.(name, null);
    try {
      const installs = await db
        .collection('extension_installations')
        .find({ extensionId: descriptor.id, packageDigest: descriptor.packageDigest, enabled: true })
        .toArray();
      if (!installs.length) continue;
      // A connector is configured for exactly one branch; never guess among shops.
      if (installs.length !== 1) fail('extension_desktop_branch_selection_required');
      require('../api/src/services/extension-access').authorize(descriptor, installs[0], ['background.run']);
      const dep = descriptor.desktopConnector;
      const configFile = path.join(profile, 'connector-runtime', dep.name + '.config.json');
      let prior = null;
      try {
        prior = JSON.parse(fs.readFileSync(configFile));
      } catch (e) {
        if (e.code !== 'ENOENT') throw e;
      }
      if (prior?.enabled === false) {
        outcomes.push({ id: descriptor.id, state: 'disabled' });
        continue;
      }
      const cloud = JSON.parse(fs.readFileSync(path.join(profile, 'posnic-cloud.json')));
      const identity = JSON.parse(fs.readFileSync(path.join(profile, 'cloud-shop-identity.json')));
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
      stage({
        profile,
        dependency: dep,
        archive: fs.readFileSync(path.join(descriptor.packageDirectory, dep.archive)),
        manifest: JSON.parse(fs.readFileSync(path.join(descriptor.packageDirectory, dep.manifest))),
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
        settings,
        port,
      });
      register(name, grant);
      outcomes.push({ id: descriptor.id, state: 'ready' });
    } catch (error) {
      outcomes.push({
        id: descriptor.id,
        state: 'setup-required',
        code: /^extension_[a-z_]+$/.test(error.code || '')
          ? error.code
          : 'extension_desktop_setup_unavailable',
      });
    }
  }
  atomicWrite(path.join(profile, 'extension-desktop-status.json'), JSON.stringify(outcomes));
  return outcomes;
}
module.exports = { declaration, stage, provision, prepare, atomicWrite };
