'use strict';

// Only a participating agent sets this baseline on pull. Advance the till's
// cumulative movement in the same item write as the local replay receipt.
module.exports = function progress(allowed, deltaMilli) {
  if (process.env.POSNIC_EXTENSION_STOCK_V1 !== '1') return {};
  const stock = '$_syncMeta.stock';
  // Backup restores can reuse both a sequence and its quantity. Persist
  // an independent movement ID only when the write actually changes stock.
  const movement = require('node:crypto').randomUUID();
  return {
    '_syncMeta.stock': {
      $cond: [
        { $and: [allowed, { $eq: [{ $type: stock }, 'object'] }] },
        {
          $mergeObjects: [
            stock,
            {
              pending: true,
              trail: {
                $slice: [{ $concatArrays: [{ $ifNull: [stock + '.trail', []] }, [movement]] }, -64],
              },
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
