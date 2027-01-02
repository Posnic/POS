'use strict';

const { ObjectId } = require('mongodb');
const Base = require('../models/base.model');
const platform = require('./ask-posnic-platform.service');
const access = require('./ai-assist-access');
const ItemService = require('./item.service');
const ItemRepository = require('../repositories/item.repository');
const { activeCatalog } = require('./ask-posnic-catalog');
const { currencyCode } = require('../utils/currency-label');
const categoryPrices = require('./ai-assist-category-prices');
const coupons = require('./ai-assist-coupons');
const couponKinds = [
  'budget_coupon',
  'clearance_coupon',
  'weekend_coupon',
  'coupon_retire',
  'quantity_coupon',
  'seasonal_coupon',
  'customer_coupon',
];
const batches = {
  merge_items: require('./ai-assist-merge'),
  cost_prices: require('./ai-assist-cost-prices'),
  budget_coupon: coupons,
  clearance_coupon: coupons,
  weekend_coupon: coupons,
  coupon_retire: coupons,
  quantity_coupon: coupons,
  seasonal_coupon: coupons,
  customer_coupon: coupons,
  loyalty_program: require('./ai-assist-loyalty-program'),
  customer_group: require('./ai-assist-customer-group'),
  group_pricing: require('./ai-assist-group-pricing'),
  customer_contact: require('./ai-assist-customer-contact'),
  margin_prices: require('./ai-assist-margin-prices'),
  variants: require('./ai-assist-variants'),
  categorise: require('./ai-assist-categorise'),
  category_prices: categoryPrices,
  barcodes: require('./ai-assist-barcodes'),
};
const knownCurrencies = new Set(Intl.supportedValuesOf('currency'));
const aliases = new Map([
  ['RS', 'INR'],
  ['RS.', 'INR'],
  ['RUPEE', 'INR'],
  ['RUPEES', 'INR'],
  ['INDIAN RUPEE', 'INR'],
  ['INDIAN RUPEES', 'INR'],
  ['₹', 'INR'],
  ['€', 'EUR'],
  ['£', 'GBP'],
]);

// A second monetary amount must not become part of a new product's name.
function containsPrice(name) {
  const money =
    /(?:\b(rs\.?|rupees?|[a-z]{3})|([$₹€£]))\s*\d+(?:\.\d+)?\b|\b\d+(?:\.\d+)?\s*(?:(rs\.?|rupees?|[a-z]{3})\b|([$₹€£]))/gi;
  for (const match of name.matchAll(money)) {
    const token = (match[1] || match[2] || match[3] || match[4]).toUpperCase();
    if (token === '$' || aliases.has(token) || knownCurrencies.has(token)) return true;
  }
  return false;
}

// Only explicit cost labels start an intake. Reuse the catalog parser for
// currency and tax treatment, and keep a bare number out of this conversation.
function creationCost(text) {
  const m =
    /^(?:add|create|new) (?:(?:a |an |new )?(?:item|product) )?([\p{L}\p{N}][\p{L}\p{N} .&'’-]{0,99}?) (?:with )?(?:purchase (?:price|cost|rate)|cost (?:price|rate)|buying (?:price|rate)|cost) (?:of |is )?((?:(?:[a-z]{3}|rs\.?|[₹$€£])\s*)?\d{1,8}(?:\.\d{1,4})?(?:\s*(?:rs\.?|inr|rupees?))?)(?:,? (?:and )?(?:selling|sale|retail|sell) (?:price|rate) (.+?))?[.!]?$/iu.exec(
      text
    );
  if (
    !m ||
    /\b(?:bill|cart|sale|order|stock|quantity|qty|price|cost|tax|gst|discount|if|unless|and|or|purchase|customer|supplier|invoice)\b/i.test(
      m[1]
    )
  )
    return;
  const cost = parse('add item ' + m[1] + ' price ' + m[2]);
  if (cost?.kind !== 'create' || cost.setup || cost.name !== m[1] || !Number.isFinite(cost.amount))
    return;
  const pending = { name: cost.name, amount: cost.amount, currency: cost.currency };
  if (m[3]) return withSellingPrice(pending, m[3]);
  return { kind: 'create', setup: true, nonSellingPrice: true, costInput: pending };
}

function withSellingPrice(pending, value) {
  if (
    !/^(?:(?:[a-z]{3}|rs\.?|[₹$€£])\s*)?\d/i.test(value) ||
    /[\r\n?]|\b(?:purchase|cost|buying|stock)\b/i.test(value)
  )
    return;
  const item = parse('add item ' + pending.name + ' price ' + value);
  if (item?.kind !== 'create' || item.setup || item.name !== pending.name) return;
  return { ...item, purchaseCost: pending.amount, costCurrency: pending.currency };
}

async function resumeBundle(req, question) {
  if (
    (!req.assistAccess.cloud && req.assistAccess.state !== 'community') ||
    !req.body.conversation_id ||
    req.body.cart_review ||
    req.body.checkout_draft ||
    question.length > 600 ||
    /[?\n;]/.test(question)
  )
    return;
  const text = question
    .trim()
    .replace(/[.!]+$/, '')
    .replace(/^(?:call it|name it|named|called)\s+/i, '');
  const match =
    /^([\p{L}\p{N}][\p{L}\p{M}\p{N} '&.-]{0,78}?)(?:\s+(?:with|containing|made of)\s+|\s*[:,]\s*)(.+)$/iu.exec(
      text
    );
  if (
    !match ||
    /\b(?:show|check|what|how|when|where|why|can|could|would|sell|buy|order|bill|charge|pay|cash|if|not|without|instead|never|cancel|delete|remove|change|update|edit|add|create|make|give|apply|send|print)\b/i.test(
      match[1]
    )
  )
    return;
  const op = parse('Create bundle ' + match[1] + ' with ' + match[2]);
  if (
    op?.kind !== 'bundle' ||
    op.setup ||
    !require('./ai-assist-order-lines').startsWithQuantity(op.contents)
  )
    return;
  const prior = await platform.previousAnswer(req, req.body.conversation_id, {
    requireLastMessage: true,
  });
  if (!req.assistAccess.cloud) {
    if (prior?.intent === 'help' && prior.bundle_guide === String(req.tenantContext.branchId))
      return op;
    return;
  }
  if (
    prior?.intent === 'catalog_setup' &&
    prior.catalog_kind === 'bundle' &&
    prior.catalog_branch === String(req.tenantContext.branchId)
  )
    return op;
}

async function resumeCreation(req, question) {
  if (
    (!req.assistAccess.cloud && req.assistAccess.state !== 'community') ||
    !req.body.conversation_id ||
    req.body.cart_review ||
    req.body.checkout_draft
  )
    return;
  const match = /^(?:the )?(?:selling|sale|retail|sell) (?:price|rate)(?: is| of|:)?\s+(.+)$/i.exec(
    question.trim()
  );
  if (!match) return;
  const prior = await platform.previousAnswer(req, req.body.conversation_id, {
    requireLastMessage: true,
  });
  if (!req.assistAccess.cloud) {
    // The Community guide remembers the subject, never a pending write.
    if (prior?.intent !== 'help' || prior.item_cost_guide !== String(req.tenantContext.branchId))
      return;
    const price = parse('add item ' + prior.item_cost_name + ' price ' + match[1]);
    if (price?.kind === 'create' && !price.setup && price.name === prior.item_cost_name)
      return { ...price, manualCostGuide: true };
    return;
  }
  const pending = prior?.costInput;
  if (
    prior?.intent !== 'catalog_setup' ||
    prior.catalog_kind !== 'create' ||
    prior.catalog_branch !== String(req.tenantContext.branchId) ||
    !pending ||
    !(pending.until > Date.now()) ||
    pending.session !== access.session(req)
  )
    return;
  return withSellingPrice(pending, match[1]);
}

// A Community guide remembers only the user's item and selling terms.
// Never carry a cost, a live record or an approval into a manual guide.
function manualCreation(req, op) {
  if (op?.kind !== 'create' || op.setup || !op.name || !Number.isFinite(op.amount)) return;
  const { name, amount, currency, inclusive, exclusive, taxChoice } = op;
  return {
    branch: String(req.tenantContext.branchId),
    name,
    amount,
    currency,
    inclusive,
    exclusive,
    taxChoice,
    ...(op.sellingUnit ? { sellingUnit: op.sellingUnit } : {}),
    separateCost: !!op.manualCostGuide || op.purchaseCost !== undefined || !!op.separateCost,
  };
}

// A same-item existence check can carry the review reference, never the proposed values.
function creationContext(last) {
  if (!['item_availability', 'price_estimate'].includes(last?.intent) || !last.creationReviewId)
    return last;
  return {
    intent: 'catalog_review',
    catalog_kind: 'create',
    catalog_branch: last.catalog_branch,
    proposal: last.creationReviewId,
    includesCost: !!last.includesCost,
  };
}

function creationFilter(req, last) {
  if (
    last?.intent !== 'catalog_review' ||
    last.catalog_kind !== 'create' ||
    last.catalog_branch !== String(req.tenantContext.branchId) ||
    !last.proposal ||
    !req.body.conversation_id ||
    req.body.cart_review ||
    req.body.checkout_draft ||
    last.checkout_draft_active
  )
    return;
  return {
    ...reviewFilter(req, last.proposal),
    state: 'pending',
    conversation_id: String(req.body.conversation_id),
    'op.kind': 'create',
  };
}

async function pendingCreationName(req, previous, prefs) {
  const last = creationContext(previous);
  const filter = creationFilter(req, last);
  if (
    !filter ||
    !canReadHistory(req, last, prefs) ||
    !platform.capabilityAllowed(prefs, 'actions', req.user)
  )
    return;
  const db = await Base.getDb();
  const row = await db
    .collection('assist_proposals')
    .findOne(filter, { projection: { 'op.name': 1 } });
  if (row) return { name: row.op.name, id: last.proposal, includesCost: !!last.includesCost };
}

async function pendingCreationQuote(req, question, prefs) {
  const prior = await platform.previousAnswer(req, req.body.conversation_id, {
    requireLastMessage: true,
  });
  const last = creationContext(prior);
  const filter = creationFilter(req, last);
  if (!filter) return;
  if (
    !canReadHistory(req, last, prefs) ||
    !platform.capabilityAllowed(prefs, 'insights', req.user) ||
    !platform.capabilityAllowed(prefs, 'actions', req.user)
  )
    fail('Your POS role does not have this permission.', 403);
  right(req, 'sales', 'read');
  const db = await Base.getDb();
  const row = await db.collection('assist_proposals').findOne(filter);
  if (!row) return;
  const { op } = row;
  const current = await lookup(db, req, op);
  if (current.item) fail('The item changed. Request a fresh review.');
  if (op.taxId) {
    const [rate] = await itemTax(db, req, null, op.taxId);
    if (
      !rate ||
      !usableItemTax(rate) ||
      Number(rate.rate) !== op.taxRate ||
      rate.name !== op.taxName ||
      (op.useDefaultTax && String(current.defaultTax) !== op.taxId)
    )
      fail('The reviewed tax changed. Request a fresh item review.');
  } else if (current.defaultTax) fail('The reviewed tax changed. Request a fresh item review.');
  const branch = await db.collection('branches').findOne(
    { _id: req.tenantContext.branchId, license: req.tenantContext.licenseId },
    {
      projection: {
        currency: 1,
        currencyCode: 1,
        currency_code: 1,
        currency_digits: 1,
        currencyDigits: 1,
        roundOff: 1,
      },
    }
  );
  if (!branch) fail('Choose an available outlet.', 403);
  const money = require('../utils/currency');
  const quote = require('./ai-assist-cash-sales').priceBasket(branch, [
    {
      item_name: op.name,
      unit_price: op.amount,
      qty: 1,
      tax_value: op.taxRate || 0,
      tax_type: op.exclusive ? 'exclusive' : 'inclusive',
    },
  ]);
  const answer =
    op.name +
    ' · Proposed total ' +
    money.format(quote.header.salesTotalForDoc, branch) +
    ' for one, including ' +
    money.format(quote.tax, branch) +
    ' tax' +
    (op.taxId ? ' (' + op.taxRate + '%)' : '') +
    '.\nThe new item is awaiting approval.';
  const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
    question,
  });
  const data = { intent: 'price_estimate', answer, conversation_id };
  await platform.saveMessage(req, conversation_id, 'assistant', {
    ...data,
    creationReviewId: last.proposal,
    catalog_branch: last.catalog_branch,
    includesCost: !!last.includesCost,
  });
  return data;
}

async function reviseCreation(req, question) {
  if (
    (!req.assistAccess.cloud && req.assistAccess.state !== 'community') ||
    !req.body.conversation_id ||
    req.body.cart_review ||
    req.body.checkout_draft
  )
    return;
  const match =
    /^(?:(?:actually|no|please),?\s+)?(?:(?:set|change|update|make)\s+)?(?:(?:its|the)\s+)?(purchase price|purchase cost|buying price|cost price|cost|selling price|sale price|retail price|price|tax|gst)(?:\s+(?:is|to|of)|:)?\s+(.+?)[.!]?$/i.exec(
      question.trim()
    );
  if (question.includes('?')) return;
  const short =
    !match &&
    /^(?:(?:actually|no),? (?:make (?:it|that) )?|(?:please )?(?:make (?:it|that)|(?:change|set|update) (?:it|that) to) )((?:(?:[a-z]{3}|rs\.?|[₹$€£])\s*)?\d{1,8}(?:\.\d{1,4})?(?:\s*(?:rs\.?|inr|rupees?))?)(?: instead)?[.!]?$/i.exec(
      question.trim()
    );
  const rate =
    !match &&
    /^(?:(?:actually|no),? )?(?:with|use|make (?:it|that)|(?:change|set) it to) (\d{1,2}(?:\.\d{1,2})?\s*(?:%|percent))\s*(?:gst|tax)(?: instead)?[.!]?$/i.exec(
      question.trim()
    );
  if (!match && !short && !rate) return;
  const field = match ? match[1].toLowerCase() : rate ? 'tax' : 'price';
  const value = match ? match[2].replace(/\s+(?:please|instead)$/i, '') : (rate || short)[1];
  const tax = /^(?:tax|gst)$/.test(field);
  if (
    tax
      ? !/^(?:default|\d{1,2}(?:\.\d{1,2})?\s*(?:%|percent))$/i.test(value)
      : !/^(?:(?:[a-z]{3}|rs\.?|[₹$€£])\s*)?\d/i.test(value)
  )
    return;
  const last = await platform.previousAnswer(req, req.body.conversation_id, {
    requireLastMessage: true,
  });
  if (!req.assistAccess.cloud) {
    const guide = last?.manual_creation;
    if (last?.intent !== 'help' || guide?.branch !== String(req.tenantContext.branchId)) return;
    const op = correctCreation(guide, field, value, tax);
    if (!op) return;
    op.separateCost = guide.separateCost;
    const price = op.currency ? op.currency + ' ' + op.amount : op.amount + ' in shop currency';
    const basis = op.exclusive ? ' plus ' : op.inclusive ? ' including ' : ' with ';
    const rate = op.taxChoice ? op.taxChoice + '% tax' : 'the default tax';
    const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
      question,
    });
    const manual_creation = manualCreation(req, op);
    const data = {
      intent: 'help',
      conversation_id,
      cloud_offer: 'signup',
      answer:
        'Nothing was added. Open Inventory → Items and check “' +
        op.name +
        '”.\nIf new, enter ' +
        price +
        priceUnit(op) +
        basis +
        rate +
        '.' +
        (manual_creation.separateCost ? ' Enter cost separately.' : ''),
    };
    await platform.saveMessage(req, conversation_id, 'assistant', { ...data, manual_creation });
    return data;
  }
  const review = creationContext(last);
  const filter = creationFilter(req, review);
  if (!filter) return;
  await authorize(req, 'create');
  const row = await (await Base.getDb()).collection('assist_proposals').findOne(filter);
  if (!row) fail('This review is no longer pending. Check the item before starting again.', 409);
  const original = row.op;
  if (original.purchaseCost !== undefined) await authorize(req, 'cost');
  const op = correctCreation(original, field, value, tax);
  if (op) return propose(req, question, op, review.proposal);
}

function correctCreation(original, field, value, tax) {
  const op = {
    kind: 'create',
    name: original.name,
    currency: original.currency,
    amount: original.amount,
    ...(original.sellingUnit
      ? {
          sellingUnit: original.sellingUnit,
          unitId: original.unitId,
          unitValue: original.unitValue,
        }
      : {}),
    ...(original.purchaseCost !== undefined ? { purchaseCost: original.purchaseCost } : {}),
    inclusive: original.inclusive,
    exclusive: original.exclusive,
    taxChoice: original.taxChoice,
  };
  if (tax) {
    op.taxChoice = /^default$/i.test(value) ? null : value.split(/\s*(?:%|percent)/i)[0];
    if (!op.inclusive && !op.exclusive) op.outletBasis = true;
  } else {
    const price = parse('add item ' + original.name + ' price ' + value);
    if (price?.kind !== 'create' || price.name !== original.name || price.setup) return;
    if (price.sellingUnit && price.sellingUnit !== original.sellingUnit) return;
    if (price.currency && original.currency && price.currency !== original.currency)
      fail('Use the outlet currency for both prices.');
    if (/cost|purchase|buying/.test(field)) {
      if (price.exclusive || price.inclusive || price.outletBasis) return;
      op.purchaseCost = price.amount;
    } else {
      op.amount = price.amount;
      if (price.currency) op.currency = price.currency;
      if (price.exclusive || price.inclusive || price.outletBasis) {
        op.exclusive = price.exclusive;
        op.inclusive = price.inclusive;
        op.outletBasis = price.outletBasis;
        op.taxChoice = price.taxChoice;
      }
    }
  }
  return op;
}

function priceUnit(op) {
  return op.sellingUnit ? ' per ' + op.sellingUnit : '';
}

// Resolve the outlet's own unit record. Never equate a pack to a piece,
// or convert between different weight or volume denominations.
async function outletUnit(db, scope, requested) {
  const aliases = require('./ask-posnic-sale-draft.service').sellingUnit(requested) || [requested];
  const units = await db
    .collection('unit')
    .find(
      {
        ...scope,
        is_deleted: { $ne: true },
        is_active: { $ne: false },
        del_status: { $nin: [1, '1', true] },
        value: { $in: aliases },
      },
      { projection: { value: 1 } }
    )
    .collation({ locale: 'en', strength: 2 })
    .limit(2)
    .toArray();
  return units.length === 1 && typeof units[0].value === 'string' ? units[0] : null;
}

function creationRequest(op, currency) {
  const basis = op.exclusive ? ' plus ' : op.inclusive ? ' including ' : '';
  const tax = basis ? basis + (op.useDefaultTax ? '' : op.taxRate + '% ') + 'tax' : '';
  return (
    'Add item ' +
    op.name +
    (op.purchaseCost === undefined
      ? ' price '
      : ' purchase price ' + currency + ' ' + op.purchaseCost + ' selling price ') +
    currency +
    ' ' +
    op.amount +
    priceUnit(op) +
    tax
  );
}

