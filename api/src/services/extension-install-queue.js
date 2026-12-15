'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { readExtensionFile } = require('../../../src/extension-file');
const { loadVerifiedDirectory } = require('./extension-package-loader');
const { activateStagedVersion } = require('./extension-activation');
function configuration() {
  const root = process.env.POSNIC_EXTENSIONS_ROOT;
  const publicKey =
    process.env.POSNIC_EXTENSIONS_PUBLIC_KEY ||
    (process.env.POSNIC_EXTENSIONS_PUBLIC_KEY_FILE &&
      fs.readFileSync(process.env.POSNIC_EXTENSIONS_PUBLIC_KEY_FILE, 'utf8'));
  if (!path.isAbsolute(root || '') || !publicKey)
    throw Object.assign(new Error('extension_install_not_configured'), { status: 409 });
  return { root, publicKey };
}
function file(root) {
  return path.join(root, '.activation-request.json');
}
function read(root) {
  const filename = file(root);
  try {
    return JSON.parse(readExtensionFile(filename, 4096).toString('utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}
function validate(request) {
  if (
    !request ||
    ['id', 'version', 'packageDigest', 'license', 'branchId'].some(
      (key) => typeof request[key] !== 'string'
    ) ||
    !/^[a-z][a-z0-9.-]{2,99}$/.test(request.id || '') ||
    !/^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/.test(request.version || '') ||
    !/^[a-f0-9]{64}$/.test(request.packageDigest || '') ||
    !/^[a-f0-9]{24}$/.test(request.license || '') ||
    !/^[a-f0-9]{24}$/.test(request.branchId || '')
  )
    throw Object.assign(new Error('extension_install_queue_invalid'), { status: 422 });
}
function queue({ root, publicKey, id, version, scope }) {
  const requested = {
    id,
    version,
    license: String(scope.license),
    branchId: String(scope.branchId),
    packageDigest: '0'.repeat(64),
  };
  validate(requested);
  const directory = path.resolve(root, id, 'versions', version);
  if (!directory.startsWith(path.resolve(root) + path.sep))
    throw new Error('extension_install_queue_invalid');
  const verified = loadVerifiedDirectory(directory, publicKey);
  if (verified.descriptor.id !== id || verified.descriptor.version !== version)
    throw new Error('extension_identity_mismatch');
  // Persist the identity read from the verified signed package, rather than
  // echoing HTTP fields into the activation journal.
  const request = {
    id: verified.descriptor.id,
    version: verified.descriptor.version,
    license: String(scope.license),
    branchId: String(scope.branchId),
    packageDigest: verified.packageDigest,
  };
  const existing = read(root);
  if (existing) {
    if (JSON.stringify(existing) === JSON.stringify(request)) return existing;
    throw Object.assign(new Error('extension_install_already_queued'), { status: 409 });
  }
  const temporary = path.join(root, `.activation-${crypto.randomUUID()}.tmp`);
  const fd = fs.openSync(temporary, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, JSON.stringify(request));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try {
    fs.linkSync(temporary, file(root));
  } finally {
    fs.unlinkSync(temporary);
  }
  return request;
}
// Startup and the management routes share this process. Bind a failure to
// the exact request so it cannot leak to another shop or a later install.
const failures = new Map();
function recordFailure(root, request, error) {
  if (!request) return;
  const reason = error.code || error.message;
  const messages = {
    extension_activation_operation_pending:
      'An extension operation is unfinished. Resolve it before retrying.',
    extension_state_version_incompatible:
      'This version cannot read the saved extension data. Ask the publisher for a compatible upgrade.',
    extension_activation_scope_invalid:
      'The selected shop is unavailable. Check the shop before installing.',
    extension_install_multi_tenant_upgrade_required:
      'This update affects other businesses. Contact support to coordinate the upgrade.',
    extension_activation_recovery_required:
      'An interrupted activation needs recovery. Contact support before making changes.',
    extension_hash_invalid:
      'Package files failed verification. Contact support to repair the signed files.',
    extension_page_contribution_invalid:
      'This version uses an incompatible page layout. Ask the publisher for an updated package.',
  };
  const code = /^extension_[a-z0-9_-]{1,70}$/.test(reason) ? reason : 'extension_activation_failed';
  failures.set(root, {
    identity: JSON.stringify(request),
    error: {
      code,
      message: Object.hasOwn(messages, code)
        ? messages[code]
        : 'Contact support with this installation code.',
      retryable: code === 'extension_activation_operation_pending',
    },
  });
}
function status(root, scope) {
  const request = read(root);
  if (!request) return { available: true, pending: null, busy: false };
  validate(request);
  if (request.license !== String(scope.license) || request.branchId !== String(scope.branchId))
    return { available: true, pending: null, busy: true };
  const failure = failures.get(root);
  const pending = { id: request.id, version: request.version };
  if (failure?.identity === JSON.stringify(request)) pending.error = failure.error;
  if (fs.existsSync(path.join(root, request.id, 'activation.pending.json')))
    pending.recovering = true;
  return { available: true, pending, busy: true };
}
function cancel({ root, scope }) {
  const request = read(root);
  if (!request) return;
  validate(request);
  if (request.license !== String(scope.license) || request.branchId !== String(scope.branchId))
    throw Object.assign(new Error('extension_install_scope_mismatch'), { status: 403 });
  if (fs.existsSync(path.join(root, request.id, 'activation.pending.json')))
    throw Object.assign(new Error('extension_activation_recovery_required'), { status: 409 });
  fs.unlinkSync(file(root));
  failures.delete(root);
}
async function apply({ root, publicKey, db }) {
  const request = read(root);
  if (!request) return null;
  validate(request);
  try {
    return await applyRequest(root, publicKey, db, request);
  } catch (error) {
    recordFailure(root, request, error);
    throw error;
  }
}
async function applyRequest(root, publicKey, db, request) {
  const verified = loadVerifiedDirectory(
    path.join(root, request.id, 'versions', request.version),
    publicKey
  );
  if (verified.packageDigest !== request.packageDigest)
    throw new Error('extension_install_digest_changed');
  const result = await activateStagedVersion({
    root,
    publicKey,
    db,
    startup: true,
    id: request.id,
    version: request.version,
    enableScopes: [{ license: request.license, branchId: request.branchId }],
  });
  fs.unlinkSync(file(root));
  failures.delete(root);
  return result;
}
module.exports = { configuration, read, queue, cancel, apply, status, recordFailure };
