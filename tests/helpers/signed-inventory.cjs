'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { AssetUpdater } = require('../../src/asset-updater');
const loader = require('../../api/src/services/extension-package-loader');
const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
const id = 'example.inventory';
function signed(root, version, withAccess = false, initialState = {}, extensionId = id) {
  const folder = path.join(root, extensionId, 'versions', version);
  fs.mkdirSync(folder, { recursive: true });
  const metadata = {
    id: extensionId,
    version,
    manifestVersion: 1,
    apiVersion: 1,
    entrypoint: 'worker.js',
    initialState: 'state.json',
    commands: { read: ['read'] },
    requiredCapabilities: withAccess ? ['access.consent.v1'] : [],
    ...(withAccess
      ? {
          accessPolicy: {
            version: 1,
            permissions: [{ id: 'orders.read', required: true, purpose: 'Review orders' }],
            commands: { read: ['orders.read'] },
            connectorOperations: {},
            destinations: [],
          },
        }
      : {}),
  };
  const files = {
    'extension.json': JSON.stringify(metadata),
    'worker.js': 'module.exports = {};',
    'state.json': JSON.stringify(initialState),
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
  for (const [name, v] of Object.entries({ ...files, 'manifest.json': JSON.stringify(manifest) }))
    fs.writeFileSync(path.join(folder, name), v);
  return loader.loadVerifiedDirectory(folder, publicKey).packageDigest;
}
module.exports = { signed, publicKey, id };
