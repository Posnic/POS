'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { AssetUpdater } = require('../src/asset-updater');
const { createSource } = require('../api/src/services/extension-github');
const review = require('../api/src/services/extension-release-review');
const {
  privateKey,
  publicKey,
  id,
  version,
  repository,
  clientId,
  zip,
} = require('./helpers/extension-github-fixture.cjs');
test('empty shops see only opt-in listings and a reviewed ZIP stages without automatic activation', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'marketplace-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bytes = await zip();
  const queue = require('../api/src/services/extension-install-queue');
  const feed = require('../src/extension-update-feed');
  const market = require('../api/src/services/extension-marketplace');
  t.mock.method(queue, 'configuration', () => ({ root, publicKey }));
  t.mock.method(feed, 'configuration', () => ({
    publicKey,
    url: 'https://example.test/catalogue',
  }));
  const item = {
    id,
    version,
    sha256: AssetUpdater.hash(bytes),
    posnicVersions: '*',
    url: 'https://example.test/orders.zip',
    displayName: 'Example Orders',
  };
  let onTransfer;
  t.mock.method(global, 'fetch', async (url) => {
    if (url === item.url) {
      onTransfer?.();
      return new Response(bytes);
    }
    const payload = JSON.stringify({
      schemaVersion: 1,
      extensions: [item],
      appReleases: [],
      expiresAt: new Date(Date.now() + 60000),
    });
    return Response.json({
      payload,
      signature: crypto.sign(null, Buffer.from(payload), privateKey).toString('base64'),
    });
  });
  assert.deepEqual(await market.browse(new Set()), []);
  item.marketplace = true;
  let [listing] = await market.browse(new Set());
  assert.equal(listing.installed, false);
  assert.equal(listing.url, undefined);
  assert.equal(listing.source, 'Publisher host');
  item.featured = true;
  item.review = 'approved';
  const decisions = [];
  t.mock.method(
    require('../api/src/services/extension-release-review'),
    'approvals',
    () => decisions
  );
  const browse = async () => (await market.browse(new Set()))[0];
  assert.equal((await browse()).review, 'unreviewed');
  decisions.push({ id, version: '2.0.0', sha256: item.sha256, status: 'approved' });
  assert.equal((await browse()).featured, false);
  decisions[0].version = version;
  assert.equal((await browse()).featured, true);
  decisions.push({ sha256: item.sha256, status: 'blocked' });
  assert.equal((await browse()).review, 'blocked');
  assert.equal((await browse()).featured, false);
  decisions.length = 0;
  await assert.rejects(market.acquire(listing, true), { code: 'extension_review_changed' });
  listing = await browse();
  await assert.rejects(market.acquire(listing, true), /distribution/);
  await assert.rejects(market.acquire({ ...listing, version: '2.0.0' }), /Listing changed/);
  item.allowDownload = true;
  decisions.push({ id, version, sha256: item.sha256, status: 'approved' });
  const approvedListing = await browse();
  onTransfer = () => {
    decisions.length = 0;
  };
  await assert.rejects(market.acquire(approvedListing, true), { code: 'extension_review_changed' });
  onTransfer = undefined;
  assert.deepEqual(Buffer.from((await market.acquire(listing, true)).zip, 'base64'), bytes);
  assert.deepEqual(fs.readdirSync(root), []);
  const result = await market.acquire(listing);
  assert.equal(result.id, id);
  const affected = { extensionId: id, quarantinedDigests: [result.packageDigest] };
  const [held] = await market.browse(new Set(), [affected]);
  assert.equal(held.quarantined, true);
  assert.equal((await browse()).quarantined, undefined);
  await assert.rejects(market.acquire(listing, false, affected), /rolled back/);
  await assert.rejects(market.verifyDelivery(listing, affected), /rolled back/);
  assert.deepEqual(Buffer.from((await market.acquire(held, true, affected)).zip, 'base64'), bytes);
  await market.verifyDelivery(listing, { extensionId: id, quarantinedDigests: ['f'.repeat(64)] });
  assert.deepEqual(result.archiveReview, { sha256: item.sha256, status: 'unreviewed' });
  assert.throws(
    () => review.checkReceipt(root, result, { ...result.archiveReview, sha256: '0'.repeat(64) }),
    { code: 'extension_review_changed' }
  );
  assert.throws(
    () => review.checkReceipt(root, result, { ...result.archiveReview, status: 'approved' }),
    { code: 'extension_review_changed' }
  );
  assert.throws(() => review.checkReceipt(root, result, result.archiveReview),
    { code: 'extension_review_required' });
  decisions.push({ id, version, sha256: item.sha256, status: 'approved' });
  const receipt = { ...result.archiveReview, status: 'approved' };
  decisions[0].packageDigest = 'b'.repeat(64);
  assert.throws(() => review.checkReceipt(root, result, receipt),
    { code: 'extension_review_changed' });
  decisions[0].packageDigest = result.packageDigest;
  assert.deepEqual(review.checkReceipt(root, result, receipt), receipt);
  decisions.length = 0;
  assert.throws(() => review.checkReceipt(root, result, receipt),
    { code: 'extension_review_changed' });
  assert.equal(result.accessReview.permissions[0].id, 'orders.read');
  assert.equal(queue.read(root), null);
});
test('repository access links require an enabled GitHub App and a plain host-configured slug', () => {
  const appSlug = 'posnic-example';
  assert.equal(createSource({ clientId, appSlug }).appSlug, appSlug);
  assert.equal(createSource({ clientId: '', appSlug }).appSlug, undefined);
  for (const value of ['', null, ['example'], '../other', 'app?owner=shop', 'https://example.org', 'x'.repeat(101)])
    assert.equal(createSource({ clientId, appSlug: value }).appSlug, undefined);
});
test('configured GitHub Apps bind private release checks to selected read-only installations', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'github-selected-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bytes = await zip();
  const sha256 = AssetUpdater.hash(bytes);
  const entry = { repository: 'example/orders', tag: 'v1.0.1', asset: 'orders.zip',
    assetId: 12, id, version, status: 'approved', sha256 };
  const release = { draft: false, prerelease: false, tag_name: entry.tag, assets: [{ name: entry.asset, digest: 'sha256:' + sha256,
    id: 12, state: 'uploaded', size: bytes.length }] };
  const selected = { account: { id: 17 }, id: 10, app_slug: 'posnic-example', suspended_at: null,
    repository_selection: 'selected', permissions: { contents: 'read', metadata: 'read' } };
  let clock = 0, downloads = 0, feeds = 0, installation, changeDuringDownload = false;
  let repo = { full_name: 'Example/Orders', id: 25, owner: { id: 17 }, private: true };
  let membership, removeDuringDownload = false, moved, moveDuringDownload;
  const unrelated = { ...repo, id: 60, full_name: 'Example/other-private-account' };
  const fetcher = async (url, opts) => {
    if (url.endsWith('/device/code'))
      return Response.json({ device_code: 'synthetic', user_code: 'DEMO-CODE', expires_in: 900 });
    if (url.endsWith('/access_token')) return Response.json({ access_token: 'fixture-only' });
    assert.equal(opts.headers.Authorization, 'Bearer fixture-only');
    if (url.endsWith('/repos/example/orders')) {
      if (moved) {
        if (opts.redirect === 'error') throw new TypeError('redirect refused');
        assert.equal(opts.redirect, 'manual');
        return Response.redirect('https://api.github.com/repos/example/new-private-name', moved);
      }
      return Response.json(repo);
    }
    if (url.endsWith('/user/installations?per_page=100&page=1'))
      return Response.json({ total_count: 101, installations: Array.from({ length: 100 },
        () => ({ account: { id: 99, login: 'other-private-account' } })) });
    if (url.endsWith('/user/installations?per_page=100&page=2'))
      return Response.json({ total_count: 101, installations: [installation] });
    if (url.endsWith('/user/installations/10/repositories?per_page=100&page=1'))
      return Response.json({ total_count: 101, repositories: Array.from({ length: 100 },
        (_, n) => ({ ...unrelated, id: 1000 + n })) });
    if (url.endsWith('/user/installations/10/repositories?per_page=100&page=2'))
      return Response.json({ total_count: 101, repositories: [membership ?? repo] });
    if (url.endsWith('/releases?per_page=20')) {
      feeds++;
      return Response.json([release]);
    }
    if (url.endsWith('/releases/assets/12')) {
      downloads++;
      if (changeDuringDownload) installation = { ...selected, repository_selection: 'all' };
      if (removeDuringDownload) membership = unrelated;
      if (moveDuringDownload) moved = moveDuringDownload;
      return new Response(bytes);
    }
    assert.ok(url.endsWith('/releases/tags/' + entry.tag));
    return Response.json(release);
  };
  const service = createSource({ clientId, appSlug: selected.app_slug, fetcher,
    now: () => clock, reviews: () => [entry] });
  async function connect() {
    const { ref } = await service.run('shop', { action: 'start', repository });
    clock += 6000;
    return {
      list: () => service.run('shop', { action: 'list', ref }),
      stage: () => service.run('shop', { action: 'stage', ref, assetId: 12, sha256 }, { root, publicKey }),
    };
  }
  const denied = { code: 'extension_github_reconnect' };
  for (const change of [
    { app_slug: 'wrong-app' }, { account: { id: 99 } }, { suspended_at: '2026-01-01' },
    { repository_selection: 'all' }, { permissions: { contents: 'write', metadata: 'read' } },
    { permissions: { ...selected.permissions, issues: 'read' } }, { permissions: {} },
  ]) {
    installation = { ...selected, ...change };
    const session = await connect();
    await assert.rejects(session.list(), denied);
    await assert.rejects(session.list(), /Connect to GitHub again/);
  }
  assert.equal(feeds, 0);
  installation = selected;
  for (membership of [unrelated, { ...repo, id: 77 }, { ...repo, full_name: 'example/renamed' },
    { ...repo, owner: { id: 99 } }, { ...repo, private: false }]) {
    const session = await connect();
    await assert.rejects(session.list(), denied);
    await assert.rejects(session.list(), /Connect to GitHub again/);
  }
  assert.equal(feeds, 0);
  membership = undefined;
  for (const replace of [() => { installation = { ...selected, id: 15 }; },
    () => { repo.id++; }, () => { repo.private = false; }]) {
    const session = await connect();
    const result = await session.list();
    assert.equal(result.assets[0].status, 'approved');
    assert.doesNotMatch(JSON.stringify(result), /other-private-account|fixture-only/);
    replace();
    await assert.rejects(session.stage(), denied);
    installation = selected;
  }
  assert.equal(downloads, 0);
  repo.private = true;
  const removed = await connect();
  await removed.list();
  removeDuringDownload = true;
  await assert.rejects(removed.stage(), denied);
  assert.equal(downloads, 1);
  assert.deepEqual(fs.readdirSync(root), []);
  removeDuringDownload = false;
  membership = undefined;
  const interrupted = await connect();
  await interrupted.list();
  changeDuringDownload = true;
  await assert.rejects(interrupted.stage(), denied);
  assert.equal(downloads, 2);
  assert.deepEqual(fs.readdirSync(root), []);
  changeDuringDownload = false;
  installation = selected;
  for (moveDuringDownload of [301, 308]) {
    const renamed = await connect();
    await renamed.list();
    await assert.rejects(renamed.stage(), error =>
      error.code === denied.code && !error.message.includes('new-private-name'));
    moved = undefined;
    await assert.rejects(renamed.list(), /Connect to GitHub again/);
    assert.deepEqual(fs.readdirSync(root), []);
  }
  moveDuringDownload = undefined;
  repo.private = false;
  const publicSession = await connect();
  assert.equal((await publicSession.list()).assets[0].status, 'approved');
  await service.run('shop', { action: 'start', repository }).then(({ ref }) =>
    service.run('shop', { action: 'disconnect', ref }));
});
test('strict repository URL and independent signed approval expiry', () => {
  assert.equal(review.repository(repository), 'example/orders');
  for (const bad of [
    'https://key@github.com/example/orders',
    repository + '?key=abc',
    repository + '/main',
    repository + '.git',
    'https://example.com/example/orders',
  ])
    assert.throws(() => review.repository(bad));
  const payload = JSON.stringify({
    kind: 'posnic-extension-reviews-v1',
    expiresAt: new Date(10000),
    releases: [],
  });
  const envelope = {
    payload,
    signature: crypto.sign(null, Buffer.from(payload), privateKey).toString('base64'),
  };
  assert.deepEqual(review.verifyReview(envelope, publicKey, 1), []);
  assert.throws(() => review.verifyReview(envelope, publicKey, 10000));
  assert.throws(() => review.verifyReview({ ...envelope, payload: payload + ' ' }, publicKey, 1));
});
test('private release checks distinguish lost access, temporary limits and expired authorization', async () => {
  let clock = 0;
  let status = 200;
  let limited = false;
  let calls = 0;
  const source = createSource({
    clientId,
    now: () => clock,
    reviews: () => [],
    fetcher: async (url) => {
      if (url.endsWith('/device/code'))
        return Response.json({ device_code: 'synthetic', user_code: 'DEMO-CODE', expires_in: 60 });
      if (url.endsWith('/access_token')) return Response.json({ access_token: 'fixture' });
      calls++;
      return Response.json([], {
        status,
        headers: limited ? { 'x-ratelimit-remaining': '0' } : {},
      });
    },
  });
  const start = async () => {
    const { ref } = await source.run('shop', { action: 'start', repository });
    clock += 6000;
    return () => source.run('shop', { action: 'list', ref });
  };
  const lost = { code: 'extension_github_reconnect' };
  for (status of [401, 403, 404]) {
    const list = await start();
    await assert.rejects(list(), lost);
    const before = calls;
    await assert.rejects(list(), lost);
    assert.equal(calls, before);
  }
  status = 403;
  limited = true;
  const list = await start();
  await assert.rejects(list(), /limiting requests/);
  status = 200;
  limited = false;
  const beforeRetry = calls;
  await assert.rejects(list(), /Wait 60 seconds/);
  assert.equal(calls, beforeRetry);
  clock += 60000;
  await assert.rejects(list(), lost);
  const resumed = await start();
  assert.deepEqual(await resumed(), { assets: [], emptyReason: 'unpublished' });
  clock += 60000;
  await assert.rejects(resumed(), lost);
});
test('GitHub rate limits delay browsing and staging only on the affected connection', async () => {
  let clock = 0;
  let calls = 0;
  let limit;
  const source = createSource({
    clientId,
    now: () => clock,
    reviews: () => [],
    fetcher: async (url) => {
      if (url.endsWith('/device/code'))
        return Response.json({ device_code: 'synthetic', user_code: 'DEMO-CODE', expires_in: 900 });
      if (url.endsWith('/access_token')) return Response.json({ access_token: 'fixture' });
      calls++;
      return limit ? new Response(null, limit) : Response.json([]);
    },
  });
  const connect = async (key) => {
    const { ref } = await source.run(key, { action: 'start', repository });
    return (action = 'list') => source.run(key, { action, ref });
  };
  const first = await connect('first');
  const second = await connect('second');
  clock = 5000;
  limit = { status: 403, headers: {
    'retry-after': '6', 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '17',
  }};
  await assert.rejects(first(), /Wait 12 seconds/);
  limit = null;
  clock = 16001;
  await assert.rejects(first(), /Wait 1 second/);
  await assert.rejects(first('stage'), /limiting requests/);
  assert.equal(calls, 1);
  assert.deepEqual(await second(), { assets: [], emptyReason: 'unpublished' });
  clock = 17000;
  assert.deepEqual(await first(), { assets: [], emptyReason: 'unpublished' });
  assert.equal(calls, 3);
  limit = { status: 429, headers: { 'retry-after': new Date(26000).toUTCString() } };
  await assert.rejects(first(), /Wait 9 seconds/);
  assert.deepEqual(await first('disconnect'), { disconnected: true });
  await assert.rejects(first(), { code: 'extension_github_reconnect' });
  assert.equal(calls, 4);
  await second('disconnect');
});

