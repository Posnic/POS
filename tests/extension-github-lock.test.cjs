'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { AssetUpdater } = require('../src/asset-updater');
const { createSource } = require('../api/src/services/extension-github');
const { lock } = require('../api/src/services/extension-dependencies');
const { readExtensionArchive } = require('../api/src/services/extension-archive');
const { capabilities } = require('../api/src/services/extension-runtime');
const {
  publicKey,
  privateKey,
  id,
  repository,
  clientId,
  zip,
} = require('./helpers/extension-github-fixture.cjs');

async function fixture(t, version = '1.0.1', posnicVersions) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'github-lock-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bytes = await zip(version, false, false, id, posnicVersions);
  const { packageDigest } = await readExtensionArchive(bytes, { publicKey, capabilities });
  const sha256 = AssetUpdater.hash(bytes);
  const approval = {
    repository: 'example/orders',
    tag: 'v' + version,
    asset: 'orders.zip',
    id,
    version,
    status: 'approved',
    sha256,
    assetId: 12,
  };
  const manifest = lock(approval, packageDigest);
  const file = {
    name: approval.asset,
    digest: 'sha256:' + sha256,
    id: 12,
    state: 'uploaded',
    size: bytes.length,
  };
  const f = {
    manifest,
    bytes,
    file,
    approval,
    root,
    calls: [],
    reviews: [approval],
    release: { draft: false, prerelease: false, tag_name: approval.tag, assets: [file] },
    recent: [],
    history: [],
  };
  let clock = 0;
  const base = 'https://api.github.com/repos/example/orders/releases';
  f.requests = 0;
  const fetcher = async (url, options) => {
    f.requests++;
    if (url.endsWith('/device/code'))
      return Response.json({
        device_code: 'synthetic',
        user_code: 'DEMO-CODE',
        interval: 5,
        expires_in: 900,
      });
    if (url.endsWith('/access_token')) return Response.json({ access_token: 'synthetic' });
    assert.equal(options.headers.Authorization, 'Bearer synthetic');
    if (url === 'https://api.github.com/repos/example/orders')
      return Response.json({private: f.privateRepo, full_name: 'example/orders'});
    assert.ok(url.startsWith(base));
    f.calls.push(url.slice(base.length));
    if (url === base + '/assets/12') {
      f.onDownload?.();
      return new Response(bytes);
    }
    assert.equal(options.redirect, 'manual');
    if (url === base + '?per_page=20') return Response.json(f.recent);
    if (f.extraTag && url === base + '/tags/' + encodeURIComponent(f.extraTag.tag_name))
      return Response.json(f.extraTag);
    assert.equal(url, base + '/tags/' + encodeURIComponent(approval.tag));
    if (f.onLookup) await f.onLookup();
    return f.release ? Response.json(f.release) : new Response(null, { status: 404 });
  };
  const source = createSource({ clientId, fetcher, now: () => clock, reviews: () => f.reviews });
  let ref;
  const run = (action, extra) =>
    source.run(
      'shop',
      { action, ref, ...extra },
      { root, publicKey },
      async () => f.installed || [],
      async () => f.history,
      async () => f.confirmLogin?.()
    );
  f.start = async () => {
    ({ ref } = await run('start', { repository, manifest }));
    clock += 6000;
  };
  f.list = () => run('list');
  f.stage = (assetId = 12) => run('stage', { assetId, sha256 });
  f.confirm = (guard) => source.confirm('shop', ref, guard);
  f.disconnect = () => run('disconnect');
  return f;
}

test('late source pin checks reject revoked and replaced logins without closing a new connection', async t => {
  const f = await fixture(t);
  await f.start();
  await f.list();
  await f.stage();
  await f.confirm(async () => {});
  const denied = { code: 'extension_github_reconnect' };
  await assert.rejects(f.confirm(async () => { throw Error('private detail'); }), denied);
  await assert.rejects(f.list(), denied);
  await f.start();
  await f.list();
  await assert.rejects(f.confirm(async () => {
    await f.disconnect();
    await f.start();
  }), denied);
  await f.list();
  await f.disconnect();
});

test('manager revocation while downloading an approved asset prevents staging and reuse', async t => {
  const f = await fixture(t);
  await f.start();
  await f.list();
  f.onDownload = () => {
    f.confirmLogin = () => { throw Error('synthetic-private-session-detail'); };
  };
  await assert.rejects(f.stage(), {
    code: 'extension_github_reconnect', message: 'Access changed. Sign in and reconnect GitHub.',
  });
  assert.deepEqual(fs.readdirSync(f.root), []);
  const count = f.calls.length;
  f.confirmLogin = undefined;
  await assert.rejects(f.list(), { code: 'extension_github_reconnect' });
  assert.equal(f.calls.length, count);
});

