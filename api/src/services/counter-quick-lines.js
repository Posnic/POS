'use strict';

const { createHash } = require('node:crypto');
const { ObjectId } = require('mongodb');
const quick = require('./quick-sale');

// One random nonce per deliberate addition. Ordinary scans never fetch these settings.
// Derive the ID on both sides so a custom price cannot target a catalogue product.
async function prepare(db, branch, userId, items) {
  if (branch?.quick_sale_enable !== true || !userId || items.length > 100) return null;
  const settings = await quick.itemSettings(db, branch);
  const lines = new Map();
  for (const line of items) {
    const entry = line.counter_quick;
    if (entry === undefined) continue;
    const price = entry?.amount;
    const name = entry?.name;
    if (
      typeof entry?.nonce !== 'string' ||
      !/^[a-f0-9-]{36}$/.test(entry.nonce) ||
      typeof name !== 'string' ||
      !name.trim() ||
      name !== name.trim() ||
      name.length > 100 ||
      !Number.isFinite(price) ||
      price <= 0 ||
      price > 1000000 ||
      price !== Number(price.toFixed(settings.money.currencyDigits)) ||
      entry.currency !== settings.money.currencyCode ||
      entry.digits !== settings.money.currencyDigits ||
      entry.tax !== settings.tax.id ||
      entry.rate !== settings.tax.value ||
      entry.saveNamed !== settings.saveNamed ||
      typeof entry.named !== 'boolean' ||
      !Number.isSafeInteger(line.item_quantity) ||
      line.item_quantity < 1 ||
      line.item_quantity > 100000 ||
      line.item_unit !== undefined ||
      line.modifiers?.length ||
      line.sale_inline_item_price !== undefined ||
      line.item_price_total !== undefined
    )
      return null;
    const identity = createHash('sha256')
      .update(
        JSON.stringify([
          'counter-line-v1',
          settings.branch,
          String(userId),
          entry.nonce,
          name,
          price,
          entry.currency,
          entry.digits,
          entry.tax,
          entry.rate,
          entry.saveNamed,
          entry.named,
        ])
      )
      .digest('hex');
    const id = identity.slice(0, 24);
    if (id !== line.item_id || lines.has(id)) return null;
    const doc = quick.documentFor(
      branch,
      { item_name: name, sale_inline_item_price: price },
      settings.tax
    );
    doc._id = new ObjectId(id);
    doc.mrp_price = price;
    lines.set(id, { doc, identity, tax: settings.tax, promote: settings.saveNamed && entry.named });
  }
  if (items.some((line) => !line.counter_quick && lines.has(line.item_id))) return null;
  return lines;
}

// Materialize a receipt line only on submission, after the normal pricing review.
// The existing paid-quick-items service alone decides catalogue promotion.
async function persist(repository, context, lines) {
  for (const { doc, identity, tax, promote } of lines.values()) {
    const result = await repository.createInstantItem(
      {
        items_name: doc.name,
        items_quantity: 1,
        items_selling_price: doc.selling_price,
        items_mrp_price: doc.selling_price,
        items_tax_id: tax.id,
        items_tax: tax.value,
        items_tax_name: tax.name,
        items_tax_type: 'inclusive',
      },
      { ...context, quickSaleEntry: promote, counterLineIdentity: identity }
    );
    if (!result?.status) return false;
  }
  return true;
}

module.exports = { prepare, persist };