test('release lookup failures after authorization hide provider details and respect session scope', async () => {
  let clock = 0;
  let polls = 0;
  const source = createSource({
    clientId,
    now: () => clock,
    reviews: () => [],
    fetcher: async (url) => {
      if (url.endsWith('/device/code'))
        return Response.json({ device_code: 'synthetic', user_code: 'DEMO-CODE', expires_in: 60 });
      if (url.endsWith('/access_token')) {
        polls++;
        return Response.json({ access_token: 'fixture-only' });
      }
      if (clock === 5000) throw Error('private provider details');
      return Response.json([]);
    },
  });
  const { ref } = await source.run('shop', { action: 'start', repository });
  const list = () => source.run('shop', { action: 'list', ref });
  clock = 5000;
  await assert.rejects(list(), {
    code: 'extension_github_list_retry',
    message: 'Could not verify this GitHub release. Check repository access and package compatibility.',
  });
  await assert.rejects(source.run('shop', { action: 'list', ref: 'stale' }), {
    code: 'extension_github_reconnect',
  });
  clock++;
  assert.deepEqual(await list(), { assets: [], emptyReason: 'unpublished' });
  assert.equal(polls, 1);
  await source.run('shop', { action: 'disconnect', ref });
});

test('device poll interval survives transport errors and temporary rate limits', async () => {
  let clock = 0;
  let polls = 0;
  const source = createSource({
    clientId,
    now: () => clock,
    reviews: () => [],
    fetcher: async (url) => {
      if (url.endsWith('/device/code'))
        return Response.json({ device_code: 'synthetic', user_code: 'DEMO-CODE', expires_in: 900 });
      if (!url.endsWith('/access_token')) return Response.json([]);
      polls++;
      if (polls === 1) throw Error('offline');
      if (polls === 2) return new Response(null, {status: 429, headers: {'retry-after':'8'}});
      return Response.json({access_token:'fixture'});
    },
  });
  const { ref } = await source.run('shop', {action:'start',repository});
  const list = () => source.run('shop', {action:'list',ref});
  clock = 5000;
  await assert.rejects(list(), /Could not verify/);
  clock += 1000;
  assert.deepEqual(await list(), {retry:4000});
  clock += 4000;
  await assert.rejects(list(), /Wait 8 seconds/);
  clock += 5000;
  await assert.rejects(list(), /Wait 3 seconds/);
  assert.equal(polls, 2);
  clock += 3000;
  assert.deepEqual(await list(), { assets: [], emptyReason: 'unpublished' });
  assert.equal(polls, 3);
  await source.run('shop', {action:'disconnect',ref});
});

