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

module.exports = { saveAdjustmentJournal };
