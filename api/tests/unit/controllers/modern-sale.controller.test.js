'use strict';

jest.mock('../../../src/utils/runtime-info', () => ({ modernSaleReview: () => true }));
jest.mock('../../../src/utils/currency', () => ({ policy: () => ({ currencyCode: 'EUR' }) }));
jest.mock('../../../src/controllers/sales.controller', () => ({
  checkPermission: jest.fn(() => true),
  ensureContext: jest.fn(),
  buildSaleContext: jest.fn(),
}));
jest.mock('../../../src/models/base.model', () => ({ getDb: jest.fn() }));
jest.mock('../../../src/services/payment-methods', () => ({ read: async () => ['Cash'] }));
jest.mock('../../../src/services/sale.service', () => ({ previewSale: jest.fn() }));

const { ObjectId } = require('mongodb');
const { total } = require('../../../src/controllers/modern-sale.controller');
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

async function preview(items) {
  const res = { set() {}, status: jest.fn().mockReturnThis(), json: jest.fn() };
  const body = { items, customer_id: '', extra_discount: 0, extra_discount_type: 'price' };
  await total({ body }, res, (err) => {
    throw err;
  });
  return res;
}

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
