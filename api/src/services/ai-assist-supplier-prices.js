'use strict';

const crypto = require('node:crypto');
const moment = require('moment-timezone');
const Base = require('../models/base.model');
const platform = require('./ask-posnic-platform.service');
const { branchTimezone } = require('../utils/date-preference');
const { reportWindow } = require('./ai-assist-largest-bill');
const { canRead: receivingAccess } = require('./ai-assist-stock-received');

const terms = 'supplier_terms';
const { PAYMENT_TERMS } = require('../constants/suppliers.constants');
const daysByCode = new Map(
  Object.values(PAYMENT_TERMS).map((code) => [
    code,
    code === 'immediate' ? 0 : Number(code.slice(4)),
  ])
);

async function activeSuppliers(db, scope, groups) {
  const ids = new Set();
  for (const vendors of groups.values())
    for (const id of vendors.keys()) if (/^[a-f\d]{24}$/i.test(id)) ids.add(id);
  const { ObjectId } = require('mongodb');
  const result = new Map();
  const cursor = db
    .collection('suppliers')
    .find(
      {
        ...scope,
        _id: { $in: Array.from(ids, (id) => new ObjectId(id)) },
        is_deleted: { $ne: true },
        is_active: { $ne: false },
        status: { $nin: ['inactive', 'deleted', 'disabled'] },
      },
      { projection: { payment_terms: 1, name: 1, company_name: 1 } }
    )
    .maxTimeMS(10000);
  for await (const doc of cursor) result.set(String(doc._id), doc);
  return result;
}

// Credit and cost have different units. Show the trade-off without inventing a financing rate.
function compareTerms(rows, candidates, suppliers, tradeoffs) {
  const offers = candidates
    .map(([latest]) => {
      const supplier = suppliers.get(latest.supplierId);
      if (!supplier) return;
      return { ...latest, days: daysByCode.get(supplier.payment_terms), vendor: latest.vendor };
    })
    .filter(Boolean);
  let longest = -1;
  for (const offer of offers) if (offer.days !== undefined) longest = Math.max(longest, offer.days);
  const known = offers.filter((o) => o.days !== undefined);
  for (const offer of offers) {
    const cheapest = offer.price === offers[0].price;
    const credit = known.length > 1 && longest > 0 && offer.days === longest;
    if (
      credit &&
      !cheapest &&
      known.every((o) => o.days !== longest || o.price >= offer.price) &&
      !tradeoffs.length
    ) {
      const low = offers[0];
      tradeoffs.push(
        offer.product +
          ' (' +
          offer.unit +
          ') · ' +
          low.vendor +
          ' has the lowest price at ' +
          low.currency +
          ' ' +
          low.price +
          '. ' +
          offer.vendor +
          ' offers ' +
          longest +
          ' days at ' +
          offer.currency +
          ' ' +
          offer.price +
          '.'
      );
    }
    const result =
      offers.length === 1
        ? 'No comparison'
        : cheapest && credit
          ? 'Lowest price + longest credit'
          : cheapest
            ? 'Lowest price'
            : credit
              ? 'Longest credit'
              : '+' + ((offer.price / offers[0].price - 1) * 100).toFixed(2) + '% vs lowest';
    rows.push([
      offer.product,
      offer.vendor,
      offer.unit,
      offer.currency,
      offer.price,
      offer.days === undefined ? 'Unknown' : offer.days === 0 ? 'Immediate' : offer.days + ' days',
      result,
      offer.day,
    ]);
  }
  return offers.length;
}

const alternatives = 'alternative_suppliers';
const headers = (intent) =>
  intent === terms
    ? [
        'Product',
        'Supplier',
        'Unit / basis',
        'Currency',
        'Unit price',
        'Payment terms',
        'Comparison',
        'Received',
      ]
    : intent === alternatives
      ? [
          'Product',
          'Alternative',
          'Unit / basis',
          'Currency',
          'Price',
          'Benchmark',
          'Difference',
          'Date',
        ]
      : columns;
const modes = {
  [terms]: 'Supplier prices and payment terms',
  [alternatives]: 'Alternative suppliers by product',
  supplier_prices: 'Supplier price comparison',
  cheapest_supplier: 'Lowest recorded prices',
  purchase_increases: 'Purchase price increases',
};
const columns = [
  'Product',
  'Supplier',
  'Unit / basis',
  'Currency',
  'Latest',
  'Previous',
  'Change',
  'Date',
];
const periods = [
  null,
  'today',
  'yesterday',
  'this week',
  'last week',
  'this month',
  'last month',
  'this year',
  'last year',
  'last six months',
];

function canRead(req, prefs, intent) {
  if ((intent === terms || intent === alternatives) && req.user?.access?.supplier?.read === false)
    return false;
  return (
    req.assistAccess?.cloud &&
    receivingAccess(req) &&
    require('../utils/access-resolver').canSeeFinancials(req.user) &&
    platform.capabilityAllowed(prefs, 'insights', req.user)
  );
}

const pricePeriod =
  / (?:(?:over|during|for|in) (?:the )?)?((?:last|past) (?:six|6) months|today|yesterday|(?:this|last) (?:week|month|year))$/;
