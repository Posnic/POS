'use strict';

const { createHash } = require('node:crypto');
const { policy } = require('../utils/currency');
const demoData = require('./demo-data');

const intent = 'stock_valuation';
const pageSize = 200;

function inquiry(text) {
  const q = text
    .toLowerCase()
    .replace(/[?.!]+$/, '')
    .trim();
  return (
    /^(?:(?:please|show|me|tell|give|calculate|check|what|what's|how much|is|are|our|my|the|current|total|today's|value of|valuation of)\s+)*(?:stock|inventory|goods on hand|stock on hand)(?:\s+(?:worth|valuation|value|report|today|now|currently|on hand|at cost|at purchase cost|at this outlet|right now))*$/.test(
      q
    ) && /\b(?:value|valuation|worth)\b/.test(q)
  );
}
// Resolve the requested measure separately from the location, time and product scope.
// Retail and acquisition totals can differ even when the quantities are identical.
// Limit this shortcut to the entire current outlet. Historical valuations,
// category filters and named locations must retain their explicit scope.
function currentCapital(text) {
  if (
    /^how much (?:money |cash |capital )?(?:is |do we have )?(?:sitting )?on (?:the |our |my )?shelves at (?:purchase |buying )?cost[?.!]*$/i.test(
      text.trim()
    )
  )
    return true;
  return /^(?:(?:how much|what amount of) (?:money|capital|cash) (?:is |do we have )?|how much (?:is |do we have )?)(?:tied up|invested) in (?:(?:the|our|my) )?(?:current )?(?:inventory|stock|merchandise|goods on hand)(?: today| right now| at cost)?[?.!]*$/i.test(
    text.trim()
  );
}
function measure(text) {
  if (require('./ai-assist-income-language').soldCost(text)) return null;
  if (require('./ai-assist-income-language').incomeAfterCosts(text)) return null;
  if (currentCapital(text)) return 'cost';
  const q = text
    .toLowerCase()
    .replace(/\bwhat (?:we|i) paid for (?:it|them)(?=[?.!]*$)/, 'purchase cost');
  if (
    /\b(?:set|update|raise|lower|adjust|edit|change|discount|sell|order|buy|transfer|add|create|delete|compare|profit|margin|below cost|missing|without|expired|expiry|expiring|slow|sales|cost of goods sold|sold yesterday|delivery|shipping|freight|unit cost|per unit|reorder|wastage|lost|loss|count|out of stock|write.off|turnover|tax)\b/i.test(
      q
    )
  )
    return null;
  const retail =
    /\b(?:retail|(?:selling|ticket|shelf|list)\s+(?:prices?|value|worth))\b|விற்பனை (?:மதிப்பு|விலை)|बिक्री (?:मूल्य|कीमत)|(?:valor|precio) de venta/u.test(
      q
    );
  const cost =
    /\b(?:paid|pay|costs?|invested|investment|tied up|capital)\b|கொள்முதல்|खरीद लागत|costó|coste|costo/u.test(
      q
    );
  const stock =
    /\b(?:inventory|stock|merchandise|on hand|on (?:our |the )?shelves|goods|remaining units?|unsold units?|mercancía|existencias|inventario)\b|சரக்கு|கையிருப்பு|माल|स्टॉक/u.test(
      q
    );
  const value =
    /\b(?:worth|value|valuation|total|how much|paid|pay|capital|cost|invested|costó)\b|மதிப்பு|விலை|लागत|मूल्य|कीमत|valor|precio|costo|coste/u.test(
      q
    );
  if (
    !value ||
    (!stock &&
      !(/\b(?:invested in|tied up in)\b/.test(q) && /\b(?:alone|department|category)\b/.test(q)))
  )
    return null;
  if (!retail && !cost && !/\b(?:worth|value|valuation)\b/.test(q)) return null;
  if (/\b(?:cost of goods|cogs)\b/i.test(q)) return null;
  // Do not substitute the outlet total for a subset or an earlier snapshot.
  const historical =
    /\b(?:stood|during|earlier|before|after|through|until|as at|monday|tuesday|wednesday|thursday|friday|saturday|sunday|ayer|anterior)\b|நேற்று|கடந்த|மட்டும்|कल|पिछले|सिर्फ|केवल|únicamente|solo |la semana|el mes/u;
  const subset =
    /\b(?:alone|department|category|categories|from|other than|across|branch|another|location|discontinued|clearance|low|below|less than|above|under|overstock|over|inventory of|stock of)\b/;
  const qualifier =
    /\b(?:at (?!(?:(?:our|the|normal|current|fixed) )*(?:retail|cost|purchase|selling|ticket|shelf|list|this outlet))|in (?!total|inventory|stock|the shop|the store|merchandise)|for (?!everything|all |the (?:goods|stock|inventory)|our (?:goods|stock|inventory)))/;
  const modifier = /\b([\p{L}]+)\s+(?:inventory|stock)\b/u.exec(q);
  const whole =
    /^(?:a|our|my|the|all|this|current|total|entire|remaining|unsold|available|tracked|active|onhand|in|of|for|is|does|show|calculate|value|retail|selling|much|hand|s|today)$/;
  if (
    unsupported(q) ||
    historical.test(q) ||
    subset.test(q) ||
    qualifier.test(q) ||
    (modifier && !whole.test(modifier[1]))
  )
    return 'unsupported';
  if (!stock) return null;
  return retail ? 'retail' : 'cost';
}
async function select(req, text) {
  const q = text
    .normalize('NFC')
    .trim()
    .replace(/^¿/, '')
    .replace(/[.?!।]+$/, '');
  // Only accept an explicit basis with the entire current inventory.
  if (
    /^(?:வாங்கு|கொள்முதல்) விலையில் (?:ஸ்டாக்|கையிருப்பு) (?:மொத்த )?மதிப்பு (?:என்ன|எவ்வளவு)$/u.test(
      q
    )
  )
    return { basis: 'cost' };
  const localBasis =
    /^(खरीद मूल्य|खरीद लागत|बिक्री मूल्य) के आधार पर (?:वर्तमान |मौजूदा )?(?:स्टॉक|माल) (?:का )?मूल्य (?:क्या है|कितना है)$/u.exec(
      q
    ) ||
    /^(கொள்முதல் செலவின|கொள்முதல் விலை|விற்பனை விலை) அடிப்படையில் (?:தற்போதைய )?(?:ஸ்டாக்|கையிருப்பு) மதிப்பு (?:எவ்வளவு|என்ன)$/u.exec(
      q
    );
  if (localBasis) return { basis: /^(बिक्री|விற்பனை)/u.test(localBasis[1]) ? 'retail' : 'cost' };
  // The price basis and the stock scope must both be explicit. Do not
  // turn a historical or filtered Portuguese query into an outlet total.
  if (/\bestoque\b/iu.test(q) && /\b(?:valor|custo|preço)\b/iu.test(q)) {
    const match =
      /^(?:(?:qual (?:é )?o |mostre (?:o )?|calcule (?:o )?)?)(?:(valor de venda|preço de venda|custo de compra) do estoque(?: atual)?|(?:valor (?:atual |total )?do|quanto vale (?:todo )?o) estoque(?: atual)? (?:pelo |a |ao |por )(custo(?: de compra)?|preço de venda|valor de venda))$/iu.exec(
        require('./ai-assist-request-prefix').conversationalBody(q)
      );
    if (!match) return { unsupported: true };
    return { basis: /venda$/iu.test(match[1] || match[2]) ? 'retail' : 'cost' };
  }
  const specific = /^(.+?) (?:for|in) (?:the )?category\s+(.{1,100})$/i.exec(q);
  if (specific) {
    const basis = measure(specific[1]);
    if (inquiry(specific[1]) || basis === 'retail' || basis === 'cost')
      return { category: specific[2].trim(), basis: basis === 'retail' ? 'retail' : 'cost' };
  }
  if (inquiry(q.replace(/ by category$/i, ''))) return {};
  const switchTo =
    /^(?:and |how about |what about )?(?:at |using )?(retail|selling prices?|purchase cost|cost|விற்பனை மதிப்பு|கொள்முதல் மதிப்பு|बिक्री मूल्य|खरीद लागत|(?:y )?(?:al costo|precio de venta|valor de venta))$/iu.exec(
      q
    );
  const next =
    /^(?:only|just|what about|how about|filter by category|வகை|श्रेणी|categoría)\s+(?:the )?(?:category )?(.{1,100})$/i.exec(
      q
    );
  if (
    req?.body?.conversation_id &&
    (next ||
      switchTo ||
      /^(?:all categories|by category|அனைத்து வகைகள்|सभी श्रेणियाँ|todas las categorías)$/i.test(q))
  ) {
    const prior = await require('./ask-posnic-platform.service').previousAnswer(
      req,
      req.body.conversation_id
    );
    if (prior?.intent === intent && prior.catalog_branch === String(req.tenantContext.branchId)) {
      const basis = prior.basis === 'retail' ? 'retail' : 'cost';
      if (switchTo)
        return {
          category: prior.category,
          basis: /cost|கொள்முதல்|खरीद/iu.test(switchTo[1]) ? 'cost' : 'retail',
        };
      if (!next) return { basis };
      if (
        !measure(next[1]) &&
        !unsupported(next[1]) &&
        !/\b(?:sales|revenue|orders?|profit|tax|balance|this|today|now|returns?|purchases?|expenses?|customers?|staff)\b/i.test(
          next[1]
        )
      )
        return { category: next[1].trim(), basis };
    }
  }
  const basis = measure(q);
  if (basis === 'unsupported') return { unsupported: true };
  if (basis === 'cost' && currentCapital(q)) return { basis };
  // Unambiguous valuation requests need no provider call.
  if (
    basis &&
    /\b(?:inventory|stock|goods|mercancía|inventario|existencias)\b|சரக்கு|கையிருப்பு|माल|स्टॉक/iu.test(
      q
    ) &&
    !/\b(?:tied up|merchandise)\b/i.test(q)
  )
    return { basis };
  return null;
}
function unsupported(text) {
  return /\b(?:last|ago|since|yesterday|tomorrow|month|year|week|as of|between|opening|closing|fifo|weighted|average|tax|branches|outlets|stores|warehouses?|only|except|excluding|sku|brand|supplier|expired|damaged|slow|dead|ageing|aging|historical|history|previous|compare|margin|profit|discount|forecast|projected)\b|\d/i.test(
    text
  );
}

