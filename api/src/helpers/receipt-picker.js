'use strict';

const moment = require('moment-timezone');

const literalText = (text) => text.trim().replace(/[.*+?^$\x7b\x7d()|[\]\\]/g, '\\$&');

// Use only identifiers saved with this line. A catalogue lookup could now
// point at a replacement item and would miss deleted products.
const codeFields = ['item_sku', 'barcode_id', 'sku', 'barcode', 'barcode_aliases'];
// Keep only sale-time identifiers. A later edit, settlement or return must
// never substitute the codes now assigned to the catalogue item.
function snapshotCodes(product, previous) {
  const source = previous || product;
  const item_sku = previous ? source.item_sku || source.item_code || source.sku : source.itemid;
  const barcode_id = String(source.barcode_id || source.barcode || '').trim();
  const aliases = previous
    ? Array.isArray(source.barcode_aliases)
      ? source.barcode_aliases
      : []
    : require('../utils/item-barcodes').codes(product);
  const extra = [
    ...new Set(
      aliases.filter(
        (code) =>
          typeof code === 'string' && code.trim() && code !== barcode_id && code !== item_sku
      )
    ),
  ];
  return { item_sku: item_sku || '', barcode_id, ...(extra.length && { barcode_aliases: extra }) };
}
function savedCodes(line) {
  if (!line) return {};
  const codes = [
    ...new Set(
      codeFields
        .flatMap((field) =>
          field === 'barcode_aliases' && Array.isArray(line[field]) ? line[field] : [line[field]]
        )
        .filter((value) => typeof value === 'string' && value.trim())
    ),
  ];
  return codes.length ? { codes } : {};
}

// Intersect receipt eligibility with the same session and branch constraints
// as Sales history. Dates refer to the shop's day, even across DST changes.
function criteria(query, branch, zone) {
  const clauses = [
    {
      branch_id: branch,
      is_deleted: { $ne: true },
      sale_process: { $in: ['Add', 'Edit', 'PartialReturn', 'FullReturn'] },
    },
  ];
  if (query.receipt_id !== undefined) {
    if (typeof query.receipt_id !== 'string' || !/^[a-f0-9]{24}$/i.test(query.receipt_id))
      return null;
    clauses.push({ _id: query.receipt_id });
  }
  for (const field of ['sales_id', 'customer_name']) {
    const value = query[field];
    if (!value) continue;
    if (typeof value !== 'string' || value.length > 128) return null;
    clauses.push({
      [field]: { $regex: literalText(value), $options: 'i' },
    });
  }
  if (query.receipt_item !== undefined) {
    const value = query.receipt_item;
    if (typeof value !== 'string' || !value.trim() || value.length > 128) return null;
    // Match the supported receipt line snapshots before counting or paginating.
    const literal = literalText(value);
    clauses.push({
      $or: [
        ...['name', 'item_name', 'product_name', ...codeFields].map((field) => ({
          ['items.' + field]: { $regex: literal, $options: 'i' },
        })),
        {
          sale_process: { $in: ['PartialReturn', 'FullReturn'] },
          $or: ['item_name', ...codeFields].map((field) => ({
            ['items_return.returnArray.returnValue.' + field]: { $regex: literal, $options: 'i' },
          })),
        },
      ],
    });
  }
  if (query.business_day) {
    if (typeof query.business_day !== 'string') return null;
    const start = moment.tz(query.business_day, 'YYYY-MM-DD', true, zone);
    if (!start.isValid() || start.format('YYYY-MM-DD') !== query.business_day) return null;
    clauses.push({
      date: { $gte: start.toDate(), $lt: start.clone().add(1, 'day').startOf('day').toDate() },
    });
  }
  return clauses;
}

// History needs to distinguish an unnamed linked customer from a guest.
// Do not add identifiers or contact details to these sales-only responses.
function customerLink({ customer_name, customer_id }) {
  return !String(customer_name || '').trim() && /^[a-f0-9]{24}$/i.test(String(customer_id || ''))
    ? { customer_linked: true }
    : {};
}

// A visibility hint for counter history only. Never return staff or register
// identifiers. The copy endpoint must still authorize and reconcile the sale.
function counterCopyCandidate(sale, operator, register) {
  return (
    !!operator &&
    !!sale &&
    String(sale.created_by_id) === String(operator) &&
    String(sale.cashregister_id ?? '') === String(register ?? '') &&
    ['Add', 'Edit'].includes(sale.sale_process) &&
    sale.payment_status === 'Paid' &&
    !sale.captain_transfer_allocation &&
    sale.payment_correction_pending === undefined &&
    sale.return_refund_lock === undefined &&
    !sale.return_refund_transactions?.length &&
    !sale.paid_bill_corrections?.length
  );
}

