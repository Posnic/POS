'use strict';

const outbox = require('../sync/outbox');

// A release can span several products on a standalone database. Each credit and
// its receipt are one item update. Retiring the receipt advances the revision
// so a worker paused before the credit cannot apply it again after cleanup.
async function restore(db, scope, drawer, attempt, lines) {
  const items = db.collection('items');
  const registers = db.collection('cashregister');
  for (const { id, milli, forward } of lines) {
    if (!Number.isSafeInteger(milli) || milli <= 0) throw new Error('Invalid stock quantity.');
    const key = { ...scope, _id: id };
    const field = 'parked_stock.' + forward;
    for (;;) {
      const prior = await items.findOne(key, { projection: { parked_stock_revision: 1 } });
      if (!prior) throw new Error('Product unavailable.');
      const revision = prior.parked_stock_revision ?? null;
      const claim = await registers.findOne(
        {
          ...drawer,
          checkout_locks: { $elemMatch: { attempt, phase: 'releasing' } },
        },
        { projection: { _id: 1 } }
      );
      if (!claim) throw new Error('Checkout changed.');
      await items.updateOne(
        {
          ...key,
          [field]: { $exists: false },
          parked_stock_revision: revision,
          available_quantity: { $type: 'number' },
          track_inventory: { $in: [true, 'true'] },
        },
        {
          $inc: { available_quantity: milli / 1000 },
          $currentDate: { updated_date: true, [field + '.at']: true },
        }
      );
      const item = await items.findOne(key, {
        projection: { [field]: 1, parked_stock_revision: 1 },
      });
      if (item?.parked_stock?.[forward]) break;
      if ((item?.parked_stock_revision ?? null) === revision)
        throw new Error('Stock recovery pending.');
    }
    await outbox.enqueueInventory(id, outbox.REASONS.ADJUSTMENT, db);
  }
}
async function retire(db, scope, marker) {
  const requests = marker.lines.map(({ id, forward }) => {
    const field = 'parked_stock.' + forward;
    return {
      updateOne: {
        filter: { ...scope, _id: id, [field]: { $exists: true } },
        update: { $unset: { [field]: '' }, $inc: { parked_stock_revision: 1 } },
      },
    };
  });
  await db.collection('items').bulkWrite(requests, { ordered: false });
}
module.exports = { restore, retire };
