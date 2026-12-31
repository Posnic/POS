'use strict';

/*
 * Issuing an invoice books its sale through the sale engine. What is pinned
 * is the PAYLOAD: it must be the one the till would have built, so an
 * invoiced sale is indistinguishable from a counter sale in the books.
 *
 *   - catalog lines at the invoiced price, discount and tax;
 *   - custom lines and positive charges as instant items (counted, taxed,
 *     reported), deductions as the extra discount;
 *   - Unpaid, no register, the invoice's own customer or the shop default;
 *   - source_invoice_id on the sale, and the mirror run for the reply;
 *   - replay-safe: an issued invoice books nothing twice.
 */

const mockClaim = jest.fn();
const mockLimit = jest.fn();
const mockPosting = jest.fn();
const mockRelease = jest.fn();
jest.mock(
  '../../../src/services/credit.service',
  () =>
    class MockCreditService {
      claimCheckout(...args) {
        return mockClaim(...args);
      }
      checkCreditLimit(...args) {
        return mockLimit(...args);
      }
    }
);
const mockProcessSale = jest.fn();
const mockEnrich = jest.fn();
jest.mock('../../../src/services/sale.service', () => ({
  processSale: (...a) => mockProcessSale(...a),
  enrichSaleContext: (...a) => mockEnrich(...a),
}));

const mockCreateInstant = jest.fn();
jest.mock('../../../src/repositories/item.repository', () => {
  return class MockItemRepository {
    createInstantItem(...a) {
      return mockCreateInstant(...a);
    }
  };
});

const mockGetInvoice = jest.fn();
jest.mock('../../../src/repositories/invoice.repository', () => {
  return class MockInvoiceRepository {
    async bookedSales() {
      return [];
    }
    async beginIssue() {
      return 'test-attempt';
    }
    async releaseIssue() {}
    getInvoice(...a) {
      return mockGetInvoice(...a);
    }
  };
});

const mockSync = jest.fn();
jest.mock('../../../src/services/invoice-sync', () => ({
  syncSale: (...a) => mockSync(...a),
}));

jest.mock('../../../src/services/data-sharing', () => ({
  scopeBranch: async (_entity, branch) => branch,
}));
const collections = {};
jest.mock('../../../src/models/base.model', () => ({
  getDb: async () => ({ collection: (name) => collections[name] }),
}));

const booking = require('../../../src/services/invoice-booking');
const { ObjectId } = require('mongodb');

const BRANCH = '64b000000000000000000001';
const LICENSE = '64b000000000000000000002';
const INVOICE = '64b000000000000000000003';
const ITEM = '64b000000000000000000004';
const SALE = '64b000000000000000000005';
const CUSTOMER = '64b000000000000000000008';
const DEFAULT_CUSTOMER = '64b000000000000000000009';
const INSTANT = '64b00000000000000000000a';
const ctx = {
  branchId: BRANCH,
  licenseId: LICENSE,
  userId: null,
  userName: 'owner',
  branchName: 'Main',
};

const invoice = (extra = {}) => ({
  _id: new ObjectId(INVOICE),
  invoice_id: 'INV-000003',
  status: 'draft',
  sale_id: null,
  customer_id: new ObjectId(CUSTOMER),
  customer_name: 'Acme Traders',
  reference: 'PO-77',
  items: [
    {
      kind: 'item',
      item_id: new ObjectId(ITEM),
      item_name: 'Rice',
      qty: 2,
      unit_price: 50,
      discount: { type: 'amount', value: 10, computed: 10 },
      tax_value: 5,
      tax_type: 'inclusive',
      line_total: 90,
    },
    {
      kind: 'custom',
      item_id: null,
      item_name: 'Installation',
      qty: 1,
      unit_price: 500,
      tax_value: 18,
      tax_type: 'exclusive',
      line_total: 590,
    },
  ],
  charges: [
    { name: 'Freight', type: 'amount', value: 40, sign: 1, computed: 40 },
    { name: 'Rebate', type: 'amount', value: 15, sign: -1, computed: 15 },
  ],
  discount: { type: 'amount', value: 5, computed: 5 },
  subtotal: 680,
  tax_total: 94.29,
  total: 700,
  ...extra,
});

