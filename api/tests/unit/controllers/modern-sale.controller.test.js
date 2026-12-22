'use strict';

jest.mock('../../../src/utils/runtime-info', () => ({ modernSaleReview: () => true }));
jest.mock('../../../src/utils/currency', () => ({ policy: () => ({ currencyCode: 'EUR', currencyDigits: 2 }) }));
jest.mock('../../../src/controllers/sales.controller', () => ({
  checkPermission: jest.fn(() => true),
  ensureContext: jest.fn(),
  manualDiscountPolicy: jest.fn(),
  buildSaleContext: jest.fn(),
}));
jest.mock('../../../src/models/base.model', () => class BaseModel { static getDb = jest.fn(); });
jest.mock('../../../src/services/payment-methods', () => ({ read: async () => ['Cash'] }));
jest.mock('../../../src/services/sale.service', () => ({ previewSale: jest.fn() }));

const { ObjectId } = require('mongodb');
jest.mock('../../../src/repositories/sale.repository', () => ({ getLegacyDetails: jest.fn() }));
const { open, total, prepareCustomer, receipt, findReceipt } = require('../../../src/controllers/modern-sale.controller');
const sales = require('../../../src/controllers/sales.controller');
const service = require('../../../src/services/sale.service');
const base = require('../../../src/models/base.model');
const branch = new ObjectId();
const license = new ObjectId();
const product = new ObjectId();
const prior = process.env.POSNIC_MODERN_REVIEW_BRANCH;
const box = { item_id: String(product), item_quantity: 2, line_id: 'a', item_unit: 'Box' };
const single = { ...box, item_quantity: 1, line_id: 'b', item_unit: 'each' };
const find = jest.fn(() => ({
  toArray: async () => [
    { _id: product, unit: 'each', selling_units: [{ unit: 'Box', factor: 6, whole_units: true }] },
  ],
}));

beforeEach(() => {
  jest.clearAllMocks();
  sales.checkPermission.mockReset().mockReturnValue(true);
  process.env.POSNIC_MODERN_REVIEW_BRANCH = String(branch);
  sales.buildSaleContext.mockResolvedValue({
    branchId: branch,
    licenseId: license,
    branchSettings: { _id: branch, license, cash_register_enable: false },
  });
  base.getDb.mockResolvedValue({ collection: () => ({ find }) });
});
afterAll(() => {
  if (prior === undefined) delete process.env.POSNIC_MODERN_REVIEW_BRANCH;
  else process.env.POSNIC_MODERN_REVIEW_BRANCH = prior;
});

async function preview(items, extra = {}) {
  const res = { set() {}, status: jest.fn().mockReturnThis(), json: jest.fn() };
  const body = { items, customer_id: '', extra_discount: 0, extra_discount_type: 'price', ...extra };
  await total({ body }, res, (err) => {
    throw err;
  });
  return res;
}

test('a checkout writer without sales read cannot price an exchange or discover a receipt', async () => {
  sales.buildSaleContext.mockResolvedValue({
    userId: new ObjectId(), branchId: branch, licenseId: license,
    branchSettings: { _id: branch, license, cash_register_enable: false },
  });
  sales.checkPermission.mockImplementation((module, action) => action === 'write');
  const res = await preview([], { exchangeReturn: { id: String(new ObjectId()) } });
  expect(res.status).toHaveBeenCalledWith(403);
  expect(service.previewSale).not.toHaveBeenCalled();
});

test('one scoped catalog query covers two units and only approved fields reach pricing', async () => {
  service.previewSale.mockResolvedValue({
    status: true,
    data: { header: {}, items: [{ quantity: 2 }, { quantity: 1 }] },
  });
  const res = await preview([{ ...box, item_price: 1, unit_conversion: { factor: 1 } }, single]);
  expect(find).toHaveBeenCalledTimes(1);
  expect(find.mock.calls[0][0]).toMatchObject({
    _id: { $in: [product] },
    license,
    'branch_access.branch_id': branch,
  });
  expect(service.previewSale.mock.calls[0][0].items).toEqual([box, single]);
  expect(res.json.mock.calls[0][0].items).toMatchObject([
    { unit: 'Box', baseQuantity: 12 },
    { unit: 'each', baseQuantity: 1 },
  ]);
});

test.each([
  ['removed unit', [{ ...box, item_unit: 'Tray' }]],
  ['missing choice', [{ ...box, item_unit: undefined }]],
  ['fraction of a full box', [{ ...box, item_quantity: 0.5 }]],
  ['duplicate line', [box, { ...single, line_id: box.line_id }]],
  ['duplicate unit', [box, { ...box, line_id: 'b' }]],
])('rejects %s before pricing', async (_, items) => {
  const res = await preview(items);
  expect(res.status).toHaveBeenCalledWith(422);
  expect(service.previewSale).not.toHaveBeenCalled();
});

test('only weighed products accept thousandths and still require a valid selling unit', async () => {
  const measured = { ...single, item_unit: 'kg', item_quantity: 0.305 };
  const weighable = () => ({
    toArray: async () => [{ _id: product, unit: 'kg', item_weight_machine_based: true }],
  });
  find.mockImplementationOnce(weighable).mockImplementationOnce(weighable);
  service.previewSale.mockResolvedValue({
    status: true,
    data: { header: {}, items: [{ quantity: 0.305, total: 122 }] },
  });
  const res = await preview([measured]);
  expect(res.json.mock.calls[0][0].items[0]).toMatchObject({
    quantity: 0.305,
    baseQuantity: 0.305,
    unit: 'kg',
    total: 122,
  });
  expect((await preview([{ ...measured, item_quantity: 0.3051 }])).status).toHaveBeenCalledWith(
    422
  );
  expect((await preview([{ ...single, item_quantity: 0.305 }])).status).toHaveBeenCalledWith(422);
  expect(service.previewSale).toHaveBeenCalledTimes(1);
});

