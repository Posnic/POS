'use strict';

const currency = require('../utils/currency');
const fingerprint = require('../utils/order-request-fingerprint');
const units = require('../helpers/selling-units');

// Check the replacement against stock on hand now. Never count a proposed
// return as available stock. Multiple selling units can consume one balance.
function available(items, byId, branch) {
  if (branch.stock_management === false) return true;
  const required = new Map();
  for (const line of items) {
    const item = byId.get(line.item_id);
    if (!item) return false;
    if (item.track_inventory === false || item.negative_stock === true) continue;
    if (!Number.isFinite(item.available_quantity)) return false;
    const conversion = units.resolve(item, line.item_unit);
    const quantity = units.stockQuantity({ unit_conversion: conversion }, line.item_quantity);
    const total = units.stockBalance(required.get(line.item_id) || 0, quantity);
    if (!(quantity > 0) || total > item.available_quantity) return false;
    required.set(line.item_id, total);
  }
  return true;
}

// Both amounts have already been priced by the authoritative sale and return
// engines. This revision describes a review, never permission to move money.
function review(context, receipt, quote) {
  const policy = currency.counterPolicy(context.branch);
  const price = context.replacement.header.salesTotalForDoc;
  const credit = quote.return_amount;
  const exact = (n) =>
    Number.isFinite(n) && n > 0 && currency.fromMinor(currency.toMinor(n, policy), policy) === n;
  try {
    if (!exact(price) || !exact(credit)) return null;
  } catch {
    return null; // Values outside safe minor-unit bounds cannot be compared.
  }
  const delta = currency.toMinor(price, policy) - currency.toMinor(credit, policy);
  return {
    reviewOnly: true,
    id: receipt.id,
    number: receipt.number,
    selected: quote.items,
    credit,
    price,
    currencyCode: policy.currencyCode,
    currencyDigits: policy.currencyDigits,
    difference: currency.fromMinor(Math.abs(delta), policy),
    direction: delta > 0 ? 'collect' : delta < 0 ? 'refund' : 'even',
    revision: fingerprint({
      license: String(context.license),
      branch: String(context.branchId),
      user: context.selection.expectedUser,
      register: String(context.register?._id || ''),
      receipt: receipt.revision,
      selection: context.selection.lines,
      credit,
      policy,
      replacement: context.replacement,
    }),
  };
}

module.exports = { available, review };
