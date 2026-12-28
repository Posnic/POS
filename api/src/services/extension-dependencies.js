'use strict';
const semver = require('semver');
const { repository } = require('./extension-release-review');
function invalid() {
  throw Object.assign(new Error('Check the extension manifest, repository and locked version.'), {
    code: 'extension_manifest_invalid',
    status: 422,
  });
}
function exact(value, keys) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length !== keys.length ||
    !keys.every((k) => Object.hasOwn(value, k))
  )
    invalid();
}
function parse(document) {
  exact(document, ['schemaVersion', 'extensions']);
  const entries = document.extensions;
  if (
    document.schemaVersion !== 1 ||
    !entries ||
    typeof entries !== 'object' ||
    Array.isArray(entries) ||
    !Object.keys(entries).length ||
    Object.keys(entries).length > 50
  )
    invalid();
  return Object.entries(entries).map(([id, item]) => {
    if (!/^[a-z][a-z0-9.-]{2,99}$/.test(id)) invalid();
    const locked = Object.hasOwn(item || {}, 'sha256');
    exact(
      item,
      locked
        ? ['repository', 'version', 'asset', 'tag', 'assetId', 'sha256', 'packageDigest']
        : ['repository', 'version', 'asset']
    );
    if (
      typeof item.version !== 'string' ||
      item.version.length > 64 ||
      !/^([~^]?)(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(item.version) ||
      !semver.validRange(item.version) ||
      typeof item.asset !== 'string' ||
      !/^[-a-z0-9_.]{1,140}\.zip$/i.test(item.asset)
    )
      invalid();
    if (
      locked &&
      (!semver.valid(item.version) ||
        typeof item.tag !== 'string' ||
        item.tag === '.' ||
        item.tag === '..' ||
        !/^[-a-z0-9_.]{1,100}$/i.test(item.tag) ||
        !Number.isSafeInteger(item.assetId) ||
        item.assetId <= 0 ||
        ![item.sha256, item.packageDigest].every(
          (d) => typeof d === 'string' && /^[0-9a-f]{64}$/.test(d)
        ))
    )
      invalid();
    let repo;
    try {
      repo = repository(item.repository);
    } catch {
      invalid();
    }
    return { ...item, repository: repo, id };
  });
}
function resolve(document, repo, assets, lockedAssets = assets) {
  return parse(document)
    .filter((dep) => dep.repository === repo)
    .map((dep) => {
      const choices = (dep.sha256 ? lockedAssets : assets)
        .filter(
          (a) =>
            a.status === 'approved' &&
            a.repository === repo &&
            a.id === dep.id &&
            a.asset === dep.asset &&
            semver.satisfies(a.version, dep.version) &&
            (!dep.sha256 ||
              (a.tag === dep.tag && a.assetId === dep.assetId && a.sha256 === dep.sha256))
        )
        .sort((a, b) => semver.rcompare(a.version, b.version));
      if (!choices.length || choices[0].version === choices[1]?.version) invalid();
      return { ...choices[0], lockedDigest: dep.packageDigest };
    });
}
function lock(asset, packageDigest) {
  const { repository, version, asset: name, tag, assetId, sha256, id } = asset;
  const document = {
    schemaVersion: 1,
    extensions: {
      [id]: {
        repository: 'https://github.com/' + repository,
        version,
        asset: name,
        tag,
        assetId,
        sha256,
        packageDigest,
      },
    },
  };
  parse(document);
  return document;
}
module.exports = { parse, resolve, lock };
