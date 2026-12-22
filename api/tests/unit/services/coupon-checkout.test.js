'use strict';

const { beginCouponCheckout } = require('../../../src/services/coupon-checkout');

test('serializes equivalent codes across branches until the previous checkout settles', async () => {
  const events = [];
  const first = await beginCouponCheckout('shop', ' bake10 ');
  const second = beginCouponCheckout('shop', 'BAKE10').then((release) => {
    events.push('second');
    return release;
  });
  const third = beginCouponCheckout('shop', 'bake10').then((release) => {
    events.push('third');
    return release;
  });
  await Promise.resolve();
  expect(events).toEqual([]);
  first();
  const finishSecond = await second;
  expect(events).toEqual(['second']);
  first();
  await Promise.resolve();
  expect(events).toEqual(['second']);
  finishSecond();
  const finishThird = await third;
  expect(events).toEqual(['second', 'third']);
  finishThird();
});

test('other codes and other licenses stay independent', async () => {
  const release = await beginCouponCheckout('one', 'A');
  try {
    const other = await beginCouponCheckout('two', 'A');
    const another = await beginCouponCheckout('one', 'B');
    another();
    other();
  } finally {
    release();
  }
});