test.each([undefined, false, 'true', true])('quantity prompt requires explicit opt-in (%p)', async (flag) => {
  sales.buildSaleContext.mockResolvedValue({
    branchId: branch,
    licenseId: license,
    branchSettings: { _id: branch, license, cash_register_enable: false, sales_ask_quantity: flag },
  });
  const res = { set() {}, json: jest.fn() };
  await open({}, res, (err) => { throw err; });
  expect(res.json.mock.calls[0][0].askQuantity).toBe(flag === true);
  service.previewSale.mockResolvedValue({
    status: true,
    data: { header: {}, items: [{ quantity: 1.5 }] },
  });
  const result = await preview([{ ...single, item_quantity: 1.5 }]);
  if (flag === true) expect(result.json.mock.calls[0][0].items[0].baseQuantity).toBe(1.5);
  else expect(result.status).toHaveBeenCalledWith(422);
  for (const item of [
    { ...box, item_quantity: 1.5 },
    { ...single, item_quantity: 1.0001 },
    { ...single, item_quantity: 100000.5 },
  ]) expect((await preview([item])).status).toHaveBeenCalledWith(422);
  expect(service.previewSale).toHaveBeenCalledTimes(flag === true ? 1 : 0);
});

test('the quantity prompt shows the authoritative base unit through payment review', async () => {
  sales.buildSaleContext.mockResolvedValue({
    branchId: branch,
    licenseId: license,
    branchSettings: { _id: branch, license, cash_register_enable: false, sales_ask_quantity: true },
  });
  find.mockReturnValueOnce({ toArray: async () => [{ _id: product, unit: 'kg' }] });
  service.previewSale.mockResolvedValue({
    status: true,
    data: { header: {}, items: [{ quantity: 2.5, total: 200 }] },
  });
  const result = await preview([{ item_id: String(product), item_quantity: 2.5 }]);
  expect(result.json.mock.calls[0][0].items[0]).toMatchObject({ unit: 'kg', quantity: 2.5 });
});

test('customer access is checked both on entry and on immediate save', async () => {
  const res = { set() {}, status: jest.fn().mockReturnThis(), json: jest.fn() };
  const next = jest.fn();
  const denied = (module) => module === 'sales';
  sales.checkPermission.mockImplementation(denied);
  await open({}, res, next);
  expect(res.json.mock.calls[0][0]).not.toHaveProperty('customerFields');
  await prepareCustomer({ body: { name: 'Shopper' } }, res, next);
  expect(res.status).toHaveBeenCalledWith(403);
  expect(next).not.toHaveBeenCalled();
});

test('customer creation uses current branch, requires chosen fields and excludes hidden fields', async () => {
  sales.buildSaleContext.mockResolvedValue({
    branchId: branch,
    licenseId: license,
    branchSettings: {
      _id: branch, license, cash_register_enable: false,
      sales_customer_fields: ['date_of_birth:required'],
    },
  });
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  const next = jest.fn();
  const req = { body: { name: 'Shopper', email: 'ignore@example.test', branch_id: 'elsewhere' } };
  await prepareCustomer(req, res, next);
  expect(res.status).toHaveBeenCalledWith(422);
  expect(next).not.toHaveBeenCalled();
  req.body.date_of_birth = '2000-02-29';
  await prepareCustomer(req, res, next);
  expect(next).toHaveBeenCalledWith();
  expect(req.body).toEqual({ name: 'Shopper', date_of_birth: '2000-02-29', branch_id: String(branch) });
});

test('discount policy uses priced subtotal, ignoring client totals and approvals', async () => {
  service.previewSale.mockResolvedValue({
    status: true,
    data: { subtotal: 80, header: { salesTotalForDoc: 70 }, items: [{ quantity: 1 }] },
  });
  sales.manualDiscountPolicy.mockReturnValue({ cap: 10, needsApproval: true });
  const res = await preview([single], {
    extra_discount: 10,
    sales_sub_total: 800,
    approval_token: 'ignored',
  });
  expect(sales.manualDiscountPolicy).toHaveBeenCalledWith(undefined, {
    items: [single],
    extra_discount: 10,
    extra_discount_type: 'price',
    sales_sub_total: 80,
    sales_total: 70,
  });
  expect(res.json.mock.calls[0][0]).toMatchObject({
    subtotal: 80,
    discountPolicy: { cap: 10, needsApproval: true },
  });
});

test('allow one per-unit adjustment and price it before checking cashier limits', async () => {
  const line = { ...box, sale_inline_discount_value: 5, sale_inline_discount_pervalue: 0 };
  service.previewSale.mockResolvedValue({
    status: true,
    data: {
      subtotal: 400,
      header: { salesTotalForDoc: 390 },
      items: [{ quantity: 2, discountAmount: 5, total: 390 }],
    },
  });
  sales.manualDiscountPolicy.mockReturnValue({ cap: 2, needsApproval: true });
  const res = await preview([{ ...line, item_price: 1 }]);
  expect(service.previewSale.mock.calls[0][0].items).toEqual([line]);
  expect(sales.manualDiscountPolicy.mock.calls[0][1]).toMatchObject({
    items: [line],
    sales_sub_total: 400,
  });
  expect(res.json.mock.calls[0][0].items[0]).toMatchObject({ unit: 'Box', discountAmount: 5 });
});

test.each([[4, 5], [-1, 0], [0, 101], ['2', 0], [0, undefined]])(
  'reject invalid manual amount %s and percentage %s',
  async (amount, percent) => {
    const res = await preview([
      { ...box, sale_inline_discount_value: amount, sale_inline_discount_pervalue: percent },
    ]);
    expect(res.status).toHaveBeenCalledWith(422);
    expect(service.previewSale).not.toHaveBeenCalled();
  }
);

