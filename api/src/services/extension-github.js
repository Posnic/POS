'use strict';
const crypto = require('node:crypto');
const semver = require('semver');
const review = require('./extension-release-review');
const dependencies = require('./extension-dependencies');
const { MAX_ARCHIVE_BYTES, readExtensionArchive } = require('./extension-archive');
const { stageExtensionArchive } = require('./extension-installation');

function fail(message) {
  throw Object.assign(new Error(message), { status: 409, code: 'extension_github_error' });
}
// An installed sibling counts toward the repository lock only while its
// branch, source pin and loaded package still identify the same release.
function installedMatch(rows, asset, digest) {
  return rows.find(
    (row) =>
      row.id === asset.id &&
      row.repository === asset.repository &&
      row.version === asset.version &&
      (!digest || row.packageDigest === digest) &&
      (!asset.packageDigest || row.packageDigest === asset.packageDigest) &&
      row.pin?.assetId === asset.assetId &&
      row.pin.sha256 === asset.sha256 &&
      row.pin.asset === asset.asset &&
      row.pin.tag === asset.tag
  );
}
function reconnect(message) {
  throw Object.assign(new Error(message), { status: 409, code: 'extension_github_reconnect' });
}
function limited(until, time) {
  const seconds = Math.ceil((until - time) / 1000);
  const unit = seconds === 1 ? ' second' : ' seconds';
  fail('GitHub is limiting requests. Wait ' + seconds + unit + ' before trying again.');
}
async function bounded(response, max, session, now) {
  if (response.status === 301 || response.status === 308) {
    // The original repository selection no longer identifies this location.
    // Never follow or display the destination of a private repository move.
    response.body?.cancel().catch(() => {});
    reconnect('GitHub reported a permanent move. Check the repository URL and reconnect.');
  }
  if (
    response.status === 429 ||
    (response.status === 403 &&
      (response.headers.has('retry-after') ||
        response.headers.get('x-ratelimit-remaining') === '0'))
  ) {
    const time = now();
    const retry = response.headers.get('retry-after');
    const relative = /^\d+$/.test(retry) ? time + Number(retry) * 1000 : Date.parse(retry);
    const reset =
      response.headers.get('x-ratelimit-remaining') === '0'
        ? Number(response.headers.get('x-ratelimit-reset')) * 1000
        : 0;
    const deadline = Math.max(relative || 0, reset || 0);
    const until = Number.isSafeInteger(deadline) && deadline > time ? deadline : time + 60000;
    if (session) session.limitedUntil = until;
    limited(until, time);
  }
  if (response.status === 401 || response.status === 403 || response.status === 404)
    reconnect(
      'GitHub could not provide this repository or release. Check the URL and selected repository access, then reconnect.'
    );
  if (response.status !== 200 || Number(response.headers.get('content-length')) > max)
    fail('GitHub data unavailable or too large. Check access and try again.');
  const buffers = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > max) fail('GitHub response too large.');
    buffers.push(Buffer.from(chunk));
  }
  return Buffer.concat(buffers);
}
// Derive shortcuts from the currently installed digest only. Unapplied
// packages, another branch's pins and removed tools are not saved sources.
async function installedSources(db, scope, { includePin = false } = {}) {
  const filter = { license: scope.license, branch_id: scope.branchId };
  const rows = await db
    .collection('extension_installations')
    .find(
      { ...filter, enabled: true },
      { projection: { extensionId: 1, version: 1, packageDigest: 1 } }
    )
    .limit(500)
    .toArray();
  if (!rows.length) return [];
  const removed = new Set(
    (
      await db
        .collection('extension_namespaces')
        .find({ ...filter, 'lifecycle.installed': false }, { projection: { extensionId: 1 } })
        .toArray()
    ).map((row) => row.extensionId)
  );
  const active = new Map(
    rows
      .filter(
        (row) =>
          !removed.has(row.extensionId) &&
          /^[a-z][a-z0-9.-]{2,99}$/.test(row.extensionId) &&
          semver.valid(row.version) &&
          /^[a-f0-9]{64}$/.test(row.packageDigest)
      )
      .map((row) => [row.extensionId, row])
  );
  if (!active.size) return [];
  const pins = await db
    .collection('extension_release_pins')
    .find(
      { ...filter, packageDigest: { $in: [...active.values()].map((row) => row.packageDigest) } },
      {
        projection: {
          extensionId: 1,
          packageDigest: 1,
          'source.repository': 1,
          'source.id': 1,
          'source.version': 1,
          ...(includePin && {
            'source.assetId': 1,
            'source.sha256': 1,
            'source.asset': 1,
            'source.tag': 1,
          }),
        },
      }
    )
    .toArray();
  const sources = [];
  for (const { extensionId: id, packageDigest, source } of pins) {
    const row = active.get(id);
    if (
      !row ||
      row.packageDigest !== packageDigest ||
      source?.id !== id ||
      source.version !== row.version
    )
      continue;
    let repository;
    try {
      repository = review.repository('https://github.com/' + source.repository);
    } catch {
      continue;
    }
    sources.push({
      id,
      version: row.version,
      repository,
      packageDigest,
      ...(includePin && { pin: source }),
    });
  }
  return sources.sort((a, b) => a.id.localeCompare(b.id));
}
// An approved ZIP can arrive through another channel after this branch
// selected a repository group. Return only its fingerprint to the shop.
async function savedSelection(db, scope, target) {
  const source = await require('./extension-install-queue').readSource(
    db,
    scope,
    target.id,
    target.packageDigest
  );
  if (source && (source.reused !== undefined || source.companions !== undefined))
    return selectionDigest(source, target.packageDigest, source.reused, source.companions);
}

