'use strict';

// Keep the original movement and its reversal flag together. A reversal
// can arrive after the reporting window, and a later retry can reuse the
// same receipt number. Only the exact original log ID identifies an undo.
function arrivalStages(incoming, active, now, date = {}) {
  return [
    { $match: { ...incoming, ...(date.$lte && { date }) } },
    {
      $project: {
        date: 1,
        delivery_claim: 1,
        item_quantity: 1,
        view_item_id: 1,
        item_name: 1,
        reference: 1,
      },
    },
    {
      $unionWith: {
        coll: 'stocklogs',
        pipeline: [
          {
            $match: {
              ...active,
              action: 'Void',
              process: 'Reverse Purchase Receipt',
              reversal_of: { $type: 'objectId' },
              date: { ...date, $lte: now },
            },
          },
          { $project: { reversal_of: 1, reversed: { $literal: true } } },
        ],
      },
    },
    {
      $group: {
        _id: { $ifNull: ['$reversal_of', '$_id'] },
        reversed: { $max: { $ifNull: ['$reversed', false] } },
        movement: { $max: { $cond: ['$reversed', null, '$$ROOT'] } },
      },
    },
    { $match: { movement: { $ne: null } } },
    { $replaceWith: { $mergeObjects: ['$movement', { reversed: '$reversed' }] } },
  ];
}

async function receiptArrivals(db, scope, refs, now = new Date()) {
  const context = { branchId: scope.branch_id, licenseId: scope.license };
  const active = {
    ...scope,
    ...(await require('./demo-data').filterFor('stocklogs', context)),
  };
  const incoming = {
    ...active,
    reference: { $in: refs },
    action: 'Add',
    process: { $in: ['Add Receiving', 'Receive Purchase'] },
  };
  return db
    .collection('stocklogs')
    .aggregate(arrivalStages(incoming, active, now), { maxTimeMS: 15000, allowDiskUse: true });
}

module.exports = { arrivalStages, receiptArrivals };