function query(question) {
  let text = question
    .toLowerCase()
    .trim()
    .replace(/[?!.]+$/, '')
    .replace(/\s+/g, ' ')
    .replace(
      /^(?:please )?(?:(?:show|tell|give|find|list|identify|recommend|display)(?: me)? |who (?:is|has|offers) |which )?(?:the |our |my )?/,
      ''
    );
  const suffix = text.match(pricePeriod);
  const period = suffix ? (suffix[1].endsWith('months') ? 'last six months' : suffix[1]) : null;
  if (suffix) text = text.slice(0, suffix.index);
  text = text.replace(/ (?:for|by) (?:each |every |all )?(?:products?|items?|skus?)$/, '');
  if (
    /^(?:(?:compare|rank) )?(?:best |longest |most favourable )?(?:(?:suppliers?|vendors?) (?:with |offer |offers |give |have )?(?:the )?(?:best |longest |most favourable )?(?:(?:purchase|purchasing|credit|payment|buying) )?terms|(?:purchasing|credit|payment|buying) terms (?:across|from|by) (?:suppliers?|vendors?))$/.test(
      text
    )
  )
    return { intent: terms, period };
  if (
    /^(?:alternative|other|backup|alternate|replacement) (?:suppliers?|vendors?)(?: from (?:available |our )?(?:supplier |vendor )?records)?$/.test(
      text
    )
  )
    return { intent: alternatives, period };
  if (/^(?:cheapest|lowest[- ](?:priced?|cost)) (?:suppliers?|vendors?)$/.test(text))
    return { intent: 'cheapest_supplier', period };
  if (
    /^(?:did (?:any |my |our )?(?:suppliers?|vendors?) (?:raise (?:their )?prices?|charge (?:me |us )?more)|did (?:my |our )?(?:purchase|buying) (?:prices?|costs?) go up)$/.test(
      text
    ) ||
    /^(?:products? whose |items? whose )?(?:purchase|supplier|buying) (?:prices?|costs?) (?:increases?|(?:have |has )?(?:increased|gone up|risen))$/.test(
      text
    )
  )
    return { intent: 'purchase_increases', period };
  if (
    /^(?:compare )?(?:(?:supplier|vendor|purchase|buying) (?:prices?|costs?)(?: (?:across|between|by) (?:suppliers|vendors))?)$/.test(
      text
    )
  )
    return { intent: 'supplier_prices', period };
}

