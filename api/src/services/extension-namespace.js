'use strict';
const crypto = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { ObjectId } = require('mongodb');
const fingerprint = require('../utils/order-request-fingerprint');
const fail = (code, status = 409) => {
  const error = new Error(code);
  error.code = code;
  error.status = status;
  throw error;
};
const objectId = (value) => {
  if (!/^[a-f\d]{24}$/i.test(String(value ?? ''))) fail('extension_scope_invalid', 403);
  return new ObjectId(String(value));
};
const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const json = (value, max = 1024 * 1024) => {
  let serialized;
  try {
    serialized = JSON.stringify(value);
  } catch {
    fail('extension_plan_invalid', 422);
  }
  if (!serialized || Buffer.byteLength(serialized) > max) fail('extension_plan_too_large', 422);
  const copy = JSON.parse(serialized);
  const walk = (node, depth = 0) => {
    if (depth > 40) fail('extension_plan_too_deep', 422);
    if (node && typeof node === 'object')
      for (const [key, child] of Object.entries(node)) {
        if (
          ['__proto__', 'constructor', 'prototype'].includes(key) ||
          key.startsWith('$') ||
          key.includes('.')
        )
          fail('extension_plan_key_invalid', 422);
        walk(child, depth + 1);
      }
  };
  walk(copy);
  return copy;
};
function identity(scope, extensionId) {
  if (!/^[a-z][a-z0-9.-]{2,99}$/.test(extensionId || '')) fail('extension_id_invalid', 422);
  const license = objectId(scope?.license),
    branchId = objectId(scope?.branchId);
  return {
    _id: hash(`${license}:${branchId}:${extensionId}`),
    license,
    branch_id: branchId,
    extensionId,
  };
}
function authorize(descriptor, command, actor) {
  const required = descriptor.commands?.[command?.type];
  if (
    !Array.isArray(required) ||
    required.length === 0 ||
    required.some((permission) => !actor.permissions?.includes(permission))
  )
    fail('extension_command_forbidden', 403);
}
// A restore can change the schema without advancing the command revision.
// Keep legacy unversioned data readable, but never strip an existing version.
function assertStateVersion(state, descriptor, previousVersion) {
  if (
    (state?.version !== undefined && state.version !== descriptor.initialState?.version) ||
    (previousVersion !== undefined && state?.version === undefined)
  )
    fail('extension_state_version_incompatible');
}

// Keep the database's replication requirement and timeout. A plan must
// survive before dispatch, and receipts and emergency stops before success.
function durableCollection(db, name) {
  const { w, wtimeoutMS } = db.writeConcern || {};
  return db.collection(name, {
    writeConcern: { w: w === 0 ? 1 : w, wtimeoutMS, journal: true },
  });
}

function versionFilter(version) {
  return version === undefined
    ? { 'data.version': { $exists: false } }
    : { $expr: { $eq: ['$data.version', { $literal: version }] } };
}

// A restored backup can have the same schema and revision but different
// records. Compare the original state atomically at claim and decision time.
function stateFilter(data) {
  return data === undefined
    ? { data: { $exists: false } }
    : { $expr: { $eq: ['$data', { $literal: data }] } };
}

async function readNamespace(db, scope, descriptor, actor) {
  if (!actor.permissions?.includes('read')) fail('extension_read_forbidden', 403);
  const key = identity(scope, descriptor.id);
  const row = await db.collection('extension_namespaces').findOne(key);
  assertStateVersion(row?.data, descriptor);
  return {
    revision: row?.revision || 0,
    state: row?.data || json(descriptor.initialState),
    busy: Boolean(row?.pending),
    recoveryOperation: row?.pending?.operationId || null,
  };
}

/** Run one installed extension command through a durable single-writer lane.
 * No lease expiry: an interrupted request is resumed by its operation identity.
 * The plan and the original state are persisted before any host effect begins.
 * A plan carries at most one host effect, which must itself be durable and
 * all-or-compensate. The core executor is never supplied by an HTTP body.
 */
