'use strict';
const StockLogsRepository = require('./stock-log.repository');

async function saveAdjustmentJournal(db, items, filter, journal, options = {}) {
  const result = await new StockLogsRepository().createStockLog(journal, {
    db,
    session: options.session,
    license: options.journalLicense,
  });
  if (!result.status)
    throw Object.assign(
      new Error(
        options.session
          ? 'Stock adjustment rolled back because the journal entry could not be saved.'
          : 'Stock quantity changed. The journal entry is pending. Use Repair stock journal to finish recording it.'
      ),
      { statusCode: options.session ? 503 : 409 }
    );
  if (!options.session)
    await items.updateOne(filter, {
      $pull: { pending_stock_journals: { operationId: journal.operationId } },
    });
}

async function recoverAdjustmentJournals(db, scope) {
  const items = db.collection('items');
  const filter = { license: scope.license, 'pending_stock_journals.branch_id': scope.branch_id };
  let recovered = 0;
  const pending = items.find(filter, { projection: { pending_stock_journals: 1 } });
  for await (const item of pending) {
    for (const journal of item.pending_stock_journals) {
      if (String(journal.branch_id) !== String(scope.branch_id)) continue;
      await saveAdjustmentJournal(
        db,
        items,
        { _id: item._id, license: scope.license },
        { ...journal, view_item_id: item._id, branch_id: scope.branch_id }
      );
      recovered++;
    }
  }
  return recovered;
}
module.exports = { saveAdjustmentJournal, recoverAdjustmentJournals };