beforeEach(() => {
  jest.clearAllMocks();
  mockPosting.mockResolvedValue(true);
  mockClaim.mockResolvedValue({ beginPosting: mockPosting, release: mockRelease });
  mockLimit.mockResolvedValue({ allowed: true });
  collections.sales = {
    findOne: async () => null,
    find: () => ({ limit: () => ({ toArray: async () => [] }) }),
  };
  collections.customers = {
    findOne: jest.fn().mockImplementation(async (q) => ({
      _id: q._id,
      name: String(q._id) === DEFAULT_CUSTOMER ? 'Walk-in' : 'Acme Traders Pvt Ltd',
      phone: '9999',
      state: 'Tamil Nadu',
      country: 'India',
      gst_type: 'registered',
      gst_number: '33ABCDE1234F1Z5',
    })),
  };
  mockGetInvoice.mockResolvedValue({ status: true, data: invoice() });
  mockEnrich.mockImplementation(async (c) => ({
    ...c,
    roundOff: false,
    branchSettings: { default_customer: DEFAULT_CUSTOMER, indian_gst: 'gst_on' },
    salesPrefix: 'INV',
  }));
  let n = 0;
  mockCreateInstant.mockImplementation(async (data) => ({
    status: true,
    data: { _id: new ObjectId(INSTANT.slice(0, -1) + String(n++ % 10)), name: data.items_name },
  }));
  mockProcessSale.mockResolvedValue({
    status: true,
    data: { _id: new ObjectId(SALE), sales_id: new ObjectId(SALE), sale_number: 'S000042' },
  });
  mockSync.mockResolvedValue({
    synced: true,
    data: { status: 'unpaid', balance: 700 },
    message: 'Invoice unpaid',
  });
});

test('a counter draft keeps the seller identity, not a reassigned code or the issuer', async () => {
  const original = { id: 'person-1', name: 'Ada', code: 'A', via: 'badge' };
  mockGetInvoice.mockResolvedValue({
    status: true,
    data: invoice({ counter_revision: 'reviewed', counter_seller: original }),
  });
  mockEnrich.mockImplementation(async (c) => ({
    ...c,
    branchSettings: { sales_team_enable: true },
  }));
  collections.settings = {
    findOne: jest.fn().mockResolvedValue({
      people: [
        { id: 'replacement', code: 'A', name: 'Other', active: true },
        { id: original.id, code: 'B', name: 'Ada Lee', active: true },
      ],
    }),
  };
  expect((await booking.issueInvoice(INVOICE, ctx)).status).toBe(true);
  expect(collections.settings.findOne).toHaveBeenCalledWith(
    expect.objectContaining({
      branch_id: new ObjectId(BRANCH),
      license: new ObjectId(LICENSE),
      kind: 'sales_team',
    })
  );
  const [payload, , , context] = mockProcessSale.mock.calls[0];
  expect(context.userName).toBe('owner');
  expect(context.invoiceSeller).toEqual({ ...original, name: 'Ada Lee', code: 'B' });
  expect(payload.salesperson_code).toBeUndefined();
});

test('inactive counter seller prevents booking before instant items or stock changes', async () => {
  const person = { id: 'previous', code: 'A', name: 'Former', via: 'code' };
  mockGetInvoice.mockResolvedValue({
    status: true,
    data: invoice({ counter_revision: 'reviewed', counter_seller: person }),
  });
  mockEnrich.mockImplementation(async (c) => ({
    ...c,
    branchSettings: { sales_team_enable: true },
  }));
  collections.settings = { findOne: async () => ({ people: [{ ...person, active: false }] }) };
  expect((await booking.issueInvoice(INVOICE, ctx)).status).toBe(false);
  expect(mockProcessSale).not.toHaveBeenCalled();
  expect(mockCreateInstant).not.toHaveBeenCalled();
});