test('disabled quick edit prevents previewing a line override on this branch', async () => {
  sales.buildSaleContext.mockResolvedValue({
    branchId: branch,
    licenseId: license,
    branchSettings: { _id: branch, license, cash_register_enable: false, sale_quick_edit_enable: false },
  });
  const res = await preview([
    { ...single, sale_inline_discount_value: 0, sale_inline_discount_pervalue: 10 },
  ]);
  expect(res.status).toHaveBeenCalledWith(403);
  expect(service.previewSale).not.toHaveBeenCalled();
});

describe('manual charges on the review register', () => {
  const fee = { name: 'Parcel', amount: 10, taxed: true };
  function settings(values) {
    sales.buildSaleContext.mockResolvedValue({
      branchId: branch,
      licenseId: license,
      branchSettings: { _id: branch, license, cash_register_enable: false, ...values },
    });
  }

  test.each([undefined, 'true', false])('requires explicit branch opt-in, got %s', async (flag) => {
    settings({ custom_charges_enable: flag });
    const res = await preview([single], { charges: [fee] });
    expect(res.status).toHaveBeenCalledWith(403);
    expect(service.previewSale).not.toHaveBeenCalled();
  });

  test('disabled tax takes precedence over legacy checkbox', async () => {
    settings({ custom_charges_enable: true, module_tax_enable: false, tax_checkbox: true });
    const res = await preview([single], { charges: [fee] });
    expect(res.status).toHaveBeenCalledWith(422);
    expect(service.previewSale).not.toHaveBeenCalled();
  });

  test('quote ignores supplied tax, source and branch metadata', async () => {
    settings({ custom_charges_enable: true, module_tax_enable: true });
    const priced = [{ ...fee, tax_name: 'VAT', tax_amount: 1, source: 'manual' }];
    service.previewSale.mockResolvedValue({
      status: true,
      data: { header: {}, items: [{ quantity: 1 }], charges: priced },
    });
    const res = await preview([single], {
      charges: [{ ...fee, source: 'outlet', tax_amount: 500, branch_id: 'other' }],
    });
    const [body, scope, options] = service.previewSale.mock.calls[0];
    expect(scope.branchId).toBe(branch);
    expect(options.quoteChargeTax).toBe(true);
    expect(body.charges).toEqual([fee]);
    expect(res.json.mock.calls[0][0].charges).toEqual(priced);
  });
});

describe('coupon quotes', () => {
  function marketing(enabled) {
    sales.buildSaleContext.mockResolvedValue({
      branchId: branch,
      licenseId: license,
      branchSettings: { _id: branch, license, cash_register_enable: false, module_marketing_enable: enabled },
    });
  }

  test.each([false, 'true', undefined])('requires explicit marketing, got %s', async (flag) => {
    marketing(flag);
    const res = await preview([single], { coupon_code: 'SAVE' });
    expect(res.status).toHaveBeenCalledWith(403);
    expect(service.previewSale).not.toHaveBeenCalled();
  });

  test.each([null, '   ', 42, {}])('rejects an invalid code %j', async (code) => {
    marketing(true);
    const res = await preview([single], { coupon_code: code });
    expect(res.status).toHaveBeenCalledWith(422);
    expect(service.previewSale).not.toHaveBeenCalled();
  });

  test.each(['customer', 'other', undefined])('only exposes a supported eligibility hint (%s)', async issue => {
    marketing(true);
    service.previewSale.mockResolvedValue({
      status: false, message: 'Check the coupon.', couponIssue: issue, data: { customer_id: 'private' },
    });
    const res = await preview([single], { coupon_code: 'SAVE', couponIssue: 'customer' });
    expect(res.status).toHaveBeenCalledWith(422);
    expect(res.json.mock.calls[0][0]).toEqual({
      message: 'Check the coupon.',
      ...(issue === 'customer' ? { couponIssue: 'customer' } : {}),
    });
  });

  test('only quotes the server discount for the scoped basket', async () => {
    marketing(true);
    service.previewSale.mockResolvedValue({
      status: true,
      data: { header: { couponCode: 'SAVE', couponDiscountValue: 4 }, items: [{ quantity: 1 }] },
    });
    const res = await preview([single], { coupon_code: ' save ', coupon_discount_value: 999 });
    const [body, scope, options] = service.previewSale.mock.calls[0];
    expect(scope.branchId).toBe(branch);
    expect(body.coupon_code).toBe('save');
    expect(body.coupon_discount_value).toBeUndefined();
    expect(options.priceCoupon).toEqual(expect.any(Function));
    expect(res.json.mock.calls[0][0].coupon).toEqual({ code: 'SAVE', discount: 4 });
  });
});

describe('staff tip review', () => {
  test.each([[-2,true],[0,true],['5',true],[5,'true'],[5,undefined],[undefined,false]])(
    'rejects invalid tip %j and collection choice %j', async (tip_amount, tip_in_total) => {
      const res = await preview([single], { tip_amount, tip_in_total });
      expect(res.status).toHaveBeenCalledWith(422);
      expect(service.previewSale).not.toHaveBeenCalled();
    }
  );

  test('keeps the server quote separate from the client amount and policy', async () => {
    const tip = { amount: 5, collect: true, due: 45 };
    service.previewSale.mockResolvedValueOnce({
      status: true,
      data: { header: { salesTotalForDoc: 40 }, tip, items: [{ quantity: 1 }] },
    });
    const res = await preview([single], { tip_amount: 5, tip_in_total: true, due: 2, staff_tips_enable: true });
    const [body] = service.previewSale.mock.calls[0];
    expect(body).toMatchObject({ tip_amount: 5, tip_in_total: true });
    expect(body.due).toBeUndefined();
    expect(body.staff_tips_enable).toBeUndefined();
    expect(res.json.mock.calls[0][0]).toMatchObject({ header: { salesTotalForDoc: 40 }, tip });
  });
});

