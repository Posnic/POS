'use strict';

const { ObjectId } = require('mongodb');
const revision = require('../utils/quote-revision');
const Quote = require('../repositories/quote.repository');
const Invoice = require('../repositories/invoice.repository');

// Compare the document against the lines already priced by the sale service.
// A cart can have a different order. Never silently convert a partial cart.
function matches(quote, sale, honour) {
  const remaining = [...sale.items];
  if (!quote.items?.length || remaining.length !== quote.items.length) return false;
  for (const line of quote.items) {
    const index = remaining.findIndex(item =>
      String(item.item) === String(line.item_id) && Number(item.quantity) === Number(line.qty) &&
      (!honour || Number(item.sale_inline_item_price) === Number(line.unit_price)));
    if (index < 0) return false;
    remaining.splice(index, 1);
  }
  return !honour || Number(sale.sales_total) === Number(quote.total);
}

// The pending ID belongs to one branch database. A timeout cannot tell us
// whether a till committed the sale. Only an exact durable link can finish it.
async function complete(db, key, saleId) {
  const now = new Date();
  return db.collection('quotes').updateOne(
    { ...key, sale_pending: saleId, invoice_id: null, converted_sale_id: null },
    { $set: { status: 'converted', converted_sale_id: saleId, converted_date: now, updated_date: now },
      $unset: { sale_pending: '' } }
  );
}

async function recover(db, key, saleId) {
  const sale = await db.collection('sales').findOne({
    _id: saleId, branch_id: key.branch_id, license: key.license, source_quote_id: key._id,
  }, { projection: { _id: 1 } });
  if (!sale) return false;
  const result = await complete(db, key, saleId);
  return !!result.matchedCount;
}

async function reserve(db, context, data, sale) {
  const repo = new Quote();
  const record = await repo.getQuote(data.source_quote_id, context);
  const quote = record.data;
  if (!record.status || !quote || quote.sale_pending || quote.invoice_id || quote.converted_sale_id ||
      !['open', 'sent', 'draft', 'accepted'].includes(quote.status) ||
      data.source_quote_revision !== revision(quote) || await repo.hasConversion(quote, context)) return null;
  const honour = !quote.valid_until || new Date(quote.valid_until) >= Invoice.calendarDay(context.branchSettings);
  if (honour !== (String(data.quote_price_honoured) === 'true') || !matches(quote, sale, honour)) return null;

  const key = { _id: quote._id, branch_id: quote.branch_id, license: quote.license };
  const saleId = sale._id || new ObjectId();
  const claim = await db.collection('quotes').updateOne({
    ...key, status: quote.status, updated_date: quote.updated_date ?? null,
    invoice_id: null, converted_sale_id: null, sale_pending: null,
  }, { $set: { sale_pending: saleId } });
  if (!claim.matchedCount) return null;
  sale._id = saleId;
  let attempted = false;
  return {
    inserting(document) {
      if (!saleId.equals(document._id)) throw new Error('Review the updated quotation.');
      attempted = true;
    },
    async inserted() {
      // A late acknowledgement failure must never send a committed insert
      // through the stock rollback path. A later status check can finish it.
      try { await complete(db, key, saleId); } catch { /* retain reservation */ }
    },
    async checkInsert(error) {
      if (!attempted) return null;
      const saved = await db.collection('sales').findOne({
        _id: saleId, branch_id: key.branch_id, license: key.license, source_quote_id: key._id,
      });
      if (saved) return saved;
      if (error.code !== 11000 && error.name !== 'ValidationError') throw error;
      attempted = false;
      return null;
    },
    async release() {
      if (!attempted) await db.collection('quotes').updateOne(
        { ...key, sale_pending: saleId }, { $unset: { sale_pending: '' } }
      );
    },
  };
}

module.exports = { reserve, recover };
