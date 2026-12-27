'use strict';
const Money = require('../utils/currency');
const payments = require('../helpers/sale-payment-summary');
const { remainingSaleTotal } = require('../helpers/reportable-sales');

// Returns keep the original tender history. Report only the remaining balance,
// following reportPaymentEntries without guessing how a mixed refund was split.
function historyPayments(sale, total, policy) {
  const returned = ['PartialReturn', 'FullReturn'].includes(sale.sale_process);
  if (returned && Money.toMinor(total, policy) === 0) return [];
  const rows = payments.rows({ ...sale, items_total: total });
  if (!returned || !rows.length) return rows;
  const balance = Money.toMinor(total, policy);
  const collected = rows.reduce((sum, row) => sum + Money.toMinor(row.amount, policy), 0);
  if (collected === balance) return rows;
  const original = sale.sales_total ?? sale.total;
  const matchesOriginal =
    (original != null && Money.toMinor(original, policy) === collected) ||
    (sale.items_return_total != null &&
      balance + Money.toMinor(sale.items_return_total, policy) === collected);
  const method = rows.length === 1 && matchesOriginal ? rows[0].method : 'Unallocated after return';
  return [{ method, amount: total }];
}

// Stream only summary fields: pagination must never limit the totals, and a
// large All time selection must not materialize whole sale/item documents.
async function historySummary(Model, filter) {
  const cursor = Model.find(filter)
    .select(
      'external_sale.currency external_sale.paymentBasis invoice_payment_receipts.amount invoice_payment_receipts.input.method payment_pending sale_process status payment_status sales_total total items_total items_return_total paid_amount partial_check partial_balance multi_payment captain_payments payment_mode currency currencyCode currency_code currencyDigits currency_digits currencySymbol currency_symbol'
    )
    .lean()
    .maxTimeMS(15000)
    .cursor({ batchSize: 500 });
  const groups = new Map();
  let openCredit = 0;
  let count = 0,
    cancelled = 0;
  try {
    for await (const sale of cursor) {
      if (
        [sale.sale_process, sale.status, sale.payment_status].some((v) =>
          /^(cancel|cancelled|canceled)$/i.test(String(v || '').trim())
        )
      ) {
        cancelled++;
        continue;
      }
      // Paid totals and tenders remain settled-only. Imported customer
      // credit is a completed sale, even while the shop awaits payment.
      const paid =
        String(sale.payment_status || '')
          .trim()
          .toLowerCase() === 'paid';
      const onCredit = sale.external_sale?.paymentBasis === 'customer-credit';
      if (!paid && !onCredit) continue;
      const policy = Money.snapshot(
        sale.external_sale?.currency ? { currencyCode: sale.external_sale.currency } : sale
      );
      const key = JSON.stringify([
        policy.currencyCode || policy.currencySymbol,
        policy.currencyDigits,
      ]);
      if (!groups.has(key))
        groups.set(key, {
          ...policy,
          totalMinor: 0,
          creditMinor: 0,
          dueMinor: 0,
          methods: new Map(),
        });
      const group = groups.get(key);
      const total = remainingSaleTotal(sale);
      if (!paid) {
        const amount = Money.toMinor(total, policy);
        if (sale.payment_pending == null) throw new Error('Missing credit balance');
        const due = Money.toMinor(sale.payment_pending, policy);
        if (due < 0 || due > amount) throw new Error('Invalid credit balance');
        group.creditMinor += amount;
        group.dueMinor += due;
        openCredit++;
        continue;
      }
      count++;
      group.totalMinor += Money.toMinor(total, policy);
      if (!Number.isSafeInteger(group.totalMinor))
        throw new Error('Sales summary exceeds supported amount');
      // The same tender precedence used by receipt details prevents counting
      // Captain journals and their projected multi_payment amounts twice.
      for (const row of historyPayments(sale, total, policy)) {
        const method = row.method.toLowerCase();
        const entry = group.methods.get(method) || { method: row.method, minor: 0 };
        entry.minor += Money.toMinor(row.amount, policy);
        if (!Number.isSafeInteger(entry.minor))
          throw new Error('Payment summary exceeds supported amount');
        group.methods.set(method, entry);
      }
    }
  } finally {
    await cursor.close();
  }
  return {
    count,
    ...(openCredit ? { completedCount: count + openCredit } : {}),
    cancelled,
    currencies: [...groups.values()].map((g) => ({
      currencyCode: g.currencyCode,
      currencySymbol: g.currencySymbol,
      currencyDigits: g.currencyDigits,
      total: Money.fromMinor(g.totalMinor, g),
      ...(openCredit
        ? {
            completedTotal: Money.fromMinor(g.totalMinor + g.creditMinor, g),
            outstanding: Money.fromMinor(g.dueMinor, g),
          }
        : {}),
      payments: [...g.methods.values()]
        .sort((a, b) => a.method.localeCompare(b.method))
        .map((p) => ({ method: p.method, amount: Money.fromMinor(p.minor, g) })),
    })),
  };
}
module.exports = historySummary;
