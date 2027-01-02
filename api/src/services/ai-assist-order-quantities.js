'use strict';

// Match the nine-decimal stock calculation used in sales reports before
// rounding a shortage up to the three-decimal purchase order increment.
function orderQuantity(shortage) {
  const thousandths = Number((Math.max(0, shortage) * 1000).toFixed(6));
  if (!Number.isSafeInteger(Math.ceil(thousandths)))
    throw new Error('Check the stock shortage before preparing a purchase order.');
  return Math.ceil(thousandths) / 1000;
}

// Both planning paths consume the same unwound supplier order lines. Older
// orders without a received field have had no deliveries recorded.
function pendingLine() {
  const quantity = (field, onNull) => ({
    $cond: [
      {
        $in: [{ $type: field }, ['int', 'long', 'decimal', 'double', 'string', 'null', 'missing']],
      },
      { $convert: { input: field, to: 'double', onError: null, onNull } },
      null,
    ],
  });
  const ordered = quantity('$items.qty_ordered', null);
  const received = quantity('$items.qty_received', 0);
  const valid = {
    $and: [
      { $gte: [ordered, 0] },
      { $lte: [ordered, Number.MAX_SAFE_INTEGER / 1000] },
      { $gte: [received, 0] },
      { $lte: [received, ordered] },
    ],
  };
  return {
    _id: { $convert: { input: '$items.item_id', to: 'string', onError: '', onNull: '' } },
    incoming: { $cond: [valid, { $subtract: [ordered, received] }, 0] },
    incoming_invalid: { $cond: [valid, 0, 1] },
  };
}

async function incomingForItem(model, id) {
  const orders = await model.getCollection('purchase_orders');
  const [totals] = await orders
    .aggregate(
      [
        {
          $match: model.getContextMatch({
            status: { $in: ['ordered', 'partial'] },
            'items.item_id': { $in: [id, String(id)] },
            deleted: { $ne: true },
            is_deleted: { $ne: true },
            training: { $ne: true },
            is_training: { $ne: true },
          }),
        },
        { $unwind: '$items' },
        { $project: pendingLine() },
        { $match: { _id: String(id) } },
        {
          $group: {
            _id: null,
            incoming: { $sum: '$incoming' },
            invalid: { $sum: '$incoming_invalid' },
          },
        },
      ],
      { maxTimeMS: 5000 }
    )
    .toArray();
  if (!totals) return 0;
  if (totals.invalid || !Number.isSafeInteger(Math.ceil(totals.incoming * 1000))) return null;
  return Number(totals.incoming.toFixed(9));
}

module.exports = { orderQuantity, pendingLine, incomingForItem };