async function executeNamespace(db, scope, descriptor, actor, input, dependencies) {
  const key = identity(scope, descriptor.id),
    actorId = String(objectId(actor?.userId));
  const command = json(input?.command, 64 * 1024);
  authorize(descriptor, command, actor);
  if (dependencies.authorizeCommand) await dependencies.authorizeCommand(command);
  if (
    !/^[a-zA-Z0-9:_-]{16,160}$/.test(input?.requestKey || '') ||
    !Number.isSafeInteger(input?.expectedRevision) ||
    input.expectedRevision < 0
  )
    fail('extension_request_invalid', 422);
  const operationId = hash(`${key._id}:${input.requestKey}`);
  const digest = fingerprint({ actorId, command, expectedRevision: input.expectedRevision });
  const receipts = durableCollection(db, 'extension_command_receipts');
  const namespaces = durableCollection(db, 'extension_namespaces');
  const previous = await receipts.findOne({ _id: operationId });
  if (previous) {
    if (previous.digest !== digest || previous.namespaceId !== key._id)
      fail('extension_request_conflict');
    if (!['completed', 'rejected'].includes(previous.status)) fail('extension_recovery_required');
    const active = await namespaces.findOne(
      { ...key, 'pending.operationId': operationId },
      { projection: { pending: 1, revision: 1, data: 1 } }
    );
    if (active) {
      // An indexed receipt can outlive a partial restore. Older journals
      // have no state digest, so check compatibility before unlocking.
      assertStateVersion(active.data, descriptor);
      const receipt = decisionReceipt(key, active, previous.completedAt);
      if (!receipt || !isDeepStrictEqual(previous, { _id: operationId, ...receipt }))
        fail('extension_recovery_required');
      await releaseDecision(namespaces, key, active);
    }
    if (previous.status === 'completed') return previous.result;
    fail(previous.failureCode);
  }
  try {
    await namespaces.insertOne({ ...key, revision: 0, data: json(descriptor.initialState) });
  } catch (error) {
    if (error.code !== 11000) throw error;
  }
  let row = await namespaces.findOne(key);
  if (row.lifecycle?.enabled === false) fail('extension_disabled', 403);
  assertStateVersion(row.data, descriptor);
  const originalVersion = row.data?.version;
  if (row.pending && row.pending.operationId !== operationId)
    fail('extension_operation_in_progress');
  if (row.pending?.digest && row.pending.digest !== digest) fail('extension_request_conflict');
  if (!row.pending) {
    if (
      descriptor.packageDigest !== undefined &&
      (typeof descriptor.packageDigest !== 'string' ||
        !/^[a-f0-9]{64}$/.test(descriptor.packageDigest))
    )
      fail('extension_install_digest_changed');
    // Recheck the result after reading an unlocked lane: another identical
    // request may have committed while this request was waiting for MongoDB.
    const completed = await receipts.findOne({ _id: operationId });
    if (completed) {
      if (completed.digest !== digest || completed.namespaceId !== key._id)
        fail('extension_request_conflict');
      if (completed.status === 'completed') return completed.result;
      if (completed.status === 'rejected') fail(completed.failureCode);
      fail('extension_recovery_required');
    }
    if (row.revision !== input.expectedRevision) fail('extension_revision_conflict');
    // A planner may mutate the state object it receives.
    const originalData = structuredClone(row.data);
    const resources = descriptor.contextNeeds?.[command.type] || [];
    const selection =
      resources.length && descriptor.readContext
        ? json(await descriptor.readContext({ state: row.data, command }), 16 * 1024)
        : undefined;
    const prepared = dependencies.prepareContext
      ? await dependencies.prepareContext({
          db,
          scope,
          state: row.data,
          command,
          extensionId: descriptor.id,
          roundGrossUnit: descriptor.salesWorkspace?.policies?.inclusivePriceEntry === true,
          allowCounterPriceOverride:
            descriptor.salesWorkspace?.policies?.allowCounterPriceOverride === true,
          resources,
          selection,
        })
      : {};
    const plan = json(
      await descriptor.plan({
        state: row.data,
        revision: row.revision,
        command,
        actor: json(actor),
        operationId,
        context: json({ ...prepared, serverTime: new Date().toISOString() }),
      })
    );
    if (
      !plan ||
      !Array.isArray(plan.effects) ||
      plan.effects.length > 1 ||
      !plan.state ||
      typeof plan.state !== 'object' ||
      Array.isArray(plan.state)
    )
      fail('extension_plan_invalid', 422);
    assertStateVersion(plan.state, descriptor, originalVersion);
    // Results deliberately contain references and booleans only. Basket and
    // receipt payloads must be read from current state, so deletion cannot be
    // undone by replaying an old successful command's result cache.
    if (
      !plan.result ||
      typeof plan.result !== 'object' ||
      Array.isArray(plan.result) ||
      Object.entries(plan.result).some(
        ([name, value]) =>
          !/^[a-zA-Z][a-zA-Z0-9]*$/.test(name) ||
          !(
            typeof value === 'boolean' ||
            (name.endsWith('Id') &&
              typeof value === 'string' &&
              /^[a-zA-Z0-9:_-]{1,160}$/.test(value))
          )
      )
    )
      fail('extension_result_invalid', 422);
    // Older sync agents copied item replay fences between installations while
    // namespace counters stayed local. Raise the counter once, before claiming
    // a NEW command. Never renumber a pending command: some of its effects may
    // already have committed. Item receipts and stock remain untouched.
    let sequenceFloor = row.effectSequence || 0;
    if (row.localStockFenceVersion !== 1) {
      const field = `extension_stock_streams.${key._id}.sequence`;
      const cursor = db.collection('items').find(
        {
          license: key.license,
          [field]: { $exists: true },
          $or: [{ branch_id: key.branch_id }, { 'branch_access.branch_id': key.branch_id }],
        },
        { projection: { [field]: 1 } }
      );
      for await (const item of cursor) {
        const receiptSequence = item.extension_stock_streams?.[key._id]?.sequence;
        if (!Number.isSafeInteger(receiptSequence) || receiptSequence < 0)
          fail('extension_stock_receipt_invalid');
        sequenceFloor = Math.max(sequenceFloor, receiptSequence);
      }
    }
    const sequence = sequenceFloor + 1;
    if (dependencies.authorizeCommand) await dependencies.authorizeCommand(command);
    if (!Number.isSafeInteger(sequence)) fail('extension_sequence_exhausted');
    const locked = await namespaces.updateOne(
      {
        ...key,
        revision: row.revision,
        ...stateFilter(originalData),
        pending: { $exists: false },
        'lifecycle.enabled': { $ne: false },
        'lifecycle.generation':
          row.lifecycle?.generation === undefined ? { $exists: false } : row.lifecycle.generation,
        effectSequence: row.effectSequence === undefined ? { $exists: false } : row.effectSequence,
      },
      {
        $set: {
          effectSequence: sequence,
          localStockFenceVersion: 1,
          pending: {
            sequence,
            operationId,
            digest,
            phase: 'planned',
            originalStateDigest: fingerprint({ data: originalData }),
            actorId,
            permissions: actor.permissions.filter((permission) =>
              ['read', 'write', 'manage'].includes(permission)
            ),
            plan,
            requestKey: input.requestKey,
            expectedRevision: input.expectedRevision,
            command,
            extensionVersion: descriptor.version,
            ...(descriptor.packageDigest && { packageDigest: descriptor.packageDigest }),
            startedAt: new Date(),
          },
        },
      }
    );
    row = await namespaces.findOne(key);
    assertStateVersion(row.data, descriptor, originalVersion);
    if (locked.modifiedCount !== 1 && row.pending?.operationId !== operationId) {
      if (!row.pending && !isDeepStrictEqual(originalData, row.data))
        fail('extension_revision_conflict');
      fail('extension_operation_in_progress');
    }
    if (row.pending?.digest !== digest) fail('extension_request_conflict');
  }
  // Older plans predate package pins. Preserve their existing version check,
  // but never let a new plan resume under a different build of the same version.
  if (
    row.pending.extensionVersion !== descriptor.version ||
    (Object.hasOwn(row.pending, 'packageDigest') &&
      (typeof row.pending.packageDigest !== 'string' ||
        !/^[a-f0-9]{64}$/.test(row.pending.packageDigest) ||
        row.pending.packageDigest !== descriptor.packageDigest))
  )
    fail('extension_recovery_version_mismatch');
  if (row.pending.phase === 'planned') {
    if (Object.hasOwn(row.pending, 'receipt')) fail('extension_recovery_required');
    assertStateVersion(row.pending.plan.state, descriptor, row.data?.version);
    // Preserve recovery of plans created before this field existed.
    if (
      Object.hasOwn(row.pending, 'originalStateDigest') &&
      row.pending.originalStateDigest !== fingerprint({ data: row.data })
    )
      fail('extension_recovery_required');
    // Keep the compare-and-set input independent of any in-place changes
    // made by a host effect or finalizer.
    const claim = structuredClone(row.pending);
    const effectResults = [];
    for (const effect of row.pending.plan.effects) {
      effectResults.push(
        await dependencies.executeEffect(
          {
            db,
            scope,
            actorId,
            permissions: row.pending.permissions || [],
            extensionId: descriptor.id,
            roundGrossUnit: descriptor.salesWorkspace?.policies?.inclusivePriceEntry === true,
            allowCounterPriceOverride:
              descriptor.salesWorkspace?.policies?.allowCounterPriceOverride === true,
            operationId,
            sequence: row.pending.sequence,
          },
          effect
        )
      );
    }
    if (effectResults.some((result) => result?.rejected === true)) {
      const reason = effectResults.find((result) => result?.rejected)?.failureCode;
      const failureCode =
        typeof reason === 'string' && /^extension_[a-z_]{1,100}$/.test(reason)
          ? reason
          : 'extension_effect_rejected';
      await namespaces.updateOne(
        {
          ...key,
          ...stateFilter(row.data),
          revision: input.expectedRevision,
          pending: { $eq: claim },
        },
        {
          $set: {
            'pending.phase': 'rejected',
            'pending.failureCode': failureCode,
            'pending.receipt': {
              digest,
              namespaceId: key._id,
              status: 'rejected',
              failureCode,
              completedAt: new Date(),
            },
          },
        }
      );
    } else {
      const nextState = descriptor.finalize
        ? json(await descriptor.finalize(row.pending.plan.state, effectResults))
        : row.pending.plan.state;
      assertStateVersion(nextState, descriptor, row.data?.version);
      const hostActions = row.pending.plan.effects.flatMap((effect, index) =>
        ['payment.cash', 'payment.split'].includes(effect.kind) &&
        effectResults[index]?.status === 'paid'
          ? [{ type: 'cash-sale-completed', saleId: effectResults[index].saleId }]
          : []
      );
      const result = completedResult({ ...row.pending, hostActions }, input.expectedRevision);
      await namespaces.updateOne(
        {
          ...key,
          ...stateFilter(row.data),
          revision: input.expectedRevision,
          pending: { $eq: claim },
        },
        {
          $set: {
            data: nextState,
            revision: input.expectedRevision + 1,
            'pending.hostActions': hostActions,
            // Commit the receipt with the state. A restored till must never
            // repeat an effect to fill a gap in the separate receipt index.
            'pending.receipt': {
              digest,
              namespaceId: key._id,
              status: 'completed',
              result,
              completedAt: new Date(),
            },
            'pending.committedStateDigest': fingerprint({ data: nextState }),
            'pending.phase': 'applied',
          },
        }
      );
    }
    row = await namespaces.findOne(key);
    assertStateVersion(row.data, descriptor, originalVersion);
  }
  if (row.pending?.operationId !== operationId) {
    const completed = await receipts.findOne({
      _id: operationId,
      namespaceId: key._id,
      digest,
      status: 'completed',
    });
    if (completed) return completed.result;
    fail('extension_recovery_required');
  }
  const receipt = decisionReceipt(key, row, row.pending.receipt?.completedAt ?? new Date());
  if (!receipt || receipt.digest !== digest) fail('extension_recovery_required');
  const id = { _id: operationId };
  const saved = await receipts.updateOne(id, { $setOnInsert: receipt }, { upsert: true });
  if (saved.matchedCount && !isDeepStrictEqual(await receipts.findOne(id), { ...id, ...receipt }))
    fail('extension_recovery_required');
  await releaseDecision(namespaces, key, row);
  if (receipt.status === 'rejected') fail(receipt.failureCode);
  return receipt.result;
}

