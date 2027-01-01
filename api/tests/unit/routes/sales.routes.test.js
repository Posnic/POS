'use strict';

jest.mock('../../../src/controllers/sales.controller', () => ({
  getTablesWithActiveOrders: jest.fn(),
  kioskOrder: jest.fn(),
  generateRazorPayQrCodekiosk: jest.fn(),
  getRazorPayQrStatus: jest.fn(),
  razorPayQrCodeClose: jest.fn(),
  fetchLastSale: jest.fn(),
  kitchenPrint: jest.fn(),
  multiKitchenPrint: jest.fn(),
  markKitchenPrinted: jest.fn(),
  qrOrder: jest.fn(),
  getNewSale: jest.fn(),
  getOrderHistory: jest.fn(),
  updateOrder: jest.fn(),
  searchProducts: jest.fn(),
  getFrequentItems: jest.fn(),
  getListKot: jest.fn(),
  create: jest.fn(),
  getAll: jest.fn(),
  dailySalesReports: jest.fn(),
  dailyReportPdf: jest.fn(),
  salesGraphicalReports: jest.fn(),
  itemGraphicalReports: jest.fn(),
  salesReports: jest.fn(),
  itemSalesReportTable: jest.fn(),
  categorySalesReportTable: jest.fn(),
  supplierSalesReportTable: jest.fn(),
  customerSalesReportTable: jest.fn(),
  salesSummaryReports: jest.fn(),
  instantSalesReports: jest.fn(),
  instantSaleDetails: jest.fn(),
  getLatestSales: jest.fn(),
  userReportTable: jest.fn(),
  userGraphicalReports: jest.fn(),
  returnSalesReportTable: jest.fn(),
  productBasedReturnDetails: jest.fn(),
  pendingSalesReportTable: jest.fn(),
  pendingCustomerReportTable: jest.fn(),
  taxSalesReports: jest.fn(),
  paymentSalesTranscationReportTable: jest.fn(),
  paymentSaleTypeReport: jest.fn(),
  paymentReturnSalesTranscationReportTable: jest.fn(),
  paymentGraphicalReports: jest.fn(),
  salesReceipt: jest.fn(),
  getCustomerPrint: jest.fn(),
  salesPdf: jest.fn(),
  createInvoiceLink: jest.fn(),
  salesMailPdf: jest.fn(),
  returnSales: jest.fn(),
  exportSales: jest.fn(),
  getDataChanges: jest.fn(),
  getReturnSalesDetails: jest.fn(),
  returnPrintDetails: jest.fn(),
  getSalesAjaxList: jest.fn(),
  getSaleQtyDetail: jest.fn(),
  ServerStatus: jest.fn(),
  customerSaleDetails: jest.fn(),
  customerCategorySaleDetails: jest.fn(),
  itemSaleDetails: jest.fn(),
  categorySaleDetails: jest.fn(),
  userSalesDetails: jest.fn(),
  returnProductDetails: jest.fn(),
  returnProductView: jest.fn(),
  pendingProductDetails: jest.fn(),
  gstOneReportTable: jest.fn(),
  gstThreeReportTable: jest.fn(),
  gstOneReportTableJson: jest.fn(),
  dailySalesMail: jest.fn(),
  salesPaymentClose: jest.fn(),
  qrCodeClose: jest.fn(),
}));

jest.mock('../../../src/middleware/auth', () => ({
  protect: jest.fn((req, res, next) => next()),
  optionalProtect: jest.fn((req, res, next) => next()),
}));

jest.mock('../../../src/middleware/sales.validation', () => ({
  /*
   * protectOrKioskKey guards the routes a kitchen display or table tablet
   * reaches without a login session. They previously ran behind optionalProtect
   * alone, which never refuses, so an anonymous caller could name any branch of
   * any shop in the request body and read - or, through updateOrder, rewrite -
   * that shop's orders. Omitting it here leaves those routes with an undefined
   * handler and Express throws while the file is still being required.
   */
  protectOrKioskKey: jest.fn((req, res, next) => next()),
  validateCreateSale: [],
  validateUpdateSale: [],
  ensureValidSaleIdParam: jest.fn((req, res, next) => next()),
  validateInstantSaleDetailsQuery: jest.fn((req, res, next) => next()),
  validateDailyReportQuery: jest.fn((req, res, next) => next()),
  prepareItemExpiryReportQuery: jest.fn((req, res, next) => next()),
  validateSalesSummaryReportQuery: jest.fn((req, res, next) => next()),
  preparePaginatedDateRangeQuery: jest.fn((req, res, next) => next()),
  validateSalesReportsQuery: jest.fn((req, res, next) => next()),
  prepareUserReportTableQuery: jest.fn((req, res, next) => next()),
  prepareBranchPaginatedReportQuery: jest.fn((req, res, next) => next()),
  preparePaymentPaginatedReportQuery: jest.fn((req, res, next) => next()),
  prepareBranchReportQuery: jest.fn((req, res, next) => next()),
  prepareGstOneReportContext: jest.fn((req, res, next) => next()),
  prepareGstThreeReportContext: jest.fn((req, res, next) => next()),
  prepareKioskPaginatedReportQuery: jest.fn((req, res, next) => next()),
  prepareKioskReportQuery: jest.fn((req, res, next) => next()),
  prepareCreateSalePayload: jest.fn((req, res, next) => next()),
  prepareUpdateSalePayload: jest.fn((req, res, next) => next()),
  ensureKioskKey: jest.fn((req, res, next) => next()),
  ensurePrintDevice: jest.fn((req, res, next) => next()),
}));

