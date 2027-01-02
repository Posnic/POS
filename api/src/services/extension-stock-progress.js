'use strict';

// Only a participating agent sets this baseline on pull. Advance the till's
// cumulative movement in the same item write as the local replay receipt.
module.exports = function progress(allowed, deltaMilli) {
  // Only advance an item baseline received from the sync agent.
  if (![undefined, '1'].includes(process.env.POSNIC_EXTENSION_STOCK_V1)) return {};
  const stock = '$_syncMeta.stock';
  // Backup restores can reuse both a sequence and its quantity. Persist
  // an independent movement ID only when the write actually changes stock.
  const movement = require('node:crypto').randomUUID();
  // A cached item can be sold before the first compatible refresh. Record
  // only this operation. A dirty legacy row must never be auto-reconciled.
  const original = { $ifNull: [stock, '$$REMOVE'] };
  const first =
    process.env.POSNIC_EXTENSION_STOCK_V1 === undefined
      ? {
          $cond: [
            { $and: [allowed, { $eq: ['$_syncMeta.src', 'remote'] }] },
            {
              unbound: true,
              pending: true,
              cleanStart: {
                $and: [
                  { $eq: [{ $type: stock }, 'missing'] },
                  { $eq: [{ $type: '$_syncMeta.at' }, 'date'] },
                  { $eq: ['$updated_date', '$_syncMeta.at'] },
                ],
              },
              base: { $round: [{ $multiply: ['$available_quantity', 1000] }, 0] },
              acknowledged: 0,
              mark: null,
              sequence: 1,
              total: deltaMilli,
              trail: [movement],
            },
            original,
          ],
        }
      : original;
  return {
    '_syncMeta.stock': {
      $cond: [
        { $and: [allowed, { $eq: [{ $type: stock }, 'object'] }] },
        {
          $mergeObjects: [
            stock,
            {
              ...(process.env.POSNIC_EXTENSION_STOCK_V1 === undefined && { dormant: false }),
              pending: true,
              trail: {
                $slice: [{ $concatArrays: [{ $ifNull: [stock + '.trail', []] }, [movement]] }, -64],
              },
              sequence: { $add: [stock + '.sequence', 1] },
              total: { $add: [stock + '.total', deltaMilli] },
            },
          ],
        },
        first,
      ],
    },
  };
};