test('preview discloses only the authorized balance and prices whole points without a write', async () => {
  const customer_id = String(new ObjectId());
  const buyer = jest.fn().mockResolvedValue({ loyalty: { points: 20, tier: 'private' } });
  const config = jest.fn().mockResolvedValue({ enabled: true, redeem_points: 2, redeem_value: 1 });
  base.getDb.mockResolvedValue({ collection: name => {
    if (name === 'customers') return { findOne: buyer };
    if (name === 'loyalty_config') return { findOne: config };
    if (name === 'items') return { find };
    throw Error(name);
  } });
  service.previewSale.mockImplementationOnce(async (sale, scope, options) => {
    expect(sale.loyalty_redeem_value).toBeUndefined();
    expect(options.redemption.price(sale, 40)).toBeUndefined();
    return { status: true, data: { items: [], header: {
      loyaltyRedeemPoints: sale.loyalty_redeem_points, loyaltyRedeemValue: sale.loyalty_redeem_value,
    } } };
  });
  const reply = await preview([box], { customer_id, redeem_points: 10, loyalty_redeem_value: 40 });
  expect(reply.json.mock.calls[0][0].loyalty).toEqual({ balance: 20, used: 10, discount: 5 });
  expect(buyer.mock.calls[0][0]).toMatchObject({ license, branch_id: branch });
  for (const redeem_points of [0, 0.1, -1, '10']) {
    expect((await preview([box], { customer_id, redeem_points })).status).toHaveBeenCalledWith(422);
  }
  config.mockClear();
  sales.checkPermission.mockReturnValueOnce(true).mockReturnValueOnce(false);
  const denied = await preview([box], { customer_id, redeem_points: 5 });
  expect(denied.status).toHaveBeenCalledWith(422);
  expect(config).not.toHaveBeenCalled();
  expect(buyer.mock.calls.at(-1)[1].projection).toEqual({ _id: 1 });
});

test.each([
  [true, true, false, true],
  [false, true, false, false],
  [true, false, false, false],
  [true, true, true, false],
])('credit preview gates reader=%s account=%s tip=%s', async (reader, partial_balance, collect, visible) => {
  const customer_id = String(new ObjectId());
  const buyer = jest.fn().mockResolvedValue({ partial_balance, balance: 0 });
  base.getDb.mockResolvedValue({ collection: name => {
    if (name === 'customers') return { findOne: buyer };
    if (name === 'loyalty_config') return { findOne: async () => null };
    if (name === 'items') return { find };
    throw Error(name);
  } });
  sales.checkPermission.mockReturnValueOnce(true).mockReturnValueOnce(reader);
  service.previewSale.mockResolvedValueOnce({ status: true, data: {
    items: [], header: { salesTotalForDoc: 40 }, tip: { collect },
  } });
  const reply = await preview([box], { customer_id, customerCredit: true });
  const result = reply.json.mock.calls[0][0];
  expect(result.customerCredit).toBe(visible ? true : undefined);
  expect(result.wallet).toBeUndefined();
  if (!reader) expect(buyer.mock.calls[0][1].projection).toEqual({ _id: 1 });
});

test.each(['read', 'write'])('held review and confirmation require sales %s', async denied => {
  const controller = require('../../../src/controllers/modern-sale.controller');
  sales.checkPermission.mockImplementation((module, action) => action !== denied);
  sales.buildSaleContext.mockResolvedValue({
    userId: new ObjectId(), branchId: branch, licenseId: license,
    branchSettings: { _id: branch, license, cash_register_enable: false },
  });
  try {
    for (const handler of [controller.reviewHold, controller.settleHold]) {
      const res = { set() {}, status: jest.fn().mockReturnThis(), json: jest.fn() };
      await handler({ user: {} }, res, error => { throw error; });
      expect(res.status).toHaveBeenCalledWith(403);
    }
  } finally {
    sales.checkPermission.mockReturnValue(true);
  }
});

test('a restricted cashier cannot preview parked clearance counts', async () => {
  const controller = require('../../../src/controllers/modern-sale.controller');
  sales.checkPermission.mockReturnValueOnce(false);
  const res = { set() {}, status: jest.fn().mockReturnThis(), json: jest.fn() };
  await controller.reviewClear({ user: {} }, res, error => { throw error; });
  expect(res.status).toHaveBeenCalledWith(403);
  expect(base.getDb).not.toHaveBeenCalled();
});

describe('verified register preview', () => {
  const userId = new ObjectId();
  const id = new ObjectId();
  const findOne = jest.fn();
  const limit = jest.fn(() => ({ toArray: async () => [] }));
  const pendingSales = jest.fn(() => ({ limit }));
  const unlocking = jest.fn(() => ({ limit }));
  beforeEach(() => {
    sales.buildSaleContext.mockImplementation(async () => ({
      branchId: branch, licenseId: license, userId, deviceId: 'device',
      branchSettings: { _id: branch, license, cash_register_enable: true },
    }));
    base.getDb.mockResolvedValue({ collection(name) {
      if (name === 'cashregister') return { findOne };
      if (name === 'sales') return { find: pendingSales };
      if (name === 'sale_hold_commands') return { find: unlocking };
      return { find };
    } });
  });
  test('only opens a matching active session and never updates a lock', async () => {
    findOne.mockResolvedValue({ _id: id, register_name: 'Bakery till' });
    const res = { set() {}, status: jest.fn().mockReturnThis(), json: jest.fn() };
    await open({ query: { register_id: String(id) } }, res, err => { throw err; });
    expect(res.json.mock.calls[0][0].register).toEqual({ id: String(id), name: 'Bakery till' });
    expect(res.json.mock.calls[0][0].pendingHolds).toEqual([]);
    expect(pendingSales.mock.calls[0][0]).toMatchObject({
      branch_id: branch, license, 'hold_edit_pending.recovery.actor': String(userId),
      'hold_edit_pending.recovery.device': 'device', is_deleted: { $ne: true },
    });
    expect(unlocking.mock.calls[0][0]).toMatchObject({
      branch_id: branch, license, 'recovery.actor': String(userId), 'recovery.device': 'device', state: 'unlocking',
    });
    expect(limit.mock.calls).toEqual([[20], [20]]);
    expect(findOne).toHaveBeenCalledWith({
      _id: id, branch_id: branch, license, lock_device_id: 'device', register_status: 'Opened',
      current_user_id: { $in: [userId, String(userId)] },
    }, { projection: { register_name: 1 } });
    service.previewSale.mockResolvedValue({ status: true, data: { header: {}, items: [{ quantity: 2 }] } });
    await preview([box], { register_id: String(id) });
    expect(service.previewSale.mock.calls[0][0].register_id).toBe(String(id));
  });
  test.each([undefined, 'bad', String(id)])('closed or unknown session %s cannot quote', async register_id => {
    findOne.mockResolvedValue(null);
    const res = await preview([box], { register_id });
    expect(res.status).toHaveBeenCalledWith(403);
    expect(service.previewSale).not.toHaveBeenCalled();
  });
});

