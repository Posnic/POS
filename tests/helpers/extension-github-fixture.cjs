'use strict';
const crypto = require('node:crypto');
const { AssetUpdater } = require('../../src/asset-updater');
const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
const id = 'example.orders';
const version = '1.0.1';
const repository = 'https://github.com/example/orders';
const clientId = 'Iv' + '1'.repeat(18);
async function zip(version = '1.0.1', withView = false, store = false, extensionId = id, posnicVersions) {
  const metadata = {
    id: extensionId,
    version,
    posnicVersions,
    manifestVersion: 1,
    apiVersion: 1,
    entrypoint: 'worker.js',
    initialState: 'state.json',
    commands: { read: ['read'] },
    requiredCapabilities: ['access.consent.v1'],
    accessPolicy: {
      version: 1,
      permissions: [{ id: 'orders.read', required: true, purpose: 'Read saved orders' }],
      commands: { read: ['orders.read'] },
      connectorOperations: {},
      destinations: [],
    },
  };
  if (withView) metadata.ui = { html: 'index.html', css: 'view.css', script: 'view.js' };
  const files = {
    ...(withView
      ? { 'index.html': '<main>Orders</main>', 'view.css': 'main {}', 'view.js': 'void 0;' }
      : {}),
    'extension.json': JSON.stringify(metadata),
    'worker.js': 'module.exports = {};',
    'state.json': '{}',
  };
  const manifest = {
    kind: 'extension:' + extensionId,
    version,
    files: Object.entries(files).map(([path, v]) => ({
      path,
      sha256: AssetUpdater.hash(Buffer.from(v)),
    })),
  };
  manifest.signature = crypto
    .sign(null, Buffer.from(AssetUpdater.signedPayload(manifest)), privateKey)
    .toString('base64');
  const archive = require('archiver')('zip', { store });
  const chunks = [];
  archive.on('data', (chunk) => chunks.push(chunk));
  const done = require('node:events').once(archive, 'end');
  for (const [name, content] of Object.entries({
    ...files,
    'manifest.json': JSON.stringify(manifest),
  }))
    archive.append(content, { name });
  await archive.finalize();
  await done;
  return Buffer.concat(chunks);
}
module.exports = { privateKey, publicKey, id, version, repository, clientId, zip };
