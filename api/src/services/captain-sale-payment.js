'use strict';

// Legacy desktop KOTs keep the default tender in partial_balance even when
// the complete bill is still outstanding. Only discard that exact unpaid
// shape; explicit paid amounts and partial tenders remain payment evidence.
function defaultTender(sale) {
  return (
    sale.payment_status === 'Unpaid' &&
    [false, 'false', 0, '0'].includes(sale.partial_check) &&
    sale.payment_pending != null &&
    Number.isFinite(Number(sale.sales_total)) &&
    Number(sale.payment_pending) === Number(sale.sales_total) &&
    Number(sale.partial_balance || 0) === Number(sale.sales_total)
  );
}

function paidAmount(sale) {
  if (Number(sale.paid_amount) > 0) return Number(sale.paid_amount);
  if (defaultTender(sale)) return 0;
  return Number(sale.paid_amount || sale.partial_balance || 0);
}

// A legacy terminal can record a partial tender without changing either
// payment_status or updated_date. Compare the original evidence on each
// transfer write, including the distinction between absent and null fields.
function transferPaymentFilter(sale) {
  const filter = { payment_status: 'Unpaid' };
  for (const field of [
    'paid_amount',
    'multi_payment',
    'payment_mode',
    'partial_balance',
    'partial_check',
    'payment_pending',
    'balance',
    'captain_payments',
    'captain_payment_version',
    'payment_correction_pending',
  ]) {
    filter[field] =
      sale[field] === undefined ? { $exists: false } : { $exists: true, $eq: sale[field] };
  }
  return filter;
}

module.exports = { paidAmount, defaultTender, transferPaymentFilter };
