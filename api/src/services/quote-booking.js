'use strict';

const { ObjectId } = require('mongodb');
const revision = require('../utils/quote-revision');
const Quote = require('../repositories/quote.repository');
const Invoice = require('../repositories/invoice.repository');

// Catalogue quotations store product quantities, with no pack conversion.
// A box can cost the same as a piece while consuming six times the stock.
function baseQuantity(line, conversion) {
  return !!conversion && conversion.factor === 1 && conversion.unit === conversion.base_unit &&
    (!line.item_unit || line.item_unit === conversion.unit) &&
    (!line.unit_conversion || (line.unit_conversion.factor === 1 &&
      line.unit_conversion.unit === conversion.unit && line.unit_conversion.base_unit === conversion.base_unit));
}

// Compare the document against the lines already priced by the sale service.
// A cart can have a different order. Never silently convert a partial cart.
function matches(quote, sale, honour) {
  const remaining = [...sale.items];
  if (!quote.items?.length || remaining.length !== quote.items.length) return false;
  for (const line of quote.items) {
    const index = remaining.findIndex(item =>
      String(item.item) === String(line.item_id) && Number(item.quantity) === Number(line.qty) &&
      baseQuantity(line, item.unit_conversion) &&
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

async function reviewed(context, data) {
  const repo = new Quote();
  const record = await repo.getQuote(data.source_quote_id, context);
  const quote = record.data;
  if (!record.status || !quote || quote.sale_pending || quote.invoice_id || quote.converted_sale_id ||
      !['open', 'sent', 'draft', 'accepted'].includes(quote.status) ||
      data.source_quote_revision !== revision(quote) || await repo.hasConversion(quote, context)) return null;
  const honour = !quote.valid_until || new Date(quote.valid_until) >= Invoice.calendarDay(context.branchSettings);
  return { quote, honour };
}

// Build the counter request from the authorized document. The normal price
// engine still decides whether the operator can honour a different price.
async function prepare(context, reference) {
  if (typeof reference?.id !== 'string' || typeof reference.revision !== 'string') return null;
  const source = { source_quote_id: reference.id, source_quote_revision: reference.revision };
  const found = await reviewed(context, source);
  if (!found) return null;
  const { quote, honour } = found;
  if (!quote.items?.length || quote.items.some(line => !line.item_id || line.kind === 'custom')) return null;
  const items = quote.items.map(line => ({
    item_id: String(line.item_id), item_quantity: line.qty,
    ...(honour ? { sale_inline_item_price: line.unit_price } : {}),
    ...(honour && line.discount ? {
      sale_inline_discount_value: line.discount.type === 'amount' ? line.discount.computed / line.qty : 0,
      sale_inline_discount_pervalue: line.discount.type === 'percent' ? line.discount.value : 0,
    } : {}),
  }));
  const charges = honour && quote.charges?.map(c => ({ name: c.name, amount: c.sign * c.computed, taxed: false }));
  return { quote, draft: {
    ...source, quote_price_honoured: honour, items, dine_type: '',
    customer_id: String(quote.customer_id || ''),
    extra_discount: honour ? quote.discount?.computed || 0 : 0, extra_discount_type: 'price',
    ...(charges?.length ? { charges } : {}),
  } };
}

async function reserve(db, context, data, sale) {
  const found = await reviewed(context, data);
  if (!found) return null;
  const { quote, honour } = found;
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

module.exports = { reserve, recover, prepare, baseQuantity };
