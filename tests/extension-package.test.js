'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { AssetUpdater } = require('../src/asset-updater');
const { verifyExtensionPackage } = require('../src/extension-package');
const keys = crypto.generateKeyPairSync('ed25519');
function bundle(metadata = {}, extra = []) {
  const extension = { id: 'posnic.example', version: '1.0.0', manifestVersion: 1,
    apiVersion: 1, entrypoint: 'worker.js', requiredCapabilities: ['stock.v1'], ...metadata };
  const contents = new Map([['extension.json', Buffer.from(JSON.stringify(extension))],
    ['worker.js', Buffer.from('export const version = 1;')], ...extra]);
  const manifest = { kind: `extension:${extension.id}`, version: extension.version,
    files: [...contents].map(([path, bytes]) => ({ path, sha256: AssetUpdater.hash(bytes) })) };
  manifest.signature = crypto.sign(null, Buffer.from(AssetUpdater.signedPayload(manifest)), keys.privateKey).toString('base64');
  return { manifest, contents };
}
const options = { publicKey: keys.publicKey, capabilities: ['stock.v1'] };
test('signed offline extension validates without network or activation', () => {
  const b = bundle(); assert.equal(verifyExtensionPackage(b.manifest, b.contents, options).id, 'posnic.example');
});
test('tampered bytes, trust key, compatibility and installation scripts are rejected', () => {
  const b = bundle(); b.contents.set('worker.js', Buffer.from('changed'));
  assert.throws(() => verifyExtensionPackage(b.manifest, b.contents, options), { code: 'extension_hash_invalid' });
  const good = bundle();
  assert.throws(() => verifyExtensionPackage(good.manifest, good.contents, { capabilities: ['stock.v1'] }));
  assert.throws(() => verifyExtensionPackage(good.manifest, good.contents, { ...options, capabilities: [] }), { code: 'extension_incompatible' });
  const scripts = bundle({ postInstall: 'script.js' });
  assert.throws(() => verifyExtensionPackage(scripts.manifest, scripts.contents, options), { code: 'extension_install_hooks_forbidden' });
});
for (const path of ['../outside.js', '/outside.js', 'C:/outside.js', 'dir\\file.js', 'CON.txt', 'dir/NUL', 'dir/file.', 'WORKER.js']) {
  test(`reject archive path or Windows collision: ${path}`, () => {
    const b = bundle({}, [[path, Buffer.from('x')]]);
    assert.throws(() => verifyExtensionPackage(b.manifest, b.contents, options), { code: 'extension_path_invalid' });
  });
}
test('unsigned version traversal cannot reach a staging directory', () => {
  const b = bundle(); b.manifest.version = '../../outside';
  assert.throws(() => verifyExtensionPackage(b.manifest, b.contents, options), { code: 'extension_manifest_invalid' });
});

test('report extensions reject older hosts before installation', () => {
  const capabilities = require('../api/src/services/extension-runtime').capabilities;
  const requiredCapabilities = ['sales.paged-history.v1', 'sales.date-range-report.v1', 'reports.text-export.v1'];
  const b = bundle({ requiredCapabilities });
  assert.equal(verifyExtensionPackage(b.manifest, b.contents, {publicKey: keys.publicKey, capabilities}).id, 'posnic.example');
  for (const missing of ['sales.date-range-report.v1', 'reports.text-export.v1']) {
    assert.throws(() => verifyExtensionPackage(b.manifest, b.contents, {
      publicKey: keys.publicKey, capabilities: capabilities.filter(value => value !== missing),
    }), {code: 'extension_incompatible'});
  }
});

test('basket details must opt into a supported capability in the signed package', () => {
  const capability = 'sales.basket-details.v1';
  const contributes = { basketDetails: { version: 1, fields: ['barcode'] } };
  const missing = bundle({ contributes });
  assert.throws(() => verifyExtensionPackage(missing.manifest, missing.contents, options),
    { code: 'extension_basket_details_capability_required' });
  const b = bundle({ contributes, requiredCapabilities: [capability], commands: {}, initialState: 'state.json',
    ui: { html: 'view.html', css: 'view.css', script: 'view.js' } },
    ['state.json', 'view.html', 'view.css', 'view.js'].map(name => [name, Buffer.from(name === 'state.json' ? '{}' : ' ')]));
  assert.throws(() => verifyExtensionPackage(b.manifest, b.contents, options), { code: 'extension_incompatible' });
  const fs = require('node:fs'), path = require('node:path');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'basket-contract-'));
  try {
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(b.manifest));
    for (const [name, bytes] of b.contents) fs.writeFileSync(path.join(dir, name), bytes);
    const { loadVerifiedDirectory } = require('../api/src/services/extension-package-loader');
    assert.deepEqual(loadVerifiedDirectory(dir, keys.publicKey).descriptor.basketDetails, ['barcode']);
  } finally {
    for (const name of ['manifest.json', ...b.contents.keys()]) fs.unlinkSync(path.join(dir, name));
    fs.rmdirSync(dir);
  }
});

test('a guide cannot silently opt into an unsupported till capability', () => {
  const contributes = { saleGuide: { version: 1, translations: { en: { title: 'Pick', steps: ['Count'] } } } };
  const missing = bundle({ contributes });
  assert.throws(() => verifyExtensionPackage(missing.manifest, missing.contents, options),
    { code: 'extension_sale_guide_capability_required' });
  const newer = bundle({ contributes, requiredCapabilities: ['sales.guide.v1'] });
  assert.throws(() => verifyExtensionPackage(newer.manifest, newer.contents, options),
    { code: 'extension_incompatible' });
});