// Preserve the recorded decimal digits until the line extension has been rounded.
// Binary floating-point multiplication can lose a half minor unit.
function decimal(raw, places) {
  if (
    !['string', 'number'].includes(typeof raw) &&
    raw?._bsontype !== 'Decimal128' &&
    raw?._bsontype !== 'Long'
  )
    return null;
  const text = String(raw).trim();
  if (text.length > 50 || !/^-?(?:\d+\.?\d*|\.\d+)$/.test(text)) return null;
  const [whole, tail = ''] = text.replace(/^-/, '').split('.');
  const fraction = tail.replace(/0+$/, '');
  if (fraction.length > places || whole.length > 16) return null;
  return {
    text,
    units: BigInt((whole || '0') + fraction) * (text.startsWith('-') ? -1n : 1n),
    divisor: 10n ** BigInt(fraction.length),
  };
}
function format(amount, digits) {
  const s = amount.toString().padStart(digits + 1, '0');
  return digits ? s.slice(0, -digits) + '.' + s.slice(-digits) : s;
}
function extend(q, price, factor) {
  if (!q || q.units < 0n) return null;
  if (!q.units) return 0n;
  if (!price || price.units < 0n) return null;
  const divisor = q.divisor * price.divisor;
  return (q.units * price.units * factor + divisor / 2n) / divisor;
}
const label = (value) =>
  String(value ?? '')
    .trim()
    .slice(0, 200);
