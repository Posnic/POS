'use strict';
const { ObjectId } = require('mongodb');

/** Optional attribution for legacy refunds. A supplied session must be open
 * and owned by this actor/device in the invoice branch. Payload scope is never
 * copied directly into persisted financial facts. This does not grant refunds. */
async function verifiedReturnRegister(db, { sessionId, license, branchId, actorId, deviceId, at }) {
  if (sessionId === undefined || sessionId === null || sessionId === '') return null;
  const valid = (value) => /^[a-f\d]{24}$/.test(String(value || ''));
  if (
    typeof sessionId !== 'string' ||
    ![sessionId, license, branchId, actorId].every(valid) ||
    typeof deviceId !== 'string' ||
    !deviceId ||
    deviceId.length > 128 ||
    !(at instanceof Date) ||
    !Number.isFinite(at.getTime())
  )
    throw Object.assign(new Error('Resume your register before recording this refund'), {
      status: 409,
    });
  const row = await db.collection('cashregister').findOne(
    {
      _id: new ObjectId(sessionId),
      license: new ObjectId(String(license)),
      branch_id: new ObjectId(String(branchId)),
      current_user_id: new ObjectId(String(actorId)),
      lock_device_id: deviceId,
      register_status: 'Opened',
      register_opendate: { $lte: at },
    },
    { projection: { _id: 1 }, maxTimeMS: 250 }
  );
  if (!row)
    throw Object.assign(new Error('Resume your register before recording this refund'), {
      status: 409,
    });
  return String(row._id);
}
// A standalone database cannot transact the sale and drawer together. Fence
// close on the drawer first. A failed or interrupted settlement stays visible.
async function reserveRefund(
  db,
  { id, actor, device, invoice, returnId, amount, digits, at },
  options
) {
  const collection = db.collection('cashregister');
  const scope = {
    _id: new ObjectId(id),
    branch_id: invoice.branch_id,
    license: invoice.license,
    register_status: 'Opened',
    current_user_id: new ObjectId(String(actor)),
    lock_device_id: device,
  };
  const unavailable = () =>
    Object.assign(new Error('Verify the register and refund history before continuing.'), {
      status: 409,
    });
  const session = await collection.findOne(scope, options);
  if (
    !session ||
    (session.currencyDigits != null && session.currencyDigits !== digits) ||
    (invoice.currencyCode && session.currencyCode && session.currencyCode !== invoice.currencyCode)
  )
    throw unavailable();
  const original = (session.register_sales || []).find(
    (row) => String(row.sales_id) === String(invoice._id) && !row.refund_id
  );
  const method = original?.register_paymentmode || invoice.payment_mode;
  const { registerReturnBalance } = require('./register-return-balance');
  const { toMinor, fromMinor } = require('../utils/currency');
  const money = { currencyDigits: digits };
  const minor = (v) => toMinor(v, money);
  const major = (v) => fromMinor(v, money);
  const prior = minor(invoice.items_return_total);
  const current = minor(amount);
  const before = registerReturnBalance(invoice, { items_return_total: major(prior) }, digits);
  const after = registerReturnBalance(
    invoice,
    { items_return_total: major(prior + current) },
    digits
  );
  if (
    !original &&
    (!method || !['paid', 'completed'].includes(String(invoice.payment_status).toLowerCase()))
  )
    throw unavailable();
  if (
    !original &&
    (/^(multi|split)/i.test(method) || Object.keys(invoice.multi_payment || {}).length) &&
    !before.multi_payment
  )
    throw unavailable();
  const split =
    before.multi_payment &&
    Object.fromEntries(
      Object.entries(before.multi_payment).map(([key, value]) => [
        key,
        major(minor(after.multi_payment[key]) - minor(value)),
      ])
    );
  const record = {
    refund_id: returnId,
    invoice_id: invoice._id,
    amount,
    at,
    actor: scope.current_user_id,
    original: original || null,
  };
  const reserved = await collection.updateOne(
    {
      ...scope,
      'refund_locks.invoice_id': { $ne: invoice._id },
      'refund_postings.refund_id': { $ne: returnId },
      register_sales:
        session.register_sales === undefined ? { $exists: false } : { $eq: session.register_sales },
    },
    { $push: { refund_locks: { invoice_id: invoice._id, refund_id: returnId, at } } },
    options
  );
  if (!reserved.matchedCount) throw unavailable();
  const lock = { ...scope, 'refund_locks.refund_id': returnId };
  const release = { $pull: { refund_locks: { refund_id: returnId } } };
  return {
    cancel: () => collection.updateOne(lock, release, options),
    async finish(totals) {
      const update = { ...release, $push: { refund_postings: record } };
      if (original) {
        // Retain the legacy net row for existing reports and preserve the
        // complete pre-refund posting alongside each adjustment.
        const net = registerReturnBalance(invoice, totals, digits);
        lock.register_sales = {
          $elemMatch: {
            sales_id: original.sales_id,
            register_amount: original.register_amount,
            refund_id: { $exists: false },
          },
        };
        update.$set = {
          'register_sales.$[line].sale_process': totals.sale_process,
          'register_sales.$[line].register_amount': net.register_amount,
          'register_sales.$[line].registerItems_return_total': net.registerItems_return_total,
        };
        if (net.multi_payment)
          update.$set['register_sales.$[line].multi_payment'] = net.multi_payment;
      } else {
        update.$push.register_sales = {
          refund_id: returnId,
          sales_id: invoice._id,
          date: at,
          sale_no: invoice.sales_id,
          register_paymentmode: method,
          register_amount: major(-current),
          registerItems_return_total: amount,
          multi_payment: split || [],
          sale_process: 'Refund',
        };
      }
      const result = await collection.updateOne(
        lock,
        update,
        original
          ? {
              ...options,
              arrayFilters: [
                { 'line.sales_id': original.sales_id, 'line.refund_id': { $exists: false } },
              ],
            }
          : options
      );
      if (!result.matchedCount) throw unavailable();
    },
  };
}
module.exports = { verifiedReturnRegister, reserveRefund };
