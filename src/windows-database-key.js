'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const FILE = '.database-key.windows.json';

function invoke(request) {
  // Absolute system binary; no shell, profiles, interpolated commands or secrets
  // in argv. The helper is shipped outside asar beside credentials-store.
  const executable = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const helper = fs.readFileSync(path.join(__dirname, 'windows-database-key.ps1'), 'utf8');
  const result = spawnSync(executable, ['-NoProfile', '-NonInteractive', '-Command', helper], {
    input: JSON.stringify(request), encoding: 'utf8', windowsHide: true, timeout: 15000, maxBuffer: 16384,
    env: { ...process.env, PSModulePath: path.join(path.dirname(executable), 'Modules') },
  });
  if (result.error || result.status !== 0) throw new Error('Windows database-key protection is unavailable.');
  return JSON.parse(result.stdout);
}
function read(base) {
  const file = path.join(base, FILE);
  if (!fs.existsSync(file)) return null;
  const key = invoke({ action: 'read', file }).key;
  if (!/^[a-f0-9]{64}$/.test(key)) throw new Error('Invalid Windows database key.');
  return key;
}
function create(base, key) {
  fs.mkdirSync(base, { recursive: true });
  invoke({ action: 'create', file: path.join(base, FILE), key });
}
module.exports = { read, create, FILE };
