'use strict';

// Only a participating agent sets this baseline on pull. Advance the till's
// cumulative movement in the same item write as the local replay receipt.
module.exports = function progress(allowed, deltaMilli) {
  if (process.env.POSNIC_EXTENSION_STOCK_V1 !== '1') return {};
  const stock = '$_syncMeta.stock';
  return {
    '_syncMeta.stock': {
      $cond: [
        { $and: [allowed, { $eq: [{ $type: stock }, 'object'] }] },
        {
          $mergeObjects: [
            stock,
            {
              pending: true,
              sequence: { $add: [stock + '.sequence', 1] },
              total: { $add: [stock + '.total', deltaMilli] },
            },
          ],
        },
        { $ifNull: [stock, '$$REMOVE'] },
      ],
    },
  };
};
