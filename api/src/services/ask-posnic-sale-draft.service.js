'use strict';
const { ObjectId } = require('mongodb');
const { catalogNumber, expiryIssue, outletDay } = require('./ai-assist-sale-values');
const math = require('./document-math');
const salesSearch = require('../helpers/sales-search-fields');
const { activeCatalog, sellableCatalog, catalogMatches } = require('./ask-posnic-catalog');

function parse(text) {
  if (typeof text !== 'string' || text.length > 10000)
    throw new Error('Enter up to 30 item lines.');
  const rows = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (!rows.length || rows.length > 30) throw new Error('Enter one to 30 item lines.');
  return rows.map((line) => {
    const match = line.match(/^(\d+(?:\.\d{1,3})?)\s*[x×]\s+(.{1,200})$/i);
    if (!match || Number(match[1]) <= 0 || Number(match[1]) > 100000)
      throw new Error('Use quantity x exact item name or barcode, for example: 2 x Tea.');
    return { qty: Number(match[1]), query: match[2].trim() };
  });
}
// Missing optional catalog fields mean no tax or discount. Supplied values
// must be numbers, including when a legacy catalog stores them as text.
function optionalAmount(raw) {
  return raw == null || (typeof raw === 'string' && raw.trim() === '') ? 0 : catalogNumber(raw);
}
class CatalogReviewError extends Error {}
class InsufficientStockError extends CatalogReviewError {}

function snapshot(item, qty) {
  const price = catalogNumber(item.selling_price),
    tax = optionalAmount(item.tax);
  if (!Number.isFinite(price) || price < 0 || !Number.isFinite(tax) || tax < 0 || tax > 100)
    throw new CatalogReviewError(`Check the catalog price and tax for ${item.name}.`);
  if (!Number.isSafeInteger(Math.round(qty * price * 100)))
    throw new CatalogReviewError('The requested line total is too large.');
  return {
    item_id: String(item._id),
    item_name: String(item.name || '').slice(0, 200),
    qty,
    unit_price: price,
    tax_value: tax,
    tax_type: String(item.tax_type || ''),
    unit: item.unit || '',
  };
}
function chooseItem(query, rows, channel) {
  const options = rows.slice(0, 3).map((row) => {
    const code = row.itemid || row.sku || row.barcode_id;
    return code ? String(row.name) + ' (code ' + code + ')' : String(row.name);
  });
  const reason = rows.length > 1 ? ' matches more than one item.' : ' may refer to this item.';
  const error = new Error(
    '"' +
      query +
      '"' +
      reason +
      ' ' +
      options.join(' · ') +
      (rows.length > 3 ? ' · More matches in Items.' : '.') +
      ' Repeat the request with a unique item code or exact catalog name. If the entries are identical, check them in Items.'
  );
  error.itemChoices = rows.map((row) => choice(row, channel));
  return error;
}
function choice(row, channel) {
  // This is the shelf price for selection only. Checkout reprices every line.
  const price = Number(row.selling_price);
  return {
    ...(channel === 'pos' &&
    String(row.open_price) !== 'true' &&
    Number.isFinite(price) &&
    price > 0
      ? { selling_price: price }
      : {}),
    ...(channel === 'pos' && typeof row.unit === 'string' && row.unit.trim()
      ? { unit: row.unit.trim().slice(0, 48) }
      : {}),
    id: String(row._id),
    name:
      row.variant_value &&
      !String(row.name).toLowerCase().includes(String(row.variant_value).toLowerCase())
        ? row.name + ' (' + row.variant_value + ')'
        : row.name,
    code: String(row.itemid || row.sku || row.barcode_id || ''),
  };
}
function variantConditions(query) {
  const words = query.trim().split(/\s+/);
  const exact = (parts) =>
    new RegExp(
      '^' + parts.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+') + '$',
      'i'
    );
  const pairs = [];
  for (let i = 1; i < words.length; i++) {
    const left = exact(words.slice(0, i)),
      right = exact(words.slice(i));
    pairs.push(
      { variant_parent_name: left, variant_value: right },
      { variant_parent_name: right, variant_value: left }
    );
  }
  return pairs;
}
async function searchChoices(model, items, text, channel) {
  return (await searchPage(model, items, text, channel)).choices;
}

