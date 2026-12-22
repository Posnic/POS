'use strict';

const { BSON } = require('mongodb');
const Money = require('../utils/currency');

// The first return replaces these fields on the live bill. Keep only
// the original line and pricing inputs needed by the saved-sale renderers.
const fields = ['items', 'items_total', 'items_subtotal', 'number_of_items', 'tax',
  'discount', 'round_off', 'sale_extra_discount', 'gst', 'extra_discount', 'extra_discount_type'];
function capture(sale) {
  if (sale.return_receipt_origin || sale.items_return?.length || sale.items_return_total ||
      !['Add', 'Edit'].includes(sale.sale_process) || !sale.items?.length ||
      !Number.isFinite(sale.sales_total)) return;
  const original = { version: 1, id: String(sale._id), total: sale.sales_total };
  for (const field of fields) if (Object.hasOwn(sale, field)) original[field] = sale[field];
  // An oversize snapshot must never stop a valid return.
  if (BSON.calculateObjectSize(original) <= 512 * 1024 &&
      BSON.calculateObjectSize(sale) < 14 * 1024 * 1024) return original;
}

function projectSaved(sale) {
  if (!sale || !['PartialReturn', 'FullReturn'].includes(sale.sale_process)) return sale;
  const original = sale.return_receipt_origin;
  if (original?.version !== 1 || original.id !== String(sale._id) ||
      original.total !== sale.sales_total || !Array.isArray(original.items) || !original.items.length ||
      !Array.isArray(sale.items_return) || !sale.items_return.length) return null;
  const policy = Money.snapshot(sale.money || sale);
  const minor = value => Money.toMinor(value, policy);
  const amount = value => Money.fromMinor(value, policy);
  const valid = value => Number.isFinite(value) && value >= 0 && amount(minor(value)) === value;
  let total = 0;
  const refunds = [];
  for (const block of sale.items_return) {
    const row = block?.returnArray;
    if (!row?.returnId || !valid(row.itemsTotalAmount) || !Array.isArray(row.returnValue) ||
        !row.returnValue.length) return null;
    const methods = [];
    if (row.refund_allocation) {
      for (const method of ['Cash', 'Card', 'Wallet']) {
        const value = row.refund_allocation[method];
        if (value === undefined) continue;
        if (!valid(value)) return null;
        if (value) methods.push({ method, amount: value });
      }
      if (methods.reduce((sum, entry) => sum + minor(entry.amount), 0) !== minor(row.itemsTotalAmount))
        return null;
    } else if (row.manual_refund_method === 'Card') {
      methods.push({ method: 'Card', amount: row.itemsTotalAmount });
    } else if (sale.multi_payment?.Cash === original.total) {
      methods.push({ method: 'Cash', amount: row.itemsTotalAmount });
    }
    const lines = row.returnValue.map(line => ({
      ...(typeof line.item_unit === 'string' && line.item_unit.trim() ? { unit: line.item_unit.trim() } : {}),
      name: String(line.item_name || line.name || ''), quantity: Number(line.item_quantity ?? line.quantity),
    }));
    if (lines.some(line => !line.name || !Number.isFinite(line.quantity) || line.quantity <= 0)) return null;
    total += minor(row.itemsTotalAmount);
    refunds.push({ reference: String(row.returnId), amount: row.itemsTotalAmount,
      review: !!row.review_required?.length, methods, lines });
  }
  if (!valid(original.total) || !valid(sale.items_return_total) || total !== minor(sale.items_return_total) ||
      total > minor(original.total) || (sale.sale_process === 'FullReturn' && total !== minor(original.total)))
    return null;
  const data = { ...sale };
  delete data.return_receipt_origin;
  for (const field of fields) data[field] = original[field];
  data.receipt_returns = { refunds, refunded: amount(total), net: amount(minor(original.total) - total),
    digits: policy.currencyDigits };
  return data;
}

// Historical records can predate the currency and return contracts.
// A damaged print snapshot must not make an unrelated refund fail.
function project(sale) {
  try {
    return projectSaved(sale);
  } catch {
    return null;
  }
}

module.exports = { capture, project };
