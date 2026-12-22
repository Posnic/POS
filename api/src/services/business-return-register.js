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
      current_user_id: { $in: [new ObjectId(String(actorId)), String(actorId)] },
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
// Keep the original payment on the receipt. The session row is a net
// projection consumed by both the live tally and the close calculation.
async function applyTenderReturn(db, { sale, sessionId, actorId, deviceId, process, refunded, digits, refund }) {
  if (!sale.cashregister_id && !sessionId) return true;
  if (!sessionId) return false;
  const { toMinor, fromMinor } = require('../utils/currency');
  const money = { currencyDigits: digits };
  const original = toMinor(sale.sales_total, money);
  const previous = toMinor(sale.items_return_total, money);
  const total = toMinor(refunded, money);
  if (previous > total || total > original) return false;
  const { remaining, allocate } = require('./return-allocation');
  const pair = refund?.refund_allocation;
  const other = pair?.Wallet !== undefined ? 'Wallet' : 'Card';
  const single = pair && sale.payment_mode === 'Wallet';
  const method = pair ? sale.payment_mode : refund?.manual_refund_method === 'Card' ? 'Card' : 'Cash';
  const payment = sale.multi_payment;
  if (pair) {
    const verified = allocate(remaining(sale), fromMinor(total - previous, money), pair.Cash);
    if (!verified || verified[other] !== pair[other]) return false;
  } else if (!payment || Object.keys(payment).length !== 1 || toMinor(payment[method], money) !== original) {
    return false;
  }
  const collection = db.collection('cashregister');
  const scope = {
    _id: new ObjectId(sessionId), license: sale.license, branch_id: sale.branch_id,
    register_status: 'Opened', lock_device_id: deviceId,
    current_user_id: { $in: [new ObjectId(String(actorId)), String(actorId)] },
    'payment_correction_locks.0': { $exists: false },
  };
  // A refund for another shift is its own tender movement. Never edit an
  // earlier drawer or link a negative row as a new sale or another payment.
  if (String(sale.cashregister_id) !== sessionId) {
    if (total === previous) return true;
    const amount = fromMinor(total - previous, money);
    const result = await collection.updateOne(
      { ...scope, 'register_sales.refund_id': { $ne: String(refund.returnObjId) } },
      {
        $push: { register_sales: {
          refund_id: String(refund.returnObjId), refund_sale_id: String(sale._id),
          sale_no: sale.sales_id || refund.returnId, date: refund.returnDate,
          sale_process: process, register_paymentmode: method,
          register_amount: -amount, multi_payment: pair ? { ...(!single ? { Cash: -pair.Cash } : {}), [other]: -pair[other] } : { [method]: -amount },
          registerItems_return_total: amount, register_discount: 0, register_tax: 0,
        } },
        $set: { updated_date: new Date() },
        $inc: { payment_correction_revision: 1 },
      }
    );
    return result.matchedCount === 1;
  }
  const session = await collection.findOne(scope, { projection: { register_sales: 1 } });
  const matches = (session?.register_sales || []).filter(row =>
    String(row.sales_id ?? row.sale_id) === String(sale._id)
  );
  if (matches.length !== 1) return false;
  // A different open till may already have paid part of this refund.
  // Only subtract this drawer's movements from its original payment.
  const elsewhere = (sale.items_return || []).reduce((sum, { returnArray: entry }) => {
    if (!entry?.cashregister_id || String(entry.cashregister_id) === sessionId) return sum;
    return sum + toMinor(entry.itemsTotalAmount, money);
  }, 0);
  if (elsewhere < 0 || elsewhere > previous) return false;
  const localPrevious = previous - elsewhere;
  const localTotal = total - elsewhere;
  const row = matches[0];
  const tender = typeof row.multi_payment === 'string' ? JSON.parse(row.multi_payment) : row.multi_payment;
  if (!tender || toMinor(row.register_amount, money) !== original - localPrevious ||
      toMinor(row.registerItems_return_total, money) !== localPrevious) return false;
  const net = fromMinor(original - localTotal, money);
  let projection = { [method]: net };
  if (pair) {
    const local = remaining(sale, sessionId);
    if (!local || Object.keys(tender).length !== (single ? 1 : 2) || !Object.hasOwn(tender, other) ||
        toMinor(tender.Cash, money) !== local.cash || toMinor(tender[other], money) !== local.other)
      return false;
    projection = {
      ...(!single ? { Cash: fromMinor(local.cash - toMinor(pair.Cash, money), money) } : {}),
      [other]: fromMinor(local.other - toMinor(pair[other], money), money),
    };
  } else if (Object.keys(tender).length !== 1 || toMinor(tender[method], money) !== original - localPrevious) {
    return false;
  }
  const result = await collection.updateOne(
    { ...scope, register_sales: row },
    {
      $set: {
        updated_date: new Date(),
        'register_sales.$.sale_process': process,
        'register_sales.$.register_amount': net,
        'register_sales.$.multi_payment': projection,
        'register_sales.$.registerItems_return_total': fromMinor(localTotal, money),
      },
      // A close already calculating expected cash must re-read the changed tally.
      $inc: { payment_correction_revision: 1 },
    }
  );
  return result.matchedCount === 1;
}

module.exports = { verifiedReturnRegister, applyTenderReturn };