async function releaseDecision(namespaces, key, row) {
  const released = await namespaces.updateOne(
    { ...key, ...stateFilter(row.data), revision: row.revision, pending: { $eq: row.pending } },
    { $unset: { pending: '' } }
  );
  // Another retry may already have completed the same cleanup.
  if (
    !released.modifiedCount &&
    (await namespaces.findOne(
      { ...key, 'pending.operationId': row.pending.operationId },
      { projection: { _id: 1 } }
    ))
  )
    fail('extension_recovery_required');
}

function completedResult(pending, revision) {
  const result = { ...pending.plan.result, revision: revision + 1 };
  // Only trusted effects may request host hardware, never a worker result.
  delete result.hostActions;
  if (pending.hostActions?.length) result.hostActions = pending.hostActions;
  return result;
}

function decisionReceipt(key, row, completedAt) {
  const p = row.pending;
  if (
    !['applied', 'rejected'].includes(p.phase) ||
    !Number.isSafeInteger(p.expectedRevision) ||
    p.expectedRevision < 0 ||
    row.revision !== p.expectedRevision + (p.phase === 'applied' ? 1 : 0)
  )
    return;
  if (!(completedAt instanceof Date) || !Number.isFinite(completedAt.getTime())) return;
  if (p.phase === 'applied' && !p.plan?.result) return;
  // A refusal retains the original input. A completed command may have
  // finalized a different state from its plan. Older receipts lack these pins.
  const field = p.phase === 'rejected' ? 'originalStateDigest' : 'committedStateDigest';
  if (Object.hasOwn(p, field) && p[field] !== fingerprint({ data: row.data })) return;
  if (
    p.phase === 'rejected' &&
    (typeof p.failureCode !== 'string' || !/^extension_[a-z_]{1,100}$/.test(p.failureCode))
  )
    return;
  const receipt = {
    namespaceId: key._id,
    digest: p.digest,
    completedAt,
    ...(p.phase === 'applied'
      ? { status: 'completed', result: completedResult(p, p.expectedRevision) }
      : { status: 'rejected', failureCode: p.failureCode }),
  };
  if (Object.hasOwn(p, 'receipt') && !isDeepStrictEqual(p.receipt, receipt)) return;
  return receipt;
}

