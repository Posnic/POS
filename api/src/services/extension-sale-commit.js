'use strict';
const { ObjectId } = require('mongodb');
const Money = require('../utils/currency');
const { validateSaleGrant } = require('./extension-stock-allocations');
const fail = () => {
  const error = new Error('extension_sale_commit_invalid');
  error.code = error.message;
  error.status = 409;
  throw error;
};

// The payment journal uses the native driver while the sale repository
// uses the tenant's Mongoose model. A restore must route both to the same
// database before the journal can authorize a sale.
function assertSaleDestination(db) {
  const destination = require('../models/sale.model').db;
  if (!db.databaseName || db.databaseName !== destination?.name) fail();
  return destination.db;
}

// Matching database names alone cannot distinguish two servers. Check
// the fresh manager audit through the sale writer's own connection.
async function assertRecoveryClaim(db, row, field, claimId) {
  const target = assertSaleDestination(db);
  if (
    !claimId ||
    !(await target.collection('extension_payments').findOne(
      {
        _id: row._id,
        license: row.license,
        branch_id: row.branch_id,
        extensionId: row.extensionId,
        saleId: row.saleId,
        [field + '.claimId']: claimId,
      },
      { projection: { _id: 1 } }
    ))
  )
    fail();
}

// Compare the actual stores before dispatch or settlement. A copied journal
// can have identical rows, and separate Mongo clients can share a database.
// A fresh, installation-local marker distinguishes both cases without
// changing payment evidence. Each concurrent call owns only its own marker.
async function assertPaymentDestination(db) {
  const target = assertSaleDestination(db);
  const active = require('../db/tenant-context').currentDb(
    require('../models/base.model').database
  );
  if (active?.databaseName !== db.databaseName) fail();
  const name = 'extension_checkout_origins';
  const markers = db.collection(name);
  const marker = { _id: new ObjectId(), routeProbe: true };
  await markers.insertOne(marker);
  try {
    for (const reader of new Set([active, target])) {
      if (reader === db) continue;
      if (!(await reader.collection(name).findOne(marker, { projection: { _id: 1 } }))) fail();
    }
  } finally {
    await markers.deleteOne(marker);
  }
}

function assertPaymentLedger(row, sale) {
  const ledger = sale?.multi_payment;
  const split = row.method === 'split';
  const cash = split ? row.confirmation?.cashMinor : row.method === 'cash' ? row.valueMinor : 0;
  const card = split ? row.confirmation?.cardMinor : row.method === 'card' ? row.valueMinor : 0;
  if (
    row.attempt?.authorized !== true ||
    !row.confirmation ||
    require('../utils/order-request-fingerprint')(row.confirmation) !== row.attempt.digest ||
    !ledger ||
    typeof ledger !== 'object' ||
    Array.isArray(ledger) ||
    Object.keys(ledger).length !== (split ? 2 : 1) ||
    !Number.isSafeInteger(cash) ||
    !Number.isSafeInteger(card) ||
    (split && (cash <= 0 || card <= 0)) ||
    cash + card !== row.valueMinor ||
    (cash && ledger.Cash !== Money.fromMinor(cash, row.currency)) ||
    (card && ledger.Card !== Money.fromMinor(card, row.currency))
  ) {
    const error = new Error('extension_payment_sale_mismatch');
    throw Object.assign(error, { code: error.message, status: 409 });
  }
}

/** Replay only a core-calculated, durably authorized sale document. The
 * coordinator builds a limited normal sale (no wallet, invoice or register
 * side effects). Never accept a snapshot from an extension or HTTP request.
 * The Mongo sale identity is shared with the first writer, so a delayed first
 * write and recovery cannot create two sales or different prices.
 */
async function resumeSaleCommit(db, scope, paymentId, stockGrant) {
  const row = await db.collection('extension_payments').findOne({
    _id: paymentId,
    license: new ObjectId(String(scope.license)),
    branch_id: new ObjectId(String(scope.branchId)),
    extensionId: scope.extensionId,
    actorId: String(scope.actorId),
    status: 'submitting',
    'attempt.authorized': true,
  });
  const document = row?.commitDocument;
  if (
    !document ||
    String(document._id) !== String(row.saleId) ||
    String(document.license) !== String(row.license) ||
    String(document.branch_id) !== String(row.branch_id) ||
    document.extension_stock_operation !== row.stockOperationId ||
    document.extension_id !== row.extensionId ||
    document.payment_status !== 'Paid' ||
    document.payment_mode !==
      (row.method === 'cash' ? 'Cash' : row.method === 'split' ? 'Multiple' : 'Card') ||
    Money.toMinor(document.sales_total, row.currency) !== row.valueMinor ||
    !row.payload ||
    Object.keys(row.payload).some(
      (key) =>
        ![
          'sale_process',
          'payment_mode',
          'sales_total',
          'customer_name',
          'items',
          'multi_payment',
        ].includes(key)
    ) ||
    Number(document.wallet_amount || 0) !== 0 ||
    Number(document.payment_pending || 0) !== 0
  )
    fail();
  assertPaymentLedger(row, document);
  await validateSaleGrant(
    stockGrant,
    {
      licenseId: String(row.license),
      branchId: String(row.branch_id),
      userId: row.actorId,
    },
    document.items
  );
  const filter = {
    _id: row.saleId,
    license: row.license,
    branch_id: row.branch_id,
    extension_stock_operation: row.stockOperationId,
  };
  let sale = await db.collection('sales').findOne(filter);
  if (!sale) {
    const repository = require('../repositories/sale.repository');
    try {
      await repository.createSaleUnique(document, () =>
        repository.generateSalesIdForBranch(row.branch_id, { fallbackPrefix: 'S', reseed: true })
      );
    } catch (error) {
      if (error.code !== 11000) throw error;
      // Duplicate _id/idempotency is success only when this scoped sale exists.
      if (!(await db.collection('sales').findOne(filter))) throw error;
    }
    sale = await db.collection('sales').findOne(filter);
  }
  if (!sale || sale.submission_payload_hash !== document.submission_payload_hash) fail();
  assertPaymentLedger(row, sale);
  // Same optional acceleration as normal checkout; the periodic sync scan
  // remains the fallback if the process stops before this notification.
  const { enqueue, REASONS } = require('../sync/outbox');
  await enqueue({ collection: 'sales', documentId: sale._id, reason: REASONS.SALE });
  require('../sync/nudge').nudgeSyncAgent();
  return sale;
}
module.exports = {
  resumeSaleCommit,
  assertPaymentLedger,
  assertSaleDestination,
  assertRecoveryClaim,
  assertPaymentDestination,
};
