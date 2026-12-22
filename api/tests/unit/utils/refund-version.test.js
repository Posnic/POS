'use strict';

const { projection, version, writeFilter } = require('../../../src/utils/refund-version');

const sale = {
  license: 'shop',
  branch_id: 'outlet',
  date: new Date(400),
  sales_id: 'A-100',
  payment_status: 'Paid',
  sale_process: 'PartialReturn',
  payment_mode: 'Mixed',
  multi_payment: { Cash: 40, Card: 10 },
  cashregister_id: 'till-1',
  customer_id: null,
  items: [{ item_id: 'tea', item_quantity: 3, item_price: 20 }],
  sales_total: 50,
  extra_discount: 0,
  coupon_discount_value: 10,
  items_return: [{ returnArray: { returnId: 'prior' } }],
  items_return_total: 20,
};

test('treats absent and null currency fields alike until currency is explicitly stored', () => {
  const legacy = version(sale);
  expect(version({ ...sale, currencyDigits: null, currencyCode: null })).toEqual(legacy);
  expect(version({ ...sale, currencyDigits: 0 })).not.toEqual(legacy);
  expect(version({ ...sale, currencyCode: 'INR' })).not.toEqual(legacy);
  expect(version({ ...sale, return_refund_lock: { token: 'pending' } })).toEqual(legacy);
});
test.each(Object.keys(projection))(
  'keeps %s in the write predicate and the reviewed version',
  (field) => {
    const original = { ...sale, [field]: sale[field] ?? 0 };
    const changed = { ...original, [field]: 1 };
    expect(version(original)).not.toEqual(version(changed));
    expect(writeFilter(original)[field]).toEqual({ $eq: original[field] });
    delete original[field];
    expect(writeFilter(original)[field]).toEqual({ $exists: false });
  }
);
test('protects the issuing outlet, register, sale and prior returns independently of the lock', () => {
  const filter = writeFilter({ ...sale, return_refund_lock: { token: 'claimed' } });
  for (const key of [
    'license',
    'branch_id',
    'date',
    'cashregister_id',
    'sales_id',
    'sale_process',
    'payment_mode',
    'items_return',
    'items_return_total',
    'customer_id',
  ]) {
    expect(filter[key]).toEqual({ $eq: sale[key] });
  }
  expect(filter.return_refund_lock).toBeUndefined();
});