function label(value) {
  return String(value || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

function parseComparison(question) {
  const text = label(question)
    .replace(/[?!.]+$/, '')
    .replace(/^who['’]s /, 'who is ');
  // A period-only reply belongs to the preceding report, even without
  // a lead-in. Check before interpreting "only" or "how about" as an item.
  const time = text
    .replace(
      /^(?:what about|how about|and|same for|same report for|show me|show|only|just|for) /,
      ''
    )
    .replace(/ instead$/, '');
  const dateOnly = (' ' + time).match(pricePeriod);
  if (dateOnly?.index === 0)
    return {
      changePeriod: true,
      period: dateOnly[1].endsWith('months') ? 'last six months' : dateOnly[1],
    };
  const direct = query(text);
  const suffix = text.match(pricePeriod);
  const stem = suffix ? text.slice(0, suffix.index) : text;
  const period = suffix ? (suffix[1].endsWith('months') ? 'last six months' : suffix[1]) : null;
  const contextualCheapest =
    /^(?:who|which (?:one|supplier|vendor)) (?:is|was) (?:the )?cheapest(?: (?:one|supplier|vendor))?$/.test(
      stem
    );
  if (direct && !contextualCheapest) return { direct };
  const named = /^(.+?) for (.+)$/.exec(stem);
  const base = named && query(named[1]);
  if (base && named[2].length <= 150) return { direct: { ...base, period, product: named[2] } };
  return { stem, period, direct, contextualCheapest, suffix };
}

function guidance(question, community) {
  const how = /^(?:how (?:do i|can i|to)|where (?:do i|can i)) /i;
  if (!community && !how.test(question.trim())) return;
  const { direct } = parseComparison(question.trim().replace(how, ''));
  return priceInstructions(direct);
}

function priceInstructions(direct) {
  if (!direct) return;
  const { intent, period } = direct;
  const answer = priceSteps(direct);
  if (answer) return { answer, intent, period };
}

function priceSteps(direct) {
  if (direct.intent === 'purchase_increases') {
    const period = direct.period ? ' from ' + direct.period : '';
    return (
      'Open Purchases and find deliveries' +
      period +
      '.\nCompare Unit cost with the previous delivery for the same supplier, item and unit.'
    );
  }
  if (!['cheapest_supplier', 'supplier_prices'].includes(direct.intent)) return;
  if (direct.period)
    return (
      'In Purchases, compare Unit cost on each supplier’s orders from ' +
      direct.period +
      ' for the same item.\nCheck that units, currency and tax match before choosing the lowest price.'
    );
  return 'In Purchases, open each supplier’s order and check Unit cost for the same item.\nCompare matching units, currency and tax treatment.';
}

function costFollowup(text) {
  if (/^(?:which supplier is|who is) (?:the )?next cheapest$/.test(text)) return { next: true };
  const match =
    /^(?:how much for|how much (?:would|will)|what(?:'s| is) (?:the )?total for|what if (?:i|we) buy|how much (?:would|will|could) (?:i|we) save on) ([1-9]\d{0,4})(?: units?| pieces?)?(?: cost)?(?: from (?:them|that supplier|the cheapest supplier))?$/.exec(
      text
    );
  if (match) return { qty: Number(match[1]), saving: text.includes(' save on ') };
}

async function chatQuery(req, question) {
  const {
    stem = '',
    period,
    direct,
    contextualCheapest,
    suffix,
    changePeriod,
  } = parseComparison(question);
  if (!stem && !changePeriod) return direct;
  if (!req.body.conversation_id) return direct;
  const sku = /^(?:sku[: ]+)(.{1,150})$/.exec(stem);
  const other = /^(?:what about|how about|just|only) (.{1,150})$/.exec(stem);
  const cost =
    !changePeriod &&
    !suffix &&
    !req.body.cart_review &&
    !req.body.checkout_draft &&
    costFollowup(stem);
  if (!contextualCheapest && !other && !changePeriod && !sku && !cost) return;
  const previous = await platform.previousAnswer(req, req.body.conversation_id, {
    requireLastMessage: true,
  });
  if (sku) {
    const retry = previous?.price_retry;
    if (retry?.branch === String(req.tenantContext.branchId) && Object.hasOwn(modes, retry.intent))
      return { intent: retry.intent, period: period || retry.period, product: sku[1] };
    return;
  }
  if (
    !previous ||
    !Object.hasOwn(modes, previous.intent) ||
    previous.scope?.branch_id !== String(req.tenantContext.branchId)
  )
    return direct;
  const prior = previous.scope.product;
  if (cost) {
    if (
      !['cheapest_supplier', 'supplier_prices'].includes(previous.intent) ||
      !prior ||
      !previous.scope.product_id
    )
      return;
    const runnerUp = previous.scope.nextSupplier && !stem.endsWith('from the cheapest supplier');
    const intent = cost.next || runnerUp ? 'supplier_prices' : 'cheapest_supplier';
    return {
      intent,
      period: previous.period || null,
      product: prior,
      expectedId: previous.scope.product_id,
      cost: {
        ...cost,
        runnerUp,
        signature: intent === previous.intent ? previous.scope.signature : undefined,
      },
    };
  }
  if (
    other &&
    /\b(?:sales|stock|customers?|payments?|profit|returns?|outlets?|invoices?)\b/.test(other[1])
  )
    return;
  return {
    intent: contextualCheapest ? 'cheapest_supplier' : previous.intent,
    period: period || previous.period || null,
    product: other ? other[1] : prior,
    expectedId: other ? undefined : previous.scope.product_id,
  };
}

// Names can change and SKUs can be reused. Resolve the receipt identity before
// grouping prices so a historical rename does not omit a supplier or mix items.
function resolveProduct(events, product, expectedId) {
  const ids = new Set();
  for (const doc of events)
    for (const line of doc.items) {
      if (line?.item_id && (label(line.item_name) === product || label(line.item_sku) === product))
        ids.add(String(line.item_id));
      if (ids.size > 1)
        return {
          unresolved: 'More than one product matches. Reply with SKU followed by the product code.',
        };
    }
  const [id] = ids;
  if (!id || (expectedId && expectedId !== id))
    return {
      unresolved:
        'No matching purchase found for that product at this outlet in the selected period. Reply with SKU followed by the product code.',
    };
  return { id };
}

function number(value) {
  return typeof value === 'number' ||
    (typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value.trim()))
    ? Number(value)
    : NaN;
}

// Opening an order does not receive stock. Use the first positive movement
// per receipt and product so a split delivery introduces its quoted price once.
// Direct purchases and older installations without logs keep the ledger date.
async function datedReceipts(db, scope, purchases, date) {
  const wall = {
    ...scope,
    is_deleted: { $ne: true },
    deleted: { $ne: true },
    training: { $ne: true },
    is_training: { $ne: true },
  };
  const filter = {
    ...wall,
    ...purchases,
    stock_movement_pending: { $exists: false },
    date: { $lte: date.$lte },
    status: { $nin: ['draft', 'void', 'cancelled'] },
    receiving_status: { $nin: ['Open', 'Ordered', 'Cancelled', 'FullReturn', 'Draft', 'Void'] },
  };
  if (date.$gte)
    filter.$or = [{ date: { $gte: date.$gte } }, { updated_date: { $gte: date.$gte } }];
  const projection = {
    date: 1,
    receiving_id: 1,
    supplier_id: 1,
    supplier_name: 1,
    receiving_status: 1,
    currencyCode: 1,
    'items.item_id': 1,
    'items.item_name': 1,
    'items.item_sku': 1,
    'items.item_unit': 1,
    'items.tax_type': 1,
    'items.item_quantity': 1,
    'items.qty_received': 1,
    'items.item_price': 1,
  };
  const limit = () =>
    Object.assign(new Error('Choose a shorter period for this supplier comparison.'), {
      statusCode: 422,
    });
  const docs = [],
    refs = new Set();
  let lines = 0;
  for await (const doc of db
    .collection('receivings')
    .find(filter, { projection })
    .maxTimeMS(15000)) {
    lines += Array.isArray(doc.items) ? doc.items.length : 0;
    if (lines > 100000 || docs.length >= 100000) throw limit();
    docs.push(doc);
    if (typeof doc.receiving_id === 'string' && doc.receiving_id) refs.add(doc.receiving_id);
  }
  const first = new Map();
  const key = (ref, id) => JSON.stringify([ref, String(id)]);
  if (refs.size) {
    const arrivals = await require('./purchase-arrivals').receiptArrivals(db, wall, [...refs]);
    let count = 0;
    for await (const e of arrivals) {
      if (++count > 200000) throw limit();
      const id = key(e.reference, e.view_item_id);
      // A reversed delivery is evidence against using the order date.
      // A successful retry still supplies the actual first arrival.
      if (e.reversed) {
        if (!first.has(id)) first.set(id, null);
        continue;
      }
      if (!(e.date instanceof Date) || !(number(e.item_quantity) > 0)) continue;
      if (!first.get(id) || e.date < first.get(id)) first.set(id, e.date);
    }
  }
  const events = [];
  for (const doc of docs) {
    const batches = new Map();
    for (const line of Array.isArray(doc.items) ? doc.items : [null]) {
      const arrival = first.get(key(doc.receiving_id, line?.item_id));
      if (arrival === null) continue;
      const at = arrival || doc.date;
      if (at > date.$lte || (date.$gte && at < date.$gte)) continue;
      if (!batches.has(+at)) batches.set(+at, { ...doc, date: at, items: [] });
      batches.get(+at).items.push(line);
    }
    for (const batch of batches.values()) events.push(batch);
  }
  return events.sort((a, b) => b.date - a.date || String(b._id).localeCompare(String(a._id)));
}

// Normalize only measured price trends. Order drafts and supplier offers
// must keep the unit and cost recorded on the actual receipt.
function trendPrice(unit, price) {
  const measure = require('./ask-posnic-sale-draft.service').sellingUnit(unit)?.[0];
  if (measure === 'kg' || measure === 'l') return { unit: measure === 'kg' ? 'kg' : 'L', price };
  if (measure !== 'g' && measure !== 'ml') return { unit, price };
  // Shift the decimal point before comparing. Multiplication can round a
  // matching rate upward and trigger a false increase on the next receipt.
  const [digits, exponent = '0'] = String(price).split('e');
  return {
    unit: measure === 'g' ? 'kg' : 'L',
    price: Number(digits + 'e' + (Number(exponent) + 3)),
  };
}

async function read(req, prefs, intent, period, watch, product, expectedId) {
  if (!canRead(req, prefs, intent))
    throw Object.assign(new Error('Receiving and financial access are required.'), {
      statusCode: 403,
    });
  if (!Object.hasOwn(modes, intent) || !periods.includes(period))
    throw Object.assign(new Error('Choose a valid price report and period.'), { statusCode: 400 });
  const { branchId, licenseId } = req.tenantContext,
    db = await Base.getDb();
  const branch = await db.collection('branches').findOne({ _id: branchId, license: licenseId });
  if (!branch) throw Object.assign(new Error('Choose an available outlet.'), { statusCode: 403 });
  const timezone = branchTimezone(branch);
  const now = watch?.end_date || new Date();
  const months =
    period === 'last six months' && intent === 'supplier_prices'
      ? Array.from({ length: 6 }, (_, i) =>
          moment
            .tz(now, timezone)
            .subtract(5 - i, 'months')
            .format('YYYY-MM')
        )
      : [];
  const range =
    period === 'last six months'
      ? {
          start_date: moment.tz(now, timezone).subtract(5, 'months').startOf('month').toDate(),
          end_date: now,
        }
      : period
        ? reportWindow(period, require('./ask-posnic.service').periodFrom(period), timezone, branch)
        : { end_date: now };
  const date = { $lte: new Date(Math.min(+range.end_date, +now)) };
  if (range.start_date) date.$gte = range.start_date;
  const visibility = await require('./demo-data').filter({ branchId, licenseId });
  const purchases = await require('./purchase-visibility').purchaseScope(req.tenantContext);
  const cursor = await datedReceipts(
    db,
    { branch_id: branchId, license: licenseId },
    purchases,
    date
  );
  const selected = product && resolveProduct(cursor, product, expectedId);
  const offers = [];
  let comparison;
  if (selected?.unresolved) return selected;
  const groups = new Map();
  const historyCounts = { comparable: 0, missingPrevious: 0 };
  // A new receipt can invalidate a comparison even if the conflicting group
  // stays excluded. Bind exports to the source set as well as the output.
  const sources = watch ? null : crypto.createHash('sha256');
  let excluded = 0,
    unopposed = 0;
  // Compare the immutable receiving line price, never the item's current catalog cost.
  for (const doc of cursor) {
    sources?.update(JSON.stringify([doc._id, doc.date]));
    const relevant = !watch || doc.date >= watch.start_date;
    if (!Array.isArray(doc.items) || !doc.supplier_id) {
      if (relevant) excluded++;
      continue;
    }
    for (const line of doc.items) {
      if (selected && String(line?.item_id) !== selected.id) continue;
      const quantity = number(
        line?.qty_received ?? (doc.receiving_status === 'Partial' ? 0 : line?.item_quantity)
      );
      if (!Number.isFinite(quantity) || quantity <= 0 || !line.item_id) {
        if (relevant) excluded++;
        continue;
      }
      const recordedUnit = String(line.item_unit || 'qty')
        .trim()
        .toLowerCase();
      const recordedPrice = number(line.item_price);
      const { unit, price } =
        intent === 'purchase_increases'
          ? trendPrice(recordedUnit, recordedPrice)
          : { unit: recordedUnit, price: recordedPrice };
      const basis = String(line.tax_type || 'unspecified').toLowerCase();
      const currency = String(doc.currencyCode || 'Outlet default').trim();
      const key = JSON.stringify([String(line.item_id), unit, basis, currency]);
      // Receipts are newest first. Older purchases only supply a baseline
      // for an item and supplier already present in this notification window.
      if (!relevant && !groups.get(key)?.has(String(doc.supplier_id))) continue;
      if (!groups.has(key)) groups.set(key, new Map());
      const vendors = groups.get(key),
        id = String(doc.supplier_id);
      if (!vendors.has(id)) vendors.set(id, []);
      const history = vendors.get(id);

      const last = history.at(-1);
      // IDs break cursor ties but do not establish purchase chronology.
      // Collapse agreeing quotes and keep a conflict as an invalid baseline,
      // including when it is the last timestamp before a monitoring window.
      if (last && +last.timestamp === +doc.date) {
        if (last.price !== price) last.price = NaN;
      } else if (
        watch ? !last || last.timestamp >= watch.start_date : history.length < 2 || months.length
      ) {
        // Newest first. Include one comparable purchase before the reporting
        // window so the first increase and intermediate increases are visible.
        history.push({
          supplierId: id,
          timestamp: doc.date,
          price,
          product:
            [line.item_name, line.item_sku].filter(Boolean).join(' · ') || String(line.item_id),
          vendor: String(doc.supplier_name || id),
          unit: unit + ' · ' + basis,
          currency,
          day: moment.tz(doc.date, timezone).format('YYYY-MM-DD'),
        });
      }
    }
  }
  const rows = [],
    monthlyRows = [],
    tradeoffs = [];
  const suppliers =
    intent === terms || intent === alternatives
      ? await activeSuppliers(
          db,
          { license: licenseId, branch_id: branchId, ...visibility },
          groups
        )
      : null;
  const valid = (x) => Number.isFinite(x?.price) && x.price > 0;
  if (intent === terms || intent === alternatives) {
    // Resolve names once across all products, after applying outlet visibility.
    const names = new Map();
    for (const vendors of groups.values())
      for (const [id, [latest]] of vendors) {
        if (!valid(latest) || (suppliers && !suppliers.has(id))) continue;
        const account = suppliers?.get(id);
        const name = String(account?.company_name || account?.name || latest.vendor).trim() || id;
        if (!names.has(id) || latest.timestamp > names.get(id).timestamp)
          names.set(id, { name, timestamp: latest.timestamp });
      }
    const labels = require('./ai-assist-supplier-labels')(
      new Map(Array.from(names, ([id, v]) => [id, v.name]))
    );
    for (const vendors of groups.values())
      for (const [id, [latest]] of vendors) {
        if (labels.has(id)) latest.vendor = labels.get(id);
      }
  }
  for (const vendors of groups.values()) {
    if (watch) {
      for (const history of vendors.values()) {
        for (let n = 0; n < history.length; n++) {
          const current = history[n],
            previous = history[n + 1];
          if (current.timestamp < watch.start_date) break;
          if (!valid(current) || (previous && !valid(previous))) {
            excluded++;
            continue;
          }
          if (!previous || current.price <= previous.price) continue;
          rows.push([
            current.product + ' · ' + current.unit,
            current.vendor,
            current.currency,
            String(previous.price),
            String(current.price),
            current.day,
          ]);
        }
      }
      continue;
    }
    const candidates = [...vendors.values()]
      .filter(([latest]) => valid(latest) && (!suppliers || suppliers.has(latest.supplierId)))
      .sort(([a], [b]) => a.price - b.price);
    excluded += vendors.size - candidates.length;
    if (selected && groups.size === 1 && candidates.length) {
      const [best, second, third] = candidates.slice(0, 3).map((history) => history[0]);
      const policy = require('../utils/currency').policy(branch);
      comparison = {
        best,
        second,
        third,
        digits: policy.currencyDigits,
        currency: policy.currencyCode,
      };
    }
    if (intent === terms) {
      const count = compareTerms(rows, candidates, suppliers, tradeoffs);
      excluded += candidates.length - count;
      if (count === 1) unopposed++;
      continue;
    }
    if (candidates.length === 1) unopposed++;
    if (intent === alternatives) {
      // Candidates are already in price order. Prefer the lower cost on a date tie.
      const base = candidates
        .map(([latest]) => latest)
        .sort((a, b) => b.timestamp - a.timestamp)[0];
      for (const [other] of candidates) {
        if (other === base) continue;
        const diff = other.price - base.price;
        const delta =
          diff === 0
            ? 'Same price'
            : Math.abs((diff * 100) / base.price).toFixed(2) +
              '% ' +
              (diff < 0 ? 'lower' : 'higher');
        rows.push([
          base.product,
          other.vendor,
          base.unit,
          base.currency,
          other.price,
          base.vendor + ' (' + base.price + ')',
          delta,
          other.day,
        ]);
      }
      continue;
    }
    for (const history of candidates) {
      const [latest, previous] = history;
      if (months.length) {
        const prices = months.map((month) => {
          const close = history.find((entry) => entry.day.startsWith(month));
          return valid(close) ? close.price : '—';
        });
        monthlyRows.push([
          latest.product,
          latest.vendor + ' · ' + latest.unit + ' · ' + latest.currency,
          ...prices,
        ]);
      }
      if (intent === 'cheapest_supplier' && latest.price !== candidates[0][0].price) break;
      if (selected && intent === 'cheapest_supplier') offers.push(latest);
      if (intent === 'purchase_increases') {
        if (!valid(previous)) {
          historyCounts.missingPrevious++;
          continue;
        }
        historyCounts.comparable++;
        if (latest.price <= previous.price) continue;
      }
      const change = valid(previous)
        ? (((latest.price - previous.price) * 100) / previous.price).toFixed(2) + '%'
        : '—';
      rows.push([
        latest.product,
        latest.vendor,
        latest.unit,
        latest.currency,
        latest.price,
        valid(previous) ? previous.price : '—',
        change,
        latest.day,
      ]);
    }
  }
  rows.sort(
    (a, b) =>
      a[0].localeCompare(b[0]) ||
      a[2].localeCompare(b[2]) ||
      a[3].localeCompare(b[3]) ||
      a[4] - b[4] ||
      a[1].localeCompare(b[1])
  );
  monthlyRows.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
  const monthly = monthlyRows.length
    ? { columns: ['Product', 'Supplier / basis', ...months], rows: monthlyRows }
    : undefined;
  const signature = crypto
    .createHash('sha256')
    .update(
      JSON.stringify([
        intent,
        period,
        rows,
        monthly,
        excluded,
        sources?.digest('hex'),
        // A supplier can be renamed or share a name with another account.
        // Bind ranked choices to the receipt identities as well as visible prices.
        ...(intent === 'supplier_prices' && comparison
          ? [comparison.best.supplierId, comparison.second?.supplierId]
          : []),
        ...(selected ? [product, selected.id, offers.map((x) => x.supplierId)] : []),
      ])
    )
    .digest('hex');
  return {
    rows,
    signature,
    excluded,
    timezone,
    unopposed,
    historyCounts,
    monthly,
    tradeoffs,
    productId: selected?.id,
    comparison,
    offer: offers.length === 1 ? offers[0] : undefined,
  };
}

// Only a complete order request immediately after the report may reuse a price.
function orderQuantity(question) {
  const text = require('./ai-assist-request-prefix').conversationalBody(question);
  const match =
    /^(?:(?:can|could|would) you (?:please )?)?(?:buy|order|reorder|(?:prepare|create|make|draft|raise|place) (?:a |an |the )?(?:purchase order|po|order) for) ([1-9]\d{0,4})(?: units?| pieces?| of (?:it|them))?(?: from (?:them|that supplier|this supplier|the cheapest supplier))?(?: at (?:that|this|the same) price)?$/.exec(
      text
    );
  return match && Number(match[1]);
}

async function guideFollowup(req, question) {
  if (!req.body.conversation_id) return;
  const qty = orderQuantity(question);
  const follow = parseComparison(question);
  if (!qty && !follow.contextualCheapest && !follow.changePeriod) return;
  const previous = await platform.previousAnswer(req, req.body.conversation_id, {
    requireLastMessage: true,
  });
  if (
    previous?.mode !== 'purchase_guide' ||
    previous.price_guide_branch !== String(req.tenantContext.branchId)
  )
    return;
  if (!qty && (follow.changePeriod || follow.period || previous.price_guide?.period))
    return priceInstructions({
      intent: follow.contextualCheapest ? 'cheapest_supplier' : previous.price_guide?.intent,
      period: follow.period || previous.price_guide?.period,
    });
  const answer = qty
    ? 'In Purchases, choose Create purchase order and select the supplier and item.\nEnter ' +
      qty +
      ' units, verify the unit cost and choose Save as draft.'
    : 'In Purchases, compare Unit cost on each supplier’s latest order for this item.\nCheck that units, currency and tax match before choosing the lowest price.';
  return { answer, intent: qty ? undefined : 'cheapest_supplier' };
}

function explicitPriceOrder(question) {
  return /\bfrom\s+the\s+cheapest\s+supplier\b/i.test(question) && !!orderQuantity(question);
}

async function orderRequest(req, question) {
  if (!req.assistAccess.cloud || !req.body.conversation_id) return;
  const qty = orderQuantity(question);
  if (!qty) return;
  const previous = await platform.previousAnswer(req, req.body.conversation_id, {
    requireLastMessage: true,
  });
  const cheapest = explicitPriceOrder(question);
  const ranked =
    previous?.intent === 'supplier_prices' && (previous.scope?.nextSupplier || cheapest);
  if (!ranked && previous?.intent !== 'cheapest_supplier') return;
  const { branch_id, signature, product, product_id } = previous.scope || {};
  return {
    qty,
    source: {
      branch_id,
      signature,
      product,
      product_id,
      period: previous.period,
      ...(ranked && { rank: cheapest ? 1 : 2 }),
    },
  };
}

async function checkedOffer(req, prefs, source, currency) {
  if (
    !require('./ai-assist-operator').allowed(req.user, 'supplier', 'read') ||
    !canRead(req, prefs, 'cheapest_supplier')
  )
    throw Object.assign(Error('Supplier, receiving and financial access are required.'), {
      statusCode: 403,
    });
  const { branch_id, signature, product, product_id, period } = source;
  if (branch_id !== String(req.tenantContext.branchId) || !product || !product_id || !signature)
    throw Error('Compare prices for one product at this outlet before ordering.');
  const current = await read(
    req,
    prefs,
    source.rank ? 'supplier_prices' : 'cheapest_supplier',
    period,
    undefined,
    product,
    product_id
  );
  if (current.signature !== signature)
    throw Error('The supplier comparison changed. Check the latest prices before ordering.');
  let offer = current.offer;
  if (source.rank) {
    const { best, second, third } = current.comparison || {};
    if (best && best.price !== second?.price) {
      if (source.rank === 1) offer = best;
      if (source.rank === 2 && second && second.price !== third?.price) offer = second;
    }
  }
  if (!offer) throw Error('Choose one supplier and unit cost before ordering.');
  if (
    !currency ||
    offer.currency !== currency ||
    offer.unit !== 'qty · exclusive' ||
    !/^\d{1,8}(?:\.\d{1,2})?$/.test(String(offer.price))
  )
    throw Error('Check the purchase unit, tax and outlet currency before using this price.');
  if (!/^[a-f\d]{24}$/i.test(offer.supplierId) || !/^[a-f\d]{24}$/i.test(product_id))
    throw Error('Check the product and supplier in the catalog before ordering.');
  return offer;
}

async function prepareOrder(req, prefs, model, request, currency) {
  const { qty, source } = request;
  const offer = await checkedOffer(req, prefs, source, currency);
  const supplier = await require('./ai-assist-inventory-chat').orderSupplier(model, {
    id: offer.supplierId,
    name: offer.vendor,
  });
  const service = require('./ai-assist-pdf-purchase');
  const draft = await service.prepare(model, {
    source: 'document',
    lines_text: qty + ' x ' + source.product_id + ' @ ' + offer.price,
  });
  const order = draft.orders[0],
    line = order?.items[0];
  if (
    draft.orders.length !== 1 ||
    order.items.length !== 1 ||
    line.item_id !== source.product_id ||
    line.qty_ordered !== qty ||
    line.unit_cost !== offer.price ||
    order.supplier_id !== supplier.id ||
    order.supplier_name !== supplier.name
  )
    throw Error(
      'The catalog assignment does not match the comparison. Check the supplier before ordering.'
    );
  return {
    ...draft,
    requested_supplier: supplier,
    price_source: { ...source, day: offer.day },
    review_currency: currency,
  };
}

async function recheckOrder(req, prefs, payload) {
  const offer = await checkedOffer(req, prefs, payload.price_source, payload.review_currency);
  const order = payload.orders[0],
    line = order?.items[0];
  if (
    payload.orders.length !== 1 ||
    order.items.length !== 1 ||
    line.item_id !== payload.price_source.product_id ||
    offer.day !== payload.price_source.day ||
    offer.price !== line.unit_cost ||
    offer.supplierId !== order.supplier_id ||
    offer.vendor !== order.supplier_name
  )
    throw Error('The order no longer matches the comparison. Review supplier prices again.');
}

// Use one price per supplier from the same product, unit, tax basis and
// currency group. Compare in minor units and never assume tax or freight.
function purchaseEstimate(comparison, cost) {
  if (!comparison)
    return 'Choose one product with matching units, currency and tax treatment before comparing costs.';
  const { best, second, third, digits, currency } = comparison;
  if (best.price === second?.price)
    return 'Several suppliers share the lowest price. Choose one before estimating an order.';
  if (!currency || currency !== best.currency || !/^qty · (?:exclusive|inclusive)$/.test(best.unit))
    return 'Check the purchase unit, tax and outlet currency before estimating this cost.';
  const { units } = require('./ai-assist-daily-ledger');
  const amount = units(best.price, digits);
  const other = second && units(second.price, digits);
  const format = (value) =>
    currency + ' ' + require('./ai-assist-stock-value').format(value, digits);
  const tax = best.unit.endsWith('exclusive') ? 'before tax' : 'including tax';
  if (amount === null || other === null)
    return 'Check the recorded unit price precision before comparing costs.';
  if (cost.next || cost.runnerUp) {
    if (!second) return 'There is no second comparable supplier for this item.';
    if (third?.price === second.price)
      return 'Several suppliers share the next lowest price. Check the comparison below.';
    if (cost.runnerUp && !cost.next) {
      const qty = BigInt(cost.qty);
      return (
        second.vendor +
        ' · ' +
        cost.qty +
        ' × ' +
        format(other) +
        ' = ' +
        format(qty * other) +
        ' ' +
        tax +
        '.\n' +
        format((other - amount) * qty) +
        ' more than ' +
        best.vendor +
        '. Extra charges excluded.'
      );
    }
    return (
      second.vendor +
      ' · ' +
      format(other) +
      ' per unit ' +
      tax +
      '.\nLast received ' +
      second.day +
      '.'
    );
  }
  const qty = BigInt(cost.qty);
  const summary =
    best.vendor +
    ' · ' +
    cost.qty +
    ' × ' +
    format(amount) +
    ' = ' +
    format(qty * amount) +
    ' ' +
    tax +
    '.';
  if (cost.saving && !second) return summary + '\nNo second supplier to compare.';
  return (
    summary +
    '\n' +
    (second ? 'Save ' + format((other - amount) * qty) + ' vs ' + second.vendor + '. ' : '') +
    'Based on receipts. Extra charges excluded.'
  );
}

function increaseSummary(rows, { comparable, missingPrevious }, period) {
  const lines = [];
  const count = rows.length;
  if (count === 1) {
    const [product, supplier, basis, currency, latest, previous, change] = rows[0];
    const unit = basis.split(' · ')[0];
    const per = ['kg', 'L'].includes(unit) ? ' per ' + unit : '';
    lines.push(`${product} · ${supplier} · ${currency} ${previous} → ${latest}${per} (+${change})`);
  }
  if (comparable) {
    const increases =
      count === 1 ? '1 purchase price increase' : (count || 'No') + ' purchase price increases';
    lines.push(
      increases +
        ' in ' +
        comparable +
        (comparable === 1 ? ' comparison' : ' comparisons') +
        (period ? ' · ' + period : '') +
        '.'
    );
  }
  if (missingPrevious) {
    lines.push(
      'No comparable previous price for ' +
        missingPrevious +
        (missingPrevious === 1 ? ' entry' : ' entries') +
        (period && !comparable ? ' · ' + period : '') +
        '.'
    );
  }
  return lines.join('\n');
}

async function fromChat(req, question, prefs, { intent, period, product, expectedId, cost }) {
  const result = await read(req, prefs, intent, period, undefined, product, expectedId);
  if (cost?.signature && result.signature !== cost.signature)
    result.unresolved =
      'The supplier comparison changed. Compare prices again before estimating an order.';
  if (result.unresolved) {
    const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
      question,
    });
    const response = { intent: 'clarification', answer: result.unresolved, conversation_id };
    await platform.saveMessage(req, conversation_id, 'assistant', {
      ...response,
      price_retry: { intent, period, branch: String(req.tenantContext.branchId) },
    });
    return response;
  }
  const { rows, signature, excluded, timezone, unopposed, monthly, tradeoffs, productId } = result;
  const summary =
    (intent === 'purchase_increases' && increaseSummary(rows, result.historyCounts, period)) ||
    (rows.length
      ? rows.length +
        (rows.length === 1 ? ' result' : ' results') +
        ' · ' +
        (period || 'all recorded dates') +
        '.'
      : intent === alternatives
        ? 'No comparable alternative supplier found for this outlet and period.'
        : 'No matching purchase prices for this outlet and period.');
  const note = [
    intent === terms
      ? 'Current supplier terms alongside the latest received unit prices. Compare only the same product, unit, tax basis and currency. Longest credit uses known terms only. Freight and other charges are excluded. Confirm quotes and invoice due dates with the supplier.'
      : intent === alternatives
        ? 'Active outlet suppliers ranked by unit price against the latest usable price for each product, unit, tax basis and currency. Ties use the lowest price. Extra charges excluded. Confirm current availability and prices before ordering.'
        : 'Latest and previous purchase prices by supplier. Compare like units, tax treatment and currency. Extra charges excluded.',
    rows.length && intent !== 'purchase_increases' && unopposed
      ? 'Only one supplier recorded for ' + unopposed + ' of the comparison groups.'
      : '',
    excluded ? excluded + ' unavailable, ambiguous or invalid entries excluded.' : '',
  ]
    .filter(Boolean)
    .join(' ');
  const overview = cost
    ? purchaseEstimate(result.comparison, cost)
    : productId && intent === 'cheapest_supplier' && rows.length === 1
      ? rows[0][0] +
        ' · ' +
        rows[0][1] +
        ' · ' +
        rows[0][3] +
        ' ' +
        rows[0][4] +
        ' per ' +
        rows[0][2]
          .replace(/^qty · /, 'unit · ')
          .replace(/ · exclusive$/, ' before tax')
          .replace(/ · inclusive$/, ' including tax')
          .replace(/ · unspecified$/, ' (tax basis unknown)') +
        '\n' +
        (unopposed ? 'Only recorded supplier' : 'Lowest recorded price') +
        ' · ' +
        (period || 'all recorded dates')
      : tradeoffs.length
        ? summary + ' ' + tradeoffs[0]
        : summary;
  const data = {
    intent,
    period,
    scope: {
      branch_id: String(req.tenantContext.branchId),
      timezone,
      signature,
      ...(productId && { product, product_id: productId }),
      ...((cost?.next || cost?.runnerUp) && { nextSupplier: true }),
    },
    answer: overview,
    summary: overview,
    link: '#/receivings',
    presentation: {
      version: 1,
      title: modes[intent],
      columns: headers(intent),
      rows: rows.slice(0, 50),
      paginate: true,
      layout: 'priceComparison',
      totalRows: rows.length,
      fullNote: note,
      note:
        note + (rows.length > 50 ? ' Showing the first 50. Download the CSV for all results.' : ''),
    },
  };
  if (monthly) {
    data.presentations = [
      data.presentation,
      {
        version: 1,
        monthly: true,
        totalRows: monthly.rows.length,
        fullNote:
          'Last recorded price each month, including the current month to date. A dash means no usable price.',
        title: 'Monthly unit prices',
        columns: monthly.columns,
        rows: monthly.rows.slice(0, 50),
        paginate: true,
        layout: 'priceComparison',
        note:
          'Last recorded price each month, including the current month to date. A dash means no usable price.' +
          (monthly.rows.length > 50 ? ' Download monthly CSV for all rows.' : ''),
      },
    ];
  }
  data.conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
    question,
  });
  await platform.saveMessage(req, data.conversation_id, 'assistant', data);
  return data;
}