function parse(question) {
  const correction = require('./ai-assist-item-tax').parse(question);
  if (correction) return correction;
  const command = require('./ai-assist-catalog-language').catalogCommand(question);
  if (command) return command;
  const text = question
    .trim()
    .replace(/^(?:(?:can|could|would) you |please )+(?=(?:add|create|edit|update|change) )/i, '')
    .replace(/[?]$/, '');
  const setupRequest = text
    .replace(/^(?:(?:please|can you|could you|would you)\s+)+/i, '')
    .replace(/[.!?]$/, '')
    .replace(/\s+/g, ' ');
  const offer =
    /^(?:create|set up|add|launch|start|run|configure|make|define) (?:(?:a|new|some) )*(.+)$/i.exec(
      setupRequest
    )?.[1];
  if (offer) {
    if (/^seasonal (?:promotions?|offers?|coupons?|discounts?)$/i.test(offer))
      return { kind: 'seasonal_coupon', setup: true };
    if (
      /^(?:quantity(?:[- ]based)?|volume|bulk) (?:discounts?|offers?|coupons?|promotions?)$/i.test(
        offer
      )
    )
      return { kind: 'quantity_coupon', setup: true };
    if (/^wholesale (?:prices?|pricing|price lists?|discounts?)$/i.test(offer))
      return { kind: 'group_pricing', setup: true, wholesale: true };
  }
  if (
    /^(?:update|edit|correct|change|replace) (?:the |a )?(?:customer|client)(?:'s|’s)? contact (?:details|information|info)$/i.test(
      setupRequest
    )
  )
    return { kind: 'customer_contact', setup: true };
  const group =
    coupons.parse(text) ||
    batches.loyalty_program.parse(text) ||
    batches.customer_group.parse(text);
  if (group) return group;
  const category =
    /^(?:(?:please|could you|can you)\s+)*(?:add|create|make|set up)\s+(?:(?:a|the|new)\s+)*(?:(?:item|product|catalogue?)\s+)?category(?:\s+(?:(?:called|named)\s+)?(.+?))?[.!?]?$/i.exec(
      text
    );
  if (category) {
    const name = (category[1] || '').trim();
    const explicit = /\bcategory\s+(?:named|called)\s+/i.test(text);
    const filler =
      /^(?:please|for (?:us|me|(?:my|our|this|the) (?:shop|store|outlet|branch)))(?:,? please)?$/i;
    return { kind: 'category', name: !explicit && filler.test(name) ? '' : name };
  }
  const adjustment = singlePriceChange(setupRequest);
  if (adjustment) return adjustment;
  const priceBatch =
    batches.merge_items.parse(text) ||
    batches.cost_prices.parse(text) ||
    batches.group_pricing.parse(text) ||
    batches.customer_contact.parse(text) ||
    batches.variants.parse(text) ||
    batches.categorise.parse(text) ||
    batches.barcodes.parse(text) ||
    batches.margin_prices.parse(text) ||
    categoryPrices.parse(text);
  if (priceBatch) return priceBatch;
  // Re-enable an existing line only. Deleted records belong to Recycle Bin.
  const restore =
    /^(?:(?:please|can you|could you|would you)\s+)*(?:restore|unarchive|reactivate|resume selling|start selling|put)\s+(?:the\s+)?(?:archived\s+)?(sku|item|product)\s+(.+?)(?:\s+(?:back on sale|for sale|to sale|again))?[.!?]?$/i.exec(
      text
    );
  if (
    restore &&
    (!/\bput\s/i.test(text) || / back on sale[.!?]?$/i.test(text)) &&
    !/\b(?:deleted|recycle bin|unless|if|except|tomorrow|all outlets)\b/i.test(text)
  )
    return {
      kind: 'restore',
      field: restore[1].toLowerCase() === 'sku' ? 'itemid' : 'name',
      name: restore[2].trim(),
    };
  const availabilityText = text.replace(
    /^((?:(?:please|can you|could you)\s+)*)take\s+(.+?)\s+off sale[.!?]?$/i,
    '$1take off sale $2'
  );
  const availabilityGroup =
    /^(?:(?:please|can you|could you|would you)\s+)*(archive|discontinue|stop selling|take off sale|restore|unarchive|reactivate|resume selling)\s+(?:(?:all|the|our|my|these|those|a|an|discontinued|archived|inactive|unavailable)\s+)*(products?|items?|skus?)[.!?]?$/i.exec(
      availabilityText
    );
  if (availabilityGroup)
    return {
      kind: /^(?:restore|unarchive|reactivate|resume selling)$/i.test(availabilityGroup[1])
        ? 'restore'
        : 'archive',
      needsTarget: true,
    };
  const archive =
    /^(?:(?:please|can you|could you)\s+)*(?:archive|discontinue|stop selling|take off sale)\s+(?:the\s+)?(?:(?:discontinued\s+)?(sku|product|item)\s+)?(.+?)\s*[.!?]?$/i.exec(
      availabilityText
    );
  if (archive)
    return {
      kind: 'archive',
      field: archive[1]?.toLowerCase() === 'sku' ? 'itemid' : 'name',
      name: archive[2].trim(),
    };
  const setup = text.replace(/[.!?]+$/, '').replace(/\s+/g, ' ');
  if (
    /^(?:create|add|define|make|set up) (?:(?:a|new|some) )*(?:(?:item|product) )?(?:bundles?|combos?|kits?)(?: offers?)?$/i.test(
      setup
    )
  )
    return { kind: 'bundle', setup: true };
  if (
    /^(?:(?:please|can you|could you) )*(?:assign|copy|share|apply) (?:(?:a|the|some|my|our) )?(?:skus?|items?|products?)(?: (?:to|with|at|across) (?:(?:a|another|specific|selected|other|different|multiple) )?(?:branches|branch|outlets?))?$/i.test(
      setup
    )
  )
    return { kind: 'branch_share', setup: true };
  const bundle =
    /^(?:create|add|define|make)\s+(?:a\s+)?(?:reusable\s+)?(?:product\s+)?(?:bundle|kit|combo)\s+(?:offer\s+)?(?:named\s+|called\s+)?(.+?)\s+(?:with|containing|made of)\s+(.+)$/i.exec(
      setupRequest
    );
  if (bundle) {
    const offer =
      /(?:,\s*|\s+)(?:at |with |for )?(\d+(?:\.\d{1,2})?)\s*(?:%|percent)\s*(?:off|discount)[.!]?$/i.exec(
        bundle[2]
      );
    return {
      kind: 'bundle',
      name: bundle[1].trim(),
      contents: bundle[2].slice(0, offer?.index).trim(),
      ...(offer ? { discountPercent: Number(offer[1]) } : {}),
    };
  }
  const share = text.match(
    /^(?:(?:please|can you|could you)\s+)*(?:assign|copy|share|apply)\s+(?:the\s+)?(sku|item|product)\s+(.+?)\s+(?:to|with|at)\s+(?:the\s+)?(?:branch|outlet)\s+(.+)$/i
  );
  if (share)
    return {
      kind: 'branch_share',
      field: share[1].toLowerCase() === 'sku' ? 'itemid' : 'name',
      name: share[2].trim(),
      destination: share[3].trim(),
    };
  const registration = require('./ai-assist-catalog-language').registration(text);
  const customer = text.match(
    /^(?:add|create|register)\s+(?:(?:a|the)\s+)?(?:new\s+)?customer\b\s*(.*)$/i
  );
  if (customer || registration) {
    const details =
      customer?.[1]
        .trim()
        .replace(/[.!?]+$/, '')
        .trim() || '';
    // Segment and group requests are not instructions to register a person.
    if (/^(?:segments?|groups?|reports?|lists?)\b/i.test(details)) return null;
    const phone = registration
      ? ['', registration.phone]
      : details.match(/(?:^|[\s,:])(\+?\d[\d ()-]*\d)(?=$|[\s,])/);
    const name = registration
      ? registration.name.trim()
      : details
          .replace(phone?.[0] || '', ' ')
          .replace(
            /(?:^|[\s,])(?:with\s+)?(?:phone(?: number)?|mobile(?: number)?|named|called|name)\b\s*[:=]?\s*/gi,
            ' '
          )
          .trim()
          .replace(/^[,:\s]+|[,:\s]+$/g, '');
    const number = phone?.[1].replace(/[ ()-]/g, '') || '';
    const valid = require('../constants/customers.constants');
    if (!validCustomerName(name)) return { kind: 'customer', incomplete: true };
    if (!phone) return { kind: 'customer', incomplete: true, name };
    if (!valid.VALIDATION_PATTERNS.PHONE.test(number))
      return { kind: 'customer', incomplete: true };
    return { kind: 'customer', name, phone: number };
  }
  const tax =
    text.match(
      /^(?:please )?(?:add|create) (?:a )?tax(?: rate)? (.{3,20}?) (?:at |of )?(\d{1,3}(?:\.\d{1,2})?)\s*(?:%|percent)[.!]?$/i
    ) ||
    text.match(
      /^(?:please )?(?:add|create) (?:a )?(.{3,20}?) tax(?: rate)? (?:at |of )?(\d{1,3}(?:\.\d{1,2})?)\s*(?:%|percent)[.!]?$/i
    );
  // A cost is not a shelf price. Never absorb a cost label into the
  // product name or silently apply the last number in a multi-price request.
  if (
    /^(?:add|create|new (?:item|product)) /i.test(text) &&
    /\b(?:(?:purchase|buying|buy|wholesale|unit|supplier|landing|landed) (?:price|cost|rate)|cost(?: price| rate)?|mrp|bought|purchased)\b\s*(?:(?:of|is|at|to|for)\s+|[:=]\s*)?(?=(?:rs\.?|[a-z]{3}|[₹$€£])?\s*\d)/i.test(
      text
    )
  )
    return creationCost(text) || { kind: 'create', setup: true, nonSellingPrice: true };
  // A default selects a rate. Only an explicit price basis overrides the outlet's tax treatment.
  const defaultClause = /,\s*use (?:the )?default(?: (?:tax|gst))?[.!]?$/i;
  const useDefault = defaultClause.test(text);
  // Normalize trailing price qualifiers without rewriting the product name.
  const pricedText = text
    .replace(/^new (item|product) (?=.+\d)/i, 'create $1 ')
    .replace(defaultClause, '')
    .replace(
      /(\d(?:\s*(?:rs\.?|inr|rupees?))?)\s+(?:plsu|puls)\s+(?=(?:\d+(?:\.\d+)?%\s+)?(?:gst|tax)[.!]?$)/i,
      '$1 plus '
    )
    .replace(/\s+(tax|gst)\s+(extra|exclusive|included|inclusive)[.!]?$/i, (_, tax, basis) =>
      /^(?:extra|exclusive)$/i.test(basis) ? ' plus ' + tax : ' including ' + tax
    );
  const taxSuffix = pricedText
    .trimEnd()
    .match(
      /(?:\s+(including|incl\.?|inclusive of|inclusive|with|plus|before|excl\.?|exclusive of|excluding|(?:pls|please)\s+add)\s+|\s*(\+)\s*)((?:(?:the|my|our) )?(?:(?:shop|outlet|branch)(?:[’']s)?(?: default)?|default)\s+)?(?:(\d+(?:\.\d+)?)\s*(?:%|per\s*cent\b)\s*)?(?:tax|gst)(?:\s+(\d+(?:\.\d+)?)\s*(?:%|per\s*cent\b))?[.!]?$/i
    );
  const defaultRequested = useDefault || Boolean(taxSuffix?.[3]);
  const explicitRate = taxSuffix?.[4] || taxSuffix?.[5];
  if (useDefault && !taxSuffix) return null;
  if (
    taxSuffix &&
    ((taxSuffix[4] && taxSuffix[5]) || (defaultRequested && explicitRate)) &&
    /^(?:please )?(?:add|create) /i.test(pricedText)
  )
    return { kind: 'create', setup: true, conflictingTax: true };
  // "Add <product> for 40 plus tax 5%" is an item, even without a currency symbol.
  // A named tax definition still starts with "add tax" or has no item price.
  const hasItemPrice =
    taxSuffix &&
    !/^(?:add|create) (?:a )?tax /i.test(text) &&
    /\d\s*$/.test(pricedText.slice(0, taxSuffix.index));
  if (tax && !hasItemPrice && !containsPrice(tax[1]))
    return { kind: 'tax', name: tax[1].trim(), amount: Number(tax[2]) };
  const exclusive =
    taxSuffix &&
    /^(?:plus|before|excl\.?|exclusive of|excluding|(?:pls|please)\s+add|\+)$/i.test(
      taxSuffix[1] || taxSuffix[2]
    );
  let itemText = taxSuffix ? pricedText.slice(0, taxSuffix.index) : pricedText;
  // Treat a terminal @ amount as a shelf price only with catalog or tax context.
  // A checkout line can also use @ for the price of each unit.
  if (/^(?:add|create) /i.test(itemText) && /\s@/.test(itemText)) {
    const marker = itemText.indexOf('@');
    const subject = itemText.slice(0, marker).trim();
    const amount = itemText.slice(marker + 1).trim();
    const product = subject.replace(
      /^(?:add|create)\s+(?:(?:a new|a|an|the|new)\s+)?(?:(?:item|product)\s+)?/i,
      ''
    );
    if (
      require('./ai-assist-order-lines').countedItem(product) ||
      !/^(?:(?:rs\.?|inr|[₹$€£])\s*)?\d{1,8}(?:\.\d{1,4})?(?:\s*(?:rs\.?|inr|rupees?)|\/-)?[.!]?$/i.test(
        amount
      ) ||
      /\b(?:cart|basket|bill|invoice|sale|order|ticket|kot|checkout|table|purchase|cost|buying|mrp|qty|quantity|stock|price|rate)\b/i.test(
        subject
      ) ||
      /(?:^|\s)(?:\d+(?:\.\d+)?(?:[x×])?|[x×]\d+|and|or)(?:\s|$)|[,+;]/i.test(subject) ||
      /^(?:rs\.?|inr|[₹$€£]).*(?:rs\.?|inr|rupees?)[.!]?$/i.test(amount) ||
      (!taxSuffix && !/\b(?:items?|products?|catalog(?:ue)?)\b/i.test(subject))
    )
      return null;
    itemText = subject + ' price ' + amount;
  }
  // A spoken currency amount after an explicit price marker belongs to
  // the price. Never convert numbers in the product name or a cart line.
  if (
    /^(?:add|create) /i.test(itemText) &&
    !/\b(?:cart|basket|bill|invoice|order|sale|checkout)\b/i.test(itemText)
  )
    itemText = itemText.replace(
      / (at|for|price) ([a-z]+(?:[ -][a-z]+)?) rupees?$/i,
      (original, marker, words) => {
        const amount = require('./ai-assist-order-lines').spokenNumber(words);
        return amount ? ' ' + marker + ' ' + amount + ' rupees' : original;
      }
    );
  // Require an amount after the catalog marker so names like
  // "Art as an Item for Kids" survive unchanged.
  const catalogTarget =
    /^(add|create) (.+?) as (?:an? (?:new )?|new )?(?:item|product),?\s+(?=(?:(?:(?:with )?(?:selling )?price(?: is| of)?|at|for|priced at)\s+)?(?:rs\.?|inr|usd|eur|gbp|[₹$€£])?\s*\d)/i.exec(
      itemText
    );
  if (
    catalogTarget &&
    !/\b(?:cart|basket|bill|invoice|order|sale|checkout|ticket|kot)\b/i.test(itemText)
  ) {
    const name = catalogTarget[2].replace(/^(?:(?:an?|the|new|a new) )?(?:item|product) /i, '');
    if (require('./ai-assist-order-lines').countedItem(name) || /^\d+\s/.test(name))
      return { kind: 'create', setup: true, stockQuantity: true };
    itemText = catalogTarget[1] + ' item ' + name + ' ' + itemText.slice(catalogTarget[0].length);
  }
  // "Each" can also describe a checkout line. Require a catalog target
  // before dropping the qualifier, and never discard a weight or pack unit.
  let sellingUnit;
  const perItem =
    /(\d(?:\s*(?:rs\.?|inr|rupees?|usd|eur|gbp|[₹$€£]))?) (?:each|per (?:piece|item|unit|kg|kilo|kilogram|g|gram|litre|liter|l|ml|pack|cup|box|bottle))[.!]?$/i;
  if (/^(?:add|create) /i.test(itemText) && perItem.test(itemText)) {
    if (/\b(?:cart|bill|order|sale|invoice|basket|ticket|kot|checkout)\b/i.test(itemText))
      return null;
    const explicitItem =
      /^(?:add|create) (?:(?:a new|a|an|the|new) )?(?:item|product) /i.test(itemText) ||
      / (?:to|into) (?:the |my |our )?(?:items?|products?|catalog(?:ue)?)(?: list)?\b/i.test(
        itemText
      );
    sellingUnit = / per (?!piece\b|item\b|unit\b)([a-z]+)[.!]?$/i.exec(itemText)?.[1].toLowerCase();
    if (
      !explicitItem ||
      /^(?:add|create) (?:(?:a new|a|an|the|new) )?(?:(?:item|product) )?\d+\s/i.test(itemText)
    )
      return {
        kind: 'create',
        setup: true,
        unitPrompt:
          'Nothing was added. To create a product, say “add item” followed by its name and price.\nFor a sale, open New Sale and enter the quantity.',
      };
    itemText = itemText.replace(perItem, '$1');
  }
  // Only interpret a terminal rate followed by money as a catalog price.
  // Qualifiers like "tax rate" and "dealer rate" don't specify a shelf price.
  if (/^(?:add|create) /i.test(itemText)) {
    if (
      /\b(?:tax|gst|vat|discount|exchange|dealer|trade|list|mrp|flat|shipping) rate\b\s*(?:(?:is|of|at)\s+|[:=]\s*)?(?=(?:rs\.?|[a-z]{3}|[₹$€£])?\s*\d)/i.test(
        itemText
      )
    )
      return { kind: 'create', setup: true, missingPrice: true };
    itemText = itemText.replace(
      / (?:at the rate of|(?:with )?(?:(?:selling|sale|sell|retail) )?rate(?: is| of)?)(?:\s*[:=]\s*|\s+)(?=(?:(?:rs\.?|[a-z]{3}|[₹$€£])\s*)?\d{1,8}(?:\.\d{1,4})?(?:\s*(?:rs\.?|[a-z]{3}|[₹$€£]))?[.!]?$)/i,
      ' price '
    );
  }
  if (/^(?:add|create) /i.test(itemText))
    itemText = itemText
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/(\d)\s*\/-[.!]?$/, '$1')
      .replace(/^((?:add|create) (?:(?:a new|a|an|the|new) )?(?:item|product)),\s+/i, '$1 ')
      .replace(
        /,? priced at (?=(?:[a-z]{3}|rs\.?|[₹$€£])?\s*\d{1,8}(?:\.\d{1,4})?(?:\s*(?:[a-z]{3}|rs\.?|[₹$€£]))?[.!]?$)/i,
        ' at '
      )
      .replace(
        /\s+(?:to|into) (?:the |my |our )?(?:items?|itmes|itms|products?|catalog(?:ue)?)(?: list)?[,.]?\s+(?=(?:with )?(?:selling )?price\b|at |for |rs\.?|inr|₹|\d)/i,
        ' '
      )
      .replace(
        /\s+(?:with )?(?:selling )?price\s*(?:of |is |[:=]\s*)?(?=(?:rs\.?|inr|₹|\d))/i,
        ' price '
      );
  // A field and amount alone must never resolve "buying" or "the selling" as an item.
  // The normal previous-item lookup requests an SKU if there is no current product.
  const fieldOnly =
    !taxSuffix &&
    /^(?:please )?(?:make|set|change|edit|update) (?:the )?((?:selling|retail|sale|purchase|buying|cost) price|(?:selling|retail|purchase|buying) rate|(?:unit |purchase )?cost) (?:to |at )?((?:[a-z]{3}|rs\.?|[₹$€£])?\s*\d{1,8}(?:\.\d{1,4})?(?:\s*(?:rs\.?|inr|rupees?))?)[.!]?$/i.exec(
      text
    );
  if (fieldOnly) return namedPriceRequest('set its ' + fieldOnly[1] + ' to ' + fieldOnly[2]);
  // Treat an unspecified product as a missing target, never as a literal catalog name.
  const fieldRequest =
    /^(?:please )?(?:edit|update|change|set|modify|revise) (?:the )?(?:(?:item|product) )?(selling price|retail price|sale price|price|purchase cost|unit cost|purchase price|buying price|cost price|cost)(?: (?:of|for|on) (?:(?:(?:a|an|the|one|particular|specific|single) )*(?:item|product)|sku ([\w-]{1,64})))?(?: to ((?:(?:[a-z]{3}|rs\.?|[₹$€£])\s*)?\d{1,8}(?:\.\d{1,4})?))?[.!]?$/i.exec(
      text
    );
  if (fieldRequest) {
    const kind = /cost|purchase|buying/i.test(fieldRequest[1]) ? 'cost' : 'price';
    const [, , sku, value] = fieldRequest;
    if (sku && value && !/^\d/.test(value)) return pricedItem(kind, sku, value);
    return { kind, priceIntake: true, sku, value };
  }
  if (!taxSuffix) {
    const named = namedPriceRequest(setupRequest);
    if (named) return named;
  }
  // Extract the field before resolving the product. Never fall through to a sale price edit.
  const costRequest =
    /^(?:set|change|update|edit)\s+(?:the\s+)?(?:(?:purchase cost|purchase price|buying price|unit cost|cost price|cost)\s+(?:of |for )?(.+?)|(.+?)\s+(?:purchase cost|purchase price|buying price|unit cost|cost price|cost))\s+(?:to|at)\s+(.+)$/i.exec(
      itemText
    );
  if (costRequest) {
    if (taxSuffix) return null;
    itemText = 'Edit ' + (costRequest[1] || costRequest[2]) + ' to ' + costRequest[3];
  } else if (/^(?:change|edit|update)\b.*\b(?:cost|purchase price|buying price)\b/i.test(itemText))
    return null;
  // An explicit selling-price label uses the outlet currency. Bare numbers
  // can be pack sizes or quantities, especially in checkout commands.
  const local =
    /^(?:add|create) .+ price \d{1,8}(?:\.\d{1,4})?[.!]?$/i.test(itemText) ||
    /^(?:add|create) (?:a |an |the |new )?(?:item|product) .+ (?:at|for) \d{1,8}(?:\.\d{1,4})?[.!]?$/i.test(
      itemText
    ) ||
    (taxSuffix &&
      /^(?:please )?(?:create|add) .+ (?:at|price|for) \d{1,8}(?:\.\d{1,4})?$/i.test(itemText));
  const match = itemText.match(
    /^(?:please )?(add|create|edit|update|change) (?:(?:(?:a new|a|an|the|new) )?(?:item|product) (?:called |named )?)?([^<>\r\n]{1,200}?) (?:price )?(?:(?:at|to|for) )?(?:((?:indian )?rupees?|rs\.?|[a-z]{3}|[$₹€£])\s*(\d{1,8}(?:\.\d{1,4})?)|(\d{1,8}(?:\.\d{1,4})?)\s*((?:indian )?rupees?|rs\.?|[a-z]{3}|[$₹€£])?)(?: item)?[.!]?$/i
  );
  if (!match) return null;
  const token = (match[3] || match[6])?.toUpperCase();
  const currency = aliases.get(token) || token;
  if (!currency && !local) {
    if (taxSuffix && /^(?:add|create)$/i.test(match[1]) && !token)
      return { kind: 'create', setup: true, missingPrice: true };
    return null;
  }
  if (currency && currency !== '$' && !knownCurrencies.has(currency)) return null;
  const kind = costRequest ? 'cost' : /^(add|create)$/i.test(match[1]) ? 'create' : 'price';
  if (taxSuffix && kind !== 'create') return null;
  // A bare item label immediately before a currency amount is a type marker.
  // Preserve names explicitly supplied after "item", "called" or "named".
  const name =
    kind === 'create' &&
    currency &&
    taxSuffix &&
    /^add [\p{L}\p{M}]+ item (?=(?:rs\.?|inr|₹|\d))/iu.test(itemText)
      ? match[2].trim().replace(/ item$/i, '')
      : match[2].trim();
  if (kind === 'create' && local && !currency && /^\d+\s/.test(name))
    return { kind: 'create', setup: true, missingPrice: true };
  if (kind === 'create') {
    if (
      /^add /i.test(itemText) &&
      !/\b(?:items?|products?|catalog(?:ue)?)\b/i.test(pricedText) &&
      require('./ai-assist-order-lines').countedItem(name)
    )
      return null;
    // Do not turn a document, price comparison or stock count into a product.
    if (
      /^(?:(?:a|an|the|new) )*(?:bill|receipt|invoice|sale|discount|coupon|voucher|payment|credit|refund|order|quotation|purchase|expense|tax|gst|offer|promotion|cart|basket|ticket|table|kot)$/i.test(
        name
      )
    )
      return null;
    if (/\b(?:price|priced at|rate)\s*[:=]?\s*\d/i.test(name)) return { kind, setup: true };
    if (
      /\b(?:qty|quantity|stock|inventory|opening balance)\s*[:=]?\s*\d|\b\d+\s*(?:pcs|pieces|units)\b/i.test(
        name
      )
    )
      return { kind, setup: true, stockQuantity: true };
  }
  if (kind === 'create' && containsPrice(name)) return { kind, setup: true };
  if (
    kind === 'create' &&
    (/\b(?:to|on) (?:(?:my|the|this|current|a|an) )*(?:cart|basket|bill|sale|order|invoice|ticket|table|kot)\b/i.test(
      name
    ) ||
      /^(?:a |an )?(?:sale|order|invoice|ticket|kot) (?:of|for|with)\b/i.test(name))
  )
    return null;
  const sku = kind !== 'create' && name.match(/^sku\s+(.+)$/i);
  return {
    kind,
    name,
    ...(sellingUnit ? { sellingUnit } : {}),
    ...(taxSuffix
      ? {
          ...(defaultRequested && /^with$/i.test(taxSuffix[1])
            ? { outletBasis: true }
            : exclusive
              ? { exclusive: true }
              : { inclusive: true }),
          taxChoice: explicitRate || null,
        }
      : {}),
    ...(sku ? { sku: sku[1].trim() } : {}),
    amount: Number(match[4] || match[5]),
    ...(currency ? { currency } : { useOutletCurrency: true }),
  };
}

function validCustomerName(name) {
  const { FIELD_LIMITS } = require('../constants/customers.constants');
  return (
    typeof name === 'string' &&
    name.length <= FIELD_LIMITS.NAME_MAX &&
    /\p{L}/u.test(name) &&
    /^[\p{L}\p{M} .'’-]+$/u.test(name)
  );
}

// Only continue the last customer prompt in the same shop and outlet. A bare
// contact reply should always reach a review before creating the record.
async function resumeCustomer(req, question, previousTurn) {
  const text = question
    .trim()
    .replace(/[.!]+$/, '')
    .trim();
  if (!req.body.conversation_id || !text || text.length > 150 || /[?\r\n]/.test(text)) return null;
  const phone = /^(?:(?:phone|mobile)(?: number)?\s*[:=]?\s*)?(\+?\d[\d ()-]{8,20}\d)$/i.exec(text);
  if (
    !phone &&
    (!/^[\p{L}\p{M}][\p{L}\p{M} .'’+(),:0-9-]*$/u.test(text) ||
      /^(?:cancel|stop|skip|no|yes|never mind|forget|show|check|list|open|how|what|why|who|do|is|we|sales?|give|tell|remove|delete|edit|change|update|make|sell|buy|add|create|register|refund|return|stock|total|find|search|today|yesterday|help|send)\b/i.test(
        text
      ))
  )
    return null;
  const previous =
    previousTurn ||
    (await platform.previousAnswer(req, req.body.conversation_id, {
      requireLastMessage: true,
    }));
  if (
    previous?.catalog_kind !== 'customer' ||
    previous.catalog_branch !== String(req.tenantContext.branchId)
  )
    return null;
  let op;
  if (phone && validCustomerName(previous.pendingCustomerName)) {
    op = parse('Add customer ' + phone[1] + ' ' + previous.pendingCustomerName);
  } else if (previous.pendingCustomerDetails && !phone) {
    op = parse('Add customer ' + text);
  }
  return op?.kind === 'customer' && validCustomerName(op.name)
    ? { ...op, contactReply: true }
    : null;
}

function fail(message, statusCode = 400) {
  throw Object.assign(new Error(message), { statusCode });
}
function outlet(req) {
  const s = platform.scope(req);
  return { license: new ObjectId(s.license), branch_id: new ObjectId(s.branch_id) };
}
function hasRight(req, module, verb) {
  return require('./ai-assist-operator').allowed(req.user, module, verb);
}
function right(req, module, verb) {
  if (!hasRight(req, module, verb)) fail('Your POS role does not have this permission.', 403);
}

function canReadCost(req) {
  return (
    hasRight(req, 'item', 'read') &&
    require('../controllers/dashboard.controller').canSeeFinancials(req.user)
  );
}
function priceRuleMessage(req, violation, currency) {
  const mrp = violation.rule === 'exceeds_mrp';
  if (!mrp && !canReadCost(req))
    return 'does not meet the pricing rules. Ask a manager to review it.';
  if (violation.rule === 'invalid_cost')
    return 'requires a valid purchase cost. Check the product in Items.';
  const amount = currency ? currency + ' ' + violation.limit : violation.limit;
  return (mrp ? 'exceeds MRP' : 'is below cost') + ' (' + amount + ').';
}
// Older imports may store the purchase cost under either legacy key.
// Match report precedence, including an explicit zero on the current field.
function priceViolation(repo, item, field, amount) {
  const violation = repo._priceRuleViolation(item, field, amount);
  if (field !== 'selling_price' || violation?.rule === 'exceeds_mrp') return violation;
  const raw = [item.company_price, item.cost_price, item.purchase_price].find(
    (value) => value != null && !(typeof value === 'string' && !value.trim())
  );
  if (raw == null) return violation;
  const { decimal } = require('./ai-assist-stock-value');
  const cost = decimal(raw, 10);
  const selling = decimal(amount, 10);
  if (!cost || cost.units < 0n || !selling) return { rule: 'invalid_cost' };
  // A fractional unit cost can round down to the proposed price as a Number.
  return selling.units * cost.divisor < cost.units * selling.divisor
    ? { rule: 'below_cost', selling: amount, limit: cost.text }
    : violation;
}

function legacyCostGuard(item) {
  return { cost_price: item.cost_price ?? null, purchase_price: item.purchase_price ?? null };
}

function priceField(op) {
  return op.kind === 'cost' ? 'company_price' : 'selling_price';
}

// These previews contain protected pricing or inventory insights even when
// reopened from a conversation rather than generated by a new command.
const insightKinds = new Set([
  'clearance_coupon',
  'merge_items',
  'cost',
  'category_prices',
  'margin_prices',
  'cost_prices',
]);
const itemCoupons = new Set(['weekend_coupon', 'quantity_coupon']);

async function authorize(req, kind) {
  if (
    ![
      ...couponKinds,
      'item_tax',
      'merge_items',
      'create',
      'category',
      'price',
      'cost',
      'variants',
      'categorise',
      'barcodes',
      'category_prices',
      'margin_prices',
      'cost_prices',
      'discount',
      'customer',
      'customer_contact',
      'customer_group',
      'loyalty_program',
      'group_pricing',
      'tax',
      'file',
      'stock_transfer',
      'branch_share',
      'bundle',
      'archive',
      'restore',
    ].includes(kind)
  )
    fail('Unsupported catalog action.', 400);
  // Verify access to previously displayed product values before claiming
  // the proposal, including retries of a completed price or discount change.
  if (
    [
      'file',
      'item_tax',
      'price',
      'discount',
      'merge_items',
      'variants',
      'categorise',
      'barcodes',
      'stock_transfer',
      'branch_share',
      'bundle',
      'archive',
      'restore',
    ].includes(kind)
  )
    right(req, 'item', 'read');
  if (['category', 'categorise'].includes(kind)) right(req, 'category', 'read');
  if (['customer_contact', 'customer_group'].includes(kind)) right(req, 'customer', 'read');
  if (kind === 'loyalty_program') right(req, 'customer', 'write');
  if (kind === 'group_pricing' || kind === 'loyalty_program') {
    right(req, 'customer', 'read');
    right(req, 'setting', 'read');
  }
  if (couponKinds.includes(kind)) {
    right(req, 'branch', 'write');
    right(req, 'setting', 'read');
    if (itemCoupons.has(kind)) right(req, 'item', 'read');
    if (kind === 'weekend_coupon') right(req, 'category', 'read');
    if (kind === 'customer_coupon') right(req, 'customer', 'read');
  }
  const tax =
    couponKinds.includes(kind) ||
    kind === 'tax' ||
    kind === 'group_pricing' ||
    kind === 'loyalty_program';
  await access.requireMode(req, tax ? 'settings' : 'write');
  right(
    req,
    tax
      ? 'setting'
      : ['customer_contact', 'customer_group'].includes(kind)
        ? 'customer'
        : ['customer', 'category'].includes(kind)
          ? kind
          : 'item',
    'write'
  );
  const prefs = await platform.getPreferences(req);
  if (
    kind === 'clearance_coupon' &&
    (!hasRight(req, 'sales', 'read') ||
      !canReadCost(req) ||
      req.user.access?.sales?.session_filter === true ||
      !platform.capabilityAllowed(prefs, 'insights', req.user))
  )
    fail(
      'Outlet sales, inventory and financial access are required to review clearance stock.',
      403
    );
  if (
    kind === 'cost_prices' &&
    !require('./ai-assist-supplier-prices').canRead(req, prefs, 'purchase_increases')
  )
    fail('Receiving and financial access are required.', 403);
  if (
    kind !== 'clearance_coupon' &&
    insightKinds.has(kind) &&
    (!canReadCost(req) || !platform.capabilityAllowed(prefs, 'insights', req.user))
  )
    fail(
      kind === 'merge_items'
        ? 'Item and financial access are required to review a product merge.'
        : 'Item and financial access are required for this price change.',
      403
    );
  if (!platform.capabilityAllowed(prefs, 'actions', req.user))
    fail('Actions are disabled for your role.', 403);
  return prefs;
}

function bundlePreview(op, components) {
  return {
    version: 1,
    title: op.name,
    columns: ['Product', 'Quantity per bundle'],
    rows: components.map((component) => [component.name, component.qty]),
    note: op.discountPercent
      ? op.discountPercent + '% off current prices. No other discounts apply.'
      : 'Current item prices apply. No bundle discount.',
  };
}

async function bundleImpact(db, scope, itemId) {
  const digest = require('node:crypto').createHash('sha256');
  const cursor = db
    .collection('product_bundles')
    .find({ ...scope, 'components.id': String(itemId) }, { projection: { _id: 1 } })
    .sort({ _id: 1 });
  let bundles = 0;
  for await (const row of cursor) {
    digest.update(JSON.stringify(String(row._id)));
    bundles++;
  }
  return { bundles, bundleDigest: digest.digest('hex') };
}

const priceTaxFields = [
  'tax_method',
  'hsncode',
  'tax_type',
  'tax_id',
  'tax_name',
  'tax_fields',
  'tax',
];
async function checkPriceTax(db, req, op, item, proposing) {
  const { isDeepStrictEqual } = require('node:util');
  const snapshot = Object.fromEntries(priceTaxFields.map((key) => [key, item[key] ?? null]));
  const rates = item.tax_id ? await itemTax(db, req, null, item.tax_id) : [];
  const rate = rates[0];
  if (
    item.tax_method !== 'default' ||
    item.hsncode ||
    item.tax_type !== 'exclusive' ||
    (op.plusTax.rate !== null && op.plusTax.rate !== item.tax) ||
    rates.length !== 1 ||
    !usableItemTax(rate) ||
    Number(rate.rate) !== item.tax ||
    rate.name !== item.tax_name ||
    !Array.isArray(rate.tax_fields ?? []) ||
    !isDeepStrictEqual(rate.tax_fields ?? [], item.tax_fields ?? []) ||
    (!proposing && !isDeepStrictEqual(snapshot, op.reviewedTax))
  )
    fail('Check the item’s tax in Items before changing the price. Nothing changed.', 409);
  if (proposing) op.reviewedTax = snapshot;
}
async function lookup(db, req, op, allowChoice = false) {
  if (op.kind === 'archive' || op.kind === 'restore') {
    const scope = outlet(req);
    if (allowChoice && op.needsTarget) return { choices: [] };
    const matches = await db
      .collection('items')
      .find({
        ...scope,
        ...activeCatalog(),
        ...(await require('./demo-data').filter(req.tenantContext)),
        [op.field]: op.name,
      })
      .collation({ locale: 'en', strength: 2 })
      .limit(allowChoice ? 5 : 2)
      .toArray();
    if (allowChoice && op.field === 'name' && matches.length > 1) return { choices: matches };
    if (matches.length !== 1) fail('Choose one product in this outlet by its exact name or SKU.');
    const item = matches[0];
    if (op.selectedItemId && String(item._id) !== op.selectedItemId)
      fail('That SKU now belongs to a different product. Ask for a new availability review.', 409);
    if (
      (item.branch_access || []).some(
        (access) => String(access.branch_id) !== String(scope.branch_id)
      )
    )
      fail(
        'This product is shared across outlets. Review its availability in Items before changing it.'
      );
    if (item.merged_into) fail('A merged product cannot be put back on sale.');
    if (op.kind === 'restore' && item.available_for_sale !== false)
      fail(item.name + ' is already available for sale.');
    if (op.kind === 'archive' && item.available_for_sale === false)
      fail(item.name + ' is already unavailable for sale.');
    const impact = await bundleImpact(db, scope, item._id);
    const location = await db
      .collection('branches')
      .findOne(
        { _id: scope.branch_id, license: scope.license },
        { projection: { branch_name: 1 } }
      );
    if (!location?.branch_name) fail('The current outlet is unavailable.');
    const archive = {
      outlet: location.branch_name,
      name: item.name,
      sku: item.itemid ?? null,
      revision: item.availability_revision || '',
      ...impact,
    };
    return { item, archive };
  }
  if (op.kind === 'bundle' && op.discountPercent != null) {
    if (!(op.discountPercent > 0 && op.discountPercent < 100))
      fail('Choose a bundle discount above 0 and below 100 percent.', 400);
    await authorize(req, 'discount');
  }
  if (op.kind === 'bundle')
    return { components: await require('./product-bundles').review(req, op.name, op.contents) };
  if (op.kind === 'branch_share') {
    const sharing = require('./catalogue-sharing');
    const context = await sharing.context(req);
    const term = op.destination.toLowerCase();
    const matches = context.branches.filter(
      (b) =>
        b.id !== context.branchId && [b.name, b.code].some((value) => value.toLowerCase() === term)
    );
    if (matches.length !== 1)
      fail('Choose one accessible destination outlet by its exact name or branch code.');
    const products = await db
      .collection('items')
      .find({
        ...outlet(req),
        ...activeCatalog(),
        is_deleted: { $ne: true },
        [op.field]: op.name,
      })
      .collation({ locale: 'en', strength: 2 })
      .limit(2)
      .toArray();
    if (products.length !== 1) fail('Choose one active product in this outlet by its exact SKU.');
    const target = await sharing.destinationItem(
      db.collection('items'),
      context.licenseId,
      matches[0].id,
      products[0]
    );
    return {
      target,
      destinationVersion: sharing.destinationVersion(target),
      item: products[0],
      destination: matches[0],
      fingerprint: sharing.fingerprint(products[0]),
    };
  }
  const scope = outlet(req);
  const branch = await db.collection('branches').findOne(
    { _id: scope.branch_id, license: scope.license },
    {
      projection: {
        currency: 1,
        currencyDigits: 1,
        currency_digits: 1,
        branch_name: 1,
        default_tax: 1,
        tax_type: 1,
      },
    }
  );
  if (!branch) fail('The current outlet is unavailable.');
  if (op.kind === 'category') {
    if (
      !op.name ||
      op.name.length < 2 ||
      op.name.length > 100 ||
      !require('../helpers/categories.helper').isValidCategoryName(op.name)
    )
      fail(
        'Use a category name of 2 to 100 characters with letters, numbers, spaces, hyphens, underscores, parentheses or &.'
      );
    if (
      /\b(?:all branches|all outlets|with discount|with tax|and (?:add|create|move|assign|set|apply))\b/i.test(
        op.name
      )
    )
      fail('Create one category in the current outlet first. Review other changes separately.');
    const context = await require('./category-sharing').context(req, true);
    if (!context.branches.some((b) => b.id === context.branchId))
      fail('Select an accessible outlet.', 403);
    const existing = await db.collection('categories').findOne(
      { ...scope, name: op.name },
      {
        collation: { locale: 'en', strength: 2 },
        projection: { name: 1, is_deleted: 1, is_active: 1, del_status: 1 },
      }
    );
    if (
      existing &&
      (existing.is_deleted || existing.is_active === false || Number(existing.del_status) === 1)
    )
      fail('This category is inactive. Review it in Categories before creating another.');
    return { branch: branch.branch_name, existing };
  }
  if (op.kind === 'customer') return { branch: branch.branch_name };
  if (op.kind === 'tax') {
    const existing = await db
      .collection('grouptax')
      .findOne(
        { ...scope, name: op.name },
        { projection: { rate: 1 }, collation: { locale: 'en', strength: 2 } }
      );
    if (existing) {
      right(req, 'setting', 'read');
      fail(
        op.name +
          ' already exists at ' +
          branch.branch_name +
          ' at ' +
          existing.rate +
          '%. Open Tax settings to review it.'
      );
    }
    return { branch: branch.branch_name };
  }
  const currency =
    currencyCode(branch.currency) || aliases.get(String(branch.currency).toUpperCase());
  if (allowChoice && op.adjustment && !op.currency) op.currency = currency;
  const requested = op.currency || 'INR'; // Existing reviews were denominated in rupees.
  if (!knownCurrencies.has(currency)) fail('Set the outlet currency before entering a price.');
  if (requested !== currency) {
    const symbol = new Intl.NumberFormat('en', {
      style: 'currency',
      currency,
      currencyDisplay: 'narrowSymbol',
    })
      .formatToParts(0)
      .find((part) => part.type === 'currency')?.value;
    if (requested !== '$' || symbol !== '$')
      fail('This outlet uses ' + currency + '. Request a new price in ' + currency + '.');
  }
  // Validate against the current outlet again when a review is confirmed.
  // Do not silently round a catalog price or purchase cost.
  const { currencyDigits: digits } = require('../utils/currency').policy({
    ...branch,
    currencyCode: currency,
  });
  for (const value of [op.amount, op.purchaseCost]) {
    if (value !== undefined && (!Number.isFinite(value) || Number(value.toFixed(digits)) !== value))
      fail(
        'Use ' +
          currency +
          ' amounts with ' +
          (digits ? 'at most ' + digits + ' decimal places.' : 'no decimal places.')
      );
  }
  const selector = op.sku ? { itemid: op.sku } : { name: op.name };
  const cursor = db.collection('items').find(
    {
      ...scope,
      ...(op.kind !== 'create' ? activeCatalog() : {}),
      ...selector,
      is_deleted: { $ne: true },
    },
    {
      projection: {
        name: 1,
        itemid: 1,
        selling_price: 1,
        company_price: 1,
        mrp_price: 1,
        unit: 1,
        unit_id: 1,
        branch_access: 1,
        cost_price: 1,
        purchase_price: 1,
        ...(op.adjustment ? { open_price: 1, selling_price_hold_until: 1 } : {}),
        ...(op.plusTax ? Object.fromEntries(priceTaxFields.map((key) => [key, 1])) : {}),
      },
    }
  );
  const matches = await cursor
    .collation(op.sku ? { locale: 'simple' } : { locale: 'en', strength: 2 })
    .limit(2)
    .toArray();
  if (op.kind === 'create' && matches.length > 1)
    fail('Multiple items match. Open Items and choose the correct SKU.');
  if (op.kind === 'price' || op.kind === 'cost') {
    if (matches.length !== 1) {
      // Never expand an unmatched single-item change to the whole category.
      // Offer a separate category review only for an exact, unique outlet match.
      if (
        !matches.length &&
        allowChoice &&
        op.kind === 'price' &&
        !op.sku &&
        op.adjustment?.basis > 0 &&
        op.adjustment.basis <= 10000 &&
        /^[\p{L}\p{M}\p{N}_&() -]{1,100}$/u.test(op.name)
      ) {
        const groups = await db
          .collection('categories')
          .find(
            {
              ...outlet(req),
              ...activeCatalog(),
              ...(await require('./demo-data').filter(req.tenantContext)),
              name: op.name,
            },
            { projection: { name: 1 } }
          )
          .collation({ locale: 'en', strength: 2 })
          .limit(2)
          .toArray();
        if (groups.length === 1) return { categoryOption: groups[0].name };
      }
      if (op.adjustment)
        fail('Choose one active product by its exact name or SKU before adjusting the price.');
      if (op.sku)
        fail(
          matches.length
            ? 'Multiple active items share that SKU. Review the catalog before changing the price.'
            : 'No active item with that exact SKU exists in this outlet.'
        );
      fail(
        matches.length
          ? 'Multiple items match. Use “Edit ' +
              (op.kind === 'cost' ? 'purchase cost for ' : '') +
              'SKU <item code> to ' +
              currency +
              ' ' +
              op.amount +
              '”.'
          : 'No item with that exact name exists in this outlet.'
      );
    }
    if (op.selectedItemId && op.selectedItemId !== String(matches[0]._id))
      fail('The selected product changed. Ask for a new price review.', 409);
    if (op.adjustment) {
      const next = adjustedPrice(matches[0], op, digits, scope.branch_id);
      if (allowChoice) op.amount = next;
      else if (op.amount !== next) fail('The price changed. Request a fresh review.');
    }
    if (op.plusTax) await checkPriceTax(db, req, op, matches[0], allowChoice);
    if (op.kind === 'cost') {
      const product = matches[0];
      if (
        (product.branch_access || []).some((b) => String(b.branch_id) !== String(scope.branch_id))
      )
        fail('Review shared product costs in Items before changing them.');
      if (product.company_price == null || !String(product.company_price).trim()) {
        if (product.cost_price != null || product.purchase_price != null)
          fail('Review the legacy cost in Items before changing this product.');
      }
      if (Number(product.selling_price) < op.amount)
        fail('Purchase cost exceeds the selling price. Review both prices in Items.');
    }
    const violation = priceViolation(new ItemRepository(), matches[0], priceField(op), op.amount);
    if (violation) fail('The selling price ' + priceRuleMessage(req, violation, currency));
  }
  const item = matches[0];
  if (op.kind === 'create' && item) {
    item.active = Boolean(
      await db
        .collection('items')
        .findOne(
          { ...scope, _id: item._id, is_deleted: { $ne: true }, ...activeCatalog() },
          { projection: { _id: 1 } }
        )
    );
  }
  return {
    branch: branch.branch_name,
    currency,
    item,
    defaultTax: branch.default_tax,
    exclusiveDefault: branch.tax_type === 'exclusive',
  };
}

function existingItem(req, item, branch, currency, op, conversation_id) {
  right(req, 'item', 'read');
  const price = item.selling_price;
  const answer =
    item.name +
    ' already exists in ' +
    branch +
    '.' +
    (price == null ? '' : ' Its selling price is ' + currency + ' ' + price + '.') +
    (item.active === false
      ? ' This item is outside the active catalog. Open Items and check its status.'
      : op.sellingUnit && (item.unit !== op.unitValue || String(item.unit_id) !== op.unitId)
        ? ' This item has a different selling unit. Check it in Items before changing the price.'
        : price == null || Number(price) !== op.amount
          ? ' To change it, ask “Edit ' + item.name + ' to ' + currency + ' ' + op.amount + '”.'
          : '');
  return {
    intent: 'catalog_existing',
    ...(item.active === true ? { catalog_kind: 'create' } : {}),
    catalogItemName: item.name,
    catalog_branch: String(req.tenantContext.branchId),
    answer,
    conversation_id,
    itemId: String(item._id),
  };
}

// Read the configured default by ID. A matching percentage or the
// first configured rate is not evidence that a default was selected.
async function defaultTaxRead(req, question, prefs) {
  if (!req.assistAccess.cloud || req.body.cart_review || req.body.checkout_draft) return;
  const text = require('./ai-assist-request-prefix').conversationalBody(question);
  const direct =
    /^(?:what(?:'s| is)|show(?: me)?|check) (?:(?:the|our|my) )?(?:(?:outlet|branch|shop) )?default (?:tax|gst|vat)(?: rate)?$/.test(
      text
    );
  const compare =
    /^(?:is that what you (?:used|applied)|does (?:it|that item) use (?:the )?default tax)$/.test(
      text
    );
  if (!direct && !compare) return;
  const last =
    req.body.conversation_id &&
    (await platform.previousAnswer(req, req.body.conversation_id, { requireLastMessage: true }));
  const scope = outlet(req);
  const branch = String(scope.branch_id);
  const previousDefault = last?.catalog_branch === branch && last.defaultTaxRead;
  const id =
    compare && previousDefault
      ? last.defaultItem
      : require('./ai-assist-product-context').productForRead(req, last);
  if (compare && !previousDefault && (!id || !text.startsWith('does '))) return;
  if (!platform.capabilityAllowed(prefs, 'insights', req.user))
    fail('AI Assist insights are disabled for your role.', 403);
  right(req, 'setting', 'read');
  const db = await Base.getDb();
  const rates = await require('./ai-assist-item-tax').configuredRates(
    db,
    req,
    { useDefaultTax: true },
    itemTax
  );
  const rate = rates.length === 1 && usableItemTax(rates[0]) ? rates[0] : null;
  let answer = rate
    ? 'Branch default tax: ' + rate.name + ' (' + Number(rate.rate) + '%).'
    : 'No usable default tax is configured for this branch.';
  if (compare && rate) {
    right(req, 'item', 'read');
    const item =
      typeof id === 'string' &&
      /^[a-f0-9]{24}$/i.test(id) &&
      (await db.collection('items').findOne(
        {
          ...scope,
          ...activeCatalog(),
          ...(await require('./demo-data').filter(req.tenantContext)),
          _id: new ObjectId(id),
          is_deleted: { $ne: true },
        },
        { projection: { name: 1, tax: 1, tax_id: 1 } }
      ));
    if (!item || !Number.isFinite(item.tax))
      answer += '\nWhich item should I check? Give its name or SKU.';
    else
      answer +=
        '\n' +
        item.name +
        (String(item.tax_id) === String(rate._id) && item.tax === Number(rate.rate)
          ? ' uses this tax.'
          : ' uses a different tax (' + item.tax + '%).');
  }
  const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
    question,
  });
  const data = {
    intent: 'catalog_existing',
    catalog_kind: 'tax',
    catalog_branch: branch,
    answer,
    conversation_id,
  };
  await platform.saveMessage(req, conversation_id, 'assistant', {
    ...data,
    defaultTaxRead: true,
    defaultItem: id,
    compareItemTax: compare,
  });
  return data;
}

function taxLabel(op) {
  return op.useDefaultTax
    ? 'Default tax (' + op.taxRate + '%)'
    : op.taxName + ' (' + op.taxRate + '%)';
}

function usableItemTax(tax) {
  return (
    tax &&
    typeof tax.name === 'string' &&
    tax.name.trim() &&
    ['number', 'string'].includes(typeof tax.rate) &&
    String(tax.rate).trim() &&
    Number.isFinite(Number(tax.rate)) &&
    Number(tax.rate) >= 0 &&
    Number(tax.rate) <= 100
  );
}

async function itemTax(db, req, choice, defaultId) {
  const filter = {
    ...outlet(req),
    is_deleted: { $ne: true },
    del_status: { $nin: [1, '1', true] },
  };
  if (choice) {
    const value = String(choice).trim().replace(/\s*%$/, '');
    if (/^\d+(?:\.\d+)?$/.test(value)) filter.rate = { $in: [Number(value), value] };
    else filter.name = value;
  } else if (defaultId) {
    if (!ObjectId.isValid(String(defaultId))) return [];
    filter._id = new ObjectId(String(defaultId));
  }
  const cursor = db
    .collection('grouptax')
    .find(filter, { projection: { name: 1, rate: 1, tax_fields: 1 } })
    .collation({ locale: 'en', strength: 2 })
    .sort({ name: 1 });
  if (choice || defaultId) return cursor.limit(2).toArray();
  // Invalid legacy rows must not hide a valid option later in the list.
  const options = [];
  for await (const rate of cursor) {
    if (usableItemTax(rate)) options.push(rate);
    if (options.length === 6) break;
  }
  return options;
}
// These values come from the same resolved operation as the saved proposal.
// The text answer remains available to older clients and conversation history.
function availabilityDetails(kind, itemId, archive) {
  return {
    version: 1,
    itemId: String(itemId),
    name: archive.name,
    sku: archive.sku,
    outlet: archive.outlet,
    bundles: archive.bundles,
    from: kind === 'archive',
    to: kind === 'restore',
  };
}

function reviewDetails(op, branch, item, currency) {
  const common = { version: 1, outlet: branch, name: op.name };
  switch (op.kind) {
    case 'customer':
      return { ...common, phone: op.phone };
    case 'category':
      return { ...common, discount: 0 };
    case 'price':
      return {
        ...common,
        name: item.name,
        ...(op.sku ? { sku: String(item.itemid) } : {}),
        currency,
        previous: item.selling_price ?? null,
        ...(op.plusTax ? { additionalTax: item.tax + '%' } : {}),
        amount: op.amount,
      };
    case 'create':
      return {
        ...common,
        currency,
        amount: op.amount,
        ...(op.sellingUnit
          ? { name: op.name + ' · per ' + op.sellingUnit, sellingUnit: op.sellingUnit }
          : {}),
        stock: 0,
        ...(op.purchaseCost !== undefined ? { purchaseCost: op.purchaseCost } : {}),
        ...(op.exclusive
          ? { additionalTax: taxLabel(op) }
          : op.inclusive
            ? { includedTax: taxLabel(op) }
            : {}),
      };
    default:
      return null;
  }
}

async function clarifyAvailability(req, question, op, matches) {
  const restore = op.kind === 'restore';

  const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
    question,
  });
  const action = restore ? 'Restore' : 'Archive';
  const choices =
    op.retryChoices ||
    matches
      .slice(0, 3)
      .filter(
        ({ itemid }) =>
          typeof itemid === 'string' &&
          /^[a-z0-9_-]{1,64}$/i.test(itemid) &&
          matches.filter((m) => String(m.itemid).toLowerCase() === itemid.toLowerCase()).length ===
            1
      )
      .map((m) => ({ sku: m.itemid, id: String(m._id) }));
  const suggestions = choices.map((choice) => action + ' SKU ' + choice.sku);
  const data = {
    intent: 'availability_target',
    conversation_id,
    catalog_kind: op.kind,
    catalog_branch: String(req.tenantContext.branchId),
    suggestions,
    answer:
      (op.retryChoices
        ? 'That position is not on the list. '
        : matches.length
          ? 'Several products share that name. '
          : restore
            ? 'Which product should go back on sale? '
            : 'Which product should come off sale? Stock levels alone don’t identify discontinued items. ') +
      'Send one SKU at a time, starting with “SKU”. You’ll review the product and any affected bundles before approving.',
  };
  if (conversation_id && choices.length)
    data.answer +=
      ' Choices in order: ' +
      choices.map((c) => c.sku).join(', ') +
      '. You can also reply with a position, such as “the first one”.';
  await platform.saveMessage(req, conversation_id, 'assistant', {
    ...data,
    availabilityChoices: choices,
  });
  return data;
}

async function resumeAvailability(req, question) {
  if (!req.body.conversation_id) return;
  const sku = /^(?:(use|archive|restore)\s+)?sku\s+([a-z0-9_-]{1,64})[.!]?$/i.exec(question);
  const position =
    /^(?:use\s+)?(?:the\s+)?(first|second|third|1st|2nd|3rd)\s+(?:one|item|product)[.!]?$/i.exec(
      question
    );
  const number = /^(?:number\s+|#)?([1-9]\d?)[.!]?$/i.exec(question);
  if (!sku && !position && !number) return;
  const last = await platform.previousAnswer(req, req.body.conversation_id, {
    requireLastMessage: true,
  });
  if (
    last?.intent !== 'availability_target' ||
    last.catalog_branch !== String(req.tenantContext.branchId) ||
    !['archive', 'restore'].includes(last.catalog_kind)
  )
    return;
  const choices = last.availabilityChoices || [];
  const action = sku?.[1]?.toLowerCase();
  const explicit = action === 'archive' || action === 'restore';
  if (explicit && action !== last.catalog_kind) return;
  const positions = { first: 0, second: 1, third: 2, '1st': 0, '2nd': 1, '3rd': 2 };
  const byPosition = position || number;
  if (byPosition && !choices.length) return;
  const choice = byPosition
    ? choices[position ? positions[position[1].toLowerCase()] : Number(number[1]) - 1]
    : choices.find((c) => c.sku.toLowerCase() === sku[2].toLowerCase());
  if (byPosition && !choice)
    return { kind: last.catalog_kind, needsTarget: true, retryChoices: choices };
  if (explicit && !choice) return;
  return {
    kind: last.catalog_kind,
    field: 'itemid',
    name: choice?.sku || sku[2],
    ...(choice ? { selectedItemId: choice.id } : {}),
  };
}

// Parse the field separately so "the price of ..." and pronouns cannot become
// literal product names. Leave a currency-free amount for outlet resolution.
// Only singular price instructions target a product. Plural prices and
// explicit categories stay with the batch reviewer.
function singlePriceChange(text) {
  const costRequest =
    /^(raise|increase|lower|decrease|reduce|cut) (?:the )?(?:(?:purchase cost|buying rate|purchase price|cost) (?:for|of|on) (.+?)|(.+?) (?:purchase cost|buying rate|purchase price|cost)) by (.+)$/i.exec(
      text
    );
  const request =
    costRequest ||
    /^(raise|increase|lower|decrease|reduce|cut) (?:the )?(?:(?:selling )?price (?:for|of|on) (.+?)|(.+?) (?:selling )?price) by (.+)$/i.exec(
      text
    );
  if (!request) return;
  const name = request[2] || request[3];
  if (
    name.length > 200 ||
    /\b(?:all|every|category|categories|items|products|cost|purchase|buying|supplier|mrp|except|excluding|unless|branches|outlets|discount|wholesale|and|or|it|its|this|that)\b/i.test(
      name
    )
  )
    return;
  const sku = /^sku ([\w-]{1,64})$/i.exec(name)?.[1];
  const op = priceDelta(request[1], request[4], name, sku);
  if (op && costRequest) op.kind = 'cost';
  return op;
}

function priceDelta(verb, amount, name, sku) {
  const percent = /^(\d{1,3})(?:\.(\d{1,2}))?\s*(?:%|percent)$/i.exec(amount);
  const increase = /^(?:raise|increase)$/i.test(verb);
  if (percent)
    return {
      kind: 'price',
      name,
      sku,
      adjustment: {
        increase,
        basis: Number(percent[1]) * 100 + Number((percent[2] || '').padEnd(2, '0')),
      },
    };
  const value = amount.replace(/^(\d+(?:\.\d+)?)\s*(?:rs\.?|inr|rupees?)$/i, 'INR $1');
  const money = pricedItem('price', sku, value, name || 'price');
  if (!money && !/^\d{1,8}(?:\.\d{1,4})?$/.test(value)) return;
  return {
    kind: 'price',
    name,
    sku,
    currency: money?.currency,
    adjustment: { increase, delta: money?.amount ?? Number(value) },
  };
}

function adjustedPrice(item, op, digits, branchId) {
  const change = op.adjustment;
  if (
    (item.branch_access || []).some((b) => String(b.branch_id) !== String(branchId)) ||
    [true, 1, '1', 'true'].includes(item.open_price)
  )
    fail('Review shared or open prices in Items.');
  const minor = (value) => {
    const text = String(value);
    const [whole, fraction = ''] = text.split('.');
    if (!/^\d{1,8}(?:\.\d{1,4})?$/.test(text) || fraction.length > digits)
      fail('Check the price and outlet currency precision.');
    return BigInt(whole + fraction.padEnd(digits, '0'));
  };
  const before = minor(item[priceField(op)]);
  const direction = change.increase ? 1n : -1n;
  if (
    change.basis !== undefined &&
    (!Number.isInteger(change.basis) || change.basis <= 0 || change.basis >= 10000)
  )
    fail('Enter a percentage above zero and below 100.');
  const next =
    change.basis === undefined
      ? before + direction * minor(change.delta)
      : (before * (10000n + direction * BigInt(change.basis)) + 5000n) / 10000n;
  const price = Number(next) / 10 ** digits;
  if (next === before || next <= 0n || price >= 100000000)
    fail('Choose a change that results in a different positive price within the supported range.');
  if (op.kind === 'price' && require('../utils/selling-price-hold').active(item, price))
    fail('This item has a price hold. Review it in Edit prices.');
  return price;
}

function namedPriceRequest(text) {
  text = text.replace(/^make /i, 'set ');
  const request =
    /^(?:edit|update|change|set|modify|revise)\s+(.+?)\s+(?:(?:to|at)\s+)?((?:[a-z]{3}|rs\.?|[₹$€£])?\s*\d{1,8}(?:\.\d{1,4})?(?:\s*(?:rs\.?|inr|rupees?))?)$/i.exec(
      text
    );
  if (!request) return;
  const prefix =
    /^(?:the )?((?:selling |retail |sale |purchase |buying |cost )?price|(?:purchase |unit )?cost|(?:buying|purchase|selling|retail) rate) (?:of|for|on) (.+)$/i.exec(
      request[1]
    );
  const suffix =
    /^(.+?) ((?:selling |retail |sale |purchase |buying |cost )?price|(?:purchase |unit )?cost|(?:buying|purchase|selling|retail) rate)$/i.exec(
      request[1]
    );
  if (!prefix && !suffix) return;
  // Without a delimiter, a trailing number can be part of the product name.
  if (prefix && /^\d+(?:\.\d+)?$/.test(request[2]) && !/\s(?:to|at)\s+\d+(?:\.\d+)?$/i.test(text))
    return;
  const field = prefix ? prefix[1] : suffix[2];
  const target = (prefix ? prefix[2] : suffix[1]).trim();
  if (target.length > 200 || /[<>\r\n]/.test(target)) return;
  const kind = /cost|purchase|buying/i.test(field) ? 'cost' : 'price';
  const value = request[2].trim().replace(/^(\d+(?:\.\d+)?)\s*(rs\.?|inr|rupees?)$/i, 'INR $1');
  const sku = /^sku ([\w-]{1,64})$/i.exec(target)?.[1];
  if (/^(?:it|its|this|that|(?:this|that|the) (?:item|product))$/i.test(target))
    return { kind, priceIntake: true, previousItem: true, value };
  if (/^\d/.test(value))
    return { kind, priceIntake: true, sku, target: sku ? undefined : target, value };
  return pricedItem(kind, sku, value, target);
}

// Use the catalog's amount and currency parser for both fields. The requested
// field remains fixed even if the next message contains only a number.
function pricedItem(kind, sku, value, name) {
  const match = /^([a-z]{3}|rs\.?|[₹$€£])\s*(\d{1,8}(?:\.\d{1,4})?)$/i.exec(value);
  if (!match || (!sku && !name) || (sku && !/^[\w-]{1,64}$/.test(sku))) return null;
  const token = match[1].toUpperCase();
  const currency = aliases.get(token) || token;
  if (currency !== '$' && !knownCurrencies.has(currency)) return null;
  return {
    kind,
    ...(sku ? { sku, name: 'SKU ' + sku } : { name }),
    currency,
    amount: Number(match[2]),
  };
}

// Spoken amounts are review requests only in the context of one current product.
// Keep historical purchases, conditional questions and checkout drafts out of edits.
function spokenPrice(question) {
  const text = question
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/^(?:actually|no),? /i, '');
  const request =
    /^(?:(?:can|could|would) you )?(?:please )?(make (?:it|that)|(?:change|set|update) (?:it|that) to|(?:it|that) should be|(?:my|our|its|the) (?:selling price|retail price|sale price|buying price|purchase price|purchase cost|cost) is|(?:i|we) (?:buy|sell) (?:it|this|that) for|it costs (?:me|us)) (.+?)(?: instead)?[.!?]*$/i.exec(
      text
    );
  if (!request || (question.includes('?') && !/^(?:can|could|would) you /i.test(text))) return;
  const cost = /\b(?:buy|buying|purchase|costs?)\b/i.test(request[1]);
  const plus = /^(.+?)(?:\s*\+\s*| plus )(?:(\d+(?:\.\d+)?)% )?(?:tax|gst)$/i.exec(request[2]);
  if (cost && plus) return;
  const value = plus ? plus[1] : request[2];
  if (
    !/^(?:[a-z]{3}|rs\.?|[₹$€£])?\s*\d{1,8}(?:\.\d{1,4})?(?:\s*(?:rs\.?|inr|rupees?))?$/i.test(
      value
    )
  )
    return;
  const op = namedPriceRequest('change its ' + (cost ? 'cost' : 'price') + ' to ' + value);
  if (!op) return;
  if (plus) op.plusTax = { rate: plus[2] === undefined ? null : Number(plus[2]) };
  return { op, taxChoice: plus && /^make /i.test(request[1]) };
}

async function relativePrice(req, question) {
  if (!req.body.conversation_id || req.body.checkout_draft || req.body.cart_review) return;
  const correction = /^(?:actually|no),? (?:make (?:it|that) )?(.{1,32}?)(?: instead)?[.!]?$/i.exec(
    question
  );
  const adjust =
    /^(raise|increase|lower|decrease|reduce|cut) (?:it|that|its price) by (.{1,32}?)(?: instead)?[.!]?$/i.exec(
      question
    );
  const match =
    /^(?:please )?(?:make (?:it|that)|(?:change|set|update) (?:it|that|(?:the )?(?:selling |retail |sale )?price) to) (.{1,32}?)(?: instead)?[.!]?$/i.exec(
      question
    );
  const spoken = spokenPrice(question);
  if (!correction && !adjust && !match && !spoken) return;
  const last = await platform.previousAnswer(req, req.body.conversation_id, {
    requireLastMessage: true,
  });
  if (!last || last.checkout_draft_active) return;
  if (spoken && req.assistAccess.cloud) {
    const id = require('./ai-assist-product-context').productForRead(req, last);
    if (id && !spoken.taxChoice) return spoken.op;
    // "Make it 40 plus tax" can also ask to switch from inclusive to exclusive.
    // Preserve that workflow unless the item already uses exclusive tax.
    if (id && ObjectId.isValid(id) && hasRight(req, 'item', 'read')) {
      const db = await Base.getDb();
      const current = await db
        .collection('items')
        .findOne(
          { ...outlet(req), ...activeCatalog(), _id: new ObjectId(id) },
          { projection: { tax_type: 1 } }
        );
      if (current?.tax_type === 'exclusive') return spoken.op;
    }
  }
  const branch = String(req.tenantContext.branchId);
  const manual = !req.assistAccess.cloud && last.intent === 'help';
  if (
    manual &&
    req.assistAccess.state === 'community' &&
    spoken &&
    last.manualPriceGuide &&
    last.manualPriceBranch === branch
  )
    return spoken.op;
  const review =
    req.assistAccess.cloud && last.intent === 'catalog_review' && last.catalog_branch === branch;
  const cost =
    (manual && last.manualPurchaseCost === branch) || (review && last.catalog_kind === 'cost');
  const price =
    (manual && last.manualSellingPrice === branch) || (review && last.catalog_kind === 'price');
  if (adjust) {
    if ((!cost && !price) || (cost && /its price/i.test(question))) return;
    const change = priceDelta(adjust[1], adjust[2]);
    if (change)
      return {
        kind: cost ? 'cost' : 'price',
        previousItem: true,
        adjustment: change.adjustment,
        currency: change.currency,
      };
    return;
  }
  if (cost) {
    if (match && !/^(?:please )?(?:make|change|set|update) (?:it|that)\b/i.test(question)) return;
    return namedPriceRequest('change its cost to ' + (correction || match)[1]);
  }
  if (correction)
    return price ? namedPriceRequest('change its price to ' + correction[1]) : undefined;
  if (
    !price &&
    !(
      req.assistAccess.cloud &&
      (last.catalogTargetId ||
        last.intent === 'price_estimate' ||
        (['catalog_saved', 'catalog_existing', 'catalog_review'].includes(last.intent) &&
          ['create', 'price'].includes(last.catalog_kind) &&
          last.catalog_branch === branch))
    )
  )
    return;
  const plus =
    !/^(?:please )?make /i.test(question) &&
    /^(.+?) plus (?:(\d+(?:\.\d+)?)% )?(?:tax|gst)$/i.exec(match[1]);
  const op = namedPriceRequest('change its price to ' + (plus ? plus[1] : match[1]));
  if (op && plus) op.plusTax = { rate: plus[2] === undefined ? null : Number(plus[2]) };
  return op;
}

async function resumePrice(req, question) {
  if (!req.body.conversation_id) return;
  const product = /^sku\s+([\w-]{1,64})(?:\s+(?:to\s+|at\s+)?(.+))?$/i.exec(question);
  const amount = /^(?:to\s+)?((?:(?:[a-z]{3}|rs\.?|[₹$€£])\s*)?\d{1,8}(?:\.\d{1,4})?)[.!]?$/i;
  const nameReply = !product && !amount.test(question);
  if (
    nameReply &&
    (!/^[\p{L}\p{N}][\p{L}\p{M}\p{N} .&'()+/-]{0,199}$/u.test(question) ||
      /^(cancel|stop|undo|yes|no|help|confirm|skip|never mind)$/i.test(question))
  )
    return;
  const last = await platform.previousAnswer(req, req.body.conversation_id, {
    requireLastMessage: true,
  });
  if (
    last?.intent !== 'catalog_price_input' ||
    last.catalog_branch !== String(req.tenantContext.branchId) ||
    !['price', 'cost'].includes(last.catalog_kind)
  )
    return;
  let target = last.target;
  let selectedItemId = last.selectedItemId;
  if (nameReply) {
    if (last.sku || target) return;
    await authorize(req, last.catalog_kind);
    const db = await Base.getDb();
    const matches = await db
      .collection('items')
      .find(
        {
          ...outlet(req),
          ...activeCatalog(),
          ...(await require('./demo-data').filter(req.tenantContext)),
          name: question,
          is_deleted: { $ne: true },
        },
        { projection: { name: 1 } }
      )
      .collation({ locale: 'en', strength: 2 })
      .limit(2)
      .toArray();
    if (!matches.length) return;
    if (matches.length === 1) {
      target = matches[0].name;
      selectedItemId = String(matches[0]._id);
    }
  }
  const value = nameReply
    ? last.value
    : product
      ? product[2]
        ? amount.exec(product[2])?.[1]
        : last.value
      : amount.exec(question)[1];
  if (product?.[2] && !value) return;
  return {
    kind: last.catalog_kind,
    priceIntake: true,
    sku: product?.[1] || last.sku,
    target: product ? undefined : target,
    selectedItemId: product ? undefined : selectedItemId,
    ambiguousName: nameReply && !target,
    value,
    expectedCurrency: last.currency,
  };
}

async function priceInput(req, db, question, op) {
  const scope = outlet(req);
  const branch = await db
    .collection('branches')
    .findOne({ _id: scope.branch_id, license: scope.license }, { projection: { currency: 1 } });
  const currency =
    currencyCode(branch?.currency) || aliases.get(String(branch?.currency).toUpperCase());
  if (!knownCurrencies.has(currency)) fail('Set the outlet currency before entering a price.');
  if (op.expectedCurrency && op.expectedCurrency !== currency)
    fail('The outlet currency changed. Start the price change again.', 409);
  const field = op.kind === 'cost' ? 'purchase cost' : 'selling price';
  const value = op.value && (/^\d/.test(op.value) ? currency + ' ' + op.value : op.value);
  let selectedItemId = op.selectedItemId;
  if (op.previousItem && req.body.conversation_id) {
    const last = await platform.previousAnswer(req, req.body.conversation_id, {
      requireLastMessage: true,
    });
    const id = await require('./ai-assist-product-context').productForEdit(req, db, last, op.kind);
    if (typeof id === 'string' && /^[a-f0-9]{24}$/i.test(id)) {
      const selected = await db.collection('items').findOne(
        {
          ...scope,
          ...activeCatalog(),
          ...(await require('./demo-data').filter(req.tenantContext)),
          _id: new ObjectId(id),
        },
        { projection: { itemid: 1 } }
      );
      if (selected && /^[\w-]{1,64}$/.test(String(selected.itemid ?? ''))) {
        op = { ...op, sku: String(selected.itemid) };
        selectedItemId = String(selected._id);
      }
    }
  }
  if (op.plusTax && !selectedItemId) fail('Select an item before changing its price plus tax.');
  if ((op.sku || op.target) && value) {
    const edit = pricedItem(op.kind, op.sku, value, op.target);
    if (edit && selectedItemId) edit.selectedItemId = selectedItemId;
    if (edit && op.plusTax) edit.plusTax = op.plusTax;
    if (!edit) fail('Check the SKU, amount and currency.');
    return { edit };
  }
  const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
    question,
  });
  const data = {
    intent: 'catalog_price_input',
    catalog_kind: op.kind,
    catalog_branch: String(scope.branch_id),
    currency,
    conversation_id,
    sku: op.sku,
    value,
    target: op.target,
    selectedItemId,
    answer: op.target
      ? 'What should the new ' + field + ' be for ' + op.target + ' in ' + currency + '?'
      : op.sku
        ? 'What should the new ' + field + ' be for SKU ' + op.sku + ' in ' + currency + '?'
        : op.ambiguousName
          ? 'Several products match. Enter SKU followed by the item code.'
          : 'Which product needs a new ' +
            field +
            '? Enter the product name or SKU code' +
            (value ? ' to review ' + value : ' and the amount in ' + currency) +
            '.',
  };
  await platform.saveMessage(req, conversation_id, 'assistant', data);
  const prefs = await platform.getPreferences(req);
  return {
    prompt: {
      ...data,
      search: !op.target && !op.sku && platform.capabilityAllowed(prefs, 'insights', req.user),
    },
  };
}

async function pendingPriceReview(req, db, kind) {
  const conversation_id = req.body.conversation_id;
  if (
    !['price', 'cost'].includes(kind) ||
    typeof conversation_id !== 'string' ||
    !/^[a-f0-9]{24}$/i.test(conversation_id) ||
    req.body.checkout_draft ||
    req.body.cart_review
  )
    return;
  const last = await platform.previousAnswer(req, conversation_id, { requireLastMessage: true });
  if (
    last?.intent !== 'catalog_review' ||
    last.catalog_kind !== kind ||
    !last.proposal ||
    last.checkout_draft_active ||
    last.catalog_branch !== String(req.tenantContext.branchId)
  )
    return;
  return db.collection('assist_proposals').findOne({
    ...reviewFilter(req, last.proposal),
    conversation_id: String(conversation_id),
    state: 'pending',
    'op.kind': kind === 'price' ? 'price' : 'cost',
  });
}

async function propose(req, question, op, replaces) {
  const preferences = await authorize(req, op.kind);
  const db = await Base.getDb();
  if (op.kind === 'create' && op.sellingUnit && !op.setup) {
    const unit = await outletUnit(db, outlet(req), op.sellingUnit);
    if (!unit || (op.unitId && (op.unitId !== String(unit._id) || op.unitValue !== unit.value))) {
      if (replaces) fail('Check the selling unit in Items. The previous review is unchanged.');
      op = {
        kind: 'create',
        setup: true,
        unitPrompt:
          'Nothing was added. Open Inventory → Items and check the selling unit for “' +
          op.sellingUnit +
          '” before setting the price.',
      };
    } else op = { ...op, unitId: String(unit._id), unitValue: unit.value };
  }

  if (op.kind === 'create' && op.purchaseCost !== undefined) {
    await authorize(req, 'cost');
    if (!Number.isFinite(op.purchaseCost) || op.purchaseCost < 0 || op.purchaseCost > op.amount)
      fail('Purchase cost exceeds the selling price. Review both prices in Items.');
  }
  if (op.kind === 'create' && op.useOutletCurrency) {
    const scope = outlet(req);
    const branch = await db
      .collection('branches')
      .findOne({ _id: scope.branch_id, license: scope.license }, { projection: { currency: 1 } });
    const currency =
      currencyCode(branch?.currency) || aliases.get(String(branch?.currency).toUpperCase());
    if (!knownCurrencies.has(currency)) fail('Set the outlet currency before entering a price.');
    op = { ...op, currency };
    delete op.useOutletCurrency;
  }
  if (op.kind === 'item_tax')
    return require('./ai-assist-item-tax').propose(req, db, question, op, {
      scope: outlet(req),
      itemTax,
      usableItemTax,
    });
  if (op.setup && (op.kind === 'bundle' || op.kind === 'branch_share')) {
    const sharing = op.kind === 'branch_share';
    const branches = [];
    if (sharing) {
      const context = await require('./catalogue-sharing').context(req);
      for (const target of context.branches) {
        if (target.id !== context.branchId) branches.push({ name: target.name, code: target.code });
      }
    }
    const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
      question,
    });
    const data = {
      conversation_id,
      intent: 'catalog_setup',
      catalog_branch: String(req.tenantContext.branchId),
      catalog_kind: op.kind,
      answer: !sharing
        ? 'Enter a bundle name and at least two products with quantities. Try “Picnic with 2 teas and 1 cake at 10% off”. You can review it before saving.'
        : branches.length
          ? 'Choose one product and destination at a time. Copying product details does not move stock.'
          : 'You need access to another outlet before you can copy products. Check branch access in Employees.',
    };
    await platform.saveMessage(req, conversation_id, 'assistant', data);
    const prefs = await platform.getPreferences(req);
    return {
      ...data,
      branches,
      search: sharing && platform.capabilityAllowed(prefs, 'insights', req.user),
    };
  }
  if (op.setup && !op.individual) {
    const prompts = {
      create:
        op.unitPrompt ||
        (op.stockQuantity
          ? 'Nothing was added. Give the item name and selling price first.\nRecord the opening quantity separately in Items.'
          : op.nonSellingPrice
            ? 'Nothing was added. Give the item name and selling price first.\nSet the purchase cost separately in Items.'
            : op.missingPrice
              ? 'What is the selling price per item? Include “at” before the price so it is clear which number is the price.'
              : op.conflictingTax
                ? 'Nothing was added. Give one item price and one tax rate, or say “plus tax” to use the outlet default.'
                : 'Nothing was added. I found more than one price. Send one item and its selling price per message.'),
      group_pricing:
        'What ongoing discount should Wholesale customers get? Reply with a percentage, or a different group name and percentage.',
      seasonal_coupon: op.unmatchedTerms
        ? 'No coupon was created. I couldn’t match all the dates or conditions.\nFor a storewide offer, send the code, percentage and dates with the month spelled out or in YYYY-MM-DD format.'
        : 'Choose a coupon code, discount and dates. The offer follows the outlet calendar.',
      quantity_coupon: op.unmatchedTerms
        ? 'I couldn’t match all the offer conditions. No coupon was created.\nCheck the conditions in Marketing → Coupons before saving.'
        : 'Choose the quantity needed for a discount. Leave the SKU blank to include all eligible products.',
      customer_contact:
        'Identify the customer by their current name or phone number. Review one contact change at a time.',
    };
    if (Object.hasOwn(prompts, op.kind)) {
      const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
        question,
      });
      // Advice must not open the percentage coupon editor or prime a creation follow-up.
      if (op.kind === 'quantity_coupon' && op.quantityHelp) {
        const guide = {
          intent: 'guided_help',
          page: 'settings/marketingmodule',
          conversation_id,
          answer: op.quantityHelp,
        };
        await platform.saveMessage(req, conversation_id, 'assistant', guide);
        return guide;
      }
      const data = {
        intent: 'catalog_setup',
        catalog_kind: op.kind,
        catalog_branch: String(req.tenantContext.branchId),
        conversation_id,
        answer: prompts[op.kind],
      };
      if (op.wholesale) data.wholesaleSetup = true;
      if (
        op.costInput &&
        preferences.store_conversations &&
        canReadCost(req) &&
        platform.capabilityAllowed(preferences, 'insights', req.user)
      ) {
        const c = op.costInput;
        const { branch_id, license } = outlet(req);
        const outletRow = await db
          .collection('branches')
          .findOne({ _id: branch_id, license }, { projection: { currency: 1 } });
        const currency =
          currencyCode(outletRow?.currency) ||
          aliases.get(String(outletRow?.currency).toUpperCase());
        if (knownCurrencies.has(currency) && (!c.currency || c.currency === currency)) {
          data.answer =
            'Nothing was added. What is the selling price for ' +
            c.name +
            '?\nReply “selling price” and the amount to review both prices.';
          data.costInput = {
            ...c,
            currency,
            session: access.session(req),
            until: Date.now() + 600000,
          };
        }
      }
      await platform.saveMessage(req, conversation_id, 'assistant', data);
      const { costInput, ...reply } = data;
      return reply;
    }
  }
  const pending =
    ['price', 'cost'].includes(op.kind) && (await pendingPriceReview(req, db, op.kind));
  if (op.previousItem && op.adjustment && !pending)
    fail('The selected product changed. Ask for a new price review.', 409);
  if (pending && op.previousItem) {
    const { sku, name, currency, plusTax } = pending.op;
    const selectedItemId = String(pending.itemId);
    if (op.adjustment)
      op = {
        kind: op.kind,
        sku,
        name,
        selectedItemId,
        adjustment: op.adjustment,
        currency: op.currency || currency,
        ...(plusTax ? { plusTax } : {}),
      };
    else
      op = {
        ...op,
        previousItem: false,
        sku,
        target: sku ? undefined : name,
        selectedItemId,
        expectedCurrency: currency,
        plusTax: op.plusTax || plusTax,
      };
  }
  if (op.priceIntake) {
    const { prompt, edit } = await priceInput(req, db, question, op);
    if (prompt) return prompt;
    op = edit;
  }
  if (op.kind === 'tax' && (op.amount > 100 || String(op.amount).length > 5))
    fail('Enter a valid tax percentage between 0 and 100.');
  if (op.kind === 'variants') {
    const previous =
      req.body.conversation_id && (await platform.previousAnswer(req, req.body.conversation_id));
    if (
      !op.target &&
      previous?.itemId &&
      /^[a-f0-9]{24}$/i.test(previous.itemId) &&
      (!previous.catalog_branch || previous.catalog_branch === String(req.tenantContext.branchId))
    ) {
      const source = await db.collection('items').findOne({
        ...outlet(req),
        ...activeCatalog(),
        ...(await require('./demo-data').filter(req.tenantContext)),
        _id: new ObjectId(previous.itemId),
      });
      if (source) {
        op.target = source.name;
        op.id = previous.itemId;
      }
    }
    if (!op.target || (!op.sizes && !op.colours)) {
      const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
        question,
      });
      const data = {
        intent: 'catalog_review',
        catalog_kind: 'variants',
        conversation_id,
        catalog_branch: String(req.tenantContext.branchId),
        pendingVariants: op,
        answer:
          'Which product and options should I use? Enter sizes, colours or both. I’ll show each combination before creating it.',
      };
      await platform.saveMessage(req, conversation_id, 'assistant', data);
      return data;
    }
  }
  if (op.kind === 'category' && !op.name) {
    const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
      question,
    });
    const data = {
      intent: 'catalog_review',
      catalog_kind: op.kind,
      conversation_id,
      catalog_branch: String(req.tenantContext.branchId),
      pendingCategory: true,
      answer: 'What should the new product category be called?',
    };
    await platform.saveMessage(req, conversation_id, 'assistant', data);
    return data;
  }
  if (Object.hasOwn(batches, op.kind)) {
    const batch = batches[op.kind];
    let revision;
    if (op.kind === 'quantity_coupon' && op.revision) {
      revision = op.revision;
      const prior = await db.collection('assist_proposals').findOne({
        ...reviewFilter(req, revision),
        state: 'pending',
        'op.kind': 'quantity_coupon',
      });
      if (
        !prior ||
        typeof prior.conversation_id !== 'string' ||
        prior.conversation_id !== req.body.conversation_id
      )
        fail('This review is no longer pending. Check the record before trying again.', 409);
      // Preserve the dates actually reviewed, even across local midnight.
      const { start_date: start, end_date: end } = prior.plan.changes[0];
      const next = { ...prior.op, start, end, ...op.edit };
      delete next.weekday;
      if (!op.edit.weekend) delete next.weekend;
      if (!op.edit.product && !op.edit.sku && prior.plan.quantityRule.item)
        next.expectedItem = prior.plan.quantityRule.item;
      else delete next.expectedItem;
      op = next;
    }
    let plan;
    try {
      plan = await batch.review(req, db, op);
    } catch (error) {
      if (couponKinds.includes(op.kind) && error.code === 'PROMOTION_ZONE_REQUIRED')
        return require('./ai-assist-setup-guide').guide(req, question, 'timezone');
      if (op.kind === 'category_prices' && error.code === 'PRICE_CATEGORY_REQUIRED') {
        right(req, 'category', 'read');
        return categoryPrices.clarify(req, db, op, question, error.matches);
      }
      if (op.kind !== 'variants' || error.code !== 'VARIANT_SOURCE_REQUIRED') throw error;
      const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
        question,
      });
      const labels = [...(op.sizes || []), ...(op.colours || [])].join(', ');
      const data = {
        intent: 'catalog_review',
        catalog_kind: 'variants',
        conversation_id,
        catalog_branch: String(req.tenantContext.branchId),
        pendingVariants: op,
        answer: error.message + ' Enter SKU followed by the code to review ' + labels + '.',
      };
      await platform.saveMessage(req, conversation_id, 'assistant', data);
      return data;
    }
    const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
      question,
    });
    if (!plan.changes.length) {
      if (revision && plan.pendingQuantityCoupon)
        plan.pendingQuantityCoupon = { kind: op.kind, revision };
      const data = {
        intent: 'catalog_existing',
        catalog_kind: op.kind,
        catalog_branch: String(req.tenantContext.branchId),
        conversation_id,
        ...batch.preview(op, plan),
      };
      await platform.saveMessage(req, conversation_id, 'assistant', data);
      return data;
    }
    let contactReview;
    if (op.kind === 'customer_contact') {
      const branch = await db
        .collection('branches')
        .findOne(
          { _id: req.tenantContext.branchId, license: req.tenantContext.licenseId },
          { projection: { branch_name: 1 } }
        );
      if (!branch) fail('Choose an available outlet.', 403);
      const [customer] = plan.changes;
      contactReview = {
        version: 1,
        outlet: branch.branch_name || 'Current outlet',
        name: customer.name,
        customerId: customer.id,
        field: op.field,
      };
    }
    const proposals = db.collection('assist_proposals');
    await proposals.createIndex({ expires: 1 }, { expireAfterSeconds: 0 });
    // Only one edit or confirmation can claim the previous review.
    if (revision) {
      const retired = await proposals.updateOne(
        {
          ...reviewFilter(req, revision),
          state: 'pending',
          conversation_id: String(conversation_id),
        },
        { $set: { state: 'cancelled', cancelledAt: new Date() } }
      );
      if (!retired.modifiedCount)
        fail('This review is no longer pending. Check the record before trying again.', 409);
    }
    const { insertedId } = await proposals.insertOne({
      session: access.session(req),
      op,
      plan,
      conversation_id,
      state: 'pending',
      expires: new Date(Date.now() + 600000),
    });
    const data = {
      intent: 'catalog_review',
      catalog_kind: op.kind,
      catalog_branch: String(req.tenantContext.branchId),
      ...(revision ? { supersedes: revision } : {}),
      proposal: String(insertedId),
      conversation_id,
      ...batch.preview(op, plan),
    };
    if (contactReview) data.review_details = contactReview;
    if (
      data.presentation?.rows &&
      ['category_prices', 'margin_prices', 'cost_prices', 'barcodes', 'categorise'].includes(
        op.kind
      )
    )
      data.batch_size = data.presentation.rows.length;
    await platform.saveMessage(req, conversation_id, 'assistant', data);
    return data;
  }
  const result = await lookup(db, req, op, true);
  if (result.categoryOption) {
    return categoryPrices.clarify(
      req,
      db,
      {
        singleMissing: true,
        rate: String(op.adjustment.basis / 100),
        increase: op.adjustment.increase,
      },
      question,
      [result.categoryOption]
    );
  }
  if (op.purchaseCost !== undefined && op.costCurrency && op.costCurrency !== result.currency)
    fail('Use the outlet currency for both prices.');
  if (result.choices) return clarifyAvailability(req, question, op, result.choices);
  const {
    branch,
    item,
    currency,
    destination,
    fingerprint,
    target,
    destinationVersion,
    components,
    archive,
    existing,
  } = result;
  if (pending && item && String(pending.itemId) === String(item._id)) {
    if (
      item[priceField(op)] !== pending.previous ||
      currency !== pending.op.currency ||
      (pending.reviewedName !== undefined && pending.reviewedName !== item.name) ||
      (op.kind === 'cost' &&
        (item.itemid !== pending.reviewedSku || item.selling_price !== pending.reviewedSelling))
    )
      fail('The selected product changed. Ask for a new price review.', 409);
    replaces = String(pending._id);
  }
  // Keep the current review as the last turn when a correction fails validation.
  const saveQuestion = () =>
    platform.saveMessage(req, req.body.conversation_id, 'user', { question });
  const conversation_id =
    replaces && (!item || pending) ? req.body.conversation_id : await saveQuestion();
  if (op.kind === 'category' && existing) {
    const data = {
      intent: 'catalog_existing',
      catalog_kind: op.kind,
      conversation_id,
      catalog_branch: String(req.tenantContext.branchId),
      categoryId: String(existing._id),
      answer: existing.name + ' already exists at ' + branch + '.',
    };
    await platform.saveMessage(req, conversation_id, 'assistant', data);
    return data;
  }
  if (op.kind === 'create' && item) {
    const data = existingItem(req, item, branch, currency, op, conversation_id);
    await platform.saveMessage(req, conversation_id, 'assistant', data);
    return data;
  }
  // Match the new-item form when the request does not specify a tax treatment.
  if (
    op.kind === 'create' &&
    !op.inclusive &&
    !op.exclusive &&
    (op.outletBasis || result.defaultTax)
  ) {
    op = {
      ...op,
      implicitTax: true,
      ...(result.exclusiveDefault ? { exclusive: true } : { inclusive: true }),
    };
  }
  if (op.inclusive || op.exclusive) {
    const rates =
      op.taxChoice || result.defaultTax
        ? await itemTax(db, req, op.taxChoice, result.defaultTax)
        : [];
    if (rates.length !== 1 || !usableItemTax(rates[0])) {
      if (replaces) fail('Choose a configured tax rate. The previous review is unchanged.');
      const available = await itemTax(db, req, null);
      const options = available.map((row) => row.name + ' (' + row.rate + '%)');
      const price =
        op.name +
        ' at ' +
        currency +
        ' ' +
        op.amount +
        priceUnit(op) +
        (op.exclusive ? ' plus tax' : ' including tax');
      const data = {
        intent: 'catalog_review',
        catalog_kind: 'create',
        conversation_id,
        pendingItemTax: op,
        ...(conversation_id && options.length
          ? { suggestions: available.slice(0, 3).map((row) => 'Tax ' + row.name) }
          : {}),
        answer: options.length
          ? 'Create ' +
            price +
            '. ' +
            (op.taxChoice ? 'That rate did not identify a single outlet tax. ' : '') +
            'Which configured tax should I use? ' +
            options.join(', ') +
            '.'
          : 'Create ' +
            price +
            '.\n' +
            (require('./assist-directory').canNavigate(req.user, 'settings/taxmodule')
              ? 'Set a rate in Tax Defaults, then '
              : 'Ask your admin to set a default tax, then ') +
            (conversation_id ? 'reply “Use default tax”.' : 'repeat the item request.'),
      };
      if (!conversation_id && options.length)
        data.answer +=
          ' Repeat the item request with the rate, for example “' +
          (op.exclusive ? 'plus' : 'including') +
          ' 5% tax”.';
      await platform.saveMessage(req, conversation_id, 'assistant', data);
      return data;
    }
    op = {
      ...op,
      useDefaultTax: !op.taxChoice,
      taxId: String(rates[0]._id),
      taxRate: Number(rates[0].rate),
      taxName: rates[0].name,
    };
  }
  if (op.incomplete) {
    const canResume = conversation_id && preferences.store_conversations;
    const data = {
      intent: 'catalog_review',
      catalog_kind: 'customer',
      catalog_branch: String(req.tenantContext.branchId),
      conversation_id,
      ...(canResume
        ? op.name
          ? { pendingCustomerName: op.name }
          : { pendingCustomerDetails: true }
        : {}),
      answer: !canResume
        ? 'Enter the customer’s name and phone together in one request, for example “Add customer Maya Rao, phone 2025550146”.'
        : op.name
          ? 'What phone number should I use for ' + op.name + '?'
          : 'What is the customer’s name? You can include the phone number in the same reply.',
    };
    await platform.saveMessage(req, conversation_id, 'assistant', data);
    return data;
  }
  const proposals = db.collection('assist_proposals');
  await proposals.createIndex({ expires: 1 }, { expireAfterSeconds: 0 });
  if (replaces) {
    await saveQuestion();
    const retired = await discardPending(proposals, {
      ...reviewFilter(req, replaces),
      conversation_id: String(conversation_id),
      'op.kind': op.kind,
      ...(pending ? { itemId: item._id, previous: item[priceField(op)] } : {}),
    });
    if (!retired.modifiedCount)
      fail('This review is no longer pending. Check the item before starting again.', 409);
  }
  const { insertedId } = await proposals.insertOne({
    session: access.session(req),
    op: currency ? { ...op, currency } : op,
    ...(op.kind === 'category' ? { reviewedBranch: branch } : {}),
    itemId: item?._id,
    previous: item?.[priceField(op)],
    ...(op.kind === 'cost'
      ? { reviewedSku: item.itemid, reviewedSelling: item.selling_price }
      : {}),
    ...(components ? { components } : {}),
    ...(archive ? { archive } : {}),
    ...(destination ? { destinationId: destination.id, fingerprint, destinationVersion } : {}),
    ...(op.sku ? { reviewedName: item.name } : {}),
    state: 'pending',
    conversation_id,
    expires: new Date(Date.now() + 600000),
  });
  if (
    !replaces &&
    (!op.exclusive || op.useDefaultTax) &&
    op.purchaseCost === undefined &&
    !op.contactReply &&
    ['create', 'customer'].includes(op.kind) &&
    (await access.get(req)) === 'auto'
  ) {
    const saved = await applyReview(req, String(insertedId), true);
    if (saved)
      return {
        ...saved,
        intent: saved.intent === 'catalog_existing' ? 'catalog_existing' : 'catalog_created',
        conversation_id,
      };
  }
  const summary =
    op.kind === 'restore'
      ? 'Put ' +
        archive.name +
        (archive.sku ? ' (SKU ' + archive.sku + ')' : '') +
        ' back on sale at this outlet? Stock, prices and earlier receipts stay unchanged.'
      : archive
        ? 'Withdraw ' +
          archive.name +
          (archive.sku ? ' (SKU ' + archive.sku + ')' : '') +
          ' from sale at this outlet? Stock and earlier receipts are retained.' +
          (archive.bundles
            ? ' Used in ' +
              archive.bundles +
              ' product bundle(s). Checkout will require a replacement component.'
            : '')
        : components
          ? 'Create bundle ' +
            op.name +
            ' with ' +
            components.map((row) => row.qty + ' x ' + row.name).join(', ') +
            (op.discountPercent
              ? ' at ' + op.discountPercent + '% off? No other discounts apply.'
              : "? Checkout will use each product's current price and stock.")
          : op.kind === 'category'
            ? 'Create the product category “' + op.name + '” with no default discount'
            : op.kind === 'customer'
              ? 'Add customer ' + op.name + ' with phone ' + op.phone
              : op.kind === 'tax'
                ? 'Create ' + op.name + ' tax at ' + op.amount + '%'
                : op.kind === 'create'
                  ? 'Create ' +
                    op.name +
                    ' at ' +
                    currency +
                    ' ' +
                    op.amount +
                    priceUnit(op) +
                    (op.inclusive || op.exclusive
                      ? (op.exclusive ? ' plus ' : ' including ') + taxLabel(op)
                      : '') +
                    (op.purchaseCost !== undefined
                      ? ' with purchase cost ' +
                        currency +
                        ' ' +
                        op.purchaseCost +
                        ' and zero opening stock'
                      : ' with zero opening stock')
                  : (op.kind === 'cost' ? 'Change purchase cost for ' : 'Change ') +
                    item.name +
                    (op.sku ? ' (SKU ' + item.itemid + ')' : '') +
                    ' from ' +
                    currency +
                    ' ' +
                    (item[priceField(op)] ?? 'unset') +
                    ' to ' +
                    currency +
                    ' ' +
                    op.amount +
                    (op.plusTax ? ' plus ' + item.tax + '% tax' : '');
  const data = {
    intent: 'catalog_review',
    catalog_kind: op.kind,
    catalog_branch: String(req.tenantContext.branchId),
    ...(destination ? { destinationId: destination.id } : {}),
    ...(op.kind === 'cost'
      ? {
          presentation: {
            version: 1,
            title: item.name + ' · ' + (item.itemid || branch),
            columns: ['Unit price (' + currency + ')', 'Current', 'Proposed'],
            rows: [
              ['Purchase cost', String(item.company_price ?? 'Unset'), String(op.amount)],
              [
                'Selling price',
                String(item.selling_price ?? 'Unset'),
                String(item.selling_price ?? 'Unset'),
              ],
            ],
            note: 'Changes the catalog cost only. Stock quantities and posted purchases stay unchanged.',
          },
        }
      : {}),
    ...(components
      ? {
          summary: op.discountPercent
            ? 'Create this bundle with ' +
              op.discountPercent +
              '% off current prices? Discounts cannot be combined.'
            : 'Create this bundle? Checkout uses each component at its current price.',
          presentation: bundlePreview(op, components),
        }
      : {}),
    ...(archive
      ? {
          availability_review: availabilityDetails(op.kind, item._id, archive),
          summary:
            op.kind === 'restore'
              ? 'Put this product back on sale? Stock and prices stay unchanged.'
              : 'Withdraw this product from sale? Stock and earlier receipts are retained.',
          presentation: {
            version: 1,
            title: archive.name,
            columns: ['Detail', 'At review'],
            rows: [
              ['SKU', archive.sku || 'Unassigned'],
              ['Used in bundles', archive.bundles],
            ],
            ...(op.kind === 'archive' && archive.bundles
              ? { note: 'Bundles using this component will be unavailable at checkout.' }
              : {}),
          },
        }
      : {}),
    answer: destination
      ? 'Copy ' +
        item.name +
        ' (SKU ' +
        item.itemid +
        ') and its prices to ' +
        destination.name +
        (target
          ? '? Destination selling price: ' +
            (target.selling_price ?? 'unset') +
            ' to ' +
            (item.selling_price ?? 'unset') +
            '. Existing stock stays unchanged.'
          : '? The new product starts with zero stock.')
      : components || archive
        ? summary
        : summary + ' in ' + branch + '?',
    conversation_id,
    proposal: String(insertedId),
    ...(op.purchaseCost !== undefined ? { includesCost: true } : {}),
    ...(replaces ? { supersedes: replaces } : {}),
  };
  await platform.saveMessage(req, conversation_id, 'assistant', data);
  const details = reviewDetails(op, branch, item, currency);
  if (op.kind === 'create' && (replaces || op.purchaseCost !== undefined))
    return { ...data, review_details: details, edit_request: creationRequest(op, currency) };
  return details ? { ...data, review_details: details } : data;
}

