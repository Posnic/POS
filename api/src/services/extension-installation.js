'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { readExtensionArchive } = require('./extension-archive');
const { loadVerifiedDirectory } = require('./extension-package-loader');
const { safePath } = require('../../../src/extension-package');
const runtime = require('./extension-runtime');
const fail = (code) => {
  throw Object.assign(new Error(code), { code, status: 409 });
};

function ensureDirectory(absolute) {
  const root = path.parse(absolute).root;
  let current = root;
  let created = false;
  for (const part of path.relative(root, absolute).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    try {
      fs.mkdirSync(current, { mode: 0o700 });
      if (current === absolute) created = true;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    const info = fs.lstatSync(current);
    if (info.isSymbolicLink() || !info.isDirectory()) fail('extension_install_directory_invalid');
  }
  return created;
}
function durableFile(filename, bytes) {
  const descriptor = fs.openSync(filename, 'wx', 0o600);
  try {
    fs.writeFileSync(descriptor, bytes);
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
}

/** Stage an immutable signed version. This does not activate code, overwrite
 * current/previous pointers, enable a shop, run hooks or reset namespace data.
 * A restart/activation coordinator owns those separate decisions.
 */
async function stageExtensionArchive(
  input,
  {
    root,
    publicKey,
    capabilities = runtime.capabilities,
    privateMarketplace = false,
    privateUpdate = false,
  } = {}
) {
  if (typeof root !== 'string' || !path.isAbsolute(root)) fail('extension_install_root_invalid');
  const verified = await readExtensionArchive(input, { publicKey, capabilities });
  const { metadata, packageDigest } = verified;
  if (!safePath(metadata.id) || metadata.id.includes('/'))
    fail('extension_install_identity_invalid');
  const base = path.resolve(root);
  const sha256 = crypto.createHash('sha256').update(input).digest('hex');
  const receipt = path.join(base, metadata.id, '.archive-receipts', packageDigest);
  function recordArchive() {
    require('./extension-release-review').assertAllowed({
      root: base,
      id: metadata.id,
      packageDigest,
      sha256,
    });
    // Only the creator of a new product directory can mark it uninstalled.
    // A later upload cannot hide a lost pointer on an existing installation.
    const directory = path.join(base, metadata.id);
    if (ensureDirectory(directory)) {
      durableFile(
        path.join(directory, '.first-stage.json'),
        JSON.stringify({ version: metadata.version, packageDigest, releaseId: sha256 })
      );
    }
    ensureDirectory(versions);
    ensureDirectory(receipt);
    if (privateUpdate) ensureDirectory(path.join(receipt, 'update-' + sha256));
    if (privateMarketplace) {
      // Persist provenance before exposing the ZIP receipt to activation.
      ensureDirectory(path.join(receipt, 'gateway-' + sha256));
    }
    try {
      durableFile(path.join(receipt, sha256), Buffer.alloc(0));
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  const versions = path.join(base, metadata.id, 'versions');
  const target = path.resolve(versions, metadata.version);
  if (!target.startsWith(base + path.sep)) fail('extension_install_identity_invalid');
  const existing = () => {
    const loaded = loadVerifiedDirectory(target, publicKey, capabilities);
    if (loaded.packageDigest !== packageDigest) fail('extension_version_already_exists');
    return {
      id: metadata.id,
      version: metadata.version,
      sha256,
      packageDigest,
      accessReview: require('../../../src/extension-access-policy').review(
        loaded.descriptor.accessPolicy
      ),
      directory: target,
      existing: true,
    };
  };
  ensureDirectory(base);
  if (fs.existsSync(target)) {
    ensureDirectory(versions);
    const result = existing();
    recordArchive();
    return result;
  }
  return withVerifiedStaging(base, verified, publicKey, capabilities, async (_staging, publish) => {
    recordArchive();
    try {
      publish(target);
    } catch (error) {
      // Another installer may have staged this same immutable version while
      // the archive was being verified. Never overwrite it in place.
      if (fs.existsSync(target)) return existing();
      throw error;
    }
    const result = existing();
    return { ...result, existing: false };
  });
}

// Validation and durable writes are shared. Only normal staging creates
// provenance receipts. Repair must already have a matching receipt.
async function withVerifiedStaging(
  base,
  { contents, manifestBytes },
  publicKey,
  capabilities,
  use
) {
  const staging = path.join(base, `.staging-${crypto.randomUUID()}`);
  fs.mkdirSync(staging, { mode: 0o700 });
  let moved = false;
  try {
    for (const [name, bytes] of contents) {
      const destination = path.join(staging, ...name.split('/'));
      ensureDirectory(path.dirname(destination));
      durableFile(destination, bytes);
    }
    durableFile(path.join(staging, 'manifest.json'), manifestBytes);
    // Validate the executable contract as well as the signature before this
    // version is eligible for activation. The loader creates no worker here.
    loadVerifiedDirectory(staging, publicKey, capabilities);
    return await use(staging, (target) => {
      fs.renameSync(staging, target);
      moved = true;
    });
  } finally {
    if (!moved && fs.existsSync(staging)) {
      // Only this invocation's random staging directory may be removed.
      if (path.dirname(path.resolve(staging)) !== base || fs.lstatSync(staging).isSymbolicLink())
        fail('extension_install_cleanup_invalid');
      fs.rmSync(staging, { recursive: true, force: true });
    }
  }
}
module.exports = { stageExtensionArchive, withVerifiedStaging };
