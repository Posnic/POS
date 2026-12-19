'use strict';

const { ObjectId } = require('mongodb');
const { isDeepStrictEqual } = require('node:util');
const fingerprint = require('../utils/order-request-fingerprint');

const snapshot = row => fingerprint({ snapshot: JSON.stringify(row) });

// Classic stored total - paid directly. Accept that exact result or the
// equivalent cent value, without rounding arbitrary debts into eligibility.
function outstanding(total, paid, pending) {
  const exact = value => Number.isSafeInteger(Math.round(value * 100)) && Math.round(value * 100) / 100 === value;
  if (!exact(total) || !exact(paid) || paid < 0 || total <= paid) return null;
  const due = (Math.round(total * 100) - Math.round(paid * 100)) / 100;
  return pending === due || pending === total - paid ? due : null;
}

// The cashier's journal carries opaque preconditions, never a copy of the
// ledger or drawer. The saved sale binds them to this exact confirmation.
async function read(db, scope, sale) {
  const filter = {
    branch_id: new ObjectId(scope.branchId), license: new ObjectId(scope.licenseId),
    sale_id: sale._id, customer_id: new ObjectId(sale.customer_id), type: 'out',
  };
  const rows = await db.collection('transaction').find(filter).limit(2).toArray();
  if (rows.length !== 1) return null;
  const ledger = rows[0];
  let entry;
  if (scope.register) {
    const drawer = await db.collection('cashregister').findOne({
      _id: new ObjectId(scope.register.id), branch_id: filter.branch_id, license: filter.license,
      register_status: 'Opened', lock_device_id: scope.deviceId,
      current_user_id: { $in: [new ObjectId(scope.userId), String(scope.userId)] },
    }, { projection: { register_sales: 1 } });
    const matches = drawer?.register_sales?.filter(row => String(row.sales_id ?? row.sale_id) === String(sale._id));
    if (matches?.length !== 1) return null;
    entry = matches[0];
  }
  return { ledger, entry, filter };
}

function revision(sale, rows, scope) {
  return [snapshot(sale), snapshot(rows.ledger), snapshot(rows.entry || null),
    snapshot(scope.deviceId || '')].join('.');
}

async function recover(db, scope, sale, input, remaining = 0) {
  const parts = input.revision.split('.');
  if (!scope.deviceId || sale.is_deleted || parts.length !== 4 || parts[3] !== snapshot(scope.deviceId || '') ||
      scope.registerUnavailable || input.register_id !== scope.register?.id ||
      String(sale.cashregister_id || '') !== (scope.register?.id || '') ||
      sale.payment_status !== (remaining ? 'Partialy Paid' : 'Paid') || sale.payment_pending !== remaining ||
      sale.partial_balance !== (Math.round(sale.sales_total * 100) - Math.round(remaining * 100)) / 100 ||
      sale.payment_correction_pending || sale.paid_bill_corrections?.length || sale.items_return?.length ||
      !sale.updated_date || !ObjectId.isValid(String(sale.customer_id))) return false;
  const rows = await read(db, scope, sale);
  if (!rows) return false;
  const { ledger, entry, filter } = rows;
  const ledgerDone = ledger.pending === remaining;
  const before = (Math.round(remaining * 100) + Math.round(input.sales_total * 100)) / 100;
  const drawerDone = !entry || (entry.register_amount === sale.sales_total &&
    entry.register_paymentmode === sale.payment_mode && isDeepStrictEqual(entry.multi_payment, sale.multi_payment));
  const priorPaid = (Math.round(sale.sales_total * 100) - Math.round(before * 100)) / 100;
  if (!ledgerDone && (snapshot(ledger) !== parts[1] ||
      outstanding(sale.sales_total, priorPaid, ledger.pending) !== before)) return false;
  if (!drawerDone && snapshot(entry) !== parts[2]) return false;
  if (drawerDone && ledgerDone) return true;

  // A concurrent correction, close or other payment must win over recovery.
  const unchanged = await db.collection('sales').findOne({
    _id: sale._id, branch_id: filter.branch_id, license: filter.license,
    $expr: { $eq: ['$$ROOT', { $literal: sale }] },
  }, { projection: { _id: 1 } });
  if (!unchanged) return false;
  if (!drawerDone) {
    const RegisterRepository = require('../repositories/register.repository');
    const result = await new RegisterRepository().updateSaleRegisterEntry({
      registerId: scope.register.id, branchId: filter.branch_id, licenseId: filter.license,
      userId: scope.userId, deviceId: scope.deviceId, saleId: sale._id, expectedRow: entry,
      registerData: { ...entry, date: sale.updated_date, register_amount: sale.sales_total,
        register_paymentmode: sale.payment_mode, multi_payment: sale.multi_payment },
    });
    if (!result.status) return false;
  }
  if (!ledgerDone) {
    const result = await db.collection('transaction').updateOne({
      ...filter, _id: ledger._id, $expr: { $eq: ['$$ROOT', { $literal: ledger }] },
    }, { $set: { pending: remaining, updated_date: sale.updated_date } });
    if (result.matchedCount !== 1) return false;
  }
  return true;
}

module.exports = { read, revision, recover, outstanding };