async function reviewDiscount(req, rate, conversation_id) {
  await authorize(req, 'discount');
  const db = await Base.getDb();
  const items = await db
    .collection('items')
    .find(require('./reviewed-item-changes').discountEligible(req), { projection: { _id: 1 } })
    .limit(10001)
    .toArray();
  if (items.length > 10000)
    fail('This outlet has more than 10,000 eligible items. Review a smaller group in Items.');
  const data = {
    intent: 'catalog_review',
    catalog_kind: 'discount',
    catalog_branch: String(req.tenantContext.branchId),
    conversation_id,
  };
  if (!items.length)
    return {
      ...data,
      answer: 'There are no active items without an existing discount for the ' + rate + '% offer.',
    };
  const proposals = db.collection('assist_proposals');
  await proposals.createIndex({ expires: 1 }, { expireAfterSeconds: 0 });
  const row = await proposals.insertOne({
    session: access.session(req),
    op: { kind: 'discount', rate },
    ids: items.map((item) => item._id),
    state: 'pending',
    conversation_id,
    expires: new Date(Date.now() + 600000),
  });
  return {
    ...data,
    proposal: String(row.insertedId),
    summary: 'Review the default discount for future sales at this outlet.',
    presentation: {
      version: 1,
      title: 'Item discount',
      columns: ['Eligible items', 'Discount'],
      rows: [[items.length, rate + '%']],
      note: 'This outlet only, until changed. Skips discounted items.',
    },
    answer:
      'Set a ' +
      rate +
      '% default discount on ' +
      items.length +
      (items.length === 1 ? ' active item' : ' active items') +
      ' at this outlet for future sales? Items with existing discounts are excluded.',
  };
}
async function confirm(req, res) {
  // Older clients submit an empty body. A structured card also identifies
  // its review so a route mismatch cannot apply a different pending change.
  const bound = Object.hasOwn(req.body || {}, 'review_id');
  if (bound && req.body.review_id !== req.params.id)
    fail('The approval does not match this review.', 409);
  const data = await applyReview(req, req.params.id, false);
  if (!bound) return res.json({ type: 'success', data });
  return res.json({
    type: 'success',
    data: {
      catalog_branch: String(req.tenantContext.branchId),
      ...data,
      confirmed_review: req.params.id,
    },
  });
}