test('resuming a closed or reassigned shift stops before the register command', async () => {
  sales.buildSaleContext.mockResolvedValue({
    branchId: branch, licenseId: license, userId: new ObjectId(), deviceId: 'A',
    branchSettings: { _id: branch, license, cash_register_enable: true },
  });
  const res = { set() {}, status: jest.fn().mockReturnThis(), json: jest.fn() };
  const findOne = jest.fn().mockResolvedValue(null);
  base.getDb.mockResolvedValue({ collection: () => ({ findOne }) });
  await require('../../../src/controllers/modern-sale.controller').resumeRegister(
    { body: { register_id: String(new ObjectId()), register_Id: 'not-trusted' } },
    res, err => { throw err; }
  );
  expect(res.status).toHaveBeenCalledWith(409);
  expect(findOne).toHaveBeenCalledTimes(2);
});

test.each(['customer', 'refund'])('points repair refuses missing %s authority', async denied => {
  const { finishReturnPoints } = require('../../../src/controllers/modern-sale.controller');
  const user = { _id: new ObjectId(), access: { sales: { write: true }, pos: { refund: denied !== 'refund' } } };
  sales.buildSaleContext.mockResolvedValue({
    userId: user._id, branchId: branch, licenseId: license,
    branchSettings: { _id: branch, license, cash_register_enable: false },
  });
  sales.checkPermission.mockImplementation(area => area !== denied);
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  await finishReturnPoints({ user, body: { id: String(product), returnId: String(new ObjectId()) } },
    res, err => { throw err; });
  expect(res.status).toHaveBeenCalledWith(403);
  expect(find).not.toHaveBeenCalled();
});

test.each(['read', 'write'])('balance and refund review and writes require sales %s', async denied => {
  const { reviewBalance, settleBalance, reviewReturn, recordReturn, finishReturnPoints } = require('../../../src/controllers/modern-sale.controller');
  sales.buildSaleContext.mockResolvedValue({
    userId: new ObjectId(), branchId: branch, licenseId: license,
    branchSettings: { _id: branch, license, cash_register_enable: false },
  });
  sales.checkPermission.mockImplementation((area, action) => area === 'sales' && action !== denied);
  for (const handler of [reviewBalance, settleBalance, reviewReturn, recordReturn, finishReturnPoints]) {
    const res = { set() {}, status: jest.fn().mockReturnThis(), json: jest.fn() };
    await handler({ body: { sale_number: 'S-4' } }, res, err => { throw err; });
    expect(res.status).toHaveBeenCalledWith(403);
  }
  expect(find).not.toHaveBeenCalled();
});

test.each([{ sale: { write: false } }, { sales: { read: false } }, { sales: { write: false } },
  { pos: { reprint_receipt: false } }])('cash correction checks permissions on review and confirmation %j', async access => {
  const { reviewRetail, confirmRetail } = require('../../../src/controllers/modern-sale.controller');
  sales.buildSaleContext.mockResolvedValue({
    userId: new ObjectId(), branchId: branch, licenseId: license,
    branchSettings: { _id: branch, license, cash_register_enable: false },
  });
  for (const handler of [reviewRetail, confirmRetail]) {
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    await handler({ user: { access }, body: {} }, res, error => { throw error; });
    expect(res.status).toHaveBeenCalledWith(403);
  }
});

