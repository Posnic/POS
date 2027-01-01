'use strict';
// Run separately from the fast suite. Each interruption ends a disposable Node
// process without running JS cleanup. No installed application or shop is used.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { id, publicKey, zip } = require('./helpers/extension-github-fixture.cjs');
const { stageExtensionArchive } = require('../api/src/services/extension-installation');
const { activateStagedVersion, pointer } = require('../api/src/services/extension-activation');
const review = require('../api/src/services/extension-release-review');

function fixtureDb() {
  return { collection(name) {
    require('node:assert/strict').ok(['extension_namespaces', 'extension_installations', 'extension_payments'].includes(name));
    return { find: () => ({ toArray: async () => [] }) };
  } };
}

async function interrupt() {
  const fs = require('node:fs');
  const path = require('node:path');
  const { root, id, version, releases, pem, point } = JSON.parse(fs.readFileSync(0, 'utf8'));
  const { activateStagedVersion } = require('./api/src/services/extension-activation');
  require('./api/src/services/extension-release-review').approvals = () => releases;
  const rename = fs.renameSync;
  function stop() {
    fs.writeSync(1, 'stopped:' + point);
    process.kill(process.pid, 'SIGKILL');
  }
  fs.renameSync = (from, to) => {
    const file = path.relative(path.join(root, id), to);
    if (point === 'before:' + file) stop();
    const result = rename(from, to);
    if (point === 'after:' + file) stop();
    return result;
  };
  await activateStagedVersion({ root, id, publicKey: require('node:crypto').createPublicKey(pem),
    db: fixtureDb(), version, enableScopes: [] });
}

test('100 abrupt activation exits leave no stranded files or mixed versions', t => run(t));

async function run(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'switch-exit-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const directory = path.join(root, id);
  const releases = [];
  t.mock.method(review, 'approvals', () => releases);
  for (const version of ['1.0.0', '1.0.1']) {
    const staged = await stageExtensionArchive(await zip(version), { root, publicKey });
    releases.push({ id, version, sha256: staged.sha256, packageDigest: staged.packageDigest,
      execution: 'trusted-node-v1', status: 'approved' });
  }
  const activate = version => activateStagedVersion({ root, id, publicKey, db: fixtureDb(), version, enableScopes: [] });
  await activate(releases[0].version);
  const unrelated = path.join(directory, 'current.backup.tmp');
  fs.writeFileSync(unrelated, 'keep');
  const journal = 'activation.pending.json';
  const points = ['before:' + journal, 'after:' + journal, 'after:previous', 'before:current', 'after:current'];
  const pem = publicKey.export({ type: 'spki', format: 'pem' });
  const snapshot = () => fs.readdirSync(root, { recursive: true }).sort().map(name =>
    [name, fs.statSync(path.join(root, name)).isFile() ? fs.statSync(path.join(root, name)).size : null]);
  let baseline;
  for (let i = 0; i < 100; i++) {
    const from = releases[i % 2], to = releases[(i + 1) % 2];
    const point = points[i % points.length];
    const child = spawnSync(process.execPath, ['-e', fixtureDb.toString() + '\n(' + interrupt.toString() + ')()'], {
      cwd: path.join(__dirname, '..'), windowsHide: true, encoding: 'utf8', timeout: 15000,
      input: JSON.stringify({ root, id, version: to.version, releases, pem, point }),
    });
    assert.ifError(child.error);
    assert.equal(child.stdout, 'stopped:' + point, child.stderr);
    assert.notEqual(child.status, 0);
    assert.equal(pointer(directory, 'current'), point === 'after:current' ? to.version : from.version);
    assert.equal(fs.existsSync(path.join(directory, journal)), point !== 'before:' + journal);
    const result = await activate(to.version);
    assert.equal(result.packageDigest, to.packageDigest);
    assert.equal(pointer(directory, 'current'), to.version);
    assert.equal(pointer(directory, 'previous'), from.version);
    assert.equal(fs.existsSync(path.join(directory, journal)), false);
    const files = snapshot();
    assert.equal(fs.readFileSync(unrelated, 'utf8'), 'keep');
    assert.deepEqual(files.filter(([name]) => name.endsWith('.tmp')).map(([name]) => name),
      [path.relative(root, unrelated)]);
    baseline ??= files;
    assert.deepEqual(files, baseline);
  }
  t.diagnostic('20 abrupt exits at each of five rename boundaries. Recovered file inventory and sizes stayed constant.');
}