test('the payload is the one the till would have built', async () => {
  const r = await booking.issueInvoice(INVOICE, ctx);
  expect(r.status).toBe(true);
  expect(r.message).toMatch(/S000042/);
  const [payload, id, process, context] = mockProcessSale.mock.calls[0];
  expect(id).toBe('');
  expect(process).toBe('Add');
  expect(context).toMatchObject({ branchId: BRANCH, licenseId: LICENSE, userName: 'owner' });

  /* the catalog line: invoiced price, per-unit discount, the line's tax */
  expect(payload.items[0]).toMatchObject({
    item_id: ITEM,
    item_quantity: 2,
    sale_inline_item_price: 50,
    sale_inline_discount_value: 5,
    sale_inline_discount_pervalue: 0,
    tax: 5,
    tax_type: 'inclusive',
    item_status: '',
  });
  /* the custom line became an instant item, taxed as the line was */
  expect(mockCreateInstant.mock.calls[0][0]).toMatchObject({
    items_name: 'Installation',
    items_selling_price: 500,
    items_tax: 18,
    items_tax_type: 'exclusive',
  });
  expect(payload.items[1]).toMatchObject({
    item_quantity: 1,
    sale_inline_item_price: 500,
    item_status: 'instant',
    tax: 18,
  });
  /* the positive charge is a line too; the deduction joins the extra discount */
  expect(mockCreateInstant.mock.calls[1][0]).toMatchObject({
    items_name: 'Freight',
    items_selling_price: 40,
    items_tax: 0,
  });
  expect(payload.items[2]).toMatchObject({
    item_quantity: 1,
    sale_inline_item_price: 40,
    item_status: 'instant',
  });
  expect(payload.extra_discount).toBe(20);
  expect(payload.extra_discount_type).toBe('price');
  /* unpaid, no till, the invoice's customer with the record's tax facts */
  expect(payload).toMatchObject({
    unpaid: 'true',
    payment_mode: '',
    register_id: '',
    customer_id: CUSTOMER,
    customer_name: 'Acme Traders',
    customer_state: 'Tamil Nadu',
    customer_gst_number: '33ABCDE1234F1Z5',
    source_invoice_id: INVOICE,
    sales_total: 700,
  });
  expect(payload.sales_description).toMatch(/INV-000003 \/ PO-77/);
  /* and the mirror ran for the reply */
  expect(mockSync).toHaveBeenCalledWith(expect.anything(), { invoiceId: INVOICE, context: ctx });
  expect(r.data).toMatchObject({ sale_id: SALE, sale_number: 'S000042', status: 'unpaid' });
});

test('a walk-in invoice books against the shop default customer', async () => {
  mockGetInvoice.mockResolvedValue({
    status: true,
    data: invoice({ customer_id: null, customer_name: '' }),
  });
  const r = await booking.issueInvoice(INVOICE, ctx);
  expect(r.status).toBe(true);
  const payload = mockProcessSale.mock.calls[0][0];
  expect(payload.customer_id).toBe(DEFAULT_CUSTOMER);
  expect(payload.customer_name).toBe('Walk-in');
});

test('no customer anywhere is refused before the engine is touched', async () => {
  mockGetInvoice.mockResolvedValue({ status: true, data: invoice({ customer_id: null }) });
  mockEnrich.mockImplementation(async (c) => ({ ...c, branchSettings: {} }));
  const r = await booking.issueInvoice(INVOICE, ctx);
  expect(r.status).toBe(false);
  expect(r.message).toMatch(/default customer/);
  expect(mockProcessSale).not.toHaveBeenCalled();
});

test.each([
  ['status check', { checkOnly: true }, false],
  ['pending claim', { review: { at: '2026-01-01T00:00:00Z', total: 700 } }, true],
  ['changed time', { review: { at: '2025-01-01T00:00:00Z', total: 700 } }, false],
  ['changed total', { review: { at: '2026-01-01T00:00:00Z', total: 699 } }, false],
])('%s never begins a booking', async (_, options, pending) => {
  mockGetInvoice.mockResolvedValue({
    status: true,
    data: invoice({ updated_date: new Date('2026-01-01T00:00:00Z'), issue_pending: pending }),
  });
  expect((await booking.issueInvoice(INVOICE, ctx, options)).status).toBe(false);
  expect(mockEnrich).not.toHaveBeenCalled();
  expect(mockCreateInstant).not.toHaveBeenCalled();
  expect(mockProcessSale).not.toHaveBeenCalled();
  expect(mockSync).not.toHaveBeenCalled();
});

