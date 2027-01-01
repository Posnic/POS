'use strict';
const { createHash } = require('node:crypto');
const { ObjectId } = require('mongodb');
const { verifySale } = require('./dojo-client');
const fail = (code) => {
  const error = new Error(code);
  error.code = code;
  error.status = 409;
  throw error;
};
const hash = (value) => createHash('sha256').update(value).digest('hex');
function identity(scope, paymentId) {
  if (
    !/^[a-f\d]{24}$/i.test(String(scope?.license)) ||
    !/^[a-f\d]{24}$/i.test(String(scope?.branchId)) ||
    !/^[A-Za-z0-9_-]{1,160}$/.test(paymentId || '')
  )
    fail('dojo_scope_invalid');
  return {
    _id: hash(`${scope.license}:${scope.branchId}:${paymentId}`),
    license: new ObjectId(String(scope.license)),
    branch_id: new ObjectId(String(scope.branchId)),
  };
}
const publicResult = (row) => ({
  id: row._id,
  status: row.status,
  paymentIntentId: row.paymentIntentId || null,
  sessionId: row.sessionId || null,
});
// Internal host service, not a public amount-taking endpoint. The caller supplies
// an immutable core quote and must reserve its payment lane before invoking it.
// No undocumented provider idempotency guarantee is assumed: an interrupted POST
// remains locked for reconciliation; retries never create another terminal sale.
async function startPayment(db, scope, quote, provider, beforeDispatch) {
  const key = identity(scope, quote.paymentId);
  if (
    !Number.isSafeInteger(quote.valueMinor) ||
    quote.valueMinor <= 0 ||
    quote.currencyCode !== 'GBP' ||
    !/^tm_[A-Za-z0-9_-]{1,180}$/.test(quote.terminalId || '') ||
    !/^[A-Za-z0-9_-]{1,120}$/.test(quote.configurationId || '') ||
    !['sandbox', 'production'].includes(provider.environment)
  )
    fail('dojo_quote_invalid');
  const binding = {
    valueMinor: quote.valueMinor,
    currencyCode: quote.currencyCode,
    terminalId: quote.terminalId,
    configurationId: quote.configurationId,
    environment: provider.environment,
  };
  const digest = hash(JSON.stringify(binding));
  // A lost response cannot tell us whether the terminal accepted a request.
  // Persist its claim to the journal before either external call.
  const collection = db.collection('dojo_payment_operations', { writeConcern: { j: true } });
  try {
    await collection.insertOne({
      ...key,
      ...binding,
      digest,
      reference: 'POS-' + key._id.slice(0, 48),
      status: 'new',
      createdAt: new Date(),
    });
  } catch (error) {
    if (error.code !== 11000) throw error;
  }
  let row = await collection.findOne(key);
  if (row.digest !== digest) fail('dojo_payment_conflict');
  if (row.status === 'new') {
    const claimed = await collection.updateOne(
      { ...key, status: 'new' },
      { $set: { status: 'creating-intent' } }
    );
    if (claimed.modifiedCount === 1) {
      if (beforeDispatch) await beforeDispatch();
      const intent = await provider.createIntent(row);
      if (
        !/^pi_[A-Za-z0-9_-]{1,180}$/.test(intent?.id || '') ||
        intent.reference !== row.reference ||
        intent.amount?.value !== row.valueMinor ||
        intent.amount?.currencyCode !== row.currencyCode ||
        intent.captureMode !== 'Auto'
      )
        fail('dojo_payment_mismatch');
      await collection.updateOne(
        { ...key, status: 'creating-intent' },
        { $set: { paymentIntentId: intent.id, status: 'intent-created' } }
      );
    }
    row = await collection.findOne(key);
  }
  if (row.status === 'intent-created') {
    const claimed = await collection.updateOne(
      { ...key, status: 'intent-created' },
      { $set: { status: 'creating-session' } }
    );
    if (claimed.modifiedCount === 1) {
      if (beforeDispatch) await beforeDispatch();
      const session = await provider.createSession(row.terminalId, row.paymentIntentId);
      if (
        !/^ts_[A-Za-z0-9_-]{1,180}$/.test(session?.id || '') ||
        session.terminalId !== row.terminalId ||
        session.details?.sale?.paymentIntentId !== row.paymentIntentId ||
        session.details?.sessionType !== 'Sale'
      )
        fail('dojo_payment_mismatch');
      await collection.updateOne(
        { ...key, status: 'creating-session' },
        { $set: { sessionId: session.id, status: 'pending' } }
      );
    }
    row = await collection.findOne(key);
  }
  return publicResult(row);
}
// Consistency check for the local journal, not a provider signature. Only a
// successful verifySale poll writes this marker. Older or partial records must
// be reconciled separately before an offline manager can act on them.
function captureDigest(row) {
  return hash(
    JSON.stringify([
      row._id,
      row.license,
      row.branch_id,
      row.digest,
      row.reference,
      row.paymentIntentId,
      row.sessionId,
      row.capturedAt,
    ])
  );
}