async function searchPage(model, items, text, channel, after, supplierId, measuredUnits) {
  // Apply supplier scope before exact-code priority, pagination and cursor checks.
  // Older item records store their supplier reference as a string.
  const scope = supplierId ? { supplier_id: { $in: [supplierId, new ObjectId(supplierId)] } } : {};
  // The aliases come from packageQuery's fixed selling-unit vocabulary.
  // Restrict candidates before pagination so packaged variants cannot hide loose stock.
  if (measuredUnits) scope.unit = new RegExp('^(?:' + measuredUnits.join('|') + ')$', 'i');
  const find = (filter, limit = 9) =>
    catalogMatches(
      items
        .find(model.getContextMatch({ ...sellableCatalog(channel), ...filter, ...scope }), {
          projection: {
            name: 1,
            ...(channel === 'pos' ? { selling_price: 1, open_price: 1, unit: 1 } : {}),
            channel_hours: 1,
            variant_value: 1,
            itemid: 1,
            sku: 1,
            barcode_id: 1,
          },
        })
        .sort({ name: 1, _id: 1 })
        .maxTimeMS(2000),
      limit,
      channel,
      model.timeZone
    );
  return require('./ai-assist-item-picker').searchPage(
    text,
    after,
    find,
    (row) => choice(row, channel),
    variantConditions
  );
}
// Unit aliases describe a single catalog selling unit. Never infer a pack
// size or convert between weight, volume and pieces.
const sellingUnits = [
  ['carton', 'cartons'],
  ['pack', 'packs'],
  ['packet', 'packets'],
  ['box', 'boxes'],
  ['can', 'cans'],
  ['bag', 'bags'],
  ['bottle', 'bottles'],
  ['piece', 'pieces', 'pc', 'pcs'],
  ['kg', 'kilo', 'kilos', 'kilogram', 'kilograms', 'किलो', 'किलोग्राम', 'கிலோ'],
  ['g', 'gram', 'grams'],
  ['l', 'liter', 'liters', 'litre', 'litres', 'लीटर', 'लीटरों', 'லிட்டர்'],
  ['ml', 'milliliter', 'milliliters', 'millilitre', 'millilitres'],
];
function sellingUnit(word) {
  return sellingUnits.find((group) => group.includes(word.toLowerCase()));
}
function packageQuery(query) {
  const measure = /^(\S+)\s+(?:of\s+)?(.+)$/i.exec(query);
  const prefix =
    measure && ['kg', 'l'].includes(sellingUnit(measure[1])?.[0])
      ? measure
      : /^([a-z]+)\s+of\s+(.+)$/i.exec(query);
  const suffix = !prefix && /^(.+?)\s+([a-z]+)$/i.exec(query);
  if (!prefix && !suffix) return;
  const label = prefix ? prefix[2] : suffix[1];
  const units = sellingUnit(prefix ? prefix[1] : suffix[2]);
  // Keep numbered sizes such as "Milk 500 ml" intact.
  if (!units || /\d$/.test(label)) return;
  return { label, units };
}

const saleProjection = {
  name: 1,
  variant_value: 1,
  variant_group_id: 1,
  variant_parent_name: 1,
  channel_hours: 1,
  itemid: 1,
  sku: 1,
  barcode_id: 1,
  supplier_id: 1,
  supplier_name: 1,
  selling_price: 1,
  tax: 1,
  tax_type: 1,
  unit: 1,
  open_price: 1,
  discount_amount: 1,
  discount_percentage: 1,
  track_inventory: 1,
  negative_stock: 1,
  available_quantity: 1,
  reorder_point: 1,
  items_expiry_date: 1,
};
const savedItem = /^@item:([a-f0-9]{24})$/i;
// "Box of Tea" can be the complete item name or Tea sold by the box.
// Include both in the same scoped lookup, including the multi-line fast path.
function packageCondition(query) {
  if (!/^[a-z]+\s+of\s+/i.test(query)) return;
  const pack = packageQuery(query);
  if (!pack || ['kg', 'g', 'l', 'ml'].includes(pack.units[0])) return;
  const label = pack.label.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&');
  return {
    name: new RegExp('^' + label + '$', 'i'),
    unit: new RegExp('^(?:' + pack.units.join('|') + ')$', 'i'),
  };
}

function exactConditions(query, exact) {
  const alternatives = [
    ...salesSearch.conditions(['name'], query, exact),
    ...salesSearch.exactNumericCodes(query),
    { sku: query },
  ];
  if (ObjectId.isValid(query)) alternatives.push({ _id: new ObjectId(query) });
  return alternatives;
}