test('a valid private GitHub lock and approval cannot override a signed host requirement', async t => {
  const previous = process.env;
  process.env = { ...previous, POSNIC_DESKTOP_VERSION: '2.0.0' };
  t.after(() => { process.env = previous; });
  const f = await fixture(t, '1.0.1', '^2.0.0');
  f.privateRepo = true;
  await f.start();
  const list = await f.list();
  assert.equal(list.assets[0].status, 'approved');
  process.env.POSNIC_DESKTOP_VERSION = '1.10.0';
  await assert.rejects(f.stage(), /package compatibility/);
  assert.ok(f.calls.includes('/assets/12'));
  assert.deepEqual(fs.readdirSync(f.root), []);
  process.env.POSNIC_DESKTOP_VERSION = '2.1.0';
  await f.stage();
  assert.ok(fs.existsSync(path.join(f.root, id, 'versions', '1.0.1')));
  await f.disconnect();
});

test('invalid dependency sets leave the installed version intact without requesting GitHub access', async t => {
  const f = await fixture(t);
  const { stageExtensionArchive } = require('../api/src/services/extension-installation');
  const { loadVerifiedDirectory } = require('../api/src/services/extension-package-loader');
  const prior = await stageExtensionArchive(await zip('1.0.0'), { root: f.root, publicKey });
  const pointer = path.join(f.root, id, 'current');
  fs.writeFileSync(pointer, prior.version);
  const inventory = fs.readdirSync(f.root, { recursive: true }).sort();
  const original = f.manifest.extensions[id];
  const other = {
    ...original,
    repository: original.repository.toUpperCase() + '/',
    asset: 'stock.zip',
    assetId: 14,
    sha256: 'a'.repeat(64),
    packageDigest: 'b'.repeat(64),
  };
  const sibling = 'example.stock';
  for (const patch of [
    { assetId: original.assetId },
    { asset: original.asset },
    { sha256: original.sha256 },
    { packageDigest: original.packageDigest },
  ]) {
    f.manifest.extensions[sibling] = { ...other, ...patch };
    await assert.rejects(f.start(), /Conflicting release locks/);
  }
  f.manifest.extensions[id] = { ...original, dependencies: [sibling] };
  f.manifest.extensions[sibling] = { ...other, dependencies: [id] };
  await assert.rejects(f.start(), /Nested dependencies are unsupported/);
  f.manifest.extensions[id] = original;
  for (const field of ['assetId', 'tag', 'sha256', 'packageDigest']) {
    f.manifest.extensions[sibling] = { ...other };
    delete f.manifest.extensions[sibling][field];
    await assert.rejects(f.start(), /Check the extension manifest/);
  }
  assert.equal(f.requests, 0);
  assert.deepEqual(fs.readdirSync(f.root, { recursive: true }).sort(), inventory);
  assert.equal(fs.readFileSync(pointer, 'utf8'), prior.version);
  assert.equal(loadVerifiedDirectory(prior.directory, publicKey).packageDigest, prior.packageDigest);
  f.manifest.extensions[sibling] = other;
  await f.start();
  assert.equal(f.requests, 1);
  await f.disconnect();
});

