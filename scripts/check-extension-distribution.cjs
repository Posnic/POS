'use strict';

const fs = require('node:fs');
const path = require('node:path');

function checkEntry(name) {
  const normalized = name.replace(/\\/g, '/').toLowerCase();
  const parts = normalized.split('/');
  const basename = parts.at(-1);
  if (/^(?:api\/|app\.asar\.unpacked\/)?extensions(?:\/|$)/.test(normalized) ||
      parts.some(part => ['..', 'sync-agent', 'extension-kits', 'extension-library'].includes(part)) ||
      ['extension.json', 'kit.json', 'sync-config.json', 'posnic-cloud.json', '.machine-id', '.env'].includes(basename) ||
      /^\.env\./.test(basename) || /\.(zip|asar|tgz|pfx|p12|key)$/.test(basename)) {
    // Do not expose private release names in CI output.
    throw new Error('Unexpected private component, package or local configuration in public resources.');
  }
}

// Inspect the directory without extracting or executing dependencies.
async function checkDependencies(file) {
  const yauzl = require(require.resolve('yauzl', { paths: [path.join(__dirname, '..', 'api')] }));
  await new Promise((resolve, reject) => {
    yauzl.open(file, { lazyEntries: true }, (error, zip) => {
      const invalid = () => reject(new Error('Could not inspect API runtime ZIP.'));
      if (error) return invalid();
      zip.once('error', invalid);
      zip.once('end', resolve);
      zip.on('entry', entry => {
        try {
          checkEntry(entry.fileName);
          zip.readEntry();
        } catch (err) {
          zip.close();
          reject(err);
        }
      });
      zip.readEntry();
    });
  });
}

async function checkResources(root, directory = '') {
  for (const entry of fs.readdirSync(path.join(root, directory), { withFileTypes: true })) {
    const file = directory ? directory + '/' + entry.name : entry.name;
    if (entry.isFile() && file === 'app.asar') continue; // verifyArchive checks every entry
    if (entry.isFile() && file === 'api/node_modules.zip') {
      await checkDependencies(path.join(root, file));
      continue;
    }
    checkEntry(file);
    if (entry.isDirectory()) await checkResources(root, file);
    else if (!entry.isFile()) throw new Error('Unexpected link or special file in public resources.');
  }
}

module.exports = { checkEntry, checkResources };
