'use strict';

const { ObjectId } = require('mongodb');
const { isDeepStrictEqual } = require('node:util');
const { minorUnits, excludedSale } = require('./business-metrics');

function requireFact(ok) {
  if (!ok) throw Object.assign(new Error('unsupported'), { status: 422, code: 'unsupported' });
}
function key(value) {
  const id = value instanceof ObjectId ? value.toHexString() : value;
  requireFact(typeof id === 'string' && /^[a-f0-9]{24}$/.test(id));
  return id;
}
function units(value) {
  requireFact(['string', 'number'].includes(typeof value) && /^-?[1-9]\d*$/.test(String(value)));
  requireFact(Number.isSafeInteger(Number(value)));
  return Number(value);
}
function amount(value, branch) {
  try {
    return minorUnits(value, branch.currencyDigits);
  } catch {
    requireFact(false);
  }
}

// Only closed, unreturned, single-line unit sales with one stock movement.
// These facts are for comparison. They never authorize a replay.
function facts(kind, row, branch, business) {
  requireFact(key(row.branch_id) === branch.id && key(row.license) === business);
  const id = key(row._id);
  requireFact(row.date instanceof Date && Number.isFinite(row.date.getTime()));
  const at = row.date.getTime();
  if (kind === 'movement') {
    requireFact(row.action === 'subtract' && row.process === 'Add Sale' && !row.item_barcode_id);
    return { id, at, number: row.reference, item: key(row.view_item_id), units: -units(row.count) };
  }
  requireFact(row.currencyCode === branch.currency && row.currencyDigits === branch.currencyDigits);
  if (kind === 'drawer') {
    requireFact(row.register_status === 'Closed');
    const expected = amount(row.closing_expected, branch);
    const counted = amount(row.closing_counted, branch);
    const variance = Number(row.over_short);
    requireFact(
      ['string', 'number'].includes(typeof row.over_short) &&
        String(row.over_short).trim() &&
        Math.sign(variance) * amount(Math.abs(variance), branch) === counted - expected
    );
    return { id, at, expected, counted };
  }
  requireFact(
    typeof row.sales_id === 'string' && row.sales_id.trim() && row.sales_id.length <= 128
  );
  requireFact(Array.isArray(row.items) && row.items.length === 1 && !row.items[0]?.barcode_id);
  requireFact(
    row.sale_process === 'Add' && row.payment_status === 'Paid' && row.payment_mode === 'Cash'
  );
  requireFact(
    amount(row.items_return_total, branch) === 0 &&
      Array.isArray(row.items_return) &&
      row.items_return.length === 0
  );
  requireFact(!excludedSale(row));
  const line = row.items[0];
  requireFact(line && units(line.item_quantity) > 0);
  return {
    id,
    at,
    number: row.sales_id,
    drawer: key(row.cashregister_id),
    item: key(line.item_id),
    units: units(line.item_quantity),
    billed: amount(row.sales_total, branch),
    tax: amount(row.tax, branch),
  };
}

function validComparison(data) {
  const ids = ['businessId', 'branchId', 'saleId', 'drawerId', 'movementId', 'itemId'];
  const positive = ['saleAt', 'drawerAt', 'units'];
  const amounts = ['billedMinor', 'taxMinor', 'expectedMinor', 'countedMinor'];
  return (
    data &&
    typeof data === 'object' &&
    !Array.isArray(data) &&
    Object.keys(data).length === ids.length + positive.length + amounts.length + 4 &&
    data.version === 'cash-sale-v1' &&
    ids.every((k) => typeof data[k] === 'string' && /^[a-f0-9]{24}$/.test(data[k])) &&
    positive.every((k) => Number.isSafeInteger(data[k]) && data[k] > 0) &&
    data.saleAt <= 8640000000000000 &&
    data.drawerAt <= data.saleAt &&
    amounts.every((k) => Number.isSafeInteger(data[k]) && data[k] >= 0) &&
    typeof data.currency === 'string' &&
    /^[A-Z]{3}$/.test(data.currency) &&
    [0, 1, 2, 3].includes(data.digits) &&
    typeof data.number === 'string' &&
    /^[A-Za-z0-9_./-]{1,128}$/.test(data.number)
  );
}

