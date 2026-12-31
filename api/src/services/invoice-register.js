'use strict';

const { localRegister } = require('../utils/register-authority');
const { ObjectId } = require('mongodb');
const { counterPolicy, snapshot, toMinor, fromMinor } = require('../utils/currency');
const { tender } = require('../helpers/register-tally');

function changed(
  { message } = { message: 'Check the active register on this device before collecting payment.' }
) {
  throw Object.assign(new Error(message), { statusCode: 409 });
}

// Only the invoice counter sends a register. A remote settlement or a wallet
// debit is not evidence of cash entering a particular physical drawer.
async function target(db, context, payment, sale, invoice) {
  if (!context.counterPayment) return null;
  const branch_id = new ObjectId(String(context.branchId));
  const license = new ObjectId(String(context.licenseId));
  const branch = await db.collection('branches').findOne(
    { _id: branch_id, license },
    {
      projection: {
        cash_register_enable: 1,
        register: 1,
        currency: 1,
        currencyCode: 1,
        currency_code: 1,
        currency_type: 1,
        currency_text: 1,
        currencyDigits: 1,
        currency_digits: 1,
      },
    }
  );
  if (!branch) changed();
  // Only new counter collections reach reserve. An existing receipt may still
  // need reconciliation after the outlet changes currency. Never reprice it.
  const outlet = counterPolicy(branch);
  if (sale) {
    const bill = snapshot(sale);
    const draft = snapshot(invoice);
    if (
      !bill.currencyCode ||
      bill.currencyCode !== outlet.currencyCode ||
      bill.currencyDigits !== outlet.currencyDigits ||
      (draft.currencyCode &&
        (draft.currencyCode !== bill.currencyCode ||
          draft.currencyDigits !== bill.currencyDigits)) ||
      (!draft.currencyCode && (invoice.classic_revision || invoice.counter_revision))
    ) {
      changed({ message: 'Check the invoice and outlet currency before collecting payment.' });
    }
  }
  if (branch.cash_register_enable === false) return null;
  const id = payment.register_id;
  if (!id && !branch.register?.length) return null;
  // A counter request explicitly carries register_id, even when selection was lost.
  // Older off-counter, non-cash integrations do not carry that field.
  if (
    !Object.hasOwn(payment, 'register_id') &&
    String(payment.method || '')
      .trim()
      .toLowerCase() !== 'cash'
  )
    return null;
  if (
    typeof id !== 'string' ||
    !/^[a-f\d]{24}$/i.test(id) ||
    !context.userId ||
    !context.deviceId ||
    !payment.request_id
  )
    changed();
  const query = {
    _id: new ObjectId(id),
    branch_id,
    license,
    current_user_id: new ObjectId(String(context.userId)),
    lock_device_id: context.deviceId,
    ...localRegister,
    register_status: 'Opened',
  };
  const row = await db.collection('cashregister').findOne(query, {
    projection: { register_id: 1, currencyCode: 1, currencyDigits: 1, currency_digits: 1 },
  });
  if (
    !row ||
    (Array.isArray(branch.register) &&
      !branch.register.some(
        (r) => String(r.register_id || r.id || r._id) === String(row.register_id)
      ))
  )
    changed();
  const method = tender(payment.method || 'Other');
  if (!['cash', 'bank transfer', 'upi', 'card', 'cheque', 'other'].includes(method))
    changed({ message: 'Choose a single payment method.' });
  const money = snapshot(row);
  if (
    sale &&
    (money.currencyCode !== outlet.currencyCode || money.currencyDigits !== outlet.currencyDigits)
  )
    changed({ message: 'Check the invoice amount and register currency.' });
  return {
    query: {
      ...query,
      register_id: row.register_id,
      currencyCode: row.currencyCode ?? null,
      currencyDigits: row.currencyDigits ?? null,
      currency_digits: row.currency_digits ?? null,
    },
    money,
    method,
  };
}

async function reserve(db, context, payment, sale, invoice, entry) {
  // The register may be optional. Minor-unit validation is not.
  if (context.counterPayment) {
    const money = snapshot(sale);
    let exact;
    try {
      exact = fromMinor(toMinor(entry.amount, money), money);
    } catch {
      exact = null;
    }
    if (
      (entry.input.amount !== null && entry.input.amount !== entry.amount) ||
      exact !== entry.amount
    )
      changed({ message: 'Check the invoice amount and currency precision.' });
  }
  const till = await target(db, context, payment, sale, invoice);
  if (!till) return null;
  const { query, method } = till;
  const lock = {
    attempt: entry.ledgerId,
    sale: sale._id,
    invoice: invoice._id,
    started: new Date(),
    actor: query.current_user_id,
    device: query.lock_device_id,
    method,
  };
  const result = await db.collection('cashregister').updateOne(query, {
    $currentDate: { updated_date: true },
    $push: { invoice_payment_locks: lock },
  });
  if (!result.matchedCount) changed();
  entry.register_id = query._id;
  return lock;
}

async function finish(collection, session, attempt, receipt) {
  const update = { $pull: { invoice_payment_locks: { attempt } } };
  if (receipt) update.$push = { invoice_collections: receipt };
  const result = await collection.updateOne(
    {
      ...session,
      ...localRegister,
      register_status: 'Opened',
      'invoice_payment_locks.attempt': attempt,
    },
    { ...update, $currentDate: { updated_date: true } }
  );
  if (
    receipt &&
    !result.matchedCount &&
    !(await collection.findOne(
      { ...session, 'invoice_collections.attempt': attempt },
      { projection: { _id: 1 } }
    ))
  )
    changed({ message: 'Check the recorded payment before collecting again.' });
}

async function publish(registers, sale, entry) {
  const session = { _id: entry.register_id, branch_id: sale.branch_id, license: sale.license };
  const lock = entry.register_lock;
  await finish(registers, session, entry.ledgerId, {
    ...lock,
    date: entry.date,
    amount: entry.amount,
    request_id: entry.requestId,
  });
}

// Recovery must fence an interrupted writer on the sale itself. A timeout
// alone cannot tell us which side of the sale commit an interrupted call reached.
async function recover({ registers, sales }, row, lock) {
  const session = { _id: row._id, branch_id: row.branch_id, license: row.license };
  const key = { _id: lock.sale, branch_id: row.branch_id, license: row.license };
  if (Date.now() - lock.started.getTime() >= 120000) {
    const fenced = await sales.updateOne(
      { ...key, 'invoice_payment_receipts.ledgerId': { $ne: lock.attempt } },
      { $addToSet: { cancelled_invoice_attempts: lock.attempt } }
    );
    if (fenced.matchedCount) return finish(registers, session, lock.attempt, null);
  }
  const sale = await sales.findOne(key, {
    projection: { invoice_payment_receipts: 1, branch_id: 1, license: 1 },
  });
  const entry = sale?.invoice_payment_receipts?.find(
    (e) => String(e.ledgerId) === String(lock.attempt) && String(e.register_id) === String(row._id)
  );
  if (entry) await publish(registers, sale, entry);
}

module.exports = { target, reserve, finish, publish, recover };