// A backup can land between receipt insertion and journal cleanup. Only
// reconcile a terminal receipt. Never run a restored plan or return hardware
// actions to the installer. The caller holds the host activation lock.
async function terminalCleanup(db, scope, descriptor, row, { stopForCapture, recheck } = {}) {
  const key = identity(scope, descriptor.id);
  const p = row.pending;
  if (
    row._id !== key._id ||
    p?.packageDigest !== descriptor.packageDigest ||
    p.extensionVersion !== descriptor.version ||
    typeof p.actorId !== 'string' ||
    !/^[a-f0-9]{24}$/.test(p.actorId) ||
    typeof p.requestKey !== 'string' ||
    !/^[a-zA-Z0-9:_-]{16,160}$/.test(p.requestKey) ||
    p.operationId !== hash(`${key._id}:${p.requestKey}`) ||
    p.digest !==
      fingerprint({ actorId: p.actorId, command: p.command, expectedRevision: p.expectedRevision })
  )
    return;
  const receipts = durableCollection(db, 'extension_command_receipts');
  if (
    stopForCapture &&
    (p.phase !== 'applied' ||
      !p.receipt ||
      !p.committedStateDigest ||
      !/^[a-f0-9]{24}$/i.test(stopForCapture.actorId || ''))
  )
    return;
  const id = { _id: p.operationId };
  const indexed = await receipts.findOne(id);
  // Activation's cross-shop inventory projects only data.version. Read the
  // complete state of this one approved branch and fence the later cleanup.
  const namespaces = durableCollection(db, 'extension_namespaces');
  const match = { ...key, revision: row.revision, pending: { $eq: p } };
  const current = await namespaces.findOne(match, { projection: { data: 1 } });
  if (!current) return;
  // The projected inventory may predate a migration at the same revision.
  assertStateVersion(current.data, descriptor);
  const receipt = decisionReceipt(
    key,
    { ...row, data: current.data },
    indexed ? indexed.completedAt : p.receipt?.completedAt
  );
  // Older backups have only the index. A missing index requires the exact
  // receipt committed with the state, and conflicting copies always block.
  if (!receipt) return;
  const expected = { ...id, ...receipt };
  if (indexed && !isDeepStrictEqual(indexed, expected)) return;
  return async () => {
    if (recheck) await recheck();
    const unchanged = { ...match, ...stateFilter(current.data) };
    if (!indexed) {
      if (!(await namespaces.findOne(unchanged, { projection: { _id: 1 } })))
        fail('extension_activation_operation_pending');
      await receipts.updateOne(id, { $setOnInsert: receipt }, { upsert: true });
    }
    if (!isDeepStrictEqual(await receipts.findOne(id), expected))
      fail('extension_activation_operation_pending');
    // Receipt indexing is a separate durable write. Recheck the capture
    // even on a retry where the index entry already exists.
    if (recheck) await recheck();
    const update = { $unset: { pending: '' } };
    if (stopForCapture) {
      // Never expose a running branch between releasing the completed
      // command and making the original capture available to Recovery.
      const generation = (row.lifecycle?.generation || 0) + 1;
      if (!Number.isSafeInteger(generation)) fail('extension_lifecycle_sequence_exhausted');
      const event = { generation, actorId: stopForCapture.actorId, changedAt: new Date() };
      unchanged.lifecycle =
        row.lifecycle === undefined ? { $exists: false } : { $eq: row.lifecycle };
      unchanged.lifecycleAuditPending = { $exists: false };
      update.$set = {
        lifecycle: { ...event, enabled: false, installed: true },
        lifecycleAuditPending: { ...event, action: 'disabled', version: descriptor.version },
      };
    }
    const changed = await namespaces.updateOne(unchanged, update);
    if (changed.modifiedCount !== 1) fail('extension_activation_operation_pending');
    if (stopForCapture) {
      require('./extension-desktop-grants').revokeForScope(db, scope, descriptor.id);
      await flushLifecycleAudit(db, key);
    }
  };
}

