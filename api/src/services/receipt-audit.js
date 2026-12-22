'use strict';
const receiptCurrency = require('../helpers/receipt-currency');
const { allowed } = require('../utils/branch-access');

// A receipt preview is read only. Do not invoke payment-correction.read,
// which can finish an interrupted drawer update. Keep actor IDs, internal
// request keys, register state and full line snapshots out of the preview.
module.exports = function receiptAudit(sale, branch, user) {
  const corrections = sale.payment_corrections;
  const edits = sale.paid_bill_corrections;
  if (!user || !allowed(user, 'sales') || (!corrections?.length && !edits?.length)) return;
  const { currencyCode, currencyDigits, currencySymbol } = receiptCurrency(sale.money || sale);
  const zone = branch.time_zone || process.env.DEFAULT_TIMEZONE;
  const timeZone = zone && require('moment-timezone').tz.zone(zone) ? zone : 'UTC';
  const entries = [];
  const tenders = rows => Array.isArray(rows) && rows.length && rows.every(row =>
    typeof row?.method === 'string' && row.method.trim() && Number.isFinite(row.amount))
    ? rows.map(({ method, amount }) => ({ method, amount })) : null;
  for (const [kind, list] of [['payment', corrections], ['bill', edits]]) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!item || (sale.payment_correction_pending && sale.payment_correction_pending.id === item.id)) continue;
      const date = item.at ? new Date(item.at) : null;
      const at = date && Number.isFinite(date.getTime()) ? date.toISOString() : null;
      const side = value => kind === 'payment' ? tenders(value) :
        Number.isFinite(value?.sales_total) ? [{ method: '', amount: value.sales_total }] : null;
      entries.push({
        kind, at, actor: typeof item.actor === 'string' ? item.actor : '',
        reason: typeof item.reason === 'string' ? item.reason : '',
        before: side(item.before), after: side(item.after),
      });
    }
  }
  if (!entries.length) return;
  entries.reverse().sort((a, b) => (b.at || '').localeCompare(a.at || ''));
  return { entries, timeZone, currencyCode, currencyDigits, currencySymbol };
};
