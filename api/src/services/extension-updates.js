'use strict';
const crypto = require('node:crypto');
const semver = require('semver');
const feed = require('../../../src/extension-update-feed');
const queue = require('./extension-install-queue');
const runtime = require('./extension-runtime');
const { readExtensionArchive } = require('./extension-archive');
const { stageExtensionArchive } = require('./extension-installation');
const version = () => process.env.POSNIC_DESKTOP_VERSION || require('../../package.json').version;
const active = new Set();
async function check(registry = runtime) {
  const config = queue.configuration();
  const source = feed.configuration();
  const result = await feed.read(source);
  feed.cache(config.root, result.envelope, source.publicKey);
  return registry.list().map((installed) => {
    const next = result.data.extensions.find((entry) => entry.id === installed.id);
    const available = next && semver.gt(next.version, installed.version);
    return {
      id: installed.id,
      displayName: installed.displayName || installed.id,
      published: !!next,
      currentVersion: installed.version,
      version: available ? next.version : null,
      compatible: !!(available && semver.satisfies(version(), next.posnicVersions)),
    };
  });
}
async function install(id, scope, registry = runtime) {
  const config = queue.configuration();
  if (active.has(config.root)) throw new Error('Another extension update is being downloaded.');
  active.add(config.root);
  try {
    if (queue.read(config.root)) throw new Error('Apply the queued extension update first.');
    const installed = registry.get(id);
    if (!installed) throw new Error('Only installed extensions can be updated here.');
    const source = feed.configuration();
    const result = await feed.read(source);
    const entry = result.data.extensions.find((item) => item.id === id);
    if (!entry || !semver.gt(entry.version, installed.version))
      throw new Error('This extension is already up to date.');
    if (!semver.satisfies(version(), entry.posnicVersions))
      throw new Error('Update POSNIC before installing this extension version.');
    require('./extension-release-review').assertAllowed({ sha256: entry.sha256 });
    const bytes = await feed.download(entry.url, 24 * 1024 * 1024, undefined, source.authorization);
    if (crypto.createHash('sha256').update(bytes).digest('hex') !== entry.sha256)
      throw new Error('Extension download verification failed. Please try again.');
    const verified = await readExtensionArchive(bytes, {
      ...config,
      capabilities: runtime.capabilities,
    });
    if (verified.metadata.id !== id || verified.metadata.version !== entry.version)
      throw new Error('Published extension identity does not match its package.');
    const staged = await stageExtensionArchive(bytes, config);
    // Consent is bound to the signed package digest, including for an update.
    // Use the same approval endpoint as a manually staged archive.
    if (staged.accessReview) {
      return {
        id: staged.id,
        version: staged.version,
        packageDigest: staged.packageDigest,
        accessReview: staged.accessReview,
        archiveReview: require('./extension-release-review').checkArchive(staged),
        restartRequired: false,
      };
    }
    const pending = queue.queue({ ...config, id: staged.id, version: staged.version, scope });
    feed.cache(config.root, result.envelope, source.publicKey);
    return { id: pending.id, version: pending.version, restartRequired: true };
  } finally {
    active.delete(config.root);
  }
}
module.exports = { check, install };