function reviewFilter(req, id) {
  if (!ObjectId.isValid(id)) fail('Invalid review.');
  return {
    _id: new ObjectId(id),
    session: access.session(req),
    $or: [
      { expires: { $gt: new Date() }, reviewExpires: { $exists: false } },
      // A completed review may be awaiting delivery of its audit event.
      // Its original deadline still governs access while TTL cleanup is on hold.
      {
        state: 'done',
        expires: { $exists: false },
        pendingAudit: { $exists: true },
        reviewExpires: { $gt: new Date() },
      },
    ],
  };
}

// Discard only the caller's live proposal. This remains available in read-only
// mode and competes with confirmation for the same pending state.
function discardPending(rows, filter) {
  return rows.updateOne(
    { ...filter, state: 'pending' },
    { $set: { state: 'cancelled', cancelledAt: new Date() } }
  );
}

async function cancel(req, res) {
  const filter = reviewFilter(req, req.params.id);
  const rows = (await Base.getDb()).collection('assist_proposals');
  const result = await discardPending(rows, filter);
  if (!result.modifiedCount) {
    const row = await rows.findOne(filter, { projection: { state: 1 } });
    if (!row) fail('This review expired. Ask again.');
    if (row.state !== 'cancelled')
      fail('This review is no longer pending. Check the record before trying again.', 409);
  }
  return res.json({
    type: 'success',
    data: { state: 'cancelled', answer: 'Review cancelled. Nothing changed.' },
  });
}