function line(p, digits, labels) {
  const factor = 10n ** BigInt(digits);
  const shared = new Set((p.branch_access || []).map((b) => String(b.branch_id))).size > 1;
  const qty = decimal(p.available_quantity, 3);
  const cost = decimal(
    [p.company_price, p.cost_price, p.purchase_price].find((v) => v != null && String(v).trim()),
    10
  );
  const price = [true, 'true', 1, '1'].includes(p.open_price) ? null : decimal(p.selling_price, 10);
  const category = label(p.category_name) || 'Uncategorised';
  const costValue = shared ? null : extend(qty, cost, factor);
  const retailValue = shared ? null : extend(qty, price, factor);
  const statuses = labels?.status || [
    'Shared balance',
    'Check quantity',
    'Negative stock',
    'Check cost',
    'Check selling price',
    'Included',
  ];
  const status =
    statuses[
      shared
        ? 0
        : !qty
          ? 1
          : qty.units < 0n
            ? 2
            : costValue === null
              ? 3
              : retailValue === null
                ? 4
                : 5
    ];
  const display = (n) => (n === null ? '—' : format(n, digits));
  return {
    id: String(p._id),
    category,
    costValue,
    retailValue,
    row: [
      label(p.name) || 'Unnamed item',
      label(p.itemid || p.sku),
      category,
      qty ? qty.text + (p.unit ? ' ' + label(p.unit) : '') : '—',
      cost && cost.units >= 0n ? cost.text : '—',
      display(costValue),
      display(retailValue),
      status,
    ],
  };
}
function fingerprint(columns, batch) {
  return createHash('sha256')
    .update(JSON.stringify([columns, batch.map((l) => [l.id, l.row])]))
    .digest('hex');
}

