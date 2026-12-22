'use strict';
const { ObjectId } = require('mongodb');
const { review } = require('../../../src/services/modern-return');

function fixture(patch = {}) {
  const scope = {
    licenseId: new ObjectId(),
    branchId: new ObjectId(),
    register: { id: String(new ObjectId()) },
    branchSettings: { currency: 'INR' },
  };
  const sale = {
    _id: new ObjectId(),
    sales_id: 'TEST-1',
    sale_process: 'Add',
    payment_status: 'Paid',
    items: [
      {
        item_id: String(new ObjectId()),
        item_name: 'Croissant',
        item_quantity: 2,
        item_price: 40,
        total_amount: 80,
      },
    ],
    sales_total: 72,
    extra_discount_type: 'percent',
    extra_discount: 10,
    sale_extra_discount: 8,
    multi_payment: { Cash: 72 },
    items_return: [],
    ...patch,
  };
  const findOne = jest.fn(async () => sale);
  const limit = jest.fn(() => ({ toArray: async () => [sale] }));
  const find = jest.fn(() => ({ limit }));
  const db = {
    collection: (name) => {
      expect(name).toBe('sales');
      return { findOne, find };
    },
  };
  const id = String(sale._id);
  const call = (input = {}, record = false) => review(db, scope, { id, ...input }, record);
  return { scope, sale, call, findOne, find, limit };
}

test.each([
  [0, 'JPY', 37, 'collect', 1],
  [2, 'INR', 35.99, 'refund', 0.01],
  [3, 'KWD', 36.001, 'collect', 0.001],
  [3, 'KWD', 36, 'even', 0],
])('exchange review uses the approved return and %i-digit currency', async (digits, code, price, direction, difference) => {
  const { sale, scope, call, findOne } = fixture({ money: { currencyCode: code, currencyDigits: digits } });
  scope.branchSettings = sale.money;
  scope.userId = new ObjectId();
  const { body } = await call();
  const selection = { id: body.id, revision: body.revision, lines: [{ key: body.lines[0].key, quantity: 1 }] };
  const review = (value, input = selection) => require('../../../src/services/exchange-review').review(
    { collection: () => ({ findOne }) }, scope, input,
    { header: { salesTotalForDoc: value }, items: [{ item_id: 'replacement' }] }
  );
  const result = await review(price);
  expect(result.body).toMatchObject({ price, direction, difference, credit: 36, currencyCode: code });
  expect(result.body.confirm).toBeUndefined();
  expect((await review(price + 1)).body.revision).not.toEqual(result.body.revision);
  expect((await review(price + 10 ** -(digits + 1))).status).toBe(409);
  expect((await review(price, { ...selection, revision: 'old' })).status).toBe(409);
  scope.registerUnavailable = true;
  expect((await review(price)).status).toBe(409);
});

test('exchange cannot convert a manual terminal refund to cash', async () => {
  const { scope, call, findOne } = fixture({
    payment_mode: 'Card', manual_card_amount: 72, multi_payment: { Card: 72 },
  });
  scope.userId = new ObjectId();
  scope.manualMethods = ['Card'];
  const { body } = await call();
  expect(body.manualCard).toBe(true);
  const result = await require('../../../src/services/exchange-review').review(
    { collection: () => ({ findOne }) }, scope,
    { id: body.id, revision: body.revision, lines: [{ key: body.lines[0].key, quantity: 1 }] },
    { header: { salesTotalForDoc: 40 } }
  );
  expect(result.status).toBe(409);
});

