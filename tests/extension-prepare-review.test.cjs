'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { prepare } = require('../scripts/prepare-extension-review.cjs');
const { readExtensionArchive } = require('../api/src/services/extension-archive');
const { AssetUpdater } = require('../src/asset-updater');
const fixture = path.resolve(__dirname, '../examples/extensions/accounting-fixture');
const names = ['extension.json', 'worker.cjs', 'state.json', 'index.html', 'review.css', 'review.js'];

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prepare-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  for (const name of names) fs.copyFileSync(path.join(fixture, name), path.join(dir, name));
  fs.writeFileSync(path.join(dir, '.env'), 'SYNTHETIC_UNLISTED');
  fs.writeFileSync(path.join(dir, 'worker.cjs'), 'throw Error("Never execute")');
  return { dir, out: path.join(dir, 'sample.review.zip') };
}

test('review archive is repeatable, excludes unrelated files and cannot install', async t => {
  const { dir, out } = setup(t);
  const report = await prepare(dir, out, names);
  assert.equal(report.status, 'unsigned-review-only');
  assert.deepEqual(report.files.map(file => file.path), names);
  const bytes = fs.readFileSync(out);
  assert.equal(report.sha256, AssetUpdater.hash(bytes));
  assert.equal(bytes.includes('SYNTHETIC_UNLISTED'), false);
  await assert.rejects(readExtensionArchive(bytes, { publicKey: 'test' }), { code: 'extension_unsigned' });
  const other = await prepare(dir, path.join(dir, 'other.review.zip'), names.slice().reverse());
  assert.deepEqual(report, other);
  await assert.rejects(prepare(dir, out, names), { code: 'EEXIST' });
  assert.deepEqual(fs.readFileSync(out), bytes);
});

test('refuses incomplete, extra or duplicate consent and linked state', async t => {
  const { dir, out } = setup(t);
  for (const list of [names.slice(1), names.slice(0, -1), names.concat('.env'), names.concat(names[0])])
    await assert.rejects(prepare(dir, out, list), /explicitly|unreferenced/);
  fs.linkSync(path.join(dir, 'state.json'), path.join(dir, 'second.json'));
  await assert.rejects(prepare(dir, out, names), /unlinked/);
  assert.equal(fs.existsSync(out), false);
});

test('unsupported inputs stop before writing any package', async t => {
  const { dir, out } = setup(t);
  const filename = path.join(dir, names[0]);
  const original = JSON.parse(fs.readFileSync(filename));
  for (const changes of [{ postInstall: true }, { entrypoint: '../worker.cjs' }, { version: 'latest' },
    { requiredCapabilities: ['unknown'] }, { initialState: 'manifest.json' }]) {
    fs.writeFileSync(filename, JSON.stringify({ ...original, ...changes }));
    await assert.rejects(prepare(dir, out, names));
    assert.equal(fs.existsSync(out), false);
  }
});
