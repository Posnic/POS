/** @jest-environment ./tests/native-mongo-environment.cjs */
jest.mock('mongodb', () => global.nativeMongoDriver);

jest.mock('../../../src/services/desktop-submission', () => ({
  prepare: jest.fn(async () => null),
  lookup: jest.fn(async () => null),
}));
// ─── Mocks (must be declared before requires) ─────────────────────────────────

const mockItemRepositoryInstance = {
  findItemById: jest.fn(),
  findStockForSale: jest.fn(),
  updateStock: jest.fn(),
  deductStockIfAvailable: jest.fn(),
};
jest.mock('../../../src/repositories/item.repository', () =>
  jest.fn(() => mockItemRepositoryInstance)
);

const mockCustomerRepositoryInstance = { findById: jest.fn() };
jest.mock('../../../src/repositories/customer.repository', () =>
  jest.fn(() => mockCustomerRepositoryInstance)
);

const mockRegisterRepositoryInstance = {
  reserveCheckout: jest.fn(),
  checkParkedAttempt: jest.fn(),
  beginParkedCheckout: jest.fn(),
  addSaleRegisterEntry: jest.fn(),
  updateSaleRegisterEntry: jest.fn(),
  validateSessionOwner: jest.fn(),
};
jest.mock('../../../src/repositories/register.repository', () =>
  jest.fn(() => mockRegisterRepositoryInstance)
);

const mockStockLogsRepositoryInstance = { createStockLog: jest.fn() };
jest.mock('../../../src/repositories/stock-log.repository', () =>
  jest.fn(() => mockStockLogsRepositoryInstance)
);

jest.mock('../../../src/repositories/branch.repository', () => ({
  findById: jest.fn(),
}));

// Billing outlets imports this repository even for ordinary counter sales.
// Keep it isolated from the BaseModel stub used by this service suite.
jest.mock('../../../src/repositories/settings.repository', () => jest.fn());

jest.mock('../../../src/repositories/sale.repository', () => ({
  create: jest.fn(),
  createSaleUnique: jest.fn(),
  buildSalesId: jest.fn(),
  buildDocNumber: jest.fn(),
  generateSalesIdForBranch: jest.fn(),
  deviceTag: jest.fn(),
  getById: jest.fn(),
  save: jest.fn(),
  aggregate: jest.fn(),
  find: jest.fn(),
  paginate: jest.fn(),
  getLegacyDetails: jest.fn(),
  deleteSales: jest.fn(),
  getLastSaleForBranch: jest.fn(),
  nextSalesNumberForBranch: jest.fn(),
  updateWalletAmount: jest.fn(),
}));

jest.mock('../../../src/models/base.model', () => ({
  getDb: jest.fn(),
  currentBranch: null,
  license: null,
  loggedUser: null,
}));

jest.mock('../../../src/models/sale.model', () => function FakeSale() {});

// ─── Requires ─────────────────────────────────────────────────────────────────

const salesRepository = require('../../../src/repositories/sale.repository');
const branchesRepository = require('../../../src/repositories/branch.repository');
const BaseModel = require('../../../src/models/base.model');
const salesService = require('../../../src/services/sale.service');

test('day-end table breakdown retains card and split payment source fields', async () => {
  salesRepository.aggregate.mockResolvedValue([]);
  salesRepository.find.mockImplementation(async (_match, projection) => {
    const row = {
      table_number: 'T1',
      sales_total: 100,
      multi_payment: { Cash: 25, Card: 75 },
      payment_mode: 'Cash,Card',
      payments: [],
    };
    return [
      Object.fromEntries(
        Object.entries(row).filter(([key]) => projection.split(' ').includes(key))
      ),
    ];
  });
  const result = await salesService.getDailySalesReportAggregates({
    match: {},
    cancellationMatch: {},
  });
  expect(result.salesPayments[0].multi_payment).toEqual({ Cash: 25, Card: 75 });
  expect(result.salesPayments[0].payment_mode).toBe('Cash,Card');
});
const { ERROR_MESSAGES } = require('../../../src/constants/sales.constants');
const { NotFoundError, BadRequestError } = require('../../../src/utils/appError');
const { PAYMENT_STATUS, SALE_STATUS } = require('../../../src/constants');
const { KOT_EVENT } = require('../../../src/helpers/kot-notify');

// ─── Helpers ──────────────────────────────────────────────────────────────────

const BRANCH_ID = '64f8f2f4c2b9c0a1e4b12345';
const LICENSE_ID = '64f8f2f4c2b9c0a1e4b67890';
const USER_ID = '64f8f2f4c2b9c0a1e4b99999';
const ITEM_ID = '64f8f2f4c2b9c0a1e4b11111';

const makeContext = (overrides = {}) => ({
  branchId: BRANCH_ID,
  licenseId: LICENSE_ID,
  userId: USER_ID,
  userName: 'tester',
  salesPrefix: 'INV',
  stockManagement: true,
  branchSettings: {},
  ...overrides,
});

const makeItemDoc = (overrides = {}) => ({
  _id: { toString: () => ITEM_ID },
  name: 'Test Item',
  itemid: 'SKU001',
  selling_price: 100,
  available_quantity: 50,
  track_inventory: true,
  negative_stock: false,
  tax: 0,
  discount_amount: 0,
  discount_percentage: 0,
  ...overrides,
});

const makeItemPayload = (overrides = {}) => ({
  item_id: ITEM_ID,
  item_quantity: '2',
  item_price_total: '100',
  ...overrides,
});

const makeSaleData = (overrides = {}) => ({
  sales_total: '200',
  payment_mode: 'Cash',
  customer_id: '64f8f2f4c2b9c0a1e4b22222',
  customer_name: 'John Doe',
  customer_phone: '9999999999',
  items: [makeItemPayload()],
  ...overrides,
});

// ─── Test Suites ──────────────────────────────────────────────────────────────

