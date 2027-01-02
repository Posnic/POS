'use strict';

const { ObjectId } = require('mongodb');
const { ensureIndexOnce } = require('../db/ensure-index');
const { AUDIT_EVENTS } = require('../constants/audit.constants');

// Persist the original approval on the same write that makes the bill visible.
// Later amendments and the identity of a cashier retrying delivery must not
// change the payment, actor or timestamp recorded for this checkout.
function finishPosting(key, sale, repaired = false) {
  const update = { $unset: { assist_posting_pending: '' } };
  const at = new Date();
  if (repaired) update.$set = { assist_stock_repaired_at: at };
  const review = /^assist-cash-([a-f0-9]{24})$/.exec(key.billing_transaction_id);
  if (review) {
    update.$set = {
      ...update.$set,
      assist_audit_pending: {
        id: new ObjectId(),
        at,
        due: at,
        actor: sale.created_by_id,
        amount: sale.sales_total,
        number: sale.sales_id,
        method: sale.payment_mode,
        review: review[1],
      },
    };
  }
  return update;
}

async function deliver(db, scope, bill) {
  const pending = bill?.assist_audit_pending;
  if (
    !pending ||
    !(pending.id instanceof ObjectId) ||
    !pending.actor ||
    !(pending.at instanceof Date) ||
    !Number.isFinite(pending.amount) ||
    !/^[a-f0-9]{24}$/.test(pending.review) ||
    bill.billing_transaction_id !== 'assist-cash-' + pending.review
  )
    return;
  const event = {
    _id: pending.id,
    at: pending.at,
    ...scope,
    event: AUDIT_EVENTS.ASSIST_CHECKOUT,
    actor_user_id: pending.actor,
    entity: 'sale',
    entity_id: String(bill._id),
    amount: pending.amount,
    details: {
      checkout_review_id: pending.review,
      sale_number: pending.number,
      payment_mode: pending.method,
    },
  };
  const log = db.collection('audit_log');
  try {
    const result = await log.insertOne(event);
    if (!result.acknowledged) return;
  } catch (error) {
    // A second worker or a lost acknowledgement can leave the entry in place.
    // An ID collision alone is insufficient proof that it is our event.
    if (!(await log.findOne(event, { projection: { _id: 1 }, readPreference: 'primary' })))
      throw error;
  }
  await db
    .collection('sales')
    .updateOne(
      { ...scope, _id: bill._id, 'assist_audit_pending.id': pending.id },
      { $unset: { assist_audit_pending: '' } }
    );
  return true;
}

// Both desktop and tenant workers run this independently of cashier activity.
// Move failed entries back in the queue so one bad entry cannot block the rest.
async function sweep(db, context, limit = 50) {
  const sales = db.collection('sales');
  const due = 'assist_audit_pending.due';
  const filter = { [due]: { $lte: new Date() } };
  if (context) {
    if (!ObjectId.isValid(context.licenseId) || !ObjectId.isValid(context.branchId)) return;
    filter.license = new ObjectId(context.licenseId);
    filter.branch_id = new ObjectId(context.branchId);
  }
  const indexed = await ensureIndexOnce(
    sales,
    { [due]: 1 },
    {
      name: 'pending_checkout_audit',
      partialFilterExpression: { [due]: { $exists: true } },
    }
  );
  // Do not scan an outlet's entire sales history if the index is unavailable.
  if (!indexed) return;
  const rows = await sales
    .find(filter, {
      hint: 'pending_checkout_audit',
      projection: { license: 1, branch_id: 1, billing_transaction_id: 1, assist_audit_pending: 1 },
    })
    .sort({ [due]: 1 })
    .limit(limit)
    .toArray();
  for (const row of rows) {
    const scope = { license: row.license, branch_id: row.branch_id };
    try {
      if (scope.license && scope.branch_id && (await deliver(db, scope, row))) continue;
    } catch {
      console.warn('Checkout audit delivery pending. Will retry.');
    }
    await sales.updateOne(
      { ...scope, _id: row._id, 'assist_audit_pending.id': row.assist_audit_pending.id },
      { $set: { [due]: new Date(Date.now() + 60000) } }
    );
  }
}

async function flush(db, { license, branch_id, _id }, recoverOlder = false) {
  if (!license || !branch_id || !_id) return;
  const scope = { license, branch_id };
  try {
    const bill = await db
      .collection('sales')
      .findOne(
        { ...scope, _id, 'assist_audit_pending.id': { $exists: true } },
        { projection: { billing_transaction_id: 1, assist_audit_pending: 1 } }
      );
    if (bill) await deliver(db, scope, bill);
    if (recoverOlder) await sweep(db, { licenseId: license, branchId: branch_id }, 3);
  } catch {
    console.warn('Checkout audit delivery pending. Will retry.');
  }
}

module.exports = { finishPosting, flush, sweep };
