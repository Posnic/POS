'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Public installers acquire the signed agent after activation. It uses the
// API runtime through NODE_PATH. Never stage code from another checkout.
const placeholder = 'Sync agent not bundled in this build (open-source build).\n';

function preparePublicStage(target) {
  fs.mkdirSync(target, { recursive: true });
  const directory = fs.lstatSync(target);
  if (!directory.isDirectory() || directory.isSymbolicLink())
    throw new Error('Unsafe sync staging directory. Public build stopped.');
  const marker = path.join(target, '.placeholder');
  const names = fs.readdirSync(target);
  if (!names.length) {
    fs.writeFileSync(marker, placeholder, { flag: 'wx' });
  } else if (names.length !== 1 || names[0] !== '.placeholder' ||
      !fs.lstatSync(marker).isFile() || fs.readFileSync(marker, 'utf8') !== placeholder) {
    throw new Error('Unexpected sync staging contents. Inspect them before building. Nothing was removed.');
  }
}

// Explicit compatibility review reads only the supplied collection list.
// It does not authorize copying any component into public resources.
function checkCollections(decisions, config) {
  const expected = Object.keys(decisions.synced).sort();
  const actual = Object.keys(config.collections).sort();
  if (JSON.stringify(expected) !== JSON.stringify(actual))
    throw new Error('Sync collection lists disagree. Review both configurations before rollout.');
}

if (require.main === module) {
  if (process.argv.length === 4 && process.argv[2] === '--check-config') {
    checkCollections(require('../api/src/sync/collections.json'),
      JSON.parse(fs.readFileSync(process.argv[3], 'utf8')));
  } else if (process.argv.length === 2) {
    preparePublicStage(path.join(__dirname, '..', 'builds', 'sync-agent'));
    console.log('[prepare-sync-agent] public build: signed delivery after cloud activation');
  } else {
    throw new Error('Expected no arguments or --check-config <sync-config.json>');
  }
}

module.exports = { preparePublicStage, checkCollections };
