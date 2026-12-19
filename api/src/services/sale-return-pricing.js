'use strict';

const Money = require('../utils/currency');
const { key } = require('../utils/order-line');
const { allocate, share } = require('../helpers/refund-allocation');

function conflict({ message }) {
  throw Object.assign(new Error(message), { status: 409 });
}

function quoteReturn(sale, selection) {
  if (
    (sale.payment_status && String(sale.payment_status).trim().toLowerCase() !== 'paid') ||
    Number(sale.payment_pending ?? 0) !== 0 ||
    ['Hold', 'Cancelled', 'Void', 'FullReturn'].includes(sale.sale_process)
  )
    conflict({ message: 'Only a completed, paid sale can be refunded.' });

  const policy = Money.snapshot(sale.money || sale);
  const minor = (value) => Money.toMinor(value, policy);
  const major = (value) => Money.fromMinor(value, policy);
  const selected = new Map();
  for (const item of selection) {
    const id = key(item);
    if (selected.has(id)) conflict({ message: 'Check the selected return lines.' });
    selected.set(id, item);
  }

  const kept = [];
  const returned = [];
  let chosen = 0;
  for (const line of sale.items) {
    const id = key(line);
    const requested = selected.get(id);
    const count = Math.round(Number(line.item_quantity) * 1000);
    const take = requested ? Math.round(Number(requested.item_quantity) * 1000) : 0;
    if (
      !Number.isSafeInteger(count) ||
      count <= 0 ||
      !Number.isSafeInteger(take) ||
      (requested && take <= 0) ||
      take > count ||
      line.total_amount == null ||
      !Number.isFinite(Number(line.item_price)) ||
      Number(line.item_price) < 0
    ) {
      conflict({ message: 'Check the selected return lines.' });
    }
    selected.delete(id);
    const total = minor(line.total_amount);
    if (total < 0) conflict({ message: 'Check the selected return lines.' });
    const amount = share(total, take, count);
    chosen += amount;
    const refund = { ...line, item_quantity: take / 1000, total_amount: major(amount) };
    const rest = {
      ...line,
      item_quantity: (count - take) / 1000,
      total_amount: major(total - amount),
    };
    for (const field of ['tax_amount', 'igst_tax', 'cgst_tax', 'sgst_tax']) {
      if (line[field] == null) continue;
      const tax = minor(line[field]);
      const part = share(tax, take, count);
      refund[field] = major(part);
      rest[field] = major(tax - part);
    }
    if (take) returned.push(refund);
    if (take < count) kept.push(rest);
  }
  if (selected.size || !returned.length) conflict({ message: 'Check the selected return lines.' });

  const allocation = allocate(sale, major(chosen));
  if (!allocation.valid)
    conflict({ message: 'Check the original receipt total and discount before refunding.' });
  return { kept, returned, ...allocation };
}

// Older tills submit their displayed prices and discount. Never silently
// settle a different amount from the one the cashier just confirmed.
function verifyReview(quote, kept, returned, payload) {
  const minor = (value) => Money.toMinor(value, quote.policy);
  function stale() {
    conflict({ message: 'Receipt amounts changed. Review the return again.' });
  }
  for (const [submitted, expected] of [
    [kept, quote.kept],
    [returned, quote.returned],
  ]) {
    const lines = new Map(expected.map((line) => [key(line), line]));
    for (const item of submitted) {
      const line = lines.get(key(item));
      if (
        !line ||
        Number(item.item_price) !== Number(line.item_price) ||
        Number(item.item_quantity) !== line.item_quantity ||
        minor(item.total_amount) !== minor(line.total_amount)
      )
        stale();
      lines.delete(key(item));
    }
    if (lines.size) stale();
  }
  const subtotal = quote.returned.reduce((sum, line) => sum + minor(line.total_amount), 0);
  const discount =
    payload.refund_discount_amount != null
      ? minor(payload.refund_discount_amount)
      : payload.extra_discount_type === 'percent'
        ? share(subtotal, Math.round(Number(payload.extra_discount || 0) * 100), 10000)
        : minor(payload.extra_discount);
  if (discount !== minor(quote.discount)) stale();
  const net = Money.fromMinor(subtotal - discount, quote.policy);
  const rounded = payload.round_off_check && (quote.roundOff || quote.remainingRoundOff);
  const displayed = payload.refund_preview ?? (rounded ? Math.round(net) : net);
  if (minor(displayed) !== minor(quote.amount)) stale();
}

module.exports = { quoteReturn, verifyReview };