async function confirmedCapture(db, scope, payment) {
  const key = identity(scope, payment._id);
  const binding = payment.provider;
  if (
    binding?.name !== 'dojo' ||
    payment.method !== 'card' ||
    !['sandbox', 'production'].includes(binding.environment) ||
    !/^tm_[A-Za-z0-9_-]{1,180}$/.test(binding.terminalId || '') ||
    !/^[A-Za-z0-9_-]{1,120}$/.test(binding.configurationId || '') ||
    payment.currency?.currencyCode !== 'GBP' ||
    payment.currency.currencyDigits !== 2 ||
    !Number.isSafeInteger(payment.valueMinor) ||
    payment.valueMinor <= 0 ||
    String(payment.license) !== String(key.license) ||
    String(payment.branch_id) !== String(key.branch_id)
  )
    fail('dojo_reconciliation_required');
  const expected = {
    valueMinor: payment.valueMinor,
    currencyCode: 'GBP',
    terminalId: binding.terminalId,
    configurationId: binding.configurationId,
    environment: binding.environment,
  };
  const row = await db.collection('dojo_payment_operations').findOne({
    ...key,
    ...expected,
    status: 'captured',
    digest: hash(JSON.stringify(expected)),
    reference: 'POS-' + key._id.slice(0, 48),
  });
  if (
    !(row?.capturedAt instanceof Date) ||
    !Number.isFinite(row.capturedAt.getTime()) ||
    !/^pi_[A-Za-z0-9_-]{1,180}$/.test(row.paymentIntentId || '') ||
    !/^ts_[A-Za-z0-9_-]{1,180}$/.test(row.sessionId || '') ||
    row.captureDigest !== captureDigest(row)
  )
    fail('dojo_reconciliation_required');
  return { paymentIntentId: row.paymentIntentId, digest: row.captureDigest };
}

async function pollPayment(db, scope, paymentId, configurationId, provider) {
  const key = identity(scope, paymentId);
  const collection = db.collection('dojo_payment_operations', { writeConcern: { j: true } });
  const row = await collection.findOne(key);
  if (!row || row.configurationId !== configurationId || row.environment !== provider.environment)
    fail('dojo_payment_unavailable');
  const binding = {
    valueMinor: row.valueMinor,
    currencyCode: row.currencyCode,
    terminalId: row.terminalId,
    configurationId,
    environment: provider.environment,
  };
  if (
    hash(JSON.stringify(binding)) !== row.digest ||
    row.reference !== 'POS-' + key._id.slice(0, 48)
  )
    fail('dojo_reconciliation_required');
  if (row.status === 'captured' && row.captureDigest !== undefined) {
    if (row.captureDigest !== captureDigest(row) || !(row.capturedAt instanceof Date))
      fail('dojo_reconciliation_required');
    return publicResult(row);
  }
  if (!row.sessionId || !row.paymentIntentId) fail('dojo_reconciliation_required');
  const session = await provider.getSession(row.sessionId);
  const intent = await provider.getIntent(row.paymentIntentId);
  const status = verifySale(intent, session, row);
  // A legacy capture lacks the local consistency marker. Revalidate by
  // reading the original session and intent only, never by creating a payment.
  if (row.status === 'captured' && status !== 'captured') fail('dojo_reconciliation_required');
  const capturedAt = new Date();
  const observed = {
    ...key,
    ...binding,
    digest: row.digest,
    paymentIntentId: row.paymentIntentId,
    sessionId: row.sessionId,
    reference: row.reference,
  };
  // A stale pending poll cannot overwrite a later confirmed capture.
  await collection.updateOne(
    {
      ...observed,
      ...(row.status === 'captured'
        ? { status: 'captured', captureDigest: { $exists: false } }
        : { status: { $ne: 'captured' } }),
    },
    {
      $set: {
        status,
        checkedAt: new Date(),
        ...(status === 'captured'
          ? { capturedAt, captureDigest: captureDigest({ ...row, capturedAt }) }
          : {}),
      },
    }
  );
  const latest = await collection.findOne(observed);
  if (!latest || (latest.status === 'captured' && latest.captureDigest !== captureDigest(latest)))
    fail('dojo_reconciliation_required');
  return publicResult(latest);
}
module.exports = { startPayment, pollPayment, confirmedCapture };