test('manual card exchange requires its original method and both completed terminal actions', async () => {
  const { scope, call, findOne } = fixture({
    payment_mode: 'Card', manual_card_amount: 72, multi_payment: { Card: 72 },
  });
  scope.userId = new ObjectId();
  scope.deviceId = 'test-terminal';
  scope.manualMethods = ['Card'];
  const db = { collection: () => ({ findOne }) };
  const { body } = await call();
  const exchangeReturn = { id: body.id, revision: body.revision, method: 'Card',
    lines: [{ key: body.lines[0].key, quantity: 1 }] };
  const preview = input => require('../../../src/services/exchange-review').review(
    db, scope, input, { header: { salesTotalForDoc: 40 } }
  );
  expect((await preview({ ...exchangeReturn, method: 'Cash' })).status).toBe(409);
  const reviewed = await preview(exchangeReturn);
  expect(reviewed.body).toMatchObject({ manualCard: true, price: 40, credit: 36, difference: 4 });
  const authorize = jest.fn(() => false);
  const commands = { findOne: jest.fn(async () => null), insertOne: jest.fn() };
  const store = { collection: name => name === 'sales' ? { findOne } : commands };
  const attempt = async flags => {
    const gate = await require('../../../src/services/exchange-settlement').open(store, scope, {
      exchangeReturn, exchangeCredit: 36, exchangeRevision: reviewed.body.revision, idempotencyKey: 'test-manual-exchange-001', ...flags,
    });
    return gate.settle({ reviewed, authorize });
  };
  for (const flags of [{}, { exchangeCredit: 90, cardRefundConfirmed: true, cardPaymentConfirmed: true },
    { cardRefundConfirmed: true }, { cardPaymentConfirmed: true },
    { cardRefundConfirmed: true, cardPaymentConfirmed: 'true' }]) {
    expect((await attempt(flags)).status).toBe(422);
  }
  expect(authorize).not.toHaveBeenCalled();
  expect((await attempt({ cardPaymentConfirmed: true, cardRefundConfirmed: true })).status).toBe(403);
  expect(authorize).toHaveBeenCalledTimes(1);
  expect(commands.insertOne).not.toHaveBeenCalled();
  scope.manualMethods = [];
  expect((await preview(exchangeReturn)).status).toBe(409);
});

test('an exact scoped receipt number can start review only when unique', async () => {
  const { call, scope, sale, find, limit } = fixture();
  const input = { id: undefined, number: ' TEST-1 ' };
  expect((await call(input)).body.id).toBe(String(sale._id));
  expect(find).toHaveBeenCalledWith(expect.objectContaining({
    branch_id: scope.branchId, license: scope.licenseId, sales_id: 'TEST-1', is_deleted: { $ne: true },
  }));
  expect(limit).toHaveBeenCalledWith(2);
  expect((await call(input, true)).status).toBe(404);
  expect((await call({ ...input, lines: [] })).status).toBe(404);
  expect(find).toHaveBeenCalledTimes(1);
  limit.mockReturnValueOnce({ toArray: async () => [sale, sale] });
  expect((await call(input)).status).toBe(404);
});

test.each([
  { exchange_origin: { sale_id: 'first' } },
  { items_return: [{ returnArray: { exchange: { replacement_id: 'second' } } }] },
])('an incomplete exchange blocks a further return on either side', async patch => {
  const { call } = fixture(patch);
  expect((await call()).body.unavailable).toBe(true);
  expect((await call({}, true)).status).toBe(409);
});

test('a register receipt needs a current drawer before a refund', async () => {
  const { call, scope } = fixture({ cashregister_id: String(new ObjectId()) });
  delete scope.register;
  expect((await call()).body.unavailable).toBe(true);
  expect((await call({}, true)).status).toBe(409);
});

test('a scoped cash quote needs a separate unchanged confirmation and carries only authoritative lines', async () => {
  const { call, scope, sale, findOne } = fixture({ customer_phone: 'private', cost: 123 });
  const { body } = await call();
  expect(findOne).toHaveBeenCalledWith(
    expect.objectContaining({
      _id: sale._id,
      license: scope.licenseId,
      branch_id: scope.branchId,
      is_deleted: { $ne: true },
    })
  );
  expect(JSON.stringify(body)).not.toContain('private');
  const selected = { revision: body.revision, lines: [{ key: body.lines[0].key, quantity: 1 }] };
  expect((await call(selected, true)).status).toBe(409);
  const quote = await call(selected);
  expect(quote.body.amount).toBe(36);
  expect(quote.command).toBeUndefined();
  const confirmation = {
    ...selected,
    confirm: quote.body.confirm,
    refund_preview: 900,
    return_register_id: 'other',
  };
  const { command } = await call(confirmation, true);
  expect(command.refund_preview).toBe(36);
  expect(command.return_register_id).toBe(scope.register.id);
  expect(command.items_return[0].item_quantity).toBe(1);
  expect(
    (await call({ ...confirmation, lines: [{ key: body.lines[0].key, quantity: 2 }] }, true)).status
  ).toBe(409);
  sale.items[0].item_price = 41;
  expect((await call(confirmation, true)).status).toBe(409);
});

