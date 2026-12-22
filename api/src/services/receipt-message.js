'use strict';

const { policy } = require('../utils/currency');

function needsLink(settings) {
  return settings.whatsapp_mode === 'cloud' || settings.whatsapp_transport === 'connector';
}

// Use the same saved values for preview and delivery. A customer or product
// name can itself contain dollar signs or placeholder text. Expand only once.
function render(template, sale, branch = {}) {
  const saved = policy(sale);
  const currency = saved.currencyCode ? saved : policy(branch);
  const money = (value) => {
    const amount = Number(value ?? 0);
    if (!Number.isFinite(amount)) throw new Error('Invalid receipt amount');
    return amount.toFixed(currency.currencyDigits);
  };
  const items = sale.items || [];
  const component = (key) => money(items.reduce((sum, item) => sum + Number(item[key] ?? 0), 0));
  const lines = items.map((item, index) => {
    const amount = money(item.item_total ?? item.total_amount ?? item.item_price_total ?? item.total ?? item.price);
    const price = currency.currencyCode ? currency.currencyCode + ' ' + amount : amount;
    return (index + 1) + '. ' + item.item_name + ' × ' + item.item_quantity + ' · ' + price;
  });
  const date = new Date(sale.date);
  const values = {
    customer_name: sale.customer_name || 'Valued Customer',
    sale_id: sale.sales_id || sale._id,
    sale_date: Number.isFinite(date.getTime())
      ? date.toLocaleDateString(undefined, { timeZone: branch.time_zone || undefined }) : '',
    total_amount: money(sale.sales_total ?? sale.total),
    company_name: branch.company_name || branch.branch_name || sale.branch_name,
    branch_name: sale.branch_name || branch.branch_name,
    branch_address: branch.printing_address || branch.address,
    branch_phone: branch.store_telephone || branch.phone,
    branch_email: branch.store_email || branch.email,
    subtotal: money(sale.items_subtotal ?? sale.subtotal_amount ?? sale.subtotal),
    discount: money(sale.discount),
    tax: money(sale.tax),
    // Never turn a generic VAT amount or tax rate into assumed GST components.
    cgst: component('cgst_tax'),
    sgst: component('sgst_tax'),
    igst: component('igst_tax'),
    items_list: lines.length ? '\n' + lines.join('\n') + '\n' : '',
  };
  return template.replace(/\{([a-z_]+)\}/g, (token, key) =>
    Object.hasOwn(values, key) ? values[key] ?? '' : token
  );
}

function revision(snapshot) {
  return require('node:crypto').createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
}

module.exports = { needsLink, render, revision };