async function read(req, items, match, exportPage, category, basis = 'cost', locale = 'en') {
  const labels = require('./ai-assist-valuation-language').labels(locale);
  const atRetail = basis === 'retail';
  const { branchId, licenseId } = req.tenantContext;
  const branch = await req.db.collection('branches').findOne({ _id: branchId, license: licenseId });
  if (!branch) throw Object.assign(new Error('Current outlet unavailable.'), { statusCode: 403 });
  const { currencyCode: currency, currencyDigits: digits } = policy(branch);
  if (!currency)
    throw Object.assign(new Error('Set the outlet currency before valuing stock.'), {
      statusCode: 409,
    });
  const { branch_id: outlet, ...catalog } = match;
  const filter = {
    ...catalog,
    ...(await demoData.filter({ branchId, licenseId })),
    track_inventory: { $in: [true, 'true'] },
    $or: [
      { 'branch_access.branch_id': outlet },
      { 'branch_access.0': { $exists: false }, branch_id: outlet },
    ],
    ...(exportPage?.after ? { _id: { $gt: exportPage.after } } : {}),
  };
  if (category) {
    if (typeof category !== 'string' || category.length > 100 || !category.trim())
      throw Object.assign(new Error('Choose a category name.'), { statusCode: 400 });
    filter.category_name = {
      $regex: '^' + category.trim().replace(/[.*+?^${()}|[\]\\]/g, '\\$&') + '$',
      $options: 'i',
    };
  }
  const projection = {
    name: 1,
    itemid: 1,
    sku: 1,
    unit: 1,
    available_quantity: 1,
    company_price: 1,
    cost_price: 1,
    purchase_price: 1,
    selling_price: 1,
    open_price: 1,
    category_name: 1,
    branch_access: 1,
  };
  const columns = labels
    ? labels.columns.map((name, i) => (i >= 4 && i <= 6 ? name + ' (' + currency + ')' : name))
    : [
        'Product',
        'SKU',
        'Category',
        'On hand',
        'Unit cost (' + currency + ')',
        'Cost value (' + currency + ')',
        'Retail (' + currency + ')',
        'Status',
      ];
  const cursor = items
    .find(filter, { projection })
    .sort({ _id: 1 })
    .batchSize(pageSize)
    .maxTimeMS(15000);
  if (exportPage) {
    const lines = (await cursor.limit(pageSize + 1).toArray()).map((p) => line(p, digits, labels));
    return {
      pageHash: fingerprint(columns, lines.slice(0, pageSize)),
      presentation: { columns, itemIds: lines.map((l) => l.id), rows: lines.map((l) => l.row) },
    };
  }
  let count = 0,
    missing = 0,
    noRetail = 0,
    total = 0n,
    retail = 0n;
  const categories = new Map(),
    top = [],
    held = [],
    batch = [],
    pageHashes = [];
  const flush = () => {
    pageHashes.push(fingerprint(columns, batch));
    batch.length = 0;
  };
  for await (const product of cursor) {
    const l = line(product, digits, labels);
    count++;
    batch.push(l);
    if (batch.length === pageSize) flush();
    if (l.retailValue === null) noRetail++;
    else retail += l.retailValue;
    const value = atRetail ? l.retailValue : l.costValue;
    if (l.costValue === null) missing++;
    else total += l.costValue;
    if (value === null) {
      if (held.length < 50) held.push(l);
      continue;
    }
    categories.set(l.category, (categories.get(l.category) || 0n) + value);
    l.value = value;
    if (top.length < 50 || value > top.at(-1).value) {
      top.push(l);
      top.sort((a, b) => (a.value === b.value ? 0 : a.value > b.value ? -1 : 1));
      if (top.length > 50) top.pop();
    }
  }
  if (batch.length) flush();
  const amount = (value) => currency + ' ' + format(value, digits);
  const answer = !count
    ? 'No active tracked items at this outlet.'
    : atRetail
      ? noRetail === count
        ? 'No reliable retail value is available. Review the flagged balances and fixed selling prices.'
        : (noRetail ? 'Partial retail value' : 'Retail value') +
          ' at fixed selling prices is ' +
          amount(retail) +
          ' for ' +
          (count - noRetail) +
          ' of ' +
          count +
          ' tracked products.'
      : missing === count
        ? 'No reliable cost value is available. Review the flagged balances and costs.'
        : (missing ? 'Partial stock value' : 'Stock value') +
          ' at purchase cost is ' +
          amount(total) +
          ' for ' +
          (count - missing) +
          ' of ' +
          count +
          ' tracked products.';
  const preview = held
    .slice(0, Math.max(10, 50 - top.length))
    .concat(top)
    .slice(0, 50);
  const fullNote =
    'Current on-hand quantity × recorded unit price, rounded per product. Shared, negative and invalid balances are excluded. Retail uses fixed selling prices before discounts.';
  const note =
    (count > 50 ? 'Showing 50 products. Download the CSV for all ' + count + '. ' : '') + fullNote;
  const data = {
    intent,
    basis,
    answer: category ? 'Category ' + category + ' · ' + answer : answer,
    category,
    source: 'Current outlet inventory',
    link: '#/items',
    pageHashes,
    scope: {
      branch_id: String(branchId),
      outlet: branch.branch_name,
      as_of: new Date().toISOString(),
    },
    presentation: {
      version: 1,
      title: category ? 'Stock valuation · ' + category : 'Stock valuation',
      layout: 'visitHistory',
      paginate: true,
      columns,
      rows: preview.map((l) => l.row),
      itemIds: preview.map((l) => l.id),
      note,
      stats: count
        ? [
            [
              missing ? 'Known cost' : 'Purchase cost',
              missing === count ? 'Unavailable' : amount(total),
            ],
            [
              noRetail ? 'Known retail' : 'Retail value',
              noRetail === count ? 'Unavailable' : amount(retail),
            ],
            ['Excluded from cost', missing],
            ['Excluded from retail', noRetail],
          ]
        : [],
    },
  };
  if (atRetail && count) {
    const [costStat, retailStat, excludedCost, excludedRetail] = data.presentation.stats;
    data.presentation.stats = [retailStat, costStat, excludedRetail, excludedCost];
  }
  const groups = [...categories]
    .filter(([, n]) => n > 0n)
    .sort((a, b) => (a[1] === b[1] ? 0 : a[1] > b[1] ? -1 : 1));
  if (groups.length > 1 && (atRetail ? retail : total) <= BigInt(Number.MAX_SAFE_INTEGER) / 2n) {
    const visible = groups.slice(0, 7);
    if (groups.length > 7)
      visible.push(['Remaining categories', groups.slice(7).reduce((sum, g) => sum + g[1], 0n)]);
    data.breakdown = {
      version: 1,
      title: atRetail ? 'Retail value by category' : 'Cost by category',
      columns: ['Category', currency],
      chartColumn: 1,
      currencyColumn: 1,
      currencyDigits: digits,
      rows: visible.map(([name, value]) => [name, Number(format(value, digits))]),
      note: 'Positive recorded values only.',
    };
  }
  if (labels) {
    const view = data.presentation;
    data.stockLocale = locale;
    data.source = labels.source;
    view.title = labels.title + (category ? ' · ' + category : '');
    view.note = (count > 50 ? labels.more(count) + ' ' : '') + labels.note;
    const measures = atRetail
      ? [
          [labels.retail, noRetail, retail],
          [labels.cost, missing, total],
        ]
      : [
          [labels.cost, missing, total],
          [labels.retail, noRetail, retail],
        ];
    view.stats = count
      ? [
          ...measures.map(([name, excluded, sum]) => [
            (excluded && excluded < count ? labels.partial + ' · ' : '') + name,
            excluded === count ? labels.na : amount(sum),
          ]),
          ...measures.map(([name, excluded]) => [labels.excluded + ' · ' + name, excluded]),
        ]
      : [];
    data.answer =
      (category ? labels.category + ' · ' + category + ' · ' : '') +
      (count ? labels.result(...view.stats[0], count - measures[0][1], count) : labels.empty);
    if (data.breakdown) {
      data.breakdown.title = measures[0][0] + ' · ' + labels.category;
      data.breakdown.columns[0] = labels.category;
      data.breakdown.note = labels.positive;
      if (groups.length > 7) data.breakdown.rows[7][0] = labels.other;
    }
  }
  data.presentation.sortControl = require('./ai-assist-table-controls').sortControl(
    'stock_valuation'
  );
  data.presentation.valuation = {
    count,
    currency,
    digits,
    fullNote: labels ? labels.note : fullNote,
  };
  return data;
}
module.exports = { intent, select, measure, unsupported, read, decimal, format, fingerprint };
