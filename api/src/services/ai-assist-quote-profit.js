'use strict';

const { ObjectId } = require('mongodb');
const { isDeepStrictEqual } = require('node:util');
const { canSeeFinancials } = require('../utils/access-resolver');
const { allowed } = require('./ai-assist-operator');
const money = require('../utils/currency');
const { decimal } = require('./ai-assist-stock-value');
const { sellableCatalog } = require('./ask-posnic-catalog');
const { priceBasket, quoteBasis, basketBasis } = require('./ai-assist-cash-sales');
const platform = require('./ask-posnic-platform.service');

// Restrict per-unit questions to selling units. "Profit per day", per
// employee and category comparisons belong to the reporting tools.
function perUnit(text) {
  const input = text
    .trim()
    .replace(/[?.!]+$/, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
  const label =
    /^(?:(?:what(?:['’]?s| is| would be) (?:my |our |the |its )?|how much )?(?:gross )?(?:profit|margin|profit margin)(?: (?:on|for) (?:it|that|this))? (?:per |for (?:one|each) |on (?:one|each) |a |an )(\S+)|how much (?:do|will|would) (?:we|i) (?:make|earn) (?:per |on (?:one|each) )(\S+))$/.exec(
      input
    );
  const word = label?.[1] || label?.[2];
  if (!word) return;
  if (['unit', 'item', 'each'].includes(word)) return { generic: true };
  const units = require('./ask-posnic-sale-draft.service').sellingUnit(word);
  if (units) return { units };
}

function requested(text) {
  if (perUnit(text)) return true;
  return /^(?:(?:what(?:['’]?s| is| would be) (?:my |our |the )?|how much )?(?:gross )?(?:profit|margin|profit margin) (?:on|for|from|in) (?:that|this|it|them|these|those)(?: quote| price| basket)?|how much (?:would|will|do) (?:i|we) (?:make|earn) (?:on|from) (?:that|this|it|them))$/i.test(
    text
  );
}

function permitted(req, prefs) {
  return (
    req.assistAccess.cloud &&
    canSeeFinancials(req.user) &&
    allowed(req.user, 'item', 'read') &&
    allowed(req.user, 'sales', 'read') &&
    !req.user.access?.sales?.session_filter &&
    platform.capabilityAllowed(prefs, 'insights', req.user)
  );
}

async function answer(req, question, prefs) {
  const previous =
    req.body.conversation_id &&
    !req.body.cart_review &&
    !req.body.checkout_draft &&
    (await platform.previousAnswer(req, req.body.conversation_id, { requireLastMessage: true }));
  const unit = perUnit(question);
  const product = require('./ai-assist-product-context').productForRead(req, previous);
  const quote =
    previous?.intent === 'price_estimate' &&
    !previous.taxReviewId &&
    !previous.priceReviewId &&
    product;
  const basket = require('./ai-assist-product-context').quotedBasket(req, previous);
  const fresh = unit && product && previous.intent !== 'price_estimate';
  const refs = fresh ? [{ id: product, qty: 1 }] : basket || (quote && previous.basket_context);
  const ref = refs?.[0];
  const basis = basket
    ? previous.quote_basis.lines
    : ref?.quote
      ? ref.quote.mode === 'discount' && ref.quote.basis
      : previous?.quote_basis;
  async function help(answer) {
    const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
      question,
    });
    const data = { intent: 'help', answer, conversation_id };
    await platform.saveMessage(req, conversation_id, 'assistant', data);
    return data;
  }
  if (!req.assistAccess.cloud) {
    if (/\bmargin\b/i.test(question))
      return help(
        'Net sales = discounted total minus tax.\nIf positive, margin = (net sales − purchase cost) ÷ net sales × 100.'
      );
    return help(
      'In New Sale, check the discounted total and tax.\nSubtract the tax and purchase cost to estimate gross profit.'
    );
  }
  if (!permitted(req, prefs))
    throw Object.assign(
      new Error('Item, sales and financial access are required for estimated profit.'),
      { statusCode: 403 }
    );
  if (ref?.quote && ref.quote.mode !== 'discount')
    return help(
      'That price used a hypothetical tax. Ask for the item price with its saved tax first.'
    );
  if (
    (unit && !product) ||
    !refs ||
    (!fresh && !basis) ||
    (!basket && !/^[a-f0-9]{24}$/.test(product))
  )
    return help('Which item and quantity should I use? Ask for a price quote first.');
  const model = await require('../controllers/dashboard.controller').ensureContext(req);
  const branch = await req.db.collection('branches').findOne(
    { _id: req.tenantContext.branchId, license: req.tenantContext.licenseId },
    {
      projection: {
        branch_name: 1,
        currency: 1,
        currencyCode: 1,
        currency_code: 1,
        currencyDigits: 1,
        currency_digits: 1,
        roundOff: 1,
      },
    }
  );
  const items = await req.db
    .collection('items')
    .find(
      model.getContextMatch({
        _id: { $in: refs.map((row) => new ObjectId(row.id)) },
        ...sellableCatalog('pos'),
      }),
      { projection: { company_price: 1 } }
    )
    .toArray();
  const costs = new Map(items.map((item) => [String(item._id), decimal(item.company_price, 10)]));
  const retry = () =>
    help('The quoted item or price has changed. Ask for the current price before checking profit.');
  if (!branch || refs.some(({ id }) => !costs.has(id))) return retry();
  // Reprice a single selling unit. Dividing the rounded basket by its
  // count would carry rounding differences into the unit estimate.
  const priced = unit ? [{ ...ref, qty: 1 }] : refs;
  const { lines } = await require('./ask-posnic-sale-draft.service').prepare(
    model,
    { lines_text: priced.map(({ qty, id }) => qty + ' x @item:' + id).join('\n') },
    true,
    'pos',
    { requireStock: false }
  );
  const { currency, header, tax } = priceBasket(
    branch,
    lines,
    basket ? previous.quote_basis.rate : (ref.quote?.rate ?? 0)
  );
  if (
    lines.length !== refs.length ||
    (!fresh &&
      !isDeepStrictEqual(
        basis,
        basket ? basketBasis(branch, lines, currency) : quoteBasis(branch, lines[0], currency)
      ))
  )
    return retry();
  if (
    unit?.units &&
    !unit.units.includes(
      String(lines[0].unit || '')
        .trim()
        .toLowerCase()
    )
  )
    return help(
      'That unit does not match the selling unit. Check the item and request a fresh price quote.'
    );
  const net = money.toMinor(header.salesTotalForDoc, currency) - money.toMinor(tax, currency);
  // Round each extended line cost once, including fractional quantities.
  let totalCost = 0n;
  for (const row of priced) {
    const cost = costs.get(row.id);
    if (!cost || cost.units < 0n)
      return help(
        'I need a recorded purchase cost for every item to estimate gross profit. Check Inventory.'
      );
    const count = decimal(row.qty, 3);
    if (!count || count.units <= 0n) return retry();
    const divisor = cost.divisor * count.divisor;
    totalCost += (cost.units * count.units * BigInt(currency.factor) + divisor / 2n) / divisor;
  }
  const expense = Number(totalCost);
  const profit = net - expense;
  if (![net, expense, profit].every(Number.isSafeInteger))
    return help('Check the purchase cost and quantity before estimating profit.');
  const format = (n) =>
    [currency.currencyCode, money.fromMinor(n, currency).toFixed(currency.currencyDigits)]
      .filter(Boolean)
      .join(' ');
  const margin = net > 0 ? ((profit / net) * 100).toFixed(2) + '%' : 'unavailable';
  const data = {
    intent: 'price_estimate',
    scope: fresh ? { outlet: branch.branch_name, branch_id: String(branch._id) } : previous.scope,
    answer:
      (basket
        ? lines.length + ' lines'
        : priced[0].qty +
          ' × ' +
          lines[0].item_name +
          (unit && lines[0].unit ? ' (' + lines[0].unit + ')' : '')) +
      ' · Estimated gross profit ' +
      format(profit) +
      ' · Margin ' +
      margin +
      '.\nSales excluding tax ' +
      format(net) +
      ' less current cost ' +
      format(expense) +
      '.',
  };
  const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
    question,
  });
  await platform.saveMessage(req, conversation_id, 'assistant', {
    ...data,
    quote_profit: true,
    // Keep the original quoted count intact for subsequent checkout.
    basket_context: fresh ? refs : previous.basket_context,
    ...(fresh
      ? { quote_basis: quoteBasis(branch, lines[0], currency) }
      : previous.quote_basis
        ? { quote_basis: previous.quote_basis }
        : {}),
  });
  return { ...data, conversation_id };
}
module.exports = { requested, permitted, answer };