// Preserve existing reuse-only fingerprints while binding new selections
// to every release in this repository, including those awaiting staging.
function selectionDigest(asset, packageDigest, locks, companions) {
  const parts = [dependencies.lock(asset, packageDigest), locks];
  if (companions) parts.push(companions);
  return crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}
// These releases were selected together but have separate access decisions.
// A sibling may be staged after this target. Resolve its verified package
// from this branch only, without inheriting another package's approval.
async function stagedSelection(db, branch, target, companions, reused) {
  if (!Array.isArray(companions) || !companions.length || companions.length + reused.length >= 50)
    throw Error('invalid_selection');
  const pins = await db
    .collection('extension_release_pins')
    .find(
      {
        ...branch,
        $or: companions.map((item) => ({
          extensionId: item.id,
          'source.assetId': item.assetId,
          'source.sha256': item.sha256,
        })),
      },
      {
        projection: {
          extensionId: 1,
          packageDigest: 1,
          'source.id': 1,
          'source.tag': 1,
          'source.asset': 1,
          'source.assetId': 1,
          'source.repository': 1,
          'source.version': 1,
          'source.sha256': 1,
        },
      }
    )
    .limit(companions.length + 1)
    .toArray();
  const group = dependencies.lock(target.source, target.packageDigest);
  for (const item of reused)
    Object.assign(group.extensions, dependencies.lock(item, item.packageDigest).extensions);
  for (const item of companions) {
    const matches = pins.filter((pin) => pin.extensionId === item.id);
    const pin = matches[0];
    if (
      matches.length !== 1 ||
      item.repository !== target.source.repository ||
      pin.source.id !== item.id ||
      pin.source.repository !== item.repository ||
      pin.source.tag !== item.tag ||
      pin.source.asset !== item.asset ||
      pin.source.version !== item.version ||
      pin.source.assetId !== item.assetId ||
      pin.source.sha256 !== item.sha256 ||
      (item.lockedDigest && pin.packageDigest !== item.lockedDigest)
    )
      throw Error('missing_selection');
    Object.assign(group.extensions, dependencies.lock(item, pin.packageDigest).extensions);
  }
  if (Object.keys(group.extensions).length !== 1 + companions.length + reused.length)
    throw Error('invalid_selection');
  return dependencies.parse(group).filter((item) => item.id !== target.extensionId);
}
async function checkSelection(db, scope, target, expected, config, deferUntilCommit = false) {
  const access = require('./extension-access');
  const { id, packageDigest } = target;
  function changed() {
    throw Object.assign(
      new Error('Repository selection changed. Refresh releases and review access again.'),
      {
        code: 'extension_github_selection_changed',
        status: 409,
      }
    );
  }
  try {
    const filter = access.key(scope, target);
    const pin = await db.collection('extension_release_pins').findOne({ ...filter, packageDigest });
    const locks = pin?.source?.reused;
    const companions = pin?.source?.companions;
    if (locks === undefined && companions === undefined && expected === undefined) return;
    if (
      (!locks && !companions) ||
      expected !== selectionDigest(pin.source, packageDigest, locks, companions)
    )
      changed();
    const branch = { license: filter.license, branch_id: filter.branch_id };
    const reused = locks ? dependencies.parse(locks) : [];
    const entries = companions
      ? await stagedSelection(db, branch, pin, companions, reused)
      : reused;
    if (
      entries.some(
        (item) => item.id === id || !item.packageDigest || item.repository !== pin.source.repository
      )
    )
      changed();
    const installed = !reused.length
      ? []
      : await installedSources(
          db,
          { license: filter.license, branchId: filter.branch_id },
          { includePin: true }
        );
    const rows = await db
      .collection('extension_installations')
      .find(
        { ...branch, extensionId: { $in: entries.map((item) => item.id) } },
        {
          projection: {
            extensionId: 1,
            enabled: 1,
            packageDigest: 1,
            accessConsent: 1,
            quarantinedDigests: 1,
          },
        }
      )
      .limit(entries.length + 1)
      .toArray();
    if (new Set(rows.map((row) => row.extensionId)).size !== rows.length) changed();
    const pendingIds = companions?.map((item) => item.id) || [];
    const activation = require('./extension-activation');
    let namespaces = [];
    if (pendingIds.length) {
      // The active version is host-wide. Check retained data for every branch
      // without returning branch names, payment details or business records.
      const selection = { $in: pendingIds };
      if (await activation.checkoutPending(db, selection))
        throw Object.assign(
          new Error(
            'Resolve pending payments before applying this selection. Do not charge again.'
          ),
          { code: 'extension_activation_checkout_pending', status: 409 }
        );
      const states = db.collection('extension_namespaces');
      if (
        await states.findOne(
          { extensionId: selection, pending: { $exists: true, $nin: [null, false] } },
          { projection: { _id: 1 } }
        )
      )
        changed();
      if (deferUntilCommit)
        namespaces = await states
          .find(
            { extensionId: selection, 'data.version': { $exists: true } },
            { projection: { _id: 0, extensionId: 1, 'data.version': 1 } }
          )
          .toArray();
    }
    function validate() {
      try {
        const path = require('node:path');
        const fs = require('node:fs');
        const decisions = review.approvals();
        for (const item of entries) {
          const row = rows.find((r) => r.extensionId === item.id);
          const active = reused.some((entry) => entry.id === item.id);
          if (review.quarantined(config.root, row, item)) changed();
          if (
            active &&
            (!row?.enabled ||
              row.packageDigest !== item.packageDigest ||
              !installedMatch(installed, item, item.packageDigest))
          )
            changed();
          const directory = path.join(config.root, item.id);
          if (
            fs.lstatSync(directory).isSymbolicLink() ||
            fs.lstatSync(path.join(directory, 'versions')).isSymbolicLink() ||
            fs.existsSync(path.join(directory, 'activation.pending.json'))
          )
            changed();
          if (active) {
            const pointer = require('../../../src/extension-file').readExtensionFile(
              path.join(directory, 'current'),
              100
            );
            if (pointer.toString('utf8').trim() !== item.version) changed();
          }
          config.checkPinnedHost?.(config.root, item);
          if (deferUntilCommit) {
            const verified = require('./extension-package-loader').loadVerifiedDirectory(
              path.join(directory, 'versions', item.version),
              config.publicKey
            );
            if (!active)
              activation.assertStateCompatibility(
                namespaces.filter((row) => row.extensionId === item.id),
                verified.descriptor
              );
            if (
              verified.packageDigest !== item.packageDigest ||
              verified.descriptor.id !== item.id ||
              verified.descriptor.version !== item.version ||
              (active &&
                verified.descriptor.accessPolicy &&
                !access.valid(
                  { ...verified.descriptor, packageDigest: item.packageDigest },
                  row.accessConsent
                ))
            )
              changed();
          }
          if (active && row.accessConsent && access.approvedDigest(row) !== item.packageDigest)
            changed();
          const decision = review.verdict(decisions, item);
          if (
            decision.status !== 'approved' ||
            decision.id !== item.id ||
            decision.version !== item.version
          )
            changed();
          review.assertApprovedPackage(config.root, item);
        }
      } catch (error) {
        if (error.code === 'extension_host_mismatch') throw error;
        changed();
      }
    }
    if (deferUntilCommit) return validate;
    validate();
    return expected;
  } catch (error) {
    if (
      error.code === 'extension_activation_checkout_pending' ||
      error.code === 'extension_host_mismatch'
    )
      throw error;
    if (error.message === 'missing_selection')
      throw Object.assign(
        new Error(
          'Repository selection changed. Verify every package in this repository before applying the update.'
        ),
        { status: 409, code: 'extension_github_selection_changed' }
      );
    changed();
  }
}
function createSource({
  clientId = process.env.POSNIC_EXTENSIONS_GITHUB_CLIENT_ID,
  appSlug = process.env.POSNIC_EXTENSIONS_GITHUB_APP_SLUG,
  fetcher = fetch,
  now = Date.now,
  reviews = review.approvals,
} = {}) {
  const sessions = new Map();
  const starting = new Set();
  const configured = typeof clientId === 'string' && /^Iv[0-9A-Za-z]{12,40}$/.test(clientId);
  const slug =
    configured && typeof appSlug === 'string' && /^[a-z0-9][a-z0-9-]{0,99}$/.test(appSlug)
      ? appSlug
      : undefined;
  function deadline(session, ms) {
    const timeout = AbortSignal.timeout(ms);
    return session ? AbortSignal.any([session.controller.signal, timeout]) : timeout;
  }
  async function json(url, options, session) {
    const response = await fetcher(url, {
      ...options,
      redirect: url.startsWith('https://api.github.com/repos/') ? 'manual' : 'error',
      signal: deadline(session, 15000),
    });
    return JSON.parse(await bounded(response, 2000000, session, now));
  }
  function oauth(endpoint, body, session) {
    return json(
      'https://github.com/login/' + endpoint,
      {
        method: 'POST',
        headers: { Accept: 'application/json' },
        body: new URLSearchParams({ client_id: clientId, ...body }),
      },
      session
    );
  }
  function forget(key) {
    const session = sessions.get(key);
    if (session) {
      clearTimeout(session.timer);
      sessions.delete(key);
      session.controller.abort();
      delete session.token;
      delete session.device;
    }
  }
  function check(key, s) {
    if (sessions.get(key) !== s || s.expires <= now()) {
      if (sessions.get(key) === s) forget(key);
      reconnect('Connection expired. Connect again.');
    }
  }
  // A user token only sees private repositories accessible to both the
  // signed-in user and the app. Check the installation on that exact account.
  // Never return installation details or unrelated accounts to the shop.
  async function verifyInstallation(key, s) {
    if (!appSlug) return; // Existing client-ID-only hosts have no configured app identity.
    const reject = () =>
      reconnect(
        'Check the configured GitHub App. Select only the required repositories and grant read-only Contents and metadata, then reconnect.'
      );
    if (!slug) reject();
    const options = {
      headers: { Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + s.token },
    };
    const repo = await json('https://api.github.com/repos/' + s.repo, options, s);
    check(key, s);
    if (
      repo?.full_name?.toLowerCase() !== s.repo ||
      typeof repo.private !== 'boolean' ||
      !Number.isSafeInteger(repo.id) ||
      repo.id <= 0
    )
      reject();
    // Repository replacement or visibility changes require fresh consent.
    if (
      s.identity &&
      (s.identity.repoId !== repo.id || (s.identity.installationId !== null) !== repo.private)
    )
      reject();
    let installationId = null;
    if (repo.private) {
      const owner = repo.owner?.id;
      if (!Number.isSafeInteger(owner) || owner <= 0) reject();
      for (let page = 1; page <= 10; page++) {
        const batch = await json(
          'https://api.github.com/user/installations?per_page=100&page=' + page,
          options,
          s
        );
        check(key, s);
        if (!Array.isArray(batch?.installations) || batch.installations.length > 100) reject();
        const found = batch.installations.filter((item) => item?.account?.id === owner);
        if (found.length) {
          const [item] = found;
          const permissions = item.permissions;
          if (
            found.length !== 1 ||
            item.app_slug !== slug ||
            item.suspended_at !== null ||
            item.repository_selection !== 'selected' ||
            !Number.isSafeInteger(item.id) ||
            item.id <= 0 ||
            permissions?.contents !== 'read' ||
            permissions.metadata !== 'read' ||
            Object.keys(permissions).some((name) => !['contents', 'metadata'].includes(name))
          )
            reject();
          installationId = item.id;
          break;
        }
        if (batch.installations.length < 100 || batch.total_count <= page * 100) break;
      }
      if (!installationId || (s.identity && s.identity.installationId !== installationId)) reject();
      // The installation can stay active while an owner removes just this
      // repository. Never cache membership across listing, download or staging.
      let selected = false;
      for (let page = 1; page <= 10; page++) {
        const batch = await json(
          'https://api.github.com/user/installations/' +
            installationId +
            '/repositories?per_page=100&page=' +
            page,
          options,
          s
        );
        check(key, s);
        if (!Array.isArray(batch?.repositories) || batch.repositories.length > 100) reject();
        const item = batch.repositories.find((entry) => entry?.id === repo.id);
        if (item) {
          if (
            item.private !== true ||
            item.owner?.id !== owner ||
            typeof item.full_name !== 'string' ||
            item.full_name.toLowerCase() !== s.repo
          )
            reject();
          selected = true;
          break;
        }
        if (batch.repositories.length < 100 || batch.total_count <= page * 100) break;
      }
      if (!selected) reject();
    }
    s.identity = { repoId: repo.id, installationId };
  }
  async function publishedFiles(key, s, tag, ids, changed = fail) {
    const base = 'https://api.github.com/repos/' + s.repo + '/releases';
    const options = {
      headers: { Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + s.token },
    };
    const pins = s.manifest
      ? dependencies
          .parse(s.manifest)
          .filter(
            (dep) =>
              dep.repository === s.repo &&
              dep.tag === tag &&
              ids.has(dep.assetId) &&
              review.isPilot(dep.version)
          )
      : [];
    const pilot = pins.length > 0;
    if (pilot) {
      const repo = await json('https://api.github.com/repos/' + s.repo, options, s);
      check(key, s);
      if (
        repo?.private !== true ||
        repo.full_name?.toLowerCase() !== s.repo ||
        new Set(pins.map((dep) => dep.assetId)).size !== ids.size
      )
        changed('Pilot releases require a private repository and exact locks.');
    }
    const release = await json(base + '/tags/' + encodeURIComponent(tag), options, s);
    check(key, s);
    if (
      !review.publishedRelease(release) ||
      release.tag_name !== tag ||
      release.prerelease !== pilot
    )
      changed('The selected GitHub release is no longer available.');
    const assets = release.assets.filter((file) => ids.has(file?.id));
    if (assets.length !== ids.size || new Set(assets.map((file) => file.id)).size !== ids.size)
      changed('The selected GitHub release files changed. Review the release again.');
    return { tag_name: tag, assets, draft: false, prerelease: pilot };
  }
  async function listAssets(key, s) {
    const base = 'https://api.github.com/repos/' + s.repo + '/releases';
    const options = {
      headers: { Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + s.token },
    };
    const requested = s.manifest
      ? dependencies.parse(s.manifest).filter((dep) => dep.repository === s.repo)
      : [];
    const tags = new Map();
    for (const dep of requested) {
      if (!dep.sha256) continue;
      if (!tags.has(dep.tag)) tags.set(dep.tag, new Set());
      tags.get(dep.tag).add(dep.assetId);
    }
    // A lock identifies a published release even after it ages out of browse results.
    // Keep ranges on the recent feed and never substitute a feed entry for a failed lock.
    const pinned = [];
    for (const [tag, ids] of tags) {
      pinned.push(await publishedFiles(key, s, tag, ids));
    }
    const browse = !s.manifest || requested.some((dep) => !dep.sha256);
    const releases = browse ? await json(base + '?per_page=20', options, s) : [];
    check(key, s);
    const records = reviews();
    const recent = review.releases(s.repo, releases, records);
    if (!s.manifest) {
      if (recent.length) return { assets: recent };
      // Describe only the visible feed. Never expose draft names or assets.
      const published = releases.filter(review.publishedRelease);
      const emptyReason = !published.length
        ? 'unpublished'
        : published.every((release) => release.prerelease)
          ? 'prerelease'
          : 'no-zip';
      return { assets: recent, emptyReason };
    }
    // A filename is enough to warn, never enough to infer identity or version.
    // Keep notices out of the session's stageable asset list.
    const names = new Set(requested.filter((dep) => !dep.sha256).map((dep) => dep.asset));
    const warnings = recent
      .filter((a) => a.status !== 'approved' && names.has(a.asset))
      .map(({ tag, asset, status }) => ({ tag, asset, status }));
    const locked = review.releases(s.repo, pinned, records, { locked: true });
    if (locked.some((asset) => asset.status !== 'approved'))
      fail(
        'Posnic approval for a locked release is missing or withdrawn. Installation is blocked.'
      );
    try {
      const assets = dependencies.resolve(s.manifest, s.repo, recent, locked);
      if (
        assets.some((a) => a.lockedDigest && a.packageDigest && a.lockedDigest !== a.packageDigest)
      )
        fail('Locked package identity changed. Check the version lock before downloading.');
      return { assets, warnings };
    } catch (error) {
      if (error.code !== 'extension_manifest_invalid') throw error;
      if (warnings.length) return { assets: [], warnings, unresolved: true };
      fail(
        'No unique approved match for the manifest. Check the requested versions and release files.'
      );
    }
  }
  async function confirmLogin(key, session, revalidate) {
    if (!revalidate) return;
    try {
      await revalidate();
    } catch {
      if (session && sessions.get(key) === session) forget(key);
      reconnect('Access changed. Sign in and reconnect GitHub.');
    }
    if (session) check(key, session);
  }

  async function run(
    key,
    input,
    config,
    installed = async () => [],
    history = async () => [],
    revalidate
  ) {
    async function current(update, repo) {
      if (!update) return;
      const row = (await installed()).find(
        (item) =>
          item.id === update.id &&
          item.packageDigest === update.packageDigest &&
          item.repository === repo
      );
      if (!row) fail('The installed source changed. Reopen Extensions and check again.');
      return row;
    }
    if (!configured) fail('GitHub App is not configured for this host.');
    const action = input?.action;
    if (action === 'start') {
      const repo = review.repository(input.repository);
      const update = await current(input.update, repo);
      if (input.manifest !== undefined) {
        let entries;
        try {
          entries = dependencies.parse(input.manifest);
        } catch (error) {
          // Only surface fixed local validation messages, never provider errors.
          if (error.code === 'extension_manifest_invalid') fail(error.message);
          throw error;
        }
        if (!entries.some((dep) => dep.repository === repo))
          fail('The manifest does not include this repository.');
      }
      const codes = await oauth('device/code', {});
      if (
        !codes.device_code ||
        !/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(codes.user_code) ||
        !(codes.expires_in > 0)
      )
        fail('Unable to start GitHub authorization.');
      await confirmLogin(key, null, revalidate);
      const ref = crypto.randomUUID();
      const interval = Math.max(5, Number(codes.interval) || 5) * 1000;
      const ttl = Math.min(900, codes.expires_in) * 1000;
      const s = {
        repo,
        update,
        ref,
        interval,
        controller: new AbortController(),
        device: codes.device_code,
        next: now() + interval,
        expires: now() + ttl,
      };
      forget(key);
      s.timer = setTimeout(() => forget(key), ttl).unref();
      s.manifest = input.manifest;
      sessions.set(key, s);
      return { ref, code: codes.user_code, retry: interval, expiresInMs: ttl };
    }
    const s = sessions.get(key);
    if (!s || input.ref !== s.ref) reconnect('Connect to GitHub again.');
    check(key, s);
    if (action === 'disconnect') {
      forget(key);
      return { disconnected: true };
    }
    if (s.busy) fail('Wait for the current operation.');
    const time = now();
    if (s.limitedUntil > time) limited(s.limitedUntil, time);
    s.busy = true;
    try {
      if (action === 'list') {
        if (!s.token) {
          if (now() < s.next) return { retry: s.next - now() };
          // Preserve the poll interval even when the transport fails before a reply.
          s.next = now() + s.interval;
          const result = await oauth(
            'oauth/access_token',
            {
              device_code: s.device,
              grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
            },
            s
          );
          check(key, s);
          if (['authorization_pending', 'slow_down'].includes(result.error)) {
            if (result.error === 'slow_down') s.interval += 5000;
            s.next = now() + s.interval;
            return { retry: s.interval };
          }
          if (!result.access_token) {
            forget(key);
            reconnect('GitHub authorization declined or expired. Connect again.');
          }
          await confirmLogin(key, s, revalidate);
          s.token = result.access_token;
          delete s.device;
        }
        s.assets = [];
        await verifyInstallation(key, s);
        const { assets, warnings, unresolved, emptyReason } = await listAssets(key, s);
        const update = await current(s.update, s.repo);
        const ids = [...new Set(assets.filter((a) => a.status === 'approved').map((a) => a.id))];
        const rows = ids.length ? await history(ids) : [];
        const local = !update && s.manifest && ids.length ? await installed() : [];
        await confirmLogin(key, s, revalidate);
        check(key, s);
        // Keep the complete repository selection even for a single-product update view.
        const visible = update
          ? assets
              .filter((a) => a.status !== 'approved' || a.id === update.id)
              .map((a) => {
                if (a.status !== 'approved') return a;
                const delta = semver.compare(a.version, update.version);
                return {
                  ...a,
                  installedVersion: update.version,
                  change: delta > 0 ? 'newer' : delta === 0 ? 'current' : 'older',
                };
              })
          : assets;
        const listed = visible.map((asset) =>
          asset.status === 'approved' &&
          rows.some((row) => review.quarantined(config?.root, row, asset))
            ? { ...asset, status: 'quarantined' }
            : asset
        );
        // Resolve ranges first. Only reuse the exact selected release, never
        // an older installed version that also happens to satisfy the range.
        for (const asset of listed) {
          if (asset.status !== 'approved' || !local.length) continue;
          const match = installedMatch(local, asset, asset.lockedDigest);
          if (!match) continue;
          const loaded = require('./extension-runtime').get(asset.id);
          if (loaded?.packageDigest !== match.packageDigest || !loaded.assertRelease) continue;
          if (rows.some((row) => review.quarantined(config?.root, row, match))) {
            asset.status = 'quarantined';
            continue;
          }
          loaded.assertRelease();
          asset.installedLock = dependencies.lock(asset, match.packageDigest);
        }
        // Publish the session selection only after all installed releases
        // have passed their current execution review.
        s.selection = s.manifest ? assets : undefined;
        s.assets = listed;
        return {
          assets: s.assets,
          ...(emptyReason && { emptyReason }),
          ...(warnings?.length && { warnings }),
          ...(unresolved && { unresolved }),
        };
      }
      const asset = s.assets?.find((a) => a.assetId === input.assetId);
      if (
        action !== 'stage' ||
        !asset ||
        asset.status !== 'approved' ||
        input.sha256 !== asset.sha256
      )
        fail('Only a reviewed release can be installed.');
      if (asset.installedLock) fail('This locked release is already installed. Refresh releases.');
      if (s.update && asset.change !== 'newer')
        fail('Choose a newer approved release. Use Recovery to restore a previous version.');
      await current(s.update, s.repo);
      const selection = s.selection || [asset];
      const reused = selection.filter((item) => item.installedLock);
      // A conflict invalidates the entire selection, including any sibling
      // locks. Keep the read-only connection so the operator can refresh.
      function selectionChanged(message) {
        s.assets = [];
        s.selection = undefined;
        throw Object.assign(
          new Error(
            message
              ? message + ' Refresh releases.'
              : 'An installed package or its approval changed. Refresh releases to review the current selection.'
          ),
          { status: 409, code: 'extension_github_selection_changed' }
        );
      }
      async function checkInstalledSelection() {
        if (!reused.length) return;
        const rows = await installed();
        check(key, s);
        for (const item of reused) {
          const digest = item.installedLock.extensions[item.id].packageDigest;
          const loaded = require('./extension-runtime').get(item.id);
          if (installedMatch(rows, item, digest) && loaded?.packageDigest === digest) {
            try {
              loaded.assertRelease();
              continue;
            } catch {
              /* require a fresh selection without exposing internal details */
            }
          }
          selectionChanged();
        }
      }
      async function assertNotQuarantined(verifiedDigest) {
        const rows = await history(selection.map((item) => item.id));
        for (const item of selection) {
          const packageDigest =
            item.id === asset.id && verifiedDigest
              ? verifiedDigest
              : item.packageDigest ||
                item.lockedDigest ||
                item.installedLock?.extensions[item.id].packageDigest;
          if (
            rows.some((row) => review.quarantined(config?.root, row, { ...item, packageDigest }))
          ) {
            if (item.installedLock) selectionChanged();
            selectionChanged('A selected release was rolled back in this branch.');
          }
        }
      }
      await assertNotQuarantined();
      function recheck() {
        check(key, s);
        const records = reviews();
        for (const item of selection) {
          const current = review.verdict(records, item);
          if (
            current.status !== 'approved' ||
            current.id !== item.id ||
            current.version !== item.version ||
            current.packageDigest !== item.packageDigest
          ) {
            if (item.installedLock) selectionChanged();
            selectionChanged('Approval changed. Installation blocked.');
          }
        }
      }
      recheck();
      await verifyInstallation(key, s);
      recheck();
      // Never start a pilot download using only the earlier browsing result.
      if (review.isPilot(asset.version)) {
        await publishedFiles(key, s, asset.tag, new Set([asset.assetId]), selectionChanged);
        recheck();
      }
      await checkInstalledSelection();
      recheck();
      const url = 'https://api.github.com/repos/' + s.repo + '/releases/assets/' + asset.assetId;
      const opts = { redirect: 'manual', signal: deadline(s, 60000) };
      let response = await fetcher(url, {
        ...opts,
        headers: { Accept: 'application/octet-stream', Authorization: 'Bearer ' + s.token },
      });
      recheck();
      if (response.status === 302) {
        const target = new URL(response.headers.get('location'));
        if (
          target.origin !== 'https://release-assets.githubusercontent.com' ||
          target.username ||
          target.password
        )
          fail('Unexpected release location.');
        response = await fetcher(target.href, { ...opts, redirect: 'error' });
      }
      check(key, s);
      const bytes = await bounded(response, MAX_ARCHIVE_BYTES, s, now);
      recheck();
      if (crypto.createHash('sha256').update(bytes).digest('hex') !== asset.sha256)
        selectionChanged('Release changed. Installation blocked.');
      const verified = await readExtensionArchive(bytes, {
        publicKey: config.publicKey,
        capabilities: require('./extension-runtime').capabilities,
      });
      if (
        verified.metadata.id !== asset.id ||
        verified.metadata.version !== asset.version ||
        (asset.packageDigest && asset.packageDigest !== verified.packageDigest) ||
        !verified.metadata.accessPolicy
      )
        selectionChanged('Package identity or access declaration is invalid.');
      await assertNotQuarantined(verified.packageDigest);
      recheck();
      if (asset.lockedDigest && asset.lockedDigest !== verified.packageDigest)
        selectionChanged('Locked package identity changed.');
      // A redirect can outlive a publication. Recheck the whole resolved manifest,
      // grouping files by tag and checking the downloaded ZIP's tag last.
      const groups = new Map();
      for (const item of selection) {
        if (!groups.has(item.tag)) groups.set(item.tag, []);
        groups.get(item.tag).push(item);
      }
      const tags = [...groups.keys()].filter((tag) => tag !== asset.tag);
      for (const tag of [...tags, asset.tag]) {
        const items = groups.get(tag);
        const ids = new Set(items.map((item) => item.assetId));
        const release = await publishedFiles(key, s, tag, ids, selectionChanged);
        recheck();
        for (const item of items) {
          const file = release.assets.find((entry) => entry.id === item.assetId);
          if (
            file.state !== 'uploaded' ||
            file.name !== item.asset ||
            !Number.isSafeInteger(file.size) ||
            file.size <= 0 ||
            file.size > MAX_ARCHIVE_BYTES ||
            (item.assetId === asset.assetId && file.size !== bytes.length) ||
            file.digest !== 'sha256:' + item.sha256
          )
            selectionChanged('Release changed. Installation blocked.');
        }
      }
      await current(s.update, s.repo);
      await assertNotQuarantined(verified.packageDigest);
      await verifyInstallation(key, s);
      recheck();
      await confirmLogin(key, s, revalidate);
      await checkInstalledSelection();
      recheck();
      const lockfile = dependencies.lock(asset, verified.packageDigest);
      const reusedLocks = reused.length
        ? {
            schemaVersion: 1,
            extensions: Object.fromEntries(
              reused.map((item) => [item.id, item.installedLock.extensions[item.id]])
            ),
          }
        : undefined;
      const companions = selection
        .filter((item) => item.id !== asset.id && !item.installedLock)
        .map(({ id, version, repository, tag, asset, assetId, sha256, lockedDigest }) => ({
          id,
          version,
          repository,
          tag,
          asset,
          assetId,
          sha256,
          ...(lockedDigest && { lockedDigest }),
        }));
      const staged = await stageExtensionArchive(bytes, config);
      await current(s.update, s.repo);
      await confirmLogin(key, s, revalidate);
      await checkInstalledSelection();
      recheck();
      return {
        id: staged.id,
        version: staged.version,
        packageDigest: staged.packageDigest,
        accessReview: staged.accessReview,
        ...((reusedLocks || companions.length) && {
          selectionDigest: selectionDigest(
            asset,
            staged.packageDigest,
            reusedLocks,
            companions.length ? companions : undefined
          ),
        }),
        source: Object.fromEntries(
          Object.entries({
            ...asset,
            ...(reusedLocks && { reused: reusedLocks }),
            ...(companions.length && { companions }),
          }).filter(([key]) => !['installedVersion', 'change'].includes(key))
        ),
        lockfile,
      };
    } catch (error) {
      if (error.code === 'extension_github_reconnect') {
        if (sessions.get(key) === s) forget(key);
      } else if (s.controller.signal.aborted) {
        reconnect('GitHub connection closed. Connect again.');
      }
      throw error;
    } finally {
      s.busy = false;
    }
  }
  return {
    configured,
    appSlug: slug,
    async confirm(key, ref, revalidate) {
      const session = sessions.get(key);
      if (!session || session.ref !== ref || typeof revalidate !== 'function')
        reconnect('Connect to GitHub again.');
      check(key, session);
      await confirmLogin(key, session, revalidate);
    },
    run: async (key, input, ...args) => {
      const opening = input?.action === 'start';
      if (opening) {
        // Reserve before the first await, including any installed-source lookup.
        if (starting.has(key)) fail('GitHub authorization is already starting. Try again shortly.');
        if (sessions.size + starting.size >= 100 && !sessions.has(key))
          fail('Too many active connections. Try later.');
        starting.add(key);
      }
      try {
        return await run(key, input, ...args);
      } catch (e) {
        if (
          e.code === 'extension_github_reconnect' ||
          e.code === 'extension_github_selection_changed'
        )
          throw e;
        const known = e.code === 'extension_github_error';
        const message = known
          ? e.message
          : 'Could not verify this GitHub release. Check repository access and package compatibility.';
        // The device code was consumed even if a later release lookup failed.
        // Never reveal another session's state or forward a provider error body.
        const session = sessions.get(key);
        if (input?.action === 'list' && session?.token && session.ref === input.ref) {
          check(key, session);
          throw Object.assign(new Error(message), {
            status: 409,
            code: 'extension_github_list_retry',
          });
        }
        fail(message);
      } finally {
        if (opening) starting.delete(key);
      }
    },
  };
}
module.exports = { createSource, installedSources, checkSelection, savedSelection };