// A cart often contains several exact names. Scan the scoped catalog once,
// then let MongoDB apply the same per-line comparisons as the single lookup.
// A non-unique result always goes back through the normal choice flow.
async function batchExact(model, items, raw, channel, checkMissing = false) {
  const queries = [...new Set(raw.filter((q) => q && q.length <= 200 && !savedItem.test(q)))];
  const result = new Map();
  if (queries.length < 2 || queries.length > 32 || typeof items.aggregate !== 'function')
    return result;
  const escaped = queries.map((q) => q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const names = new RegExp('^(?:' + escaped.join('|') + ')$', 'i');
  const codes = [...new Set(queries.flatMap(salesSearch.exactCodeValues))];
  const conditions = [
    ...salesSearch.conditions(['name'], '', names),
    ...salesSearch.pickerCodeFields.map((field) => ({ [field]: { $in: codes } })),
  ];
  const objectIds = queries.filter((q) => ObjectId.isValid(q)).map((q) => new ObjectId(q));
  if (objectIds.length) conditions.push({ _id: { $in: objectIds } });
  const families = [names];
  const facets = {};
  queries.forEach((q, i) => {
    const exact = new RegExp('^' + escaped[i] + '$', 'i');
    const terms = exactConditions(q, exact);
    const packaged = channel === 'pos' && packageCondition(q);
    if (packaged) {
      terms.push(packaged);
      conditions.push(packaged);
    }
    if (checkMissing) {
      const variants = variantConditions(q);
      families.push(...variants.map((v) => v.variant_parent_name));
      terms.push({ variant_parent_name: exact }, ...variants);
    }
    facets['line' + i] = [
      { $match: { $or: terms } },
      { $limit: checkMissing ? 1 : 2 },
      { $project: checkMissing ? { _id: 1 } : saleProjection },
    ];
  });
  if (checkMissing) conditions.push({ variant_parent_name: { $in: families } });
  const [groups] = await items
    .aggregate(
      [
        { $match: model.getContextMatch({ ...sellableCatalog(channel), $or: conditions }) },
        { $facet: facets },
      ],
      { maxTimeMS: 5000 }
    )
    .toArray();
  queries.forEach((q, i) => {
    const hits = groups['line' + i];
    if (checkMissing) {
      // Packaged items also have a unit lookup beyond exact and variant checks.
      if (
        !hits.length &&
        !packageQuery(q) &&
        !/^(packets?|boxes|box|bottles?|cans?|bags?|packs?)\s+of\s+/i.test(q)
      )
        result.set(q, null);
    } else if (hits.length === 1 && !hits[0].channel_hours) result.set(q, hits[0]);
  });
  return result;
}

async function matchItem(
  model,
  items,
  query,
  { allowMissing = false, forSale = false, channel } = {}
) {
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const exact = new RegExp('^' + escaped + '$', 'i');
  const alternatives = exactConditions(query, exact);
  const packagedMatch = forSale && channel === 'pos' && packageCondition(query);
  if (packagedMatch) alternatives.push(packagedMatch);
  const filter = forSale
    ? sellableCatalog(channel)
    : { ...activeCatalog(), is_deleted: { $ne: true } };
  const findMatches = (conditions) =>
    catalogMatches(
      items.find(model.getContextMatch({ ...filter, $or: conditions }), {
        projection: saleProjection,
      }),
      4,
      channel,
      model.timeZone
    );
  const savedId = savedItem.exec(query);
  if (savedId) {
    const [item] = await findMatches([{ _id: new ObjectId(savedId[1]) }]);
    if (!item)
      throw new Error(
        'A saved component is unavailable in this outlet. Review the bundle before checkout.'
      );
    return item;
  }
  let matches = await findMatches(alternatives);
  if (!matches.length) {
    const packaged = /^(packets?|boxes|box|bottles?|cans?|bags?|packs?)\s+of\s+(.+)$/i.exec(query);
    if (packaged) {
      const units = sellingUnit(packaged[1]);
      const label = packaged[2].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      matches = await findMatches([
        {
          name: new RegExp('^' + label + '$', 'i'),
          unit: new RegExp('^(?:' + units.join('|') + ')$', 'i'),
        },
      ]);
    }
  }
  if (!matches.length) {
    const variants = variantConditions(query);
    if (variants.length) matches = await findMatches(variants);
  }
  if (!matches.length) {
    const family = await findMatches([{ variant_parent_name: exact }]);
    if (family.length) throw chooseItem(query, family, forSale ? channel : undefined);
  }
  if (!matches.length && forSale && channel === 'pos') {
    const pack = packageQuery(query);
    if (pack) {
      const label = pack.label.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&');
      const name = new RegExp('^' + label + '$', 'i');
      matches = await findMatches([
        { name, unit: new RegExp('^(?:' + pack.units.join('|') + ')$', 'i') },
      ]);
      if (!matches.length && !allowMissing) {
        const otherUnits = await findMatches([{ name }]);
        if (otherUnits.length) {
          const error = chooseItem(query, otherUnits, channel);
          error.requestedUnit = pack.units[0];
          error.message =
            'No matching selling unit for "' +
            query +
            '". Check the catalog unit before choosing a replacement.';
          throw error;
        }
      }
    }
  }
  if (!matches.length && allowMissing) return null;
  if (!matches.length) {
    const packageName =
      '^' +
      escaped +
      '\\s+\\d+(?:\\.\\d+)?\\s*-?\\s*(?:ml|l|g|kg|millilit(?:er|re)s?|lit(?:er|re)s?|grams?|kilograms?)$';
    const variants = await findMatches([{ name: { $regex: packageName, $options: 'i' } }]);
    if (variants.length) throw chooseItem(query, variants, forSale ? channel : undefined);
    throw Object.assign(new Error(`No sellable item matches "${query}" in this outlet.`), {
      itemChoices: [],
    });
  }
  if (matches.length > 1) throw chooseItem(query, matches, forSale ? channel : undefined);
  return matches[0];
}
async function resolveItems(model, linesText, channel, picker = false) {
  if (!model.branchId || !model.licenseId)
    throw new Error('An authenticated shop and outlet are required.');
  const rows = parse(linesText),
    items = await model.getCollection('items'),
    selected = new Map();
  // UI selections carry explicit IDs. Resolve those once per request without
  // caching price, stock or availability across revisions. Typed names and
  // codes still go through normal disambiguation, even 24-character codes.
  const ids = rows.map((row) => savedItem.exec(row.query)?.[1]?.toLowerCase());
  const distinct = [...new Set(ids.filter(Boolean))];
  const resolved = new Map();
  if (distinct.length) {
    const filter = model.getContextMatch({
      ...sellableCatalog(channel),
      _id: { $in: distinct.map((id) => new ObjectId(id)) },
    });
    const matches = await catalogMatches(
      items.find(filter, { projection: saleProjection }),
      distinct.length,
      channel,
      model.timeZone
    );
    for (const item of matches) resolved.set(String(item._id), item);
  }
  const typed = await batchExact(
    model,
    items,
    rows.map((row) => row.query),
    channel
  );
  for (const [index, row] of rows.entries()) {
    let item;
    try {
      if (ids[index]) {
        item = resolved.get(ids[index]);
        if (!item)
          throw Object.assign(
            new Error('Item on line ' + (index + 1) + ' is unavailable in this outlet.'),
            { unavailableLine: index + 1 }
          );
      } else {
        item =
          typed.get(row.query) ||
          (await matchItem(model, items, row.query, { forSale: true, channel }));
      }
    } catch (error) {
      if (picker && error.itemChoices) {
        if (!error.itemChoices.length) {
          error.itemChoices = await searchChoices(model, items, row.query, channel);
          const pack = channel === 'pos' && packageQuery(row.query);
          if (!error.itemChoices.length && pack && ['kg', 'l'].includes(pack.units[0])) {
            const page = await searchPage(
              model,
              items,
              pack.label,
              channel,
              undefined,
              undefined,
              pack.units
            );
            error.itemChoices = page.choices;
          }
          if (error.itemChoices.length)
            error.message =
              'No exact match for "' +
              row.query +
              '". Choose a suggested item or search by name or code.';
        }
        error.picker = {
          choices: error.itemChoices,
          ...(error.requestedUnit ? { requestedUnit: error.requestedUnit } : {}),
          query: row.query,
          quantity: row.qty,
          line: rows.indexOf(row),
          lines: rows.map((r) => r.qty + ' x ' + r.query),
        };
      }
      throw error;
    }
    const key = String(item._id);
    // Parsed quantities have at most three decimals. Add integer thousandths so
    // a basket that exactly consumes the stock cannot appear short by a fraction.
    const previous = selected.get(key)?.qty || 0;
    const qty = (Math.round(previous * 1000) + Math.round(row.qty * 1000)) / 1000;
    if (qty > 100000) throw new Error('Combined quantity is too large.');
    selected.set(key, { item, qty });
  }
  return Array.from(selected.values());
}

function catalogLine(item, qty, checkout, requireStock, customerPricing, today, paymentReview) {
  const line = snapshot(item, qty);
  if (checkout) {
    if (String(item.open_price) === 'true' || line.unit_price === 0)
      throw new CatalogReviewError(
        `Enter today's price for ${line.item_name} on the POS order screen.`
      );
    if (requireStock && expiryIssue(item.items_expiry_date, today))
      throw new CatalogReviewError('Check the expiry date for ' + line.item_name + ' in New Sale.');
    if (requireStock && String(item.track_inventory) === 'true') {
      const stock = catalogNumber(item.available_quantity);
      if (!Number.isFinite(stock))
        throw new CatalogReviewError(
          `Check the recorded stock for ${line.item_name} before checkout.`
        );
      // The posting service permits negative inventory only with an explicit boolean true.
      // Keep unpaid tickets and editable baskets on their existing stock policy.
      const restrict = paymentReview
        ? item.negative_stock !== true
        : String(item.negative_stock) === 'false';
      if (restrict && stock < qty)
        throw new InsufficientStockError(
          `There is not enough stock for ${qty} × ${line.item_name}.`
        );
    }
    if (customerPricing?.priceList) {
      const price = require('./pricing-authority').resolve({ product: item, ...customerPricing });
      if (price.source !== 'price_list' || price.selling_price <= 0)
        throw new CatalogReviewError(
          'Review the customer price for ' + line.item_name + ' in New Sale.'
        );
      if (customerPricing.discountOnly && price.selling_price > line.unit_price)
        throw new CatalogReviewError(
          'The saved customer price increases the price of ' +
            line.item_name +
            '. Review it in New Sale.'
        );
      line.unit_price = price.selling_price;
      // Keep the rule on the server so confirmation can detect a changed
      // or replaced list even when its effective price is unchanged.
      line.price_rule = price.rule_id;
    }
    const amount = optionalAmount(item.discount_amount),
      percent = optionalAmount(item.discount_percentage);
    if (
      !Number.isFinite(amount) ||
      amount < 0 ||
      amount > line.unit_price ||
      !Number.isFinite(percent) ||
      percent < 0 ||
      percent > 100
    )
      throw new CatalogReviewError(`Check the catalog discount for ${line.item_name}.`);
    if (amount) line.discount_amount = amount;
    if (percent) line.discount_percentage = percent;
  }
  return line;
}

function eligibleAlternative(item, qty, today) {
  try {
    const line = catalogLine(item, qty, true, true, undefined, today);
    return !math.normalizeLines([line], 'sales draft').error;
  } catch (error) {
    if (error instanceof CatalogReviewError) return false;
    throw error;
  }
}

async function prepare(
  model,
  input,
  checkout = false,
  channel,
  {
    requireStock = true,
    paymentReview = false,
    customerPricing,
    branch = customerPricing?.branch,
    onResolved,
  } = {}
) {
  const selected = await resolveItems(model, input.lines_text, channel, checkout);
  onResolved?.(selected);
  const today = checkout && requireStock ? outletDay(branch) : null;
  const lines = [];
  for (const { item, qty } of selected) {
    lines.push(
      catalogLine(item, qty, checkout, requireStock, customerPricing, today, paymentReview)
    );
  }
  const parsed = math.normalizeLines(lines, 'sales draft');
  if (parsed.error) throw new Error(parsed.error);
  const totals = math.computeTotals({ lines: parsed.lines, charges: [], discount: null });
  return {
    customer_name:
      String(input.customer_name || 'Walk-In-Customer')
        .trim()
        .slice(0, 200) || 'Walk-In-Customer',
    lines,
    total: totals.total,
    tax_total: totals.tax_total,
    notes: 'Sales draft. Review and convert through the normal quotation workflow.',
  };
}
async function validate(model, payload) {
  if (!model.branchId || !model.licenseId || !Array.isArray(payload.lines) || !payload.lines.length)
    throw new Error('Prepare a new sales draft.');
  const ids = payload.lines.map((line) => new ObjectId(line.item_id));
  const items = await (
    await model.getCollection('items')
  )
    .find(model.getContextMatch({ _id: { $in: ids }, ...sellableCatalog() }))
    .toArray();
  const byId = new Map(items.map((item) => [String(item._id), item]));
  for (const line of payload.lines) {
    const item = byId.get(line.item_id);
    if (!item || JSON.stringify(snapshot(item, line.qty)) !== JSON.stringify(line))
      throw new Error(
        'Catalog details changed. Prepare a new sales draft to review current prices and tax.'
      );
  }
}
module.exports = {
  catalogLine,
  choice,
  batchExact,
  sellingUnit,
  CatalogReviewError,
  InsufficientStockError,
  eligibleAlternative,
  parse,
  resolveItems,
  prepare,
  validate,
  matchItem,
  chooseItem,
  searchChoices,
  searchPage,
};