describe('saved receipt preview', () => {
  const id = new ObjectId();
  async function read(allowed, snapshot) {
    const req = { user: { access: { pos: { reprint_receipt: allowed } } }, params: { id: String(id) } };
    const res = { set: jest.fn(), status: jest.fn().mockReturnThis(), json: jest.fn() };
    const findOne = jest.fn().mockResolvedValue(snapshot);
    base.getDb.mockResolvedValue({ collection: () => ({ findOne }) });
    await receipt(req, res, (error) => { throw error; });
    return { res, findOne };
  }

  test.each(['sales', 'reprint'])('requires %s access before looking up a receipt', async (gate) => {
    sales.checkPermission.mockImplementation((_, action) => action !== 'read' || gate !== 'sales');
    const { res, findOne } = await read(gate !== 'reprint');
    expect(res.status).toHaveBeenCalledWith(403);
    expect(findOne).not.toHaveBeenCalled();
  });

  test('excludes deleted, parked and other outlet sales without a recycle-bin fallback', async () => {
    const { res, findOne } = await read(true, null);
    expect(findOne).toHaveBeenCalledWith({
      _id: id, license, branch_id: branch, is_deleted: { $ne: true }, sale_process: { $in: ['Add', 'Edit', 'PartialReturn', 'FullReturn'] },
    });
    expect(res.status).toHaveBeenCalledWith(404);
  });

  test.each([0, 1, 2])('exact receipt search requires one live match in this outlet, found %i', async count => {
    const snapshot = { _id: id, sales_id: 'S.1' };
    const req = { body: { number: ' S.1 ' }, user: { access: { pos: { reprint_receipt: true } } } };
    const res = { set: jest.fn(), status: jest.fn().mockReturnThis(), json: jest.fn() };
    const limit = jest.fn(() => ({ toArray: async () => Array(count).fill(snapshot) }));
    const lookup = jest.fn(() => ({ limit }));
    base.getDb.mockResolvedValue({ collection: () => ({ find: lookup }) });
    const repo = require('../../../src/repositories/sale.repository');
    repo.getLegacyDetails.mockResolvedValue({ status: true, data: snapshot });
    await findReceipt(req, res, error => { throw error; });
    expect(lookup).toHaveBeenCalledWith({
      sales_id: 'S.1', license, branch_id: branch, is_deleted: { $ne: true },
      sale_process: { $in: ['Add', 'Edit', 'PartialReturn', 'FullReturn'] },
    });
    expect(limit).toHaveBeenCalledWith(2);
    if (count !== 1) {
      expect(res.status).toHaveBeenCalledWith(404);
      expect(repo.getLegacyDetails).not.toHaveBeenCalled();
    } else {
      expect(res.set).toHaveBeenCalledWith('Cache-Control', 'no-store');
      expect(res.json.mock.calls[0][0]).toMatchObject({ receiptId: String(id), data: snapshot });
    }
  });

  test('receipt number search checks the reprint grant before accessing bills', async () => {
    const req = { body: { number: 'S1' }, user: { access: { pos: { reprint_receipt: false } } } };
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    const lookup = jest.fn();
    base.getDb.mockResolvedValue({ collection: () => ({ find: lookup }) });
    await findReceipt(req, res, error => { throw error; });
    expect(res.status).toHaveBeenCalledWith(403);
    expect(lookup).not.toHaveBeenCalled();
  });

  test('projects the authorized snapshot once and prevents caching', async () => {
    const snapshot = { _id: id, sales_id: 'S1' };
    const repo = require('../../../src/repositories/sale.repository');
    repo.getLegacyDetails.mockResolvedValue({ status: true, data: snapshot });
    const { res } = await read(true, snapshot);
    expect(repo.getLegacyDetails).toHaveBeenCalledWith(String(id), { snapshot });
    expect(res.set).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(res.json.mock.calls[0][0].data).toEqual(snapshot);
    expect(res.json.mock.calls[0][0].presentation).not.toHaveProperty('license');
  });
});

test.each([true, false])('report the current no-sale drawer grant (%s)', async allowed => {
  const res = { set() {}, json: jest.fn() };
  await open({ user: { access: { pos: { no_sale_open_drawer: allowed } } } }, res, err => { throw err; });
  expect(res.json.mock.calls[0][0].canOpenDrawer).toBe(allowed);
});

test.each([
  [{}, false],
  [{ whatsapp_auto_receipt: 'true' }, false],
  [{ whatsapp_auto_receipt: true, module_messaging_enable: false }, false],
  [{ whatsapp_auto_receipt: true }, true],
])('only request a receipt number for opted-in branches %j', async (policy, expected) => {
  sales.buildSaleContext.mockResolvedValueOnce({
    branchId: branch,
    licenseId: license,
    branchSettings: { _id: branch, license, cash_register_enable: false, ...policy },
  });
  const res = { set() {}, json: jest.fn() };
  await open({ user: {} }, res, err => { throw err; });
  expect(res.json.mock.calls[0][0].automaticReceipt).toBe(expected);
});

test.each([undefined,false,'false',true])('quotation requires opt-in and both sales permissions (%s)',async enabled=>{
  const {quotation,savedQuotations}=require('../../../src/controllers/modern-sale.controller');
  sales.buildSaleContext.mockResolvedValue({
    branchId:branch,licenseId:license,userId:new ObjectId(),
    branchSettings:{_id:branch,license,cash_register_enable:false,quotes_enable:enabled},
  });
  const res={set(){},status:jest.fn().mockReturnThis(),json:jest.fn()};
  const next=error=>{throw error;};
  const user={access:{sale:{write:enabled!==true}}};
  await quotation({user,body:{}},res,next);
  expect(res.status).toHaveBeenCalledWith(403);
  user.access.sale.write=true;
  sales.checkPermission.mockImplementation((_,permission)=>permission!=='read');
  await quotation({user,body:{}},res,next);
  expect(res.status).toHaveBeenLastCalledWith(403);
  for(const body of [{search:'buyer'},{id:String(product)}]){
    res.status.mockClear();
    await savedQuotations({user,body},res,next);
    expect(res.status).toHaveBeenCalledWith(403);
  }
  expect(service.previewSale).not.toHaveBeenCalled();
});

test.each([undefined, false, 'true', true])('draft conversion checks both modules and the reviewed revision (%s)', async enabled => {
  const { quotationInvoice } = require('../../../src/controllers/modern-sale.controller');
  const branchSettings = { _id: branch, license, cash_register_enable: false, quotes_enable: true, invoices_enable: enabled };
  sales.buildSaleContext.mockResolvedValue({ branchId: branch, licenseId: license, userId: new ObjectId(), branchSettings });
  sales.checkPermission.mockReturnValue(true);
  const res = { set(){}, status: jest.fn().mockReturnThis(), json: jest.fn() };
  const req = { user: {}, body: { id: String(product) } };
  const next = e => { throw e; };
  await quotationInvoice(req, res, next);
  expect(res.status).toHaveBeenLastCalledWith(enabled === true ? 400 : 403);
  req.body.revision = 'a'.repeat(64);
  req.user.access = { sale: { write: false } };
  await quotationInvoice(req, res, next);
  expect(res.status).toHaveBeenLastCalledWith(403);
  req.user.access.sale.write = true;
  branchSettings.quotes_enable = false;
  await quotationInvoice(req, res, next);
  expect(res.status).toHaveBeenLastCalledWith(403);
});