test.each([
  { multi_payment: { Cash: 50, Card: 22 } },
  { multi_payment: { Card: 72 } },
  { wallet_amount: 12 },
  { payment_status: 'Unpaid' },
  { payment_pending: 2 },
  { loyalty_redeem_points: 1 },
  { sale_process: 'FullReturn' },
  { payment_correction_pending: true },
  {
    items_return: [
      { returnArray: { returnId: 'R', itemsTotalAmount: 36, review_required: ['stock'] } },
    ],
  },
])('non-cash or unresolved bill stays read-only %j', async (patch) => {
  const { call } = fixture(patch);
  expect((await call()).body.unavailable).toBe(true);
  expect((await call({}, true)).status).toBe(409);
});

test('invalid quantities and duplicate lines cannot be confirmed', async () => {
  const { call } = fixture();
  const { body } = await call();
  const key = body.lines[0].key;
  for (const quantity of [0, 3, 0.0001, -1, '1']) {
    expect((await call({ revision: body.revision, lines: [{ key, quantity }] })).status).toBe(409);
  }
  expect(
    (
      await call({
        revision: body.revision,
        lines: [
          { key, quantity: 1 },
          { key, quantity: 1 },
        ],
      })
    ).status
  ).toBe(409);
});

test('the original drawer only pays its portion after a return on another till', async () => {
  const { applyTenderReturn } = require('../../../src/services/business-return-register');
  const { scope, sale } = fixture({
    items_return_total: 36,
    items_return: [{ returnArray: { cashregister_id: String(new ObjectId()), itemsTotalAmount: 36 } }],
  });
  sale.cashregister_id = scope.register.id;
  const row = {
    sales_id: sale._id,
    multi_payment: { Cash: 72 },
    register_amount: 72,
    registerItems_return_total: 0,
  };
  const updateOne = jest.fn(async () => ({ matchedCount: 1 }));
  const db = { collection: () => ({ findOne: async () => ({ register_sales: [row] }), updateOne }) };
  const input = {
    sale, sessionId: scope.register.id, actorId: new ObjectId(), deviceId: 'A',
    process: 'FullReturn', refunded: 72, digits: 2,
  };
  expect(await applyTenderReturn(db, input)).toBe(true);
  const [filter, update] = updateOne.mock.calls[0];
  expect(filter.register_status).toBe('Opened');
  expect(update.$set['register_sales.$.register_amount']).toBe(36);
  expect(update.$set['register_sales.$.multi_payment']).toEqual({ Cash: 36 });
  expect(update.$set['register_sales.$.registerItems_return_total']).toBe(36);
  row.multi_payment.Cash = 35;
  expect(await applyTenderReturn(db, input)).toBe(false);
  expect(updateOne).toHaveBeenCalledTimes(1);
});

test('a split payment summary omits references and cannot be submitted as cash', async () => {
  const { call } = fixture({
    multi_payment: { Cash: 12, 'Credit Card': 30, 'Private method': 30 },
    payment_description: 'private reference',
  });
  const { body } = await call();
  expect(body.payment).toEqual({
    total: 72,
    due: 0,
    methods: [{ method: 'Cash', amount: 12 }, { method: 'Card', amount: 30 }, { method: 'Other', amount: 30 }],
  });
  expect(JSON.stringify(body)).not.toMatch(/private/i);
  expect(body.lines).toBeUndefined();
  expect((await call({}, true)).status).toBe(409);
});

