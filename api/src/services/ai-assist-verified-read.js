'use strict';

const { isDeepStrictEqual } = require('node:util');
const { effectiveType, resolveAccess } = require('../utils/access-resolver');
const { activeOperator } = require('./ai-assist-operator');
const { invoicesEnabled } = require('./ai-assist-invoice-access');
const platform = require('./ask-posnic-platform.service');

// Compare persisted values, excluding Mongoose document state and object identity.
// A role change can revoke access even when the module flags stay the same.
function grants(user) {
  return JSON.parse(
    JSON.stringify({
      type: effectiveType(user),
      access: resolveAccess(user),
      outlets: (user.branch_access || []).map((entry) => String(entry?.branch_id ?? entry)).sort(),
    })
  );
}

function begin(req, preferences, featureAllowed) {
  const original = grants(req.user);
  // Switching between counter sales and kitchen tickets changes which
  // operations the outlet accepts, independently of user permissions.
  const restaurant = req.assistAccess?.restaurant;
  // A role can remain unchanged while the outlet withdraws invoice access.
  // Compare effective values so legacy spellings of the same switch agree.
  const invoices = invoicesEnabled(req.assistFeatureValues);
  const { branch_id: branchId, license: licenseId } = platform.scope(req);
  return async function verify(currentPreferences) {
    const [current, features, user] = await Promise.all([
      currentPreferences ?? platform.getPreferences(req),
      require('./ai-assist-beta').featureState(branchId, licenseId),
      require('../middleware/auth').revalidateOperator(req),
    ]);
    if (
      !features.enabled ||
      (typeof restaurant === 'boolean' && features.restaurant !== restaurant) ||
      invoicesEnabled(features.values) !== invoices ||
      (featureAllowed && !featureAllowed(features.values)) ||
      !activeOperator(user) ||
      !isDeepStrictEqual(original, grants(user)) ||
      !isDeepStrictEqual(preferences, current)
    ) {
      throw Object.assign(new Error('Access changed. Refresh and try again.'), { statusCode: 403 });
    }
  };
}

// Only for read-only JSON handlers. Keep the original checks on each operation.
// Results assembled under different permissions cannot be safely redacted here.
// Never retry a mutation or intercept a streaming response through this adapter.
module.exports = function verifiedRead(handler, { requireWriteMode = false } = {}) {
  return async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const verify = begin(req, await platform.getPreferences(req));
    // Even a conflict response can describe records from the original outlet.
    // Keep handler metadata and JSON together until access is confirmed.
    const headers = [];
    let status = 200;
    const reply = {
      status(code) {
        status = code;
        return reply;
      },
      set(name, value) {
        headers.push([name, value]);
        return reply;
      },
      json(body) {
        return body;
      },
    };
    const body = await handler(req, reply);
    if (body === undefined) throw new Error('Missing AI Assist read response.');
    await verify();
    // Some read-only results (e.g. checkout choices) are only available
    // while editing is enabled. Mode is stored separately from role grants.
    if (requireWriteMode) await require('./ai-assist-access').requireMode(req, 'write');
    for (const [name, value] of headers) res.set(name, value);
    return res.status(status).json(body);
  };
};

module.exports.begin = begin;

// Capture the original authorization before loading the reviewed records.
// Recheck before the first write, never between parts of a claimed transaction.
module.exports.beforeWrite = function beforeWrite(req, preferences, featureAllowed) {
  const verify = begin(req, preferences, featureAllowed);
  return async () => {
    await require('./ai-assist-access').requireMode(req, 'write');
    await verify();
  };
};