test('an issued invoice books nothing twice', async () => {
  mockGetInvoice.mockResolvedValue({
    status: true,
    data: invoice({ status: 'unpaid', sale_id: new ObjectId(SALE), sale_number: 'S000042' }),
  });
  const r = await booking.issueInvoice(INVOICE, ctx);
  expect(r.status).toBe(true);
  expect(r.data.already).toBe(true);
  expect(mockProcessSale).not.toHaveBeenCalled();
  expect(mockSync).toHaveBeenCalled();
});

test.each(['busy', 'declined', 'currency', 'unknown', 'displaced', 'unavailable'])(
  'an unpaid issue with %s credit creates no instant items or sale',
  async (reason) => {
    if (reason === 'busy') mockClaim.mockResolvedValue(null);
    if (reason === 'declined') mockLimit.mockResolvedValue({ allowed: false });
    if (reason === 'currency')
      mockLimit.mockResolvedValue({
        allowed: false,
        code: 'CREDIT_CURRENCY_REVIEW',
        error: 'Check outstanding bills.',
      });
    if (reason === 'unknown') mockLimit.mockResolvedValue(null);
    if (reason === 'displaced') mockPosting.mockResolvedValue(false);
    if (reason === 'unavailable') mockLimit.mockRejectedValue(new Error('offline'));
    const result = await booking.issueInvoice(INVOICE, ctx);
    expect(result.status).toBe(false);
    if (reason === 'declined') expect(result.code).toBe('CREDIT_LIMIT');
    if (reason === 'currency') expect(result.code).toBe('CREDIT_CURRENCY_REVIEW');
    expect(mockClaim).toHaveBeenCalledWith(CUSTOMER, BRANCH);
    expect(mockRelease).toHaveBeenCalledTimes(reason === 'busy' ? 0 : 1);
    expect(mockCreateInstant).not.toHaveBeenCalled();
    expect(mockProcessSale).not.toHaveBeenCalled();
  }
);

test.each([-0.2, 0.2])(
  'counter rounding %s remains separate from items and discounts',
  async (amount) => {
    const at = '2026-01-01T00:00:00Z';
    const adjustment = {
      name: 'Rounding',
      source: 'rounding',
      computed: Math.abs(amount),
      sign: Math.sign(amount),
    };
    const doc = invoice({
      counter_revision: 'reviewed',
      updated_date: new Date(at),
      charges: [...invoice().charges, adjustment],
    });
    mockGetInvoice.mockResolvedValue({ status: true, data: doc });
    const review = { at, total: doc.total, rounding: amount };
    const disabled = await booking.issueInvoice(INVOICE, ctx, { review });
    expect(disabled.code).toBe('INVOICE_TOTAL');
    expect(mockClaim).not.toHaveBeenCalled();
    mockEnrich.mockImplementation(async (c) => ({ ...c, roundOff: true }));
    await booking.issueInvoice(INVOICE, ctx, { review });
    const [payload, , , context] = mockProcessSale.mock.calls[0];
    expect(context.invoiceRounding).toBe(amount);
    expect(payload.extra_discount).toBe(20);
    expect(payload.items).toHaveLength(3);
  }
);

test.each([
  ['currency', 'USD', 2, true, 188],
  ['precision', 'INR', 3, true, 188],
  ['rounding setting', 'INR', 2, false, 188],
  ['unrounded total', 'INR', 2, true, 188.2],
  ['unknown currency', '', 2, true, 188],
])(
  'Classic issue refuses a change in %s before credit, stock or instant items',
  async (_, currencyCode, currencyDigits, classic_round_off, total) => {
    mockEnrich.mockImplementation(async (c) => ({
      ...c,
      roundOff: true,
      branchSettings: { currency: '₹' },
    }));
    mockGetInvoice.mockResolvedValue({
      status: true,
      data: invoice({
        classic_revision: 'original',
        currencyCode,
        currencyDigits,
        classic_round_off,
        total,
      }),
    });
    const result = await booking.issueInvoice(INVOICE, ctx);
    expect(result.code).toBe('INVOICE_TOTAL');
    expect(mockClaim).not.toHaveBeenCalled();
    expect(mockCreateInstant).not.toHaveBeenCalled();
    expect(mockProcessSale).not.toHaveBeenCalled();
  }
);

