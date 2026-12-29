'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { readSelection } = require('./books-recovery-device');

function shopId(scope) {
  return crypto.createHash('sha256')
    .update(JSON.stringify([scope.databaseName, scope.licenseId, scope.branchId]))
    .digest('hex');
}

function fail() { throw Error('Replacement branch needs review'); }

// Only derive paths from authenticated archive scopes. Old cases have one
// unsuffixed slot, which can belong to any branch in the archive.
function slots({ root, scopes, safeStorage, origin, sourceBundleHash }) {
  const options = { safeStorage, origin, sourceBundleHash };
  const legacy = readSelection({ ...options, directory: path.join(root, 'replacement'), scopes });
  const shops = new Set(), reviews = new Set();
  const entries = scopes.map(scope => {
    const shop = shopId(scope);
    if (shops.has(shop)) fail();
    shops.add(shop);
    const suffix = '-' + shop;
    const scoped = readSelection({ ...options, directory: path.join(root, 'replacement' + suffix), scopes: [scope] });
    if (legacy?.shop === shop && scoped) fail();
    const useLegacy = legacy?.shop === shop || (scopes.length === 1 && !scoped);
    const selection = useLegacy ? legacy : scoped;
    if (selection) {
      if (selection.shop !== shop || reviews.has(selection.reviewHash)) fail();
      reviews.add(selection.reviewHash);
    }
    const tail = useLegacy ? '' : suffix;
    return { shop, scope, selection, directory: path.join(root, 'replacement' + tail),
      intent: path.join(root, 'approval-intent' + tail) };
  });
  // Missing device evidence must never lead to preparing a new claim
  // alongside an earlier approval for the same case.
  for (const name of fs.readdirSync(root)) {
    if (!/^(replacement|approval-intent)(-|$)/.test(name)) continue;
    const file = path.join(root, name);
    if (!entries.some(entry => entry.selection && (file === entry.directory || file === entry.intent))) fail();
    const stat = fs.lstatSync(file);
    if (!stat.isDirectory() || stat.isSymbolicLink()) fail();
  }
  return entries;
}

module.exports = { slots };