async function recoverNamespace(db, scope, descriptor, actor, dependencies) {
  const row = await db.collection('extension_namespaces').findOne(identity(scope, descriptor.id));
  if (!row?.pending) return { recovered: false };
  if (String(actor?.userId) !== row.pending.actorId && !actor.permissions?.includes('manage'))
    fail('extension_recovery_forbidden', 403);
  // A manager resumes a persisted authorized plan; they cannot submit a new
  // command under another person's identity or alter its saved parameters.
  const replayActor = {
    userId: row.pending.actorId,
    permissions: descriptor.commands[row.pending.command.type] || [],
  };
  return executeNamespace(
    db,
    scope,
    descriptor,
    replayActor,
    {
      requestKey: row.pending.requestKey,
      expectedRevision: row.pending.expectedRevision,
      command: row.pending.command,
    },
    dependencies
  );
}
// A single pending event is committed with the lifecycle fence. Archive it
// before admitting the next transition; no transaction-capable Mongo is needed.
async function flushLifecycleAudit(db, key) {
  const namespaces = durableCollection(db, 'extension_namespaces');
  const row = await namespaces.findOne(key);
  const event = row?.lifecycleAuditPending;
  if (!event) return;
  await durableCollection(db, 'extension_lifecycle_events').updateOne(
    { _id: `${key._id}:${event.generation}` },
    {
      $setOnInsert: {
        ...event,
        namespaceId: key._id,
        license: key.license,
        branch_id: key.branch_id,
        extensionId: key.extensionId,
      },
    },
    { upsert: true }
  );
  await namespaces.updateOne(
    { ...key, 'lifecycleAuditPending.generation': event.generation },
    { $unset: { lifecycleAuditPending: '' } }
  );
}
async function readLifecycleAudit(
  db,
  scope,
  descriptor,
  actor,
  beforeGeneration = Number.MAX_SAFE_INTEGER
) {
  if (!actor.permissions?.includes('manage')) fail('extension_manage_required', 403);
  if (!Number.isSafeInteger(beforeGeneration) || beforeGeneration < 1)
    fail('extension_audit_cursor_invalid', 422);
  const key = identity(scope, descriptor.id);
  await flushLifecycleAudit(db, key);
  return db
    .collection('extension_lifecycle_events')
    .find({
      namespaceId: key._id,
      generation: { $lt: beforeGeneration },
    })
    .sort({ generation: -1 })
    .limit(50)
    .toArray();
}
async function changeLifecycle(db, scope, descriptor, actor, action) {
  if (!actor.permissions?.includes('manage')) fail('extension_manage_required', 403);
  if (!['enabled', 'disabled', 'removed', 'restored'].includes(action))
    fail('extension_lifecycle_invalid', 422);
  const key = identity(scope, descriptor.id);
  const actorId = String(objectId(actor.userId));
  const collection = durableCollection(db, 'extension_namespaces');
  await flushLifecycleAudit(db, key);
  const existing = await collection.findOne(key);
  const row = existing || {};
  async function insertInitial(fields) {
    // A first-use stop and its audit record must be visible together. Recovery
    // may have no verified initial data until a later explicit re-enable.
    const deferred = action === 'disabled' && descriptor.initialState === undefined;
    try {
      await collection.insertOne({
        ...key,
        revision: 0,
        ...(deferred ? {} : { data: json(descriptor.initialState) }),
        ...fields,
      });
    } catch (error) {
      if (error.code === 11000) fail('extension_lifecycle_conflict');
      throw error;
    }
  }
  if (row.pending) fail('extension_operation_in_progress');
  if (action === 'enabled' || action === 'restored') assertStateVersion(row.data, descriptor);
  if (
    actor.expectedGeneration !== undefined &&
    actor.expectedGeneration !== (row.lifecycle?.generation || 0)
  )
    fail('extension_lifecycle_conflict');
  if (!existing && (action === 'enabled' || action === 'restored')) {
    if (actor.beforeWrite) await actor.beforeWrite(descriptor, action);
    require('./extension-release-review').assertAllowed({
      root: process.env.POSNIC_EXTENSIONS_ROOT,
      id: descriptor.id,
      packageDigest: descriptor.packageDigest,
    });
    await insertInitial({});
    return { enabled: true, installed: true, generation: 0 };
  }
  // A repeated request has no conditional update to detect a second
  // manager's transition while the first manager's access is checked.
  async function confirmUnchanged() {
    if (actor.beforeWrite) await actor.beforeWrite(descriptor, action);
    const latest = await collection.findOne(
      { ...key, pending: { $exists: false } },
      { projection: { lifecycle: 1, 'data.version': 1 }, readPreference: 'primary' }
    );
    if (!latest || !isDeepStrictEqual(latest.lifecycle, row.lifecycle))
      fail('extension_lifecycle_conflict');
    if (action === 'enabled' || action === 'restored') assertStateVersion(latest.data, descriptor);
  }
  if (action === 'restored' && row.lifecycle?.installed !== false) {
    await confirmUnchanged();
    return {
      enabled: row.lifecycle?.enabled !== false,
      installed: true,
      generation: row.lifecycle?.generation || 0,
    };
  }
  const installed =
    action === 'removed'
      ? false
      : action === 'restored'
        ? true
        : row.lifecycle?.installed !== false;
  const enabled = action === 'enabled';
  if (['enabled', 'disabled'].includes(action) && !installed) fail('extension_removed', 403);
  if (
    (row.lifecycle?.enabled !== false) === enabled &&
    (row.lifecycle?.installed !== false) === installed
  ) {
    await confirmUnchanged();
    if (!enabled) require('./extension-desktop-grants').revokeForScope(db, scope, descriptor.id);
    return { enabled, generation: row.lifecycle?.generation || 0 };
  }
  if (action === 'removed') {
    const unresolved = await db.collection('extension_payments').findOne({
      license: key.license,
      branch_id: key.branch_id,
      extensionId: descriptor.id,
      status: { $nin: ['paid', 'cancelled', 'rejected'] },
    });
    if (unresolved) fail('extension_payment_unresolved');
  }
  const generation = (row.lifecycle?.generation || 0) + 1;
  if (!Number.isSafeInteger(generation)) fail('extension_lifecycle_sequence_exhausted');
  if (actor.beforeWrite) await actor.beforeWrite(descriptor, action);
  if (enabled)
    require('./extension-release-review').assertAllowed({
      root: process.env.POSNIC_EXTENSIONS_ROOT,
      id: descriptor.id,
      packageDigest: descriptor.packageDigest,
    });
  const changedAt = new Date();
  const fields = {
    ...(enabled && row.data === undefined ? { data: json(descriptor.initialState) } : {}),
    lifecycle: { enabled, installed, generation, actorId, changedAt },
    lifecycleAuditPending: { generation, actorId, changedAt, action, version: descriptor.version },
  };
  if (!existing) await insertInitial(fields);
  else {
    const changed = await collection.updateOne(
      {
        ...key,
        pending: { $exists: false },
        lifecycleAuditPending: { $exists: false },
        // A complete checkout command can leave a pending payment even
        // after it releases the namespace. Require the revision we checked.
        ...(action === 'removed' ? { revision: row.revision } : {}),
        ...(enabled || action === 'restored' ? versionFilter(row.data?.version) : {}),
        ...(enabled && row.data === undefined ? { data: { $exists: false } } : {}),
        'lifecycle.generation':
          row.lifecycle?.generation === undefined ? { $exists: false } : row.lifecycle.generation,
      },
      { $set: fields }
    );
    if (changed.modifiedCount !== 1) fail('extension_lifecycle_conflict');
  }
  if (!enabled) require('./extension-desktop-grants').revokeForScope(db, scope, descriptor.id);
  await flushLifecycleAudit(db, key);
  return { enabled, installed, generation };
}
async function setEnabled(db, scope, descriptor, actor, enabled) {
  if (typeof enabled !== 'boolean') fail('extension_enabled_invalid', 422);
  return changeLifecycle(db, scope, descriptor, actor, enabled ? 'enabled' : 'disabled');
}
async function setInstalled(db, scope, descriptor, actor, installed) {
  if (typeof installed !== 'boolean') fail('extension_installed_invalid', 422);
  return changeLifecycle(db, scope, descriptor, actor, installed ? 'restored' : 'removed');
}
module.exports = {
  assertStateVersion,
  terminalCleanup,
  readNamespace,
  executeNamespace,
  recoverNamespace,
  setEnabled,
  setInstalled,
  readLifecycleAudit,
};
