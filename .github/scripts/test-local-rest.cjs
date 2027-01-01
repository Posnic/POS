'use strict';

// Use a real per-run mongod for branch checks, including PRs without repository secrets.
// No fallback to a shared database if local startup or the preflight fails.
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { resolve } = require('node:path');
const { createRequire } = require('node:module');
const api = resolve(__dirname, '../../api');
const loadApi = createRequire(resolve(api, 'package.json'));
const { MongoMemoryServer } = loadApi('mongodb-memory-server');

// Let the parent keep draining mongod output while the route sweep runs.
async function run(args, options) {
  const child = spawn(process.execPath, args, options);
  const [code, signal] = await once(child, 'close');
  if (code !== 0) throw new Error(args[0] + ' exited with ' + (signal || code));
}

async function main() {
  const server = await MongoMemoryServer.create({ instance: { ip: '127.0.0.1' } });
  try {
    const uri = server.getUri();
    if (!/^mongodb:\/\/127\.0\.0\.1:\d+\/$/.test(uri)) throw new Error('Expected loopback MongoDB');
    const options = {
      cwd: api,
      env: { ...process.env, CI_MONGODB_URI: uri, LOCAL_MONGODB_URI: uri, MONGODB_URI: uri },
      stdio: 'inherit',
      windowsHide: true,
    };
    await run(['scripts/check-ci-database.js'], options);
    await run([
      '--experimental-vm-modules',
      loadApi.resolve('jest/bin/jest'),
      'tests/api',
      '--ci',
      '--forceExit',
      '--runInBand',
    ], options);
  } finally {
    await server.stop();
  }
}

main().catch((error) => {
  console.error('Local REST database checks failed:', error.message);
  process.exitCode = 1;
});