test('a reviewed total cannot silently change with branch rounding', async () => {
  const at = '2026-01-01T00:00:00Z';
  mockEnrich.mockImplementation(async (c) => ({ ...c, roundOff: true }));
  mockGetInvoice.mockResolvedValue({
    status: true,
    data: invoice({ total: 700.45, updated_date: new Date(at) }),
  });
  const result = await booking.issueInvoice(INVOICE, ctx, { review: { at, total: 700.45 } });
  expect(result.code).toBe('INVOICE_TOTAL');
  expect(mockClaim).not.toHaveBeenCalled();
  expect(mockProcessSale).not.toHaveBeenCalled();
});

test('a failed sale releases the customer credit claim', async () => {
  mockProcessSale.mockRejectedValueOnce(new Error('interrupted'));
  await expect(booking.issueInvoice(INVOICE, ctx)).rejects.toThrow('interrupted');
  expect(mockLimit).toHaveBeenCalledWith(CUSTOMER, 700, BRANCH);
  expect(mockPosting).toHaveBeenCalledTimes(1);
  expect(mockRelease).toHaveBeenCalledTimes(1);
});

test('only a draft can be issued', async () => {
  mockGetInvoice.mockResolvedValue({ status: true, data: invoice({ status: 'cancelled' }) });
  const r = await booking.issueInvoice(INVOICE, ctx);
  expect(r.status).toBe(false);
  expect(mockProcessSale).not.toHaveBeenCalled();
});

test("the engine's refusal is the caller's answer - nothing is half booked", async () => {
  mockProcessSale.mockResolvedValue({ status: false, message: 'Item Removed' });
  const r = await booking.issueInvoice(INVOICE, ctx);
  expect(r.status).toBe(false);
  expect(r.message).toBe('Item Removed');
  expect(mockSync).not.toHaveBeenCalled();
});

test('discount fields: percent stays percent, an amount is spread per unit', () => {
  expect(booking.discountFields({ qty: 4, discount: { type: 'percent', value: 12.5 } })).toEqual({
    amount: 0,
    percent: 12.5,
  });
  expect(booking.discountFields({ qty: 4, discount: { type: 'amount', value: 10 } })).toEqual({
    amount: 2.5,
    percent: 0,
  });
  expect(booking.discountFields({ qty: 4 })).toEqual({ amount: 0, percent: 0 });
});

test('an invoice originating from a markup quote books the final unit price', async () => {
  mockGetInvoice.mockResolvedValue({
    status: true,
    data: invoice({
      items: [
        {
          kind: 'item',
          item_id: ITEM,
          item_name: 'Rice',
          qty: 2,
          unit_price: 120,
          discount: null,
          tax_value: 18,
          tax_type: 'exclusive',
          line_total: 283.2,
        },
      ],
      charges: [],
      discount: null,
      subtotal: 283.2,
      total: 283.2,
      tax_total: 43.2,
    }),
  });
  expect((await booking.issueInvoice(INVOICE, ctx)).status).toBe(true);
  const payload = mockProcessSale.mock.calls[0][0];
  expect(payload.items[0]).toMatchObject({
    sale_inline_item_price: 120,
    item_quantity: 2,
    sale_inline_discount_value: 0,
    tax: 18,
  });
  expect(payload.tax).toBe(43.2);
});

test('booking checks customer visibility before creating any instant items', async () => {
  collections.customers.findOne.mockResolvedValueOnce(null);
  const result = await booking.issueInvoice(INVOICE, ctx);
  expect(result.status).toBe(false);
  expect(collections.customers.findOne).toHaveBeenCalledWith({
    _id: new ObjectId(CUSTOMER),
    license: new ObjectId(LICENSE),
    is_deleted: { $ne: true },
    $and: [
      {
        $or: [
          { 'branch_access.branch_id': new ObjectId(BRANCH) },
          { branch_id: new ObjectId(BRANCH) },
        ],
      },
    ],
  });
  expect(mockCreateInstant).not.toHaveBeenCalled();
  expect(mockProcessSale).not.toHaveBeenCalled();
});