test('private release candidates and pilots need a complete lock and a signed exact approval', async t => {
  for (const version of ['0.1.1-rc.42', '0.4.3-pilot.3']) {
    const f = await fixture(t, version);
    const { parse } = require('../api/src/services/extension-dependencies');
    const review = require('../api/src/services/extension-release-review');
    const pin = f.manifest.extensions[id];
    for (const v of [version, '^' + version, '~' + version]) {
      assert.throws(() => parse({schemaVersion: 1, extensions: {
        [id]: {repository, asset: pin.asset, version: v},
      }}), /manifest/);
    }
    const signed = await require('../scripts/sign-extension-reviews.cjs').signReviews({
      document: {kind: 'posnic-extension-reviews-v1', expiresAt: new Date(60000).toISOString(),
        releases: [f.approval]},
      now: 0, publicKey, privateKey, loadArchive: () => f.bytes,
    });
    f.reviews = review.verifyReview(signed, publicKey, 1);
    assert.equal(f.reviews[0].packageDigest, pin.packageDigest);
    const { pilotLock } = require('../scripts/export-extension-pilot-lock.cjs');
    assert.deepEqual(pilotLock(signed, publicKey, id, pin.sha256, 1), f.manifest);
    assert.throws(() => pilotLock(signed, publicKey, id, pin.sha256, 60001));
    assert.throws(() => pilotLock(signed, publicKey, id, '0'.repeat(64), 1));
    assert.throws(() => pilotLock({...signed, payload: signed.payload + ' '}, publicKey, id, pin.sha256, 1));
    assert.deepEqual(review.releases('example/orders', [f.release], f.reviews), []);
    f.release.prerelease = true;
    assert.deepEqual(review.releases('example/orders', [f.release], f.reviews), []);
    await f.start();
    f.privateRepo = false;
    await assert.rejects(f.list(), /private repository/);
    f.privateRepo = true;
    f.release.draft = true;
    await assert.rejects(f.list(), /no longer available/);
    f.release.draft = false;
    const result = await f.list();
    assert.equal(result.assets[0].version, version);
    f.release.prerelease = false;
    await assert.rejects(f.stage(), /no longer available/);
    f.release.prerelease = true;
    await f.list();
    f.privateRepo = false;
    await assert.rejects(f.stage(), /private repository/);
    assert.equal(f.calls.includes('/assets/12'), false);
    f.privateRepo = true;
    await f.list();
    f.onDownload = () => { f.privateRepo = false; };
    await assert.rejects(f.stage(), /private repository/);
    f.onDownload = undefined;
    assert.deepEqual(fs.readdirSync(f.root), []);
    f.privateRepo = true;
    await f.list();
    const staged = await f.stage();
    assert.deepEqual(staged.lockfile, f.manifest);
    assert.equal(fs.existsSync(path.join(f.root, id, 'current')), false);
    await f.disconnect();
  }
});

test('manifest warnings never stage and a missing match clears prior choices', async (t) => {
  const f = await fixture(t);
  f.manifest.extensions[id] = { repository, version: '^1.0.0', asset: f.file.name };
  const other = {
    draft: false, prerelease: false, tag_name: 'v1.2.0',
    assets: [{ ...f.file, id: 21 }, { ...f.file, name: 'unrelated.zip', id: 22 }],
  };
  f.recent = [other, f.release];
  await f.start();
  const result = await f.list();
  assert.deepEqual(result.warnings, [{ tag: other.tag_name, asset: f.file.name, status: 'unreviewed' }]);
  assert.deepEqual(result.assets.map((a) => a.assetId), [12]);
  await assert.rejects(f.stage(21), /reviewed/);
  f.recent = [other];
  for (const [records, status] of [
    [[], 'unreviewed'],
    [[{ ...f.approval, status: 'blocked' }], 'blocked'],
    [null, 'unknown'],
  ]) {
    f.reviews = records;
    assert.deepEqual(await f.list(), {
      assets: [], unresolved: true, warnings: [{ tag: other.tag_name, asset: f.file.name, status }],
    });
    await assert.rejects(f.stage(), /reviewed/);
  }
  assert.ok(f.calls.every((call) => call === '?per_page=20'));
  await f.disconnect();
});

test('stable listings require explicit publication state and complete asset metadata', async t => {
  const f = await fixture(t);
  const review = require('../api/src/services/extension-release-review');
  const list = release => review.releases('example/orders', [release], f.reviews);
  assert.equal(list(f.release)[0].status, 'approved');
  for (const change of [
    { draft: undefined }, { prerelease: undefined }, { draft: null }, { prerelease: 0 },
    { assets: null }, { assets: [null] }, { assets: [{ ...f.file, size: String(f.file.size) }] },
    { assets: [{ ...f.file, id: 0 }] },
  ]) assert.deepEqual(list({ ...f.release, ...change }), []);
});

test('the final tag lookup blocks a withdrawn or replaced download before staging', async (t) => {
  const f = await fixture(t);
  const good = f.release;
  await f.start();
  await f.list();
  for (const release of [
    { ...good, draft: true },
    { ...good, draft: undefined },
    { ...good, prerelease: undefined },
    { ...good, prerelease: null },
    { ...good, assets: null },
    { ...good, assets: [null] },
    { ...good, prerelease: true },
    { ...good, tag_name: 'other' },
    { ...good, assets: [] },
    { ...good, assets: [f.file, f.file] },
    ...[{ state: 'new' }, { name: 'other.zip' }, { size: 1 }, { digest: null }].map(
      (change) => ({ ...good, assets: [{ ...f.file, ...change }] })
    ),
  ]) {
    f.release = release;
    await assert.rejects(f.stage(), /no longer available|changed/);
    await assert.rejects(f.stage(), /reviewed/);
    f.release = good;
    await f.list();
    assert.deepEqual(fs.readdirSync(f.root), []);
  }
  f.release = null;
  await assert.rejects(f.stage(), { code: 'extension_github_reconnect' });
  await assert.rejects(f.list(), /Connect/);
  assert.deepEqual(fs.readdirSync(f.root), []);
});

