'use strict';

// Classic edits normally replace the tender map. Take Payment adds only
// what has just been collected to the original, authoritative sale.
function collection(sale, data, total) {
  const cents = value => Math.round(Number(value) * 100);
  const due = cents(sale.payment_pending);
  const prior = cents(sale.partial_balance);
  const amount = cents(data.partial_balance);
  if (!['Add', 'Edit'].includes(sale.sale_process) ||
      !/^(unpaid|partial{1,2}y? paid)$/i.test(sale.payment_status) ||
      String(sale.customer_id) !== String(data.customer_id) ||
      !Number.isSafeInteger(due) || !Number.isSafeInteger(prior) ||
      due <= 0 || prior < 0 || prior + due !== cents(total) ||
      cents(sale.sales_total) !== cents(total) || due !== cents(data.collect_balance) ||
      !Number.isSafeInteger(amount) || amount <= 0 || amount > due ||
      [true, 'true'].includes(data.unpaid) || [true, 'true'].includes(data.wallet_check)) return null;
  const additions = data.multi_payment;
  if (!additions || Array.isArray(additions) || typeof additions !== 'object') return null;
  const methods = new Map();
  if (prior) {
    for (const row of require('../helpers/sale-payment-summary').rows(sale))
      methods.set(row.method, cents(row.amount));
    if ([...methods.values()].reduce((a,b) => a+b,0) !== prior) return null;
  }
  let received = 0;
  for (const [name, value] of Object.entries(additions)) {
    if (!name.trim() || /[.$,]/.test(name) || /^(wallet|__proto__|constructor|prototype)$/i.test(name) ||
        !Number.isFinite(value) || value <= 0 || cents(value)/100 !== value) return null;
    const method = [...methods.keys()].find(key => key.toLowerCase() === name.toLowerCase()) || name;
    methods.set(method, (methods.get(method) || 0) + cents(value));
    received += cents(value);
  }
  if (received !== amount) return null;
  return {
    partial_check: 'true', partial_balance: (prior + amount) / 100,
    payment_mode: [...methods.keys()].join(', '),
    multi_payment: Object.fromEntries([...methods].map(([name,value]) => [name,value / 100])),
  };
}

module.exports = { collection };
