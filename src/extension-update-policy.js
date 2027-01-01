'use strict';

const fs = require('node:fs');
const path = require('node:path');
const semver = require('semver');
const { readExtensionFile } = require('./extension-file');

const MESSAGE = 'Waiting for a verified extension-compatible POSNIC update. Keep using this version and check for updates again later.';

// Only a publisher-signed declaration for the exact desktop release can allow
// an upgrade. Never infer compatibility from a patch/minor version. Queued and
// staged installations count too, including a damaged installation needing
// repair. This guard does not require an online licensing service.
function getExtensionUpdateHold(root, targetVersion, publicKey) {
  try {
    const entries = fs.readdirSync(root, { withFileTypes: true });
    const installed = entries.some((entry) =>
      entry.name === '.activation-request.json' ||
      (/^[a-z][a-z0-9.-]{2,99}$/.test(entry.name) &&
        (entry.isDirectory() || entry.isSymbolicLink())));
    if (!installed) return null;
    if (!targetVersion || !publicKey) return MESSAGE;
    if (entries.some(entry => entry.name === '.activation-request.json'))
      return 'Finish the queued extension update before updating POSNIC.';
    const envelope = JSON.parse(readExtensionFile(path.join(root, '.update-catalogue.json'), 600000));
    const catalogue = require('./extension-update-feed').verify(envelope, publicKey);
    const release = catalogue.appReleases.find(item => item.version === targetVersion);
    if (!release) return 'Compatibility information for this POSNIC update is not published yet. Check again later.';
    for (const entry of entries.filter(item => /^[a-z][a-z0-9.-]{2,99}$/.test(item.name))) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) return MESSAGE;
      const directory = path.join(root, entry.name);
      if (fs.existsSync(path.join(directory, 'activation.pending.json'))) return MESSAGE;
      const version = readExtensionFile(path.join(directory, 'current'), 100).toString().trim();
      const supported = release.extensions.find(item => item.id === entry.name);
      if (!semver.valid(version) || !supported || !semver.satisfies(version, supported.versions))
        return 'Update ' + entry.name + ' in Extensions before installing this POSNIC version.';
    }
    return null;
  } catch (error) {
    return error.code === 'ENOENT' && !fs.existsSync(root) ? null : MESSAGE;
  }
}

module.exports = { getExtensionUpdateHold };