// The button and chat cancellation compete with confirmation for the
// same pending state. Never reverse a posted catalog change by implication.
async function reviewStatus(req, question, prefs) {
  if (
    !req.assistAccess.cloud ||
    typeof req.body.conversation_id !== 'string' ||
    !/^[a-f0-9]{24}$/i.test(req.body.conversation_id) ||
    req.body.cart_review ||
    req.body.checkout_draft
  )
    return;
  const text = require('./ai-assist-request-prefix').conversationalBody(question);
  const discard =
    /^(?:cancel|discard|undo) (?:that|it|this|the change|the review|that change|this change)(?: please)?$/.test(
      text
    );
  if (
    !discard &&
    !/^(?:what (?:did you change|was changed|changed|did you save)|did you (?:save|change|apply) (?:it|that|the change)|(?:has (?:it|that) been|is (?:it|that)) (?:saved|changed|applied)|was (?:it|that) saved)$/.test(
      text
    )
  )
    return;
  const prior = await platform.previousAnswer(req, req.body.conversation_id, {
    requireLastMessage: true,
  });
  // Preserve only explicit links to the same review.
  const last = creationContext(require('./ai-assist-item-tax').reviewContext(prior));
  if (
    !['catalog_review', 'catalog_saved', 'catalog_status'].includes(last?.intent) ||
    !['create', 'price', 'cost', 'item_tax'].includes(last.catalog_kind) ||
    last.catalog_branch !== String(req.tenantContext.branchId)
  )
    return;
  const id = last.catalogReviewId || last.confirmed_review || last.proposal;
  if (!/^[a-f0-9]{24}$/i.test(id)) return;
  if (!platform.capabilityAllowed(prefs, 'actions', req.user) || !canReadHistory(req, last, prefs))
    fail('Your POS role does not have this permission.', 403);
  const rows = (await Base.getDb()).collection('assist_proposals');
  const filter = {
    ...reviewFilter(req, id),
    conversation_id: new ObjectId(req.body.conversation_id).toHexString(),
    'op.kind': last.catalog_kind,
  };
  if (discard) await discardPending(rows, filter);
  const row = await rows.findOne(filter);
  let answer;
  if (row?.state === 'cancelled') answer = 'Review cancelled. Nothing was saved by this review.';
  else if (row?.state === 'pending') {
    answer =
      row.op.mode && row.op.kind === 'item_tax'
        ? row.before.name + ' change to ' + row.after.tax_type + ' tax is awaiting approval.'
        : row.op.kind === 'item_tax'
          ? row.before.name +
            ' tax change from ' +
            row.before.tax +
            '% to ' +
            row.after.tax +
            '% is awaiting approval.'
          : 'This change is awaiting approval.';
    answer += '\nNothing has been saved by this review.';
  } else if (
    row?.state === 'done' &&
    row.result?.intent === 'catalog_saved' &&
    row.result.catalog_kind === last.catalog_kind
  ) {
    answer =
      row.op.kind === 'item_tax' && !row.op.mode
        ? row.before.name + ' tax changed from ' + row.before.tax + '% to ' + row.after.tax + '%.'
        : row.result.answer;
    if (discard) answer += '\nReview a new change to reverse it.';
  } else if (row?.result?.intent === 'catalog_existing')
    answer = 'The item already existed. No duplicate was created.';
  else if (row?.state === 'executing')
    answer = 'The change is still being verified. Check the item before trying again.';
  else answer = 'I can’t verify this review now. Check the item in Inventory → Items.';
  const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
    question,
  });
  const data = {
    intent: 'catalog_status',
    catalog_kind: last.catalog_kind,
    catalog_branch: last.catalog_branch,
    answer,
    conversation_id,
  };
  await platform.saveMessage(req, conversation_id, 'assistant', { ...data, catalogReviewId: id });
  return row?.state === 'cancelled' ? { ...data, cancelled_review: id } : data;
}

