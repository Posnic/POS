const { ObjectId } = require('mongodb');
const { stockBalanceExpression } = require('../helpers/selling-units');

module.exports = async function moveTrackedPurchaseStock(
  collection,
  id,
  license,
  delta,
  options,
  reviewedProduct
) {
  const opening = { $ifNull: ['$available_quantity', 0] };
  return collection.findOneAndUpdate(
    {
      ...(reviewedProduct && { $and: [reviewedProduct] }),
      _id: new ObjectId(String(id)),
      license: new ObjectId(String(license)),
      track_inventory: { $in: [true, 'true'] },
    },
    [
      {
        $set: {
          available_quantity: stockBalanceExpression(
            { $toDouble: { $cond: [{ $eq: [opening, ''] }, 0, opening] } },
            delta
          ),
        },
      },
    ],
    { returnDocument: 'before', includeResultMetadata: false, ...options }
  );
};
