'use strict';

const { liveSale, saleFlags } = require('../helpers/reportable-sales');

// Receipt recovery must agree with the approved checkout even if the browser
// lost the original HTTP response. Never infer payment from a matching ID.
const projection = {
  assist_posting_pending: 1,
  sales_id: 1,
  customer_id: 1,
  created_by_id: 1,
  sale_process: 1,
  payment_status: 1,
  currencyCode: 1,
  currencyDigits: 1,
  partial_balance: 1,
  payment_pending: 1,
  'items.item_price': 1,
  'items.item_discount': 1,
  'items.item_discount_percentage': 1,
  tax: 1,
  items_total: 1,
  extra_discount: 1,
  extra_discount_type: 1,
  sale_extra_discount: 1,
  sales_total: 1,
  payment_mode: 1,
  payment_correction_pending: 1,
  refund_reconciliation_pending: 1,
  'items.item_id': 1,
  'items.item_quantity': 1,
  cash_received: 1,
  change_due: 1,
  multi_payment: 1,
  ...Object.fromEntries(saleFlags.map((name) => [name, 1])),
  // A zero-value return can still move stock. One entry establishes that
  // the original checkout is no longer the whole transaction.
  items_return: { $slice: 1 },
  items_return_total: 1,
  number_of_items_return: 1,
};
function postedMinor(value, currency) {
  if (!Number.isFinite(value) || value < 0) return null;
  const money = require('../utils/currency');
  const minor = money.toMinor(value, currency);
  return money.fromMinor(minor, currency) === value ? minor : null;
}

function matches(sale, bill, actor, hold = false) {
  if (
    !sale ||
    sale.assist_posting_pending ||
    !liveSale(sale) ||
    !bill ||
    bill.split_draft ||
    typeof sale.sales_id !== 'string' ||
    !sale.sales_id.trim() ||
    !actor ||
    !sale.created_by_id ||
    String(sale.created_by_id) !== String(actor) ||
    sale.sale_process !== (hold ? 'Hold' : 'Add') ||
    sale.payment_correction_pending ||
    sale.refund_reconciliation_pending ||
    (sale.items_return != null &&
      (!Array.isArray(sale.items_return) || sale.items_return.length !== 0)) ||
    (sale.items_return_total != null && sale.items_return_total !== 0) ||
    (sale.number_of_items_return != null && sale.number_of_items_return !== 0) ||
    sale.payment_status !== (hold || bill.credit ? 'Unpaid' : 'Paid') ||
    sale.payment_mode !==
      (hold
        ? ''
        : bill.credit
          ? 'Credit'
          : bill.allocation
            ? 'Mixed'
            : bill.payment_method || 'Cash') ||
    sale.sales_total !== bill.total ||
    !Array.isArray(bill.lines) ||
    !bill.lines.length ||
    !Array.isArray(sale.items) ||
    bill.lines.length !== sale.items.length
  )
    return false;
  // The service stores the sum of line taxes before display rounding.
  // Compare at the approved currency precision, never coerce missing money
  // to zero. Reviews and saved chat summaries use different field names.
  const money = require('../utils/currency');
  const currency = money.policy(bill);
  const percent = bill.discountPercent ?? bill.discount_percent ?? 0;
  const discount = bill.discountValue ?? bill.discount_value ?? 0;
  if (
    !Number.isFinite(sale.tax) ||
    !Number.isFinite(bill.tax) ||
    sale.tax < 0 ||
    bill.tax < 0 ||
    sale.items_total !== bill.total ||
    sale.extra_discount !== percent ||
    sale.sale_extra_discount !== discount ||
    (percent !== 0 && sale.extra_discount_type !== 'percent')
  )
    return false;
  try {
    if (money.toMinor(sale.tax, currency) !== money.toMinor(bill.tax, currency)) return false;
    const due = postedMinor(bill.total, currency);
    if (due === null) return false;
    // Matching snapshots alone cannot establish that a split paid the bill.
    if (bill.allocation) {
      if (
        hold ||
        bill.credit ||
        bill.payment_method ||
        typeof bill.allocation !== 'object' ||
        Array.isArray(bill.allocation)
      )
        return false;
      const parts = Object.entries(bill.allocation);
      if (parts.length < 2) return false;
      let remaining = due;
      for (const [name, value] of parts) {
        const minor = postedMinor(value, currency);
        if (!name.trim() || !minor || minor > remaining) return false;
        remaining -= minor;
      }
      if (remaining !== 0) return false;
    }
  } catch {
    return false;
  }
  if (
    (currency.currencyCode && sale.currencyCode !== currency.currencyCode) ||
    sale.currencyDigits !== currency.currencyDigits ||
    sale.partial_balance !== (hold || bill.credit ? 0 : bill.total) ||
    sale.payment_pending !== (hold || bill.credit ? bill.total : 0) ||
    (!bill.allocation &&
      sale.multi_payment != null &&
      (!Array.isArray(sale.multi_payment) || sale.multi_payment.length))
  )
    return false;
  const customer = bill.customerId || bill.customer_id;
  if (customer && String(sale.customer_id) !== String(customer)) return false;
  if (sale.cash_received !== undefined || sale.change_due !== undefined) {
    if (bill.payment_method || bill.allocation || bill.credit || hold) return false;
    if (
      !Number.isFinite(sale.cash_received) ||
      !Number.isFinite(sale.change_due) ||
      sale.change_due < 0
    )
      return false;
    // Tender and change are posted amounts. Rounding either can hide a
    // discrepancy smaller than one minor unit during receipt recovery.
    try {
      const received = postedMinor(sale.cash_received, currency);
      const change = postedMinor(sale.change_due, currency);
      if (
        received === null ||
        change === null ||
        received - change !== money.toMinor(bill.total, currency)
      )
        return false;
    } catch {
      return false;
    }
  }
  if (
    bill.allocation &&
    !require('node:util').isDeepStrictEqual(sale.multi_payment, bill.allocation)
  )
    return false;
  return bill.lines.every((line, index) => {
    const item = sale.items[index];
    return (
      item &&
      line?.item_id &&
      item.item_id &&
      Number.isFinite(line.qty) &&
      line.qty > 0 &&
      Number.isFinite(line.unit_price) &&
      line.unit_price >= 0 &&
      String(item.item_id) === String(line.item_id) &&
      item.item_quantity === line.qty &&
      item.item_price === line.unit_price &&
      item.item_discount === (line.discount_amount ?? 0) &&
      item.item_discount_percentage === (line.discount_percentage ?? 0)
    );
  });
}
module.exports = { projection, matches };
