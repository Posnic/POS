const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createMaintenanceAccess } = require('../src/maintenance-access');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'posnic-maint-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const calls = [];
  let now = 1000;
  const open = () => createMaintenanceAccess(dir, action => calls.push(action), () => now);
  const acl = open();
  const issue = () => acl.manage('shop', 'issue', { email: 'tech@example.test' }).credential;
  return { acl, issue, open, dir, calls, advance: ms => { now += ms; } };
}

test('maintenance allows only the technical operations, including after reopening the profile', t => {
  const { acl, issue, open, dir, calls } = fixture(t);
  assert.deepEqual(acl.manage('shop', 'status').enabled, false);
  const key = issue();
  const restored = open();
  for (const action of ['diagnostics', 'backup', 'backup-schedule', 'check-update', 'download-update']) {
    restored.run(key, action, {});
  }
  for (const action of ['sales', 'expenses', 'report', 'backup-download', 'backup-restore', 'logs', 'elevate', 'issue', 'install-update']) {
    assert.throws(() => restored.run(key, action, {}), { status: 403 });
  }
  assert.equal(calls.length, 5);
  assert.equal(fs.readFileSync(path.join(dir, 'maintenance-access.json'), 'utf8').includes(key), false);
});

test('owner elevation is scoped, bounded, expires at the deadline, and can end early', t => {
  const { acl, issue, advance } = fixture(t);
  const key = issue();
  assert.throws(() => acl.manage('different shop', 'elevate', { minutes: 10 }), { status: 403 });
  for (const minutes of [-1, 61, 0.5, '5']) {
    assert.throws(() => acl.manage('shop', 'elevate', { minutes }), { status: 400 });
  }
  acl.manage('shop', 'elevate', { minutes: 5 });
  acl.run(key, 'install-update', {});
  assert.throws(() => acl.run(key, 'report', {}), { status: 403 });
  advance(300000);
  assert.throws(() => acl.run(key, 'install-update', {}), { status: 403 });
  acl.manage('shop', 'elevate', { minutes: 1 });
  acl.manage('shop', 'elevate', { minutes: 0 });
  assert.throws(() => acl.run(key, 'install-update', {}), { status: 403 });
});

test('rotation and revocation invalidate existing credentials on the next operation', t => {
  const { acl, issue, open } = fixture(t);
  const original = issue();
  acl.manage('shop', 'elevate', { minutes: 45 });
  const replacement = issue();
  assert.throws(() => acl.run(original, 'diagnostics', {}), { status: 401 });
  assert.throws(() => acl.run(replacement, 'install-update', {}), { status: 403 });
  acl.manage('shop', 'revoke');
  assert.throws(() => open().run(replacement, 'backup', {}), { status: 401 });
});
