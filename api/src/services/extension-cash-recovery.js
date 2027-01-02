'use strict';
const { createHash } = require('node:crypto');
const { confirmCash } = require('./extension-payments');

function unavailable() {
  throw Object.assign(
    new Error('Cash recovery changed or is unavailable. Check the original sale before retrying.'),
    { status: 409, code: 'extension_cash_recovery_unavailable' }
  );
}

async function disabledBranch(db, scope, id) {
  if (typeof id !== 'string' || !/^[a-z][a-z0-9.-]{2,99}$/.test(id)) unavailable();
  const key = { license: scope.license, branch_id: scope.branchId, extensionId: id };
  const installation = await db
    .collection('extension_installations')
    .findOne({ ...key, enabled: true });
  const state = await db.collection('extension_namespaces').findOne(
    {
      ...key,
      'lifecycle.enabled': false,
      'lifecycle.installed': { $ne: false },
      pending: { $exists: false },
    },
    { projection: { lifecycle: 1 } }
  );
  if (!installation || !state) unavailable();
  return {
    filter: {
      ...key,
      method: 'cash',
      status: { $in: ['pending', 'submitting'] },
      provider: { $exists: false },
      providerCommitDocument: { $exists: false },
    },
    revision: [installation.packageDigest, state.lifecycle.generation],
  };
}

function review(row, revision, manager) {
  const resume = row.status === 'submitting';
  if (
    !/^[a-f0-9]{24}$/i.test(manager) ||
    !/^[a-f0-9]{64}$/.test(row._id) ||
    !/^[a-f0-9]{24}$/.test(row.actorId) ||
    !row.saleId ||
    !row.stockOperationId ||
    !Number.isSafeInteger(row.valueMinor) ||
    row.valueMinor <= 0 ||
    !/^[A-Z]{3}$/.test(row.currency?.currencyCode || '') ||
    !Number.isInteger(row.currency.currencyDigits) ||
    row.currency.currencyDigits < 0 ||
    row.currency.currencyDigits > 4 ||
    !(row.createdAt instanceof Date)
  )
    unavailable();
  if (
    resume &&
    (!row.attempt?.id ||
      row.attempt.authorized !== true ||
      !row.commitDocument ||
      row.confirmation?.method !== 'cash' ||
      !Number.isSafeInteger(row.confirmation.tenderMinor))
  )
    unavailable();
  if (!resume && (row.attempt || row.confirmation || row.commitDocument)) unavailable();
  const confirmation = createHash('sha256')
    .update(
      JSON.stringify([
        manager,
        revision,
        row.license,
        row.branch_id,
        row.extensionId,
        row.actorId,
        row._id,
        row.digest,
        row.saleId,
        row.stockOperationId,
        row.valueMinor,
        row.currency,
        row.status,
        row.attempt?.id,
        row.attempt?.digest,
        row.createdAt,
      ])
    )
    .digest('hex');
  return {
    paymentId: row._id,
    saleId: String(row.saleId),
    createdAt: row.createdAt,
    valueMinor: row.valueMinor,
    currencyCode: row.currency.currencyCode,
    currencyDigits: row.currency.currencyDigits,
    resume,
    confirmation,
    ...(resume ? { tenderMinor: row.confirmation.tenderMinor } : {}),
  };
}

async function list(db, scope, manager, id) {
  const { filter, revision } = await disabledBranch(db, scope, id);
  const rows = await db
    .collection('extension_payments')
    .find(filter)
    .sort({ createdAt: 1 })
    .limit(51)
    .toArray();
  const items = [];
  let needsReview = rows.length > 50;
  for (const row of rows.slice(0, 50)) {
    try {
      items.push(review(row, revision, manager));
    } catch (error) {
      if (error.code !== 'extension_cash_recovery_unavailable') throw error;
      needsReview = true;
    }
  }
  return { items, needsReview, branch: scope.branch.branch_name || String(scope.branchId) };
}

async function settle(db, scope, manager, input, revalidate) {
  if (
    input?.cashReceived !== true ||
    typeof input.paymentId !== 'string' ||
    !/^[a-f0-9]{64}$/.test(input.paymentId) ||
    !Number.isSafeInteger(input.tenderMinor) ||
    Object.keys(input).some(
      (k) => !['id', 'paymentId', 'cashReceived', 'tenderMinor', 'confirmation'].includes(k)
    )
  )
    unavailable();
  const { filter, revision } = await disabledBranch(db, scope, input.id);
  const payments = db.collection('extension_payments', { writeConcern: { j: true } });
  const row = await payments.findOne({ ...filter, _id: input.paymentId });
  if (!row) unavailable();
  const current = review(row, revision, manager);
  if (
    input.confirmation !== current.confirmation ||
    input.tenderMinor < current.valueMinor ||
    (current.resume && input.tenderMinor !== current.tenderMinor)
  )
    unavailable();
  await revalidate();
  const latest = await disabledBranch(db, scope, input.id);
  if (JSON.stringify(latest.revision) !== JSON.stringify(revision)) unavailable();
  // Keep the original sale owner and stock allocation. Record the approving
  // manager separately before entering the existing idempotent sale writer.
  const operationId = current.resume ? row.attempt.id : 'cash-recovery-' + current.confirmation;
  const { assertSaleDestination, assertRecoveryClaim } = require('./extension-sale-commit');
  assertSaleDestination(db);
  const claimId = require('node:crypto').randomUUID();
  const audit = {
    manager,
    operationId,
    claimId,
    tenderMinor: input.tenderMinor,
    reviewedAt: new Date(),
  };
  const expected = {
    ...filter,
    _id: row._id,
    status: row.status,
    saleId: row.saleId,
    actorId: row.actorId,
    digest: row.digest,
    valueMinor: row.valueMinor,
    stockOperationId: row.stockOperationId,
    currency: row.currency,
    confirmation: row.confirmation || { $exists: false },
    attempt: row.attempt || { $exists: false },
  };
  if (current.resume) {
    const claimed = await payments.updateOne(
      {
        ...expected,
        'cashRecoveryResumes.49': { $exists: false },
      },
      {
        $push: { cashRecoveryResumes: audit },
      }
    );
    if (!claimed.matchedCount) unavailable();
    await assertRecoveryClaim(db, row, 'cashRecoveryResumes', claimId);
  }
  const result = await confirmCash(
    {
      db,
      scope,
      extensionId: input.id,
      actorId: row.actorId,
      operationId,
    },
    { paymentId: row._id, tenderMinor: input.tenderMinor },
    current.resume ? { resumeOnly: true } : { cashRecovery: { expected, audit } }
  );
  if (result.status !== 'paid') unavailable();
  return { status: 'paid', saleId: current.saleId, changeMinor: result.changeMinor };
}

module.exports = { list, settle, disabledBranch };