test('show the debt only when recorded amounts reconcile', async () => {
  const { call, sale } = fixture({
    payment_status: 'Partialy Paid', partial_balance: 12, payment_pending: 60, multi_payment: { Cash: 12 },
  });
  expect((await call()).body.payment.due).toBe(60);
  sale.multi_payment.Cash = 13;
  expect((await call()).body.payment).toBeUndefined();
  sale.payment_status = 'Unpaid';
  sale.multi_payment = {};
  sale.partial_balance = 0;
  sale.payment_pending = 72;
  expect((await call()).body.payment).toEqual({ total: 72, due: 72, methods: [] });
});

test.each([
  { currencyCode: 'USD', currencyDigits: 2 },
  { currencyCode: 'INR', currencyDigits: 3 },
])('a different historical currency or precision cannot be quoted in the current currency', async money => {
  const { call } = fixture({ money });
  expect((await call()).status).toBe(409);
  expect((await call({}, true)).status).toBe(409);
});

test('return review and submission reject mismatched line currency even without a header code', async () => {
  const { sale, call } = fixture();
  const { body } = await call();
  const request = { revision: body.revision, lines: [{ key: body.lines[0].key, quantity: 1 }] };
  const { confirm } = (await call(request)).body;
  sale.items[0].pricing = { version: 1, currency: { currencyCode: 'USD', currencyDigits: 2 } };
  expect((await call()).status).toBe(409);
  expect((await call({ ...request, confirm }, true)).status).toBe(409);
  sale.items[0].pricing.currency = { currencyCode: 'INR', currencyDigits: 3 };
  expect((await call()).status).toBe(409);
  sale.items[0].pricing.currency.currencyDigits = 2;
  expect((await call()).status).toBe(200);
  sale.items.push({ ...sale.items[0], pricing: { version: 1, currency: { currencyCode: 'USD' } } });
  expect((await call()).status).toBe(409);
});

test('manual card recording requires trusted origin, active method and explicit confirmation', async () => {
  const { scope, call, sale } = fixture({ payment_mode: 'Card', multi_payment: { Card: 72 } });
  scope.manualMethods = ['Card'];
  expect((await call()).body.unavailable).toBe(true);
  sale.manual_card_amount = 72;
  const { body } = await call();
  expect(body.manualCard).toBe(true);
  const selection = { revision: body.revision, lines: [{ key: body.lines[0].key, quantity: 1 }] };
  const { body: quote } = await call(selection);
  expect(quote.amount).toBe(36);
  const request = { ...selection, confirm: quote.confirm };
  expect((await call(request, true)).status).toBe(409);
  expect((await call({ ...request, cardRefundConfirmed: 'true' }, true)).status).toBe(409);
  request.cardRefundConfirmed = true;
  const { command } = await call(request, true);
  expect(command.manual_refund_method).toBe('Card');
  expect(command.refund_preview).toBe(36);
  scope.manualMethods = [];
  expect((await call(request, true)).status).toBe(409);
  scope.manualMethods = ['Card'];
  sale.payment_corrections = [{}];
  expect((await call(request, true)).status).toBe(409);
});

test('split refunds bind the chosen allocation to limits, quote and card consent', async () => {
  const { scope, call, sale } = fixture({
    payment_mode: 'Cash, Card', multi_payment: { Cash: 12, Card: 60 }, manual_card_amount: 60,
  });
  scope.manualMethods = ['Card'];
  const { body } = await call();
  const lines = [{ key: body.lines[0].key, quantity: 1 }];
  const input = { revision: body.revision, lines };
  expect((await call(input)).body.limits).toEqual({ min: 0, max: 12 });
  for (const cash of [-1, 13, '2', 1.001]) expect((await call({ ...input, cash })).status).toBe(409);
  const { body: quote } = await call({ ...input, cash: 4.25 });
  expect(quote.allocation).toEqual({ Cash: 4.25, Card: 31.75 });
  const record = { ...input, confirm: quote.confirm, cash: 4.25 };
  expect((await call(record, true)).status).toBe(409);
  record.cardRefundConfirmed = true;
  expect((await call({ ...record, cash: 5 }, true)).status).toBe(409);
  expect((await call(record, true)).command.refund_allocation).toEqual(quote.allocation);
  sale.items_return = [{ returnArray: { itemsTotalAmount: 36, refund_allocation: quote.allocation } }];
  sale.items_return_total = 36;
  expect((await call(record, true)).status).toBe(409);
  const next = (await call()).body;
  expect((await call({ revision: next.revision, lines })).body.allocation).toEqual({ Cash: 7.75, Card: 28.25 });
  sale.items_return[0].returnArray.refund_allocation.Card = 32;
  expect((await call()).body.unavailable).toBe(true);
});