async function completedReview(req, row) {
  const visible = creationResult(req, row.op.kind, row.result);
  if (!row.pendingAudit) return visible;
  const sent = await require('./ai-assist-review-audit').flush(
    await Base.getDb(),
    row._id,
    row.pendingAudit
  );
  return sent
    ? visible
    : {
        ...visible,
        audit_pending: true,
        answer: visible.answer + ' The audit entry is pending. No need to repeat the change.',
      };
}

async function completeReview(req, rows, filter, row, result, detail) {
  const pendingAudit = {
    ...platform.scope(req),
    event: 'assist_action_completed',
    detail,
    at: new Date(),
  };
  const done = await rows.updateOne(
    { ...filter, state: 'executing' },
    {
      $set: { state: 'done', result, pendingAudit, auditDue: pendingAudit.at },
      $rename: { expires: 'reviewExpires' },
    }
  );
  if (!done.modifiedCount) {
    const completed = await rows.findOne({ ...filter, state: 'done' });
    if (
      completed?.result &&
      completed.result.catalog_kind === result.catalog_kind &&
      completed.result.customerId === result.customerId &&
      completed.result.itemId === result.itemId
    )
      return completedReview(req, completed);
    fail('Check the saved record before trying again. The review could not be completed.', 503);
  }
  const visible = await completedReview(req, { ...row, result, pendingAudit });
  await platform.saveMessage(
    req,
    row.conversation_id,
    'assistant',
    ['create', 'price', 'cost', 'item_tax'].includes(row.op.kind)
      ? { ...visible, catalogReviewId: String(row._id) }
      : visible
  );
  return visible;
}

