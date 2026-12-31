'use strict';

const { ObjectId } = require('mongodb');

// Local to the issuing ledger. A second till may recover a lost acknowledgement
// from a durable sale, but elapsed time alone never proves a payment failed.
async function finish(db, key, saleId) {
  const now = new Date();
  await db.collection('quotes').updateOne(
    { ...key, sale_pending: saleId, converted_sale_id: null, invoice_id: null },
    {
      $set: {
        status: 'converted',
        converted_sale_id: saleId,
        converted_date: now,
        updated_date: now,
      },
      $unset: { sale_pending: '' },
    }
  );
}

async function recover(db, scope, quoteId, saleId) {
  const key = { ...scope, _id: quoteId };
  const saved = await db
    .collection('sales')
    .findOne({ ...scope, _id: saleId, source_quote_id: quoteId }, { projection: { _id: 1 } });
  if (saved) await finish(db, key, saleId);
}

async function reserve(db, scope, quoteId, review, classicUnits, currencyPolicy) {
  const quotes = db.collection('quotes');
  const key = { ...scope, _id: quoteId };
  const eligible = {
    ...key,
    counter_removed: { $ne: true },
    status: { $in: ['open', 'draft', 'sent', 'accepted'] },
    converted_sale_id: null,
    invoice_id: null,
  };
  const quote = await quotes.findOne(
    eligible,
    review
      ? {}
      : {
          projection: {
            updated_date: 1,
            sale_pending: 1,
            status: 1,
            counter_units: 1,
            currencyCode: 1,
            currencyDigits: 1,
          },
        }
  );
  if (!quote) return null;
  if (quote.sale_pending) {
    await recover(db, scope, quoteId, quote.sale_pending);
    return null;
  }

  if (!require('./quote-review').matchesCurrency(quote, currencyPolicy)) return null;
  if (review && require('./quote-review').revision(quote, review.zone) !== review.revision)
    return null;
  if (!review && quote.counter_units !== undefined) {
    if (!Array.isArray(quote.counter_units) || !classicUnits) return null;
    const saved = new Map();
    for (const entry of quote.counter_units) {
      if (!entry?.item_id || !entry.unit || typeof entry.unit !== 'string') return null;
      saved.set(entry.item_id, entry.unit);
    }
    // Classic permits adding and removing lines. Only compare retained products.
    if (classicUnits.some((line) => saved.has(line.id) && saved.get(line.id) !== line.unit))
      return null;
  }
  // Older clients could save the bill but lose the browser's follow-up stamp.
  const source = { ...scope, source_quote_id: quoteId };
  const projection = { projection: { _id: 1 } };
  if (await db.collection('sales').findOne(source, projection)) return null;
  if (await db.collection('invoices').findOne(source, projection)) return null;

  const saleId = new ObjectId();
  const claim = await quotes.updateOne(
    {
      ...eligible,
      status: quote.status,
      updated_date: quote.updated_date ?? null,
      sale_pending: null,
    },
    { $set: { sale_pending: saleId } }
  );
  if (!claim.matchedCount) return null;
  return {
    saleId,
    finish: () => finish(db, key, saleId),
    release: () =>
      quotes.updateOne({ ...key, sale_pending: saleId }, { $unset: { sale_pending: '' } }),
  };
}

module.exports = { reserve, recover };
