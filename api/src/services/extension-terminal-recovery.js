'use strict';
const { createHash } = require('node:crypto');
const { disabledBranch } = require('./extension-cash-recovery');
const { assertPaymentLedger } = require('./extension-sale-commit');
const {
  confirmSplit,
  confirmExternalCard,
  capturedSale,
  finishCapturedSale,
} = require('./extension-payments');

function unavailable() {
  throw Object.assign(
    new Error('Check the original sale and terminal receipt. Do not take another payment.'),
    { status: 409, code: 'extension_terminal_recovery_unavailable' }
  );
}

async function branch(db, scope, id) {
  const { filter, revision } = await disabledBranch(db, scope, id);
  return {
    revision,
    filter: {
      license: filter.license,
      branch_id: filter.branch_id,
      extensionId: filter.extensionId,
      $or: [
        {
          ...filter,
          method: { $in: ['card', 'split'] },
          status: 'submitting',
          'attempt.authorized': true,
          'attempt.status': 'submitting',
          'confirmation.recording': 'external-terminal',
        },
        { method: 'card', 'provider.name': 'dojo', status: { $in: ['pending', 'submitting'] } },
      ],
    },
  };
}

async function inspect(db, scope, row, revision, manager) {
  if (!row.provider) return { item: review(row, revision, manager), operationId: row.attempt.id };
  const { reviewed, captureDigest } = await capturedSale(db, scope, row);
  const item = review(reviewed, [...revision, captureDigest, row.status], manager);
  return { item: { ...item, provider: 'dojo' }, operationId: reviewed.attempt.id, captureDigest };
}

function review(row, revision, manager) {
  const c = row.confirmation;
  if (
    !/^[a-f0-9]{24}$/i.test(manager) ||
    !/^[a-f0-9]{64}$/.test(row._id) ||
    !/^[a-f0-9]{24}$/.test(row.actorId) ||
    !row.saleId ||
    !row.stockOperationId ||
    !row.attempt.id ||
    !row.commitDocument ||
    c.method !== row.method ||
    !Number.isSafeInteger(row.valueMinor) ||
    row.valueMinor <= 0 ||
    !/^[A-Z]{3}$/.test(row.currency?.currencyCode || '') ||
    !Number.isInteger(row.currency.currencyDigits) ||
    row.currency.currencyDigits < 0 ||
    row.currency.currencyDigits > 4 ||
    !(row.createdAt instanceof Date) ||
    (row.method === 'split' &&
      (!Number.isSafeInteger(c.tenderMinor) || c.tenderMinor < c.cashMinor))
  )
    unavailable();
  assertPaymentLedger(row, row.commitDocument);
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
        row.method,
        row.attempt.id,
        row.attempt.digest,
        row.createdAt,
      ])
    )
    .digest('hex');
  return {
    paymentId: row._id,
    saleId: String(row.saleId),
    createdAt: row.createdAt,
    method: row.method,
    valueMinor: row.valueMinor,
    currencyCode: row.currency.currencyCode,
    currencyDigits: row.currency.currencyDigits,
    confirmation,
    cardMinor: row.method === 'card' ? row.valueMinor : c.cardMinor,
    ...(row.method === 'split' ? { cashMinor: c.cashMinor, tenderMinor: c.tenderMinor } : {}),
  };
}

async function list(db, scope, manager, id) {
  const { filter, revision } = await branch(db, scope, id);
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
      items.push((await inspect(db, scope, row, revision, manager)).item);
    } catch (error) {
      if (error.status !== 409) throw error;
      needsReview = true;
    }
  }
  return { items, needsReview, branch: scope.branch.branch_name || String(scope.branchId) };
}

async function settle(db, scope, manager, input, revalidate) {
  if (
    input?.receiptVerified !== true ||
    typeof input.paymentId !== 'string' ||
    !/^[a-f0-9]{64}$/.test(input.paymentId) ||
    Object.keys(input).some(
      (k) => !['id', 'paymentId', 'receiptVerified', 'confirmation'].includes(k)
    )
  )
    unavailable();
  const { filter, revision } = await branch(db, scope, input.id);
  const payments = db.collection('extension_payments', { writeConcern: { j: true } });
  const row = await payments.findOne({ ...filter, _id: input.paymentId });
  if (!row) unavailable();
  const { item, operationId, captureDigest } = await inspect(db, scope, row, revision, manager);
  if (input.confirmation !== item.confirmation) unavailable();
  await revalidate();
  const latest = await branch(db, scope, input.id);
  if (JSON.stringify(latest.revision) !== JSON.stringify(revision)) unavailable();
  const { assertSaleDestination, assertRecoveryClaim } = require('./extension-sale-commit');
  assertSaleDestination(db);
  const claimId = require('node:crypto').randomUUID();
  const claimed = await payments.updateOne(
    {
      ...filter,
      _id: row._id,
      method: row.method,
      saleId: row.saleId,
      actorId: row.actorId,
      digest: row.digest,
      valueMinor: row.valueMinor,
      stockOperationId: row.stockOperationId,
      currency: row.currency,
      confirmation: row.confirmation || { $exists: false },
      attempt: row.attempt || { $exists: false },
      status: row.status,
      provider: row.provider || { $exists: false },
      providerCommitDocument: row.providerCommitDocument || { $exists: false },
      'terminalRecoveryResumes.49': { $exists: false },
    },
    {
      $push: { terminalRecoveryResumes: { manager, operationId, claimId, reviewedAt: new Date() } },
    }
  );
  if (!claimed.matchedCount) unavailable();
  await assertRecoveryClaim(db, row, 'terminalRecoveryResumes', claimId);
  // Replay the host's already authorized sale. No terminal configuration,
  // amount, payment reference or replacement operation comes from the caller.
  const resume = row.method === 'split' ? confirmSplit : confirmExternalCard;
  const context = { db, scope, actorId: row.actorId, extensionId: input.id, operationId };
  const result = captureDigest
    ? await finishCapturedSale(context, row._id, captureDigest)
    : await resume(
        context,
        { ...row.confirmation, paymentId: row._id, terminalConfirmed: true },
        { resumeOnly: true }
      );
  if (result.status !== 'paid') unavailable();
  return { status: 'paid', saleId: String(row.saleId) };
}

module.exports = { list, settle };