// A retry never repeats a price write. The business record must still carry
// this review's version, exact amount and timestamp before we report success.
async function finishPriceReview(req, rows, filter, row, scope) {
  const { op, priceWrite: proof, itemId, previous } = row;
  const field = priceField(op);
  const repo = new ItemRepository();
  const verified = await repo.reviewedPriceVersion(
    itemId,
    req.tenantContext,
    proof.revision,
    op.amount,
    proof.at,
    field
  );
  if (!verified)
    fail(
      'Price change not verified. Check the item and price history before retrying this review.',
      503
    );

  const id = String(row._id);
  const data = {
    intent: 'catalog_saved',
    catalog_kind: op.kind,
    catalog_branch: String(scope.branch_id),
    itemId: String(itemId),
    answer:
      op.kind === 'cost'
        ? proof.name +
          ' purchase cost updated to ' +
          op.currency +
          ' ' +
          op.amount +
          '. Selling price unchanged.'
        : proof.name + ' selling price updated to ' + op.currency + ' ' + op.amount + '.',
  };
  const audit = {
    proposal: id,
    kind: op.kind,
    itemId: String(itemId),
    automatic: false,
    previous_price: previous,
    [field]: op.amount,
  };
  try {
    await repo.logItemChanges(
      { _id: itemId, name: proof.name, branch_id: scope.branch_id },
      { [field]: previous },
      { [field]: op.amount },
      { userName: req.user.username, userId: req.user._id },
      'Edit',
      undefined,
      { id: row._id, at: proof.at }
    );
  } catch {
    data.answer += ' The price was saved, but its item history entry could not be recorded.';
    audit.history_missing = true;
  }
  return completeReview(
    req,
    rows,
    { ...filter, 'priceWrite.revision': proof.revision },
    row,
    data,
    audit
  );
}

// Creation is write-only for some roles. Keep the durable result intact
// and evaluate links against the current operator on every response.
const creationLinks = new Map([
  ['customer', ['customer', 'customerId']],
  ['create', ['item', 'itemId']],
  ['tax', ['setting', 'taxId']],
]);
function creationResult(req, kind, data) {
  const link = creationLinks.get(kind);
  if (!link || hasRight(req, link[0], 'read')) return data;
  const visible = { ...data, record_link_restricted: true };
  delete visible[link[1]];
  return visible;
}

// Reserve the ID in the review claim. A lost insert acknowledgement can then
// be reconciled without issuing a second create or matching another shopper.
async function finishCustomer(req, rows, filter, row, scope, failure) {
  const CustomerRepository = require('../repositories/customer.repository');
  const proof = row.customerWrite;
  const record = await new CustomerRepository().findById(proof.id);
  const same = (a, b) => a != null && String(a) === String(b);
  if (!record && failure?.status === false && !failure.unconfirmed) {
    await rows.updateOne(
      { ...filter, state: 'executing', 'customerWrite.id': proof.id },
      { $set: { state: 'invalidated' } }
    );
    fail(failure.message || 'Customer could not be saved.');
  }
  if (
    !record ||
    !same(record._id, proof.id) ||
    !same(record.license, scope.license) ||
    !same(record.branch_id, scope.branch_id) ||
    !same(record.created_by_id, req.user._id) ||
    record.phone !== row.op.phone ||
    record.name !== row.op.name
  ) {
    fail('Customer save could not be verified. Check Customers before trying again.', 409);
  }
  const data = {
    intent: 'catalog_saved',
    catalog_kind: 'customer',
    catalog_branch: String(scope.branch_id),
    customerId: String(record._id),
    answer: row.op.name + ' created.',
  };
  const match = { ...filter, 'customerWrite.id': proof.id };
  return completeReview(req, rows, match, row, data, {
    proposal: String(row._id),
    kind: 'customer',
    customerId: data.customerId,
    automatic: proof.automatic,
  });
}

