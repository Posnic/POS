'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { ObjectId } = require('mongodb');
const { acquireRuntimeLock } = require('./extension-runtime-lock');
const { loadVerifiedDirectory } = require('./extension-package-loader');
const runtime = require('./extension-runtime');
const { assertStateVersion, terminalCleanup } = require('./extension-namespace');
const { readExtensionFile } = require('../../../src/extension-file');
const fail = (code) => {
  throw Object.assign(new Error(code), { code, status: 409 });
};
async function scopesCurrent(db, scopes) {
  if (!scopes.length) return true;
  const unique = new Map();
  for (const { license, branchId } of scopes) {
    const pair = { _id: new ObjectId(String(branchId)), license: new ObjectId(String(license)) };
    unique.set(String(pair.license) + ':' + pair._id, pair);
  }
  const branches = db.collection('branches');
  const pairs = [...unique.values()];
  if (pairs.length === 1) return !!(await branches.findOne(pairs[0], { projection: { _id: 1 } }));
  return (await branches.countDocuments({ $or: pairs })) === pairs.length;
}
// A hard exit between opening a temporary file and renaming it bypasses
// atomicWrite's catch. Only the activation writer owns these names, and the
// caller holds the runtime lock. Never follow links or remove a live journal.
function removeInterruptedWrites(directory) {
  const temporary =
    /^(?:activation\.pending\.json|previous|current)\.[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.tmp$/;
  for (const name of fs.readdirSync(directory)) {
    if (!temporary.test(name)) continue;
    const file = path.join(directory, name);
    try {
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      if (stat?.isFile() && stat.nlink === 1) fs.unlinkSync(file);
    } catch (error) {
      // A scanner can temporarily hold an abandoned file on Windows.
      // The next activation retries it. Live writes still fail normally.
      if (!['ENOENT', 'EBUSY', 'EPERM', 'EACCES'].includes(error.code)) throw error;
    }
  }
}

function atomicWrite(filename, value) {
  if (
    fs.existsSync(filename) &&
    (!fs.lstatSync(filename).isFile() || fs.lstatSync(filename).isSymbolicLink())
  )
    fail('extension_activation_file_invalid');
  const temporary = filename + '.' + crypto.randomUUID() + '.tmp';
  const fd = fs.openSync(temporary, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, value);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temporary, filename);
  } catch (error) {
    // Only this call's exclusively created temporary file is disposable.
    // Preserve the original storage error even if cleanup is also denied.
    try {
      fs.unlinkSync(temporary);
    } catch (cleanup) {
      if (cleanup.code !== 'ENOENT') error.cleanupCode = cleanup.code;
    }
    throw error;
  }
}
function pointer(directory, name) {
  const filename = path.join(directory, name);
  let bytes;
  try {
    bytes = readExtensionFile(filename, 100);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  const version = bytes.toString('utf8').trim();
  if (!/^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/.test(version)) fail('extension_version_invalid');
  return version;
}
// A shared package pointer changes the code that reads every retained
// branch namespace. Review and locked activation must agree on its format.
function assertStateCompatibility(namespaces, descriptor) {
  for (const row of namespaces) assertStateVersion(row.data, descriptor);
}
// The worker pointer is shared by all branches. A completed namespace
// command can still leave a payment waiting for a terminal or sale commit.
async function checkoutPending(db, extensionId, compatibleScopes = []) {
  const payments = await db
    .collection('extension_payments')
    .find(
      {
        extensionId,
        status: { $nin: ['paid', 'cancelled', 'rejected'] },
        ...(compatibleScopes.length > 0 && { $nor: compatibleScopes }),
      },
      { projection: { _id: 1 }, limit: 1 }
    )
    .toArray();
  return payments.length !== 0;
}
// A completed command can be waiting for receipt indexing while a card
// capture awaits manager review. Do not run the command or settle the sale.
async function restoredCapture(db, scope, id) {
  const payments = db.collection('extension_payments');
  const rows = await payments
    .find(
      { extensionId: id, status: { $nin: ['paid', 'cancelled', 'rejected'] } },
      { projection: { _id: 1 }, limit: 2 }
    )
    .toArray();
  if (!rows.length) return null;
  if (rows.length !== 1) fail('extension_activation_operation_pending');
  const payment = await payments.findOne({
    _id: rows[0]._id,
    extensionId: id,
    license: new ObjectId(scope.license),
    branch_id: new ObjectId(scope.branchId),
    method: 'card',
    'provider.name': 'dojo',
    status: { $in: ['pending', 'submitting'] },
  });
  if (!payment) fail('extension_activation_operation_pending');
  try {
    const { captureDigest } = await require('./extension-payments').capturedSale(
      db,
      scope,
      payment
    );
    return captureDigest;
  } catch (error) {
    if (error.status === 409) fail('extension_activation_operation_pending');
    throw error;
  }
}
function assertRealDirectory(target) {
  // Every ancestor must be a real directory, matching the staging contract.
  let part = path.parse(path.resolve(target)).root;
  for (const segment of path.relative(part, target).split(path.sep)) {
    part = path.join(part, segment);
    const stat = fs.lstatSync(part);
    if (!stat.isDirectory() || stat.isSymbolicLink()) fail('extension_install_directory_invalid');
  }
}
// A repository switch can stop after writing "current" but before the first
// database write. A fingerprint lets us distinguish that state from a partial
// consent promotion without recording any branch data in the journal.
function installationFingerprint(rows) {
  // Keep existing one-branch journals readable. MongoDB does not promise
  // a stable order when returning the branches of a shared installation.
  const fingerprints = rows.map((row) =>
    crypto.createHash('sha256').update(JSON.stringify(row)).digest('hex')
  );
  if (fingerprints.length === 1) return fingerprints[0];
  return crypto.createHash('sha256').update(JSON.stringify(fingerprints.sort())).digest('hex');
}
// Called by startup with the runtime lock held, before scanning packages.
// The blocked target may have failed review before activation even started.
async function restoreUncommitted({ db, root, publicKey, startup }) {
  if (process.env.POSNIC_MANAGED_PROFILE) return;
  const queue = require('./extension-install-queue');
  const request = queue.read(root);
  const shared =
    typeof request?.sharedPlan === 'string' && /^[a-f0-9]{64}$/.test(request.sharedPlan);
  if (
    !request ||
    request.sourceVersion !== 1 ||
    (!shared && (request.reviewedSource !== true || request.sharedPlan !== undefined)) ||
    request.rollbackFrom ||
    request.privateUpdate
  )
    return;
  const directory = path.join(root, request.id);
  const journalFile = path.join(directory, 'activation.pending.json');
  if (!fs.existsSync(journalFile)) return;
  assertRealDirectory(path.join(directory, 'versions'));
  const journal = JSON.parse(readExtensionFile(journalFile, 32768).toString('utf8'));
  const { id, previous, previousDigest, enableScopes, beforePromotion } = journal;
  if (
    id !== request.id ||
    journal.version !== request.version ||
    journal.packageDigest !== request.packageDigest ||
    journal.rollbackFrom !== undefined ||
    journal.sharedPlan !== request.sharedPlan ||
    !/^[a-f0-9]{64}$/.test(beforePromotion || '') ||
    !/^[a-f0-9]{64}$/.test(previousDigest || '') ||
    typeof previous !== 'string' ||
    !/^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/.test(previous) ||
    previous === journal.version ||
    !Array.isArray(enableScopes) ||
    enableScopes.length !== 1
  )
    return;
  const scope = enableScopes[0];
  if (scope?.license !== request.license || scope?.branchId !== request.branchId) return;
  const access = require('./extension-access');
  const review = require('./extension-release-review');
  const old = { id, version: previous, packageDigest: previousDigest };
  const policy = require('./extension-device-policy');
  const readRows = () =>
    db.collection('extension_installations').find({ extensionId: id }).limit(101).toArray();
  const rows = await readRows();
  if (
    (shared ? rows.length < 2 || rows.length > 100 : rows.length !== 1) ||
    installationFingerprint(rows) !== beforePromotion ||
    !rows.some(
      (row) => String(row.license) === scope.license && String(row.branch_id) === scope.branchId
    )
  )
    return;
  const branches = rows.map((row) => ({ license: row.license, branchId: row.branch_id }));
  if (
    new Set(branches.map((b) => String(b.license) + ':' + String(b.branchId))).size !== rows.length
  )
    return;
  const sources = [];
  for (const [index, row] of rows.entries()) {
    const pending = row.pendingAccessConsent;
    if (
      row.version !== previous ||
      access.approvedDigest(row) !== previousDigest ||
      !pending ||
      pending.revoked ||
      pending.revision !== row.accessRevision ||
      pending.packageDigest !== journal.packageDigest ||
      pending.assignment ||
      row.accessConsent.assignment ||
      (shared ? pending.sharedPlan !== request.sharedPlan : !pending.selectionDigest)
    )
      return;
    const source = await queue.readSource(
      db,
      branches[index],
      id,
      previousDigest,
      row.accessConsent.reviewedSource || !row.accessConsent.archiveReview
    );
    if (source && (source.id !== id || source.version !== previous)) return;
    sources.push(source);
  }
  const states = await db
    .collection('extension_namespaces')
    .find({ extensionId: id }, { projection: { pending: 1, lifecycle: 1, 'data.version': 1 } })
    .toArray();
  if (
    states.some(
      (row) => row.pending || row.lifecycle?.installed === false || row.lifecycle?.enabled === false
    ) ||
    (await checkoutPending(db, id))
  )
    return;
  for (const branch of branches) await policy.assertPinned(db, branch, old);
  // A branch may have moved or revoked consent while the other shops were
  // being checked. Never undo a partial grant promotion.
  if (
    !(await scopesCurrent(db, branches)) ||
    installationFingerprint(await readRows()) !== beforePromotion
  )
    return;
  const verified = loadVerifiedDirectory(path.join(directory, 'versions', previous), publicKey);
  const descriptor = { ...verified.descriptor, packageDigest: verified.packageDigest };
  if (
    descriptor.id !== id ||
    descriptor.version !== previous ||
    descriptor.packageDigest !== previousDigest ||
    !rows.every((row) => access.valid(descriptor, row.accessConsent))
  )
    return;
  assertStateCompatibility(states, descriptor);
  const decisions = review.approvals();
  for (const [index, row] of rows.entries()) {
    if (sources[index]) queue.assertSource(id, sources[index], decisions);
    if (row.accessConsent.archiveReview)
      review.checkReceipt(root, old, row.accessConsent.archiveReview);
  }
  review.assertApprovedPackage(root, old);
  const current = pointer(directory, 'current');
  if (current !== previous && current !== journal.version) return;
  startup.check();
  if (current !== previous) atomicWrite(path.join(directory, 'current'), previous + '\n');
  fs.unlinkSync(journalFile);
}
/** Offline activation only. The API holds the same runtime lock for its whole
 * lifetime, so new commands cannot race the pending-operation inspection.
 * Journaled pointer/enablement writes resume after interruption. No namespace
 * is reset, migrated or deleted, and rollback uses the same checks. */
async function activateStagedVersion({
  root,
  publicKey,
  db,
  id,
  version,
  enableScopes = [],
  capabilities = runtime.capabilities,
  afterPointer,
  assertQueued,
  desktopPolicy,
  requestedByShop = false,
  legacySource = false,
  privateUpdate,
  reviewedSource = false,
  sharedPlan,
  rollbackFrom,
} = {}) {
  if (
    !path.isAbsolute(root || '') ||
    !/^[a-z][a-z0-9.-]{2,99}$/.test(id || '') ||
    !/^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/.test(version || '') ||
    !Array.isArray(enableScopes) ||
    enableScopes.length > 100
  )
    fail('extension_activation_invalid');
  const lock = await acquireRuntimeLock(root);
  try {
    const directory = path.join(root, id),
      target = path.join(directory, 'versions', version);
    assertRealDirectory(target);
    const verified = loadVerifiedDirectory(target, publicKey, capabilities);
    if (verified.descriptor.id !== id || verified.descriptor.version !== version)
      fail('extension_identity_mismatch');
    require('./extension-release-review').assertAllowed({
      root,
      id,
      packageDigest: verified.packageDigest,
    });
    const targetDescriptor = { ...verified.descriptor, packageDigest: verified.packageDigest };
    const normalized = enableScopes
      .map((scope) => {
        if (
          !/^[a-f\d]{24}$/i.test(scope?.license || '') ||
          !/^[a-f\d]{24}$/i.test(scope?.branchId || '')
        )
          fail('extension_activation_scope_invalid');
        return { license: scope.license.toLowerCase(), branchId: scope.branchId.toLowerCase() };
      })
      .sort((a, b) => `${a.license}:${a.branchId}`.localeCompare(`${b.license}:${b.branchId}`));
    if (!(await scopesCurrent(db, normalized))) fail('extension_activation_scope_invalid');
    const installations = await db
      .collection('extension_installations')
      .find({ extensionId: id })
      .toArray();
    const consentService = require('./extension-access');
    const consentRows = [];
    // A host-wide pointer affects every enabled shop. Never upgrade another shop
    // into broader access just because one administrator approved the package.
    for (const row of installations) {
      const requested = normalized.some(
        (s) => s.license === String(row.license) && s.branchId === String(row.branch_id)
      );
      if (!row.enabled && !requested) continue;
      if (row.quarantinedDigests?.includes(verified.packageDigest))
        fail('extension_version_quarantined');
      if (!targetDescriptor.accessPolicy) {
        if (row.accessConsent) fail('extension_access_downgrade_denied');
        continue;
      }
      const grant =
        row.pendingAccessConsent?.packageDigest === verified.packageDigest
          ? consentService.pendingGrant(targetDescriptor, row)
          : row.accessConsent;
      if (!consentService.valid(targetDescriptor, grant))
        fail('extension_access_approval_required');
      consentRows.push({ row, grant });
    }
    if (
      targetDescriptor.accessPolicy &&
      normalized.some(
        (s) =>
          !consentRows.some(
            ({ row }) => String(row.license) === s.license && String(row.branch_id) === s.branchId
          )
      )
    )
      fail('extension_access_approval_required');
    const namespaces = await db
      .collection('extension_namespaces')
      .find(
        { extensionId: id },
        {
          projection: {
            license: 1,
            branch_id: 1,
            lifecycle: 1,
            revision: 1,
            pending: 1,
            'data.version': 1,
          },
        }
      )
      .toArray();
    const unfinished = namespaces.filter((row) => row.pending);
    let cleanup;
    if (unfinished.length) {
      // A restored installation has no active grant. Only a fresh shop
      // approval of the same package can finish a saved terminal receipt.
      const state = unfinished[0];
      const approved = consentRows.find(
        ({ row, grant }) =>
          row.enabled === false &&
          !row.accessConsent &&
          grant === row.pendingAccessConsent &&
          row.version === version &&
          row.packageDigest === verified.packageDigest &&
          String(row.license) === String(state.license) &&
          String(row.branch_id) === String(state.branch_id)
      );
      if (
        requestedByShop &&
        !sharedPlan &&
        !rollbackFrom &&
        normalized.length === 1 &&
        unfinished.length === 1 &&
        approved &&
        state.lifecycle?.installed !== false
      ) {
        const current = pointer(directory, 'current');
        if (!current || current === version) {
          const scope = normalized[0];
          const capture = await restoredCapture(db, scope, id);
          if (capture || state.lifecycle?.enabled !== false) {
            cleanup = await terminalCleanup(db, scope, targetDescriptor, state, {
              stopForCapture: capture ? { actorId: approved.grant.approvedBy } : undefined,
              async recheck() {
                if ((await restoredCapture(db, scope, id)) !== capture)
                  fail('extension_activation_operation_pending');
              },
            });
          }
        }
      }
      if (!cleanup) fail('extension_activation_operation_pending');
    }
    assertStateCompatibility(namespaces, verified.descriptor);
    const journalFile = path.join(directory, 'activation.pending.json');
    let journal;
    if (fs.existsSync(journalFile)) {
      journal = JSON.parse(readExtensionFile(journalFile, 32768).toString('utf8'));
      if (
        journal.sharedPlan !== sharedPlan ||
        journal.id !== id ||
        journal.version !== version ||
        journal.packageDigest !== verified.packageDigest ||
        journal.rollbackFrom !== rollbackFrom ||
        JSON.stringify(journal.enableScopes) !== JSON.stringify(normalized)
      )
        fail('extension_activation_recovery_required');
      if (
        (journal.previous !== null &&
          !/^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/.test(journal.previous || '')) ||
        (journal.previousDigest !== null && !/^[a-f\d]{64}$/.test(journal.previousDigest || ''))
      )
        fail('extension_activation_journal_invalid');
      const active = pointer(directory, 'current');
      if (active !== journal.previous && active !== version)
        fail('extension_activation_recovery_required');
    } else {
      const previous = pointer(directory, 'current');
      // Business backups restore branch installations but not the host
      // pointer. A missing pointer must not turn an upgrade into a fresh
      // install while any shop still has an unresolved checkout.
      const compatibleScopes =
        previous && previous !== version
          ? []
          : installations
              .filter(
                (row) =>
                  row.license &&
                  row.branch_id &&
                  row.version === version &&
                  row.packageDigest === verified.packageDigest
              )
              .map(({ license, branch_id }) => ({ license, branch_id }));
      if (await checkoutPending(db, id, compatibleScopes))
        fail('extension_activation_checkout_pending');
      let previousDigest = null;
      // A shop request may not move a shared pointer for another branch.
      // An existing journal still needs to finish under the original rules.
      if (
        requestedByShop &&
        !sharedPlan &&
        previous !== version &&
        installations.some(
          (row) =>
            row.packageDigest &&
            row.packageDigest !== verified.packageDigest &&
            !normalized.some(
              (s) => s.license === String(row.license) && s.branchId === String(row.branch_id)
            )
        )
      )
        fail('extension_install_multi_branch_upgrade_required');
      if (previous) {
        try {
          previousDigest = loadVerifiedDirectory(
            path.join(directory, 'versions', previous),
            publicKey,
            capabilities
          ).packageDigest;
        } catch (error) {
          // A shared recovery must pass the locked per-branch checks below.
          // Only stopped installations may replace unreadable files.
          // Never load their state or treat an unreadable package as verified.
          const matches = (r) =>
            String(r.license) === normalized[0].license &&
            String(r.branch_id) === normalized[0].branchId;
          const owner = normalized.length === 1 && installations.find(matches);
          if (
            !owner ||
            !requestedByShop ||
            !/^[a-f0-9]{64}$/.test(rollbackFrom || '') ||
            normalized.length !== 1 ||
            (!sharedPlan && installations.length !== 1) ||
            (sharedPlan &&
              installations.some((row) => row.packageDigest && row.version !== previous)) ||
            !owner.enabled ||
            owner.version !== previous ||
            owner.packageDigest !== rollbackFrom ||
            !targetDescriptor.accessPolicy ||
            !owner.accessHistory?.some(
              (grant) => grant.packageDigest === verified.packageDigest && !grant.revoked
            ) ||
            !namespaces.some(
              (r) => matches(r) && r.lifecycle?.enabled === false && r.lifecycle.installed !== false
            )
          )
            throw error;
          previousDigest = owner.packageDigest;
        }
      }
      if (
        rollbackFrom !== undefined &&
        (!requestedByShop ||
          !previousDigest ||
          previousDigest !== rollbackFrom ||
          previousDigest === verified.packageDigest ||
          pointer(directory, 'previous') !== version)
      )
        fail('extension_recovery_version_changed');
      const canRestore =
        requestedByShop &&
        !rollbackFrom &&
        previous &&
        previous !== version &&
        normalized.length === 1 &&
        (sharedPlan
          ? installations.length >= 2 && installations.length <= 100
          : reviewedSource &&
            installations.length === 1 &&
            installations[0].pendingAccessConsent?.selectionDigest) &&
        installations.every(
          (row) =>
            row.version === previous &&
            consentService.approvedDigest(row) === previousDigest &&
            row.pendingAccessConsent?.packageDigest === verified.packageDigest
        );
      journal = {
        ...(canRestore && { beforePromotion: installationFingerprint(installations) }),
        sharedPlan,
        rollbackFrom,
        id,
        version,
        packageDigest: verified.packageDigest,
        previous,
        previousDigest,
        enableScopes: normalized,
      };
    }
    const resuming = fs.existsSync(journalFile);
    if (sharedPlan) {
      if (
        !requestedByShop ||
        normalized.length !== 1 ||
        !journal.previousDigest ||
        (!resuming &&
          installations.some(
            (row) => row.packageDigest && row.packageDigest !== journal.previousDigest
          ))
      )
        fail('extension_shared_review_required');
      await require('./extension-shared-update').verify(
        db,
        installations,
        targetDescriptor,
        sharedPlan,
        normalized[0],
        resuming ? journal : null,
        rollbackFrom
      );
    }
    let recheckAssignment;
    if (!resuming) {
      if (desktopPolicy)
        recheckAssignment = await require('./extension-device-policy').verifyStartup(
          db,
          targetDescriptor,
          consentRows.filter(
            ({ row, grant }) => grant === row.pendingAccessConsent && grant.assignment
          ),
          desktopPolicy
        );
      // Check each new grant before switching the host, leaving existing and
      // offline installations alone. A journal already in progress must finish.
      for (const { row, grant } of consentRows) {
        if (grant !== row.pendingAccessConsent) continue;
        if (grant.assignment)
          await require('./extension-device-policy').assertAssignment(
            db,
            { license: row.license, branchId: row.branch_id },
            targetDescriptor,
            grant.assignment
          );
      }
      // A queued package may reuse a grant with no assignment metadata.
      // Check the requesting till before committing, including local ZIPs.
      if (requestedByShop && !rollbackFrom && process.env.POSNIC_MANAGED_PROFILE)
        await require('./extension-device-policy').assertDeviceBranches(db, [
          ...normalized.map((scope) => scope.branchId),
          ...consentRows
            .filter(({ row, grant }) => grant === row.pendingAccessConsent)
            .map(({ row }) => row.branch_id),
        ]);
    }
    {
      // Startup may have waited for device or branch checks. Finish all asynchronous
      // reads before evaluating release decisions and committing the journal.
      // A partial commit may already have promoted some grants. Those grants
      // still need their exact source and receipt checked during recovery.
      const pending = resuming
        ? consentRows
        : consentRows.filter(({ row, grant }) => grant === row.pendingAccessConsent);
      if (!resuming && !rollbackFrom && requestedByShop) {
        if (legacySource && !targetDescriptor.accessPolicy) fail('extension_assignment_changed');
        const marketplace = require('./extension-marketplace');
        await marketplace.verifyPending(
          targetDescriptor,
          pending.map(({ row, grant }) => marketplace.pendingSource(row, grant, legacySource)),
          privateUpdate
        );
      }
      const sources = sharedPlan
        ? pending
            .filter(({ grant }) => grant.reviewedSource)
            .map(({ row }) => ({ license: row.license, branchId: row.branch_id }))
        : reviewedSource
          ? normalized
          : [];
      const review = require('./extension-release-review');
      const queue = require('./extension-install-queue');
      const pins = await Promise.all(
        sources.map((scope) => queue.readSource(db, scope, id, verified.packageDigest, true))
      );
      const selections = [];
      for (const { row, grant } of pending)
        if (grant.selectionDigest || (!rollbackFrom && grant.archiveReview)) {
          // Older archive approvals may predate a saved group. Recheck them
          // before committing so a missing fingerprint requires fresh consent.
          const validate = await require('./extension-github').checkSelection(
            db,
            { license: row.license, branchId: row.branch_id },
            targetDescriptor,
            grant.selectionDigest,
            { root, publicKey },
            true
          );
          if (validate) selections.push(validate);
        }
      // A replica refresh during policy or source verification can move a
      // branch. Check all new grants together before writing the journal.
      const grants = pending.map(({ row }) => ({ license: row.license, branchId: row.branch_id }));
      if (!(await scopesCurrent(db, normalized.concat(grants))))
        fail('extension_assignment_changed');
      // Keep the verified device and source pinned across consent
      // and source checks. An existing journal must still finish offline.
      if (recheckAssignment) await recheckAssignment();
      for (const validateSelection of selections) validateSelection();
      if (pins.length) {
        const decisions = review.approvals();
        for (const source of pins) queue.assertSource(id, source, decisions);
      }
      for (const { grant } of pending)
        if (grant.archiveReview) review.checkReceipt(root, targetDescriptor, grant.archiveReview);
      // Older packages queue directly, without a pending consent record.
      if (privateUpdate)
        review.checkReceipt(root, targetDescriptor, { sha256: privateUpdate, status: 'approved' });
      review.assertApprovedPackage(root, targetDescriptor);
      removeInterruptedWrites(directory);
      if (!resuming) {
        assertQueued?.();
        atomicWrite(journalFile, JSON.stringify(journal));
      }
    }
    // Approval and source checks have succeeded. A lost acknowledgement
    // here leaves the activation journal available for a safe restart.
    if (cleanup) {
      await cleanup();
      require('./extension-release-review').assertApprovedPackage(root, targetDescriptor);
    }
    if (!journal.beforePromotion && journal.previous && journal.previous !== version)
      atomicWrite(path.join(directory, 'previous'), journal.previous + '\n');
    atomicWrite(path.join(directory, 'current'), version + '\n');
    // The journal protects interrupted activation until the pointer and
    // installation records agree. Never classify this product as new again.
    const marker = path.join(directory, '.first-stage.json');
    if (fs.lstatSync(marker, { throwIfNoEntry: false })?.isFile()) fs.unlinkSync(marker);
    if (afterPointer) await afterPointer();
    if (
      !targetDescriptor.accessPolicy &&
      journal.previousDigest &&
      journal.previousDigest !== verified.packageDigest
    ) {
      await db
        .collection('extension_installations')
        .updateMany(
          { extensionId: id, packageDigest: journal.previousDigest },
          { $set: { packageDigest: verified.packageDigest, version } }
        );
    }
    for (const { row, grant } of consentRows) {
      const written = await db.collection('extension_installations').updateOne(
        { _id: row._id, accessRevision: row.accessRevision },
        {
          $set: {
            packageDigest: verified.packageDigest,
            version,
            accessConsent: grant,
            ...(row.packageDigest !== verified.packageDigest
              ? {
                  previousApprovedDigest: consentService.approvedDigest(row),
                }
              : {}),
          },
          ...(journal.rollbackFrom
            ? { $addToSet: { quarantinedDigests: journal.rollbackFrom } }
            : {}),
          $unset: { pendingAccessConsent: '' },
        }
      );
      if (written.matchedCount !== 1) fail('extension_access_revision_conflict');
    }
    for (const scope of journal.enableScopes) {
      const filter = {
        license: new ObjectId(scope.license),
        branch_id: new ObjectId(scope.branchId),
        extensionId: id,
      };
      // Deterministic identity prevents duplicate enablement on repeat installs.
      const installationId = crypto
        .createHash('sha256')
        .update(`${scope.license}:${scope.branchId}:${id}`)
        .digest('hex');
      await db.collection('extension_installations').updateOne(
        filter,
        {
          $set: { packageDigest: verified.packageDigest, version, enabled: true },
          $setOnInsert: { _id: installationId },
          ...(journal.rollbackFrom
            ? { $addToSet: { quarantinedDigests: journal.rollbackFrom } }
            : {}),
        },
        { upsert: true }
      );
    }
    // Keep the existing rollback pointer until branch records have committed.
    if (journal.beforePromotion && journal.previous && journal.previous !== version)
      atomicWrite(path.join(directory, 'previous'), journal.previous + '\n');
    fs.unlinkSync(journalFile);
    return {
      id,
      version,
      packageDigest: verified.packageDigest,
      previous: journal.previous,
      restartRequired: true,
    };
  } finally {
    await lock.release();
  }
}
module.exports = {
  assertRealDirectory,
  scopesCurrent,
  restoreUncommitted,
  activateStagedVersion,
  pointer,
  assertStateCompatibility,
  checkoutPending,
};
