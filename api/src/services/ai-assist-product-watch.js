'use strict';
const { ObjectId } = require('mongodb');
const BaseModel = require('../models/base.model');
const { branchScope } = require('../utils/item-barcodes');

function invalid(message) {
  return Object.assign(new Error(message), { stockInput: true });
}
function parse(question) {
  const text = question
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[.!?]+$/, '');
  const match =
    /^(?:please )?(?:tell me|alert me|let me know|notify me|warn me|ping me)(?: daily)? (?:when|if|whenever) (?:the )?(?:stock (?:of|for) )?(.{1,100}?) (?:drops?|falls?|goes|is|gets|runs) (?:below|under|less than) (\d{1,8}(?:\.\d{1,4})?)(?: units?)?(?: (daily|every day|every morning))?(?: (at \d{1,2}(?::\d\d)?(?: ?[ap]m)?))?$/i.exec(
      text
    );
  if (!match) return;
  const term = match[1].replace(/(?:'s)? (?:stock|inventory|quantity)$/i, '').trim();
  if (
    !term ||
    /^(?:my |the )?(?:stock|inventory|items?|products?|quantity|anything|everything)$/i.test(term)
  )
    return;
  if (!Number(match[2]))
    return {
      clarification: 'Choose a positive alert level. For zero stock, ask for a stockout alert.',
    };
  return { term, below: Number(match[2]), clock: match[4] || '' };
}

async function read(context, spec) {
  const { licenseId, branchId } = context;
  const ids = (value) =>
    ObjectId.isValid(String(value))
      ? [String(value), new ObjectId(String(value))]
      : [String(value)];
  if (
    !licenseId ||
    !branchId ||
    !spec ||
    !Number.isFinite(spec.below) ||
    spec.below <= 0 ||
    spec.below >= 1e8 ||
    Number(spec.below.toFixed(4)) !== spec.below
  )
    throw invalid('Choose a valid product alert level.');
  const items = await new BaseModel('items').getCollection('items');
  const scope = {
    $and: [
      require('./ask-posnic-catalog').activeCatalog(),
      branchScope({ $in: ids(branchId) }),
      { license: { $in: ids(licenseId) } },
    ],
  };
  if (spec.id !== undefined) {
    if (typeof spec.id !== 'string' || !/^[a-f0-9]{24}$/.test(spec.id))
      throw invalid('Review the selected product again.');
    scope._id = new ObjectId(spec.id);
  } else {
    const exact = new RegExp('^' + spec.term.replace(/[.*+?^$()|[\]\\]/g, '\\$&') + '$', 'i');
    scope.$and.push({ $or: [{ name: exact }, { itemid: exact }] });
  }
  const rows = await items
    .find(scope, {
      projection: { name: 1, itemid: 1, available_quantity: 1, track_inventory: 1, unit: 1 },
    })
    .limit(2)
    .toArray();
  if (rows.length !== 1)
    throw invalid(
      rows.length
        ? 'More than one product matches. Use its exact SKU for the alert.'
        : 'I couldn’t find that product in this outlet. Check the name or SKU.'
    );
  const item = rows[0];
  const target = {
    id: String(item._id),
    name: String(item.name || ''),
    sku: String(item.itemid || ''),
    unit: String(item.unit || ''),
    below: spec.below,
  };
  if (spec.id !== undefined && ['name', 'sku', 'unit'].some((key) => target[key] !== spec[key]))
    throw invalid('The product changed. Request a fresh alert preview.');
  if (![true, 'true'].includes(item.track_inventory))
    throw invalid('Enable stock tracking for this item before scheduling an alert.');
  const qty = item.available_quantity;
  if (
    !['number', 'string'].includes(typeof qty) ||
    !String(qty).trim() ||
    !Number.isFinite(Number(qty))
  )
    throw invalid('Check the product quantity before monitoring stock.');
  return { target, quantity: Number(qty) };
}
function label(target) {
  return (
    (target.name || target.sku) +
    (target.sku && target.name ? ' (' + target.sku + ')' : '') +
    ' below ' +
    target.below +
    (target.unit ? ' ' + target.unit : '')
  );
}
module.exports = { parse, read, label };
