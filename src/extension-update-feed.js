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
async function download(url, limit, fetcher = fetch) {
  const response = await fetcher(httpsUrl(url), {redirect:'error', signal:AbortSignal.timeout(60000)});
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
function configuration() {
  const keyFile = process.env.POSNIC_EXTENSIONS_PUBLIC_KEY_FILE;
  const publicKey = process.env.POSNIC_EXTENSIONS_PUBLIC_KEY || (keyFile && fs.readFileSync(keyFile, 'utf8'));
  // Provisioned by the publisher/installer, never by an extension iframe.
  const url = process.env.POSNIC_EXTENSION_UPDATE_FEED || require('./extension-update-channel.json').url;
  if (!url || !publicKey) fail('Published extension updates are not configured for this installation.');
  return {url:httpsUrl(url), publicKey};
}
async function read(options = configuration()) {
  const bytes = await download(options.url, 600000, options.fetcher);
  const envelope = JSON.parse(bytes.toString('utf8'));
  return {envelope, data:verify(envelope, options.publicKey)};
}
function cache(root, envelope) {
  fs.mkdirSync(root, {recursive:true});
  const destination = path.join(root, '.update-catalogue.json');
  const temporary = destination + '.' + crypto.randomUUID();
  fs.writeFileSync(temporary, JSON.stringify(envelope), {mode:0o600, flag:'wx'});
  fs.renameSync(temporary, destination);
}
module.exports = {download, verify, configuration, read, cache};
