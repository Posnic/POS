'use strict';
const crypto = require('node:crypto');
const review = require('./extension-release-review');
const dependencies = require('./extension-dependencies');
const { MAX_ARCHIVE_BYTES, readExtensionArchive } = require('./extension-archive');
const { stageExtensionArchive } = require('./extension-installation');

function fail(message) {
  throw Object.assign(new Error(message), { status: 409, code: 'extension_github_error' });
}
async function bounded(response, max) {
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
function createSource({
  clientId = process.env.POSNIC_EXTENSIONS_GITHUB_CLIENT_ID,
  fetcher = fetch,
  now = Date.now,
  reviews = review.approvals,
} = {}) {
  const sessions = new Map();
  const configured = typeof clientId === 'string' && /^Iv[0-9A-Za-z]{12,40}$/.test(clientId);
  async function json(url, options) {
    const response = await fetcher(url, {
      ...options,
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
    return JSON.parse(await bounded(response, 2000000));
  }
  function oauth(endpoint, body) {
    return json('https://github.com/login/' + endpoint, {
      method: 'POST',
      headers: { Accept: 'application/json' },
      body: new URLSearchParams({ client_id: clientId, ...body }),
    });
  }
  function forget(key) {
    const session = sessions.get(key);
    if (session) {
      clearTimeout(session.timer);
      sessions.delete(key);
    }
  }
  function check(key, s) {
    if (sessions.get(key) !== s || s.expires <= now()) fail('Connection expired. Connect again.');
  }
  async function run(key, input, config) {
    if (!configured) fail('GitHub App is not configured for this host.');
    const action = input?.action;
    if (action === 'start') {
      const repo = review.repository(input.repository);
      if (
        input.manifest !== undefined &&
        !dependencies.parse(input.manifest).some((dep) => dep.repository === repo)
      )
        fail('The manifest does not include this repository.');
      if (sessions.size >= 100) fail('Too many active connections. Try later.');
      const codes = await oauth('device/code', {});
      if (
        !codes.device_code ||
        !/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(codes.user_code) ||
        !(codes.expires_in > 0)
      )
        fail('Unable to start GitHub authorization.');
      const ref = crypto.randomUUID();
      const interval = Math.max(5, Number(codes.interval) || 5) * 1000;
      const ttl = Math.min(900, codes.expires_in) * 1000;
      const s = {
        repo,
        ref,
        interval,
        device: codes.device_code,
        next: now() + interval,
        expires: now() + ttl,
      };
      forget(key);
      s.timer = setTimeout(() => forget(key), ttl).unref();
      s.manifest = input.manifest;
      sessions.set(key, s);
      return { ref, code: codes.user_code, retry: interval };
    }
    const s = sessions.get(key);
    if (!s || input.ref !== s.ref) fail('Connect to GitHub again.');
    check(key, s);
    if (action === 'disconnect') {
      forget(key);
      return { disconnected: true };
    }
    if (s.busy) fail('Wait for the current operation.');
    s.busy = true;
    try {
      if (action === 'list') {
        if (!s.token) {
          if (now() < s.next) return { retry: s.next - now() };
          const result = await oauth('oauth/access_token', {
            device_code: s.device,
            grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
          });
          check(key, s);
          if (['authorization_pending', 'slow_down'].includes(result.error)) {
            if (result.error === 'slow_down') s.interval += 5000;
            s.next = now() + s.interval;
            return { retry: s.interval };
          }
          if (!result.access_token) {
            forget(key);
            fail('GitHub authorization declined or expired.');
          }
          s.token = result.access_token;
          delete s.device;
        }
        const releases = await json(
          'https://api.github.com/repos/' + s.repo + '/releases?per_page=20',
          { headers: { Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + s.token } }
        );
        check(key, s);
        s.assets = [];
        const recent = review.releases(s.repo, releases, reviews());
        s.assets = s.manifest ? dependencies.resolve(s.manifest, s.repo, recent) : recent;
        return { assets: s.assets };
      }
      const asset = s.assets?.find((a) => a.assetId === input.assetId);
      if (
        action !== 'stage' ||
        !asset ||
        asset.status !== 'approved' ||
        input.sha256 !== asset.sha256
      )
        fail('Only a reviewed release can be installed.');
      function recheck() {
        check(key, s);
        const current = review.verdict(reviews(), asset);
        if (
          current.status !== 'approved' ||
          current.id !== asset.id ||
          current.version !== asset.version
        )
          fail('Approval changed. Refresh releases.');
      }
      recheck();
      const url = 'https://api.github.com/repos/' + s.repo + '/releases/assets/' + asset.assetId;
      const opts = { redirect: 'manual', signal: AbortSignal.timeout(60000) };
      let response = await fetcher(url, {
        ...opts,
        headers: { Accept: 'application/octet-stream', Authorization: 'Bearer ' + s.token },
      });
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
      const bytes = await bounded(response, MAX_ARCHIVE_BYTES);
      if (crypto.createHash('sha256').update(bytes).digest('hex') !== asset.sha256)
        fail('Release changed. Installation blocked.');
      const verified = await readExtensionArchive(bytes, {
        publicKey: config.publicKey,
        capabilities: require('./extension-runtime').capabilities,
      });
      if (
        verified.metadata.id !== asset.id ||
        verified.metadata.version !== asset.version ||
        !verified.metadata.accessPolicy
      )
        fail('Package identity or access declaration is invalid.');
      recheck();
      if (asset.lockedDigest && asset.lockedDigest !== verified.packageDigest)
        fail('Locked package identity changed.');
      const lockfile = dependencies.lock(asset, verified.packageDigest);
      const staged = await stageExtensionArchive(bytes, config);
      recheck();
      return {
        id: staged.id,
        version: staged.version,
        packageDigest: staged.packageDigest,
        accessReview: staged.accessReview,
        source: asset,
        lockfile,
      };
    } finally {
      s.busy = false;
    }
  }
  return {
    configured,
    run: async (...args) => {
      try {
        return await run(...args);
      } catch (e) {
        if (e.code === 'extension_github_error') throw e;
        fail(
          'Could not verify this GitHub release. Check repository access and package compatibility.'
        );
      }
    },
  };
}
module.exports = { createSource };