function row({
  _id,
  sales_id,
  customer_id,
  customer_name,
  date,
  sales_total,
  sale_process,
  items_return_total,
  currencyCode,
  currencyDigits,
  currencySymbol,
  updated_date,
  created_date,
}) {
  return {
    _id,
    sales_id,
    customer_name,
    ...customerLink({ customer_name, customer_id }),
    date,
    sales_total,
    ...(['FullReturn', 'PartialReturn'].includes(sale_process)
      ? { sale_process, items_return_total }
      : {}),
    currencyCode,
    currencyDigits,
    currencySymbol,
    order_revision: updated_date || created_date || null,
  };
}

// The sale service stores a fixed reduction per sold unit, with precedence
// over a percentage. A legacy line's aggregate discount is not a unit price.
function lineDiscount(item) {
  if (!item) return {};
  const fixed = item.sale_inline_discount_value;
  const percent = item.sale_inline_discount_pervalue;
  if (fixed != null && fixed !== 0) {
    return Number.isFinite(fixed) && fixed > 0 ? { discountAmount: fixed } : {};
  }
  return Number.isFinite(percent) && percent > 0 && percent <= 100
    ? { discountPercent: percent }
    : {};
}

function savedUnit(line) {
  const unit = line.item_unit || line.unit_conversion?.unit || line.unit;
  return typeof unit === 'string' && unit.trim() && unit.trim() !== 'qty'
    ? { unit: unit.trim() }
    : {};
}

// An event total belongs to the entire return, never to one search hit.
// Older receipts may have incomplete allocations or no currency snapshot.
function reconciledEvents(sale) {
  if (
    !/^[A-Z]{3}$/.test(sale.currencyCode) ||
    !Number.isInteger(sale.currencyDigits) ||
    sale.currencyDigits < 0 ||
    sale.currencyDigits > 4 ||
    !Number.isFinite(sale.items_return_total) ||
    sale.refund_reconciliation_pending
  )
    return false;
  const { toMinor, fromMinor } = require('../utils/currency');
  let total = 0;
  try {
    for (const block of sale.items_return) {
      const amount = block?.returnArray?.itemsTotalAmount;
      const rows = block?.returnArray?.returnValue;
      if (
        !Number.isFinite(amount) ||
        amount < 0 ||
        !Array.isArray(rows) ||
        !rows.length ||
        rows.some((line) => typeof line?.item_name !== 'string' || !line.item_name.trim())
      )
        return false;
      const minor = toMinor(amount, sale);
      if (fromMinor(minor, sale) !== amount) return false;
      total += minor;
    }
    return Number.isSafeInteger(total) && fromMinor(total, sale) === sale.items_return_total;
  } catch {
    return false;
  }
}

function lines(sale) {
  return (sale.items || []).map((item) => ({
    name: String(item.name || item.item_name || item.product_name || ''),
    quantity: item.quantity ?? item.item_quantity ?? item.qty ?? null,
    ...savedUnit(item),
    ...savedCodes(item),
    ...lineDiscount(item),
    // The saved line total already accounts for changes to this line.
    // Never infer a price from today's catalogue or spread bill adjustments.
    ...(Number.isFinite(item.total_amount) ? { amount: item.total_amount } : {}),
  }));
}

// Preserve the receipt's append order even when a filter skips a refund.
// No internal references, cost, operator identity or payment details.
function returnedMatches(sale, term, history = false) {
  if (
    (!term && !history) ||
    !['PartialReturn', 'FullReturn'].includes(sale.sale_process) ||
    !Array.isArray(sale.items_return)
  )
    return [];
  const includeTotals = !term && history && reconciledEvents(sale);
  const match = term && new RegExp(literalText(term), 'iu');
  return sale.items_return.flatMap((block, index) => {
    const rows = block?.returnArray?.returnValue;
    if (!Array.isArray(rows)) return [];
    const raw = block.returnArray.returnDate;
    const date =
      raw instanceof Date || (typeof raw === 'string' && /T.*(?:Z|[+-]\d\d:\d\d)$/.test(raw))
        ? new Date(raw)
        : null;
    const at = date && Number.isFinite(date.getTime()) ? date.toISOString() : null;
    return rows
      .filter(
        (line) =>
          typeof line?.item_name === 'string' &&
          line.item_name.trim() &&
          (!match ||
            match.test(line.item_name) ||
            savedCodes(line).codes?.some((code) => match.test(code)))
      )
      .map((line, position) => ({
        ...(includeTotals && position === 0
          ? { eventTotal: block.returnArray.itemsTotalAmount }
          : {}),
        name: line.item_name,
        ...savedUnit(line),
        ...savedCodes(line),
        quantity: line.item_quantity ?? null,
        event: index + 1,
        ...(at ? { returned_at: at } : {}),
      }));
  });
}

