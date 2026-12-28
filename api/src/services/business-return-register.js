'use strict';
const { localRegister } = require('../utils/register-authority');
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
      ...localRegister,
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
  { id, actor, device, invoice, lockToken, returnObjId, returnId, amount, digits, at },
  options
) {
  const collection = db.collection('cashregister');
  const scope = {
    _id: new ObjectId(id),
    branch_id: invoice.branch_id,
    license: invoice.license,
    ...localRegister,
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
  const pending = {
    invoice_lock_token: lockToken,
    return_obj_id: returnObjId,
    invoice_id: invoice._id,
    refund_id: returnId,
    at,
    actor: scope.current_user_id,
    amount,
    digits,
    original: original || null,
    settlement_id: new ObjectId(),
    ...(!original
      ? {
          adjustment: {
            refund_id: returnId,
            sales_id: invoice._id,
            date: at,
            sale_no: invoice.sales_id,
            register_paymentmode: method,
            register_amount: major(-current),
            registerItems_return_total: amount,
            multi_payment: split || [],
            sale_process: 'Refund',
          },
        }
      : {}),
  };
  const reserved = await collection.updateOne(
    {
      ...scope,
      'refund_locks.invoice_id': { $ne: invoice._id },
      'refund_postings.refund_id': { $ne: returnId },
      register_sales:
        session.register_sales === undefined ? { $exists: false } : { $eq: session.register_sales },
    },
    { $currentDate: { updated_date: true }, $push: { refund_locks: pending } },
    options
  );
  if (!reserved.matchedCount) throw unavailable();
  const settlement = (totals) => ({
    id: pending.settlement_id,
    ...(original
      ? {
          balance: {
            ...registerReturnBalance(invoice, totals, digits),
            sale_process: totals.sale_process,
          },
        }
      : {}),
  });
  return {
    cancel: () =>
      collection.updateOne(
        { ...scope, 'refund_locks.settlement_id': pending.settlement_id },
        {
          $currentDate: { updated_date: true },
          $pull: { refund_locks: { settlement_id: pending.settlement_id } },
        },
        options
      ),
    settlement,
    async finish(totals) {
      if (!(await postRefund(collection, session, pending, settlement(totals), options)))
        throw unavailable();
    },
  };
}

// The writer and recovery compete for the same reservation. Publish the audit,
// tender and removal of this reservation in a single register document write.
async function postRefund(collection, session, pending, settlement, options, recovery) {
  const { invoice_id, refund_id, at, actor, amount, original, settlement_id } = pending;
  const scope = { _id: session._id, branch_id: session.branch_id, license: session.license };
  const guard = {
    ...scope,
    current_user_id: session.current_user_id,
    lock_device_id: session.lock_device_id,
    ...localRegister,
    register_status: 'Opened',
    currencyDigits: session.currencyDigits ?? null,
    currencyCode: session.currencyCode ?? null,
    refund_locks: { $eq: pending },
    'refund_postings.refund_id': { $ne: refund_id },
  };
  const record = { invoice_id, refund_id, at, actor, amount, original, settlement_id, ...recovery };
  const update = {
    $pull: { refund_locks: { settlement_id } },
    $push: { refund_postings: record },
  };
  if (original) {
    const balance = settlement.balance;
    if (!balance || !Number.isFinite(balance.register_amount)) return false;

    const matches = session.register_sales?.filter(
      (line) => String(line.sales_id) === String(invoice_id) && !line.refund_id
    );
    if (matches?.length !== 1 || !require('node:util').isDeepStrictEqual(matches[0], original))
      return false;
    const index = session.register_sales.indexOf(matches[0]);
    guard[`register_sales.${index}`] = { $eq: original };
    update.$set = {
      [`register_sales.${index}`]: {
        ...original,
        sale_process: balance.sale_process,
        register_amount: balance.register_amount,
        registerItems_return_total: balance.registerItems_return_total,
        ...(balance.multi_payment ? { multi_payment: balance.multi_payment } : {}),
      },
    };
  } else {
    if (!pending.adjustment || pending.adjustment.register_amount !== -amount) return false;
    update.$push.register_sales = pending.adjustment;
  }
  const result = await collection.updateOne(
    guard,
    { ...update, $currentDate: { updated_date: true } },
    options
  );
  if (result.matchedCount) return true;
  // The other publisher may already have finished, even if the till has closed.
  return Boolean(
    await collection.findOne(
      {
        ...scope,
        refund_postings: { $elemMatch: { settlement_id, invoice_id, refund_id, amount } },
      },
      { ...options, projection: { _id: 1 } }
    )
  );
}

async function recoverRefund({ registers, sales }, session, pending, actor, reason) {
  if (
    !(pending.settlement_id instanceof ObjectId) ||
    !actor ||
    (session.currencyDigits != null && session.currencyDigits !== pending.digits)
  )
    return false;
  const match = {
    return_id: pending.refund_id,
    cashregister_id: String(session._id),
    created_at: pending.at,
    created_by: { $in: [pending.actor, String(pending.actor)] },
    amount: pending.amount,
    'drawer_settlement.id': pending.settlement_id,
  };
  const invoice = await sales.findOne(
    {
      _id: pending.invoice_id,
      license: session.license,
      branch_id: session.branch_id,
      refund_reconciliation_pending: { $exists: false },
      return_refund_transactions: { $elemMatch: match },
    },
    { projection: { 'return_refund_transactions.$': 1 } }
  );
  if (!invoice) {
    // A missing acknowledgement is not proof of failure. Only retire a new
    // reservation when the invoice writer has lost its unique write token
    // and the receipt has neither the refund nor an unfinished stock change.
    if (!pending.invoice_lock_token || !(pending.return_obj_id instanceof ObjectId)) return false;
    const notCommitted = await sales.findOne(
      {
        _id: pending.invoice_id,
        branch_id: session.branch_id,
        license: session.license,
        refund_reconciliation_pending: { $exists: false },
        'return_refund_lock.token': { $ne: pending.invoice_lock_token },
        'return_refund_transactions.return_obj_id': { $ne: pending.return_obj_id },
        'return_refund_transactions.return_id': { $ne: pending.refund_id },
        'items_return.returnArray.returnObjId': { $ne: pending.return_obj_id },
      },
      { projection: { _id: 1 } }
    );
    if (!notCommitted) return false;
    const result = await registers.updateOne(
      {
        _id: session._id,
        ...localRegister,
        branch_id: session.branch_id,
        license: session.license,
        register_status: 'Opened',
        current_user_id: session.current_user_id,
        lock_device_id: session.lock_device_id,
        refund_locks: { $eq: pending },
        'refund_postings.refund_id': { $ne: pending.refund_id },
      },
      {
        $pull: { refund_locks: { settlement_id: pending.settlement_id } },
        $push: {
          refund_cancellations: {
            invoice_id: pending.invoice_id,
            refund_id: pending.refund_id,
            settlement_id: pending.settlement_id,
            amount: pending.amount,
            requested_by: pending.actor,
            recovered_by: actor,
            recovered_at: new Date(),
            outcome: 'invoice_not_written',
            ...(reason ? { recovery_reason: reason } : {}),
          },
        },
        $currentDate: { updated_date: true },
      }
    );
    return Boolean(result.matchedCount);
  }
  return postRefund(
    registers,
    session,
    pending,
    invoice.return_refund_transactions[0].drawer_settlement,
    {},
    {
      recovered_by: actor,
      recovered_at: new Date(),
      ...(reason ? { recovery_reason: reason } : {}),
    }
  );
}
module.exports = { verifiedReturnRegister, reserveRefund, recoverRefund };
