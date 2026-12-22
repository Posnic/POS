'use strict';

const { ObjectId } = require('mongodb');
const Money = require('../utils/currency');

// A return and its replacement may arrive on different sync batches. A
// one-sided reference is never enough to identify another customer's bill.
function verified(original, replacement) {
  const source = replacement.exchange_origin;
  if (replacement.hasBuyer || (replacement.customer_id &&
      String(replacement.customer_id) !== String(original.customer_id))) return false;
  if (!source || source.completed !== true || source.sale_id !== String(original._id) ||
      source.number !== original.sales_id || !source.return_id || !source.return_object_id ||
      !original.sales_id || !replacement.sales_id || String(original._id) === String(replacement._id) ||
      !Array.isArray(original.items_return)) return false;
  const rows = original.items_return.map(block => block?.returnArray)
    .filter(row => row?.exchange?.replacement_id === String(replacement._id));
  if (rows.length !== 1) return false;
  const [row] = rows;
  const link = row.exchange;
  if (link.completed !== true || row.review_required?.length || row.returnId !== source.return_id ||
      String(row.returnObjId) !== source.return_object_id || source.price !== replacement.sales_total ||
      source.credit !== row.itemsTotalAmount || source.price !== link.price ||
      source.direction !== link.direction || source.difference !== link.difference) return false;
  const policy = Money.snapshot(link);
  if (row.refund_allocation) {
    const { breakdown, tenders } = require('./exchange-split');
    const paid = replacement.multi_payment;
    const split = breakdown(policy, source.credit, source.price, row.refund_allocation, paid?.Cash ?? 0);
    if (!!original.wallet_amount !== !!split?.wallet || (split?.wallet && (!original.customer_id || String(original.customer_id) !== String(replacement.customer_id) ||
        original.wallet_amount < split.refund.Wallet || (replacement.wallet_amount ?? 0) !== split.payment.Wallet))) return false;
    if (!split || (row.manual_refund_method === 'Card') !== (split.refund.Card > 0) ||
        (replacement.manual_card_amount ?? 0) !== (split.payment.Card ?? 0) ||
        replacement.payment_mode !== Object.keys(tenders(split.payment)).join(', ') ||
        !paid || Object.keys(paid).length !== Object.keys(tenders(split.payment)).length ||
        Object.entries(paid).some(([key, value]) => !value || split.payment[key] !== value)) return false;
  } else if (row.manual_refund_method === 'Card' || replacement.manual_card_amount > 0) {
    if (row.manual_refund_method !== 'Card' || replacement.payment_mode !== 'Card' ||
        replacement.manual_card_amount !== source.price || replacement.multi_payment?.Card !== source.price)
      return false;
  }
  const minor = value => Money.toMinor(value, policy);
  const amounts = [source.credit, source.price, source.difference];
  if (!amounts.every(value => Number.isFinite(value) && value >= 0 &&
      Money.fromMinor(minor(value), policy) === value)) return false;
  const delta = minor(source.price) - minor(source.credit);
  return Math.abs(delta) === minor(source.difference) &&
    source.direction === (delta > 0 ? 'collect' : delta < 0 ? 'refund' : 'even');
}

async function related(sales, filter, current) {
  const refs = [];
  if (current.exchange_origin) refs.push(['original', current.exchange_origin.sale_id]);
  for (const block of current.items_return || []) {
    const link = block?.returnArray?.exchange;
    if (link) refs.push(['replacement', link.replacement_id]);
  }
  if (!refs.length) return;
  const ids = refs.map(([, id]) => id).filter(id => typeof id === 'string' && /^[a-f0-9]{24}$/.test(id));
  const projection = { sales_id: 1, sales_total: 1, exchange_origin: 1,
    payment_mode: 1, ...(current.customer_id ? { customer_id: 1 } :
      { hasBuyer: { $toBool: '$customer_id' } }), wallet_amount: 1, manual_card_amount: 1, multi_payment: 1 };
  for (const key of ['exchange', 'refund_allocation', 'manual_refund_method', 'returnObjId', 'returnId', 'itemsTotalAmount', 'review_required'])
    projection['items_return.returnArray.' + key] = 1;
  const records = ids.length ? await sales.find({ ...filter, _id: { $in: ids.map(id => new ObjectId(id)) } },
    { projection }).toArray() : [];
  const byId = new Map(records.map(row => [String(row._id), row]));
  const links = [];
  for (const [kind, id] of refs) {
    const other = byId.get(id);
    if (!other) continue;
    try {
      const [original, replacement] = kind === 'original' ? [other, current] : [current, other];
      if (verified(original, replacement)) links.push({ kind, id, number: other.sales_id });
    } catch {
      // Damaged historical amounts must not prevent printing the current bill.
    }
  }
  return { links, incomplete: links.length !== refs.length };
}

module.exports = { related, verified };
