'use strict';
const mobile = require('./mobile-pos');
const { fail } = mobile;
// Generate the replacement identity on the server and validate it through the normal
// catalogue, tax and sale permission checks before the original return is posted.
async function prepare(req, entry, review, replacement) {
  const { snapshotVersion, lines, total, tax } = replacement || {};
  if (
    !Array.isArray(lines) ||
    !lines.length ||
    lines.length > 500 ||
    lines.some((l) => !l?.itemId || l.adjustment || l.snapshotVersion)
  )
    fail('Choose replacement items from the current catalogue.', 400);
  const c = await mobile.context(req);
  const id = 'exchange_' + String(review);
  const sale = {
    id,
    receipt: 'EX-' + String(review),
    createdAt: new Date().toISOString(),
    training: false,
    shopId: c.shopId,
    branchId: String(c.branchId),
    staffId: String(c.userId),
    currency: entry.sale.currency,
    snapshotVersion,
    cart: {
      id,
      lines: lines.map(
        ({ itemId, name, price, quantity, taxBps, taxInclusive, picks, quantityScale }, i) => ({
          id: id + '_' + i,
          itemId,
          name,
          price,
          quantity,
          taxBps,
          taxInclusive,
          ...(picks ? { picks } : {}),
          ...(quantityScale ? { quantityScale } : {}),
        })
      ),
    },
    total,
    tax,
    payment: { method: 'cash', received: total, change: 0 },
  };
  const request = Object.create(req);
  request.body = { sale, idempotencyKey: id };
  const intent = await mobile.ingest(request, { prepareExchange: true });
  intent.exchangeFor = entry.sale.receipt;
  return intent;
}
function describe(intent) {
  return {
    receipt: intent.sale.receipt,
    total: intent.sale.total,
    items: intent.lines.map((l) => ({ name: l.name, quantity: l.quantity })),
  };
}
// A retry after losing a response resumes the same journal and stock markers.
async function post(req, row, deps) {
  const db = req.db.collection('mobile_return_reviews');
  const journal = req.db.collection('mobile_sales');
  const intent = row.replacement;
  const c = await mobile.context(req);
  const criteria = { _id: row._id, state: 'exchanging' };
  const claim = await db.updateOne(
    { ...criteria, $or: [{ lease: { $exists: false } }, { lease: { $lt: new Date() } }] },
    { $set: { lease: new Date(Date.now() + 120000) } }
  );
  if (!claim.modifiedCount) fail('Exchange already in progress.', 409);
  try {
    await journal.updateOne(
      { _id: intent._id },
      { $setOnInsert: { ...intent, exchangeReturn: row.outcome.returnId } },
      { upsert: true }
    );
    const existing = await journal.findOne({ _id: intent._id });
    if (String(existing.serverId) !== String(intent.serverId) || existing.digest !== intent.digest)
      fail('Check the replacement receipt at the till.', 409);
    if (existing.state !== 'complete') await mobile.finish(req.db, existing, c, deps);
    const next = row.transfer?.digital ? 'settling' : 'complete';
    const digital = require('./mobile-digital-refunds');
    const reservation = next === 'settling' ? digital.settlementLease() : null;
    const saved = await db.updateOne(criteria, {
      $set: { state: next, ...reservation },
      $unset: reservation ? { replacement: 1 } : { lease: 1, replacement: 1 },
    });
    if (!saved.modifiedCount) fail('Exchange already in progress.', 409);
    return next === 'settling'
      ? digital.settle(req, row, deps, reservation)
      : row.outcome;
  } catch (error) {
    await db.updateOne(criteria, { $unset: { lease: 1 } });
    throw error;
  }
}
async function completedOutcome(req, original, row, posted) {
  if (
    !require('node:util').isDeepStrictEqual(row.outcome, {
      ...posted,
      replacement: row.outcome?.replacement,
      cash: posted.amount,
      digital: 0,
      status: 'processed',
    })
  )
    fail('Check the replacement receipt at the till.', 409);
  return verifyReplacement(req, row, original.sale.receipt, original.sale.currency);
}
async function verifyReplacement(req, row, receipt, currency) {
  const posted = row.outcome;
  if (!posted?.returnId || posted.review !== String(row._id))
    fail('Check the replacement receipt at the till.', 409);
  const id = 'exchange_' + posted.review;
  const key = mobile.hash([row.license, row.branchId, req.handsetDevice, id].join(':'));
  const replacement = await req.db.collection('mobile_sales').findOne({
    _id: key,
    license: row.license,
    branchId: row.branchId,
    userId: row.userId,
    exchangeFor: receipt,
    exchangeReturn: posted.returnId,
    'sale.id': id,
    'sale.receipt': 'EX-' + posted.review,
    'sale.currency': currency,
    'sale.payment.method': 'cash',
    state: 'complete',
    policyReview: { $exists: false },
    drawer: { $exists: false },
  });
  const total = replacement?.sale?.total;
  if (
    !Number.isSafeInteger(total) ||
    total <= 0 ||
    !Array.isArray(replacement.lines) ||
    !replacement.lines.length ||
    replacement.lines.some((line) => !line?.itemId) ||
    replacement.digest !== mobile.hash(mobile.canonical(replacement.sale)) ||
    !require('node:util').isDeepStrictEqual(posted.replacement, describe(replacement))
  )
    fail('Check the replacement receipt at the till.', 409);
  const recovery = require('./mobile-cash-recovery');
  const bill = await req.db.collection('sales').findOne(
    {
      _id: replacement.serverId,
      license: row.license,
      branch_id: row.branchId,
      user_id: row.userId,
      billing_transaction_id: 'mobile:' + key,
      payment_status: 'Paid',
      payment_mode: 'Cash',
      paid_amount: total / 100,
      sales_total: total / 100,
      cashregister_id: { $exists: false },
      payment_correction_pending: { $exists: false },
      refund_reconciliation_pending: { $exists: false },
      return_refund_lock: { $exists: false },
    },
    {
      projection: {
        items: 1,
        payment_mode: 1,
        sales_total: 1,
        paid_amount: 1,
        multi_payment: 1,
        return_refund_transactions: 1,
        items_return: 1,
      },
    }
  );
  if (!recovery.consistentCashSource(replacement, bill))
    fail('Check the replacement receipt at the till.', 409);
  const keys = require('../utils/mobile-quick-line').receiptKeys(
    key,
    replacement.lines,
    bill.items
  );
  const prices = new Map(
    replacement.lines.map((line, index) => [
      keys[index],
      (line.catalogueDiscount?.listPrice ?? line.price) / 100,
    ])
  );
  const order = require('../utils/order-line');
  for (const line of bill.items) {
    const price = prices.get(order.key(line));
    if (!Number.isFinite(price) || price !== line.item_price)
      fail('Check the replacement receipt at the till.', 409);
  }
  return row.outcome;
}
module.exports = { prepare, describe, post, completedOutcome };
