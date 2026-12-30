'use strict';
// A publisher-signed catalogue. URLs from the renderer are never accepted.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const semver = (() => { try { return require('semver'); } catch (_) { return require('../api/node_modules/semver'); } })();
const fail = message => { throw Object.assign(new Error(message), {status:409}); };
function httpsUrl(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) fail('Invalid update URL.');
  return url.href;
}
async function download(url, limit, fetcher = fetch, authorization) {
  const target = httpsUrl(url);
  const headers = {};
  if (authorization) {
    const base = new URL(httpsUrl(authorization.url));
    const destination = new URL(target);
    const catalogue = '/v1/extension-releases/catalogue';
    const releaseRoute = /^\/v1\/extension-releases\/[a-z][a-z0-9.-]{2,99}\/[a-f0-9]{64}\/(?:bundle|recovery)$/;
    if (base.pathname !== catalogue || base.search || destination.origin !== base.origin ||
        destination.search || (destination.pathname !== catalogue && !releaseRoute.test(destination.pathname)))
      fail('Private extension download must use the authorized cloud connection.');
    const token = authorization.token;
    if (typeof token !== 'string' || !/^[A-Za-z0-9._~+\/-]{1,512}={0,2}$/.test(token))
      fail('Invalid device credentials. Reconnect this shop.');
    headers.authorization = 'Bearer ' + token;
  }
  const response = await fetcher(target, {headers, redirect:'error', signal:AbortSignal.timeout(60000)});
  if (!response.ok) fail('The update server is unavailable. Please try again later.');
  if (Number(response.headers.get('content-length')) > limit) fail('Update exceeds the download limit.');
  const chunks = []; let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) fail('Update exceeds the download limit.');
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}
function verify(envelope, publicKey, now = Date.now()) {
  // Each private release is independently signed. The gateway may filter the
  // shelf by entitlement without holding the publisher's signing key.
  if (envelope && Array.isArray(envelope.catalogues)) {
    if (envelope.catalogues.length > 500) fail('Too many extension catalogues.');
    const combined = {schemaVersion:1, extensions:[], appReleases:[]};
    const ids = new Set();
    for (const signed of envelope.catalogues) {
      if (signed.catalogues) fail('Nested extension catalogues are invalid.');
      const data = verify(signed, publicKey, now);
      for (const entry of data.extensions) {
        if (ids.has(entry.id)) fail('Duplicate extension update.');
        ids.add(entry.id); combined.extensions.push(entry);
      }
      for (const release of data.appReleases) {
        let merged = combined.appReleases.find(item => item.version === release.version);
        if (!merged) { merged = {version:release.version, extensions:[]}; combined.appReleases.push(merged); }
        for (const entry of release.extensions) {
          if (!data.extensions.some(item => item.id === entry.id) || merged.extensions.some(item => item.id === entry.id))
            fail('Invalid private compatibility declaration.');
          merged.extensions.push(entry);
        }
      }
    }
    return combined;
  }
  if (!envelope || typeof envelope.payload !== 'string' || envelope.payload.length > 512000 ||
      typeof envelope.signature !== 'string' || !publicKey ||
      !crypto.verify(null, Buffer.from(envelope.payload), publicKey, Buffer.from(envelope.signature, 'base64')))
    fail('Update catalogue signature is invalid.');
  const data = JSON.parse(envelope.payload);
  if (data.schemaVersion !== 1 || !Number.isFinite(Date.parse(data.expiresAt)) || Date.parse(data.expiresAt) <= now ||
      !Array.isArray(data.extensions) || data.extensions.length > 500 || !Array.isArray(data.appReleases))
    fail('Update catalogue is invalid or expired.');
  const ids = new Set();
  for (const entry of data.extensions) {
    if (!/^[a-z][a-z0-9.-]{2,99}$/.test(entry.id) || ids.has(entry.id) || !semver.valid(entry.version) ||
        !/^[a-f0-9]{64}$/.test(entry.sha256) || !semver.validRange(entry.posnicVersions)) fail('Invalid extension update.');
    ids.add(entry.id); httpsUrl(entry.url);
  }
  for (const release of data.appReleases) {
    if (!semver.valid(release.version) || !Array.isArray(release.extensions)) fail('Invalid desktop compatibility declaration.');
    for (const entry of release.extensions) {
      if (!/^[a-z][a-z0-9.-]{2,99}$/.test(entry.id) || !semver.validRange(entry.versions)) fail('Invalid extension compatibility declaration.');
    }
  }
  return data;
}
function configuration(cloudFile = process.env.POSNIC_EXTENSION_CLOUD_CONFIG) {
  const keyFile = process.env.POSNIC_EXTENSIONS_PUBLIC_KEY_FILE;
  const publicKey = process.env.POSNIC_EXTENSIONS_PUBLIC_KEY || (keyFile && fs.readFileSync(keyFile, 'utf8'));
  // Provisioned by the publisher/installer, never by an extension iframe.
  let authorization;
  let url = process.env.POSNIC_EXTENSION_UPDATE_FEED || require('./extension-update-channel.json').url;
  if (cloudFile && fs.existsSync(cloudFile)) {
    const cloud = JSON.parse(require('./extension-file').readExtensionFile(cloudFile, 1024 * 1024));
    if (!cloud.deviceToken || !cloud.deviceId) fail('Reconnect this shop to check private extension updates.');
    const gateway = new URL(httpsUrl(cloud.gatewayUrl));
    if (gateway.pathname !== '/' || gateway.search) fail('Invalid cloud gateway URL.');
    url = new URL('/v1/extension-releases/catalogue', gateway).href;
    authorization = {url, token:cloud.deviceToken};
  }
  if (!url || !publicKey) fail('Published extension updates are not configured for this installation.');
  return {url:httpsUrl(url), publicKey, authorization};
}
async function read(options = configuration()) {
  const bytes = await download(options.url, 600000, options.fetcher, options.authorization);
  const envelope = JSON.parse(bytes.toString('utf8'));
  return {envelope, data:verify(envelope, options.publicKey)};
}
function cache(root, envelope, publicKey) {
  // Verify at the write boundary and discard unsigned response metadata.
  const signed = entry => {
    if (!entry || typeof entry.payload !== 'string' || typeof entry.signature !== 'string' ||
        entry.catalogues) fail('Update catalogue signature is invalid.');
    return {payload:entry.payload, signature:entry.signature};
  };
  const catalogues = envelope?.catalogues;
  if (Array.isArray(catalogues) && catalogues.length > 500) fail('Too many extension catalogues.');
  const record = Array.isArray(catalogues) ? {catalogues:catalogues.map(signed)} : signed(envelope);
  const bytes = Buffer.from(JSON.stringify(record));
  if (bytes.length > 600000) fail('Update exceeds the cache limit.');
  verify(JSON.parse(bytes), publicKey);
  fs.mkdirSync(root, {recursive:true});
  const destination = path.join(root, '.update-catalogue.json');
  const temporary = destination + '.' + crypto.randomUUID();
  const fd = fs.openSync(temporary, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, bytes);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temporary, destination);
  } catch (error) {
    try { fs.unlinkSync(temporary); } catch (_) { /* preserve original error */ }
    throw error;
  }
}
module.exports = {download, verify, configuration, read, cache};
