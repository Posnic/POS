'use strict';
// Local release checks only. No provider login or hosted workflow is needed.
const fs = require('node:fs');
const path = require('node:path');
const { run } = require('node:test');
const { spec } = require('node:test/reporters');

const root = path.resolve(__dirname, '..');
process.chdir(root);
const env = process.env;
for (const key of ['MONGOMS_SYSTEM_BINARY', 'POSNIC_TEST_EXTENSION_ELECTRON']) {
  if (!env[key] || !path.isAbsolute(env[key]) || !fs.statSync(env[key], { throwIfNoEntry: false })?.isFile())
    throw new Error('Set ' + key + ' to an existing local executable before running the marketplace suite.');
}
env.NODE_PATH = [path.join(root, 'api/node_modules'), env.NODE_PATH].filter(Boolean).join(path.delimiter);
env.PLAYWRIGHT_MODULE = require.resolve(env.PLAYWRIGHT_MODULE || 'playwright', { paths: [root, path.join(root, 'api')] });
const { chromium } = require(env.PLAYWRIGHT_MODULE);
if (!fs.existsSync(chromium.executablePath())) throw new Error('The local Playwright Chromium browser is missing.');
env.MONGOMS_RUNTIME_DOWNLOAD = 'false';
// The keyboard checkout page ships only on some POS branches. Never
// claim its coverage on a host that only has the pending-order dialog.
const keyboard = fs.existsSync(path.join(root, 'frontend/modern/keyboard-sale.html'));
if (!keyboard && env.POSNIC_TEST_RECOVERY_CHECKOUT === '1')
  throw new Error('Keyboard checkout requested but frontend/modern/keyboard-sale.html is missing.');
env.POSNIC_TEST_RECOVERY_CHECKOUT = keyboard ? '1' : 'journal';
console.log(keyboard
  ? 'Checkout recovery: keyboard sale'
  : 'Checkout recovery: pending-order dialog (keyboard sale page absent)');
env.NODE_ENV = 'test';

function suites(dir, pattern) {
  return fs.readdirSync(dir).filter(name => pattern.test(name)).sort().map(name => path.join(dir, name));
}
const checkoutOnly = process.argv.includes('--checkout-only');
const files = checkoutOnly ? ['api/tests/extension-safe-sale.integration.cjs'] : [
  ...suites('tests', /^extensions?-.*\.test\.c?js$/),
  ...suites('api/tests', /^extensions?-.*\.(integration|node)\.cjs$/),
  'tests/connector-runtime.test.js',
  'tests/startup-recovery-actions.test.js',
];
console.log(checkoutOnly
  ? 'Running checkout recovery only. Full marketplace verification remains pending.'
  : 'Running ' + files.length + ' local extension and recovery suites');
// On a shared test volume keep only one isolated database suite active.
const concurrency = process.argv.includes('--serial') ? 1 : 2;
const stream = run({ files, concurrency, timeout: 180000 });
let completed = 0;
stream.on('test:fail', () => { process.exitCode = 1; });
stream.on('test:pass', ({ skip, todo }) => {
  if (skip || todo) process.exitCode = 1;
  else completed++;
});
stream.on('end', () => {
  if (!completed) process.exitCode = 1;
});
stream.compose(spec).pipe(process.stdout);
