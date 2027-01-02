'use strict';

// Render from the same saved bill for the cashier preview and automatic delivery.
// A single pass keeps placeholder-like text inside customer names literal.
const fields = [
  'customer_name',
  'sale_id',
  'sale_date',
  'total_amount',
  'company_name',
  'branch_name',
  'branch_phone',
  'branch_email',
];
function valid(message) {
  return (
    typeof message === 'string' &&
    !!message.trim() &&
    message.length <= 1000 &&
    !/[{}]/.test(
      message.replace(/\{([a-z_]+)\}/g, (token, key) => (fields.includes(key) ? '' : token))
    )
  );
}
// Use the same outlet day and date order as the invoice PDF.
function saleDay(value, branch) {
  if (!value) return null;
  const moment = require('moment-timezone');
  const { branchTimezone, MONGO_FORMATS, DEFAULT_ORDER } = require('../utils/date-preference');
  const date = moment(new Date(value)).locale('en');
  if (!date.isValid()) return null;
  const zone = branchTimezone(branch);
  if (moment.tz.zone(zone)) date.tz(zone);
  const order = String(branch?.client_dateformat || '')
    .trim()
    .toLowerCase();
  return date.format((Object.hasOwn(MONGO_FORMATS, order) ? order : DEFAULT_ORDER).toUpperCase());
}

function render(message, sale, branch) {
  if (!valid(message)) return null;
  const name = branch.branch_name || branch.name || sale.branch_name || '';
  const values = {
    customer_name: sale.customer_name || sale.customer?.name || 'Valued Customer',
    sale_id: sale.sales_id || sale._id,
    sale_date: message.includes('{sale_date}') ? saleDay(sale.date, branch) : null,
    total_amount: sale.sales_total ?? sale.items_total,
    company_name: name,
    branch_name: name,
    branch_phone: branch.phone,
    branch_email: branch.email,
  };
  let complete = true;
  const text = message
    .replace(/\{([a-z_]+)\}/g, (_, key) => {
      const value = String(values[key] ?? '').trim();
      if (!value || value === 'Invalid Date') complete = false;
      return value;
    })
    .trim();
  return complete && text && text.length <= 1024 ? text : null;
}
module.exports = { valid, render };
