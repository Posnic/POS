'use strict';

// Gateway and pull checkpoints order item snapshots by (updated_date, _id).
// A device may already hold a newer timestamp than its own clock. A tie
// cannot advance that item's checkpoint, so advance it inside the stock write.
module.exports = function stockTime(allowed) {
  return {
    $cond: [
      allowed,
      {
        $cond: [
          { $eq: [{ $type: '$updated_date' }, 'date'] },
          { $max: ['$$NOW', { $add: ['$updated_date', 1] }] },
          '$$NOW',
        ],
      },
      '$updated_date',
    ],
  };
};