// Read only these scalar facts from the local backup. No raw documents cross origins.
function recoveryFacts(business, branch, copy) {
  requireFact(copy?.sale && copy.drawer && copy.movement);
  const sale = facts('sale', copy.sale, branch, business);
  const drawer = facts('drawer', copy.drawer, branch, business);
  const movement = facts('movement', copy.movement, branch, business);
  requireFact(
    sale.drawer === drawer.id &&
      movement.number === sale.number &&
      movement.item === sale.item &&
      movement.units === sale.units &&
      movement.at === sale.at
  );

  const data = {
    version: 'cash-sale-v1',
    businessId: business,
    branchId: branch.id,
    currency: branch.currency,
    digits: branch.currencyDigits,
    saleId: sale.id,
    saleAt: sale.at,
    number: sale.number,
    itemId: sale.item,
    units: sale.units,
    billedMinor: sale.billed,
    taxMinor: sale.tax,
    drawerId: drawer.id,
    drawerAt: drawer.at,
    expectedMinor: drawer.expected,
    countedMinor: drawer.counted,
    movementId: movement.id,
  };
  requireFact(validComparison(data));
  return data;
}

async function compareRecoveredSale(db, business, branch, data) {
  requireFact(
    validComparison(data) &&
      data.branchId === branch.id &&
      data.businessId === business &&
      data.currency === branch.currency &&
      data.digits === branch.currencyDigits
  );
  const sale = {
    id: data.saleId,
    at: data.saleAt,
    number: data.number,
    drawer: data.drawerId,
    item: data.itemId,
    units: data.units,
    billed: data.billedMinor,
    tax: data.taxMinor,
  };
  const drawer = {
    id: data.drawerId,
    at: data.drawerAt,
    expected: data.expectedMinor,
    counted: data.countedMinor,
  };
  const movement = {
    id: data.movementId,
    at: data.saleAt,
    number: data.number,
    item: data.itemId,
    units: data.units,
  };
  const ids = (id) => ({ $in: [new ObjectId(key(id)), id] });
  const scope = { license: ids(business), branch_id: ids(branch.id) };
  async function compare(collection, kind, expected, alternate, fields) {
    const query = { _id: ids(expected.id) };
    const filter = alternate ? { $or: [query, alternate] } : query;
    const rows = await db
      .collection(collection)
      .find(
        { ...scope, ...filter },
        {
          projection: { license: 1, branch_id: 1, date: 1, ...fields },
          maxTimeMS: 3000,
        }
      )
      .limit(2)
      .toArray();
    if (!rows.length) return 'missing';
    if (rows.length !== 1) return 'conflict';
    try {
      return isDeepStrictEqual(facts(kind, rows[0], branch, business), expected)
        ? 'matched'
        : 'conflict';
    } catch (error) {
      if (error.code !== 'unsupported') throw error;
      return 'conflict';
    }
  }
  const currency = { currencyCode: 1, currencyDigits: 1 };
  const receipt = await compare(
    'sales',
    'sale',
    sale,
    { sales_id: sale.number },
    {
      ...currency,
      sales_id: 1,
      training: 1,
      is_training: 1,
      deleted: 1,
      is_deleted: 1,
      cashregister_id: 1,
      sales_total: 1,
      tax: 1,
      items_return_total: 1,
      payment_status: 1,
      payment_mode: 1,
      sale_process: 1,
      'items_return._id': 1,
      'items.item_id': 1,
      'items.item_quantity': 1,
      'items.barcode_id': 1,
    }
  );
  const shift = await compare('cashregister', 'drawer', drawer, null, {
    ...currency,
    register_status: 1,
    closing_expected: 1,
    closing_counted: 1,
    over_short: 1,
  });
  const stock = await compare(
    'stocklogs',
    'movement',
    movement,
    { reference: sale.number },
    {
      reference: 1,
      process: 1,
      action: 1,
      view_item_id: 1,
      item_barcode_id: 1,
      count: 1,
    }
  );
  return { receipt, shift, stock, reviewRequired: true };
}

module.exports = { compareRecoveredSale, recoveryFacts };
