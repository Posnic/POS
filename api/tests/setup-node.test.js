'use strict';

const { execFileSync } = require('node:child_process');
const path = require('node:path');

// Run each node:test suite in its own process. Jest owns the required CI
// result, while node:test owns its hooks, nested tests and MongoDB cleanup.
test.each([
  'service-shutdown.integration.cjs',
  'setup-status.integration.cjs',
  'setup-server.integration.cjs',
  'source-first-shop.integration.cjs',
])(
  'self-hosted setup contract: %s',
  (file) => {
    execFileSync(process.execPath, ['--test', path.join(__dirname, file)], {
      cwd: path.join(__dirname, '..', '..'),
      windowsHide: true,
      stdio: 'inherit',
    });
  },
  180000
);