test('disconnect or central withdrawal during final verification leaves no files', async (t) => {
  const f = await fixture(t);
  await f.start();
  await f.list();
  f.onLookup = () => { f.reviews = []; };
  await assert.rejects(f.stage(), /Approval changed/);
  f.reviews = [f.approval];
  f.onLookup = undefined;
  await f.list();
  f.onLookup = f.disconnect;
  await assert.rejects(f.stage(), { code: 'extension_github_reconnect' });
  assert.deepEqual(fs.readdirSync(f.root), []);
});

test('an old lock finds the exact published ZIP beyond both browsing limits', async (t) => {
  const f = await fixture(t);
  f.release.assets.unshift(
    ...Array.from({ length: 51 }, (_, i) => ({
      ...f.file,
      name: 'other-' + i + '.zip',
      id: 100 + i,
    }))
  );
  await f.start();
  const { assets } = await f.list();
  assert.equal(assets.length, 1);
  assert.equal(assets[0].status, 'approved');
  assert.deepEqual(f.calls, ['/tags/v1.0.1']);
  assert.deepEqual((await f.stage()).lockfile, f.manifest);
  assert.deepEqual(f.calls, ['/tags/v1.0.1', '/assets/12', '/tags/v1.0.1']);
  assert.equal(fs.existsSync(path.join(f.root, id, 'current')), false);
  await f.disconnect();
});

test('missing, withdrawn, draft, changed and ambiguous tag replies invalidate prior selection', async (t) => {
  const f = await fixture(t);
  const good = f.release;
  f.recent = [good];
  await f.start();
  // GitHub may conceal lost private access behind a missing tag. Discard
  // the connection and the prior selection even when the feed has a copy.
  await f.list();
  f.release = null;
  await assert.rejects(f.list(), { code: 'extension_github_reconnect' });
  await assert.rejects(f.stage(), { code: 'extension_github_reconnect' });
  await f.start();
  for (const release of [
    { ...good, tag_name: 'different' },
    { ...good, draft: true },
    { ...good, draft: undefined },
    { ...good, prerelease: undefined },
    { ...good, prerelease: null },
    { ...good, assets: null },
    { ...good, assets: [null] },
    { ...good, prerelease: true },
    { ...good, assets: [{ ...f.file, id: 13 }] },
    { ...good, assets: [{ ...f.file, digest: 'sha256:' + 'f'.repeat(64) }] },
    { ...good, assets: [f.file, f.file] },
  ]) {
    f.release = good;
    await f.list();
    f.release = release;
    await assert.rejects(f.list());
    await assert.rejects(f.stage(), /reviewed/);
  }
  f.release = good;
  f.onLookup = () => {
    f.reviews = [{ ...f.approval, status: 'blocked' }];
  };
  await assert.rejects(f.list(), /Posnic approval/);
  await assert.rejects(f.stage(), /reviewed/);
  assert.ok(f.calls.every((call) => call === '/tags/v1.0.1'));
  await f.disconnect();
});

