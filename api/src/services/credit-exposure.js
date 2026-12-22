'use strict';

// The debit belongs to the issuing installation. A replicated retail bill
// contributes read-only credit exposure until a matching local debit exists.
// Group both streams by bill before summing. No per-sale transaction scans,
// synthetic wallet movements, customer messages or writes on the receiver.
function exposure(filters) {
  const text = value => ({ $convert: { input: value, to: 'string', onError: '', onNull: '' } });
  return [
    { $match: filters },
    { $project: {
      customer_id: 1, customer_name: 1, branch_id: 1,
      bill: { $cond: [{ $eq: ['$type', 'out'] }, text('$sale_id'), ''] },
      pending: 1,
      debit: { $cond: [{ $eq: ['$type', 'out'] }, '$amount', 0] },
      credit: { $cond: [{ $eq: ['$type', 'in'] }, '$amount', 0] },
      local: { $literal: 1 },
    } },
    { $unionWith: { coll: 'sales', pipeline: [
      { $match: { $and: [filters, {
        customer_id: { $type: 'objectId' }, is_deleted: { $ne: true },
        sale_process: { $in: ['Add', 'Edit'] }, partial_check: { $in: ['true', true] },
        payment_status: { $in: ['Unpaid', 'Partialy Paid', 'Partially Paid'] },
        payment_pending: { $gt: 0 }, customer_creation_pending: { $ne: true },
      }] } },
      { $project: {
        customer_id: 1, customer_name: 1, branch_id: 1,
        bill: text('$_id'), receipt: '$payment_pending',
      } },
    ] } },
    { $group: {
      _id: { customer: '$customer_id', branch: text('$branch_id'), bill: '$bill' },
      name: { $first: '$customer_name' }, local: { $sum: '$local' },
      ledger: { $sum: '$pending' }, receipt: { $sum: '$receipt' },
      credit: { $sum: '$credit' }, debit: { $sum: '$debit' },
    } },
    { $group: {
      _id: '$_id.customer', name: { $first: '$name' },
      due: { $sum: { $cond: ['$local', '$ledger', '$receipt'] } },
      receiptDue: { $sum: { $cond: ['$local', 0, '$receipt'] } },
      totalInAmount: { $sum: '$credit' }, totalOutAmount: { $sum: '$debit' },
    } },
  ];
}

module.exports = exposure;
