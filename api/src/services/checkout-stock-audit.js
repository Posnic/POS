'use strict';
const StockLogsRepository = require('../repositories/stock-log.repository');

const journal = (db) => db.collection('_local_checkout_stock_audit');
function identity({ _id, branch_id, license, idempotency_key, submission_payload_hash }) {
  return { _id, branch_id, license, idempotency_key, submission_payload_hash };
}

// Stage after allocating the local sale ID. An abandoned insert cannot be
// replayed against another bill, even if it reuses the same request key.
async function stage(db, sale, rows) {
  await journal(db).insertOne({ ...identity(sale), rows, created: new Date() });
}

async function discard(db, sale) {
  await journal(db).deleteOne(identity(sale));
}

// Never consult or debit current stock when completing history.
async function publish(db, sale) {
  const { _id, branch_id, license, sales_id, created_by_id } = sale;
  try {
    const scope = identity(sale);
    const pending = await journal(db).findOne(scope);
    if (!pending) return;
    const { rows } = pending;
    if (
      !rows?.length ||
      rows.some(
        (row) =>
          !row._id?.toHexString ||
          !row.product?.toHexString ||
          !(row.quantity > 0) ||
          !Number.isFinite(row.opening) ||
          row.opening - row.quantity !== row.closing
      )
    )
      throw new Error('Invalid stock history');
    const logs = new StockLogsRepository();
    for (const row of rows) {
      const result = await logs.createStockLog(
        {
          operationId: row._id,
          linkedHistoryWrite: true,
          stocklog: true,
          branch_id,
          view_item_id: row.product,
          item_barcode_id: row.barcode,
          item_quantity: row.quantity,
          item_name: row.name,
          process: 'Add Sale',
          date: sale.date,
          action: 'subtract',
          changed_by_userid: created_by_id,
          opening_balance: row.opening,
          closing_balance: row.closing,
          count: '-' + row.quantity,
          reference: sales_id,
          changed_by: sale.created_by || 'System',
        },
        { db, license }
      );
      if (!result.status) throw new Error('Stock history write failed');
    }
    // A duplicate can race the original writer or another retry. Clear only
    // this receipt's exact work, after all stable IDs have been acknowledged.
    const written = await db.collection('stocklogs').countDocuments({
      branch_id,
      license,
      reference: sales_id,
      process: 'Add Sale',
      action: 'subtract',
      $or: rows.map((row) => ({
        _id: row._id,
        view_item_id: row.product,
        item_quantity: row.quantity,
        opening_balance: row.opening,
        closing_balance: row.closing,
      })),
    });
    if (written !== rows.length) throw new Error('Stock history did not match');
    await journal(db).deleteOne(scope);
  } catch (error) {
    // Payment already committed. Preserve its successful response and leave
    // the original audit available to an identical submission.
    console.error('[SALES] Stock history pending for committed sale', _id, error.message);
  }
}
module.exports = { stage, publish, discard };