async function exportRows(req, res) {
  const { report_branch, intent, period, signature } = req.body;
  if (report_branch !== String(req.tenantContext.branchId))
    throw Object.assign(new Error('Open this report in the current outlet.'), { statusCode: 403 });
  const { product } = req.body;
  if (
    product !== undefined &&
    (typeof product !== 'string' || !label(product) || product.length > 150)
  )
    throw Object.assign(new Error('Choose a valid product.'), { statusCode: 400 });
  const data = await read(
    req,
    await platform.getPreferences(req),
    intent,
    period,
    undefined,
    label(product)
  );
  if (data.unresolved || data.signature !== signature)
    throw Object.assign(new Error('Supplier prices changed. Run the report again.'), {
      statusCode: 409,
    });
  if (req.body.monthly === true && !data.monthly)
    throw Object.assign(new Error('Monthly history unavailable.'), { statusCode: 400 });
  return res.json({
    type: 'success',
    data: req.body.monthly === true ? data.monthly : { columns: headers(intent), rows: data.rows },
  });
}

async function priceAlerts(req, prefs, range) {
  const { rows, excluded } = await read(req, prefs, 'purchase_increases', null, range);
  if (rows.length > 500) throw new Error('Choose a shorter supplier monitoring interval.');
  return {
    quiet: !rows.length && !excluded,
    source: 'Received supplier prices',
    answer:
      rows.length +
      ' supplier price increase' +
      (rows.length === 1 ? '' : 's') +
      ' recorded.' +
      (excluded
        ? ' Review ' +
          excluded +
          ' incomplete entries in Purchases. Check for conflicting prices at the same time.'
        : ''),
    metrics: [],
    tables: rows.length
      ? [
          {
            title: 'Received unit prices',
            columns: ['Product / basis', 'Supplier', 'Currency', 'Previous', 'New', 'Received'],
            rows,
            note: 'Prices use the first recorded stock arrival per item, or the purchase date if no movement was logged. Gram and millilitre rates are shown per kg and L. Each price is compared with the previous receipt from the same supplier for the same product, unit, tax basis and currency.',
          },
        ]
      : [],
  };
}

module.exports = {
  priceAlerts,
  canRead,
  query,
  chatQuery,
  explicitPriceOrder,
  orderRequest,
  guideFollowup,
  prepareOrder,
  recheckOrder,
  guidance,
  fromChat,
  exportRows,
  intents: Object.keys(modes),
};
