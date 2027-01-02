'use strict';

const { computeLineTax } = require('./tax-engine');
const { decimal } = require('./ai-assist-stock-value');

// Keep reads and the guarded write projection aligned.
const fields = [
  'tax',
  'tax_name',
  'tax_method',
  'tax_type',
  'tax_id',
  'tax_group_id',
  'taxes',
  'tax_fields',
  'currencyCode',
  'currency_code',
];
const max = BigInt(Number.MAX_SAFE_INTEGER);

// One outlet-scoped lookup per report or approval. An item stores a copy of
// the rate and its components. Neither snapshot alone proves the other is current.
async function taxTable(db, { branchId, licenseId }, options = {}) {
  if (!branchId || !licenseId)
    throw Object.assign(new Error('Outlet unavailable.'), { statusCode: 403 });
  const docs = await db
    .collection('grouptax')
    .find(
      {
        branch_id: branchId,
        license: licenseId,
        is_deleted: { $nin: [true, 1, '1', 'true'] },
        del_status: { $nin: [1, '1', true, 'true'] },
        active: { $nin: [false, 0, '0', 'false'] },
        status: { $nin: ['inactive', 'deleted', 'disabled'] },
      },
      { ...options, projection: { rate: 1, name: 1, tax_group: 1, tax_fields: 1 } }
    )
    .maxTimeMS(10000)
    .toArray();
  return new Map(docs.map((doc) => [String(doc._id), doc]));
}

function rateUnits(raw) {
  const value = decimal(raw, 6);
  if (!value || value.units < 0n || value.units > 100n * value.divisor) return null;
  return (value.units * 1000000n) / value.divisor;
}

function linkedTax(item, table) {
  const id = String(item.tax_id);
  const doc = table?.get(id);
  if (
    !doc ||
    !/^[a-f0-9]{24}$/i.test(id) ||
    !doc.name ||
    (item.tax_name && item.tax_name !== doc.name)
  )
    return false;
  const total = rateUnits(doc.rate);
  if (total === null || total !== rateUnits(item.tax)) return false;
  const fields = doc.tax_fields ?? [],
    copy = item.tax_fields ?? [];
  if (!Array.isArray(fields) || !Array.isArray(copy)) return false;
  const matches = (entry, source) =>
    entry &&
    String(entry.tax_id) === String(source._id) &&
    entry.tax_name === source.name &&
    rateUnits(entry.tax_value) === rateUnits(source.rate);
  const single = (source) =>
    source &&
    typeof source.name === 'string' &&
    source.name.trim() &&
    (!source.tax_group || source.tax_group === 'no') &&
    (source.tax_fields == null ||
      (Array.isArray(source.tax_fields) &&
        (!source.tax_fields.length ||
          (source.tax_fields.length === 1 && matches(source.tax_fields[0], source)))));
  if (doc.tax_group !== 'yes')
    return single(doc) && (!copy.length || (copy.length === 1 && matches(copy[0], doc)));
  if (fields.length < 2 || fields.length !== copy.length) return false;
  const seen = new Set();
  let sum = 0n;
  for (const [i, component] of fields.entries()) {
    const key = String(component?.tax_id);
    const source = table.get(key);
    if (
      seen.has(key) ||
      !single(source) ||
      !matches(component, source) ||
      !matches(copy[i], source)
    )
      return false;
    const units = rateUnits(source.rate);
    if (units === null) return false;
    seen.add(key);
    sum += units;
  }
  return sum === total;
}

function basis(item, code, table) {
  if ([item.currencyCode, item.currency_code].some((c) => c && c !== code))
    return { issue: 'Check currency' };
  const rate = decimal(item.tax, 6);
  if (
    !rate ||
    rate.units < 0n ||
    rate.units > 100n * rate.divisor ||
    item.tax_group_id ||
    (item.taxes != null && (!Array.isArray(item.taxes) || item.taxes.length)) ||
    (item.tax_fields != null && !Array.isArray(item.tax_fields)) ||
    (item.tax_id ? !linkedTax(item, table) : item.tax_fields?.length) ||
    (rate.units && !['inclusive', 'exclusive'].includes(item.tax_type))
  )
    return { issue: 'Review tax basis' };
  return { included: rate.units > 0n && item.tax_type === 'inclusive', rate };
}

// One full-price unit, using the same rounded tax as the checkout line.
function net(gross, factor, tax) {
  if (tax.issue || gross < 0n || gross > max) return null;
  if (!tax.included) return gross;
  const price = Number(gross) / factor;
  const { taxForItem } = computeLineTax({
    currencyFactor: factor,
    itemAmount: price,
    sellingPrice: price,
    itemQuantity: 1,
    itemTax: Number(tax.rate.text),
    taxType: 'inclusive',
  });
  const minor = Math.round(taxForItem * factor);
  if (!Number.isSafeInteger(minor) || minor < 0 || minor > Number(gross)) return null;
  return gross - BigInt(minor);
}

// Rounded tax can move a threshold by one minor unit. Verify both sides
// against checkout instead of accepting a rounded gross estimate.
function minimumGross(target, factor, tax) {
  if (tax.issue || target <= 0n || target > max) return null;
  if (!tax.included) return target;
  const base = 100n * tax.rate.divisor;
  const estimate = (target * (base + tax.rate.units)) / base;
  for (let i = -2n; i <= 3n; i++) {
    const gross = estimate + i;
    if (gross < target) continue;
    const actual = net(gross, factor, tax);
    if (actual === null) return null;
    if (actual >= target) {
      const lower = net(gross - 1n, factor, tax);
      return lower !== null && lower < target ? gross : null;
    }
  }
  return null;
}

module.exports = { fields, basis, net, minimumGross, taxTable };
