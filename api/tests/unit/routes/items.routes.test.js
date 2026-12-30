'use strict';

jest.mock('../../../src/controllers/items.controller', () => ({
  accessQr: jest.fn(),
  accesskiosk: jest.fn(),
  accessMobileApp: jest.fn(),
  getAll: jest.fn(),
  itemLowStockTable: jest.fn(),
  getOnlineItemsAjaxList: jest.fn(),
  onlineSalesItemsAjaxLists: jest.fn(),
  instanceItemInsert: jest.fn(),
  deleteInstant: jest.fn(),
  getByCategory: jest.fn(),
  search: jest.fn(),
  quantityCount: jest.fn(),
  getDataChanges: jest.fn(),
  itemsImport: jest.fn(),
  exportItems: jest.fn(),
  categoryItemsReportTable: jest.fn(),
  supplierItemsReportTable: jest.fn(),
  itemReportTable: jest.fn(),
  uploadItemMultiImage: jest.fn(),
  getReceivingItemsAjaxList: jest.fn(),
  updateKioskStatus: jest.fn(),
  bulkUpdateKioskStatus: jest.fn(),
  getItemsByCategoryId: jest.fn(),
  itemSearchTable: jest.fn(),
  updateItemQuantity: jest.fn(),
  categoryProductDetails: jest.fn(),
  supplierProductDetails: jest.fn(),
  getCustomerSearchItemsAjaxList: jest.fn(),
  itemStockReportTable: jest.fn(),
  getJSONhsncode: jest.fn(),
  add: jest.fn(),
  delete: jest.fn(),
  getItemDetails: jest.fn(),
  getOne: jest.fn(),
  edit: jest.fn(),
}));

jest.mock('../../../src/middleware/auth', () => ({
  protect: jest.fn((req, res, next) => next()),
  optionalProtect: jest.fn((req, res, next) => next()),
}));
jest.mock('../../../src/middleware/items.validation', () => ({
  validateCreateItem: [],
  validateUpdateItem: [],
  /* A validator the route names and the mock does not provide is `undefined`
     handed to router.post, which throws "argument handler must be a function"
     at require time and fails the entire suite before a single test runs. */
  validateSoldOut: [],
  ensureValidItemIdParam: jest.fn((req, res, next) => next()),
}));

const router = require('../../../src/routes/items.routes');

describe('items.routes', () => {
  test('exposes key item routes', () => {
    const paths = router.stack
      .filter((layer) => layer.route)
      .map((layer) => `${Object.keys(layer.route.methods)[0]} ${layer.route.path}`);
    expect(paths).toEqual(
      expect.arrayContaining([
        'get /',
        'post /itemsImport',
        'post /exportItems',
        'post /',
        'get /:id',
        'put /:id',
      ])
    );
  });

  /*
   * The captain app's menu. Deleted once already on the grounds that nobody
   * was using the channel, while signed builds of the app were being installed
   * on phones that cannot be updated from here.
   */
  test('the captain handsets can still load a menu', () => {
    const paths = router.stack
      .filter((layer) => layer.route)
      .map((layer) => `${Object.keys(layer.route.methods)[0]} ${layer.route.path}`);
    expect(paths).toContain('post /accessQr');
  });

  test('and it is NOT anonymous, which is the one thing that changed', () => {
    const { protectOrKioskKey } = require('../../../src/middleware/kiosk-key');
    const layer = router.stack.find(
      (l) => l.route && l.route.path === '/accessQr' && l.route.methods.post
    );
    const guards = layer.route.stack.map((h) => h.handle);
    expect(guards).toContain(protectOrKioskKey);
    /* It used to take a branch's raw database id - which is in every
       authenticated response and is no secret - from anybody at all, and
       answer with that branch's catalogue. */
    expect(guards.length).toBeGreaterThan(1);
  });
});

test('saved-item details route removes stock quantity before invoking the item editor', () => {
  const route = router.stack.find((layer) => layer.route?.path === '/:id/details').route;
  const controller = require('../../../src/controllers/items.controller');
  const req = { body: { name: 'Item', brand: 'Brand', available_quantity: 100 } };
  let index = 0;
  const next = () => {
    const layer = route.stack[index++];
    if (layer) layer.handle(req, {}, next);
  };
  next();
  expect(req.body).toEqual({ name: 'Item', brand: 'Brand' });
  expect(controller.edit).toHaveBeenCalledWith(req, {}, expect.any(Function));
});

describe('branch stock and expiry responses', () => {
  const handle = async (path, method, req) => {
    const route = router.stack.find((l) => l.route?.path === path && l.route.methods[method]).route;
    const next = jest.fn();
    await route.stack[0].handle(req, {}, next);
    expect(next).toHaveBeenCalledTimes(1);
    return next.mock.calls[0][0];
  };

  test.each([
    ['/expiryReminders', 'get'],
    ['/expiryReminders/preference', 'get'],
    ['/expiryReminders/preference', 'put'],
    ['/expiryReport', 'get'],
    ['/stockPreference', 'get'],
    ['/stockPreference', 'put'],
  ])('%s %s keeps a permission denial at 403', async (path, method) => {
    const db = { collection: jest.fn() };
    const user = { usertype: 'cashier', access: { item: { read: false } } };
    const route = router.stack.find((l) => l.route?.path === path && l.route.methods[method]).route;
    const next = jest.fn();
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    await route.stack[0].handle({ user, db }, res, next);
    expect(db.collection).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({
      type: 'error',
      message: 'Item access denied.',
      data: null,
    });
  });

  test('explicit item denial also applies to a privileged till account', async () => {
    const route = router.stack.find((layer) => layer.route?.path === '/expiryReminders').route;
    const db = { collection: jest.fn() };
    const user = { usertype: 'super_admin', access: { item: { read: false } } };
    const key = '1'.repeat(24);
    const tenantContext = { branchId: key, licenseId: key };
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    await route.stack[0].handle({ user, db, tenantContext }, res, jest.fn());
    expect(db.collection).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
  });

  test('invalid stock preference remains a validation failure', async () => {
    const error = await handle('/stockPreference', 'put', {
      user: { usertype: 'admin' },
      body: {},
    });
    expect(error).toMatchObject({ statusCode: 422, isOperational: true });
  });

  test('an unrelated database error with a status is still private', async () => {
    const err = Object.assign(new Error('private failure'), { status: 403 });
    const key = '1'.repeat(24);
    const result = await handle('/expiryReminders', 'get', {
      user: { usertype: 'admin' },
      tenantContext: { branchId: key, licenseId: key },
      db: {
        collection: () => ({
          findOne: async () => {
            throw err;
          },
        }),
      },
    });
    expect(result).toBe(err);
    expect(result.isOperational).toBeUndefined();
  });
});