async function applyReview(req, id, automatic) {
  const filter = reviewFilter(req, id);
  const db = await Base.getDb(),
    rows = db.collection('assist_proposals');
  const row = await rows.findOne(filter);
  if (!row) fail('This review expired. Ask again.');
  if (row.state === 'cancelled')
    fail('This review was cancelled. Ask again to start a new review.', 409);
  const op = row.op;
  if (op.kind === 'bundle' && op.discountPercent) await authorize(req, 'discount');
  const preferences = await authorize(req, op.kind);
  if (op.purchaseCost !== undefined) await authorize(req, 'cost');
  const verify = require('./ai-assist-verified-read').beforeWrite(req, preferences);
  if (op.kind === 'bundle' && !automatic) {
    if (
      req.body?.review_id !== id ||
      req.body?.catalog_branch !== String(req.tenantContext.branchId) ||
      !require('node:util').isDeepStrictEqual(
        req.body?.bundle_review,
        bundlePreview(op, row.components)
      )
    )
      fail('The bundle does not match this review. Request a fresh preview before saving.', 409);
  }
  // Check the card against the stored proposal before executing or replaying.
  if (
    ['restore', 'archive'].includes(op.kind) &&
    (req.body?.review_id || req.body?.availability_review)
  ) {
    const expected = availabilityDetails(op.kind, row.itemId, row.archive);
    if (
      req.body.review_id !== id ||
      req.body.catalog_branch !== String(req.tenantContext.branchId) ||
      !require('node:util').isDeepStrictEqual(req.body.availability_review, expected)
    )
      fail('The product or availability differs from the review. Request a fresh review.', 409);
  }
  // A merge retires a product. Bind both the first approval and a retry to
  // what the operator reviewed, without ever accepting client stock values.
  if (op.kind === 'merge_items') {
    const expected = batches.merge_items.preview(op, row.plan).presentation;
    if (
      req.body?.review_id !== id ||
      req.body?.catalog_branch !== String(req.tenantContext.branchId) ||
      !require('node:util').isDeepStrictEqual(req.body?.merge_rows, expected.rows)
    )
      fail(
        'The product merge does not match the reviewed balances. Check Items and open a fresh review.',
        409
      );
  }
  if (
    automatic &&
    (op.purchaseCost !== undefined ||
      !['customer', 'create'].includes(op.kind) ||
      (await access.get(req)) !== 'auto')
  )
    return null;
  if (op.kind === 'branch_share') {
    const context = await require('./catalogue-sharing').context(req);
    if (!context.branches.some((branch) => branch.id === row.destinationId))
      fail('Access to the destination outlet is required to share this product.', 403);
  }
  if (row.state === 'done') {
    if (row.result?.intent === 'catalog_existing')
      right(req, op.kind === 'category' ? 'category' : 'item', 'read');
    await verify();
    return completedReview(req, row);
  }
  const scope = outlet(req);
  if (row.state === 'executing' || Object.hasOwn(batches, op.kind)) await verify();
  if (op.kind === 'item_tax')
    return require('./ai-assist-item-tax').confirm(req, db, row, filter, {
      scope,
      verify,
      itemTax,
      fail,
      completeReview,
      completedReview,
    });
  if (op.kind === 'customer' && row.state === 'executing' && row.customerWrite)
    return finishCustomer(req, rows, filter, row, scope);
  if (row.state === 'executing' && row.priceWrite && ['price', 'cost'].includes(op.kind))
    return finishPriceReview(req, rows, filter, row, scope);
  if (Object.hasOwn(batches, op.kind)) {
    return batches[op.kind].confirm(req, db, filter, row);
  }
  if (op.kind === 'create') {
    // Two operators can review the same new name before either confirmation.
    await rows.createIndex(
      { license: 1, branch_id: 1, 'op.name': 1 },
      {
        name: 'assist_item_creation_in_progress',
        unique: true,
        collation: { locale: 'en', strength: 2 },
        partialFilterExpression: {
          state: 'executing',
          'op.kind': 'create',
          license: { $type: 'objectId' },
        },
      }
    );
  }
  if (op.kind === 'category') {
    await rows.createIndex(
      { license: 1, branch_id: 1, 'op.name': 1, 'op.kind': 1 },
      {
        unique: true,
        name: 'assist_category_in_progress',
        collation: { locale: 'en', strength: 2 },
        partialFilterExpression: {
          state: 'executing',
          'op.kind': 'category',
          license: { $type: 'objectId' },
        },
      }
    );
  }
  if (op.kind === 'tax') {
    await rows.createIndex(
      { license: 1, branch_id: 1, 'op.kind': 1, 'op.name': 1 },
      {
        name: 'assist_tax_creation_in_progress',
        unique: true,
        collation: { locale: 'en', strength: 2 },
        partialFilterExpression: {
          state: 'executing',
          'op.kind': 'tax',
          license: { $type: 'objectId' },
        },
      }
    );
  }
  if (op.kind === 'customer') {
    await batches.customer_contact.lockIndex(rows);
    await rows.createIndex(
      { license: 1, 'op.phone': 1 },
      {
        unique: true,
        name: 'assist_customer_creation_in_progress',
        partialFilterExpression: { state: 'executing', 'op.kind': 'customer' },
      }
    );
  }
  const customerWrite =
    op.kind === 'customer' ? { id: new ObjectId(), automatic: !!automatic } : null;
  // Index preparation can outlive a change of operator permissions or approval mode.
  await verify();
  if (automatic && (await access.get(req)) !== 'auto') return null;
  let claim;
  try {
    claim = await rows.updateOne(
      { ...filter, state: 'pending' },
      {
        $set: {
          state: 'executing',
          ...scope,
          ...(op.kind === 'customer' ? { contactKey: 'phone:' + op.phone, customerWrite } : {}),
        },
      }
    );
  } catch (error) {
    if (op.kind === 'category' && error.code === 11000)
      fail('This category is already being created. Check Categories.', 409);
    if (op.kind === 'customer' && error.code === 11000)
      fail('Another operator is adding a customer with this phone number.', 409);
    if (op.kind === 'tax' && error.code === 11000)
      fail('Another operator is saving this tax. Check Tax settings before trying again.', 409);
    if (op.kind === 'create' && error.code === 11000)
      fail('Another operator is saving that item. Ask again to view the result.', 409);
    throw error;
  }
  const restoring = op.kind === 'restore';
  if (op.kind === 'bundle') {
    if (!claim.modifiedCount) {
      const latest = await rows.findOne(filter);
      if (latest?.state === 'done') return completedReview(req, latest);
      if (latest?.state !== 'executing')
        fail('This bundle review is no longer active. Request a new review.', 409);
    }
    const bundles = require('./product-bundles');
    await bundles.save(req, op.name, row.components, row._id, op.discountPercent, {
      recover: !claim.modifiedCount,
    });
    await bundles.verifySaved(req, row._id, op.name, row.components, op.discountPercent);
    const data = {
      intent: 'catalog_saved',
      catalog_kind: op.kind,
      confirmed_review: id,
      catalog_branch: String(req.tenantContext.branchId),
      answer:
        'Created bundle ' + op.name + '. To use it, ask "Sell bundle ' + op.name + ' for cash".',
    };
    return completeReview(req, rows, filter, row, data, {
      proposal: id,
      kind: op.kind,
      components: row.components.length,
    });
  }
  if (!claim.modifiedCount && (op.kind === 'archive' || restoring) && row.state === 'executing') {
    // Availability records its effect and actor in the same write. Recover a lost
    // response only when that exact authorized change is still the latest one.
    const committed = await db.collection('items').findOne(
      {
        ...scope,
        _id: row.itemId,
        availability_revision: id,
        available_for_sale: restoring,
        availability_history: { $elemMatch: { id, actor: String(req.user._id), to: restoring } },
      },
      { projection: { _id: 1 } }
    );
    if (!committed)
      fail('This change is already being processed. Check Product availability.', 409);
  } else if (!claim.modifiedCount) {
    if (await rows.findOne({ ...filter, state: 'cancelled' }, { projection: { _id: 1 } }))
      fail('This review was cancelled. Ask again to start a new review.', 409);
    fail('This review has already been used. Check the saved record before trying again.');
  }
  if (op.kind === 'archive' || restoring) {
    if (claim.modifiedCount) {
      let current;
      try {
        current = await bundleImpact(db, scope, row.itemId);
      } catch (error) {
        // No change was attempted. A transient read error can safely be retried.
        await rows.updateOne({ ...filter, state: 'executing' }, { $set: { state: 'pending' } });
        throw error;
      }
      if (
        current.bundleDigest !== row.archive.bundleDigest ||
        current.bundles !== row.archive.bundles
      ) {
        await rows.updateOne({ ...filter, state: 'executing' }, { $set: { state: 'invalidated' } });
        fail('The bundles using this product changed. Request a new availability review.', 409);
      }
    }
    const change = {
      itemId: String(row.itemId),
      revision: row.archive.revision,
      available: restoring,
    };
    const outcome = await require('./item-availability').change(
      req,
      { id, changes: [change] },
      row.archive
    );
    if (outcome.results[0]?.state !== 'confirmed') {
      await rows.updateOne(filter, { $set: { state: 'invalidated' } });
      fail('The product changed. Review its current availability again.', 409);
    }
    const data = {
      intent: 'catalog_saved',
      catalog_kind: op.kind,
      link: '#/items',
      productSearch: String(row.archive.sku || row.archive.name),
      itemId: change.itemId,
      confirmed_review: id,
      catalog_branch: String(req.tenantContext.branchId),
      available_for_sale: restoring,
      answer: restoring
        ? row.archive.name + ' is back on sale at this outlet.'
        : row.archive.name +
          ' is now unavailable for sale. To restore it, open Items and choose Product availability.',
    };
    return completeReview(req, rows, filter, row, data, {
      proposal: id,
      kind: op.kind,
      itemId: change.itemId,
    });
  }
  if (op.kind === 'branch_share') {
    let outcome;
    try {
      if (!Object.hasOwn(row, 'destinationVersion'))
        fail('Please review the current destination product before sharing.', 409);
      outcome = await require('./catalogue-sharing').distribute(
        req,
        [row.itemId],
        [row.destinationId],
        row.fingerprint,
        row.destinationVersion
      );
      if (outcome.conflicts.length) fail(outcome.conflicts[0].message, 409);
    } catch (error) {
      await rows.updateOne(filter, { $set: { state: 'invalidated' } });
      throw error;
    }
    const data = {
      intent: 'catalog_saved',
      catalog_kind: op.kind,
      catalog_branch: String(req.tenantContext.branchId),
      destinationId: row.destinationId,
      answer:
        'Product ' + (outcome.created ? 'created' : 'updated') + ' in ' + op.destination + '.',
    };
    return completeReview(req, rows, filter, row, data, {
      proposal: id,
      kind: op.kind,
      itemId: String(row.itemId),
      destinationId: row.destinationId,
      ...outcome,
    });
  }
  if (op.kind === 'discount') {
    const updated = await require('./reviewed-item-changes').discount(req, row.ids, op.rate);
    const skipped = row.ids.length - updated.modifiedCount;
    const data = {
      intent: 'catalog_saved',
      catalog_kind: 'discount',
      answer:
        'Applied ' +
        op.rate +
        '% to ' +
        updated.modifiedCount +
        (updated.modifiedCount === 1 ? ' item.' : ' items.') +
        (skipped
          ? ' Skipped ' +
            skipped +
            (skipped === 1 ? ' item' : ' items') +
            ' that changed after review.'
          : ''),
    };
    return completeReview(req, rows, filter, row, data, {
      proposal: id,
      kind: 'discount',
      rate: op.rate,
      items: updated.modifiedCount,
    });
  }
  let current;
  try {
    current = await lookup(db, req, op);
  } catch (error) {
    // No write has started. Release the name when a reviewed price or outlet is stale.
    await rows.updateOne({ ...filter, state: 'executing' }, { $set: { state: 'invalidated' } });
    throw error;
  }
  const { item, branch } = current;
  if (op.kind === 'category') {
    if (branch !== row.reviewedBranch || current.existing) {
      await rows.updateOne(filter, { $set: { state: 'invalidated' } });
      fail('The outlet or category changed. Check Categories before trying again.', 409);
    }
    const result = await new (require('./category.service'))().createCategory(
      { ...scope, branch_name: branch, name: op.name, discount_amount: 0, discount_percentage: 0 },
      req.user
    );
    if (!result.status) {
      await rows.updateOne(filter, { $set: { state: 'invalidated' } });
      fail('Unable to create this category. Check Categories before trying again.', 409);
    }
    const categoryId = String(result.data._id);
    const data = {
      intent: 'catalog_saved',
      catalog_kind: op.kind,
      catalog_branch: String(scope.branch_id),
      categoryId,
      answer: result.data.name + ' created at ' + branch + '.',
    };
    return completeReview(req, rows, filter, row, data, {
      proposal: id,
      kind: op.kind,
      categoryId,
    });
  }
  if (op.kind === 'create' && item) {
    if (!hasRight(req, 'item', 'read')) {
      await rows.updateOne(filter, { $set: { state: 'superseded' } });
      right(req, 'item', 'read');
    }
    const data = existingItem(req, item, branch, current.currency, op, row.conversation_id);
    await rows.updateOne(filter, { $set: { state: 'done', result: data } });
    await platform.saveMessage(req, row.conversation_id, 'assistant', data);
    return data;
  }
  let result, itemId;
  if (op.kind === 'customer') {
    const CustomerService = require('./customer.service');
    const { DEFAULTS } = require('../constants/customers.constants');
    result = await new CustomerService().createCustomer({
      _id: customerWrite.id,
      name: op.name,
      phone: op.phone,
      branch_id: scope.branch_id,
      branch_name: branch,
      country: DEFAULTS.COUNTRY,
      gst: DEFAULTS.GST,
      balance: DEFAULTS.BALANCE,
      created_by_id: req.user._id,
      updated_by_id: req.user._id,
      created_by: req.user.username,
      updated_by: req.user.username,
      date: new Date(),
    });
    return finishCustomer(req, rows, filter, { ...row, customerWrite }, scope, result);
  } else if (op.kind === 'tax') {
    const model = require('../controllers/settings.controller').createModelWithContext(req);
    result = await model.addTaxModel({ tax_name: op.name, tax_value: String(op.amount) });
  } else if (op.kind === 'create') {
    if (op.sellingUnit) {
      const unit = await outletUnit(db, scope, op.sellingUnit);
      if (!unit || String(unit._id) !== op.unitId || unit.value !== op.unitValue) {
        await rows.updateOne(filter, { $set: { state: 'invalidated' } });
        fail('The selling unit changed. Request a fresh item review.');
      }
    }
    // A preview without tax is stale if the outlet has since set its first default.
    if (!op.inclusive && !op.exclusive && current.defaultTax) {
      await rows.updateOne(filter, { $set: { state: 'invalidated' } });
      fail('The reviewed tax changed. Request a fresh item review.');
    }
    if (op.inclusive || op.exclusive) {
      const currentTax = await db.collection('grouptax').findOne({
        ...scope,
        _id: new ObjectId(op.taxId),
        is_deleted: { $ne: true },
        del_status: { $nin: [1, '1', true] },
      });
      if (
        (op.implicitTax && current.exclusiveDefault !== Boolean(op.exclusive)) ||
        (op.useDefaultTax && String(current.defaultTax) !== op.taxId) ||
        !usableItemTax(currentTax) ||
        Number(currentTax.rate) !== op.taxRate ||
        currentTax.name !== op.taxName
      ) {
        await rows.updateOne(filter, { $set: { state: 'invalidated' } });
        fail('The reviewed tax changed. Request a fresh item review.');
      }
    }
    result = await new ItemService().addItem({
      data: {
        name: op.name,
        selling_price: op.amount,
        ...(op.sellingUnit ? { unit: op.unitValue, unit_id: op.unitId } : {}),
        ...(op.purchaseCost !== undefined ? { company_price: op.purchaseCost } : {}),
        ...(op.inclusive || op.exclusive
          ? {
              tax: op.taxRate,
              tax_name: op.taxName,
              tax_id: op.taxId,
              tax_type: op.exclusive ? 'exclusive' : 'inclusive',
              tax_method: 'default',
            }
          : {}),
      },
      branchId: scope.branch_id,
      licenseId: scope.license,
      user: req.user,
    });
    itemId = result.data?.id;
  } else {
    if (
      !item._id.equals(row.itemId) ||
      item[priceField(op)] !== row.previous ||
      (op.kind === 'cost' &&
        (item.itemid !== row.reviewedSku || item.selling_price !== row.reviewedSelling)) ||
      (row.reviewedName !== undefined && item.name !== row.reviewedName)
    ) {
      await rows.updateOne({ ...filter, state: 'executing' }, { $set: { state: 'invalidated' } });
      fail('The item changed. Request a fresh review.');
    }
    const priceWrite = {
      revision: require('node:crypto').randomUUID(),
      at: new Date(),
      name: item.name,
    };
    const staged = await rows.updateOne(
      { ...filter, state: 'executing', priceWrite: { $exists: false } },
      { $set: { priceWrite } }
    );
    if (!staged.modifiedCount) fail('This review expired. Ask again.', 409);
    result = await new ItemService().quickPatch(
      item._id,
      { [priceField(op)]: op.amount },
      req.tenantContext,
      {
        ...scope,
        ...activeCatalog(),
        is_deleted: { $ne: true },
        name: item.name,
        itemid: item.itemid ?? null,
        selling_price: item.selling_price ?? null,
        ...(op.plusTax ? op.reviewedTax : {}),
        ...(op.kind === 'cost' ? { branch_access: item.branch_access ?? null } : {}),
        ...legacyCostGuard(item),
        company_price: item.company_price ?? null,
        mrp_price: item.mrp_price ?? null,
      },
      undefined,
      priceWrite.revision,
      priceWrite.at
    );
    if (result.status === true || result.unconfirmed)
      return finishPriceReview(req, rows, filter, { ...row, priceWrite }, scope);
    await rows.updateOne({ ...filter, state: 'executing' }, { $set: { state: 'invalidated' } });
  }
  if (result.status !== true) fail(result.message || 'The change could not be saved.');
  const data = {
    intent: 'catalog_saved',
    catalog_kind: op.kind,
    answer:
      op.kind === 'tax'
        ? op.name + ' tax created at ' + op.amount + '% in ' + branch + '.'
        : op.taxId
          ? op.name +
            ' created at ' +
            op.currency +
            ' ' +
            op.amount +
            priceUnit(op) +
            (op.exclusive ? ' plus ' : ' including ') +
            op.taxRate +
            (op.useDefaultTax ? '% default tax.' : '% tax.')
          : op.sellingUnit
            ? op.name + ' created at ' + op.currency + ' ' + op.amount + priceUnit(op) + '.'
            : op.name + ' created.',
    ...(itemId ? { itemId, catalog_branch: String(scope.branch_id) } : {}),
    ...(op.kind === 'tax' ? { taxId: result.data } : {}),
  };
  const audit = { proposal: id, kind: op.kind, itemId, automatic };
  return completeReview(req, rows, filter, row, data, audit);
}

async function details(req, res) {
  if (!req.assistAccess.cloud) fail('Viewing shop data requires Cloud.', 403);
  right(req, 'item', 'read');
  if (!ObjectId.isValid(req.params.id)) fail('Invalid item.');
  const db = await Base.getDb();
  const item = await db.collection('items').findOne(
    { ...outlet(req), _id: new ObjectId(req.params.id), is_deleted: { $ne: true } },
    {
      projection: {
        name: 1,
        itemid: 1,
        selling_price: 1,
        available_quantity: 1,
        track_inventory: 1,
        tax: 1,
      },
    }
  );
  if (!item) fail('Item unavailable in this outlet.');
  item.track_inventory = String(item.track_inventory) === 'true';
  if (!item.track_inventory) delete item.available_quantity;
  return res.json({ type: 'success', data: item });
}

async function taxDetails(req, res) {
  if (!req.assistAccess.cloud) fail('Viewing shop data requires Cloud.', 403);
  right(req, 'setting', 'read');
  if (!ObjectId.isValid(req.params.id)) fail('Invalid tax rate.');
  const db = await Base.getDb();
  const tax = await db.collection('grouptax').findOne(
    {
      ...outlet(req),
      _id: new ObjectId(req.params.id),
      tax_group: 'no',
      is_deleted: { $ne: true },
    },
    { projection: { name: 1, rate: 1, branch_name: 1 } }
  );
  if (!tax) fail('Tax rate unavailable in this outlet.', 404);
  return res.json({ type: 'success', data: tax });
}

// Resolve branch membership once per page, including deletion and company
// checks. Older copies without an immutable destination cannot be replayed.
async function historyDestinations(req, rows) {
  const destinations = new Set();
  if (
    !rows.some((row) =>
      row.messages?.some(
        (message) =>
          message.role === 'assistant' && message.payload?.catalog_kind === 'branch_share'
      )
    ) ||
    !hasRight(req, 'item', 'read') ||
    !hasRight(req, 'item', 'write')
  )
    return destinations;
  try {
    const context = await require('./catalogue-sharing').context(req);
    for (const branch of context.branches) {
      if (branch.id !== context.branchId) destinations.add(branch.id);
    }
  } catch {
    // An unavailable sharing scope must not expose a copy or hide unrelated chats.
    destinations.clear();
  }
  return destinations;
}

// A typed entry cannot inherit the generic dashboard fallback. The caller
// still checks Cloud entitlement and the role's actions switch for each row.
function canReadHistory(req, payload, preferences, destinations) {
  const kind = payload?.catalog_kind;
  const read = (module) => hasRight(req, module, 'read');
  if (kind) {
    const source = String(req.tenantContext.branchId);
    // Older single-outlet results for these operations have no branch tag.
    // They are loaded only from the caller's outlet-scoped conversation.
    if (
      payload.catalog_branch !== source &&
      !(payload.catalog_branch == null && ['create', 'price', 'discount', 'tax'].includes(kind))
    )
      return false;
    if (
      (insightKinds.has(kind) ||
        payload.includesCost ||
        payload.costInput ||
        payload.pendingItemTax?.purchaseCost !== undefined) &&
      (!preferences ||
        !platform.capabilityAllowed(preferences, 'insights', req.user) ||
        !canReadCost(req))
    )
      return false;
    if (kind === 'branch_share')
      return (
        read('item') &&
        hasRight(req, 'item', 'write') &&
        destinations?.has(payload.destinationId) === true
      );
    if (couponKinds.includes(kind)) {
      if (!read('setting') || !hasRight(req, 'branch', 'write')) return false;
      if (itemCoupons.has(kind) && !read('item')) return false;
      if (kind === 'clearance_coupon')
        return read('sales') && req.user.access?.sales?.session_filter !== true;
      if (kind === 'weekend_coupon') return read('category');
      if (kind === 'customer_coupon') return read('customer');
      return true;
    }
    if (kind === 'cost_prices')
      return (
        require('./ai-assist-stock-received').canRead(req) &&
        require('../utils/access-resolver').canSeeFinancials(req.user)
      );
    if (kind === 'categorise') return read('category') && read('item');
    if (kind === 'category') return read('category');
    if (kind === 'tax') return read('setting') && (!payload.compareItemTax || read('item'));
    if (['group_pricing', 'loyalty_program'].includes(kind))
      return read('setting') && read('customer');
    if (['customer', 'customer_contact', 'customer_group'].includes(kind)) return read('customer');
    if (
      [
        'create',
        'item_tax',
        'price',
        'discount',
        'cost',
        'category_prices',
        'margin_prices',
        'merge_items',
        'variants',
        'barcodes',
        'archive',
        'restore',
        'bundle',
      ].includes(kind)
    )
      return read('item');
  }
  // Unknown action types must register a history policy of their own. They
  // cannot inherit generic dashboard access or the legacy item fallback.
  if (payload && Object.hasOwn(payload, 'catalog_kind')) return false;
  if (payload?.itemId) return hasRight(req, 'item', 'read');
  // Earlier proposals shared one intent for both settings and item changes.
  if (payload?.intent === 'catalog_review')
    return hasRight(req, 'setting', 'read') && hasRight(req, 'item', 'read');
  return null;
}

module.exports = {
  reviewStatus,
  defaultTaxRead,
  resumeAvailability,
  resumeBundle,
  resumeCustomer,
  relativePrice,
  resumePrice,
  resumeCreation,
  reviseCreation,
  pendingCreationName,
  pendingCreationQuote,
  manualCreation,
  parse,
  propose,
  confirm,
  cancel,
  details,
  taxDetails,
  authorize,
  canReadCost,
  priceRuleMessage,
  priceViolation,
  legacyCostGuard,
  right,
  outlet,
  fail,
  canReadHistory,
  historyDestinations,
  completeReview,
  reviewDiscount,
};