test('concurrent starts cannot replace a newer authorization with a delayed code', async () => {
  let finish, calls = 0;
  const source = createSource({
    clientId,
    fetcher: async () => {
      calls++;
      if (calls === 1) await new Promise((resolve) => { finish = resolve; });
      return Response.json({ device_code: 'private', user_code: 'DEMO-CODE', expires_in: 60 });
    },
  });
  const start = () => source.run('shop', { action: 'start', repository });
  const first = start();
  await new Promise((resolve) => setImmediate(resolve));
  await assert.rejects(start(), /already starting/);
  assert.equal(calls, 1);
  finish();
  const original = await first;
  assert.equal(original.expiresInMs, 60000);
  const replacement = await start();
  assert.notEqual(replacement.ref, original.ref);
  await assert.rejects(source.run('shop', { action: 'disconnect', ref: original.ref }),
    { code: 'extension_github_reconnect' });
  assert.deepEqual(await source.run('shop', { action: 'disconnect', ref: replacement.ref }),
    { disconnected: true });
});

test('disconnect cancels GitHub work and ignores redirects from the old connection', async () => {
  const bytes = await zip();
  const sha256 = AssetUpdater.hash(bytes);
  const entry = {
    repository: 'example/orders', tag: 'v1.0.1', asset: 'orders.zip',
    id, version, status: 'approved', sha256,
  };
  for (const pause of ['authorization', 'releases', 'redirect', 'download']) {
    let clock = 0;
    let started, resume;
    const waiting = new Promise((resolve) => { started = resolve; });
    const held = new Promise((resolve) => { resume = resolve; });
    const calls = [];
    const source = createSource({
      clientId, now: () => clock, reviews: () => [entry],
      fetcher: async (url, options) => {
        if (url.endsWith('/device/code'))
          return Response.json({ device_code: 'fixture', user_code: 'DEMO-CODE', expires_in: 60 });
        const step = url.endsWith('/access_token') ? 'authorization'
          : url.endsWith('/assets/12') ? 'redirect'
          : url.startsWith('https://release-assets.') ? 'download' : 'releases';
        calls.push(step);
        if (step === pause) {
          started(options.signal);
          await held; // Simulate a transport delivering a late response after cancellation.
        }
        if (step === 'authorization') return Response.json({ access_token: 'fixture' });
        if (step === 'releases') return Response.json([{ draft: false, prerelease: false, tag_name: entry.tag, assets: [{
          name: entry.asset, digest: 'sha256:' + sha256, id: 12, state: 'uploaded', size: bytes.length,
        }] }]);
        if (step === 'redirect') return new Response(null, {
          status: 302, headers: { Location: 'https://release-assets.githubusercontent.com/test' },
        });
        return new Response(bytes);
      },
    });
    const { ref } = await source.run('shop', { action: 'start', repository });
    clock += 6000;
    const list = () => source.run('shop', { action: 'list', ref });
    const staging = ['redirect', 'download'].includes(pause);
    if (staging) await list();
    const task = staging
      ? source.run('shop', { action: 'stage', ref, assetId: 12, sha256 }, { publicKey })
      : list();
    const signal = await waiting;
    await source.run('shop', { action: 'disconnect', ref });
    const aborted = signal.aborted;
    resume();
    await assert.rejects(task, { code: 'extension_github_reconnect' });
    assert.equal(aborted, true, pause);
    assert.equal(calls.at(-1), pause);
    await assert.rejects(list(), { code: 'extension_github_reconnect' });
  }
});
test('GitHub authorization and release approval are independent and a new digest needs review', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'github-release-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bytes = await zip();
  const sha256 = AssetUpdater.hash(bytes);
  const entry = {
    repository: 'example/orders',
    tag: 'v1.0.1',
    asset: 'orders.zip',
    id,
    version,
    status: 'approved',
    sha256,
  };
  let entries = null,
    clock = 0,
    downloads = 0,
    changed = false;
  const fetcher = async (url, opts) => {
    if (url.endsWith('/device/code'))
      return Response.json({
        device_code: 'synthetic',
        user_code: 'DEMO-CODE',
        interval: 5,
        expires_in: 900,
      });
    if (url.endsWith('/access_token')) return Response.json({ access_token: 'synthetic' });
    if (url.startsWith('https://release-assets.githubusercontent.com/')) {
      assert.equal(opts.headers, undefined);
      return new Response(changed ? Buffer.from('different') : bytes);
    }
    assert.equal(opts.headers.Authorization, 'Bearer synthetic');
    if (url.endsWith('/assets/12')) {
      downloads++;
      return new Response(null, {
        status: 302,
        headers: { Location: 'https://release-assets.githubusercontent.com/test' },
      });
    }
    const file = {
      name: 'orders.zip',
      digest: 'sha256:' + sha256,
      id: 12,
      state: 'uploaded',
      size: bytes.length,
    };
    if (url === 'https://api.github.com/repos/example/orders/releases/tags/' + entry.tag)
      return Response.json({ draft: false, prerelease: false, tag_name: entry.tag, assets: [file] });
    assert.equal(url, 'https://api.github.com/repos/example/orders/releases?per_page=20');
    return Response.json([
      { draft: false, prerelease: false, tag_name: entry.tag, assets: [file] },
      { draft: true, assets: [file] },
      { prerelease: true, assets: [file] },
    ]);
  };
  const source = createSource({ clientId, fetcher, now: () => clock, reviews: () => entries });
  const start = await source.run('shop', { action: 'start', repository });
  assert.equal(JSON.stringify(start).includes('synthetic'), false);
  const { ref } = start;
  const list = () => source.run('shop', { action: 'list', ref });
  const stage = () =>
    source.run('shop', { action: 'stage', ref, assetId: 12, sha256 }, { root, publicKey });
  await assert.rejects(source.run('other', { action: 'list', ref }), /Connect/);
  assert.equal((await list()).retry, 5000);
  clock = 6000;
  for (const [records, status] of [
    [null, 'unknown'],
    [[], 'unreviewed'],
    [[{ ...entry, status: 'blocked' }], 'blocked'],
    [[{ ...entry, assetId: 42 }], 'blocked'],
    [[{ ...entry, packageDigest: 'invalid' }], 'blocked'],
    [[{ ...entry, packageDigest: ['b'.repeat(64)] }], 'blocked'],
    [[{ ...entry, sha256: 'f'.repeat(64) }], 'blocked'],
  ]) {
    entries = records;
    const { assets } = await list();
    assert.equal(assets.length, 1);
    assert.equal(assets[0].status, status);
    await assert.rejects(stage(), /reviewed/);
  }
  entries = [entry];
  assert.equal((await list()).assets[0].status, 'approved');
  entries = [];
  await assert.rejects(stage(), /Approval changed/);
  assert.equal(downloads, 0);
  entries = [{ ...entry, packageDigest: 'c'.repeat(64) }];
  await list();
  entries = [{ ...entry, packageDigest: 'd'.repeat(64) }];
  await assert.rejects(stage(), { code: 'extension_github_selection_changed' });
  assert.equal(downloads, 0);
  await list();
  await assert.rejects(stage(), /Package identity/);
  assert.equal(downloads, 1);
  assert.equal(fs.existsSync(path.join(root, id)), false);
  entries = [entry];
  await assert.rejects(stage(), /reviewed/);
  await list();
  changed = true;
  await assert.rejects(stage(), /Release changed/);
  changed = false;
  await assert.rejects(stage(), /reviewed/);
  await list();
  const staged = await stage();
  assert.equal(staged.id, id);
  assert.equal(staged.accessReview.permissions[0].id, 'orders.read');
  assert.equal(fs.existsSync(path.join(root, id, 'current')), false);
  await source.run('shop', { action: 'disconnect', ref });
  await assert.rejects(list(), /Connect/);
  const update = { id, packageDigest: 'b'.repeat(64) };
  let rows = [];
  const run = (action, args) =>
    source.run('shop', { action, ...args }, { root, publicKey }, async () => rows);
  await assert.rejects(run('start', { repository, update }), /installed source changed/);
  for (const [installed, change] of [
    ['1.0.1', 'current'],
    ['2.0.0', 'older'],
    ['1.0.0', 'newer'],
  ]) {
    rows = [{ ...update, repository: entry.repository, version: installed }];
    await assert.rejects(
      run('start', { repository: repository + '2', update }),
      /installed source changed/
    );
    const { ref } = await run('start', { repository, update });
    clock += 6000;
    const { assets } = await run('list', { ref });
    assert.equal(assets[0].change, change);
    assert.equal(assets[0].installedVersion, installed);
    const verify = () => run('stage', { ref, assetId: 12, sha256 });
    const before = downloads;
    if (change === 'newer') {
      const result = await verify();
      assert.deepEqual(result.lockfile, staged.lockfile);
      assert.deepEqual(result.source, staged.source);
      rows = [];
      await assert.rejects(verify(), /installed source changed/);
      await assert.rejects(run('list', { ref }), /installed source changed/);
      assert.equal(downloads, before + 1);
    } else {
      await assert.rejects(verify(), /newer approved/);
      assert.equal(downloads, before);
    }
    await run('disconnect', { ref });
  }
});
test('paired assignment pins a signed package, preserves emergency disable and never grants shop consent', async (t) => {
  const { MongoMemoryServer } = require('mongodb-memory-server');
  const { MongoClient, ObjectId } = require('mongodb');
  const policy = require('../api/src/services/extension-device-policy');
  const queue = require('../api/src/services/extension-install-queue');
  const feed = require('../src/extension-update-feed');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'assignment-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const mongo = await MongoMemoryServer.create();
  const client = new MongoClient(mongo.getUri());
  t.after(async () => {
    await client.close();
    await mongo.stop();
  });
  await client.connect();
  const db = client.db('fixture');
  const license = new ObjectId(),
    branchId = new ObjectId(),
    scope = { license, branchId };
  await db.collection('branches').insertOne({ _id: branchId, license });
  const bytes = await zip(),
    releaseId = AssetUpdater.hash(bytes),
    origin = 'https://example.test/v1/extension-releases/';
  const source = { publicKey, authorization: { url: origin + 'catalogue', token: 'fixture' } };
  const payload = JSON.stringify({
    schemaVersion: 1,
    extensions: [
      {
        id,
        version,
        sha256: releaseId,
        posnicVersions: '*',
        url: origin + id + '/' + releaseId + '/bundle',
      },
    ],
    appReleases: [],
    expiresAt: new Date(Date.now() + 60000),
  });
  const row = {
    license: String(license),
    branchId: String(branchId),
    extensionId: id,
    revision: 2,
    mode: 'required',
    releaseId,
    catalogue: {
      payload,
      signature: crypto.sign(null, Buffer.from(payload), privateKey).toString('base64'),
    },
  };
  const managed = require('./helpers/extension-managed-fixture.cjs')(root, db, [branchId]);
  t.after(managed.restore);
  let removeOnDownload = false;
  let assignmentDownloads = 0;
  let onTransfer;
  t.mock.method(feed, 'download', async () => {
    assignmentDownloads++;
    if (onTransfer) await onTransfer();
    if (removeOnDownload) await managed.ready([]);
    return bytes;
  });
  const reconcile = (values = {}) =>
    policy.reconcile(db, { ...row, ...values }, source, { root, publicKey });
  await assert.rejects(reconcile({ branchId: String(new ObjectId()) }), /branch_not_linked/);
  await assert.rejects(reconcile(), { code: 'extension_assignment_setup_pending' });
  await managed.ready([]);
  await assert.rejects(reconcile(), { code: 'extension_assignment_changed' });
  assert.equal(assignmentDownloads, 0);
  await managed.ready([branchId]);
  removeOnDownload = true;
  await assert.rejects(reconcile(), { code: 'extension_assignment_changed' });
  assert.equal(assignmentDownloads, 1);
  assert.equal(fs.existsSync(path.join(root, id, 'versions', version)), false);
  assert.equal(await db.collection('extension_device_assignments').countDocuments(), 0);
  assert.equal(queue.read(root), null);
  removeOnDownload = false;
  await managed.ready([branchId]);
  const profile = process.env.POSNIC_MANAGED_PROFILE;
  const binding = JSON.parse(fs.readFileSync(profile, 'utf8'));
  const replaceTill = async () => {
    const deviceId = 'replacement-till';
    fs.writeFileSync(profile, JSON.stringify({ ...binding, deviceId }));
    await db.collection('_posnic_sync').updateOne({ _id: '__status' },
      { $set: { 'replicaReady.deviceId': deviceId } });
  };
  for (const phase of ['inventory', 'download', 'failed download']) {
    let reports = 0;
    assignmentDownloads = 0;
    onTransfer = async () => {
      await replaceTill();
      if (phase === 'failed download') throw Error('synthetic connection lost');
    };
    const result = await policy.syncAssignments(db, source, { root, publicKey }, async url => {
      if (url.pathname.endsWith('/assignments')) {
        if (phase === 'inventory') await replaceTill();
        return Response.json({ assignments: [row] });
      }
      reports++;
      return Response.json({});
    });
    assert.deepEqual(result, { checked: 1, failed: 1 }, phase);
    assert.equal(assignmentDownloads, phase === 'inventory' ? 0 : 1);
    assert.equal(reports, 0);
    assert.equal(await db.collection('extension_device_assignments').countDocuments(), 0);
    assert.equal(fs.existsSync(path.join(root, id, 'versions', version)), false);
    assert.equal(queue.read(root), null);
    fs.writeFileSync(profile, JSON.stringify(binding));
    await managed.ready([branchId]);
  }
  onTransfer = undefined;
  assignmentDownloads = 0;
  // Simulate the process exiting after the verified directory is committed but
  // before the assignment can become reviewable. Only the catalogue is back.
  const installation = require('../api/src/services/extension-installation');
  const stage = installation.stageExtensionArchive;
  const interrupted = t.mock.method(installation, 'stageExtensionArchive', async (...args) => {
    await stage(...args);
    throw Error('fixture_interrupted');
  });
  await assert.rejects(reconcile(), /fixture_interrupted/);
  interrupted.mock.restore();
  assert.equal(assignmentDownloads, 1);
  assert.equal(queue.read(root), null);
  await assert.rejects(policy.review(db, scope, id), /assignment_unavailable/);
  const interruptedRow = await db.collection('extension_device_assignments').findOne({});
  assert.equal(interruptedRow.state, 'unavailable');
  assert.equal(interruptedRow.packageDigest, undefined);
  assert.equal(interruptedRow.stagingDigest.length, 64);
  await assert.rejects(
    policy.assertPinned(db, scope, { id, packageDigest: interruptedRow.stagingDigest }),
    /assigned/
  );
  onTransfer = () => { throw Error('fixture_offline'); };
  assert.equal(await reconcile(), 'needs-approval');
  assert.equal(assignmentDownloads, 1);
  onTransfer = undefined;
  managed.restore();
  assert.equal(queue.read(root), null);
  assert.equal(await policy.required(db, scope, id), true);
  assert.equal(await policy.required(db, { license, branchId: new ObjectId() }, id), false);
  const review = await policy.review(db, scope, id);
  assert.equal(review.accessReview.permissions[0].id, 'orders.read');
  await assert.rejects(policy.assertPinned(db, scope, { id, packageDigest: 'x' }), /assigned/);
  await policy.assertPinned(db, scope, review);
  assert.equal(review.assignment.mode, 'required');
  assert.equal(assignmentDownloads, 1);
  assert.equal(await reconcile(), 'needs-approval');
  assert.equal(assignmentDownloads, 1);
  // A withdrawal can identify the same signed contents under a different ZIP hash.
  const approvals = t.mock.method(require('../api/src/services/extension-release-review'),
    'approvals', () => [{ status: 'blocked', packageDigest: review.packageDigest, sha256: 'f'.repeat(64) }]);
  assert.equal((await policy.pending(db, scope))[0].state, 'unavailable');
  for (const attempt of [
    () => policy.review(db, scope, id),
    () => policy.assertPinned(db, scope, review),
    () => policy.assertAssignment(db, scope, review, review.assignment),
  ]) await assert.rejects(attempt(), { code: 'extension_release_withdrawn' });
  assert.equal(await reconcile(), 'unavailable');
  const blocked = await db.collection('extension_device_assignments').findOne({});
  assert.equal(blocked.packageDigest, undefined);
  assert.equal(blocked.accessReview, undefined);
  assert.equal(blocked.stagingDigest, review.packageDigest);
  assert.equal(queue.read(root), null);
  assert.equal(await policy.required(db, scope, id), true);
  approvals.mock.restore();
  t.mock.method(require('../api/src/services/extension-release-review'), 'approvals',
    () => [{ id, version, packageDigest: review.packageDigest, sha256: releaseId, execution: 'trusted-node-v1', status: 'approved' }]);
  assert.equal(await reconcile(), 'needs-approval');
  assert.equal(assignmentDownloads, 1);
  const receipt = path.join(root, id, '.archive-receipts', review.packageDigest, releaseId);
  fs.unlinkSync(receipt);
  // The first request loses its connection after a retry has already repaired
  // the missing receipt. Both attempts see the same central policy revision.
  const assignments = db.collection('extension_device_assignments');
  // Start from a record created before the local delivery revision existed.
  await assignments.updateOne({ extensionId: id }, { $unset: { deliveryRevision: '' } });
  const reports = [];
  const syncOnce = () => policy.syncAssignments(db, source, { root, publicKey }, async (url, options) => {
    if (url.pathname.endsWith('/assignments')) return Response.json({ assignments: [row] });
    reports.push(JSON.parse(options.body));
    return Response.json({});
  });
  let recovered, retry;
  onTransfer = async () => {
    onTransfer = undefined;
    retry = await syncOnce();
    recovered = await assignments.findOne({ extensionId: id });
    throw Error('late transfer failure');
  };
  assert.deepEqual(await syncOnce(), { checked: 1, failed: 1 });
  assert.deepEqual(retry, { checked: 1, failed: 0 });
  assert.deepEqual(reports.map(report => report.state), ['needs-approval']);
  assert.equal(Object.hasOwn(reports[0], 'deliveryRevision'), false);
  assert.equal(assignmentDownloads, 3);
  assert.equal(fs.existsSync(receipt), true);
  assert.equal(recovered.state, 'needs-approval');
  assert.deepEqual(await assignments.findOne({ extensionId: id }), recovered);
  assert.equal(await reconcile(), 'needs-approval');
  assert.equal(assignmentDownloads, 3);
  assert.deepEqual(await assignments.findOne({ extensionId: id }), recovered);
  assert.equal(queue.read(root), null);
  assert.equal(review.archiveReview.sha256, releaseId);
  assert.deepEqual(
    await policy.assertAssignment(db, scope, review, review.assignment),
    review.assignment
  );
  await assert.rejects(
    policy.assertAssignment(db, scope, review, { ...review.assignment, revision: 1 }),
    { code: 'extension_assignment_changed' }
  );
  assert.equal(await reconcile({ revision: 1, mode: 'optional' }), 'conflict');
  const key = { license, branch_id: branchId, extensionId: id };
  const descriptor = require('../api/src/services/extension-package-loader').loadVerifiedDirectory(
    path.join(root, id, 'versions', version),
    publicKey
  ).descriptor;
  const grant = {
    permissions: ['orders.read'],
    policyDigest: require('../src/extension-access-policy').digest(descriptor.accessPolicy),
    packageDigest: review.packageDigest,
  };
  await db.collection('extension_installations').insertOne({ ...key, accessRevision: 1, pendingAccessConsent: { ...grant, revision: 1 } });
  // A manager can stop the extension while the replacement ZIP is in flight.
  fs.unlinkSync(receipt);
  onTransfer = () =>
    db.collection('extension_namespaces').insertOne({ ...key, lifecycle: { enabled: false } });
  assert.equal(await reconcile(), 'disabled');
  assert.equal(queue.read(root), null);
  assert.equal(await reconcile(), 'disabled');
  assert.equal(assignmentDownloads, 4);
  onTransfer = undefined;
  await db.collection('extension_namespaces').deleteOne(key);
  assert.equal(await reconcile(), 'queued');
  assert.equal(assignmentDownloads, 4);
  assert.equal(queue.read(root).packageDigest, review.packageDigest);
  const reassigned = require('./helpers/extension-managed-fixture.cjs')(
    path.join(root, id), db, [branchId]
  );
  try {
    await reassigned.ready([]);
    await assert.rejects(queue.apply({ root, publicKey, db, desktopPolicy: 'paired' }), {
      code: 'extension_assignment_changed',
    });
    assert.equal(fs.existsSync(path.join(root, id, 'current')), false);
    assert.equal(queue.read(root).packageDigest, review.packageDigest);
  } finally {
    reassigned.restore();
  }
  queue.cancel({ root, scope });
  await db
    .collection('extension_installations')
    .updateOne(key, { $set: { quarantinedDigests: [review.packageDigest] } });
  assert.equal(await reconcile(), 'quarantined');
  await db.collection('extension_namespaces').insertOne({ ...key, lifecycle: { enabled: false } });
  assert.equal(await reconcile(), 'disabled');
  const paused = await db.collection('extension_device_assignments').findOne(key);
  assert.equal(paused.packageDigest, undefined);
  assert.equal(paused.stagingDigest, review.packageDigest);
  assert.deepEqual((await db.collection('extension_installations').findOne(key)).quarantinedDigests,
    [review.packageDigest]);
  await db.collection('extension_namespaces').deleteOne(key);
  assert.equal(await reconcile(), 'quarantined');
  assert.equal(queue.read(root), null);
  assert.equal(assignmentDownloads, 4);
  assert.equal(await reconcile({ revision: 3, mode: 'optional' }), 'optional');
  assert.equal(await policy.required(db, scope, id), false);

  // Review on another till. A changed shop assignment must not inherit the
  // previous manager's decision, even for a byte-identical signed ZIP.
  const express = require('express');
  const { createRouter } = require('../api/src/routes/extensions.routes');
  const other = new ObjectId();
  const actor = new ObjectId();
  await db.collection('branches').insertOne({ _id: other, license });
  const till = { license, branchId: other };
  const assignment = (ownerRevision, ownerAssigned = true) =>
    reconcile({
      branchId: String(other),
      revision: 3,
      mode: 'optional',
      ownerRevision,
      ownerAssigned,
      releaseId: ownerAssigned ? releaseId : null,
    });
  const options = { root, publicKey };
  t.mock.method(queue, 'configuration', () => options);
  const app = express();
  app.use(
    express.json(),
    createRouter({
      operator: { revalidateOperator: async req => req.user },
      authenticate(req, res, next) {
        req.db = db;
        req.user = { _id: actor, usertype: 'owner' };
        req.tenantContext = { licenseId: license, branchId: other };
        next();
      },
    })
  );
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => server.close());
  const post = async (route, input, expected = 200) => {
    const res = await fetch(
      'http://127.0.0.1:' + server.address().port + '/installation/' + route,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      }
    );
    const data = await res.json();
    assert.equal(res.status, expected, JSON.stringify(data));
    return data;
  };
  const accept = (item, expected) =>
    post(
      'activate',
      {
        id,
        version,
        assignment: item.assignment,
        archiveReview: item.archiveReview,
        approval: { ...grant, expectedRevision: item.accessRevision },
      },
      expected
    );
  assert.equal(await assignment(1), 'needs-approval');
  const original = await post('assignments', { id });
  assert.equal(original.assignment.ownerRevision, 1);
  assert.equal(original.archiveReview.sha256, releaseId);
  assert.equal(original.assignment.branchId, String(other));
  assert.equal(await assignment(2), 'needs-approval');
  assert.equal((await accept(original, 409)).error.code, 'extension_assignment_changed');
  assert.equal(queue.read(root), null);
  const current = await post('assignments', { id });
  await accept({ ...current, archiveReview: undefined }, 409);
  await accept(
    { ...current, assignment: { ...current.assignment, branchId: String(branchId) } },
    409
  );
  assert.equal((await accept(current)).restartRequired, true);
  const downloadsBeforeRestart = assignmentDownloads;
  assert.equal(await assignment(2), 'queued');
  assert.equal(await assignment(2), 'queued');
  assert.equal(assignmentDownloads, downloadsBeforeRestart);
  assert.equal(await queue.reviewPending(db, root, queue.read(root)), undefined);
  assert.equal(await assignment(3, false), 'optional');
  assert.equal(await queue.reviewPending(db, root, queue.read(root)), 'review-required');
  await assert.rejects(queue.apply({ ...options, db }), { code: 'extension_assignment_changed' });
  assert.equal(fs.existsSync(path.join(root, id, 'current')), false);
  assert.equal(await assignment(4), 'needs-approval');
  const beforeRepeat = assignmentDownloads;
  assert.equal(await assignment(4), 'needs-approval');
  assert.equal(assignmentDownloads, beforeRepeat);
  await assert.rejects(queue.apply({ ...options, db }), { code: 'extension_assignment_changed' });
  await post('cancel', {});
  assert.equal(queue.read(root), null);
  assert.equal(await assignment(4), 'needs-approval');
  await accept(await post('assignments', { id }));
  const latest = {
    ...row,
    branchId: String(other),
    revision: 3,
    mode: 'optional',
    ownerRevision: 4,
    ownerAssigned: true,
  };
  const loader = require('../api/src/services/extension-package-loader');
  t.mock.method(feed, 'configuration', () => source);
  let remote,
    checks = 0;
  t.mock.method(global, 'fetch', async (url, init) => {
    checks++;
    assert.equal(String(url), origin + 'assignments');
    assert.equal(init.method, 'GET');
    assert.equal(init.redirect, 'error');
    assert.ok(init.signal);
    if (!remote) throw Error('offline');
    return Response.json({ assignments: remote });
  });
  const boot = async (extra = {}) => {
    const result = await loader.initializeInstalledExtensions({
      ...options,
      db,
      desktopPolicy: 'paired',
      ...extra,
    });
    result.release?.();
    return result;
  };
  assert.equal((await boot({ safeMode: true })).safeMode, true);
  assert.equal(
    (await boot({ desktopPolicy: 'setup' })).failures[0].code,
    'extension_assignment_setup_pending'
  );
  assert.equal(checks, 0);
  assert.equal((await boot()).failures[0].code, 'extension_assignment_offline');
  assert.equal(await queue.reviewPending(db, root, queue.read(root)), 'waiting-network');
  for (const stale of [
    [],
    [{ ...latest, ownerRevision: 5, ownerAssigned: false }],
    [{ ...latest, branchId: String(branchId) }],
    [{ ...latest, catalogue: null }],
    [latest, latest],
  ]) {
    remote = stale;
    assert.equal((await boot()).failures[0].code, 'extension_assignment_changed');
    assert.equal(await queue.reviewPending(db, root, queue.read(root)), 'review-required');
    assert.equal(fs.existsSync(path.join(root, id, 'current')), false);
  }
  remote = [latest];
  assert.deepEqual((await boot()).loaded, [id]);
  assert.equal(queue.read(root), null);
  const count = checks;
  remote = null;
  assert.deepEqual((await boot()).loaded, [id]);
  assert.equal(checks, count);
  require('../api/src/services/extension-runtime').clear();
  const active = await db
    .collection('extension_installations')
    .findOne({ ...key, branch_id: till.branchId });
  assert.equal(active.enabled, true);
  assert.equal(active.accessConsent.assignment.ownerRevision, 4);
  assert.equal(active.accessConsent.archiveReview.sha256, releaseId);
  assert.equal(await assignment(5, false), 'optional');
  // A central change can arrive with a delayed copy of the owner's selection.
  const later = (revision, ownerRevision, ownerAssigned = true) => reconcile({
    branchId: String(other), mode: 'optional', revision, ownerRevision, ownerAssigned,
    releaseId: ownerAssigned ? releaseId : null,
  });
  const downloads = assignmentDownloads;
  assert.equal(await later(4, 4), 'conflict');
  assert.equal(await later(4, 5), 'conflict');
  assert.equal(assignmentDownloads, downloads);
  // The central mandate is independent. It must not erase the shop's stop
  // when the mandate is lifted, even after another policy refresh.
  const mandate = { branchId: String(other), revision: 4, mode: 'required', catalogue: null };
  assert.equal(await reconcile(mandate), 'unavailable');
  assert.equal(await policy.required(db, till, id), true);
  assert.equal(await reconcile(mandate), 'unavailable');
  assert.equal(await later(5, 4), 'conflict');
  assert.equal(await later(5, 5), 'conflict');
  assert.equal(await later(5, 5, false), 'optional');
  assert.equal(await policy.required(db, till, id), false);
  assert.equal(await later(6, 6, false), 'optional');
  assert.equal(
    (await db.collection('extension_installations').findOne({ _id: active._id })).enabled,
    true
  );
});
test('offline kit verifies branch, entitlement metadata, independent policy signature and all bytes before writing', async (t) => {
  const { MongoMemoryServer } = require('mongodb-memory-server');
  const { MongoClient, ObjectId } = require('mongodb');
  const { provision } = require('../api/src/services/extension-offline-kit');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const mongo = await MongoMemoryServer.create();
  const client = new MongoClient(mongo.getUri());
  t.after(async () => {
    await client.close();
    await mongo.stop();
  });
  await client.connect();
  const db = client.db('fixture'),
    license = new ObjectId(),
    branchId = new ObjectId(),
    scope = { license, branchId };
  await db.collection('branches').insertOne({ _id: branchId, license });
  const central = crypto.generateKeyPairSync('ed25519');
  const pem = (key) => key.export({ format: 'pem', type: 'spki' });
  const env = {
    POSNIC_EXTENSION_KIT_DIR: root,
    POSNIC_EXTENSION_POLICY_PUBLIC_KEY_FILE: path.join(root, 'policy.pem'),
    POSNIC_EXTENSIONS_PUBLIC_KEY: pem(publicKey),
    POSNIC_EXTENSIONS_ROOT: path.join(root, 'installed'),
  };
  for (const [k, v] of Object.entries(env)) {
    const old = process.env[k];
    process.env[k] = v;
    t.after(() => {
      if (old === undefined) delete process.env[k];
      else process.env[k] = old;
    });
  }
  fs.writeFileSync(env.POSNIC_EXTENSION_POLICY_PUBLIC_KEY_FILE, pem(central.publicKey));
  const bytes = await zip(),
    releaseId = AssetUpdater.hash(bytes);
  const sign = (data, key) => {
    const payload = JSON.stringify(data);
    return { payload, signature: crypto.sign(null, Buffer.from(payload), key).toString('base64') };
  };
  const entry = {
    id,
    version,
    sha256: releaseId,
    posnicVersions: '*',
    url: 'https://example.test/release.zip',
    allowOfflineKit: true,
  };
  const catalogue = () =>
    sign(
      {
        schemaVersion: 1,
        expiresAt: new Date(Date.now() + 60000),
        extensions: [entry],
        appReleases: [],
      },
      privateKey
    );
  const target = { license: String(license), branchId: String(branchId) };
  const row = { ...target, extensionId: id, mode: 'required', revision: 3, releaseId };
  const write = (options = {}, key = central.privateKey) =>
    fs.writeFileSync(
      path.join(root, 'kit.json'),
      JSON.stringify(
        sign(
          {
            kind: 'posnic.extension-kit.v1',
            ...target,
            issuedAt: Date.now() - 5000,
            expiresAt: Date.now() + 30000,
            assignments: [{ ...row, catalogue: catalogue() }],
            ...options,
          },
          key
        )
      )
    );
  const archive = path.join(root, releaseId + '.zip');
  fs.writeFileSync(archive, bytes);
  t.mock.method(global, 'fetch', () => assert.fail('offline kit must not fetch'));
  write({}, privateKey);
  await assert.rejects(provision(db, scope));
  write({ expiresAt: Date.now() - 1000 });
  await assert.rejects(provision(db, scope));
  entry.allowOfflineKit = false;
  write();
  await assert.rejects(provision(db, scope));
  entry.allowOfflineKit = true;
  write();
  await assert.rejects(provision(db, { license, branchId: new ObjectId() }));
  fs.writeFileSync(archive, 'invalid');
  await assert.rejects(provision(db, scope));
  assert.equal(await db.collection('extension_device_assignments').countDocuments(), 0);
  assert.equal(fs.existsSync(env.POSNIC_EXTENSIONS_ROOT), false);
  fs.writeFileSync(archive, bytes);
  // A valid branch kit can be replaced while an earlier ZIP is being read.
  // A late stop must be observed before recording or staging that package.
  const openFile = fs.promises.open;
  let swapped = false;
  const replaceKit = t.mock.method(fs.promises, 'open', async (filename, ...args) => {
    if (filename === archive && !swapped) {
      swapped = true;
      write({ assignments: [{ ...row, revision: 4, mode: 'optional' }] });
    }
    return openFile(filename, ...args);
  });
  try {
    await assert.rejects(provision(db, scope), /offline_kit_invalid/);
    assert.equal(swapped, true);
    assert.equal(await db.collection('extension_device_assignments').countDocuments(), 0);
    assert.equal(fs.existsSync(env.POSNIC_EXTENSIONS_ROOT), false);
  } finally {
    replaceKit.mock.restore();
  }
  write();
  t.diagnostic('A signed stop replacing the kit during archive validation prevented staging and policy writes.');
  const staging = t.mock.method(
    require('../api/src/services/extension-installation'),
    'stageExtensionArchive'
  );
  // Before a fresh wizard creates the branch, the signed kit cannot be resolved.
  await db.collection('branches').deleteOne({ _id: branchId, license });
  const launch = t.mock.fn(provision);
  const desktop = require('./helpers/extension-setup-delivery.cjs')({
    root, db, env, provision: launch,
  });
  assert.equal(launch.mock.callCount(), 0);
  await db.collection('branches').insertOne({ _id: branchId, license });
  desktop.finish();
  assert.equal(launch.mock.callCount(), 1);
  assert.deepEqual(await launch.mock.calls[0].result, [{ id, state: 'needs-approval' }]);
  assert.deepEqual(await provision(db, scope), [{ id, state: 'needs-approval' }]);
  assert.equal(staging.mock.callCount(), 1);
  // A cached copy never excuses invalid bytes on the supplied kit.
  fs.writeFileSync(archive, 'invalid');
  await assert.rejects(provision(db, scope));
  assert.equal(staging.mock.callCount(), 1);
  fs.writeFileSync(archive, bytes);
  assert.equal(await db.collection('extension_device_assignments').countDocuments(), 1);
  assert.equal(
    require('../api/src/services/extension-install-queue').read(env.POSNIC_EXTENSIONS_ROOT),
    null
  );
  const service = require('../api/src/services/extension-device-policy');
  const review = await service.review(db, scope, id);
  const grants = [{ row: { license, branch_id: branchId }, grant: review }];
  const device = require('./helpers/extension-managed-fixture.cjs')(root, db, [branchId]);
  try {
    await device.ready([]);
    await assert.rejects(service.verifyStartup(db, review, grants, 'kit'), {
      code: 'extension_assignment_changed',
    });
    await device.ready([branchId], 2);
    await assert.rejects(service.verifyStartup(db, review, grants, 'kit'), {
      code: 'extension_assignment_setup_pending',
    });
    await device.ready([branchId]);
    const recheck = await service.verifyStartup(db, review, grants, 'kit');
    const now = Date.now();
    const clock = t.mock.method(Date, 'now', () => now - 60000);
    try {
      await assert.rejects(recheck(), { code: 'extension_assignment_kit_unavailable' });
      clock.mock.mockImplementation(() => now + 60000);
      await assert.rejects(recheck(), { code: 'extension_assignment_kit_unavailable' });
    } finally {
      clock.mock.restore();
    }
    await recheck();
  } finally {
    device.restore();
  }
  write({ assignments: [{ ...row, revision: 4, mode: 'optional' }] });
  await assert.rejects(service.verifyStartup(db, review, grants, 'kit'), {
    code: 'extension_assignment_changed',
  });
  write({ license: String(new ObjectId()) });
  await assert.rejects(service.verifyStartup(db, review, grants, 'kit'), {
    code: 'extension_assignment_kit_unavailable',
  });
  write({ expiresAt: Date.now() - 1 });
  await assert.rejects(service.verifyStartup(db, review, grants, 'kit'), {
    code: 'extension_assignment_kit_unavailable',
  });
  write();
  await db
    .collection('extension_device_assignments')
    .updateOne({ extensionId: id }, { $set: { kitExpiresAt: Date.now() - 1 } });
  assert.equal((await service.pending(db, scope))[0].state, 'expired');
  await assert.rejects(service.review(db, scope, id), /Refresh/);
  await assert.rejects(service.assertAssignment(db, scope, review, review.assignment), /Refresh/);
  await assert.rejects(service.assertPinned(db, scope, review), /Refresh/);
  row.revision = 2;
  write();
  await assert.rejects(provision(db, scope));
  row.revision = 3;
  row.mode = 'optional';
  write();
  await assert.rejects(provision(db, scope));
  row.mode = 'required';
  write();
  await db
    .collection('extension_namespaces')
    .insertOne({ license, branch_id: branchId, extensionId: id, lifecycle: { enabled: false } });
  assert.deepEqual(await provision(db), [{ id, state: 'disabled' }]);
  const stop = { ...row, mode: 'optional', revision: 4, releaseId: null,
    ownerAssigned: false, ownerRevision: 7 };
  write({ assignments: [stop] });
  assert.deepEqual(await provision(db, scope), [{ id, state: 'optional' }]);
  row.revision = 5;
  write();
  assert.deepEqual(await provision(db, scope), [{ id, state: 'disabled' }]);
  const assignments = db.collection('extension_device_assignments');
  const held = await assignments.findOne({ extensionId: id });
  for (const ownerRevision of [6, 7]) {
    write({ assignments: [{ ...stop, revision: 6, ownerRevision, ownerAssigned: true,
      releaseId, catalogue: catalogue() }] });
    await assert.rejects(provision(db, scope), /offline_kit_invalid/);
    assert.deepEqual(await assignments.findOne({ extensionId: id }), held);
  }
  write({ assignments: [{ ...stop, revision: 6 }] });
  assert.deepEqual(await provision(db, scope), [{ id, state: 'optional' }]);
});
test('withdrawal after ZIP queue leaves the previous verified worker active, reversible and unchanged', async (t) => {
  const queue = require('../api/src/services/extension-install-queue');
  const { stageExtensionArchive } = require('../api/src/services/extension-installation');
  const loader = require('../api/src/services/extension-package-loader');
  const runtime = require('../api/src/services/extension-runtime');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'withdrawal-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let entries = [];
  t.mock.method(review, 'approvals', () => entries);
  const scope = { license: '1'.repeat(24), branchId: '2'.repeat(24) };
  const db = {
    collection() {
      return { findOne: async () => null };
    },
  };
  const options = { root, publicKey, db };
  const old = await stageExtensionArchive(await zip('1.0.0'), options);
  const pointer = path.join(root, id, 'current');
  fs.writeFileSync(pointer, '1.0.0');
  const bytes = await zip(),
    sha256 = AssetUpdater.hash(bytes);
  const candidate = await stageExtensionArchive(bytes, options);
  const request = { ...options, id, version, scope };
  queue.queue(request);
  entries = [{ id, version: old.version, packageDigest: old.packageDigest, sha256: old.sha256, execution: 'trusted-node-v1', status: 'approved' },
    { status: 'blocked', sha256 }];
  const started = await loader.initializeInstalledExtensions(options);
  try {
    assert.deepEqual(started.loaded, [id]);
    assert.equal(runtime.get(id).packageDigest, old.packageDigest);
    assert.equal(started.failures[0].code, 'extension_release_withdrawn');
    assert.equal(fs.readFileSync(pointer, 'utf8'), '1.0.0');
    assert.equal(queue.read(root).packageDigest, candidate.packageDigest);
  } finally {
    await started.release();
    runtime.clear();
  }
  queue.cancel({ root, scope });
  await assert.rejects(stageExtensionArchive(bytes, options), {
    code: 'extension_release_withdrawn',
  });
  assert.throws(() => queue.queue(request), { code: 'extension_release_withdrawn' });
  entries = [{ status: 'blocked', packageDigest: candidate.packageDigest }];
  assert.throws(() => queue.queue(request), { code: 'extension_release_withdrawn' });
  for (const withdrawn of [{ sha256: old.sha256 }, { packageDigest: old.packageDigest }]) {
    entries = [{ status: 'blocked', ...withdrawn }];
    const restart = await loader.initializeInstalledExtensions(options);
    try {
      assert.deepEqual(restart.loaded, []);
      assert.deepEqual(restart.failures, [{ id, code: 'extension_release_withdrawn' }]);
      assert.ok(!runtime.get(id));
      assert.equal(fs.readFileSync(pointer, 'utf8'), '1.0.0');
    } finally {
      await restart.release();
      runtime.clear();
    }
  }
  entries = [{ status: 'blocked', sha256: 'a'.repeat(64) }];
  queue.queue(request);
  queue.cancel({ root, scope });
  const original = process.env.POSNIC_EXTENSION_REVIEWS_FILE;
  try {
    process.env.POSNIC_EXTENSION_REVIEWS_FILE = path.join(root, 'missing.json');
    entries = null;
    assert.throws(() => queue.queue(request), { code: 'extension_review_unavailable' });
  } finally {
    if (original === undefined) delete process.env.POSNIC_EXTENSION_REVIEWS_FILE;
    else process.env.POSNIC_EXTENSION_REVIEWS_FILE = original;
  }
});
test('a pinned GitHub release must retain its approval when the source configuration is removed', async (t) => {
  const queue = require('../api/src/services/extension-install-queue');
  const scope = { license: '1'.repeat(24), branchId: '2'.repeat(24) };
  const source = {
    repository: 'example/orders',
    asset: 'orders.zip',
    tag: 'v1',
    id,
    version,
    sha256: 'c'.repeat(64),
    assetId: 12,
  };
  let entries = [{ ...source, status: 'approved' }];
  t.mock.method(review, 'approvals', () => entries);
  const db = {
    collection(name) {
      assert.equal(name, 'extension_release_pins');
      return { findOne: async () => ({ source }) };
    },
  };
  assert.equal(await queue.checkSource(db, scope, id, 'd'.repeat(64)), true);
  entries = null;
  await assert.rejects(queue.checkSource(db, scope, id, 'd'.repeat(64)), /withdrawn/);
});
test('offline approval issuer binds ZIP, package, GitHub asset and expiry without signing conflicting decisions', async () => {
  const { signReviews } = require('../scripts/sign-extension-reviews.cjs');
  const bytes = await zip(),
    sha256 = AssetUpdater.hash(bytes);
  const entry = {
    repository: 'example/orders',
    tag: 'v1.0.1',
    asset: 'orders.zip',
    assetId: 12,
    id,
    version,
    sha256,
    status: 'approved',
  };
  const issue = (releases, opts = {}) =>
    signReviews({
      document: {
        kind: 'posnic-extension-reviews-v1',
        expiresAt: new Date(60000).toISOString(),
        releases,
      },
      now: 0,
      privateKey,
      publicKey,
      loadArchive: () => bytes,
      ...opts,
    });
  const archive = { source: 'archive', id, version, sha256, status: 'approved' };
  const trusted = { ...archive, execution: 'trusted-node-v1' };
  const v2 = releases => issue(releases, { document: {
    kind: 'posnic-extension-reviews-v2', expiresAt: new Date(60000).toISOString(), releases,
  } });
  await assert.rejects(issue([trusted]));
  await assert.rejects(v2([{ ...trusted, status: 'blocked' }]));
  await assert.rejects(v2([{ ...trusted, execution: 'node' }]));
  await assert.rejects(v2([trusted, entry]));
  const envelope = await v2([trusted]);
  const [authorized] = review.verifyReview(envelope, publicKey, 1);
  assert.equal(authorized.execution, 'trusted-node-v1');
  assert.match(authorized.packageDigest, /^[a-f0-9]{64}$/);
  const legacy = envelope.payload.replace('reviews-v2', 'reviews-v1');
  assert.equal(review.verifyReview({ payload: legacy,
    signature: crypto.sign(null, Buffer.from(legacy), privateKey).toString('base64'),
  }, publicKey, 1)[0].execution, undefined);
  const records = review.verifyReview(await issue([archive]), publicKey, 1);
  assert.match(records[0].packageDigest, /^[a-f0-9]{64}$/);
  assert.equal(records[0].source, 'archive');
  assert.equal(records[0].execution, undefined);
  assert.equal(records[0].repository, undefined);
  assert.equal(review.archiveStatus(records, archive), 'approved');
  assert.equal(review.verdict(records, entry).status, 'unreviewed');
  await assert.rejects(issue([{ ...archive, repository: entry.repository }]));
  await assert.rejects(issue([{ ...archive, source: 'other' }]));
  await assert.rejects(issue([archive, archive]));
  await assert.rejects(issue([archive], { loadArchive: () => Buffer.from('changed') }));
  await assert.rejects(issue([entry, { ...archive, status: 'blocked' }]));
  const archiveBlock = await issue([{ ...records[0], status: 'blocked' }], {
    loadArchive: () => assert.fail('archive withdrawal requires no package'),
  });
  assert.equal(review.archiveStatus(review.verifyReview(archiveBlock, publicKey, 1), archive), 'blocked');
  const tagged = { ...entry, tag: 'releases/pos+v1.0.1' };
  assert.equal(review.verifyReview(await issue([tagged]), publicKey, 1)[0].tag, tagged.tag);
  for (const tag of ['.', '..', 'v1/../v2', 'v1//v2', 'v1/']) {
    await assert.rejects(issue([{ ...entry, tag }]));
    const prior = { ...entry, tag };
    assert.equal(review.verdict([prior], prior).status, 'blocked');
    const revoked = await issue([{ ...prior, status: 'blocked' }]);
    assert.equal(review.verifyReview(revoked, publicKey, 1)[0].status, 'blocked');
  }
  const signed = await issue([{ ...entry, extra: 'not included' }]);
  const [record] = review.verifyReview(signed, publicKey, 1);
  assert.match(record.packageDigest, /^[a-f0-9]{64}$/);
  assert.equal(record.extra, undefined);
  assert.equal(review.verdict([record], entry).status, 'approved');
  assert.equal(review.verdict([record], { ...entry, assetId: 22 }).status, 'blocked');
  await assert.rejects(issue([entry], { loadArchive: () => Buffer.from('changed') }));
  await assert.rejects(issue([{ ...entry, version: '1.0.2' }]));
  await assert.rejects(issue([entry, entry]));
  await assert.rejects(issue([entry, { ...entry, tag: 'other', status: 'blocked' }]));
  await assert.rejects(issue([entry], { now: 60001 }));
  await assert.rejects(
    issue([entry], { privateKey: crypto.generateKeyPairSync('ed25519').privateKey })
  );
  const withdrawal = await issue([{ ...record, status: 'blocked' }], {
    loadArchive: () => assert.fail('withdrawal requires no archive'),
  });
  assert.equal(
    review.verdict(review.verifyReview(withdrawal, publicKey, 1), entry).status,
    'blocked'
  );
});
test('recommendation choices survive reconnect and only a manager can opt in to the signed release', async (t) => {
  const { MongoMemoryServer } = require('mongodb-memory-server');
  const { MongoClient, ObjectId } = require('mongodb');
  const express = require('express');
  const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
  const { createRouter } = require('../api/src/routes/extensions.routes');
  const policy = require('../api/src/services/extension-device-policy');
  const queue = require('../api/src/services/extension-install-queue');
  const feed = require('../src/extension-update-feed');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'recommendation-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const mongo = await MongoMemoryServer.create();
  const client = await MongoClient.connect(mongo.getUri());
  t.after(async () => {
    await client.close();
    await mongo.stop();
  });
  const db = client.db('recommendations'),
    branchId = new ObjectId(),
    license = new ObjectId(),
    actor = new ObjectId(),
    second = new ObjectId();
  await db.collection('branches').insertMany([branchId, second].map((_id) => ({ _id, license })));
  const bytes = await zip(),
    releaseId = AssetUpdater.hash(bytes),
    origin = 'https://example.test/v1/extension-releases/';
  const url = origin + id + '/' + releaseId + '/bundle';
  const source = {
    url: origin + 'catalogue',
    publicKey,
    authorization: { url: origin + 'catalogue', token: 'fixture' },
  };
  const envelope = (sha = releaseId) => {
    const payload = JSON.stringify({
      schemaVersion: 1,
      extensions: [
        { id, version, sha256: sha, posnicVersions: '*', url: origin + id + '/' + sha + '/bundle' },
      ],
      appReleases: [],
      expiresAt: new Date(Date.now() + 600000),
    });
    return {
      payload,
      signature: crypto.sign(null, Buffer.from(payload), privateKey).toString('base64'),
    };
  };
  const row = {
    extensionId: id,
    license: String(license),
    branchId: String(branchId),
    mode: 'recommended',
    revision: 1,
    releaseId,
    catalogue: envelope(),
  };
  const cfg = { root, publicKey };
  const reconcile = (values = {}) => policy.reconcile(db, { ...row, ...values }, source, cfg);
  const previous = process.env.POSNIC_EXTENSION_POLICY_SYNC;
  process.env.POSNIC_EXTENSION_POLICY_SYNC = '1';
  t.after(() => {
    if (previous === undefined) delete process.env.POSNIC_EXTENSION_POLICY_SYNC;
    else process.env.POSNIC_EXTENSION_POLICY_SYNC = previous;
  });
  t.mock.method(queue, 'configuration', () => cfg);
  t.mock.method(feed, 'configuration', () => source);
  let downloads = 0,
    live = row.catalogue;
  t.mock.method(global, 'fetch', async (target) => {
    if (String(target) === source.url) return Response.json({ catalogues: [live] });
    assert.equal(String(target), url);
    downloads++;
    return new Response(bytes);
  });
  assert.equal(await reconcile(), 'recommended');
  const scope = { license, branchId };
  const suggestion = (await policy.pending(db, scope))[0].suggestion;
  assert.equal(suggestion.canReview, true);
  assert.equal(downloads, 0);
  let role = 'cashier';
  const app = express();
  app.use(express.json());
  app.get('/', (req, res) => res.sendFile(path.resolve('frontend/modules/extensions.html')));
  app.use(
    '/api/extensions/v1',
    createRouter({
      operator: { revalidateOperator: async () => ({ _id: actor, usertype: role }) },
      authenticate(req, res, next) {
        req.db = db;
        req.tenantContext = { licenseId: license, branchId };
        req.user = { _id: actor, usertype: role };
        next();
      },
    })
  );
  const server = app.listen(0, '127.0.0.1');
  await require('node:events').once(server, 'listening');
  t.after(() => server.close());
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 960, height: 720 } });
  page.setDefaultTimeout(6000);
  const base = 'http://127.0.0.1:' + server.address().port;
  const send = (payload) =>
    page.request.post(base + '/api/extensions/v1/installation/recommendations', {
      data: { id, ...suggestion, action: 'dismiss', ...payload },
    });
  assert.equal((await send({})).status(), 403);
  role = 'owner';
  assert.equal((await send({ branchId: String(second) })).status(), 409);
  await page.goto(base);
  await page.addStyleTag({ path: path.resolve('frontend/static/style/css/bootstrap.min.css') });
  await page.evaluate(() => {
    window.$ = (selector) => ({
      hide() {
        document.querySelectorAll(selector).forEach((n) => (n.style.display = 'none'));
      },
      show() {
        document.querySelectorAll(selector).forEach((n) => (n.style.display = 'block'));
      },
    });
    window.PosnicPro = {
      i18n: { t: (k, s) => s },
      HideSideBarModal() {},
      local: { get: () => 'demo' },
      request: async (o, yes, no) => {
        const result = await fetch('/api/' + o.url, {
          method: o.method,
          headers: { 'Content-Type': 'application/json' },
          body: o.data,
        });
        const data = await result.json();
        if (result.ok) yes(data);
        else no({ responseJSON: data });
      },
    };
  });
  await page.addScriptTag({
    path: path.resolve('frontend/static/script/js/modules/js/extensions.js'),
  });
  const open = () => page.evaluate(() => PosnicPro.extensions.showDataTablePage('installation'));
  const button = (name) => page.getByRole('button', { name, exact: true });
  const blockedSuggestion = t.mock.method(require('../api/src/services/extension-release-review'),
    'approvals', () => [{ status: 'blocked', sha256: row.releaseId }]);
  const hidden = (await policy.pending(db, scope))[0];
  assert.equal(hidden.state, 'unavailable');
  assert.equal(hidden.suggestion.canReview, false);
  await open();
  await button('Dismiss this version').waitFor();
  assert.equal(await button('Review recommendation').count(), 0);
  assert.equal((await send({ action: 'review' })).status(), 409);
  assert.equal(downloads, 0);
  blockedSuggestion.mock.restore();
  const { packageDigest } = await require('../api/src/services/extension-archive')
    .readExtensionArchive(bytes, { publicKey, capabilities: require('../api/src/services/extension-runtime').capabilities });
  t.mock.method(review, 'approvals', () => [{ id, version, packageDigest, sha256: releaseId, execution: 'trusted-node-v1', status: 'approved' }]);
  await open();
  await button('Dismiss this version').click();
  await page.getByText('Dismissed recommendations (1)').waitFor();
  const replacement = 'd'.repeat(64);
  await reconcile({ revision: 2, releaseId: replacement, catalogue: envelope(replacement) });
  assert.equal((await policy.pending(db, scope))[0].suggestion.dismissed, false);
  await reconcile({ revision: 3, releaseId, catalogue: row.catalogue });
  assert.equal((await policy.pending(db, scope))[0].suggestion.dismissed, true);
  await reconcile({ branchId: String(second) });
  assert.equal(
    (await policy.pending(db, { license, branchId: second }))[0].suggestion.dismissed,
    false
  );
  assert.equal((await send({ action: 'restore' })).status(), 409);
  await open();
  await page.getByText('Dismissed recommendations (1)').click();
  await button('Show again').click();
  await button('Review recommendation').waitFor();
  assert.equal(downloads, 0);
  assert.equal(queue.read(root), null);
  live = envelope('a'.repeat(64));
  await button('Review recommendation').click();
  await page.getByText(/Listing changed/).waitFor();
  assert.equal(downloads, 0);
  live = row.catalogue;
  await button('Review recommendation').click();
  await button('Apply on next restart').waitFor();
  assert.equal(downloads, 1);
  assert.equal(queue.read(root), null);
  assert.equal(await db.collection('extension_installations').countDocuments(), 0);
  if (process.env.PRINT_EVIDENCE_DIR)
    await page.screenshot({
      path: path.join(process.env.PRINT_EVIDENCE_DIR, 'Local-recommendation.png'),
      fullPage: true,
      animations: 'disabled',
    });
  assert.equal((await send({ revision: 3 })).status(), 200);
  await button('Apply on next restart').click();
  await page.getByText(/recommendation changed/).waitFor();
  assert.equal(queue.read(root), null);
  assert.equal((await send({ action: 'restore', revision: 3 })).status(), 200);
  await button('Apply on next restart').click();
  await button('Cancel queued installation').waitFor();
  await queue.apply({ ...cfg, db });
  assert.equal(await policy.required(db, scope, id), false);
  assert.equal(
    (await db.collection('extension_installations').findOne({ branch_id: branchId })).enabled,
    true
  );
  assert.deepEqual(await policy.pending(db, scope), []);
  await reconcile({ revision: 4, mode: 'required' });
  assert.equal((await send({ revision: 4 })).status(), 409);
  assert.equal((await policy.pending(db, scope))[0].suggestion, undefined);
  await reconcile({ branchId: String(second), revision: 2, ownerAssigned: true, ownerRevision: 1 });
  assert.equal((await policy.pending(db, { license, branchId: second }))[0].suggestion, undefined);
});