test('manifest staging rechecks every local dependency before and after download', async (t) => {
  const f = await fixture(t);
  const stock = {
    ...f.approval,
    id: 'example.stock',
    asset: 'stock.zip',
    assetId: 14,
    sha256: 'a'.repeat(64),
  };
  const digest = 'b'.repeat(64);
  f.reviews.push(stock);
  f.release.assets.push({
    ...f.file,
    id: stock.assetId,
    name: stock.asset,
    digest: 'sha256:' + stock.sha256,
  });
  Object.assign(f.manifest.extensions, lock(stock, digest).extensions);
  await f.start();
  await f.list();
  f.history = [{ extensionId: stock.id, quarantinedDigests: [digest] }];
  await assert.rejects(f.stage(), /rolled back/);
  f.history = [];
  f.calls.length = 0;
  await f.list();
  f.reviews.pop();
  await assert.rejects(f.stage(), /Approval changed/);
  assert.deepEqual(f.calls, ['/tags/v1.0.1']);
  f.reviews.push(stock);
  await f.list();
  f.onLookup = () => f.reviews.pop();
  await assert.rejects(f.stage(), /Approval changed/);
  assert.equal(fs.existsSync(path.join(f.root, id)), false);
  f.onLookup = undefined;
  f.reviews.push(stock);
  await f.list();
  const sibling = f.release.assets.pop();
  await assert.rejects(f.stage(), /release files changed/);
  assert.equal(fs.existsSync(path.join(f.root, id)), false);
  f.release.assets.push(sibling);
  await f.list();
  f.release.assets[1] = { ...sibling, digest: 'sha256:' + 'd'.repeat(64) };
  await assert.rejects(f.stage(), /Release changed/);
  assert.equal(fs.existsSync(path.join(f.root, id)), false);
  f.release.assets[1] = sibling;
  await f.list();
  f.calls.length = 0;
  await f.stage();
  assert.deepEqual(f.calls, ['/assets/12', '/tags/v1.0.1']);
  assert.equal(fs.existsSync(path.join(f.root, id)), true);
  await f.disconnect();
});

test('a repository lock cannot reuse a changed installation or lost execution review', async t => {
  const f = await fixture(t);
  const stock = { ...f.approval, id: 'example.stock', asset: 'stock.zip',
    assetId: 14, sha256: 'a'.repeat(64) };
  const packageDigest = 'b'.repeat(64);
  f.reviews.push(stock);
  f.release.assets.push({ ...f.file, id: stock.assetId, name: stock.asset, digest: 'sha256:' + stock.sha256 });
  Object.assign(f.manifest.extensions, lock(stock, packageDigest).extensions);
  const row = { ...stock, packageDigest, pin: stock };
  f.installed = [row];
  let authorized = true;
  t.mock.method(require('../api/src/services/extension-runtime'), 'get', key => key === stock.id ?
    { packageDigest, assertRelease() { if (!authorized) throw Error('approval unavailable'); } } : null);
  await f.start();
  const list = async () => {
    const result = await f.list();
    assert.ok(result.assets.find(asset => asset.id === stock.id).installedLock);
    f.calls.length = 0;
  };
  f.reviews[1] = { ...stock, packageDigest: 'c'.repeat(64) };
  await assert.rejects(f.list(), /Locked package identity changed/);
  await assert.rejects(f.stage(), /reviewed/);
  assert.equal(f.calls.includes('/assets/12'), false);
  f.reviews[1] = stock;
  await list();
  f.installed = [];
  await assert.rejects(f.stage(), { code: 'extension_github_selection_changed' });
  assert.deepEqual(f.calls, []);
  await assert.rejects(f.stage(), /reviewed/);
  f.installed = [row];
  await list();
  f.onDownload = () => { f.installed = [{ ...row, pin: { ...stock, assetId: 15 } }]; };
  await assert.rejects(f.stage(), { code: 'extension_github_selection_changed' });
  assert.equal(fs.existsSync(path.join(f.root, id)), false);
  f.installed = [row];
  await list();
  f.onDownload = () => { authorized = false; };
  await assert.rejects(f.stage(), { code: 'extension_github_selection_changed' });
  assert.equal(fs.existsSync(path.join(f.root, id)), false);
  authorized = true;
  f.onDownload = undefined;
  await list();
  f.history = [{ extensionId: stock.id, quarantinedDigests: [packageDigest] }];
  await assert.rejects(f.stage(), { code: 'extension_github_selection_changed' });
  assert.deepEqual(f.calls, []);
  f.history = [];
  await list();
  f.reviews.pop();
  await assert.rejects(f.stage(), { code: 'extension_github_selection_changed' });
  assert.deepEqual(f.calls, []);
  f.reviews.push(stock);
  await list();
  let confirmations = 0;
  f.confirmLogin = () => { if (++confirmations === 2) f.installed = []; };
  await assert.rejects(f.stage(), { code: 'extension_github_selection_changed' });
  await assert.rejects(f.stage(), /reviewed/);
  f.confirmLogin = undefined;
  f.installed = [row];
  await list();
  assert.deepEqual((await f.stage()).lockfile.extensions[id], f.manifest.extensions[id]);
  await f.disconnect();
});

