'use strict';
const { ObjectId } = require('mongodb');
const BaseModel = require('../models/base.model');
const { branchScope } = require('../utils/item-barcodes');

function invalid(message) {
  return Object.assign(new Error(message), { stockInput: true });
}
function thresholdReply(question) {
  const text = question
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[.!?]+$/, '')
    .replace(/^(?:please|pls) /i, '')
    .replace(/ (?:instead|please|pls)$/i, '');
  if (
    /^(?:which|what) (?:item|product|sku) (?:is that|is it|are you (?:watching|monitoring))$/i.test(
      text
    )
  )
    return { watch: true };
  if (
    /^(?:only )?(?:(?:tell me|let me know|notify me|alert me|warn me|ping me) )?(?:if|when|whenever) it (?:runs out(?: of stock)?|sells out|goes out of stock|is sold out|is out of stock)$/i.test(
      text
    )
  )
    return { watch: true, stockout: true };
  const match =
    /^(?:(?:make|set|change|switch) (?:it|that|(?:the )?(?:alert )?(?:threshold|level|limit))(?: to)? |(?:only )?(?:tell me|let me know|notify me|alert me|warn me) (?:if|when|whenever) (?:it|the stock|its stock) (?:is|drops?|falls?|goes|gets) |(?:the )?(?:threshold|alert level) (?:of |to )?)?(?:(at or below|below|under|less than|at most|no more than) )?(-?\d+(?:\.\d+)?)(?: units?)?( or (?:less|fewer|lower|below))?(?: at (\d{1,2}(?::\d\d)?(?: ?[ap]m)?|noon|midnight))?$/i.exec(
      text
    );
  if (!match || text === match[2] || (!match[1] && !match[3] && /^\d/.test(text))) return;
  const inclusive =
    match[3] || /^(at or below|at most|no more than)$/i.test(match[1])
      ? true
      : match[1]
        ? false
        : undefined;
  const below = Number(match[2]);
  return {
    watch: true,
    below,
    inclusive,
    time: match[4],
    invalid: !!(match[3] && match[1]) || !/^\d{1,8}(?:\.\d{1,4})?$/.test(match[2]),
  };
}

function stockoutTarget(question) {
  const match =
    /^(?:please )?(?:tell me|alert me|let me know|notify me|warn me|ping me) (?:when|if|whenever) (.{1,100}?) (?:runs? out(?: of stock)?|sells? out|(?:is|goes?) out of stock|is sold out|stock (?:hits?|reaches?|falls to) (?:zero|0))[.!?]*$/i.exec(
      question.trim().replace(/\s+/g, ' ')
    );
  if (!match) return;
  const term = match[1].trim();
  if (
    /^(?:(?:any|all|a|an|the|my|our|some|one|one of my|one of our) )?(?:items?|products?|skus?|stock|inventory|anything|everything|something)$/i.test(
      term
    )
  )
    return;
  if (
    /^(?:it|that|this|they|these|those)$/i.test(term) ||
    /\b(?:and|or|except|excluding|only)\b/i.test(term)
  )
    return { clarification: 'Which one product should I watch? Give its name or exact SKU.' };
  return {
    report: 'stockout_alert',
    frequency: 'watch',
    stock_target: { term, below: 0, inclusive: true },
  };
}

function parse(question) {
  const text = question
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[.!?]+$/, '')
    .replace(
      /\b(is|reaches|hits|drops to|falls to|gets to) (\d{1,8}(?:\.\d{1,4})?)(?: units?)? or (?:less|fewer|lower|below)(?= |$)/i,
      'is at or below $2'
    );
  const match =
    /^(?:please )?(?:tell me|alert me|let me know|notify me|warn me|ping me)(?: daily)? (?:when|if|whenever) (?:the )?(?:stock (?:of|for) )?(.{1,100}?) (?:drops?|falls?|goes|is|gets|runs) (below|under|less than|at or below|at most|no more than) (\d{1,8}(?:\.\d{1,4})?)(?: units?)?(?: (?:daily|every day|every morning))?(?: (at \d{1,2}(?::\d\d)?(?: ?[ap]m)?))?$/i.exec(
      text
    );
  if (!match) return;
  const term = match[1].replace(/(?:'s)? (?:stock|inventory|quantity)$/i, '').trim();
  if (
    !term ||
    /^(?:my |the )?(?:stock|inventory|items?|products?|quantity|anything|everything)$/i.test(term)
  )
    return;
  const inclusive = /^(at or below|at most|no more than)$/i.test(match[2]);
  if (/^(?:it|its|that|this)$/i.test(term))
    return {
      clarification: 'Which product should I monitor? Give its name or SKU and alert level.',
    };
  if (!inclusive && !Number(match[3]))
    return {
      clarification: 'Choose a positive alert level. For zero stock, ask for a stockout alert.',
    };
  return { term, below: Number(match[3]), inclusive, clock: match[4] || '' };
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
    (spec.inclusive !== undefined && typeof spec.inclusive !== 'boolean') ||
    spec.below < 0 ||
    (spec.below === 0 && !spec.inclusive) ||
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
    ...(spec.inclusive ? { inclusive: true } : {}),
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
    (target.inclusive ? ' at or below ' : ' below ') +
    target.below +
    (target.unit ? ' ' + target.unit : '')
  );
}
module.exports = { parse, read, label, thresholdReply, stockoutTarget };
