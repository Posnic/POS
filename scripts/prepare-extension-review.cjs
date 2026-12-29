'use strict';

// Prepare a review copy from a developer-owned, stationary source directory.
// Never recurse, execute the worker, load signing material or contact a service.
const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');
const { AssetUpdater } = require('../src/asset-updater');
const { safePath, MAX_BYTES } = require('../src/extension-package');
const { readExtensionFile } = require('../src/extension-file');
const { capabilities } = require('../api/src/services/extension-runtime');
const { normalize } = require('../src/extension-access-policy');

function check(ok, reason) {
  if (!ok) throw Object.assign(Error(reason), { reason });
}

async function prepare(root, output, approvedFiles) {
  const folder = path.resolve(root);
  const info = fs.lstatSync(folder);
  check(info.isDirectory() && !info.isSymbolicLink(), 'Use a regular source directory');
  check(output.endsWith('.review.zip'), 'Use a new .review.zip file');
  const contents = new Map();
  let remaining = MAX_BYTES;
  function include(name, suffix) {
    check(safePath(name) && !name.includes('/') && !name.startsWith('.') && suffix.test(name) &&
      !['manifest.json', 'package.json', 'package-lock.json'].includes(name.toLowerCase()) &&
      ![...contents.keys()].some(key => key.toLowerCase() === name.toLowerCase()),
    'Use distinct top-level worker, state and UI files');
    check(approvedFiles.includes(name), 'List each intended file explicitly');
    const file = path.join(folder, name);
    const stat = fs.lstatSync(file);
    check(stat.isFile() && stat.nlink === 1, 'Use regular, unlinked files');
    const bytes = readExtensionFile(file, remaining);
    remaining -= bytes.length;
    contents.set(name, bytes);
    return bytes;
  }
  const meta = JSON.parse(include('extension.json', /\.json$/));
  check(typeof meta?.id === 'string' && /^[a-z][a-z0-9.-]{2,99}$/.test(meta.id) &&
    typeof meta.version === 'string' && /^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/.test(meta.version) &&
    meta.apiVersion === 1 && meta.manifestVersion === 1, 'Check extension identity and version');
  check(!meta.desktopConnector && !meta.installScripts && !meta.postInstall && !meta.nativeModules &&
    Array.isArray(meta.requiredCapabilities) && meta.requiredCapabilities.length <= 30 &&
    meta.requiredCapabilities.every(name => capabilities.includes(name)) &&
    (!meta.accessPolicy || meta.requiredCapabilities.includes('access.consent.v1')),
  'Check the worker capabilities and remove unsupported hooks or bundles');
  normalize(meta.accessPolicy, meta);
  include(meta.entrypoint, /\.(cjs|js)$/);
  if (meta.initialState !== undefined) JSON.parse(include(meta.initialState, /\.json$/));
  if (meta.ui !== undefined) {
    include(meta.ui.html, /\.html$/);
    if (meta.ui.css !== undefined) include(meta.ui.css, /\.css$/);
    if (meta.ui.script !== undefined) include(meta.ui.script, /\.js$/);
  }
  check(contents.size === approvedFiles.length, 'Remove duplicate or unreferenced files');
  const files = Array.from(contents, ([name, bytes]) => ({ path: name, sha256: AssetUpdater.hash(bytes) }));
  const manifest = { kind: 'extension:' + meta.id, version: meta.version, files };
  const zip = require('archiver')('zip', { store: true });
  const chunks = [];
  zip.on('data', chunk => chunks.push(chunk));
  const done = once(zip, 'end');
  contents.set('manifest.json', Buffer.from(JSON.stringify(manifest)));
  for (const [name, bytes] of contents) zip.append(bytes, { name, date: new Date('2000-01-01T00:00:00Z') });
  await Promise.all([zip.finalize(), done]);
  const archive = Buffer.concat(chunks);
  fs.writeFileSync(output, archive, { flag: 'wx', mode: 0o600 });
  return { status: 'unsigned-review-only', sha256: AssetUpdater.hash(archive), ...manifest };
}

if (require.main === module) {
  const [root, output, ...files] = process.argv.slice(2);
  prepare(root, output, files).then(report => console.log(JSON.stringify(report, null, 2)))
    .catch(error => {
      console.error(error.reason || 'Review preparation failed. Check arguments, files, permissions and output name.');
      process.exitCode = 1;
    });
}
module.exports = { prepare };