test('mixed manifests resolve a shared tag once and use recent releases for ranges only', async (t) => {
  const f = await fixture(t);
  const second = {
    ...f.approval,
    id: 'example.stock',
    asset: 'stock.zip',
    assetId: 14,
    sha256: 'a'.repeat(64),
  };
  const ranged = {
    ...second,
    id: 'example.sales',
    asset: 'sales.zip',
    assetId: 15,
    tag: 'v2.1.0',
    version: '2.1.0',
    sha256: 'c'.repeat(64),
  };
  f.reviews.push(second, ranged);
  f.release.assets.push({
    ...f.file,
    id: 14,
    name: second.asset,
    digest: 'sha256:' + second.sha256,
  });
  f.recent = [
    {
      draft: false, prerelease: false, tag_name: ranged.tag,
      assets: [{ ...f.file, id: 15, name: ranged.asset, digest: 'sha256:' + ranged.sha256 }],
    },
  ];
  Object.assign(f.manifest.extensions, lock(second, 'b'.repeat(64)).extensions, {
    [ranged.id]: { repository, version: '^2.0.0', asset: ranged.asset },
    'example.elsewhere': {
      repository: 'https://github.com/example/elsewhere',
      version: '1.0.0',
      asset: 'elsewhere.zip',
    },
  });
  await f.start();
  const { assets } = await f.list();
  assert.deepEqual(
    assets.map((a) => a.assetId),
    [12, 14, 15]
  );
  assert.deepEqual(f.calls, ['/tags/v1.0.1', '?per_page=20']);
  f.extraTag = { ...f.recent[0], draft: true };
  await assert.rejects(f.stage(), /no longer available/);
  assert.equal(fs.existsSync(path.join(f.root, id)), false);
  f.extraTag.draft = false;
  await assert.rejects(f.stage(), /reviewed/);
  await f.list();
  f.calls.length = 0;
  await f.stage();
  assert.deepEqual(f.calls, ['/assets/12', '/tags/v2.1.0', '/tags/v1.0.1']);
  f.recent = [];
  await assert.rejects(f.list(), /No unique approved match/);
  await assert.rejects(f.stage(), /reviewed/);
  await f.disconnect();
});

test('namespaced release tags survive approval, exact lock replay and the final download check', async (t) => {
  const f = await fixture(t);
  const tag = 'releases/pos+v1.0.1';
  f.approval.tag = f.release.tag_name = f.manifest.extensions[id].tag = tag;
  const envelope = await require('../scripts/sign-extension-reviews.cjs').signReviews({
    document: {
      kind: 'posnic-extension-reviews-v1',
      expiresAt: new Date(60000).toISOString(),
      releases: [f.approval],
    },
    now: 0,
    publicKey,
    privateKey,
    loadArchive: () => f.bytes,
  });
  f.reviews = require('../api/src/services/extension-release-review').verifyReview(envelope, publicKey, 1);
  await f.start();
  const result = await f.list();
  assert.equal(result.assets[0].status, 'approved');
  assert.equal(result.assets[0].tag, tag);
  const staged = await f.stage();
  assert.deepEqual(staged.lockfile, f.manifest);
  const lookup = '/tags/releases%2Fpos%2Bv1.0.1';
  assert.deepEqual(f.calls, [lookup, '/assets/12', lookup]);
  assert.equal(fs.existsSync(path.join(f.root, id, 'current')), false);
  await f.disconnect();
});

test('invalid tag path segments are refused before authorization and disconnect stops lookup', async (t) => {
  const f = await fixture(t);
  for (const tag of ['.', '..', '/v1', 'v1/', 'a/../b', 'a/./b', 'a//b', 'a%2Fb', 'a?b', 'a#b']) {
    f.manifest.extensions[id].tag = tag;
    await assert.rejects(f.start());
  }
  f.manifest.extensions[id].tag = f.approval.tag;
  await f.start();
  f.onLookup = f.disconnect;
  await assert.rejects(f.list(), /expired/);
  await assert.rejects(f.stage(), /Connect/);
  assert.deepEqual(f.calls, ['/tags/v1.0.1']);
});

test('lock replay still requires the verified package identity and branch recovery history', async (t) => {
  const f = await fixture(t);
  f.history = [{ extensionId: id, quarantinedDigests: [f.manifest.extensions[id].packageDigest] }];
  await f.start();
  await f.list();
  await assert.rejects(f.stage(), /rolled back|reviewed/);
  f.history = [];
  f.manifest.extensions[id].packageDigest = 'e'.repeat(64);
  await f.start();
  await f.list();
  await assert.rejects(f.stage(), /Locked package identity changed/);
  assert.equal(fs.existsSync(path.join(f.root, id)), false);
  await f.disconnect();
});