test.each([0, 36])('a split can return just one tender, cash %s', async cash => {
  const { scope, call } = fixture({
    payment_mode: 'Card, Cash', multi_payment: { Card: 36, Cash: 36 }, manual_card_amount: 36,
  });
  scope.manualMethods = ['Card'];
  const { body } = await call();
  const input = { revision: body.revision, lines: [{ key: body.lines[0].key, quantity: 1 }], cash };
  const { body: quote } = await call(input);
  expect(quote.manualCard).toBe(cash === 0);
  const record = { ...input, confirm: quote.confirm, cardRefundConfirmed: cash === 0 };
  const { command } = await call(record, true);
  expect(command.refund_allocation).toEqual({ Cash: cash, Card: 36 - cash });
  expect(command.manual_refund_method).toBe(cash === 0 ? 'Card' : undefined);
});

test('split allocation follows the receipt currency and accounts for refunds at another till', () => {
  const { remaining, allocate } = require('../../../src/services/return-allocation');
  const sale = {
    money: { currencyDigits: 3 }, payment_mode: 'Cash, Card', sales_total: 10,
    multi_payment: { Cash: 6.875, Card: 3.125 }, manual_card_amount: 3.125, items_return_total: 4,
    items_return: [{ returnArray: {
      cashregister_id: 'other', itemsTotalAmount: 4, refund_allocation: { Cash: 2.001, Card: 1.999 },
    } }],
  };
  expect(remaining(sale, 'first').cash).toBe(6875);
  expect(allocate(remaining(sale), 6, 4.874)).toEqual({ Cash: 4.874, Card: 1.126 });
  expect(allocate(remaining(sale), 6, 4.875)).toBeNull();
  sale.money.currencyDigits = 0;
  expect(remaining(sale)).toBeNull();
});