test('Classic and Modern require sales delete permission even when a writer can edit a quote', async () => {
  const { deleteQuotation } = require('../../../src/controllers/modern-sale.controller');
  const { remove } = require('../../../src/controllers/quotes.controller');
  const settings = { _id: branch, license, cash_register_enable: false, quotes_enable: true };
  sales.buildSaleContext.mockResolvedValue({
    branchId: branch, licenseId: license, userId: new ObjectId(), branchSettings: settings,
  });
  sales.checkPermission.mockReturnValue(true);
  const writer = { read: true, write: true };
  for (const access of [{ sales: writer }, { sales: { ...writer, delete: false } },
    { sales: { ...writer, delete: true }, sale: { delete: false } }]) {
    const req = { user: { access }, params: { id: String(product) }, body: { id: String(product) } };
    for (const command of [deleteQuotation, remove]) {
      const res = { set() {}, status: jest.fn().mockReturnThis(), json: jest.fn() };
      await command(req, res, e => { throw e; });
      expect(res.status).toHaveBeenCalledWith(403);
    }
  }
});

test('quote edits require the enabled module, buyer access and a writable sales role', async () => {
  const { editQuotation, decideQuotation, deleteQuotation } = require('../../../src/controllers/modern-sale.controller');
  const settings = { _id: branch, license, cash_register_enable: false, quotes_enable: true };
  sales.buildSaleContext.mockResolvedValue({
    branchId: branch, licenseId: license, userId: new ObjectId(), branchSettings: settings,
  });
  const denied = async access => {
    const res = { set() {}, status: jest.fn().mockReturnThis(), json: jest.fn() };
    await deleteQuotation({ user: { access }, body: { id: String(product) } }, res, e => { throw e; });
    expect(res.status).toHaveBeenCalledWith(403);
    res.status.mockClear();
    await decideQuotation({ user: { access }, body: { id: String(product) } }, res, e => { throw e; });
    expect(res.status).toHaveBeenCalledWith(403);
    res.status.mockClear();
    await editQuotation({ user: { access }, body: { id: String(product) } }, res, e => { throw e; });
    expect(res.status).toHaveBeenCalledWith(403);
  };
  sales.checkPermission.mockReturnValue(true);
  await denied({ sales: { write: false } });
  await denied({ sale: { write: false } });
  settings.quotes_enable = false;
  await denied({});
  settings.quotes_enable = true;
  sales.checkPermission.mockImplementation(module => module !== 'customer');
  await denied({});
});

test('cashiers without customer read see only quote number search and no buyer data',async()=>{
  const {savedQuotations}=require('../../../src/controllers/modern-sale.controller');
  const Repository=require('../../../src/repositories/quote.repository');
  const q={_id:product,quote_id:'QUO-1',items:[],total:4,customer_name:'Private',bank_details:'Private'};
  sales.buildSaleContext.mockResolvedValue({
    branchId:branch,licenseId:license,userId:new ObjectId(),
    branchSettings:{_id:branch,license,cash_register_enable:false,quotes_enable:true},
  });
  sales.checkPermission.mockImplementation(module=>module!=='customer');
  const list=jest.spyOn(Repository.prototype,'listQuotes').mockResolvedValue({status:true,data:[q],meta:{}});
  const read=jest.spyOn(Repository.prototype,'getQuote').mockResolvedValue({status:true,data:q});
  try{
    for(const body of [{search:'QUO-1'},{id:String(product)}]){
      const res={set(){},status:jest.fn().mockReturnThis(),json:jest.fn()};
      await savedQuotations({user:{},body},res,e=>{throw e;});
      const payload=JSON.stringify(res.json.mock.calls[0][0]);
      expect(payload).toContain('QUO-1');
      expect(payload).not.toContain('Private');
    }
    expect(list).toHaveBeenCalledWith(expect.objectContaining({field:'quote_id'}),
      expect.objectContaining({branchId:branch,licenseId:license,includeBuyer:false}));
    expect(read).toHaveBeenCalledWith(String(product),expect.objectContaining({branchId:branch,licenseId:license}));
  }finally{
    list.mockRestore();
    read.mockRestore();
  }
});

test('linked invoice reads follow the stored quote, permissions and branch, never client invoice IDs', async () => {
  const { savedQuotations } = require('../../../src/controllers/modern-sale.controller');
  const Quotes = require('../../../src/repositories/quote.repository');
  const Invoices = require('../../../src/repositories/invoice.repository');
  const invoice = new ObjectId();
  const quote = { _id: product, status: 'invoiced', invoice_id: invoice };
  const doc = {
    source_quote_id: product, invoice_id: 'INV-2', status: 'draft', total: 18, balance: 18,
    items: [], customer_name: 'Private', bank_details: 'Private', terms: 'Private',
  };
  const settings = { _id: branch, license, cash_register_enable: false, quotes_enable: true };
  sales.buildSaleContext.mockResolvedValue({
    branchId: branch, licenseId: license, userId: new ObjectId(), branchSettings: settings,
  });
  sales.checkPermission.mockImplementation(module => module !== 'customer');
  const read = jest.spyOn(Quotes.prototype, 'getQuote').mockResolvedValue({ status: true, data: quote });
  const linked = jest.spyOn(Invoices.prototype, 'getInvoice').mockResolvedValue({ status: true, data: doc });
  try {
    const query = async () => {
      const res = { set(){}, status: jest.fn().mockReturnThis(), json: jest.fn() };
      const body = { id: String(product), linked: true, invoice_id: String(new ObjectId()) };
      await savedQuotations({ user: {}, body }, res, e => { throw e; });
      return res;
    };
    expect((await query()).status).toHaveBeenCalledWith(404);
    expect(linked).not.toHaveBeenCalled();
    settings.invoices_enable = true;
    const result = (await query()).json.mock.calls[0][0];
    expect(linked).toHaveBeenCalledWith(invoice, expect.objectContaining({branchId: branch, licenseId: license}));
    expect(result).toMatchObject({linked: true, number: 'INV-2', total: 18});
    expect(result).not.toHaveProperty('balance');
    expect(JSON.stringify(result)).not.toContain('Private');
    doc.source_quote_id = new ObjectId();
    expect((await query()).status).toHaveBeenCalledWith(404);
  } finally {
    read.mockRestore();
    linked.mockRestore();
  }
});

