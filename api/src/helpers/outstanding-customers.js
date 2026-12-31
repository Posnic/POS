'use strict';

// Use the same outstanding balances and stable ordering on the dashboard
// and in the full report. Callers supply their own authorized scope.
module.exports = function outstandingCustomers(match, digits = 2) {
  return [
    { $match: match },
    {
      $group: {
        _id: {
          customer_id: '$customer_id',
          customer_name: '$customer_name',
        },
        // Sort customer groups by their last ledger change, including older
        // entries that only have a creation timestamp.
        updated_date: { $max: { $ifNull: ['$updated_date', '$created_date'] } },
        totalInAmount: {
          $sum: {
            $cond: [{ $eq: ['$type', 'in'] }, '$amount', 0],
          },
        },
        totalOutAmount: {
          $sum: {
            $cond: [{ $eq: ['$type', 'out'] }, '$amount', 0],
          },
        },
        totalPendingAmount: { $sum: '$pending' },
      },
    },
    {
      $addFields: {
        totalAmountDue: { $subtract: ['$totalInAmount', '$totalOutAmount'] },
      },
    },
    {
      $addFields: {
        due: {
          $cond: [
            {
              $and: [{ $lt: ['$totalAmountDue', 0] }, { $gte: ['$totalPendingAmount', 0] }],
            },
            {
              $round: [{ $add: ['$totalPendingAmount', { $abs: '$totalAmountDue' }] }, digits],
            },
            { $round: ['$totalPendingAmount', digits] },
          ],
        },
      },
    },
    {
      $match: {
        $or: [{ due: { $gt: 0 } }],
      },
    },
    { $sort: { updated_date: -1, '_id.customer_id': 1, '_id.customer_name': 1 } },
  ];
};