test.each([0, 12.75, 40])('split exchange validates each terminal action for %s replacement cash', async cash => {
  const { scope, call, findOne } = fixture({
    payment_mode: 'Cash, Card', manual_card_amount: 42, multi_payment: { Cash: 30, Card: 42 },
  });
  scope.userId = new ObjectId();
  scope.deviceId = 'test-terminal';
  scope.manualMethods = ['Card'];
  const db = { collection: () => ({ findOne }) };
  const { body } = await call();
  const exchangeReturn = { id: body.id, revision: body.revision, method: 'Cash, Card', cash: 18.25, replacementCash: cash,
    lines: [{ key: body.lines[0].key, quantity: 1 }] };
  const preview = input => require('../../../src/services/exchange-review').review(
    db, scope, input, { header: { salesTotalForDoc: 40 } }
  );
  expect((await preview({ ...exchangeReturn, method: 'Cash' })).status).toBe(409);
  const step = await preview({ ...exchangeReturn, replacementCash: undefined });
  expect(step.body).toEqual({ id: body.id, credit: 36, price: 40, needsPayment: true });
  expect(step.returnConfirmation).toBeUndefined();
  for (const replacementCash of [-1, 40.01, 1.234, '10', null])
    expect((await preview({ ...exchangeReturn, replacementCash })).status).toBe(409);
  expect((await preview({ ...exchangeReturn, cash: 31 })).status).toBe(409);
  const reviewed = await preview(exchangeReturn);
  expect(reviewed.body).toMatchObject({ manualCard: true, price: 40, credit: 36, difference: 4 });
  const authorize = jest.fn(() => false);
  const commands = { findOne: jest.fn(async () => null), insertOne: jest.fn() };
  const store = { collection: name => name === 'sales' ? { findOne } : commands };
  const attempt = async flags => {
    const gate = await require('../../../src/services/exchange-settlement').open(store, scope, {
      exchangeReturn, exchangeCredit: 36, exchangeRevision: reviewed.body.revision, idempotencyKey: 'test-manual-exchange-001', ...flags,
    });
    return gate.settle({ reviewed, authorize });
  };
  const { split } = reviewed.body;
  expect(split.refund).toEqual({ Cash: 18.25, Card: 17.75 });
  expect(split.payment).toEqual({ Cash: cash, Card: 40 - cash });
  expect(split.cash.difference).toBe(Math.abs(cash - 18.25));
  expect(split.card.difference).toBe(Math.abs(22.25 - cash));
  expect((await preview({ ...exchangeReturn, replacementCash: cash === 40 ? 0 : 40 })).body.revision)
    .not.toBe(reviewed.body.revision);
  const valid = { exchangeSplit: split, cardRefundConfirmed: true, ...(cash < 40 ? { cardPaymentConfirmed: true } : {}) };
  for (const flags of [{ exchangeSplit: undefined }, { cardRefundConfirmed: undefined },
    { cardPaymentConfirmed: cash < 40 ? undefined : true }, { exchangeSplit: { ...split, payment: split.refund } }])
    expect((await attempt({ ...valid, ...flags })).status).toBe(422);
  expect(authorize).not.toHaveBeenCalled();
  expect((await attempt(valid)).status).toBe(403);
  expect(authorize).toHaveBeenCalledTimes(1);
  expect(commands.insertOne).not.toHaveBeenCalled();
  scope.manualMethods = [];
  expect((await preview(exchangeReturn)).status).toBe(409);
});

test('wallet exchanges require issuer access, same customer, live funds and an explicit debit choice', async () => {
  const customer = new ObjectId();
  const { scope, call, findOne } = fixture({
    customer_id: customer, payment_mode: 'Cash, Wallet', wallet_amount: 42,
    multi_payment: { Cash: 30, Wallet: 42 },
  });
  scope.userId = new ObjectId();
  scope.deviceId = 'test-wallet';
  const db = { collection: name => name === 'sales' ? { findOne } : {
    findOne: async () => name === 'customers' ? { _id: customer, name: 'Wallet customer' } : null,
  } };
  const issuer = jest.spyOn(require('../../../src/services/wallet-return'), 'inspect');
  let amount = 1200;
  issuer.mockImplementation(async () => ({ identity: { customer_id: customer }, amount, version: String(amount) }));
  try {
    const unavailable = (await call()).body;
    expect(unavailable.walletRestricted).toBe(true);
    expect(unavailable.walletBuyer).toBeUndefined();
    expect(issuer).not.toHaveBeenCalled();
    scope.walletAccess = scope.customerAccess = true;
    const { body } = await review(db, scope, { id: unavailable.id }, false);
    const input = { id: body.id, revision: body.revision, method: 'Wallet', cash: 8, useWallet: true,
      lines: [{ key: body.lines[0].key, quantity: 1 }] };
    const preview = (patch, buyer = String(customer)) => require('../../../src/services/exchange-review').review(
      db, scope, { ...input, ...patch }, { customer_id: buyer, header: { salesTotalForDoc: 45 } }
    );
    for (const buyer of ['', String(new ObjectId())]) expect((await preview({}, buyer)).status).toBe(409);
    for (const patch of [{ method: 'Cash, Card' }, { useWallet: undefined }, { useWallet: 'true' }, { replacementCash: 4 }])
      expect((await preview(patch)).status).toBe(409);
    const reviewed = await preview();
    expect(reviewed.body).toMatchObject({ walletAvailable: 40, split: {
      payment: { Cash: 5, Wallet: 40 }, refund: { Cash: 8, Wallet: 28 },
      wallet: { direction: 'collect', difference: 12 }, cash: { direction: 'refund', difference: 3 },
    } });
    expect((await preview({ useWallet: false })).body.split.payment).toEqual({ Cash: 45, Wallet: 0 });
    amount += 100;
    const changed = await preview();
    expect(changed.body.revision).not.toBe(reviewed.body.revision);
    expect(changed.body.split.payment).toEqual({ Cash: 4, Wallet: 41 });
    const gate = await require('../../../src/services/exchange-settlement').open({
      collection: () => ({ findOne: async () => null }),
    }, scope, { exchangeReturn: input, exchangeRevision: reviewed.body.revision, exchangeCredit: reviewed.body.credit,
      exchangeSplit: reviewed.body.split, idempotencyKey: 'changed-wallet-amount' });
    const authorize = jest.fn();
    expect((await gate.settle({ reviewed: changed, authorize })).status).toBe(409);
    expect(authorize).not.toHaveBeenCalled();
    scope.walletAccess = false;
    expect((await preview()).status).toBe(409);
  } finally {
    issuer.mockRestore();
  }
});

