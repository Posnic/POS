'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parse, resolve, lock } = require('../api/src/services/extension-dependencies');
const repository = 'example/orders',
  id = 'example.orders',
  asset = 'orders.zip';
const spec = {
  schemaVersion: 1,
  extensions: {
    [id]: { repository: 'https://github.com/' + repository, version: '^1.0.0', asset },
  },
};
const build = (version, n) => ({
  status: 'approved',
  repository,
  id,
  version,
  asset,
  assetId: n,
  tag: 'v' + version,
  sha256: String(n).repeat(64),
});
const older = build('1.0.0', 1),
  newer = build('1.4.2', 2);
test('resolve a reviewed compatible release and retain a prior explicit lock', () => {
  const releases = [
    build('2.1.0', 3),
    older,
    newer,
    { ...build('1.7.0', 4), status: 'unreviewed' },
  ];
  assert.equal(resolve(spec, repository, releases)[0].version, '1.4.2');
  const locked = lock(older, 'b'.repeat(64));
  const selected = resolve(locked, repository, releases)[0];
  assert.equal(selected.version, older.version);
  assert.equal(selected.lockedDigest, 'b'.repeat(64));
  assert.throws(() => resolve(locked, repository, [newer]));
  assert.throws(() => resolve(locked, repository, [{ ...older, assetId: 9 }]));
  assert.throws(() => resolve(locked, repository, [{ ...older, sha256: newer.sha256 }]));
  assert.throws(() => resolve(spec, repository, [older, older]));
});
test('dependency files cannot introduce credentials, install hooks or floating latest', () => {
  for (const patch of [
    { token: 'sample' },
    { postInstall: 'example' },
    { version: 'latest' },
    { repository: 'https://example:example@github.com/example/orders' },
  ]) {
    assert.throws(() =>
      parse({ schemaVersion: 1, extensions: { [id]: { ...spec.extensions[id], ...patch } } })
    );
  }
});
