'use strict';
const { ObjectId } = require('mongodb');
const math = require('./document-math');
const { activeCatalog } = require('./ask-posnic-catalog');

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
function snapshot(item, qty) {
  const price = Number(item.selling_price),
    tax = Number(item.tax || 0);
  if (!Number.isFinite(price) || price < 0 || !Number.isFinite(tax) || tax < 0 || tax > 100)
    throw new Error(`Check the catalog price and tax for ${item.name}.`);
  if (!Number.isSafeInteger(Math.round(qty * price * 100)))
    throw new Error('The requested line total is too large.');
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
function chooseItem(query, rows) {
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
  error.itemChoices = rows.map(choice);
  return error;
}
function choice(row) {
  return {
    id: String(row._id),
    name: row.name,
    code: String(row.itemid || row.sku || row.barcode_id || ''),
  };
}
async function searchChoices(model, items, text) {
  if (typeof text !== 'string' || !text.trim() || text.length > 200) return [];
  const term = text.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const condition = {
    ...activeCatalog(),
    is_deleted: { $ne: true },
    $or: ['name', 'itemid', 'sku', 'barcode_id'].map((key) => ({
      [key]: { $regex: term, $options: 'i' },
    })),
  };
  const rows = await items
    .find(model.getContextMatch(condition), {
      projection: { name: 1, itemid: 1, sku: 1, barcode_id: 1 },
    })
    .sort({ name: 1, _id: 1 })
    .limit(8)
    .maxTimeMS(2000)
    .toArray();
  return rows.map(choice);
}
async function matchItem(model, items, query, { allowMissing = false } = {}) {
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const alternatives = [
    { name: { $regex: `^${escaped}$`, $options: 'i' } },
    { itemid: query },
    { barcode_id: query },
    { sku: query },
  ];
  if (ObjectId.isValid(query)) alternatives.push({ _id: new ObjectId(query) });
  const matches = await items
    .find(
      model.getContextMatch({ ...activeCatalog(), is_deleted: { $ne: true }, $or: alternatives }),
      {
        projection: {
          name: 1,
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
        },
      }
    )
    .limit(4)
    .toArray();
  if (!matches.length && allowMissing) return null;
  if (!matches.length) {
    const packageName =
      '^' +
      escaped +
      '\\s+\\d+(?:\\.\\d+)?\\s*-?\\s*(?:ml|l|g|kg|millilit(?:er|re)s?|lit(?:er|re)s?|grams?|kilograms?)$';
    const variants = await items
      .find(
        model.getContextMatch({
          ...activeCatalog(),
          is_deleted: { $ne: true },
          name: { $regex: packageName, $options: 'i' },
        }),
        { projection: { name: 1, itemid: 1, sku: 1, barcode_id: 1 } }
      )
      .limit(4)
      .toArray();
    if (variants.length) throw chooseItem(query, variants);
    throw Object.assign(new Error(`No sellable item matches "${query}" in this outlet.`), {
      itemChoices: [],
    });
  }
  if (matches.length > 1) throw chooseItem(query, matches);
  return matches[0];
}
async function prepare(model, input, checkout = false) {
  if (!model.branchId || !model.licenseId)
    throw new Error('An authenticated shop and outlet are required.');
  const rows = parse(input.lines_text),
    items = await model.getCollection('items'),
    selected = new Map();
  for (const row of rows) {
    let item;
    try {
      item = await matchItem(model, items, row.query);
    } catch (error) {
      if (checkout && error.itemChoices) {
        if (!error.itemChoices.length)
          error.itemChoices = await searchChoices(model, items, row.query);
        error.picker = {
          choices: error.itemChoices,
          query: row.query,
          quantity: row.qty,
          line: rows.indexOf(row),
          lines: rows.map((r) => r.qty + ' x ' + r.query),
        };
      }
      throw error;
    }
    const key = String(item._id),
      qty = (selected.get(key)?.qty || 0) + row.qty;
    if (qty > 100000) throw new Error('Combined quantity is too large.');
    const line = snapshot(item, qty);
    if (checkout) {
      if (String(item.open_price) === 'true' || line.unit_price === 0)
        throw new Error(`Enter today's price for ${line.item_name} on the POS order screen.`);
      if (
        String(item.track_inventory) === 'true' &&
        String(item.negative_stock) === 'false' &&
        !(Number(item.available_quantity) >= qty)
      )
        throw new Error(`There is not enough stock for ${qty} × ${line.item_name}.`);
      const amount = Number(item.discount_amount || 0),
        percent = Number(item.discount_percentage || 0);
      if (
        !Number.isFinite(amount) ||
        amount < 0 ||
        amount > line.unit_price ||
        !Number.isFinite(percent) ||
        percent < 0 ||
        percent > 100
      )
        throw new Error(`Check the catalog discount for ${line.item_name}.`);
      if (amount) line.discount_amount = amount;
      if (percent) line.discount_percentage = percent;
    }
    selected.set(key, line);
  }
  const lines = Array.from(selected.values());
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
    .find(model.getContextMatch({ _id: { $in: ids }, ...activeCatalog() }))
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
module.exports = { parse, prepare, validate, matchItem, chooseItem, searchChoices };