describe('SalesService', () => {
  let consoleErrorSpy;
  let consoleLogSpy;
  let consoleWarnSpy;
  let kotNotifications;
  let onKotReady;

  beforeEach(() => {
    jest.clearAllMocks();
    mockItemRepositoryInstance.findStockForSale.mockResolvedValue(
      new Map([[ITEM_ID, makeItemDoc()]])
    );
    // Use a known outlet without Captain or tills unless the case configures them.
    branchesRepository.findById.mockResolvedValue({
      _id: BRANCH_ID,
      license: LICENSE_ID,
      module_captain_enable: false,
      register: [],
    });
    kotNotifications = [];
    onKotReady = (event) => kotNotifications.push(event);
    process.on(KOT_EVENT, onKotReady);
    consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    consoleLogSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    consoleWarnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    salesRepository.getLastSaleForBranch.mockResolvedValue(null);
    salesRepository.nextSalesNumberForBranch.mockResolvedValue(1);
    salesRepository.create.mockResolvedValue({ _id: 'newSaleId' });
    // Each till stamps its own code into the bill number; here that code is
    // "TEST". createSaleUnique delegates to create so create-call assertions
    // still hold.
    salesRepository.deviceTag.mockResolvedValue('TEST');
    salesRepository.buildSalesId.mockImplementation(
      async (prefix, n) => `${prefix}-TEST-${String(n).padStart(6, '0')}`
    );
    // No branch/device codes in the unit context, so buildDocNumber returns the
    // till-tagged fallback - the same shape the assertions already expect.
    salesRepository.buildDocNumber.mockImplementation(
      async (type, branchId, n, opts) =>
        `${(opts && opts.fallbackPrefix) || 'INV'}-TEST-${String(n).padStart(6, '0')}`
    );
    /*
     * The service asks for the WHOLE number now, not for a count it then
     * formats itself. The counter and the format have to move together: they
     * are shared with the customer's own ordering page, and a shop numbering
     * by financial year would otherwise have had the year on one and not the
     * other while both drew on one counter. The number still comes from the
     * counter mock, so the assertions below still say what they said.
     */
    salesRepository.generateSalesIdForBranch.mockImplementation(async (branchId, opts) => {
      const n = await salesRepository.nextSalesNumberForBranch(branchId);
      return `${(opts && opts.fallbackPrefix) || 'INV'}-TEST-${String(n).padStart(6, '0')}`;
    });
    salesRepository.createSaleUnique.mockImplementation((data) => salesRepository.create(data));
    salesRepository.save.mockResolvedValue({ _id: 'savedId' });
    mockCustomerRepositoryInstance.findById.mockResolvedValue({ balance: 0 });
    mockItemRepositoryInstance.updateStock.mockResolvedValue({});
    mockItemRepositoryInstance.deductStockIfAvailable.mockImplementation(
      async (itemId, quantity) => ({
        _id: itemId,
        available_quantity: 50 - Number(quantity),
      })
    );
    mockStockLogsRepositoryInstance.createStockLog.mockResolvedValue({ status: true });
    mockRegisterRepositoryInstance.reserveCheckout.mockResolvedValue({
      finish: jest.fn(),
      cancel: jest.fn(),
    });
    mockRegisterRepositoryInstance.addSaleRegisterEntry.mockResolvedValue({});
    mockRegisterRepositoryInstance.validateSessionOwner.mockResolvedValue({ status: true });
  });

  test.each([
    ['Add', { currency: 'USD', digits: 2 }, true],
    ['Add', { currency: 'INR', digits: 0 }, true],
    ['Add', undefined, true],
    ['Add', { currency: 'USD', digits: 2 }, false],
    ['Hold', { currency: 'INR', digits: 3 }, false],
  ])(
    'refuses a stale %s currency snapshot %j before writing (credit %s)',
    async (process, money, credit) => {
      const context = makeContext({ counterCheckout: true, branchSettings: { currency: 'INR' } });
      const data = makeSaleData({
        counter_money: money,
        ...(credit ? { counter_credit: true, partial_check: true, partial_balance: 50 } : {}),
        idempotencyKey: 'unit-review',
      });
      const result = await salesService.processSale(data, '', process, context);
      expect(result.status).toBe(false);
      expect(result.data).toEqual({
        submission_outcome: 'not_saved',
        request_id: 'unit-review',
        code: 'currency_review',
      });
      expect(salesRepository.create).not.toHaveBeenCalled();
      expect(mockItemRepositoryInstance.deductStockIfAvailable).not.toHaveBeenCalled();
      expect(mockRegisterRepositoryInstance.reserveCheckout).not.toHaveBeenCalled();
    }
  );

  test('a reviewed zero sale rejects a changed basket before stock or receipt allocation', async () => {
    mockItemRepositoryInstance.findItemById.mockResolvedValue(makeItemDoc());
    const context = makeContext({ counterCheckout: true });
    const data = makeSaleData({
      customer_id: '',
      extra_discount_type: 'percent',
      extra_discount: 100,
      sales_total: 0,
      multi_payment: { Cash: 0 },
      idempotencyKey: 'zero-review',
    });
    const preview = await salesService.previewSale(data, context);
    const revision = preview.data.zeroDueReview;
    expect(revision).toEqual(expect.any(String));
    for (const changes of [
      { items: [makeItemPayload({ item_quantity: '1' })] },
      { extra_discount: 99 },
      { sales_total: 1 },
      { zero_due_review: 'stale' },
    ]) {
      const result = await salesService.processSale(
        { ...data, zero_due_review: revision, ...changes },
        '',
        'Add',
        context
      );
      expect(result.status).toBe(false);
      expect(result.data).toMatchObject({ submission_outcome: 'not_saved', code: 'amount_review' });
    }
    expect(salesRepository.generateSalesIdForBranch).not.toHaveBeenCalled();
    expect(mockItemRepositoryInstance.deductStockIfAvailable).not.toHaveBeenCalled();
    expect(salesRepository.create).not.toHaveBeenCalled();
    const result = await salesService.processSale(
      { ...data, zero_due_review: revision },
      '',
      'Add',
      context
    );
    expect(result.status).toBe(true);
    expect(result.data.drawerSale).toBeUndefined();
    expect(salesRepository.create).toHaveBeenCalledTimes(1);
    expect(mockItemRepositoryInstance.deductStockIfAvailable).toHaveBeenCalledTimes(1);
  });

  test('log the tracked item from the atomic deduction even if its barcode changes later', async () => {
    const repo = mockItemRepositoryInstance;
    repo.findItemById.mockResolvedValue(makeItemDoc({ barcode_id: 'earlier' }));
    repo.deductStockIfAvailable.mockResolvedValueOnce({
      _id: ITEM_ID,
      available_quantity: 38,
      track_inventory: true,
      barcode_id: 'at-deduction',
    });
    const result = await salesService.processSale(makeSaleData(), '', 'Add', makeContext());
    expect(result.status).toBe(true);
    expect(repo.findItemById).toHaveBeenCalledTimes(2);
    expect(repo.findItemById).toHaveBeenLastCalledWith(ITEM_ID, { stockOnly: true });
    expect(repo.findStockForSale).not.toHaveBeenCalled();
    expect(repo.deductStockIfAvailable).toHaveBeenCalledTimes(1);
    expect(repo.updateStock).not.toHaveBeenCalled();
    expect(mockStockLogsRepositoryInstance.createStockLog).toHaveBeenCalledWith(
      expect.objectContaining({
        item_barcode_id: 'at-deduction',
        opening_balance: 40,
        closing_balance: 38,
      })
    );
  });

  test('new counter sale saves the configured quote, ignoring client supplied text', async () => {
    mockItemRepositoryInstance.findItemById.mockResolvedValue(makeItemDoc());
    const result = await salesService.processSale(
      makeSaleData({
        receipt_quote: { text: 'Client cannot install this' },
        multi_payment: { Cash: 200 },
      }),
      '',
      'Add',
      makeContext({
        branchSettings: {
          receipt_designs: {
            quoteFooter: { source: 'custom', order: 'sequential', quotes: ['First', 'Second'] },
          },
        },
      })
    );
    expect(result.status).toBe(true);
    expect(salesRepository.create.mock.calls[0][0].receipt_quote).toMatchObject({
      source: 'custom',
      text: 'First',
    });
  });

  test('fresh inclusive quick item completes at the entered total without an override permission', async () => {
    mockItemRepositoryInstance.findItemById.mockResolvedValue(
      makeItemDoc({
        item_status: 'instant',
        selling_price: 70,
        tax: 5,
        tax_type: 'inclusive',
        track_inventory: false,
        negative_stock: true,
      })
    );
    const result = await salesService.processSale(
      makeSaleData({
        sales_total: '70',
        multi_payment: { Cash: 70 },
        items: [
          makeItemPayload({
            item_quantity: '1',
            item_price_total: '70',
            sale_inline_item_price: '70',
            tax: 5,
            tax_type: 'inclusive',
          }),
        ],
      }),
      '',
      'Add',
      makeContext({ allowCounterPriceOverride: false })
    );
    expect(result.status).toBe(true);
    expect(salesRepository.create.mock.calls[0][0].items[0].pricing).toMatchObject({
      source: 'quick_item',
      selling_price: 70,
      tax_type: 'inclusive',
    });
  });

  test('ten feet prices in feet but atomically reserves 3.048 metres', async () => {
    mockItemRepositoryInstance.findItemById.mockResolvedValue(
      makeItemDoc({
        unit: 'm',
        selling_price: 100,
        available_quantity: 4,
        selling_units: [{ unit: 'ft', factor: 0.3048, price: 32 }],
      })
    );
    const result = await salesService.processSale(
      makeSaleData({
        sales_total: '320',
        multi_payment: { Cash: 320 },
        items: [makeItemPayload({ item_quantity: '10', item_price_total: '32', item_unit: 'ft' })],
      }),
      '',
      'Add',
      makeContext()
    );
    expect(result.status).toBe(true);
    expect(mockItemRepositoryInstance.deductStockIfAvailable.mock.calls[0][1]).toBe(3.048);
    expect(salesRepository.create.mock.calls[0][0].items[0]).toMatchObject({
      item_quantity: 10,
      item_unit: 'ft',
      item_price: 32,
      unit_conversion: { factor: 0.3048, base_unit: 'm', unit: 'ft' },
    });
    expect(mockStockLogsRepositoryInstance.createStockLog.mock.calls[0][0].item_quantity).toBe(
      3.048
    );
  });

  test('one full length and loose feet share one atomic base-stock reservation', async () => {
    mockItemRepositoryInstance.findItemById.mockResolvedValue(
      makeItemDoc({
        unit: 'm',
        selling_price: 100,
        available_quantity: 20,
        selling_units: [
          { unit: 'ft', factor: 0.3048, price: 32 },
          { unit: 'length', factor: 6, price: 550 },
        ],
      })
    );
    const result = await salesService.processSale(
      makeSaleData({
        multi_payment: { Cash: 870 },
        items: [
          makeItemPayload({
            line_id: 'pipe-length',
            item_unit: 'length',
            item_quantity: '1',
            item_price_total: '550',
          }),
          makeItemPayload({
            line_id: 'pipe-feet',
            item_unit: 'ft',
            item_quantity: '10',
            item_price_total: '32',
          }),
        ],
      }),
      '',
      'Add',
      makeContext()
    );
    expect(result.status).toBe(true);
    expect(mockItemRepositoryInstance.deductStockIfAvailable).toHaveBeenCalledTimes(1);
    expect(mockItemRepositoryInstance.deductStockIfAvailable.mock.calls[0][1]).toBeCloseTo(
      9.048,
      9
    );
    const lines = salesRepository.create.mock.calls[0][0].items;
    expect(
      lines.map((line) => [line.line_id, line.item_unit, line.unit_conversion.factor])
    ).toEqual([
      ['pipe-length', 'length', 6],
      ['pipe-feet', 'ft', 0.3048],
    ]);
    const logs = mockStockLogsRepositoryInstance.createStockLog.mock.calls.map(([log]) => log);
    expect(logs).toHaveLength(2);
    expect(logs[0].opening_balance - logs[0].closing_balance).toBeCloseTo(6, 9);
    expect(logs[1].opening_balance).toBeCloseTo(logs[0].closing_balance, 9);
    expect(logs[1].opening_balance - logs[1].closing_balance).toBeCloseTo(3.048, 9);
  });

  test('a missing item in the fresh basket read stops all deductions before insertion', async () => {
    const second = '64f8f2f4c2b9c0a1e4b11112';
    const repo = mockItemRepositoryInstance;
    repo.findItemById
      .mockResolvedValueOnce(makeItemDoc())
      .mockResolvedValueOnce(makeItemDoc({ _id: second }));
    const result = await salesService.processSale(
      makeSaleData({
        items: [makeItemPayload(), makeItemPayload({ item_id: second })],
        sales_total: '400',
      }),
      '',
      'Add',
      makeContext()
    );
    expect(repo.findStockForSale).toHaveBeenCalledWith([ITEM_ID, second]);
    expect(result.stockRejected).toBe(true);
    expect(repo.deductStockIfAvailable).not.toHaveBeenCalled();
    expect(salesRepository.create).not.toHaveBeenCalled();
  });

  test('mixed units without distinct line identities cannot reserve stock', async () => {
    const result = await salesService.processSale(
      makeSaleData({
        items: [makeItemPayload({ item_unit: 'm' }), makeItemPayload({ item_unit: 'ft' })],
      }),
      '',
      'Add',
      makeContext()
    );
    expect(result.status).toBe(false);
    expect(mockItemRepositoryInstance.deductStockIfAvailable).not.toHaveBeenCalled();
  });

  test.each([
    ['', undefined, '', false],
    ['64f8f2f4c2b9c0a1e4b22222', '', '', false],
    ['64f8f2f4c2b9c0a1e4b22222', '33', '', false],
    ['64f8f2f4c2b9c0a1e4b22222', ' tamil nadu ', '', false],
    ['64f8f2f4c2b9c0a1e4b22222', 'Karnataka', '', true],
    ['64f8f2f4c2b9c0a1e4b22222', '29', '', true],
    ['64f8f2f4c2b9c0a1e4b22222', '29', '64f8f2f4c2b9c0a1e4b22222', true],
  ])(
    'saves GST by customer state (%s, %s, default %s)',
    async (customer_id, customer_state, default_customer, inter) => {
      mockItemRepositoryInstance.findItemById.mockResolvedValue(
        makeItemDoc({ selling_price: 100, tax: 18, tax_type: 'exclusive' })
      );
      const result = await salesService.processSale(
        makeSaleData({
          customer_id,
          customer_state,
          sales_total: '236',
          multi_payment: { Cash: 236 },
        }),
        '',
        'Add',
        makeContext({
          branchState: 'Tamil Nadu',
          branchSettings: { sortname: 'IN', indian_gst: 'gst_on', default_customer },
        })
      );
      expect(result.status).toBe(true);
      const saved = salesRepository.create.mock.calls[0][0];
      expect(saved.items[0].igst_tax).toBe(inter ? 36 : 0);
      expect(saved.items[0].cgst_tax).toBe(inter ? 0 : 18);
      expect(saved.items[0].sgst_tax).toBe(inter ? 0 : 18);
      expect(saved.items[0].tax_components.map((component) => component.name)).toEqual(
        inter ? ['IGST'] : ['CGST', 'SGST']
      );
      if (!customer_state) expect(saved.customer_state).toBe('Tamil Nadu');
    }
  );

  afterEach(() => {
    process.removeListener(KOT_EVENT, onKotReady);
    consoleErrorSpy.mockRestore();
    consoleLogSpy.mockRestore();
    consoleWarnSpy.mockRestore();
  });

  describe('fixed-price admission', () => {
    test.each([true, false])(
      'sale-only cart price respects host permission (%s)',
      async (allowed) => {
        const item = makeItemDoc();
        mockItemRepositoryInstance.findItemById.mockResolvedValue(item);
        const result = await salesService.processSale(
          makeSaleData({
            items: [makeItemPayload({ sale_inline_item_price: '70' })],
            sales_total: '140',
            allowCounterPriceOverride: true,
          }),
          '',
          'Add',
          makeContext({ allowCounterPriceOverride: allowed })
        );
        expect(result.status).toBe(allowed);
        expect(item.selling_price).toBe(100);
        if (allowed) {
          const saved = salesRepository.create.mock.calls[0][0];
          expect(saved.items[0].pricing).toMatchObject({
            selling_price: 70,
            catalogue_price: 100,
            source: 'counter_override',
          });
        } else {
          expect(salesRepository.create).not.toHaveBeenCalled();
        }
      }
    );

    test.each(['undefined', 'null', '', '  ', null, undefined])(
      'desktop missing inline override %j uses and validates the selling-price field',
      async (inline) => {
        mockItemRepositoryInstance.findItemById.mockResolvedValue(makeItemDoc());
        const result = await salesService.processSale(
          makeSaleData({ items: [makeItemPayload({ sale_inline_item_price: inline })] }),
          '',
          'Add',
          makeContext()
        );
        expect(result.status).toBe(true);
        expect(salesRepository.create.mock.calls[0][0]).toMatchObject({ sales_total: 200 });
        salesRepository.create.mockClear();
        const invalid = await salesService.processSale(
          makeSaleData({
            items: [makeItemPayload({ sale_inline_item_price: inline, item_price_total: '105' })],
          }),
          '',
          'Add',
          makeContext()
        );
        expect(invalid).toMatchObject({ status: false, data: { state: 'item_price_mismatch' } });
        expect(salesRepository.create).not.toHaveBeenCalled();
      }
    );
    test('the four-item inclusive retail checkout accepts the original legacy retry payload', async () => {
      const prices = [65, 85, 35, 38];
      prices.forEach((selling_price) =>
        mockItemRepositoryInstance.findItemById.mockResolvedValueOnce(
          makeItemDoc({ selling_price, tax: 0.25, tax_type: 'inclusive' })
        )
      );
      const result = await salesService.processSale(
        makeSaleData({
          sales_total: '223',
          multi_payment: { Cash: 223 },
          items: prices.map((price) =>
            makeItemPayload({
              item_quantity: '1',
              sale_inline_item_price: 'undefined',
              item_price_total: String(price),
            })
          ),
        }),
        '',
        'Add',
        makeContext()
      );
      expect(result.status).toBe(true);
      const saved = salesRepository.create.mock.calls[0][0];
      expect(saved.sales_total).toBe(223);
      expect(saved.total).toBe(saved.sales_total);
      expect(saved.subtotal).toBe(saved.sales_sub_total);
      expect(saved.items_total).toBe(saved.sales_total);
      expect(saved.items.map((line) => line.pricing.selling_price)).toEqual(prices);
    });
    test.each([
      [{ item_price_total: '47.25' }, 'item_price_mismatch'],
      [{ item_price_total: '45', tax: 18 }, 'item_tax_mismatch'],
      [{ item_price_total: '45', tax: 5, tax_type: 'inclusive' }, 'item_tax_mismatch'],
    ])('rejects a forged price or tax before sale and stock writes: %j', async (payload, state) => {
      mockItemRepositoryInstance.findItemById.mockResolvedValue(
        makeItemDoc({ selling_price: 45, tax: 5, tax_type: 'exclusive' })
      );
      const result = await salesService.processSale(
        makeSaleData({ items: [makeItemPayload(payload)] }),
        '',
        'Add',
        makeContext()
      );
      expect(result).toMatchObject({ status: false, data: { state } });
      expect(salesRepository.create).not.toHaveBeenCalled();
      expect(salesRepository.save).not.toHaveBeenCalled();
      expect(mockItemRepositoryInstance.deductStockIfAvailable).not.toHaveBeenCalled();
      expect(mockItemRepositoryInstance.updateStock).not.toHaveBeenCalled();
    });
  });

  test('name-only customers save a bill snapshot without a customer record', async () => {
    mockItemRepositoryInstance.findItemById.mockResolvedValue(makeItemDoc());
    const result = await salesService.processSale(
      makeSaleData({ customer_id: '', customer_name: 'Bharat visitor', customer_email: '' }),
      '',
      'Add',
      makeContext()
    );
    expect(result.status).toBe(true);
    expect(salesRepository.create.mock.calls[0][0]).toMatchObject({
      customer_id: null,
      customer_name: 'Bharat visitor',
      customer_email: '',
    });
    expect(mockCustomerRepositoryInstance.findById).not.toHaveBeenCalled();
  });

  test('auto-create is finalized only after a successful sale write', async () => {
    const helper = require('../../../src/services/sale-customer');
    const id = new (require('mongodb').ObjectId)();
    const plan = jest.spyOn(helper, 'plan').mockResolvedValue({ id, pending: true });
    const finish = jest.spyOn(helper, 'finish').mockResolvedValue();
    try {
      mockItemRepositoryInstance.findItemById.mockResolvedValue(makeItemDoc());
      const result = await salesService.processSale(
        makeSaleData({ customer_id: '', create_customer_on_save: true }),
        '',
        'Add',
        makeContext()
      );
      expect(result.status).toBe(true);
      expect(salesRepository.create.mock.calls[0][0].customer_creation_pending).toBe(true);
      expect(String(salesRepository.create.mock.calls[0][0].customer_id)).toBe(String(id));
      expect(finish.mock.invocationCallOrder[0]).toBeGreaterThan(
        salesRepository.create.mock.invocationCallOrder[0]
      );
    } finally {
      plan.mockRestore();
      finish.mockRestore();
    }
  });
  test('a rejected sale never materializes the planned customer', async () => {
    const helper = require('../../../src/services/sale-customer');
    const plan = jest
      .spyOn(helper, 'plan')
      .mockResolvedValue({ id: new (require('mongodb').ObjectId)(), pending: true });
    const finish = jest.spyOn(helper, 'finish').mockResolvedValue();
    try {
      mockItemRepositoryInstance.findItemById.mockResolvedValue(null);
      const result = await salesService.processSale(
        makeSaleData({ customer_id: '', create_customer_on_save: true }),
        '',
        'Add',
        makeContext()
      );
      expect(result.status).toBe(false);
      expect(finish).not.toHaveBeenCalled();
    } finally {
      plan.mockRestore();
      finish.mockRestore();
    }
  });
  test('delivery state overrides customer state for GST without changing the customer snapshot', async () => {
    mockItemRepositoryInstance.findItemById.mockResolvedValue(
      makeItemDoc({ tax: 18, tax_type: 'exclusive' })
    );
    const result = await salesService.processSale(
      makeSaleData({
        customer_state: 'Tamil Nadu',
        place_of_supply: 'Karnataka',
        sales_total: '236',
        multi_payment: { Cash: 236 },
      }),
      '',
      'Add',
      makeContext({
        branchState: 'Tamil Nadu',
        branchSettings: { sortname: 'IN', indian_gst: 'gst_on' },
      })
    );
    expect(result.status).toBe(true);
    const saved = salesRepository.create.mock.calls[0][0];
    expect(saved.items[0].igst_tax).toBe(36);
    expect(saved.customer_state).toBe('Tamil Nadu');
    expect(saved.place_of_supply).toBe('Karnataka');
  });
  test('name-only customers cannot create a credit account implicitly', async () => {
    const result = await salesService.processSale(
      makeSaleData({ customer_id: '', customer_name: 'Visitor', partial_check: 'true' }),
      '',
      'Add',
      makeContext()
    );
    expect(result.status).toBe(false);
    expect(salesRepository.create).not.toHaveBeenCalled();
  });

  describe('tax-inclusive full-payment integrity', () => {
    const taxableSale = (multi_payment, overrides = {}) =>
      makeSaleData({
        sales_total: '262.50',
        payment_mode: 'Upi',
        multi_payment,
        items: [makeItemPayload({ item_quantity: '1', item_price_total: '250', tax: 5 })],
        ...overrides,
      });
    beforeEach(() => {
      mockItemRepositoryInstance.findItemById.mockResolvedValue(
        makeItemDoc({ selling_price: 250, tax: 5, tax_type: 'exclusive' })
      );
    });
    test.each([250, 260, 262, 263])(
      'refuses %s against a 262.50 bill before any stock or sale write',
      async (amount) => {
        const result = await salesService.processSale(
          taxableSale({ Upi: amount }, { idempotencyKey: 'rejected-payment-request' }),
          '',
          'Add',
          makeContext()
        );
        expect(result.status).toBe(false);
        expect(result.message).toMatch(/Payment total.*262.50/);
        expect(result.data).toEqual({
          submission_outcome: 'not_saved',
          request_id: 'rejected-payment-request',
        });
        expect(salesRepository.create).not.toHaveBeenCalled();
        expect(mockItemRepositoryInstance.deductStockIfAvailable).not.toHaveBeenCalled();
        expect(mockRegisterRepositoryInstance.addSaleRegisterEntry).not.toHaveBeenCalled();
      }
    );
    test.each([{ Upi: 262.5 }, { Cash: 100, Upi: 162.5 }, [{ method: 'Upi', amount: 262.5 }]])(
      'accepts the exact full tender %j',
      async (payments) => {
        const result = await salesService.processSale(
          taxableSale(payments),
          '',
          'Add',
          makeContext()
        );
        expect(result.status).toBe(true);
        expect(salesRepository.create.mock.calls[0][0]).toMatchObject({
          sales_total: 262.5,
          payment_status: 'Paid',
          multi_payment: payments,
        });
      }
    );
    test('does not convert an explicit partial payment into a full payment', async () => {
      BaseModel.getDb.mockResolvedValue({
        collection: () => ({ insertOne: jest.fn().mockResolvedValue({}) }),
      });
      const result = await salesService.processSale(
        taxableSale({ Upi: 100 }, { partial_check: 'true', partial_balance: '100' }),
        '',
        'Add',
        makeContext()
      );
      expect(result.status).toBe(true);
      expect(salesRepository.create.mock.calls[0][0]).toMatchObject({
        payment_status: 'Partialy Paid',
        payment_pending: 162.5,
      });
    });
    test('a partial flag cannot hide an incorrect full tender', async () => {
      const result = await salesService.processSale(
        taxableSale({ Upi: 250 }, { partial_check: 'true', partial_balance: '262.50' }),
        '',
        'Add',
        makeContext()
      );
      expect(result.status).toBe(false);
      expect(salesRepository.create).not.toHaveBeenCalled();
    });
    test('rejects a mismatched settlement of an existing table without saving it', async () => {
      const doc = {
        _id: ITEM_ID,
        sale_method: 'Table-Order',
        sale_process: 'KOT',
        payment_status: 'Unpaid',
        items: [],
        set: jest.fn(),
      };
      salesRepository.getById.mockResolvedValue(doc);
      const result = await salesService.processSale(
        taxableSale({ Upi: 260 }),
        ITEM_ID,
        'Edit',
        makeContext()
      );
      expect(result.status).toBe(false);
      expect(result.message).toMatch(/Payment total/);
      expect(doc.set).not.toHaveBeenCalled();
      expect(salesRepository.save).not.toHaveBeenCalled();
      expect(mockItemRepositoryInstance.updateStock).not.toHaveBeenCalled();
    });
    test.each([{ Upi: -1, Cash: 263.5 }, { Upi: 'bad' }, [{ amount: null }]])(
      'rejects malformed full tender %j',
      async (payments) => {
        const result = await salesService.processSale(
          taxableSale(payments),
          '',
          'Add',
          makeContext()
        );
        expect(result.status).toBe(false);
        expect(salesRepository.create).not.toHaveBeenCalled();
      }
    );
    test('includes an add-to-bill tip in the expected tender', async () => {
      const result = await salesService.processSale(
        taxableSale({ Upi: 262.5 }, { tip_amount: 10, tip_in_total: true }),
        '',
        'Add',
        makeContext()
      );
      expect(result.status).toBe(false);
      expect(result.message).toMatch(/272.50/);
    });
    test('an unpaid order can carry a provisional payment method', async () => {
      const result = await salesService.processSale(
        taxableSale({ Upi: 250 }, { unpaid: 'true' }),
        '',
        'Add',
        makeContext()
      );
      expect(result.status).toBe(true);
      expect(salesRepository.create.mock.calls[0][0]).toMatchObject({
        payment_status: 'Unpaid',
        partial_balance: 0,
        payment_pending: 262.5,
      });
    });
  });

  test('seating retry returns a saved sale before rechecking or deducting stock', async () => {
    mockItemRepositoryInstance.findItemById.mockResolvedValue(
      makeItemDoc({ available_quantity: 0 })
    );
    const lookup = jest
      .spyOn(require('../../../src/services/desktop-seating'), 'lookup')
      .mockResolvedValue({ _id: 'saved-seat-sale', sales_id: 'INV-SAVED' });
    try {
      const result = await salesService.processSale(
        makeSaleData({ table_number: 'T1', person_count: 2, idempotencyKey: 'desktop-retry' }),
        '',
        'KOT',
        makeContext({ seatingProtocol: true, branchSettings: { table_options: true } })
      );
      expect(result).toMatchObject({
        status: true,
        data: { _id: 'saved-seat-sale', duplicate: true, sale_number: 'INV-SAVED' },
      });
      expect(mockItemRepositoryInstance.deductStockIfAvailable).not.toHaveBeenCalled();
      expect(salesRepository.createSaleUnique).not.toHaveBeenCalled();
      expect(mockRegisterRepositoryInstance.addSaleRegisterEntry).not.toHaveBeenCalled();
    } finally {
      lookup.mockRestore();
    }
  });
  test('seating conflict restores reserved stock and prevents a desktop sale', async () => {
    mockItemRepositoryInstance.findItemById.mockResolvedValue(makeItemDoc());
    const adapter = require('../../../src/services/desktop-seating');
    const lookup = jest.spyOn(adapter, 'lookup').mockResolvedValue(null);
    const prepare = jest.spyOn(adapter, 'prepare').mockRejectedValue(new Error('Table changed'));
    try {
      const result = await salesService.processSale(
        makeSaleData({ table_number: 'T1', person_count: 2, idempotencyKey: 'desktop-new' }),
        '',
        'KOT',
        makeContext({ seatingProtocol: true, branchSettings: { table_options: true } })
      );
      expect(result).toMatchObject({ status: false, message: 'Table changed' });
      expect(mockItemRepositoryInstance.deductStockIfAvailable).toHaveBeenCalledTimes(1);
      expect(mockItemRepositoryInstance.updateStock).toHaveBeenCalledWith(expect.anything(), 2);
      expect(salesRepository.createSaleUnique).not.toHaveBeenCalled();
    } finally {
      lookup.mockRestore();
      prepare.mockRestore();
    }
  });

  test.each(['stock', 'approval'])(
    'failed %s validation leaves no bound desktop table',
    async (failure) => {
      mockItemRepositoryInstance.findItemById.mockResolvedValue(makeItemDoc());
      const adapter = require('../../../src/services/desktop-seating');
      const lookup = jest.spyOn(adapter, 'lookup').mockResolvedValue(null);
      const prepare = jest.spyOn(adapter, 'prepare');
      if (failure === 'stock')
        mockItemRepositoryInstance.deductStockIfAvailable.mockResolvedValue(null);
      try {
        const result = await salesService.processSale(
          makeSaleData({ table_number: 'T1', person_count: 2, idempotencyKey: 'desktop-rejected' }),
          '',
          'Add',
          makeContext({ seatingProtocol: true, branchSettings: { table_options: true } }),
          failure === 'approval'
            ? {
                beforeCommit: async () => {
                  throw new Error('Approval changed');
                },
              }
            : {}
        );
        expect(result.status).toBe(false);
        expect(prepare).not.toHaveBeenCalled();
        expect(salesRepository.createSaleUnique).not.toHaveBeenCalled();
        if (failure === 'approval')
          expect(mockItemRepositoryInstance.updateStock).toHaveBeenCalledWith(expect.anything(), 2);
      } finally {
        lookup.mockRestore();
        prepare.mockRestore();
      }
    }
  );

  test('a concurrent desktop seating retry restores its temporary stock reservation', async () => {
    mockItemRepositoryInstance.findItemById.mockResolvedValue(makeItemDoc());
    const adapter = require('../../../src/services/desktop-seating');
    const lookup = jest.spyOn(adapter, 'lookup').mockResolvedValue(null);
    const prepare = jest
      .spyOn(adapter, 'prepare')
      .mockImplementation(async (db, scope, input, document) => {
        document._id = 'same-sale';
        return { claim: { id: 'same-claim' }, existing: null };
      });
    BaseModel.getDb.mockResolvedValue({
      collection: () => ({ findOne: async () => ({ _id: 'same-sale', sales_id: 'INV-EXISTS' }) }),
    });
    salesRepository.createSaleUnique.mockRejectedValueOnce(
      Object.assign(new Error('duplicate'), { code: 11000 })
    );
    try {
      const result = await salesService.processSale(
        makeSaleData({ table_number: 'T1', person_count: 2, idempotencyKey: 'desktop-race' }),
        '',
        'KOT',
        makeContext({ seatingProtocol: true, branchSettings: { table_options: true } })
      );
      expect(result).toMatchObject({ status: true, data: { _id: 'same-sale', duplicate: true } });
      expect(mockItemRepositoryInstance.deductStockIfAvailable).toHaveBeenCalledTimes(1);
      expect(mockItemRepositoryInstance.updateStock).toHaveBeenCalledWith(expect.anything(), 2);
      expect(mockRegisterRepositoryInstance.addSaleRegisterEntry).not.toHaveBeenCalled();
      expect(mockStockLogsRepositoryInstance.createStockLog).not.toHaveBeenCalled();
    } finally {
      lookup.mockRestore();
      prepare.mockRestore();
      BaseModel.getDb.mockReset();
    }
  });

  test.each([
    { sale_inline_discount_value: 101 },
    { sale_inline_discount_pervalue: 101 },
    { sale_inline_discount_value: -1 },
  ])('invalid item discount fails before writes: %j', async (discount) => {
    mockItemRepositoryInstance.findItemById.mockResolvedValue(makeItemDoc());
    const result = await salesService.processSale(
      makeSaleData({ items: [makeItemPayload(discount)] }),
      '',
      'Add',
      makeContext()
    );
    expect(result.status).toBe(false);
    expect(salesRepository.create).not.toHaveBeenCalled();
    expect(mockItemRepositoryInstance.deductStockIfAvailable).not.toHaveBeenCalled();
  });
  test('retry fingerprints use the original request before charge normalization', async () => {
    mockItemRepositoryInstance.findItemById.mockResolvedValue(makeItemDoc());
    mockCustomerRepositoryInstance.findById.mockResolvedValue({ balance: 0 });
    const data = makeSaleData({
      idempotencyKey: 'charge-retry',
      charges: [{ name: 'Parcel', amount: '20', taxed: false }],
      sales_total: '220',
      multi_payment: { Cash: 220 },
    });
    const original = structuredClone(data);
    await salesService.processSale(data, '', 'Add', makeContext());
    const submission = require('../../../src/services/desktop-submission');
    expect(submission.lookup.mock.calls[0][3]).toEqual(original);
    expect(submission.prepare.mock.calls[0][3]).toEqual(original);
    expect(salesRepository.create.mock.calls[0][0].charges[0]).toMatchObject({
      amount: 20,
      tax_amount: 0,
      source: 'manual',
    });
  });
  describe('Additional charges in ordinary checkout', () => {
    test.each([undefined, false, 'true'])(
      'unapproved manual charges cannot post to a counter with switch %s',
      async (enabled) => {
        mockItemRepositoryInstance.findItemById.mockResolvedValue(makeItemDoc());
        const data = makeSaleData({
          charges: [{ source: 'manual', name: 'Delivery', amount: 5, taxed: false }],
          multi_payment: { Cash: 205 },
        });
        const result = await salesService.processSale(
          data,
          '',
          'Add',
          makeContext({ counterCheckout: true, branchSettings: { custom_charges_enable: enabled } })
        );
        expect(result.status).toBe(false);
        expect(result.message).toMatch(/charges are disabled/);
        expect(salesRepository.create).not.toHaveBeenCalled();
      }
    );

    test('counter preview and final payment use the menu parcel rate and quantity', async () => {
      mockItemRepositoryInstance.findItemById.mockResolvedValue(makeItemDoc({ parcel_charge: 5 }));
      mockCustomerRepositoryInstance.findById.mockResolvedValue({ balance: 0 });
      const data = makeSaleData({
        dine_type: 'Take away',
        sales_total: '210',
        multi_payment: { Cash: 210 },
        charges: [{ source: 'parcel', name: 'Parcel Charge', amount: 100 }],
      });
      const preview = await salesService.previewSale(data, makeContext());
      expect(preview.data.header.salesTotalForDoc).toBe(210);
      await salesService.processSale(data, '', 'Add', makeContext());
      const saved = salesRepository.create.mock.calls[0][0];
      expect(saved.charges).toEqual([
        expect.objectContaining({ name: 'Parcel Charge', amount: 10 }),
      ]);
      expect(saved.items).toHaveLength(1);
      expect(saved.items[0].parcel_charge).toBe(5);
    });
    test.each([
      [0, 'price', [{ name: 'Parcel', amount: 20, taxed: false }], 220],
      [10, 'price', [{ name: 'Parcel', amount: 20, taxed: false }], 210],
      [
        10,
        'percent',
        [
          { name: 'Parcel', amount: 20, taxed: false },
          { name: 'Delivery', amount: 10, taxed: false },
        ],
        210,
      ],
    ])(
      'discount %s %s and charges reach preview, tender and saved sale',
      async (extra, type, charges, total) => {
        mockItemRepositoryInstance.findItemById.mockResolvedValue(makeItemDoc());
        mockCustomerRepositoryInstance.findById.mockResolvedValue({ balance: 0 });
        const data = makeSaleData({
          extra_discount: extra,
          extra_discount_type: type,
          charges,
          sales_total: String(total),
          multi_payment: { Cash: 20, Card: total - 20 },
        });
        const preview = await salesService.previewSale(data, makeContext());
        expect(preview.status).toBe(true);
        expect(preview.data.header.salesTotalForDoc).toBe(total);
        await salesService.processSale(data, '', 'Add', makeContext());
        const written = salesRepository.create.mock.calls[0][0];
        expect(written.sales_total).toBe(total);
        expect(written.charges.map((c) => c.amount)).toEqual(charges.map((c) => c.amount));
      }
    );
  });

  describe('Business decision pricing preview', () => {
    test('a rejected pre-commit decision restores reserved stock and never writes the sale', async () => {
      mockItemRepositoryInstance.findItemById.mockResolvedValue(makeItemDoc());
      const beforeCommit = jest.fn(async () => {
        throw new Error('bill_changed');
      });
      const result = await salesService.processSale(makeSaleData(), '', 'Add', makeContext(), {
        beforeCommit,
      });
      expect(result.status).toBe(false);
      expect(beforeCommit).toHaveBeenCalledTimes(1);
      expect(mockItemRepositoryInstance.deductStockIfAvailable).toHaveBeenCalled();
      expect(mockItemRepositoryInstance.updateStock).toHaveBeenCalledWith(expect.anything(), 2);
      expect(salesRepository.create).not.toHaveBeenCalled();
      expect(kotNotifications).toHaveLength(0);
    });

    test('a bill-level decision binds the actual checkout preview and explains rounding in exact minor units', async () => {
      const { prepareDiscountIntent } = require('../../../src/services/business-discount-intent');
      mockItemRepositoryInstance.findItemById.mockResolvedValue(
        makeItemDoc({ selling_price: 100.27 })
      );
      const context = makeContext({
        roundOff: true,
        branchSettings: {
          _id: BRANCH_ID,
          branch_name: 'Central',
          currency: 'INR',
          time_zone: 'Asia/Kolkata',
        },
      });
      const data = makeSaleData({
        billing_transaction_id: 'billing-operation-001',
        items: [makeItemPayload({ item_price_total: '100.27' })],
        extra_discount: 10,
        extra_discount_type: 'percent',
        approval_token: 'old-local-proof',
      });
      const prepared = await prepareDiscountIntent(data, context, 'Regular customer');
      expect(prepared.summary).toEqual({
        currency: 'INR',
        currencyDigits: 2,
        beforeDiscountMinor: 20054,
        discountMinor: 2005,
        payableMinor: 18000,
        roundingMinor: -49,
        itemCount: 1,
        reason: 'Regular customer',
      });
      expect(
        (
          await prepareDiscountIntent(
            { ...data, approval_token: 'another-proof' },
            context,
            'Regular customer'
          )
        ).revisionHash
      ).toBe(prepared.revisionHash);
      expect(
        (
          await prepareDiscountIntent(
            { ...data, customer_id: 'different-customer' },
            context,
            'Regular customer'
          )
        ).revisionHash
      ).not.toBe(prepared.revisionHash);
      mockItemRepositoryInstance.findItemById.mockResolvedValue(
        makeItemDoc({ selling_price: 100.27, tax: 10, tax_type: 'exclusive' })
      );
      expect(
        (await prepareDiscountIntent(data, context, 'Regular customer')).revisionHash
      ).not.toBe(prepared.revisionHash);
      expect(salesRepository.create).not.toHaveBeenCalled();
      for (const change of [
        { coupon_code: 'WELCOME' },
        { tip_amount: 1 },
        { partial_check: 'true' },
        { unpaid: 'true' },
        { items: [makeItemPayload({ item_discount: 1 })] },
      ])
        await expect(
          prepareDiscountIntent({ ...data, ...change }, context, 'Reason')
        ).rejects.toMatchObject({ code: 'unsupported_discount_combination' });
      await expect(
        prepareDiscountIntent(
          data,
          { ...context, branchSettings: { ...context.branchSettings, currency: 'JPY' } },
          'Reason'
        )
      ).rejects.toMatchObject({ code: 'unsupported_discount_currency' });
    });

    test('uses checkout prices without allocating a bill, locking a register, writing stock or notifying the kitchen', async () => {
      mockItemRepositoryInstance.findItemById.mockResolvedValue(makeItemDoc());
      const data = makeSaleData({
        register_id: '64f8f2f4c2b9c0a1e4b33333',
        extra_discount: 10,
        extra_discount_type: 'percent',
      });
      const preview = await salesService.previewSale(data, makeContext());
      expect(preview.status).toBe(true);
      expect(preview.data.items).toHaveLength(1);
      expect(preview.data).not.toHaveProperty('customer_phone');
      expect(mockRegisterRepositoryInstance.validateSessionOwner).toHaveBeenCalledWith(
        data.register_id,
        makeContext().userId,
        makeContext().deviceId,
        expect.objectContaining({
          acquire: false,
          branchId: expect.anything(),
          licenseId: expect.anything(),
        })
      );
      expect(salesRepository.generateSalesIdForBranch).not.toHaveBeenCalled();
      expect(salesRepository.create).not.toHaveBeenCalled();
      expect(salesRepository.save).not.toHaveBeenCalled();
      expect(mockItemRepositoryInstance.deductStockIfAvailable).not.toHaveBeenCalled();
      expect(mockRegisterRepositoryInstance.addSaleRegisterEntry).not.toHaveBeenCalled();
      expect(kotNotifications).toHaveLength(0);
      await salesService.processSale(data, '', 'Add', makeContext());
      const written = salesRepository.create.mock.calls[0][0];
      expect(written.sales_total).toBe(preview.data.header.salesTotalForDoc);
      expect(written.sale_extra_discount).toBe(preview.data.header.salesExtraDiscount);
      expect(written.tax).toBe(preview.data.tax);
    });
    test('rejects an unbounded preview before item queries', async () => {
      const result = await salesService.previewSale(
        makeSaleData({ items: Array.from({ length: 101 }, () => makeItemPayload()) }),
        makeContext()
      );
      expect(result.status).toBe(false);
      expect(mockItemRepositoryInstance.findItemById).not.toHaveBeenCalled();
    });
  });

  describe('desktop KOT printing starts when the order is saved', () => {
    beforeEach(() => {
      mockItemRepositoryInstance.findItemById.mockResolvedValue(makeItemDoc());
    });

    test.each([{ sale_method: 'Table-Order' }, { sale_process: 'KOT' }])(
      'notifies the kitchen once after committing %j',
      async (options) => {
        let commit;
        let started;
        const saving = new Promise((resolve) => {
          commit = resolve;
        });
        const saveStarted = new Promise((resolve) => {
          started = resolve;
        });
        salesRepository.create.mockImplementationOnce(() => {
          started();
          return saving;
        });

        const pending = salesService.processSale(makeSaleData(options), '', 'Add', makeContext());
        await saveStarted;
        expect(kotNotifications).toEqual([]);
        commit({ _id: 'savedKotId' });
        const result = await pending;

        expect(result.status).toBe(true);
        expect(kotNotifications).toEqual([
          { branchId: BRANCH_ID, saleId: 'savedKotId', reason: 'created', at: expect.any(Number) },
        ]);
      }
    );

    test('a rejected order write does not wake the printer', async () => {
      salesRepository.create.mockRejectedValueOnce(new Error('write failed'));
      const result = await salesService.processSale(
        makeSaleData({ sale_method: 'Table-Order' }),
        '',
        'Add',
        makeContext()
      );
      expect(result.status).toBe(false);
      expect(kotNotifications).toEqual([]);
    });

    test.each([
      ['Add', {}],
      ['Hold', {}],
      ['Hold', { sale_method: 'Table-Order' }],
    ])('does not notify for %s without a submitted kitchen order (%j)', async (mode, options) => {
      const result = await salesService.processSale(makeSaleData(options), '', mode, makeContext());
      expect(result.status).toBe(true);
      expect(kotNotifications).toEqual([]);
    });

    test.each([
      [true, 30],
      [false, 0],
    ])(
      'an edit keeps the recorded tip collection choice when omitted (%s)',
      async (collect, due) => {
        salesRepository.getById.mockResolvedValue({
          items: [],
          changes: [],
          sales_id: 'INV000001',
          payment_status: 'Unpaid',
          tip_amount: 30,
          tip_in_total: collect,
        });
        const result = await salesService.processSale(
          makeSaleData({ partial_check: 'true', partial_balance: '200' }),
          '64f8f2f4c2b9c0a1e4b55555',
          'Edit',
          makeContext(),
          { preparePaidEdit: true }
        );
        expect(result.status).toBe(true);
        expect(result.data).toMatchObject({
          tip_amount: 30,
          tip_in_total: collect,
          payment_pending: due,
          payment_status: collect ? 'Partialy Paid' : 'Paid',
        });
      }
    );

    test('changes saved through the till wake the same kitchen queue', async () => {
      const saleId = '64f8f2f4c2b9c0a1e4b55555';
      salesRepository.getById.mockResolvedValue({
        items: [],
        changes: [],
        set: jest.fn(),
        sales_id: 'INV000001',
        sale_method: 'Table-Order',
        sale_process: 'KOT',
        payment_status: 'Unpaid',
      });
      const result = await salesService.processSale(
        makeSaleData({ sale_method: 'Table-Order', payment_mode: '', payment_status: 'Unpaid' }),
        saleId,
        'Edit',
        makeContext()
      );
      expect(result.status).toBe(true);
      expect(kotNotifications).toEqual([
        { branchId: BRANCH_ID, saleId, reason: 'updated', at: expect.any(Number) },
      ]);
    });
  });

  describe('Business billed-sales reconciliation uses the actual sale writer', () => {
    test.each([
      {
        name: 'coupon, loyalty and extra discount',
        data: { extra_discount: '10', coupon_discount_value: '15', loyalty_redeem_value: '5' },
        expected: 17000,
      },
      {
        name: 'part-paid bill',
        data: { partial_check: 'true', partial_balance: '50' },
        expected: 20000,
      },
      {
        name: 'tip stays outside sales',
        data: { tip_amount: '30', tip_in_total: 'true' },
        expected: 20000,
      },
      {
        name: 'exclusive tax is included once',
        item: { tax: 18, tax_type: 'exclusive' },
        expected: 23600,
      },
      {
        name: 'bill rounding is already applied',
        item: { selling_price: 100.24 },
        data: { items: [makeItemPayload({ item_price_total: '100.24' })] },
        context: { roundOff: true },
        expected: 20000,
      },
    ])('$name', async ({ data, item, context, expected }) => {
      mockItemRepositoryInstance.findItemById.mockResolvedValue(makeItemDoc(item));
      await salesService.processSale(
        makeSaleData({ ...data, date: '2026-09-28T01:00:00.000Z' }),
        '',
        'Add',
        makeContext(context)
      );
      const written = salesRepository.create.mock.calls[0][0];
      const { saleContribution } = require('../../../src/services/business-metrics');
      const result = saleContribution(
        { ...written, _id: 'c'.repeat(24) },
        {
          id: BRANCH_ID,
          license: LICENSE_ID,
          currency: 'INR',
          currencyDigits: 2,
          timezone: 'Asia/Kolkata',
        }
      );
      expect(result.entries).toEqual([
        {
          businessDate: '2026-09-28',
          billedSalesMinor: expected,
          refundsMinor: 0,
          completedSales: 1,
        },
      ]);
    });
  });

  // ── processSale – validation ──────────────────────────────────────────────

  test('a recovered desktop submission returns its sale before stock is deducted again', async () => {
    mockItemRepositoryInstance.findItemById.mockResolvedValue(makeItemDoc());
    require('../../../src/services/desktop-submission').lookup.mockResolvedValueOnce({
      _id: 'saved-sale',
      sales_id: 'INV-SAVED',
    });
    const result = await salesService.processSale(
      makeSaleData({ idempotencyKey: 'saved-request' }),
      '',
      'Add',
      makeContext()
    );
    expect(result.status).toBe(true);
    expect(result.data._id).toBe('saved-sale');
    expect(result.data.duplicate).toBe(true);
    expect(mockItemRepositoryInstance.deductStockIfAvailable).not.toHaveBeenCalled();
    expect(salesRepository.createSaleUnique).not.toHaveBeenCalled();
  });

  describe('processSale – validation', () => {
    test('returns PAY_TOTAL_INVALID when sales_total is negative', async () => {
      const result = await salesService.processSale(
        { sales_total: '-1' },
        '',
        'Add',
        makeContext()
      );
      expect(result.status).toBe(false);
      expect(result.message).toBe(ERROR_MESSAGES.PAY_TOTAL_INVALID);
      expect(result.data).toBeNull();
    });

    test('returns BRANCH_LICENSE_REQUIRED when branchId is null', async () => {
      const result = await salesService.processSale(
        makeSaleData(),
        '',
        'Add',
        makeContext({ branchId: null })
      );
      expect(result.status).toBe(false);
      expect(result.message).toBe(ERROR_MESSAGES.BRANCH_LICENSE_REQUIRED);
    });

    test('returns BRANCH_LICENSE_REQUIRED when licenseId is null', async () => {
      const result = await salesService.processSale(
        makeSaleData(),
        '',
        'Add',
        makeContext({ licenseId: null })
      );
      expect(result.status).toBe(false);
      expect(result.message).toBe(ERROR_MESSAGES.BRANCH_LICENSE_REQUIRED);
    });

    test('returns ITEM_REMOVED when item not found in DB', async () => {
      mockItemRepositoryInstance.findItemById.mockResolvedValue(null);

      const result = await salesService.processSale(makeSaleData(), '', 'Add', makeContext());
      expect(result.status).toBe(false);
      expect(result.message).toBe(ERROR_MESSAGES.ITEM_REMOVED);
    });

    test.each([false, true])(
      'releases missing items before writes (second read: %s)',
      async (second) => {
        if (second) mockItemRepositoryInstance.findItemById.mockResolvedValueOnce(makeItemDoc());
        mockItemRepositoryInstance.findItemById.mockResolvedValueOnce(null);
        const result = await salesService.processSale(
          makeSaleData({ idempotencyKey: 'missing-item' }),
          '',
          'Add',
          makeContext()
        );
        expect(result.message).toBe(ERROR_MESSAGES.ITEM_REMOVED);
        expect(result.data).toEqual({
          submission_outcome: 'not_saved',
          request_id: 'missing-item',
        });
        if (second) expect(result.stockRejected).toBe(true);
      }
    );

    test('returns INVALID_ITEM_ID when document._id does not match item_id', async () => {
      mockItemRepositoryInstance.findItemById.mockResolvedValue({
        ...makeItemDoc(),
        _id: { toString: () => 'differentId' },
      });

      const result = await salesService.processSale(makeSaleData(), '', 'Add', makeContext());
      expect(result.status).toBe(false);
      expect(result.message).toBe(ERROR_MESSAGES.INVALID_ITEM_ID);
    });

    test('returns insufficient items error when tracked item has insufficient stock', async () => {
      mockItemRepositoryInstance.findItemById.mockResolvedValue(
        makeItemDoc({ available_quantity: 1, track_inventory: true, negative_stock: false })
      );

      const data = makeSaleData({ items: [makeItemPayload({ item_quantity: '5' })] });
      const result = await salesService.processSale(data, '', 'Add', makeContext());

      expect(result.status).toBe(false);
      expect(result.message).toMatch(/quantity is mismatched/i);
      expect(Array.isArray(result.data)).toBe(true);
    });

    test('allows sale when item has negative_stock enabled', async () => {
      mockItemRepositoryInstance.findItemById.mockResolvedValue(
        makeItemDoc({ available_quantity: 0, track_inventory: true, negative_stock: true })
      );

      const result = await salesService.processSale(
        makeSaleData({ items: [makeItemPayload({ item_quantity: '5' })] }),
        '',
        'Add',
        makeContext()
      );
      expect(result.status).toBe(true);
    });
  });

  // ── processSale – Add mode (success) ─────────────────────────────────────

  describe('processSale – Add mode', () => {
    beforeEach(() => {
      mockItemRepositoryInstance.findItemById.mockResolvedValue(makeItemDoc());
    });

    test('outlet checkout persists prices, service charge, tax and actual payable together', async () => {
      const outlet = {
        id: '000000000000000000000003',
        name: 'Bar',
        markup_percent: 25,
        service_percent: 10,
        service_tax_percent: 5,
        prices: [],
      };
      const spy = jest
        .spyOn(require('../../../src/services/billing-outlets'), 'resolve')
        .mockResolvedValue(outlet);
      try {
        const result = await salesService.processSale(
          makeSaleData({
            outlet_id: outlet.id,
            items: [makeItemPayload({ item_price_total: '125' })],
          }),
          '',
          'Add',
          makeContext()
        );
        expect(result.status).toBe(true);
        expect(salesRepository.create).toHaveBeenCalledWith(
          expect.objectContaining({
            outlet_id: outlet.id,
            sales_total: 276.25,
            items_total: 276.25,
            partial_balance: 276.25,
            charges: [expect.objectContaining({ source: 'outlet', amount: 25, tax_amount: 1.25 })],
            items: [expect.objectContaining({ item_price: 125, item_quantity: 2 })],
          })
        );
      } finally {
        spy.mockRestore();
      }
    });

    test('a denied outlet cannot create a bill, allocate stock or submit a kitchen print', async () => {
      const spy = jest
        .spyOn(require('../../../src/services/billing-outlets'), 'resolve')
        .mockRejectedValue(new Error('Outlet access denied'));
      try {
        const result = await salesService.processSale(makeSaleData(), '', 'Add', makeContext());
        expect(result).toMatchObject({ status: false, message: 'Outlet access denied' });
        expect(salesRepository.create).not.toHaveBeenCalled();
        expect(mockItemRepositoryInstance.deductStockIfAvailable).not.toHaveBeenCalled();
        expect(kotNotifications).toHaveLength(0);
      } finally {
        spy.mockRestore();
      }
    });

    test('a mismatch with the displayed outlet total stops before saving or deducting stock', async () => {
      const spy = jest
        .spyOn(require('../../../src/services/billing-outlets'), 'resolve')
        .mockResolvedValue({
          id: '000000000000000000000003',
          name: 'Bar',
          markup_percent: 25,
          service_percent: 10,
          service_tax_percent: 0,
        });
      try {
        const result = await salesService.processSale(
          makeSaleData({
            outlet_expected_total: 200,
            items: [makeItemPayload({ item_price_total: '125' })],
          }),
          '',
          'Add',
          makeContext()
        );
        expect(result.status).toBe(false);
        expect(result.message).toMatch(/differs from the displayed bill/);
        expect(salesRepository.create).not.toHaveBeenCalled();
        expect(mockItemRepositoryInstance.deductStockIfAvailable).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
    });

    test('one paid checkout starts one automatic receipt without waiting for the sender', async () => {
      const receipts = require('../../../src/services/automatic-receipt');
      const deliver = jest.spyOn(receipts, 'deliver').mockRejectedValue(new Error('offline'));
      try {
        const phone = '+447700900123';
        mockCustomerRepositoryInstance.findById.mockResolvedValue({ phone, balance: 0 });
        const context = makeContext({ branchSettings: { whatsapp_auto_receipt: true } });
        const data = makeSaleData({ customer_phone: phone });
        const result = await salesService.processSale(data, '', 'Add', context);
        expect(result.status).toBe(true);
        expect(deliver).toHaveBeenCalledTimes(1);
        expect(deliver.mock.calls[0][3]).toBe('447700900123');
        expect(String(deliver.mock.calls[0][1])).toBe(String(result.data._id));
        require('../../../src/services/desktop-submission').lookup.mockResolvedValueOnce({
          _id: result.data._id,
          sales_id: result.data.sale_number,
        });
        const retry = await salesService.processSale(
          { ...data, idempotencyKey: 'resumed' },
          '',
          'Add',
          context
        );
        expect(retry.data.duplicate).toBe(true);
        expect(deliver).toHaveBeenCalledTimes(1);
      } finally {
        deliver.mockRestore();
      }
    });

    test('returns status true and sale data on successful create', async () => {
      const result = await salesService.processSale(makeSaleData(), '', 'Add', makeContext());
      expect(result.status).toBe(true);
      expect(result.data).toBeDefined();
      expect(result.message).toBe('Sale saved successfully');
    });

    test('calls salesRepository.create with merged insert+update data', async () => {
      await salesService.processSale(makeSaleData(), '', 'Add', makeContext());
      expect(salesRepository.create).toHaveBeenCalledTimes(1);
    });

    test('a taxed charge keeps its tax figures; an untaxed one is scrubbed', async () => {
      // Tax on a charge (queue #5): tax_name/tax_amount persist ONLY while
      // taxed is true - a flag flipped off can never leave a stale figure.
      const data = makeSaleData({
        charges: [
          { name: 'Parcel', amount: '50', taxed: 'true', tax_name: 'GST 9%', tax_amount: '4.5' },
          { name: 'Service', amount: '20', taxed: false, tax_name: 'GST 9%', tax_amount: '1.8' },
        ],
      });
      BaseModel.getDb.mockResolvedValue({
        collection: () => ({ findOne: async () => ({ rate: 9, name: 'GST 9%' }) }),
      });
      await salesService.processSale(
        data,
        '',
        'Add',
        makeContext({ branchSettings: { default_tax: ITEM_ID } })
      );
      expect(salesRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({
          charges: [
            {
              name: 'Parcel',
              amount: 50,
              taxed: true,
              tax_name: 'GST 9%',
              tax_amount: 4.5,
              source: 'manual',
            },
            {
              name: 'Service',
              amount: 20,
              taxed: false,
              tax_name: '',
              tax_amount: 0,
              source: 'manual',
            },
          ],
        })
      );
    });

    test('generates a till-tagged INV sales_id for new sale', async () => {
      salesRepository.nextSalesNumberForBranch.mockResolvedValue(1);
      await salesService.processSale(makeSaleData(), '', 'Add', makeContext());
      // The bill number now carries this till's code so two tills in one branch
      // can never mint the same one. Format: <prefix>-<tag>-<number>.
      expect(salesRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({ sales_id: 'INV-TEST-000001' })
      );
    });

    test('takes its number from the atomic branch counter', async () => {
      // The counter allocated 6, so the bill is INV-TEST-000006 - the service
      // does not read previous sales at all; that read-then-add-one is what
      // used to mint duplicate bill numbers under concurrency and after merges.
      salesRepository.nextSalesNumberForBranch.mockResolvedValue(6);
      await salesService.processSale(makeSaleData(), '', 'Add', makeContext());
      expect(salesRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({ sales_id: 'INV-TEST-000006' })
      );
      expect(salesRepository.getLastSaleForBranch).not.toHaveBeenCalled();
    });

    test('payment_status is Paid when payment_mode provided', async () => {
      await salesService.processSale(
        makeSaleData({ payment_mode: 'Cash' }),
        '',
        'Add',
        makeContext()
      );
      expect(salesRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({ payment_status: 'Paid' })
      );
    });

    test('payment_status is Unpaid when payment_mode is empty', async () => {
      await salesService.processSale(makeSaleData({ payment_mode: '' }), '', 'Add', makeContext());
      expect(salesRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({ payment_status: 'Unpaid' })
      );
    });

    test('payment_status is Unpaid when unpaid flag is true', async () => {
      await salesService.processSale(makeSaleData({ unpaid: 'true' }), '', 'Add', makeContext());
      expect(salesRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({ payment_status: 'Unpaid' })
      );
    });

    test('sets Partialy Paid status for partial_check=true with lower balance', async () => {
      const data = makeSaleData({
        payment_mode: 'Cash',
        partial_check: 'true',
        partial_balance: '50',
      });
      await salesService.processSale(data, '', 'Add', makeContext());
      expect(salesRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({ payment_status: 'Partialy Paid' })
      );
    });

    test('atomically deducts stock for tracked items', async () => {
      await salesService.processSale(makeSaleData(), '', 'Add', makeContext());
      expect(mockItemRepositoryInstance.deductStockIfAvailable).toHaveBeenCalledWith(
        expect.anything(),
        2
      );
      expect(mockItemRepositoryInstance.updateStock).not.toHaveBeenCalledWith(
        expect.anything(),
        -2
      );
    });

    test('reads once each for pricing, stock planning and the post-sale movement', async () => {
      const result = await salesService.processSale(makeSaleData(), '', 'Add', makeContext());
      expect(result.status).toBe(true);
      expect(mockItemRepositoryInstance.findItemById).toHaveBeenCalledTimes(3);
      expect(mockItemRepositoryInstance.deductStockIfAvailable).toHaveBeenCalledTimes(1);
      expect(mockStockLogsRepositoryInstance.createStockLog).toHaveBeenCalledTimes(1);
    });

    test('a product removed after pricing cannot reach reservation or insertion', async () => {
      mockItemRepositoryInstance.findItemById
        .mockResolvedValueOnce(makeItemDoc())
        .mockResolvedValueOnce(null);
      const result = await salesService.processSale(makeSaleData(), '', 'Add', makeContext());
      expect(result.status).toBe(false);
      expect(result.message).toBe(ERROR_MESSAGES.ITEM_REMOVED);
      expect(result.stockRejected).toBe(true);
      expect(salesRepository.createSaleUnique).not.toHaveBeenCalled();
      expect(mockItemRepositoryInstance.deductStockIfAvailable).not.toHaveBeenCalled();
      expect(salesRepository.create).not.toHaveBeenCalled();
      expect(mockStockLogsRepositoryInstance.createStockLog).not.toHaveBeenCalled();
    });

    test('rejects a concurrent stock conflict before creating the sale', async () => {
      mockItemRepositoryInstance.deductStockIfAvailable.mockResolvedValue(null);
      mockItemRepositoryInstance.findItemById
        .mockResolvedValueOnce(makeItemDoc())
        .mockResolvedValueOnce(makeItemDoc())
        .mockResolvedValueOnce(makeItemDoc({ available_quantity: 1 }));

      const result = await salesService.processSale(makeSaleData(), '', 'Add', makeContext());

      expect(result.status).toBe(false);
      expect(result.message).toContain('another billing counter');
      expect(salesRepository.create).not.toHaveBeenCalled();
    });

    test('skips stock update for non-tracked items', async () => {
      mockItemRepositoryInstance.findItemById.mockResolvedValue(
        makeItemDoc({ track_inventory: false })
      );
      await salesService.processSale(makeSaleData(), '', 'Add', makeContext());
      expect(mockItemRepositoryInstance.updateStock).not.toHaveBeenCalled();
    });

    test('creates stock log when stockManagement is enabled', async () => {
      await salesService.processSale(
        makeSaleData(),
        '',
        'Add',
        makeContext({ stockManagement: true })
      );
      expect(mockStockLogsRepositoryInstance.createStockLog).toHaveBeenCalledWith(
        expect.objectContaining({ process: 'Add Sale', action: 'subtract' })
      );
    });

    test('skips stock log when stockManagement is disabled', async () => {
      await salesService.processSale(
        makeSaleData(),
        '',
        'Add',
        makeContext({ stockManagement: false })
      );
      expect(mockStockLogsRepositoryInstance.createStockLog).not.toHaveBeenCalled();
    });

    test('a fresh paid checkout authorizes a drawer action without printing', async () => {
      const result = await salesService.processSale(makeSaleData(), '', 'Add', makeContext());
      expect(result.data.print).toBe(false);
      expect(result.data.drawerSale).toBe(String(result.data.sales_id));
    });

    test('adds register entry when register_id provided', async () => {
      await salesService.processSale(
        makeSaleData({ register_id: 'reg001' }),
        '',
        'Add',
        makeContext()
      );
      expect(mockRegisterRepositoryInstance.reserveCheckout).toHaveBeenCalledWith(
        expect.objectContaining({ registerId: 'reg001' })
      );
      const reservation =
        await mockRegisterRepositoryInstance.reserveCheckout.mock.results[0].value;
      expect(reservation.finish).toHaveBeenCalledTimes(1);
    });

    test('a close winning before insert refuses checkout and never creates an invoice', async () => {
      mockRegisterRepositoryInstance.reserveCheckout.mockResolvedValueOnce(null);
      const result = await salesService.processSale(
        makeSaleData({ register_id: 'reg001' }),
        '',
        'Add',
        makeContext()
      );
      expect(result.status).toBe(false);
      expect(salesRepository.createSaleUnique).not.toHaveBeenCalled();
    });

    test('an unpaid table order with a default cash method posts no cash', async () => {
      await salesService.processSale(
        makeSaleData({ register_id: 'reg001', sale_method: 'Table-Order', payment_mode: 'Cash' }),
        '',
        'Add',
        makeContext()
      );
      expect(
        mockRegisterRepositoryInstance.reserveCheckout.mock.calls[0][0].entry.register_paymentmode
      ).toBe('Pending');
    });

    test.each([{}, { Cash: 200 }])(
      'saves cash handed over and change separately from the net posting %j',
      async (multi_payment) => {
        const result = await salesService.processSale(
          makeSaleData({
            register_id: 'reg001',
            payment_mode: 'Cash',
            cash_received: '250',
            multi_payment,
          }),
          '',
          'Add',
          makeContext({
            counterCheckout: true,
            branchSettings: { register: [{ register_id: 'reg001' }] },
          })
        );
        expect(result.status).toBe(true);
        expect(salesRepository.create.mock.calls[0][0]).toMatchObject({
          cash_received: 250,
          change_due: 50,
        });
        expect(
          mockRegisterRepositoryInstance.reserveCheckout.mock.calls[0][0].entry.register_amount
        ).toBe(200);
      }
    );
    test.each([
      ['100', 24.75],
      [75.25, 0],
    ])('split cash received %s keeps register amounts net', async (received, change) => {
      const multi_payment = { Cash: 75.25, Card: 100, Upi: 24.75 };
      const result = await salesService.processSale(
        makeSaleData({
          register_id: 'reg001',
          payment_mode: 'Cash, Card, Upi',
          cash_received: received,
          change_due: 999,
          multi_payment,
        }),
        '',
        'Add',
        makeContext({
          counterCheckout: true,
          branchSettings: { register: [{ register_id: 'reg001' }] },
        })
      );
      expect(result.status).toBe(true);
      expect(salesRepository.create.mock.calls[0][0]).toMatchObject({
        sales_total: 200,
        cash_received: Number(received),
        change_due: change,
        multi_payment,
      });
      expect(mockRegisterRepositoryInstance.reserveCheckout.mock.calls[0][0].entry).toMatchObject({
        register_amount: 200,
        multi_payment,
      });
    });

    test.each([
      [75.24, { Cash: 75.25, Card: 124.75 }],
      ['75.251', { Cash: 75.25, Card: 124.75 }],
      ['invalid', { Cash: 75.25, Card: 124.75 }],
      [100, { Cash: 75, cash: 25, Card: 100 }],
    ])('rejects invalid split cash %s before writes', async (received, multi_payment) => {
      const result = await salesService.processSale(
        makeSaleData({
          register_id: 'reg001',
          idempotencyKey: 'split-refusal',
          payment_mode: 'Cash, Card',
          cash_received: received,
          multi_payment,
        }),
        '',
        'Add',
        makeContext({
          counterCheckout: true,
          branchSettings: { register: [{ register_id: 'reg001' }] },
        })
      );
      expect(result.status).toBe(false);
      expect(result.data).toEqual({
        code: 'amount_review',
        submission_outcome: 'not_saved',
        request_id: 'split-refusal',
      });
      expect(salesRepository.create).not.toHaveBeenCalled();
      expect(mockRegisterRepositoryInstance.reserveCheckout).not.toHaveBeenCalled();
      expect(mockItemRepositoryInstance.deductStockIfAvailable).not.toHaveBeenCalled();
    });

    test.each([
      [true, 230, 20],
      [false, 200, 50],
    ])(
      'cash change counts a staff tip only when collected with the bill (%s)',
      async (collect, due, change) => {
        const result = await salesService.processSale(
          makeSaleData({
            register_id: 'reg001',
            payment_mode: 'Cash',
            cash_received: '250',
            multi_payment: { Cash: due },
            tip_amount: '30',
            tip_in_total: collect,
          }),
          '',
          'Add',
          makeContext({
            counterCheckout: true,
            branchSettings: { staff_tips_enable: true, register: [{ register_id: 'reg001' }] },
          })
        );
        expect(result.status).toBe(true);
        expect(salesRepository.create.mock.calls[0][0]).toMatchObject({
          sales_total: 200,
          tip_amount: 30,
          tip_in_total: collect,
          cash_received: 250,
          change_due: change,
        });
      }
    );

    test.each([
      [{}, 5, true],
      [{ staff_shifts_enable: false, staff_tips_enable: true }, 5, true],
      [{ staff_shifts_enable: 'false', staff_tips_enable: true }, 5, true],
      [{ staff_tips_enable: false }, 5, false],
      [{ staff_tips_enable: true }, 0.001, true],
      [{ staff_tips_enable: true }, '5xyz', false],
      [{ staff_tips_enable: true }, -5, true],
      [{ staff_tips_enable: true }, 5, 'yes'],
    ])(
      'invalid or disabled counter tip cannot post %j %j %j',
      async (branchSettings, amount, collect) => {
        const result = await salesService.processSale(
          makeSaleData({ tip_amount: amount, tip_in_total: collect }),
          '',
          'Add',
          makeContext({ counterCheckout: true, branchSettings })
        );
        expect(result.status).toBe(false);
        expect(result.message).toMatch(/staff tip/i);
        expect(salesRepository.create).not.toHaveBeenCalled();
        expect(mockRegisterRepositoryInstance.reserveCheckout).not.toHaveBeenCalled();
      }
    );

    test('legacy zero-tip form still prices normally with tips disabled', async () => {
      const result = await salesService.previewSale(
        makeSaleData({ tip_amount: '0.00', tip_in_total: 'false' }),
        makeContext({ counterCheckout: true, branchSettings: { staff_tips_enable: false } })
      );
      expect(result.status).toBe(true);
      expect(result.data.tip).toBeUndefined();
      expect(result.data.header.salesTotalForDoc).toBe(200);
    });

    test('cash below the tip-inclusive due cannot post a sale or reserve a register', async () => {
      const result = await salesService.processSale(
        makeSaleData({
          register_id: 'reg001',
          payment_mode: 'Cash',
          idempotencyKey: 'short-tender',
          cash_received: '229.99',
          multi_payment: { Cash: 230 },
          tip_amount: '30',
          tip_in_total: 'true',
        }),
        '',
        'Add',
        makeContext({
          counterCheckout: true,
          branchSettings: { staff_tips_enable: true, register: [{ register_id: 'reg001' }] },
        })
      );
      expect(result.status).toBe(false);
      expect(result.message).toMatch(/cash received/i);
      expect(result.data).toEqual({
        submission_outcome: 'not_saved',
        request_id: 'short-tender',
        code: 'amount_review',
      });
      expect(salesRepository.create).not.toHaveBeenCalled();
      expect(mockRegisterRepositoryInstance.reserveCheckout).not.toHaveBeenCalled();
    });

    test('refuses payment without a session when a counter is configured', async () => {
      const result = await salesService.processSale(
        makeSaleData({ register_id: '' }),
        '',
        'Add',
        makeContext({
          counterCheckout: true,
          branchSettings: { register: [{ register_id: 'reg001' }] },
        })
      );
      expect(result).toMatchObject({ status: false, data: { code: 'register_unavailable' } });
      expect(mockRegisterRepositoryInstance.reserveCheckout).not.toHaveBeenCalled();
    });
    test('a disabled outlet ignores stale cached sessions on new sales', async () => {
      const result = await salesService.processSale(
        makeSaleData({ register_id: 'stale' }),
        '',
        'Add',
        makeContext({
          counterCheckout: true,
          branchSettings: { cash_register_enable: false, register: [{ register_id: 'reg001' }] },
        })
      );
      expect(result.status).toBe(true);
      expect(mockRegisterRepositoryInstance.validateSessionOwner).not.toHaveBeenCalled();
      expect(mockRegisterRepositoryInstance.reserveCheckout).not.toHaveBeenCalled();
    });
    test('skips register update when register_id not provided', async () => {
      await salesService.processSale(
        makeSaleData({ register_id: undefined }),
        '',
        'Add',
        makeContext()
      );
      expect(mockRegisterRepositoryInstance.addSaleRegisterEntry).not.toHaveBeenCalled();
    });

    test('sale_process forced to KOT for Table-Order sale_method', async () => {
      await salesService.processSale(
        makeSaleData({ sale_method: 'Table-Order' }),
        '',
        'Add',
        makeContext()
      );
      expect(salesRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({ sale_process: 'KOT', payment_status: 'Unpaid' })
      );
    });

    test('response data contains sms/whatsapp/print/mail flags', async () => {
      const ctx = makeContext({
        branchSettings: {
          sales_sms: true,
          whatsapp_receipt: false,
          printall: true,
          sales_mail: false,
        },
      });
      const result = await salesService.processSale(makeSaleData(), '', 'Add', ctx);
      expect(result.data.sms).toBe(true);
      expect(result.data.whatsapp).toBe(false);
      expect(result.data.print).toBe(true);
    });

    test('applies extra_discount (flat) to reduce items total', async () => {
      const data = makeSaleData({ extra_discount: '10', extra_discount_type: 'flat' });
      await salesService.processSale(data, '', 'Add', makeContext());
      expect(salesRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({ extra_discount: 10 })
      );
    });
  });

  // ── processSale – Edit mode ───────────────────────────────────────────────

  describe('processSale – Edit mode', () => {
    const SALE_ID = '64f8f2f4c2b9c0a1e4b55555';

    it('keeps an unpaid counter hold unchanged while checkout is in progress', async () => {
      salesRepository.getById.mockResolvedValueOnce({
        sale_process: 'Hold',
        payment_status: 'Unpaid',
      });
      const message = 'Checkout is in progress. Do not collect again.';
      mockRegisterRepositoryInstance.checkParkedAttempt.mockResolvedValueOnce(message);
      const result = await salesService.processSale(
        makeSaleData({ sale_process: 'KOT', payment_mode: '' }),
        SALE_ID,
        'Edit',
        makeContext()
      );
      expect(result).toEqual({ status: false, message });
      expect(mockRegisterRepositoryInstance.checkParkedAttempt).toHaveBeenCalledWith(
        expect.objectContaining({ saleId: SALE_ID })
      );
      expect(salesRepository.save).not.toHaveBeenCalled();
      expect(mockItemRepositoryInstance.updateStock).not.toHaveBeenCalled();
    });

    describe('a payment changed while the edit was repriced', () => {
      let server, connection, Model;
      beforeAll(async () => {
        const { MongoMemoryServer } = require('mongodb-memory-server');
        const mongoose = require('mongoose');
        server = await MongoMemoryServer.create();
        connection = await mongoose
          .createConnection(server.getUri('desktop-edit-fence'))
          .asPromise();
        Model = connection.model(
          'EditFenceSale',
          new mongoose.Schema(
            {
              partial_balance: { type: Number, default: 0 },
              currencyCode: String,
              currencyDigits: Number,
            },
            { strict: false }
          ),
          'sales'
        );
      }, 60000);
      afterAll(async () => {
        await connection?.close();
        await server?.stop();
      });

      test.each([
        ['note', {}, true],
        ['prior wallet still checked', { wallet_check: 'true' }, true],
        ['additional cash', { partial_balance: '70' }, true],
        ['complete with cash', { partial_check: 'false' }, true],
        [
          'larger basket',
          { items: [makeItemPayload({ item_quantity: '3' })], sales_total: '300' },
          true,
        ],
        ['reduce below paid', { partial_balance: '30' }, false],
        ['unpaid', { unpaid: 'true' }, false],
        ['change customer', { customer_id: ITEM_ID }, false],
        ['missing debit', {}, false],
        ['duplicate debit', {}, false],
        ['changed currency', {}, false],
        ['changed while open', {}, false],
      ])('wallet edit protects the existing payment on %s', async (scenario, changes, allowed) => {
        await connection.db.dropDatabase();
        const { ObjectId } = require('mongodb');
        const db = connection.db;
        const scope = { branch_id: new ObjectId(BRANCH_ID), license: new ObjectId(LICENSE_ID) };
        const buyer = new ObjectId(makeSaleData().customer_id);
        const sale = {
          ...scope,
          _id: new ObjectId(SALE_ID),
          customer_id: buyer,
          sales_id: 'QA-W',
          payment_status: 'Partialy Paid',
          sale_process: 'Add',
          sales_total: 200,
          payment_mode: 'Cash',
          wallet_amount: 40,
          partial_balance: 50,
          payment_pending: 150,
          partial_check: true,
          currencyCode: 'INR',
          currencyDigits: 2,
          items: [],
        };
        const entry = {
          ...scope,
          customer_id: buyer,
          sale_id: sale._id,
          amount: 40,
          type: 'out',
          pending: 150,
          sale_total: 200,
          updated_date: new Date(),
        };
        await db.collection('branches').insertOne({
          _id: scope.branch_id,
          license: scope.license,
          currency: scenario === 'changed currency' ? 'USD' : 'INR',
        });
        await db.collection('customers').insertOne({ ...scope, _id: buyer, balance: 0 });
        await db.collection('sales').insertOne(sale);
        const ledger = db.collection('transaction');
        if (scenario !== 'missing debit') await ledger.insertOne({ ...entry });
        if (scenario === 'duplicate debit') await ledger.insertOne({ ...entry });
        const before = await ledger.find().toArray();
        BaseModel.getDb.mockResolvedValue(db);
        salesRepository.getById.mockImplementation(() => Model.findById(SALE_ID));
        salesRepository.save.mockImplementationOnce(async (document) => {
          if (scenario === 'changed while open') {
            await db
              .collection('sales')
              .updateOne({ _id: sale._id }, { $set: { wallet_amount: 30 } });
          }
          return document.save();
        });
        const result = await salesService.processSale(
          makeSaleData({
            partial_check: 'true',
            partial_balance: '50',
            wallet_check: 'false',
            customer_current_balance: '0',
            sales_description: 'Keep payment',
            ...changes,
          }),
          SALE_ID,
          'Edit',
          makeContext({ branchSettings: { currency: 'INR' } })
        );
        salesRepository.save.mockReset();
        expect(result.status).toBe(allowed);
        const saved = await db.collection('sales').findOne({ _id: sale._id });
        expect(saved.sales_description).toBe(allowed ? 'Keep payment' : undefined);
        expect(saved.wallet_amount).toBe(scenario === 'changed while open' ? 30 : 40);
        const after = await ledger.find().toArray();
        if (['additional cash', 'complete with cash', 'larger basket'].includes(scenario)) {
          const due = { 'additional cash': 130, 'complete with cash': 0, 'larger basket': 250 }[
            scenario
          ];
          expect(saved.payment_pending).toBe(due);
          expect(after[0].updated_date.getTime()).toBeGreaterThanOrEqual(
            before[0].updated_date.getTime()
          );
          expect(after).toEqual([
            {
              ...before[0],
              pending: due,
              sale_total: scenario === 'larger basket' ? 300 : 200,
              updated_date: after[0].updated_date,
            },
          ]);
        } else {
          expect(after).toEqual(before);
        }
        expect((await db.collection('customers').findOne({ _id: buyer })).balance).toBe(0);
      });

      test('removing a paid Captain item and paying UPI cannot replace the collected total', async () => {
        await connection.db.dropDatabase();
        const { ObjectId } = require('mongodb');
        const sale = {
          _id: new ObjectId(SALE_ID),
          branch_id: new ObjectId(BRANCH_ID),
          license: new ObjectId(LICENSE_ID),
          sales_id: 'TEST-0027',
          payment_status: 'Paid',
          sale_process: 'KOT',
          sales_total: 357,
          paid_amount: 357,
          partial_balance: 357,
          payment_pending: 0,
          payment_mode: 'Mixed',
          multi_payment: { UPI: 299.96, Cash: 57.04 },
          captain_payment_plan: 'test-paid-plan',
          items: [
            {
              item_id: '64f8f2f4c2b9c0a1e4b11112',
              item_name: 'Baby Corn 65',
              item_quantity: 1,
              item_price: 180,
              tax: 5,
            },
            {
              item_id: ITEM_ID,
              item_name: 'Blackcurrant Mojito',
              item_quantity: 1,
              item_price: 160,
              tax: 5,
            },
          ],
        };
        await connection.db.collection('sales').insertOne(sale);
        const journal = {
          _id: sale.captain_payment_plan,
          state: 'paid',
          payments: [{ amountMinor: 35700 }],
        };
        await connection.db.collection('captain_payment_plans').insertOne(journal);
        BaseModel.getDb.mockResolvedValue(connection.db);
        salesRepository.getById.mockImplementation(() => Model.findById(SALE_ID));
        const result = await salesService.processSale(
          makeSaleData({
            sales_total: '168',
            payment_mode: 'UPI',
            multi_payment: { UPI: 168 },
            items: [makeItemPayload({ item_quantity: '1', sale_inline_item_price: 160, tax: 5 })],
          }),
          SALE_ID,
          'Edit',
          makeContext()
        );
        expect(result.status).toBe(false);
        expect(result.message).toMatch(/already paid.*Return items/);
        expect(await connection.db.collection('sales').findOne({ _id: sale._id })).toEqual(sale);
        expect(
          await connection.db.collection('captain_payment_plans').findOne({ _id: journal._id })
        ).toEqual(journal);
        mockItemRepositoryInstance.findItemById.mockResolvedValue(
          makeItemDoc({ selling_price: 160, tax: 5, tax_type: 'exclusive', track_inventory: false })
        );
        const prepared = await salesService.processSale(
          makeSaleData({
            sales_total: '168',
            payment_mode: 'UPI',
            multi_payment: { UPI: 168 },
            items: [
              makeItemPayload({
                item_quantity: '1',
                sale_inline_item_price: 160,
                tax: 5,
                tax_type: 'exclusive',
              }),
            ],
          }),
          SALE_ID,
          'Edit',
          makeContext(),
          { preparePaidEdit: true }
        );
        expect(prepared.status).toBe(true);
        expect(prepared.data.sales_total).toBe(168);
        expect(prepared.data.items).toHaveLength(1);
        expect(await connection.db.collection('sales').findOne({ _id: sale._id })).toEqual(sale);
        expect(salesRepository.save).not.toHaveBeenCalled();
        expect(mockItemRepositoryInstance.updateStock).not.toHaveBeenCalled();
        expect(mockRegisterRepositoryInstance.updateSaleRegisterEntry).not.toHaveBeenCalled();
      });

      test.each(['KOT', 'Hold'])(
        'two full desktop %s edits compete for capacity without losing either order',
        async (initialProcess) => {
          await connection.db.dropDatabase();
          const { ObjectId } = require('mongodb');
          const branchId = new ObjectId(BRANCH_ID),
            license = new ObjectId(LICENSE_ID);
          await connection.db
            .collection('branches')
            .insertOne({ _id: branchId, license, table_options: true, table_order_limit: 0 });
          await connection.db.collection('tableorder').insertOne({
            _id: new ObjectId(),
            branch_id: branchId,
            license,
            tableorder_value: 'T1',
            capacity: 3,
            max_capacity: 3,
          });
          const ids = [SALE_ID, '64f8f2f4c2b9c0a1e4b55556'];
          for (const id of ids)
            await Model.create({
              _id: id,
              branch_id: branchId,
              license,
              sales_id: 'INV-' + id,
              payment_status: 'Unpaid',
              payment_pending: 100,
              sale_process: initialProcess,
              table_number: 'T1',
              person_count: initialProcess === 'Hold' ? 2 : 1,
              dine_type: 'Dine-in',
              items: [],
              changes: [],
            });
          BaseModel.getDb.mockResolvedValue(connection.db);
          salesRepository.getById.mockImplementation((id) => Model.findById(id));
          salesRepository.save.mockImplementation((doc) => doc.save());
          const results = await Promise.all(
            ids.map((id) =>
              salesService.processSale(
                makeSaleData({
                  person_count: 2,
                  table_number: 'T1',
                  dine_type: 'Dine-in',
                  sale_process: 'KOT',
                  partial_balance: 0,
                  payment_mode: '',
                }),
                id,
                'Edit',
                makeContext({ branchSettings: { table_options: true } })
              )
            )
          );
          expect(results.filter((result) => result.status)).toHaveLength(1);
          const rows = await Model.collection.find({}).toArray();
          expect(rows).toHaveLength(2);
          expect(
            rows
              .filter((row) => row.sale_process === 'KOT')
              .reduce((sum, row) => sum + row.person_count, 0)
          ).toBe(initialProcess === 'Hold' ? 2 : 3);
          const claims = await connection.db.collection('table_seating').findOne({});
          expect(claims.claims.filter((row) => row.kind === 'legacy-edit')).toEqual([]);
        }
      );

      test.each([false, true])(
        'Captain raw order state survives hydration; concurrent cancellation=%s',
        async (cancel) => {
          const mongoose = require('mongoose');
          const RawState =
            connection.models.RawState ||
            connection.model(
              'RawState',
              new mongoose.Schema({
                payment_status: String,
                sale_process: String,
                partial_balance: { type: Number, default: 0 },
              }),
              'raw_state_sales'
            );
          await RawState.collection.deleteMany({});
          await RawState.collection.insertOne({
            _id: new mongoose.Types.ObjectId(SALE_ID),
            payment_status: 'Unpaid',
            sale_process: 'KOT',
            order_state: 'accepted',
            items: [],
            changes: [],
          });
          const original = await RawState.findById(SALE_ID);
          expect(original.order_state).toBeUndefined();
          expect(original.get('order_state')).toBe('accepted');
          salesRepository.getById
            .mockResolvedValueOnce(original)
            .mockImplementationOnce(() => RawState.findById(SALE_ID));
          salesRepository.save.mockImplementation(async (doc) => {
            if (cancel)
              await RawState.collection.updateOne(
                { _id: original._id },
                { $set: { order_state: 'cancelled' } }
              );
            return doc.save();
          });
          const result = await salesService.processSale(
            makeSaleData(),
            SALE_ID,
            'Edit',
            makeContext()
          );
          expect(result.status).toBe(!cancel);
          const stored = await RawState.collection.findOne({ _id: original._id });
          expect(stored.order_state).toBe(cancel ? 'cancelled' : 'accepted');
        }
      );

      test('legacy missing payment fields remain editable after Mongoose supplies defaults', async () => {
        await Model.deleteMany({});
        const { ObjectId } = require('mongodb');
        await Model.collection.insertOne({
          _id: new ObjectId(SALE_ID),
          branch_id: BRANCH_ID,
          license: LICENSE_ID,
          sales_id: 'INV-LEGACY',
          payment_status: 'Unpaid',
          payment_pending: 100,
          sale_process: 'KOT',
          items: [],
          changes: [],
        });
        const original = await Model.findById(SALE_ID);
        expect(original.partial_balance).toBe(0);
        expect(original.$isDefault('partial_balance')).toBe(true);
        salesRepository.getById
          .mockResolvedValueOnce(original)
          .mockImplementationOnce(() => Model.findById(SALE_ID));
        salesRepository.save.mockImplementation((doc) => doc.save());
        const result = await salesService.processSale(
          makeSaleData(),
          SALE_ID,
          'Edit',
          makeContext()
        );
        expect(result.status).toBe(true);
        expect(salesRepository.save).toHaveBeenCalledTimes(1);
      });

      test.each(
        [
          ['payment_status', 'Paid'],
          ['paid_amount', 50],
          ['partial_balance', 50],
          ['partial_amounts', 50],
          ['payment_pending', 0],
          ['sale_process', 'Add'],
          ['floor_closed_at', new Date('2026-10-01T06:00:00Z')],
          ['order_state', 'cancelled'],
        ].flatMap(([field, value]) => ['reload', 'save'].map((stage) => [stage, field, value]))
      )('does not overwrite newer state at %s: %s or move stock', async (stage, field, value) => {
        await Model.deleteMany({});
        const original = await Model.create({
          _id: SALE_ID,
          branch_id: BRANCH_ID,
          license: LICENSE_ID,
          sales_id: 'INV-FENCE',
          payment_status: 'Unpaid',
          payment_pending: 100,
          sale_process: 'KOT',
          items: [],
          changes: [],
        });
        salesRepository.getById.mockResolvedValueOnce(original).mockImplementationOnce(async () => {
          if (stage === 'reload')
            await Model.collection.updateOne({ _id: original._id }, { $set: { [field]: value } });
          return Model.findById(original._id);
        });
        salesRepository.save.mockImplementation(async (doc) => {
          if (stage === 'save')
            await Model.collection.updateOne({ _id: original._id }, { $set: { [field]: value } });
          return doc.save();
        });
        const result = await salesService.processSale(
          makeSaleData(),
          SALE_ID,
          'Edit',
          makeContext()
        );
        expect(result.status).toBe(false);
        expect(salesRepository.save).toHaveBeenCalledTimes(1);
        expect(await Model.collection.findOne({ _id: original._id })).toEqual({
          ...original.toObject(),
          [field]: value,
        });
        expect(mockItemRepositoryInstance.updateStock).not.toHaveBeenCalled();
        expect(mockStockLogsRepositoryInstance.createStockLog).not.toHaveBeenCalled();
        expect(mockRegisterRepositoryInstance.updateSaleRegisterEntry).not.toHaveBeenCalled();
      });
    });

    beforeEach(() => {
      mockItemRepositoryInstance.findItemById.mockResolvedValue(makeItemDoc());
    });

    test('returns status false when sale not found for edit', async () => {
      salesRepository.getById.mockResolvedValue(null);

      const result = await salesService.processSale(makeSaleData(), SALE_ID, 'Edit', makeContext());
      expect(result.status).toBe(false);
      expect(result.message).toBe('Sale not found for update');
    });

    test('desktop payment preserves served quantities stored outside the Mongoose schema', async () => {
      const mongoose = require('mongoose');
      const Model =
        mongoose.models.TakeawayPaymentSnapshot ||
        mongoose.model(
          'TakeawayPaymentSnapshot',
          new mongoose.Schema(
            {
              items: Array,
              changes: Array,
              kitchen_required: Boolean,
              floor_lifecycle: Boolean,
              payment_status: String,
              sale_process: String,
              sales_id: String,
              dine_type: String,
            },
            { strict: true }
          )
        );
      const doc = Model.hydrate({
        _id: SALE_ID,
        sales_id: 'TA-PAID',
        sale_process: 'KOT',
        payment_status: 'Unpaid',
        dine_type: 'Take away',
        kitchen_required: true,
        floor_lifecycle: true,
        items: [{ item_id: ITEM_ID, item_quantity: 2, item_price: 100 }],
        changes: [{ items: [{ item_id: ITEM_ID, item_quantity: 2, process: 'add' }] }],
        kitchen_service: { c0i0: { quantity: 2, by: 'staff' } },
      });
      expect(doc.kitchen_service).toBeUndefined();
      expect(doc.toObject().kitchen_service.c0i0.quantity).toBe(2);
      const set = jest.spyOn(doc, 'set');
      salesRepository.getById.mockResolvedValue(doc);
      const result = await salesService.processSale(
        makeSaleData({ dine_type: 'Take away' }),
        SALE_ID,
        'Edit',
        makeContext()
      );
      expect(result.status).toBe(true);
      expect(set.mock.calls[0][0].kitchen_closed).toBe(true);
    });

    test('calls salesRepository.save for edit mode', async () => {
      const fakeSaleDoc = {
        items: [
          {
            item_id: ITEM_ID,
            item_quantity: 1,
            item_name: 'Test',
            item_sku: 'SKU001',
            item_status: '',
            item_unit: 'qty',
            item_price: 100,
          },
        ],
        changes: [],
        set: jest.fn(),
        sales_id: 'INV000001',
      };
      salesRepository.getById
        .mockResolvedValueOnce(fakeSaleDoc) // first call: fetch existing
        .mockResolvedValueOnce(fakeSaleDoc); // second call: fetch for update

      const result = await salesService.processSale(makeSaleData(), SALE_ID, 'Edit', makeContext());
      expect(salesRepository.save).toHaveBeenCalledTimes(1);
      expect(result.status).toBe(true);
    });

    test('desktop Modify retains a Captain line and its agreed price after catalogue changes', async () => {
      const pricing = require('../../../src/services/pricing-authority');
      const doc = {
        items: [
          {
            item_id: ITEM_ID,
            line_id: 'phone-line-1',
            item_quantity: 1,
            item_price: 100,
            held: true,
            seat: 2,
            course: 'Main',
            allergies: ['milk'],
            pricing: pricing.resolve({ product: makeItemDoc(), submitted: 100 }),
          },
        ],
        changes: [],
        set: jest.fn(),
        sales_id: 'INV-EDIT',
      };
      salesRepository.getById.mockResolvedValue(doc);
      mockItemRepositoryInstance.findItemById.mockResolvedValue(
        makeItemDoc({ selling_price: 150 })
      );
      const result = await salesService.processSale(makeSaleData(), SALE_ID, 'Edit', makeContext());
      expect(result.status).toBe(true);
      const saved = doc.set.mock.calls[0][0];
      expect(saved.items[0]).toMatchObject({
        line_id: 'phone-line-1',
        held: true,
        seat: 2,
        course: 'Main',
        allergies: ['milk'],
        pricing: { selling_price: 100 },
      });
    });

    test('desktop billing a staff order retains its agreed price despite a stale inline quote', async () => {
      const pricing = require('../../../src/services/pricing-authority');
      const doc = {
        channel: 'tableside',
        items: [
          {
            item_id: ITEM_ID,
            line_id: 'phone-line-1',
            item_quantity: 1,
            item_price: 100,
            pricing: pricing.resolve({ product: makeItemDoc(), submitted: 100 }),
          },
        ],
        changes: [],
        set: jest.fn(),
        sales_id: 'INV-STAFF',
      };
      salesRepository.getById.mockResolvedValue(doc);
      mockItemRepositoryInstance.findItemById.mockResolvedValue(
        makeItemDoc({ selling_price: 150 })
      );
      const data = makeSaleData();
      data.items[0].sale_inline_item_price = 999;
      const result = await salesService.processSale(data, SALE_ID, 'Edit', makeContext());
      expect(result.status).toBe(true);
      expect(doc.set.mock.calls[0][0].items[0].pricing.selling_price).toBe(100);
    });

    test('desktop edit cannot bypass the seating move protocol', async () => {
      const doc = {
        _id: SALE_ID,
        items: [],
        changes: [],
        set: jest.fn(),
        sales_id: 'INV1',
        seating_request_id: 'claim-1',
        table_number: 'T1',
        person_count: 2,
        dine_type: 'Dine-in',
      };
      salesRepository.getById.mockResolvedValue(doc);
      BaseModel.getDb.mockResolvedValue({
        collection: () => ({
          findOne: async () => ({
            claims: [
              {
                id: 'claim-1',
                order_id: SALE_ID,
                state: 'submitting',
                tables: ['t1'],
                labels: ['T1'],
              },
            ],
          }),
        }),
      });
      const result = await salesService.processSale(
        makeSaleData({ table_number: 'T2' }),
        SALE_ID,
        'Edit',
        makeContext()
      );
      expect(result.status).toBe(false);
      expect(result.message).toContain('Change the seating group');
      expect(doc.set).not.toHaveBeenCalled();
      expect(salesRepository.save).not.toHaveBeenCalled();
    });
    test('ordinary desktop item edits retain an atomic seating identity condition', async () => {
      const at = new Date('2026-09-30T10:00:00Z');
      const doc = {
        _id: SALE_ID,
        items: [],
        changes: [],
        set: jest.fn(),
        sales_id: 'INV1',
        updated_date: at,
        seating_request_id: 'claim-1',
        table_number: 'T1',
        person_count: 2,
        dine_type: 'Dine-in',
      };
      salesRepository.getById.mockResolvedValue(doc);
      BaseModel.getDb.mockResolvedValue({
        collection: () => ({
          findOne: async () => ({
            claims: [
              {
                id: 'claim-1',
                order_id: SALE_ID,
                state: 'submitting',
                tables: ['t1'],
                labels: ['T1'],
              },
            ],
          }),
        }),
      });
      const result = await salesService.processSale(makeSaleData(), SALE_ID, 'Edit', makeContext());
      expect(result.status).toBe(true);
      expect(doc.$where).toMatchObject({ seating_request_id: 'claim-1', updated_date: at });
      expect(salesRepository.save).toHaveBeenCalledWith(doc);
    });

    test('settling an open table records the payment instead of erasing it', async () => {
      /*
       * Owner, twice: "when payment done table not cleared from active order
       * ( KOT page )" and "after taking payment its not going rom screen."
       *
       * It was never the screen. getTablesWithActiveOrders asks for
       * sale_process 'KOT' AND payment_status 'Unpaid', so a table leaves the
       * floor by being PAID. The Table-Order override in processSale ran on
       * every write, including the one the till sends to settle the bill, and
       * put the sale back to Unpaid with paid_amount 0 and the whole total
       * outstanding. The table could never clear, and the payment was thrown
       * away on the way in - which is the worse half.
       *
       * The override still has to exist: a captain order arrives with
       * `payment_status: "cash"` and a QR order with "Upi", both METHODS, and
       * reading those as a status let a bill close before anybody paid. The
       * Add-mode test pins that a NEW table order is Unpaid whatever method
       * is on it. The line is drawn at an EXISTING order being given a status
       * this service derived from a real payment.
       */
      const openOnTheFloor = {
        date: new Date('2026-10-06T18:20:00Z'),
        created_date: new Date('2026-10-06T18:20:00Z'),
        items: [],
        changes: [],
        set: jest.fn(),
        sales_id: 'SB1D2-000032',
        sale_method: 'Table-Order',
        sale_process: 'KOT',
        payment_status: 'Unpaid',
        table_number: 'T2',
      };
      salesRepository.getById.mockResolvedValue(openOnTheFloor);

      await salesService.processSale(
        makeSaleData({ sale_method: 'Table-Order', payment_status: 'Paid' }),
        SALE_ID,
        'Edit',
        makeContext()
      );

      expect(openOnTheFloor.set).toHaveBeenCalled();
      const saved = Object.assign({}, ...openOnTheFloor.set.mock.calls.map((c) => c[0] || {}));
      expect(saved.payment_status).toBe('Paid');
      expect(saved.date.getTime()).toBeGreaterThan(openOnTheFloor.date.getTime());
      expect(saved.settled_at).toEqual(saved.date);
      expect(saved.order_date).toEqual(openOnTheFloor.created_date);
      /* Nothing outstanding. Before the fix this was the whole bill again,
         because the override rewrote it from the total every time. */
      expect(Number(saved.payment_pending)).toBe(0);
      /* Still a table order in history; the STATUS is what clears the floor. */
      expect(saved.sale_process).toBe('KOT');
      expect(saved.floor_lifecycle).toBe(true);
      expect(kotNotifications).toEqual([]);
    });

    test.each(['Cash', 'Upi', 'Card', 'Cash,Upi'])(
      'desktop settles a synchronized order without local seating claims using %s',
      async (payment_mode) => {
        const doc = {
          _id: SALE_ID,
          items: [],
          changes: [],
          set: jest.fn(),
          sales_id: 'SYNC-1',
          sale_method: 'Table-Order',
          sale_process: 'KOT',
          payment_status: 'Unpaid',
          seating_request_id: 'remote-claim',
          table_number: 'T2',
          person_count: 2,
          dine_type: 'Dine-in',
          updated_date: new Date('2026-10-02T10:00:00Z'),
        };
        salesRepository.getById.mockResolvedValue(doc);
        const findOne = jest.fn().mockResolvedValue(null);
        const updateOne = jest.fn();
        BaseModel.getDb.mockResolvedValue({ collection: () => ({ findOne, updateOne }) });
        const result = await salesService.processSale(
          makeSaleData({
            sale_method: 'Table-Order',
            payment_mode,
            table_number: 'T2',
            person_count: 2,
            ...(payment_mode === 'Cash,Upi' ? { multi_payment: { Cash: 100, Upi: 100 } } : {}),
          }),
          SALE_ID,
          'Edit',
          makeContext()
        );
        expect(result.status).toBe(true);
        expect(doc.set).toHaveBeenCalledWith(
          expect.objectContaining({
            payment_status: 'Paid',
            partial_balance: 200,
            table_number: 'T2',
          })
        );
        expect(doc.$where).toMatchObject({
          payment_status: 'Unpaid',
          seating_request_id: 'remote-claim',
          table_number: 'T2',
        });
        expect(salesRepository.save).toHaveBeenCalledWith(doc);
      }
    );

    test.each([
      ['Hold', 'Unpaid', '2026-01-01T00:00:00.001Z'],
      ['Hold', 'Unpaid', null],
      ['Hold', 'Paid', '2026-01-01T00:00:00.000Z'],
      ['Edit', 'Unpaid', '2026-01-01T00:00:00.000Z'],
    ])(
      'rejects stale parked checkout %s %s %s before claiming the register',
      async (sale_process, payment_status, expected_hold_revision) => {
        salesRepository.getById.mockResolvedValue({
          _id: SALE_ID,
          updated_date: new Date('2026-01-01T00:00:00Z'),
          sale_process,
          payment_status,
        });
        const result = await salesService.processSale(
          { ...makeSaleData(), expected_hold_revision },
          SALE_ID,
          'Edit',
          makeContext()
        );
        expect(result).toMatchObject({
          status: false,
          data: {
            code: 'hold_changed',
            stillParked: sale_process === 'Hold' && payment_status === 'Unpaid',
          },
        });
        expect(mockRegisterRepositoryInstance.beginParkedCheckout).not.toHaveBeenCalled();
        expect(salesRepository.save).not.toHaveBeenCalled();
      }
    );

    test.each([
      ['KWD', 3],
      ['INR', 3],
    ])(
      'prevents repricing a parked %s bill with %i decimals in a two-place INR outlet',
      async (currencyCode, currencyDigits) => {
        salesRepository.getById.mockResolvedValue({
          _id: SALE_ID,
          sale_process: 'Hold',
          payment_status: 'Unpaid',
          currencyCode,
          currencyDigits,
        });
        const result = await salesService.processSale(
          makeSaleData(),
          SALE_ID,
          'Edit',
          makeContext({ branchSettings: { currencyCode: 'INR' } })
        );
        expect(result).toMatchObject({
          status: false,
          data: {
            code: 'hold_changed',
            stillParked: true,
            currencyChanged: true,
            parkedCurrency: currencyCode,
            parkedDigits: currencyDigits,
            outletCurrency: 'INR',
            outletDigits: 2,
          },
        });
        expect(mockRegisterRepositoryInstance.validateSessionOwner).not.toHaveBeenCalled();
        expect(salesRepository.save).not.toHaveBeenCalled();
      }
    );

    test.each(['199.99', '200.01', '', null, undefined, 'invalid', '1e101'])(
      'refuses parked cash when displayed total %p differs before register or stock writes',
      async (sales_total) => {
        const updated_date = new Date('2026-01-01T00:00:00Z');
        const doc = {
          _id: SALE_ID,
          items: [],
          changes: [],
          set: jest.fn(),
          sales_id: 'SALE-7',
          sale_process: 'Hold',
          updated_date,
          payment_status: 'Unpaid',
          cashregister_id: '64f8f2f4c2b9c0a1e4b66666',
        };
        salesRepository.getById.mockResolvedValue(doc);
        BaseModel.getDb.mockResolvedValue({
          collection: () => ({ findOne: async () => makeItemDoc({ track_inventory: false }) }),
        });
        mockRegisterRepositoryInstance.beginParkedCheckout.mockResolvedValue({
          attempt: 'attempt',
          finish: jest.fn(),
        });
        const result = await salesService.processSale(
          makeSaleData({
            register_id: '64f8f2f4c2b9c0a1e4b77777',
            expected_hold_revision: updated_date.toISOString(),
            sales_total,
          }),
          SALE_ID,
          'Edit',
          makeContext()
        );
        expect(result).toMatchObject({
          status: false,
          data: {
            code: 'hold_changed',
            stillParked: true,
            amountChanged: true,
            currentMinor: 20000,
            digits: 2,
          },
        });
        expect(mockRegisterRepositoryInstance.beginParkedCheckout).not.toHaveBeenCalled();
        expect(salesRepository.save).not.toHaveBeenCalled();
      }
    );

    test.each([
      ['Hold', false],
      ['KOT', false],
      ['Add', false],
      ['Edit', false],
      ['Add', true],
    ])(
      'unpaid %s reserves the receiving register before payment (partial %s)',
      async (sale_process, partial) => {
        const source = '64f8f2f4c2b9c0a1e4b66666',
          target = '64f8f2f4c2b9c0a1e4b77777';
        const doc = {
          _id: SALE_ID,
          items: [],
          changes: [],
          set: jest.fn(),
          sales_id: 'SALE-7',
          sale_process,
          updated_date: new Date('2026-01-01T00:00:00Z'),
          sales_description: 'Collect today',
          payment_status: 'Unpaid',
          cashregister_id: source,
        };
        salesRepository.getById.mockResolvedValue(doc);
        const ledger = { findOne: jest.fn(), updateOne: jest.fn() };
        BaseModel.getDb.mockResolvedValue({
          collection: (name) =>
            name === 'transaction'
              ? ledger
              : {
                  findOne: async () => makeItemDoc({ track_inventory: false }),
                },
        });
        const finish = jest.fn();
        const reserve = mockRegisterRepositoryInstance.beginParkedCheckout;
        reserve.mockResolvedValue({ attempt: 'attempt', finish });
        const result = await salesService.processSale(
          makeSaleData({
            register_id: target,
            ...(partial
              ? { partial_check: 'true', partial_balance: '75', multi_payment: { Cash: 75 } }
              : {}),
            ...(sale_process === 'Hold'
              ? { expected_hold_revision: doc.updated_date.toISOString(), sales_total: '200.00' }
              : {}),
          }),
          SALE_ID,
          'Edit',
          makeContext()
        );
        expect(result).toMatchObject({ status: true });
        if (partial)
          expect(ledger.updateOne).toHaveBeenCalledWith(
            expect.any(Object),
            expect.objectContaining({ $set: expect.objectContaining({ pending: 125 }) })
          );
        expect(reserve).toHaveBeenCalledWith(
          expect.objectContaining({
            registerId: target,
            sourceRegisterId: source,
            sourceProcess: sale_process,
            entry: expect.objectContaining({
              register_amount: partial ? 75 : 200,
              register_paymentmode: 'Cash',
              ...(partial ? { register_pending: 125 } : {}),
            }),
          })
        );
        if (sale_process === 'Hold') {
          expect(doc.$where).toMatchObject({
            updated_date: doc.updated_date,
            sales_description: doc.sales_description,
          });
        }
        expect(reserve.mock.invocationCallOrder[0]).toBeLessThan(
          salesRepository.save.mock.invocationCallOrder[0]
        );
        expect(finish.mock.invocationCallOrder[0]).toBeGreaterThan(
          salesRepository.save.mock.invocationCallOrder[0]
        );
        expect(mockRegisterRepositoryInstance.updateSaleRegisterEntry).not.toHaveBeenCalled();
      }
    );
    test('updates register entry for edit mode', async () => {
      const fakeSaleDoc = { items: [], changes: [], set: jest.fn(), sales_id: 'INV000001' };
      salesRepository.getById.mockResolvedValue(fakeSaleDoc);

      await salesService.processSale(
        makeSaleData({ register_id: 'reg001' }),
        SALE_ID,
        'Edit',
        makeContext()
      );
      expect(mockRegisterRepositoryInstance.updateSaleRegisterEntry).toHaveBeenCalled();
    });
  });

  // ── processSale – transaction/partial payment ─────────────────────────────

  describe('processSale – partial payment transaction', () => {
    beforeEach(() => {
      mockItemRepositoryInstance.findItemById.mockResolvedValue(makeItemDoc());

      const mockCollection = {
        insertOne: jest.fn().mockResolvedValue({}),
        findOne: jest.fn().mockResolvedValue(null),
        updateOne: jest.fn().mockResolvedValue({}),
      };
      BaseModel.getDb.mockResolvedValue({ collection: jest.fn(() => mockCollection) });
    });

    test('inserts transaction record when partial_check is true (Add mode)', async () => {
      const data = makeSaleData({
        partial_check: 'true',
        partial_balance: '100',
        payment_mode: 'Cash',
      });
      const result = await salesService.processSale(data, '', 'Add', makeContext());
      expect(result.status).toBe(true);
      expect(BaseModel.getDb).toHaveBeenCalled();
    });

    function walletFixture({ balance = 300, conflict = false, currency = 'INR' } = {}) {
      const customers = {
        findOne: jest.fn().mockResolvedValue({ balance }),
        updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
      };
      const transaction = {
        findOne: jest.fn().mockResolvedValue(conflict ? { _id: BRANCH_ID } : null),
        aggregate: () => ({ toArray: async () => [{ balance }] }),
        insertOne: jest.fn().mockResolvedValue({}),
      };
      const branches = { findOne: async () => ({ currency }) };
      BaseModel.getDb.mockResolvedValue({
        collection: (name) => {
          const collection = {
            customers,
            transaction,
            branches,
            price_lists: { findOne: async () => null },
          }[name];
          if (!collection) throw Error('Missing wallet fixture: ' + name);
          return collection;
        },
      });
      return { transaction, customers };
    }

    test.each([
      ['incompatible deposit', { conflict: true }],
      ['changed outlet', { currency: 'USD' }],
      ['stale balance', { balance: 100 }],
      ['empty wallet', { balance: 0 }],
    ])('refuses %s before posting the sale, stock or debit', async (_, fixture) => {
      const { transaction, customers } = walletFixture(fixture);
      const result = await salesService.processSale(
        makeSaleData({
          partial_check: 'true',
          partial_balance: '200',
          wallet_check: 'true',
          customer_current_balance: '300',
        }),
        '',
        'Add',
        makeContext({ branchSettings: { currency: 'INR' } })
      );
      expect(result.status).toBe(false);
      expect(salesRepository.createSaleUnique).not.toHaveBeenCalled();
      expect(mockItemRepositoryInstance.deductStockIfAvailable).not.toHaveBeenCalled();
      expect(transaction.insertOne).not.toHaveBeenCalled();
      expect(customers.updateOne).not.toHaveBeenCalled();
    });

    test.each(['currency', 'history'])(
      'explains the %s hold only on explicit tender review',
      async (reason) => {
        const { transaction, customers } = walletFixture({ conflict: reason === 'currency' });
        const data = makeSaleData({ sales_total: 200 });
        const customer = { _id: data.customer_id, balance: 300 };
        mockCustomerRepositoryInstance.findById.mockResolvedValue(customer);
        if (reason === 'history')
          customers.findOne.mockResolvedValue({ ...customer, wallet_history: { entries: 4 } });
        const context = makeContext({
          counterCheckout: true,
          branchSettings: { currency: 'INR', cash_register_enable: false },
        });
        const scan = await salesService.previewSale(data, {
          ...context,
          counterWalletPreview: 'available',
        });
        expect(scan.data.walletIssue).toBeUndefined();
        expect(transaction.findOne).not.toHaveBeenCalled();
        const review = await salesService.previewSale(data, {
          ...context,
          counterWalletPreview: 'review',
        });
        expect(review.data).toMatchObject({
          wallet: null,
          walletIssue: reason,
          walletReview: true,
        });
        expect(transaction.insertOne).not.toHaveBeenCalled();
        expect(customers.updateOne).not.toHaveBeenCalled();
      }
    );

    test.each([70, 300])(
      'checks wallet %i only when opening tender and saves the exact reviewed split',
      async (balance) => {
        const { transaction } = walletFixture({ balance });
        const data = makeSaleData({ sales_total: 200 });
        mockCustomerRepositoryInstance.findById.mockResolvedValue({
          _id: data.customer_id,
          balance,
        });
        const context = makeContext({
          counterCheckout: true,
          branchSettings: { currency: 'INR', cash_register_enable: false },
        });
        const price = await salesService.previewSale(data, {
          ...context,
          counterWalletPreview: 'available',
        });
        expect(price.status || price.message).toBe(true);
        expect(price.data.walletReview).toBe(true);
        expect(price.data.wallet).toBeUndefined();
        expect(transaction.findOne).not.toHaveBeenCalled();
        const review = await salesService.previewSale(data, {
          ...context,
          counterWalletPreview: 'review',
        });
        const amount = Math.min(balance, 200);
        const remaining = 200 - amount;
        expect(review.data.wallet).toEqual({
          available: balance,
          amount,
          remaining,
          currency: 'INR',
          digits: 2,
        });
        const multi_payment = remaining ? { Wallet: amount, Cash: remaining } : { Wallet: amount };
        const result = await salesService.processSale(
          {
            ...data,
            ...(remaining ? { cash_received: 200 } : {}),
            counter_wallet: review.data.wallet,
            wallet_check: true,
            customer_current_balance: balance,
            partial_balance: 200,
            partial_check: true,
            payment_mode: Object.keys(multi_payment).join(', '),
            multi_payment,
          },
          '',
          'Add',
          { ...context, reviewCounterWallet: true }
        );
        expect(result).toMatchObject({
          status: true,
          data: { customer_balance: balance - amount },
        });
        expect(salesRepository.create.mock.calls[0][0]).toMatchObject({
          payment_status: 'Paid',
          wallet_amount: amount,
          payment_pending: 0,
          multi_payment,
          ...(remaining ? { cash_received: 200, change_due: 70 } : {}),
        });
        expect(transaction.insertOne).toHaveBeenCalledTimes(1);
        expect(transaction.insertOne).toHaveBeenCalledWith(
          expect.objectContaining({
            amount,
            type: 'out',
            wallet_unit_v1: true,
            currencyCode: 'INR',
          })
        );
      }
    );

    test.each([
      'currency',
      'cash',
      'amount',
      'permission',
      'total',
      'changed balance',
      'short cash',
      'precision',
    ])('refuses a changed counter wallet %s before stock or payment', async (scenario) => {
      const { transaction } = walletFixture({ balance: scenario === 'changed balance' ? 69 : 70 });
      const data = makeSaleData({
        sales_total: scenario === 'total' ? 199 : 200,
        partial_balance: 200,
        partial_check: true,
        wallet_check: true,
        customer_current_balance: 70,
        payment_mode: 'Wallet, Cash',
        counter_wallet: {
          available: 70,
          amount: scenario === 'amount' ? 71 : 70,
          remaining: 130,
          currency: scenario === 'currency' ? 'USD' : 'INR',
          digits: 2,
        },
        multi_payment: { Wallet: 70, Cash: scenario === 'cash' ? 129 : 130 },
        ...(scenario === 'short cash'
          ? { cash_received: 129 }
          : scenario === 'precision'
            ? { cash_received: 130.001 }
            : {}),
      });
      const result = await salesService.processSale(
        data,
        '',
        'Add',
        makeContext({
          counterCheckout: true,
          reviewCounterWallet: scenario !== 'permission',
          branchSettings: { currency: 'INR', cash_register_enable: false },
        })
      );
      expect(result.status).toBe(false);
      expect(result.message).toMatch(/wallet|cash received/i);
      expect(salesRepository.create).not.toHaveBeenCalled();
      expect(mockItemRepositoryInstance.deductStockIfAvailable).not.toHaveBeenCalled();
      expect(transaction.insertOne).not.toHaveBeenCalled();
    });

    test('a partial wallet debit preserves the remaining amount due', async () => {
      const { transaction } = walletFixture({ balance: 70 });
      const result = await salesService.processSale(
        makeSaleData({
          partial_check: 'true',
          partial_balance: '70',
          wallet_check: true,
          customer_current_balance: '70',
        }),
        '',
        'Add',
        makeContext({ branchSettings: { currency: 'INR' } })
      );
      expect(result.data.customer_balance).toBe(0);
      expect(salesRepository.create.mock.calls[0][0]).toMatchObject({
        wallet_amount: 70,
        payment_pending: 130,
      });
      expect(transaction.insertOne).toHaveBeenCalledWith(
        expect.objectContaining({ amount: 70, pending: 130 })
      );
    });

    test.each(['entry', 'balance'])(
      'a failed %s posting after save warns against repeating payment',
      async (failure) => {
        const { transaction, customers } = walletFixture();
        if (failure === 'entry') transaction.insertOne.mockRejectedValueOnce(new Error('offline'));
        else customers.updateOne.mockResolvedValueOnce({ matchedCount: 0 });
        const result = await salesService.processSale(
          makeSaleData({
            partial_check: 'true',
            partial_balance: '200',
            wallet_check: 'true',
            customer_current_balance: '300',
          }),
          '',
          'Add',
          makeContext({ branchSettings: { currency: 'INR' } })
        );
        expect(result).toMatchObject({
          status: false,
          stockUncertain: true,
          message: expect.stringContaining('Do not take payment again'),
        });
        expect(salesRepository.create).toHaveBeenCalledTimes(1);
        expect(transaction.insertOne).toHaveBeenCalledTimes(1);
        if (failure === 'entry') expect(customers.updateOne).not.toHaveBeenCalled();
      }
    );

    test('holding a basket never spends a selected wallet', async () => {
      const { transaction, customers } = walletFixture();
      const result = await salesService.processSale(
        makeSaleData({
          partial_check: 'true',
          partial_balance: '200',
          wallet_check: 'true',
          customer_current_balance: '300',
        }),
        '',
        'Hold',
        makeContext({ branchSettings: { currency: 'INR' } })
      );
      expect(result.status).toBe(true);
      expect(transaction.insertOne).not.toHaveBeenCalled();
      expect(customers.updateOne).not.toHaveBeenCalled();
    });

    test('uses wallet when wallet_check=true and balance covers full amount', async () => {
      const { transaction, customers } = walletFixture();
      const data = makeSaleData({
        partial_check: 'true',
        partial_balance: '200',
        payment_mode: 'Cash',
        wallet_check: 'true',
        customer_current_balance: '300',
      });
      const result = await salesService.processSale(
        data,
        '',
        'Add',
        makeContext({ branchSettings: { currency: 'INR' } })
      );
      expect(result.status).toBe(true);
      expect(salesRepository.create.mock.calls[0][0].wallet_amount).toBe(200);
      expect(result.data.customer_balance).toBe(100);
      expect(transaction.insertOne).toHaveBeenCalledWith(
        expect.objectContaining({
          currencyCode: 'INR',
          currencyDigits: 2,
          amount: 200,
          type: 'out',
        })
      );
      expect(customers.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ balance: 300 }),
        expect.objectContaining({ $set: expect.objectContaining({ balance: 100 }) })
      );
    });
  });

  // ── getSaleById ───────────────────────────────────────────────────────────

  describe('getSaleById', () => {
    test('returns null when id is falsy', async () => {
      const result = await salesService.getSaleById(null);
      expect(result).toBeNull();
      expect(salesRepository.getById).not.toHaveBeenCalled();
    });

    test('delegates to salesRepository.getById', async () => {
      const mockSale = { _id: 'sale1', sales_id: 'INV000001' };
      salesRepository.getById.mockResolvedValue(mockSale);

      const result = await salesService.getSaleById('sale1');
      expect(salesRepository.getById).toHaveBeenCalledWith('sale1', expect.any(Object));
      expect(result).toBe(mockSale);
    });
  });

  // ── updateSaleStatus ──────────────────────────────────────────────────────

  describe('updateSaleStatus', () => {
    test('throws NotFoundError when sale not found', async () => {
      salesRepository.getById.mockResolvedValue(null);
      await expect(salesService.updateSaleStatus({ id: 'x', status: 'completed' })).rejects.toThrow(
        NotFoundError
      );
    });

    test('throws BadRequestError when sale is already cancelled', async () => {
      salesRepository.getById.mockResolvedValue({ status: SALE_STATUS.CANCELLED });
      await expect(salesService.updateSaleStatus({ id: 'x', status: 'completed' })).rejects.toThrow(
        BadRequestError
      );
    });

    test('updates sale status and calls save', async () => {
      const mockSale = { status: SALE_STATUS.PENDING };
      salesRepository.getById.mockResolvedValue(mockSale);
      salesRepository.save.mockResolvedValue(mockSale);

      const result = await salesService.updateSaleStatus({
        id: 'sale1',
        status: SALE_STATUS.COMPLETED,
      });
      expect(mockSale.status).toBe(SALE_STATUS.COMPLETED);
      expect(salesRepository.save).toHaveBeenCalledWith(mockSale);
      expect(result).toBe(mockSale);
    });
  });

  // ── processSalePayment ────────────────────────────────────────────────────

  describe('processSalePayment', () => {
    test('throws NotFoundError when sale not found', async () => {
      salesRepository.getById.mockResolvedValue(null);
      await expect(
        salesService.processSalePayment({ id: 'x', amount: 100, method: 'Cash' })
      ).rejects.toThrow(NotFoundError);
    });

    test('throws BadRequestError when sale is already paid', async () => {
      salesRepository.getById.mockResolvedValue({ payment_status: PAYMENT_STATUS.PAID });
      await expect(
        salesService.processSalePayment({ id: 'x', amount: 50, method: 'Cash' })
      ).rejects.toThrow(BadRequestError);
    });

    test('appends payment and marks Paid when balance cleared', async () => {
      const mockSale = {
        payment_status: 'Partialy Paid',
        payments: [],
        paid_amount: 50,
        total: 100,
        balance: 50,
      };
      salesRepository.getById.mockResolvedValue(mockSale);
      salesRepository.save.mockResolvedValue(mockSale);

      const result = await salesService.processSalePayment({
        id: 'sale1',
        amount: 50,
        method: 'Cash',
      });

      expect(result.payments).toHaveLength(1);
      expect(result.paid_amount).toBe(100);
      expect(result.payment_status).toBe(PAYMENT_STATUS.PAID);
    });

    test('sets PARTIAL status when balance not fully cleared', async () => {
      const mockSale = {
        payment_status: 'Unpaid',
        payments: [],
        paid_amount: 0,
        total: 200,
        balance: 200,
      };
      salesRepository.getById.mockResolvedValue(mockSale);
      salesRepository.save.mockResolvedValue(mockSale);

      const result = await salesService.processSalePayment({
        id: 'sale1',
        amount: 50,
        method: 'Cash',
      });

      expect(result.payment_status).toBe(PAYMENT_STATUS.PARTIAL);
      expect(result.balance).toBe(150);
    });
  });

  // ── getSalesSummary ───────────────────────────────────────────────────────

  describe('getSalesSummary', () => {
    test('returns default summary when aggregate returns empty array', async () => {
      salesRepository.aggregate.mockResolvedValue([]);

      const result = await salesService.getSalesSummary({ branchId: BRANCH_ID });
      expect(result.totalSales).toBe(0);
      expect(result.totalAmount).toBe(0);
    });

    test('returns first aggregate result when present', async () => {
      const summary = { totalSales: 5, totalAmount: 1000, totalPaid: 800, totalBalance: 200 };
      salesRepository.aggregate.mockResolvedValue([summary]);

      const result = await salesService.getSalesSummary({ branchId: BRANCH_ID });
      expect(result).toBe(summary);
    });

    test('filters by startDate and endDate when provided', async () => {
      salesRepository.aggregate.mockResolvedValue([{ totalSales: 2 }]);

      await salesService.getSalesSummary({
        branchId: BRANCH_ID,
        startDate: '2024-01-01',
        endDate: '2024-01-31',
      });

      const pipeline = salesRepository.aggregate.mock.calls[0][0];
      const matchStage = pipeline.find((s) => s.$match);
      expect(matchStage.$match.createdAt).toBeDefined();
    });
  });

  // ── getSalesByProduct ─────────────────────────────────────────────────────

  describe('getSalesByProduct', () => {
    test('returns aggregation result from repository', async () => {
      const products = [{ _id: 'item1', quantitySold: 5, totalRevenue: 500 }];
      salesRepository.aggregate.mockResolvedValue(products);

      const result = await salesService.getSalesByProduct({ branchId: BRANCH_ID });
      expect(result).toBe(products);
    });
  });

  // ── getLatestSales ────────────────────────────────────────────────────────

  describe('getLatestSales', () => {
    test('parked pages and review distinguish an unnamed customer without sharing contact data', async () => {
      const options = { branchId: BRANCH_ID, licenseId: LICENSE_ID, holdOnly: true };
      salesRepository.aggregate.mockResolvedValue([
        { customer_id: BRANCH_ID, customer_phone: 'private', customer_name: '  ' },
        { customer_id: null, customer_name: '' },
        { customer_id: BRANCH_ID, customer_name: 'Willow' },
      ]);
      for (const query of [{ holdBefore: '' }, { holdId: String(BRANCH_ID) }]) {
        const [linked, guest, named] = await salesService.getLatestSales({ ...options, ...query });
        expect(linked.customer_linked).toBe(true);
        expect(linked).not.toHaveProperty('customer_id');
        expect(linked).not.toHaveProperty('customer_phone');
        expect(guest).not.toHaveProperty('customer_linked');
        expect(named).not.toHaveProperty('customer_linked');
      }
      const [recent] = await salesService.getLatestSales(options);
      expect(recent).not.toHaveProperty('customer_linked');
    });

    test.each([
      [{ currencyCode: 'KWD', currencyDigits: 3 }, 'KWD', 3],
      [{ currency_code: 'JPY' }, 'JPY', 0],
      [{ currencyCode: 'USD', currencyDigits: 4 }, 'USD', 4],
      [{ currencyCode: 'USD', currencyDigits: 8 }, 'USD', 2],
      [{ currencyCode: 'invalid', currencyDigits: -1 }, '', undefined],
      [{}, '', undefined],
    ])(
      'keeps the recorded denomination on the parked list and review %j',
      async (fields, code, digits) => {
        salesRepository.aggregate.mockResolvedValue([
          { _id: BRANCH_ID, ...fields, sales_total: 15.005 },
        ]);
        const options = { branchId: BRANCH_ID, licenseId: LICENSE_ID, holdOnly: true };
        for (const query of [{ holdBefore: '' }, { holdId: String(BRANCH_ID) }]) {
          const [row] = await salesService.getLatestSales({ ...options, ...query });
          expect(row.currencyCode).toBe(code);
          expect(row.currencyDigits).toBe(digits);
          expect(row.total_amount).toBe(15.005);
        }
        const [recent] = await salesService.getLatestSales(options);
        expect(recent).not.toHaveProperty('currencyCode');
        expect(recent).not.toHaveProperty('currencyDigits');
      }
    );

    test('seller attribution is name only on an enabled exact hold preview', async () => {
      const options = {
        branchId: BRANCH_ID,
        licenseId: LICENSE_ID,
        holdOnly: true,
        showSeller: true,
      };
      const preview = { ...options, holdId: BRANCH_ID };
      const sale = {
        _id: BRANCH_ID,
        sellerBranch: [{ _id: BRANCH_ID }],
        salesperson_credit: {
          id: 'private-id',
          code: 'private-code',
          name: '  Mei 林  ',
          cashier: 'private-cashier',
        },
      };
      salesRepository.aggregate.mockResolvedValue([sale]);
      const [result] = await salesService.getLatestSales(preview);
      expect(result.seller_name).toBe('Mei 林');
      expect(JSON.stringify(result)).not.toMatch(/private-|sellerBranch|salesperson_credit/);
      const stages = () => salesRepository.aggregate.mock.calls.at(-1)[0];
      const lookup = stages().at(-1).$lookup;
      expect(lookup.from).toBe('branches');
      expect(lookup.pipeline[0].$match).toEqual({
        _id: expect.anything(),
        license: LICENSE_ID,
        sales_team_enable: true,
      });
      expect(String(lookup.pipeline[0].$match._id)).toBe(BRANCH_ID);
      for (const request of [
        options,
        { ...options, holdBefore: '' },
        { ...preview, showSeller: false },
      ]) {
        const [row] = await salesService.getLatestSales(request);
        expect(row).not.toHaveProperty('seller_name');
        expect(stages().some((stage) => stage.$lookup?.from === 'branches')).toBe(false);
      }
      await salesService.getLatestSales(preview, { forCash: true });
      expect(stages().some((stage) => stage.$lookup?.from === 'branches')).toBe(false);
      for (const change of [
        { sellerBranch: [] },
        { salesperson_credit: { id: '', name: 'Unassigned' } },
      ]) {
        salesRepository.aggregate.mockResolvedValue([{ ...sale, ...change }]);
        expect((await salesService.getLatestSales(preview))[0]).not.toHaveProperty('seller_name');
      }
    });

    test('only a scoped exact hold preview includes display fields for each line', async () => {
      const item = {
        item_name: 'Tea',
        item_unit: 'Pc',
        item_quantity: '2',
        total_amount: 18,
        cost: 3,
      };
      salesRepository.aggregate.mockResolvedValue([
        {
          _id: BRANCH_ID,
          items: [item],
          sales_description: '  Collect Friday ',
          payment_description: 'Private',
        },
      ]);
      const options = { branchId: BRANCH_ID, licenseId: LICENSE_ID, holdOnly: true };
      const [summary] = await salesService.getLatestSales(options);
      expect(summary).not.toHaveProperty('items');
      expect(summary).not.toHaveProperty('sale_note');
      expect(summary).not.toHaveProperty('sales_description');
      const holdId = String(BRANCH_ID);
      const [preview] = await salesService.getLatestSales({ ...options, holdId });
      const pipeline = salesRepository.aggregate.mock.calls[1][0];
      expect(String(pipeline[0].$match._id)).toBe(holdId);
      expect(pipeline[0].$match.sale_process.$in).toEqual(['Hold']);
      expect(pipeline[0].$match.license).toBe(LICENSE_ID);
      expect(pipeline[0].$match.$or).toHaveLength(2);
      expect(preview.sale_note).toBe('Collect Friday');
      expect(preview).not.toHaveProperty('payment_description');
      expect(preview.items).toEqual([
        { item_name: 'Tea', item_unit: 'Pc', item_quantity: 2, total_amount: 18 },
      ]);
      for (const override of [
        { holdId: '' },
        { holdId: [] },
        { branchId: null },
        { licenseId: null },
      ]) {
        expect(await salesService.getLatestSales({ ...options, holdId, ...override })).toEqual([]);
      }
      expect(salesRepository.aggregate).toHaveBeenCalledTimes(2);
    });

    test('parked continuation scopes older visible records and rejects invalid cursors', async () => {
      salesRepository.aggregate.mockResolvedValue([]);
      const options = {
        branchId: BRANCH_ID,
        licenseId: LICENSE_ID,
        holdOnly: true,
        holdBefore: String(BRANCH_ID),
      };
      await salesService.getLatestSales(options);
      const pipeline = salesRepository.aggregate.mock.calls[0][0];
      expect(String(pipeline[0].$match._id.$lt)).toBe(options.holdBefore);
      expect(pipeline[0].$match.license).toBe(LICENSE_ID);
      expect(pipeline[0].$match.$or).toHaveLength(2);
      expect(pipeline.at(-1)).toEqual({ $limit: 21 });
      for (const invalid of [{ holdBefore: 'bad' }, { licenseId: null }, { branchId: null }]) {
        expect(await salesService.getLatestSales({ ...options, ...invalid })).toEqual([]);
      }
      expect(salesRepository.aggregate).toHaveBeenCalledTimes(1);
    });

    test('parked search keeps branch and license scope and treats punctuation literally', async () => {
      salesRepository.aggregate.mockResolvedValue([]);
      const options = {
        branchId: BRANCH_ID,
        licenseId: LICENSE_ID,
        holdOnly: true,
        holdSearch: ' A+B. ',
      };
      await salesService.getLatestSales(options);
      const [first] = salesRepository.aggregate.mock.calls[0][0];
      expect(first.$match.license).toBe(LICENSE_ID);
      expect(first.$match.$or).toHaveLength(2);
      expect(first.$match.$and[0].$or).toContainEqual({
        customer_name: { $regex: 'A\\+B\\.', $options: 'i' },
      });
      expect(first.$match.$and[0].$or).toHaveLength(3);
      await salesService.getLatestSales({ ...options, holdOnly: false });
      expect(salesRepository.aggregate.mock.calls[1][0][0].$match.$and).toBeUndefined();
      expect(await salesService.getLatestSales({ ...options, branchId: null })).toEqual([]);
      expect(salesRepository.aggregate).toHaveBeenCalledTimes(2);
    });
    test('paged hold lookup prefers a saved exact code and limits the list to one public hint', async () => {
      const sale = {
        sales_id: 'H-105',
        items: [
          {
            item_name: 'Tea',
            item_sku: '0001250',
            sale_inline_discount_value: 1.25,
            sale_inline_discount_pervalue: 8,
          },
          {
            item_name: 'Tea',
            item_sku: 'Tea+B.',
            barcode_id: '000125',
            sale_inline_discount_pervalue: 20,
            supplier_id: 'private',
          },
        ],
      };
      salesRepository.aggregate.mockResolvedValue([sale]);
      const options = {
        branchId: BRANCH_ID,
        licenseId: LICENSE_ID,
        holdOnly: true,
        holdBefore: '',
      };
      const [hit] = await salesService.getLatestSales({ ...options, holdSearch: '000125' });
      expect(hit).toMatchObject({ matched_item: 'Tea', matched_code: '000125' });
      expect(hit).not.toHaveProperty('items');
      expect(JSON.stringify(hit)).not.toContain('Tea+B.');
      const [sku] = await salesService.getLatestSales({ ...options, holdSearch: 'A+b.' });
      expect(sku.matched_code).toBe('Tea+B.');
      const [first] = salesRepository.aggregate.mock.calls[1][0];
      expect(first.$match.$and[0].$or).toContainEqual({
        'items.item_sku': { $regex: 'A\\+b\\.', $options: 'i' },
      });
      const [detail] = await salesService.getLatestSales({ ...options, holdId: 'a'.repeat(24) });
      expect(detail.items[1].codes).toEqual(['Tea+B.', '000125']);
      expect(detail.items[0].discountAmount).toBe(1.25);
      expect(detail.items[0]).not.toHaveProperty('discountPercent');
      expect(detail.items[1].discountPercent).toBe(20);
      expect(JSON.stringify(hit)).not.toContain('discount');
      expect(JSON.stringify(detail)).not.toContain('private');
      const [classic] = await salesService.getLatestSales({
        ...options,
        holdBefore: undefined,
        holdSearch: '000125',
      });
      expect(classic).not.toHaveProperty('matched_code');
      expect(classic).not.toHaveProperty('items');
    });

    test('paged hold search explains only item-only hits with one literal matching name', async () => {
      const sale = {
        sales_id: 'H-101',
        items: [null, { item_name: 'AxBz' }, { item_name: 'Tea a+b. 1' }, { item_name: 'A+B. 2' }],
        sales_description: 'Private note',
      };
      salesRepository.aggregate.mockResolvedValue([sale, { ...sale, customer_name: 'A+B.' }]);
      const options = {
        branchId: BRANCH_ID,
        licenseId: LICENSE_ID,
        holdOnly: true,
        holdBefore: '',
      };
      const [item, customer] = await salesService.getLatestSales({
        ...options,
        holdSearch: ' A+B. ',
      });
      const [first] = salesRepository.aggregate.mock.calls[0][0];
      expect(first.$match.$and[0].$or).toContainEqual({
        'items.item_name': { $regex: 'A\\+B\\.', $options: 'i' },
      });
      expect(item.matched_item).toBe('Tea a+b. 1');
      expect(item).not.toHaveProperty('items');
      expect(item).not.toHaveProperty('sale_note');
      expect(customer).not.toHaveProperty('matched_item');
      expect((await salesService.getLatestSales(options))[0]).not.toHaveProperty('matched_item');
    });
    test.each([true, false])(
      'cleared holds are filtered before the page limit (%s)',
      async (holdOnly) => {
        salesRepository.aggregate.mockResolvedValue([]);
        await salesService.getLatestSales({ branchId: BRANCH_ID, licenseId: LICENSE_ID, holdOnly });
        const pipeline = salesRepository.aggregate.mock.calls[0][0];
        const lookupAt = pipeline.findIndex((stage) => stage.$lookup);
        expect(pipeline[lookupAt].$lookup.from).toBe('settings');
        expect(lookupAt).toBeLessThan(pipeline.findIndex((stage) => stage.$limit));
        expect(pipeline[0].$match.license).toBe(LICENSE_ID);
      }
    );
    test('returns empty array when repository returns empty array', async () => {
      salesRepository.aggregate.mockResolvedValue([]);
      const result = await salesService.getLatestSales({ branchId: BRANCH_ID });
      expect(result).toEqual([]);
    });

    test('maps sale documents to simplified LatestSale shape', async () => {
      salesRepository.aggregate.mockResolvedValue([
        {
          _id: { toString: () => 'saleId1' },
          sales_id: 'INV000001',
          customer_name: 'Alice',
          sale_process: 'Add',
          number_of_items: 3,
          sales_total: 300,
          payment_status: 'Paid',
        },
      ]);

      const result = await salesService.getLatestSales({ branchId: BRANCH_ID });
      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({
        sales_document_id: 'saleId1',
        sales_id: 'INV000001',
        customer_name: 'Alice',
        number_of_items: 3,
        total_amount: 300,
        payment_status: 'Paid',
      });
    });

    test('falls back to items.length when number_of_items is not a number', async () => {
      salesRepository.aggregate.mockResolvedValue([
        {
          _id: { toString: () => 'saleId2' },
          sales_id: 'INV000002',
          items: [{ name: 'A' }, { name: 'B' }],
          sales_total: 100,
        },
      ]);

      const result = await salesService.getLatestSales({ branchId: BRANCH_ID });
      expect(result[0].number_of_items).toBe(2);
    });

    test('limits to licenseId filter when provided', async () => {
      salesRepository.aggregate.mockResolvedValue([]);
      await salesService.getLatestSales({ branchId: BRANCH_ID, licenseId: LICENSE_ID });

      const pipeline = salesRepository.aggregate.mock.calls[0][0];
      const matchStage = pipeline.find((s) => s.$match);
      expect(matchStage.$match.license).toBe(LICENSE_ID);
    });
  });

  // ── getTablesWithActiveOrders ─────────────────────────────────────────────

  describe('getTablesWithActiveOrders', () => {
    test('unassigned dine-in orders remain individually visible', async () => {
      salesRepository.aggregate.mockResolvedValue([
        {
          dine_type: 'Dine-in',
          table_number: '',
          sales: [
            { id: 'one', number: '101', amount: 100, payment_status: 'Unpaid' },
            { id: 'two', number: '102', amount: 50, payment_status: 'Unpaid' },
          ],
        },
      ]);
      const result = await salesService.getTablesWithActiveOrders(BRANCH_ID);
      expect(result.data.unassigned_orders.map((row) => row.sale_id)).toEqual(['one', 'two']);
      expect(result.data.tables).toEqual([]);
      expect(result.data.has_takeaway).toBe(false);
    });

    test('keeps takeaway identities and payment status separate while retaining old summary', async () => {
      salesRepository.aggregate.mockResolvedValue([
        {
          dine_type: 'Take away',
          table_number: '',
          orders: 2,
          amount: 300,
          sales: [
            {
              id: 'b',
              number: '102',
              since: '2026-10-04T11:00:00Z',
              amount: 200,
              payment_status: 'Unpaid',
            },
            {
              id: 'a',
              number: '101',
              since: '2026-10-04T10:00:00Z',
              amount: 100,
              payment_status: 'Paid',
            },
          ],
        },
      ]);
      const result = await salesService.getTablesWithActiveOrders(BRANCH_ID);
      expect(result.data.takeaway_orders).toEqual([
        {
          sale_id: 'a',
          number: '101',
          orders: 1,
          since: '2026-10-04T10:00:00.000Z',
          amount: 100,
          payment_status: 'Paid',
        },
        {
          sale_id: 'b',
          number: '102',
          orders: 1,
          since: '2026-10-04T11:00:00.000Z',
          amount: 200,
          payment_status: 'Unpaid',
        },
      ]);
      expect(result.data.takeaway_detail.orders).toBe(2);
      expect(
        salesRepository.aggregate.mock.calls[0][0].find((stage) => stage.$group).$group.sales.$push
          .id
      ).toBe('$_id');
    });
    test('returns error when branchId is missing', async () => {
      const result = await salesService.getTablesWithActiveOrders(null);
      expect(result.status).toBe(false);
      expect(result.message).toBe('Branch ID is required');
    });

    test('returns error for invalid branchId format', async () => {
      const result = await salesService.getTablesWithActiveOrders('invalid-id');
      expect(result.status).toBe(false);
      expect(result.message).toBe('Invalid Branch ID format');
    });

    test('returns tables and takeaway flag from aggregate results', async () => {
      salesRepository.aggregate.mockResolvedValue([
        { dine_type: 'Dine-in', table_number: '3' },
        { dine_type: 'Dine-in', table_number: '1' },
        { dine_type: 'Take away', table_number: '' },
      ]);

      const result = await salesService.getTablesWithActiveOrders(BRANCH_ID);

      expect(result.status).toBe(true);
      expect(result.data.has_takeaway).toBe(true);
      expect(result.data.tables).toEqual(['1', '3']);
    });

    test('fully paid floor groups carry a close action but mixed groups do not', async () => {
      salesRepository.aggregate.mockResolvedValue([
        { dine_type: 'Dine-in', table_number: '1', orders: 2, paidOrders: 2 },
        { dine_type: 'Dine-in', table_number: '2', orders: 2, paidOrders: 1 },
      ]);
      const result = await salesService.getTablesWithActiveOrders(BRANCH_ID);
      expect(result.data.table_details.map((table) => table.awaiting_close)).toEqual([true, false]);
    });

    test('returns unique sorted tables', async () => {
      salesRepository.aggregate.mockResolvedValue([
        { dine_type: 'Dine-in', table_number: '10' },
        { dine_type: 'Dine-in', table_number: '10' },
        { dine_type: 'Dine-in', table_number: '2' },
      ]);

      const result = await salesService.getTablesWithActiveOrders(BRANCH_ID);
      expect(result.data.tables).toEqual(['2', '10']);
    });
  });

  // ── enrichSaleContext ─────────────────────────────────────────────────────

  describe('enrichSaleContext', () => {
    test('returns context unchanged when no branchId', async () => {
      const ctx = { licenseId: LICENSE_ID };
      const result = await salesService.enrichSaleContext(ctx);
      expect(result).toEqual(ctx);
      expect(branchesRepository.findById).not.toHaveBeenCalled();
    });

    test('returns context unchanged when branch not found', async () => {
      branchesRepository.findById.mockResolvedValue(null);
      const ctx = { branchId: BRANCH_ID };
      const result = await salesService.enrichSaleContext(ctx);
      expect(result.branchId).toBe(BRANCH_ID);
    });

    test('enriches context with branch settings when branch found', async () => {
      branchesRepository.findById.mockResolvedValue({
        roundOff: true,
        stock_management: true,
        sales_prefix: 'SDS',
        branch_name: 'Main Branch',
        store_state: 'Tamil Nadu',
        printing_address: '123 Street',
      });

      const result = await salesService.enrichSaleContext({ branchId: BRANCH_ID });
      expect(result.roundOff).toBe(true);
      expect(result.stockManagement).toBe(true);
      expect(result.salesPrefix).toBe('SDS');
      expect(result.branchName).toBe('Main Branch');
      expect(result.branchState).toBe('Tamil Nadu');
    });

    test('falls back to INV prefix when branch has no sales_prefix', async () => {
      branchesRepository.findById.mockResolvedValue({
        stock_management: false,
        branch_name: 'Branch',
      });

      const result = await salesService.enrichSaleContext({
        branchId: BRANCH_ID,
        salesPrefix: 'INV',
      });
      expect(result.salesPrefix).toBe('INV');
    });

    test('returns original context when branch lookup throws', async () => {
      branchesRepository.findById.mockRejectedValue(new Error('DB error'));
      const ctx = { branchId: BRANCH_ID, salesPrefix: 'INV' };
      const result = await salesService.enrichSaleContext(ctx);
      expect(result.salesPrefix).toBe('INV');
    });
  });

  // ── getBranchById ─────────────────────────────────────────────────────────

  describe('getBranchById', () => {
    test('returns null when id is falsy', async () => {
      const result = await salesService.getBranchById(null);
      expect(result).toBeNull();
      expect(branchesRepository.findById).not.toHaveBeenCalled();
    });

    test('delegates to branchesRepository.findById', async () => {
      const branch = { _id: BRANCH_ID, branch_name: 'Main' };
      branchesRepository.findById.mockResolvedValue(branch);

      const result = await salesService.getBranchById(BRANCH_ID);
      expect(branchesRepository.findById).toHaveBeenCalledWith(BRANCH_ID, { lean: true });
      expect(result).toBe(branch);
    });

    test('returns null and does not throw when lookup fails', async () => {
      branchesRepository.findById.mockRejectedValue(new Error('Connection refused'));
      const result = await salesService.getBranchById(BRANCH_ID);
      expect(result).toBeNull();
    });
  });

  test('online dispatch requires the shared seating protocol without trusting a client override', async () => {
    const payload = { branch: BRANCH_ID, seatingProtocol: false };
    salesRepository.createOnlineOrder = jest.fn().mockResolvedValue({ status: true });
    await salesService.createOnlineOrder(payload, { staffOrder: true, seatingProtocol: false });
    expect(salesRepository.createOnlineOrder).toHaveBeenCalledWith(
      payload,
      expect.objectContaining({ staffOrder: true, seatingProtocol: true })
    );
  });

  // ── pass-through delegations ──────────────────────────────────────────────
  test('checkout authority defaults off and can only come from server options', async () => {
    const payload = { trustedCheckout: true, payment_status: 'paid' };
    salesRepository.createOnlineOrder = jest.fn().mockResolvedValue({ status: true });
    await salesService.createOnlineOrder(payload);
    expect(salesRepository.createOnlineOrder).toHaveBeenLastCalledWith(
      payload,
      expect.objectContaining({ trustedCheckout: false })
    );
    await salesService.createOnlineOrder(payload, { trustedCheckout: true });
    expect(salesRepository.createOnlineOrder).toHaveBeenLastCalledWith(
      payload,
      expect.objectContaining({ trustedCheckout: true })
    );
  });

  describe('createSale', () => {
    test('delegates to repository.create', async () => {
      const data = { total: 100 };
      const SaleModel = function FakeSale() {};
      const created = { _id: '1' };
      salesRepository.create.mockResolvedValue(created);

      const result = await salesService.createSale(data, { SaleModel });
      expect(salesRepository.create).toHaveBeenCalledWith(data, { SaleModel });
      expect(result).toBe(created);
    });
  });

  describe('listSales', () => {
    test('delegates to repository.paginate', async () => {
      const filter = {};
      const options = { page: 1, limit: 10 };
      const SaleModel = function FakeSale() {};
      const paginated = { results: [], total: 0 };
      salesRepository.paginate.mockResolvedValue(paginated);

      const result = await salesService.listSales(filter, options, { SaleModel });
      expect(salesRepository.paginate).toHaveBeenCalledWith(filter, options, { SaleModel });
      expect(result).toBe(paginated);
    });
  });

  describe('getLegacySaleDetails', () => {
    test('delegates to repository.getLegacyDetails', async () => {
      const id = 'sale-id';
      const SaleModel = function FakeSale() {};
      const details = { status: true, data: {} };
      salesRepository.getLegacyDetails.mockResolvedValue(details);

      const result = await salesService.getLegacySaleDetails(id, { SaleModel });
      expect(salesRepository.getLegacyDetails).toHaveBeenCalledWith(id, { SaleModel });
      expect(result).toBe(details);
    });
  });

  describe('deleteSales', () => {
    test('delegates to repository.deleteSales', async () => {
      const ids = ['id1', 'id2'];
      const SaleModel = function FakeSale() {};
      const del = { status: true, data: { deletedCount: 2 } };
      salesRepository.deleteSales.mockResolvedValue(del);

      const result = await salesService.deleteSales(ids, { SaleModel });
      expect(salesRepository.deleteSales).toHaveBeenCalledWith(ids, { SaleModel });
      expect(result).toBe(del);
    });
  });
});