test.each([false, undefined, 'true', true])('invoice reads require explicit opt-in and sale access (%s)', async enabled => {
  const { savedInvoices } = require('../../../src/controllers/modern-sale.controller');
  sales.buildSaleContext.mockResolvedValue({
    branchId: branch, licenseId: license, userId: new ObjectId(),
    branchSettings: { _id: branch, license, cash_register_enable: false, invoices_enable: enabled },
  });
  sales.checkPermission.mockReturnValue(true);
  const res = { set(){}, status: jest.fn().mockReturnThis(), json: jest.fn() };
  const next = e => { throw e; };
  for (const body of [{search:'invoice'}, {id:String(product)}]) {
    await savedInvoices({user: {access:{sale:{read:enabled !== true}}},body}, res, next);
    expect(res.status).toHaveBeenLastCalledWith(403);
    res.status.mockClear();
  }
});

test('invoice payments recheck feature, register, both sales permissions and amount before recording', async () => {
  const { invoicePayment, invoiceIssue, draftInvoice, editInvoice, cancelInvoice, refreshInvoice, deleteInvoice } = require('../../../src/controllers/modern-sale.controller');
  const settings = { _id: branch, license, cash_register_enable: false, invoices_enable: true };
  sales.buildSaleContext.mockResolvedValue({
    branchId: branch, licenseId: license, userId: new ObjectId(), branchSettings: settings,
  });
  sales.checkPermission.mockReturnValue(true);
  const res = { set(){}, status: jest.fn().mockReturnThis(), json: jest.fn() };
  const next = e => { throw e; };
  const body = { id: String(product), request_id: String(new ObjectId()), method: 'Cash',
    amount: 10, expectedBalance: 10, reference: '' };
  const reject = async (access, data, expected) => {
    await invoicePayment({user: { access }, body: data}, res, next);
    expect(res.status).toHaveBeenLastCalledWith(expected);
    res.status.mockClear();
  };
  const issue = async (access, data, expected) => {
    await invoiceIssue({user: { access }, body: data}, res, next);
    expect(res.status).toHaveBeenLastCalledWith(expected);
    res.status.mockClear();
  };
  await draftInvoice({ user:{access:{sale:{write:false}}}, body }, res, next);
  expect(res.status).toHaveBeenLastCalledWith(403);
  res.status.mockClear();
  await editInvoice({ user:{access:{sale:{write:false}}}, body }, res, next);
  expect(res.status).toHaveBeenLastCalledWith(403);
  res.status.mockClear();
  for (const access of [{ sale: { read: false } }, { sales: { write: false } }]) {
    await refreshInvoice({ user: { access }, body: { id: body.id } }, res, next);
    expect(res.status).toHaveBeenLastCalledWith(403);
    res.status.mockClear();
  }
  const classic = require('../../../src/controllers/invoices.controller');
  const reviewedAt = new Date().toISOString();
  for (const access of [{ sales: { read: true, write: true } }, { sale: { delete: false } }, { sales: { delete: false } },
    { sales: { read: false } }, { sale: { write: false } }]) {
    await deleteInvoice({ user: { access }, body: { id: body.id, reviewedAt } }, res, next);
    expect(res.status).toHaveBeenLastCalledWith(403);
    res.status.mockClear();
    await classic.remove({ user: { access }, params: { id: body.id }, query: { reviewedAt } }, res);
    expect(res.status).toHaveBeenLastCalledWith(403);
    res.status.mockClear();
  }
  for (const value of [undefined, 'bad date', '2026-01-01', [reviewedAt]]) {
    await deleteInvoice({ user: { access: {} }, body: { id: body.id, reviewedAt: value } }, res, next);
    expect(res.status).toHaveBeenLastCalledWith(422);
    res.status.mockClear();
    await classic.remove({ user: { access: {} }, params: { id: body.id }, query: { reviewedAt: value } }, res);
    expect(res.status).toHaveBeenLastCalledWith(409);
    res.status.mockClear();
  }
  const cancellation = { id: body.id, reason: '', reviewedAt: new Date().toISOString() };
  const cancel = async (access, data, expected) => {
    await cancelInvoice({ user:{access}, body:data }, res, next);
    expect(res.status).toHaveBeenLastCalledWith(expected);
    res.status.mockClear();
  };
  for (const access of [{sale:{write:false}}, {sales:{write:false}}, {sale:{read:false}}])
    await cancel(access, cancellation, 403);
  for (const patch of [{reviewedAt:''},{id:'invalid'},{reason:'a'.repeat(201)},{reason:{}}])
    await cancel({}, {...cancellation,...patch}, 422);
  await issue({sale:{write:false}}, body, 403);
  await issue({sales:{write:false}}, body, 403);
  await issue({}, {id: body.id, checkOnly:false}, 422);
  await issue({}, {id: body.id, checkOnly:'true'}, 422);
  await reject({sale:{write:false}}, body, 403);
  await reject({sales:{write:false}}, body, 403);
  await reject({sale:{read:false}}, body, 403);
  settings.invoices_enable = false;
  await cancel({}, cancellation, 403);
  await draftInvoice({ user:{access:{}}, body }, res, next);
  expect(res.status).toHaveBeenLastCalledWith(403);
  res.status.mockClear();
  await issue({}, body, 403);
  await reject({}, body, 403);
  settings.invoices_enable = true;
  settings.cash_register_enable = true;
  await reject({}, body, 403);
  settings.cash_register_enable = false;
  for (const invalid of [{amount: 10.001}, {amount: 0}, {expectedBalance: undefined},
    {method:'Unsupported'}, {request_id:''}, {reference:'a'.repeat(81)}])
    await reject({}, {...body, ...invalid}, 422);
});
