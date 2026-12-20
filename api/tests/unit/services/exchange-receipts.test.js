'use strict';

const { ObjectId } = require('mongodb');
const { related } = require('../../../src/services/exchange-receipts');

const filter = { license: new ObjectId(), branch_id: new ObjectId(), is_deleted: { $ne: true },
  sale_process: { $in: ['Add', 'Edit', 'PartialReturn', 'FullReturn'] } };
function pair() {
  const a = new ObjectId(), b = new ObjectId(), refund = new ObjectId();
  const common = { price: 12.35, direction: 'collect', difference: 0.05, completed: true };
  const original = { _id: a, sales_id: 'A', items_return: [{ returnArray: {
    itemsTotalAmount: 12.3, returnObjId: refund, returnId: 'R',
    exchange: { ...common, currencyCode: 'INR', currencyDigits: 2, replacement_id: String(b) },
  } }] };
  const replacement = { _id: b, sales_id: 'B', sales_total: 12.35, exchange_origin: {
    ...common, credit: 12.3, sale_id: String(a), number: 'A', return_object_id: String(refund), return_id: 'R',
  } };
  return { original, replacement };
}

function fixture(...records) {
  return { find(query, { projection }) {
    const { _id, ...scope } = query;
    expect(scope).toEqual(filter);
    expect(projection.customer_id).toBeUndefined();
    expect(projection.items).toBeUndefined();
    return { toArray: async () => records.filter(row => _id.$in.some(id => id.equals(row._id))) };
  } };
}

test('no extra read for a receipt without an exchange', async () => {
  expect(await related({}, filter, { items_return: [{ returnArray: {} }] })).toBeUndefined();
});

test('show only the matching receipt number and ID in both directions', async () => {
  const { original, replacement } = pair();
  const sales = fixture(original, replacement);
  expect(await related(sales, filter, original)).toEqual({ incomplete: false,
    links: [{ kind: 'replacement', id: String(replacement._id), number: 'B' }] });
  expect(await related(sales, filter, replacement)).toEqual({ incomplete: false,
    links: [{ kind: 'original', id: String(original._id), number: 'A' }] });
});

test.each([
  { completed: false }, { credit: 10 }, { number: 'C' }, { price: 99 }, { return_id: 'other' },
  { return_object_id: null }, { sale_id: 'bad-id' }, { difference: 1 }, { direction: 'refund' },
])('withhold a changed counterpart %j', async change => {
  const { original, replacement } = pair();
  Object.assign(replacement.exchange_origin, change);
  for (const row of [original, replacement])
    expect(await related(fixture(original, replacement), filter, row)).toEqual({ incomplete: true, links: [] });
});

test('a manual refund cannot link to a cash payment or an unverified terminal amount', async () => {
  const { original, replacement } = pair();
  const sales = fixture(original, replacement);
  original.items_return[0].returnArray.manual_refund_method = 'Card';
  expect((await related(sales, filter, original)).incomplete).toBe(true);
  Object.assign(replacement, { manual_card_amount: 12.35, payment_mode: 'Card', multi_payment: { Card: 12.35 } });
  expect((await related(sales, filter, original)).incomplete).toBe(false);
  replacement.multi_payment.Card = 12;
  expect((await related(sales, filter, replacement)).incomplete).toBe(true);
});

test('missing, duplicate and incomplete return links cannot establish a pair', async () => {
  const { original, replacement } = pair();
  const missing = { incomplete: true, links: [] };
  expect(await related(fixture(), filter, original)).toEqual(missing);
  const sales = fixture(original, replacement);
  const [block] = original.items_return;
  block.returnArray.exchange.completed = false;
  expect(await related(sales, filter, replacement)).toEqual(missing);
  block.returnArray.exchange.completed = true;
  original.items_return.push(block);
  expect(await related(sales, filter, original)).toEqual(missing);
});

test('split links require exact saved allocations and terminal amounts', async () => {
  const { original, replacement } = pair();
  const row = original.items_return[0].returnArray;
  row.refund_allocation = { Cash: 2.3, Card: 10 };
  row.manual_refund_method = 'Card';
  Object.assign(replacement, { payment_mode: 'Cash, Card', multi_payment: { Cash: 8, Card: 4.35 }, manual_card_amount: 4.35 });
  const check = async () => (await related(fixture(replacement), filter, original)).incomplete;
  expect(await check()).toBe(false);
  replacement.multi_payment.Cash = 8.01;
  expect(await check()).toBe(true);
  replacement.multi_payment.Cash = 8;
  delete row.manual_refund_method;
  expect(await check()).toBe(true);
  row.refund_allocation = { Cash: 12.3, Card: 0 };
  expect(await check()).toBe(false);
});

test('a wallet link also requires matching customer and both original and replacement wallet amounts', () => {
  const { verified } = require('../../../src/services/exchange-receipts');
  const { original, replacement } = pair();
  original.customer_id = new ObjectId();
  original.wallet_amount = 10;
  original.items_return[0].returnArray.refund_allocation = { Cash: 2.3, Wallet: 10 };
  Object.assign(replacement, { customer_id: String(original.customer_id), payment_mode: 'Wallet',
    multi_payment: { Wallet: 12.35 }, wallet_amount: 12.35 });
  expect(verified(original, replacement)).toBe(true);
  expect(verified(original, { ...replacement, customer_id: new ObjectId() })).toBe(false);
  expect(verified(original, { ...replacement, wallet_amount: 12.34 })).toBe(false);
  expect(verified({ ...original, wallet_amount: 9 }, replacement)).toBe(false);
});
