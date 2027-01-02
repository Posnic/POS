'use strict';

const { ObjectId } = require('mongodb');
const currency = require('../utils/currency');
const payment = require('./payment-methods');
const { resolveAccess, moduleAccessAllowed } = require('../utils/access-resolver');

// Receipt-only identity. Nothing is inserted into Items, even on an offline till.
function identity(license) {
  return require('node:crypto')
    .createHash('sha256')
    .update('quick-sale:' + license)
    .digest('hex')
    .slice(0, 24);
}

function allowed(user) {
  const acl = resolveAccess(user);
  return (
    moduleAccessAllowed(user, 'sales', 'write') &&
    acl.pos?.quick_sale !== false &&
    !acl.pos_manager_approval?.includes('quick_sale')
  );
}

async function methods(db, branch) {
  // Only the counter's manually recorded tenders. Gateway and balance flows
  // must continue through their own verification / account selection.
  const rows = await db
    .collection('payment_method')
    .find({
      branch_id: branch._id,
      license: branch.license,
    })
    .toArray();
  const manual = rows.map((row) => ({
    ...row,
    enabled:
      row.enabled !== false &&
      !row.gateway &&
      !row.terminal &&
      !row.requires_verification &&
      !row.requires_reference &&
      !row.provider,
  }));
  return payment
    .enabled(manual, branch, true)
    .filter(
      (name) =>
        name.length <= 100 &&
        !/^(qrpay|razorpay|phonepe|wallet|credit|mixed|unpaid|partial|giftcard|online|terminal|stripe|paypal)$/i.test(
          name.replace(/[\s_-]/g, '')
        )
    );
}

async function configuration(db, branch) {
  const choices = await methods(db, branch);
  const money = currency.counterPolicy(branch);
  const taxable =
    branch.indian_gst === 'gst_on' || (branch.module_tax_enable ?? branch.tax_checkbox ?? true);
  let tax = null;
  if (taxable && branch.default_tax) {
    tax = await db.collection('grouptax').findOne({
      _id: new ObjectId(String(branch.default_tax)),
      branch_id: branch._id,
      license: branch.license,
    });
    if (!tax || tax.rate == null || !Number.isFinite(Number(tax.rate)) || Number(tax.rate) < 0)
      throw new Error('The default tax is unavailable. Check Tax settings.');
  }
  return {
    branch: String(branch._id),
    branchName: branch.branch_name,
    enabled: branch.quick_sale_enable !== false,
    id: identity(branch.license),
    money,
    methods: choices,
    name: branch.quick_sale_name || '',
    method: branch.quick_sale_method || (choices.includes('Cash') ? 'Cash' : ''),
    tax: {
      id: String(tax?._id || ''),
      value: Number(tax?.rate || 0),
      name: tax?.name || '',
      fields: tax?.tax_fields || [],
    },
  };
}

function documentFor(branch, line, tax) {
  return {
    _id: new ObjectId(identity(branch.license)),
    branch_id: branch._id,
    license: branch.license,
    item_status: 'instant',
    unit: 'qty',
    name: line.item_name,
    selling_price: Number(line.sale_inline_item_price),
    itemid: '',
    company_price: 0,
    track_inventory: false,
    negative_stock: true,
    available_quantity: 0,
    tax: tax.value,
    tax_type: 'inclusive',
    tax_name: tax.name,
    tax_fields: tax.fields,
  };
}

function validate(config, data) {
  const method = data.payment_mode;
  const line = data.items?.[0];
  const expected = data.quick_sale;
  if (
    !config.enabled ||
    !expected ||
    expected.branch !== config.branch ||
    expected.currency !== config.money.currencyCode ||
    expected.digits !== config.money.currencyDigits ||
    expected.tax !== config.tax.id ||
    line?.tax !== config.tax.value ||
    expected.name !== config.name ||
    expected.method !== config.method
  )
    return 'Settings changed. Reopen Quick sale before recording payment.';
  if (
    ['partial_check', 'unpaid', 'wallet_check'].some((flag) => String(data[flag]) === 'true') ||
    data.sale_method === 'Table-Order' ||
    (data.sale_process != null && data.sale_process !== 'Add') ||
    (method !== 'Cash' && data.cash_received != null) ||
    !config.methods.includes(method) ||
    Object.keys(data.multi_payment || {}).length !== 1 ||
    data.multi_payment[method] !== data.sales_total
  )
    return 'Choose an enabled payment method.';
  if (
    typeof data.idempotencyKey !== 'string' ||
    !data.idempotencyKey.trim() ||
    !Array.isArray(data.items) ||
    data.items.length !== 1 ||
    line.item_id !== config.id ||
    line.item_status !== 'instant' ||
    line.item_quantity !== 1 ||
    line.tax_type !== 'inclusive' ||
    typeof line.item_name !== 'string' ||
    !line.item_name.trim() ||
    line.item_name.length > 100 ||
    line.modifiers?.length ||
    typeof data.sales_total !== 'number' ||
    !(data.sales_total > 0 && data.sales_total <= 1000000) ||
    data.sales_total !== Number(data.sales_total.toFixed(config.money.currencyDigits)) ||
    line.sale_inline_item_price !== data.sales_total ||
    line.item_price_total !== data.sales_total ||
    (method === 'Cash' && data.cash_received !== data.sales_total)
  )
    return 'Enter a valid Quick sale amount.';
}

module.exports = { allowed, methods, configuration, identity, documentFor, validate };
