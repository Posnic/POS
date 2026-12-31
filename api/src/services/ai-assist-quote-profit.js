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

// A prospective sale uses current catalogue prices and costs. Keep dated
// sales, aggregate margins and references to prior quotes on their own paths.
function namedEstimate(question) {
  const text = question
    .trim()
    .replace(/[?.!]+$/, '')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/^(?:please |can you tell me )/i, '');
  const prospective =
    /^(?:(?:how much|what) (?:gross )?profit(?: (?:will|would|do) (?:we|i) (?:make|get|earn))?|how much (?:will|would|do) (?:we|i) (?:make|get|earn)) if (?:we|i) sell (.+)$/i.exec(
      text
    );
  const selling =
    /^how much (?:would|will|do) (?:we|i) (?:make|earn) (?:by |from )?selling (.+)$/i.exec(text);
  const reversed =
    /^(?:what )?if (?:we|i) sell (.+?),? how much (?:would|will|do) (?:we|i) (?:make|earn)$/i.exec(
      text
    );
  const estimate = prospective || selling || reversed;
  const named =
    /^(?:(?:(?:what(?:['’]s| is| would be) (?:the |our |my )?|how much )?(?:gross )?(?:profit margin|profit|margin) (?:on|for)|how much (?:do|will|would) (?:i|we) (?:make|earn) (?:on|from)) (.+))$/i.exec(
      text
    );
  const raw = (estimate || named)?.[1];
  const discount =
    raw &&
    / (?:at|with|after) (?:a )?(\d{1,3}(?:\.\d{1,2})?)\s*%(?: (?:off|discount))?$/i.exec(raw);
  const rate = discount ? Number(discount[1]) : 0;
  const subject = discount ? raw.slice(0, discount.index) : raw;
  const unsupported = estimate || discount ? { invalid: true } : undefined;
  if (rate > 100) return unsupported;
  if (
    !subject ||
    subject.length > 140 ||
    /[,;:+=@%₹$]|\b(?:today|yesterday|last|this|that|those|these|it|them|each of|per|month|week|year|quarter|days?|hours?|sales?|orders?|customers?|invoices?|bills?|categories|category|outlets?|branches|branch|all|items?|products?|service|total|average|report|staff|employees?|before|after|tax|discount|sold|since|between|and|or|then|with|including|excluding|at|during|from|by|in|to|on|for|our|my|the|net|cost|turnover|revenue|margin|profit)\b/i.test(
      subject
    )
  )
    return unsupported;
  const count =
    /^(\d{1,8}(?:\.\d{1,3})?|each|one|two|three|four|five|six|seven|eight|nine|ten) (.+)$/i.exec(
      subject
    );
  // Plain report questions such as "Profit on Tea" already have a recorded-sales meaning.
  if (!estimate && !count && !discount && require('./ai-assist-report-language').namedMeasure(text))
    return;
  const name = count ? count[2] : subject;
  if (!/^[\p{L}\p{N}][\p{L}\p{N} .&'’/-]*$/u.test(name) || !/\p{L}/u.test(name)) return unsupported;
  const qty = !count
    ? 1
    : ({
        each: 1,
        one: 1,
        two: 2,
        three: 3,
        four: 4,
        five: 5,
        six: 6,
        seven: 7,
        eight: 8,
        nine: 9,
        ten: 10,
      }[count[1].toLowerCase()] ?? Number(count[1]));
  return { name, qty, subject, rate };
}

// A hypothetical purchase price belongs to the quote, never the item record.
function buyingScenario(question) {
  const text = question
    .trim()
    .replace(/[?.!]+$/, '')
    .replace(/\s+/g, ' ');
  const match =
    /^(?:(?:(?:how much|what|what is my) )?(?:gross )?(?:profit|margin|profit margin)|how much (?:will|would|do) (?:i|we) (?:make|earn)) if (?:i|we) buy (.+?) (?:at|for) (.+)$/i.exec(
      text
    );
  if (!match) return;
  const amount =
    /^(?:(₹|inr|rs\.?|usd|eur|gbp)\s*)?(\d{1,8}(?:\.\d{1,4})?)(?:\s*(rs\.?|inr|rupees?))?(?: each| per unit)?$/i.exec(
      match[2]
    );
  const relative = /^(?:it|that|this|them|this item|that item)$/i.test(match[1]);
  const target = relative ? null : namedEstimate('How much profit if I sell ' + match[1]);
  if (
    !amount ||
    (amount[1] && amount[3]) ||
    (!relative && (!target || target.invalid || target.qty !== 1))
  )
    return { invalid: true };
  const label = (amount[1] || amount[3] || '').toUpperCase();
  return { target, value: amount[2], code: /^(?:₹|RS\.?|RUPEES?)$/.test(label) ? 'INR' : label };
}

function requested(text) {
  if (buyingScenario(text)) return true;
  if (perUnit(text) || namedEstimate(text)) return true;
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

async function answer(req, question, prefs, revision) {
  const scenario = buyingScenario(question);
  const direct =
    !req.body.cart_review &&
    !req.body.checkout_draft &&
    !perUnit(question) &&
    (scenario ? scenario.target : namedEstimate(question));
  const previous =
    revision?.previous ||
    (!direct &&
      req.body.conversation_id &&
      !req.body.cart_review &&
      !req.body.checkout_draft &&
      (await platform.previousAnswer(req, req.body.conversation_id, { requireLastMessage: true })));
  const assumption = scenario || previous?.assumed_unit_cost;
  const unit = perUnit(question);
  let product = require('./ai-assist-product-context').productForRead(req, previous);
  const quote =
    previous?.intent === 'price_estimate' &&
    !previous.taxReviewId &&
    !previous.priceReviewId &&
    product;
  const basket = require('./ai-assist-product-context').quotedBasket(req, previous);
  const fresh =
    !!direct || ((unit || assumption) && product && previous.intent !== 'price_estimate');
  let refs = direct
    ? null
    : fresh
      ? [{ id: product, qty: 1 }]
      : basket || (quote && previous.basket_context);
  let ref = refs?.[0];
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
  if (
    assumption &&
    (assumption.invalid || basket || req.body.cart_review || req.body.checkout_draft)
  )
    return help('Give one product and its purchase cost per unit to estimate gross profit.');
  let model;
  if (direct) {
    model = await require('../controllers/dashboard.controller').ensureContext(req);
    const drafts = require('./ask-posnic-sale-draft.service');
    if (direct.invalid)
      return help(
        'Give one product, the quantity and an optional discount from 0% to 100%. No sale was created.'
      );
    if (!(direct.qty > 0)) return help('Choose a positive quantity to estimate gross profit.');
    // Prefer an exact product such as "7 Up" over a quantity and a shorter name.
    const exact =
      direct.name !== direct.subject &&
      (await req.db.collection('items').findOne(
        model.getContextMatch({
          ...sellableCatalog('pos'),
          $or: [{ name: direct.subject }, { itemid: direct.subject }],
        }),
        { projection: { _id: 1 }, collation: { locale: 'en', strength: 2 } }
      ));
    try {
      const found = await drafts.resolveItems(
        model,
        '1 x ' + (exact ? direct.subject : direct.name),
        'pos',
        true
      );
      if (found.length !== 1)
        return help('Which product should I use? Give its exact name or SKU.');
      product = String(found[0].item._id);
      ref = { id: product, qty: exact ? 1 : direct.qty };
      refs = [ref];
    } catch (error) {
      if (error.picker || error.itemChoices)
        return help(
          'I couldn’t match one product here. Give its exact name or SKU to estimate profit.'
        );
      throw error;
    }
  }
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
  model ||= await require('../controllers/dashboard.controller').ensureContext(req);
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
  const rate =
    revision?.rate ??
    (direct ? direct.rate : basket ? previous.quote_basis.rate : (ref.quote?.rate ?? 0));
  const { currency, header, tax } = priceBasket(branch, lines, rate);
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
  if (assumption?.code && assumption.code !== currency.currencyCode)
    return help('Give the purchase cost in the outlet currency, ' + currency.currencyCode + '.');
  const net = money.toMinor(header.salesTotalForDoc, currency) - money.toMinor(tax, currency);
  // Round each extended line cost once, including fractional quantities.
  let totalCost = 0n;
  for (const row of priced) {
    const cost = assumption ? decimal(assumption.value, 4) : costs.get(row.id);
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
      (revision
        ? ' · ' + rate + '% off · Total ' + format(money.toMinor(header.salesTotalForDoc, currency))
        : direct?.rate
          ? ' · ' + rate + '% off'
          : '') +
      ' · Estimated gross profit ' +
      format(profit) +
      ' · Margin ' +
      margin +
      '.\nSales excluding tax ' +
      format(net) +
      (assumption ? ' less assumed cost ' : ' less current cost ') +
      format(expense) +
      '.',
  };
  const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
    question,
  });
  await platform.saveMessage(req, conversation_id, 'assistant', {
    ...data,
    quote_profit: true,
    ...(assumption
      ? { assumed_unit_cost: { value: assumption.value, code: assumption.code } }
      : {}),
    // Keep the original quoted count intact for subsequent checkout.
    basket_context:
      direct?.rate || (revision && !basket)
        ? [
            {
              ...ref,
              quote: {
                mode: 'discount',
                rate,
                basis: quoteBasis(branch, lines[0], currency),
              },
            },
          ]
        : fresh
          ? refs
          : previous.basket_context,
    ...(revision && basket
      ? { quote_basis: { ...previous.quote_basis, rate } }
      : fresh
        ? { quote_basis: quoteBasis(branch, lines[0], currency) }
        : previous.quote_basis
          ? { quote_basis: previous.quote_basis }
          : {}),
  });
  return { ...data, conversation_id };
}
module.exports = { requested, permitted, answer };