test.each(['Cash', 'Card'])('%s replacement must retain its scoped customer and recheck linked rewards', async method => {
  const id = new ObjectId();
  const buyer = { _id: id, name: 'Original customer', phone: 'private-phone', address: 'private-address' };
  const { scope, sale, findOne } = fixture({
    customer_id: id, payment_mode: method, multi_payment: { [method]: 72 },
    ...(method === 'Card' ? { manual_card_amount: 72 } : {}),
  });
  scope.userId = new ObjectId();
  scope.manualMethods = ['Card'];
  const customer = jest.fn(async filter => {
    expect(filter).toEqual({ _id: id, license: scope.licenseId, branch_id: scope.branchId, is_deleted: { $ne: true } });
    return buyer;
  });
  const records = {};
  const db = { collection: name => name === 'sales' ? { findOne } :
    { findOne: name === 'customers' ? customer : async () => records[name] } };
  const lookup = () => review(db, scope, { id: String(sale._id) }, false);
  const denied = (await lookup()).body;
  expect(denied.canExchange).toBeUndefined();
  expect(denied.exchangeIssue).toBeUndefined();
  expect(customer).not.toHaveBeenCalled();
  const input = { id: denied.id, revision: denied.revision, method, lines: [{ key: denied.lines[0].key, quantity: 1 }] };
  const preview = customer_id => require('../../../src/services/exchange-review').review(
    db, scope, input, { customer_id, header: { salesTotalForDoc: 45 } }
  );
  expect((await preview(String(id))).status).toBe(409);
  scope.customerAccess = true;
  const visible = (await lookup()).body;
  expect(visible.canExchange).toBe(true);
  expect(visible.exchangeBuyer).toBeUndefined();
  expect((await review(db, scope, input, false)).body.exchangeBuyer).toBeUndefined();
  for (const other of ['', String(new ObjectId())]) expect((await preview(other)).status).toBe(409);
  const priced = await preview(String(id));
  expect(priced.body.exchangeBuyer).toEqual({ id: String(id), name: buyer.name });
  expect(JSON.stringify(priced.body)).not.toContain('private-');
  expect(priced.customerSnapshot.customer_phone).toBe(buyer.phone);
  const record = () => review(db, scope, { ...input, forExchange: true, confirm: priced.returnConfirmation,
    ...(method === 'Card' ? { cardRefundConfirmed: true } : {}) }, true);
  expect((await record()).command).toBeDefined();
  buyer.phone = 'updated-phone';
  expect((await record()).status).toBe(409);
  expect((await preview(String(id))).body.revision).not.toBe(priced.body.revision);
  for (const name of ['loyalty_ledger', 'cashback_issues', 'loyalty_config', 'cashback_settings']) {
    records[name] = { enabled: true };
    expect((await lookup()).body.exchangeIssue).toBe('rewards');
    expect((await preview(String(id))).status).toBe(409);
    delete records[name];
  }
  customer.mockResolvedValue(null);
  expect((await lookup()).body.exchangeIssue).toBe('account');
  expect((await preview(String(id))).status).toBe(409);
});