jest.mock('../../../src/middleware/validation', () => ({
  handleValidationErrors: jest.fn((req, res, next) => next()),
}));

const router = require('../../../src/routes/sales.routes');

describe('sales.routes', () => {
  test('exposes sale routes', () => {
    const paths = router.stack
      .filter((layer) => layer.route)
      .map((layer) => `${Object.keys(layer.route.methods)[0]} ${layer.route.path}`);
    expect(paths).toEqual(
      expect.arrayContaining([
        'get /getTablesWithActiveOrders',
        'post /kioskOrder',
        'post /',
        'get /',
        'get /dailySalesReports',
        'post /salesReceipt',
        'get /qrCodeClose',
      ])
    );
  });

  /*
   * The captain app's order. Deleted once already on the grounds that nobody
   * was using the channel, while signed builds of the app were being installed
   * on phones that cannot be updated from here. `kioskOrder` beside it
   * survived the same refactor, for the same reason, one device along.
   */
  test('the captain handsets can still place an order', () => {
    const paths = router.stack
      .filter((layer) => layer.route)
      .map((layer) => `${Object.keys(layer.route.methods)[0]} ${layer.route.path}`);
    expect(paths).toContain('post /qrOrder');
  });

  test('the till can read the open table calls with its own key', () => {
    /*
     * A call that arrived by sync never took the insert path that raises the
     * alarm. The main process reads this after a pull and rings each call
     * until "seen" resolves it. It has no session, so the route sits before
     * router.use(protect) and must still refuse anybody without the key.
     */
    const { protectOrKioskKey } = require('../../../src/middleware/sales.validation');
    const layers = router.stack.filter((l) => l.route || l.name === 'protect');
    const open = layers.findIndex(
      (l) => l.route && l.route.path === '/waiterCalls/open' && l.route.methods.get
    );
    const protect = layers.findIndex((l) => !l.route && l.name === 'protect');
    expect(open).toBeGreaterThan(-1);
    if (protect > -1) expect(open).toBeLessThan(protect);
    expect(layers[open].route.stack.map((h) => h.handle)).toContain(protectOrKioskKey);
  });

  test('and it is NOT anonymous, which is the one thing that changed', () => {
    const { protectOrKioskKey } = require('../../../src/middleware/sales.validation');
    const layer = router.stack.find(
      (l) => l.route && l.route.path === '/qrOrder' && l.route.methods.post
    );
    /* It used to write a real sale against a branch named only by its database
       id, for anybody who asked. */
    expect(layer.route.stack.map((h) => h.handle)).toContain(protectOrKioskKey);
  });
});

describe('order entry permissions', () => {
  const { DEFAULT_ROLES, ROLE_KEYS } = require('../../../src/constants/roles.constants');
  const { protectOrKioskKey } = require('../../../src/middleware/sales.validation');
  const staff = (key) => ({
    usertype: 'staff',
    access: DEFAULT_ROLES.find((r) => r.key === key).access,
  });
  const handlers = router.stack
    .find((layer) => layer.route?.path === '/qrOrder')
    .route.stack.map((h) => h.handle);
  const authorize = handlers[handlers.indexOf(protectOrKioskKey) + 1];

  test.each([staff(ROLE_KEYS.ACCOUNTANT), { usertype: 'staff' }])(
    'requires sales write access for staff',
    (user) => {
      const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
      const next = jest.fn();
      authorize({ user }, res, next);
      expect(res.status).toHaveBeenCalledWith(403);
      expect(next).not.toHaveBeenCalled();
    }
  );

  test.each([staff(ROLE_KEYS.CASHIER), undefined])(
    'allows writers and already authenticated equipment',
    (user) => {
      const next = jest.fn();
      authorize({ user }, {}, next);
      expect(next).toHaveBeenCalledTimes(1);
    }
  );
});