// Only the guest document goes to the renderer. Never send the complete sale,
// contact details, payment references, or internal notes to the till.
function copyDocument(sale, branch, payments) {
  if (
    !(sale.date instanceof Date) ||
    !Number.isFinite(+sale.date) ||
    !Array.isArray(sale.items) ||
    !sale.items.length
  )
    return null;
  const guest = {
    ...sale,
    customer_address: undefined,
    customer_phone: undefined,
    customer_email: undefined,
    sales_description: undefined,
    captain_payments: undefined,
    receipt_quote: undefined,
    multi_payment: payments,
  };
  const bill = require('./bill-payload').buildBillPayload(guest, branch, { combineItems: false });
  const data = bill.receiptDocument;
  if (
    !data ||
    data.receipt_line_rows.length !== sale.items.length ||
    data.items_total !== sale.sales_total
  )
    return null;
  // Do not print an incomplete price snapshot as a free item. The item total
  // may include tax or a discount and cannot substitute for its original rate.
  if (
    sale.items.some((item, index) => {
      const rate = item.unit_price ?? item.item_base_price ?? item.item_price;
      const row = data.receipt_line_rows[index];
      return (
        !Number.isFinite(rate) ||
        rate < 0 ||
        !(Number(row.qty) > 0) ||
        (row.amount === 0 && item.total_amount > 0)
      );
    })
  )
    return null;
  const { toMinor, policy } = require('../utils/currency');
  const money = policy(sale);
  const minor = (amount) => toMinor(amount, money);
  const total =
    minor(data.items_subtotal) -
    minor(data.discount) +
    minor(data.tax) +
    minor(data.round_off) +
    data.charges.reduce((sum, charge) => sum + minor(charge.amount), 0);
  if (
    total !== minor(data.items_total) ||
    payments.reduce((sum, payment) => sum + minor(payment.amount), 0) !== total
  )
    return null;
  // A wallet debit uses the partial-payment ledger even when fully settled.
  // The reconciled tender rows already account for the entire guest payment.
  if (
    sale.payment_status === 'Paid' &&
    sale.payment_pending === 0 &&
    sale.partial_balance === sale.sales_total &&
    sale.wallet_amount > 0 &&
    payments.some((row) => row.method === 'Wallet' && row.amount === sale.wallet_amount)
  ) {
    data.partial_check = false;
  }
  const zone = branch.time_zone || process.env.DEFAULT_TIMEZONE;
  data.receipt_date = moment(sale.date)
    .tz(zone && moment.tz.zone(zone) ? zone : 'UTC')
    .format('DD/MM/YYYY HH:mm');
  data.receipt_date_order = 'dmy';
  // Only disclose a reconciled handover on the original cash tender.
  // Later corrections can leave historical amounts on the saved bill.
  const exact = (amount) =>
    Number.isFinite(amount) &&
    Number.isSafeInteger(Math.round(amount * money.factor)) &&
    Math.round(amount * money.factor) / money.factor === amount;
  const cash = payments.filter((row) => row.method === 'Cash');
  if (
    !sale.payment_corrections?.length &&
    cash.length === 1 &&
    exact(cash[0].amount) &&
    cash[0].amount > 0 &&
    exact(sale.cash_received) &&
    exact(sale.change_due) &&
    sale.change_due > 0 &&
    minor(sale.cash_received) - minor(sale.change_due) === minor(cash[0].amount)
  ) {
    data.receipt_cash = { received: sale.cash_received, change: sale.change_due };
  }
  data.currencyCode = sale.currencyCode;
  data.currencyDigits = sale.currencyDigits;
  data.wording_snapshot = sale.wording_snapshot;
  return data;
}

// Counter staff see recorded changes, never command IDs, fingerprints,
// register journals, customer fields or payment references.
function paymentAudit(sale, branch) {
  if (!Array.isArray(sale.payment_corrections) || !sale.payment_corrections.length) return null;
  const entries = [];
  for (const change of sale.payment_corrections) {
    const entry = { kind: 'payment' };
    for (const key of ['before', 'after']) {
      const rows = change?.[key];
      if (
        !Array.isArray(rows) ||
        !rows.length ||
        rows.some(
          (row) => typeof row?.method !== 'string' || !Number.isFinite(row.amount) || row.amount < 0
        )
      )
        return null;
      entry[key] = rows.map(({ method, amount }) => ({ method, amount }));
    }
    const at =
      change.at instanceof Date || typeof change.at === 'string' ? new Date(change.at) : null;
    entry.at = at && Number.isFinite(+at) ? at.toISOString() : null;
    entry.actor = typeof change.actor === 'string' ? change.actor : '';
    entry.reason = typeof change.reason === 'string' ? change.reason : '';
    entries.push(entry);
  }
  const zone = branch.time_zone || process.env.DEFAULT_TIMEZONE;
  return {
    entries: entries.reverse(),
    timeZone: zone && moment.tz.zone(zone) ? zone : 'UTC',
    currencyCode: sale.currencyCode,
    currencyDigits: sale.currencyDigits,
  };
}

module.exports = {
  criteria,
  row,
  lines,
  returnedMatches,
  customerLink,
  copyDocument,
  counterCopyCandidate,
  paymentAudit,
  snapshotCodes,
  savedCodes,
  codeFields,
  lineDiscount,
};
