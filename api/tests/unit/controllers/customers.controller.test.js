/**
 * Unit tests for customers.controller.js
 *
 * ACTIVE STATUS: This is the active customer controller used by routes.
 * Located at: src/controllers/customers.controller.js
 * Exported as singleton: module.exports = new CustomerController()
 *
 * Architecture: Route → Controller → Service → Repository → Model
 * Uses asyncHandler for most methods (arrow function class properties).
 * customerGraphicalReports and customerOutstandingReportTable are plain async methods.
 *
 * Dependencies mocked:
 *   - CustomerService           (this.service in constructor)
 *   - express-validator         (validationResult)
 *   - express-async-handler     (transparent pass-through)
 *   - ../models/base.model      (static context + prototype.getCollection)
 *   - ../models/branch.model    (Branch.findById used in transaction())
 *   - ../utils/session-filter.util (applySessionFilter used in customerGraphicalReports)
 *   - ../services/base.service  (transitive dependency prevention)
 */

// ─── Module mocks (must be before any require) ────────────────────────────────

jest.mock('express-async-handler', () => (fn) => fn);
jest.mock('../../../src/services/customer.service');
jest.mock('../../../src/services/sale-customer', () => ({
  recover: jest.fn().mockResolvedValue(),
}));
jest.mock('express-validator', () => ({ validationResult: jest.fn() }));

// base.service transitive mock
jest.mock('../../../src/services/base.service', () => ({}));

jest.mock('../../../src/utils/session-filter.util', () => ({
  applySessionFilter: jest.fn(),
}));

jest.mock('../../../src/models/branch.model', () => ({
  findById: jest.fn(),
}));

// BaseModel mock with static properties + prototype.getCollection
const mockGetCollection = jest.fn();
jest.mock('../../../src/models/base.model', () => {
  class MockBaseModel {
    static currentBranch = null;
    static license = null;
    static loggedUser = null;
    static loggedUserName = '';
    static getDb = jest.fn().mockResolvedValue({});
  }
  MockBaseModel.prototype.getCollection = mockGetCollection;
  return MockBaseModel;
});

// ─── Imports ──────────────────────────────────────────────────────────────────

const { validationResult } = require('express-validator');
const CustomerService = require('../../../src/services/customer.service');
const sessionFilterUtil = require('../../../src/utils/session-filter.util');
const Branch = require('../../../src/models/branch.model');

// ─── Constants ────────────────────────────────────────────────────────────────

const VALID_ID = 'aabbccddeeff001122334455'; // valid 24-char hex
const BRANCH_ID = 'bbbbbbbbbbbbbbbbbbbbbbbb';
const LICENSE_ID = 'cccccccccccccccccccccccc';
const CATEGORY_ID = 'dddddddddddddddddddddddd';
const REFERRER_ID = 'eeeeeeeeeeeeeeeeeeeeeeee';

const adminUser = {
  _id: VALID_ID,
  role: 'admin',
  username: 'admin',
  name: 'Admin User',
  license: LICENSE_ID,
  branch_id: BRANCH_ID,
  branch_name: 'Main Branch',
  access: { report: { read: true } },
};

// ─── Test helpers ─────────────────────────────────────────────────────────────

const mockRequest = (overrides = {}) => ({
  body: {},
  params: {},
  query: {},
  user: adminUser,
  session: {},
  ...overrides,
});

const mockResponse = () => {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  res.send = jest.fn().mockReturnValue(res);
  return res;
};

const withValidationErrors = () => {
  validationResult.mockReturnValueOnce({
    isEmpty: jest.fn().mockReturnValue(false),
    array: jest.fn().mockReturnValue([{ path: 'name', msg: 'Required' }]),
  });
};

// ─── Setup ────────────────────────────────────────────────────────────────────

let ctrl;
let service;

beforeAll(() => {
  ctrl = require('../../../src/controllers/customers.controller');
  service = ctrl.service;
});

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  // Default: validation passes
  validationResult.mockReturnValue({
    isEmpty: jest.fn().mockReturnValue(true),
    array: jest.fn().mockReturnValue([]),
  });
});

afterEach(() => {
  jest.restoreAllMocks();
});

// ─── normalizeExportIds ────────────────────────────────────────────────────────

describe('CustomerController — normalizeExportIds', () => {
  it('returns [] for null/undefined input', () => {
    expect(ctrl.normalizeExportIds(null)).toEqual([]);
    expect(ctrl.normalizeExportIds(undefined)).toEqual([]);
  });

  it('returns array as-is when input is already an array', () => {
    const ids = ['id1', 'id2'];
    expect(ctrl.normalizeExportIds(ids)).toEqual(ids);
  });

  it('returns object.data when present', () => {
    expect(ctrl.normalizeExportIds({ data: ['a', 'b'] })).toEqual(['a', 'b']);
  });

  it('returns object.ids when data is absent', () => {
    expect(ctrl.normalizeExportIds({ ids: ['x', 'y'] })).toEqual(['x', 'y']);
  });

  it('parses JSON-array string key from single-key object', () => {
    const key = JSON.stringify(['id1', 'id2']);
    expect(ctrl.normalizeExportIds({ [key]: 1 })).toEqual(['id1', 'id2']);
  });

  it('returns object values when all are strings', () => {
    expect(ctrl.normalizeExportIds({ 0: 'a', 1: 'b' })).toEqual(['a', 'b']);
  });

  it('parses a JSON-array string', () => {
    expect(ctrl.normalizeExportIds('["id1","id2"]')).toEqual(['id1', 'id2']);
  });

  it('wraps non-array JSON-string value', () => {
    expect(ctrl.normalizeExportIds('"singleId"')).toEqual(['singleId']);
  });

  it('wraps a raw string that is not valid JSON', () => {
    expect(ctrl.normalizeExportIds('rawId')).toEqual(['rawId']);
  });

  it('wraps a non-string, non-object primitive', () => {
    expect(ctrl.normalizeExportIds(42)).toEqual([42]);
  });
});

// ─── getCustomers ─────────────────────────────────────────────────────────────

describe('CustomerController — getCustomers', () => {
  const makeReq = (query = {}) => mockRequest({ query });

  it('loads branch dues once for the visible IDs and never treats permission as money', async () => {
    const Credit = require('../../../src/services/credit.service');
    const balances = jest
      .spyOn(Credit.prototype, 'balanceRows')
      .mockResolvedValue([{ _id: VALID_ID, due: 5 }]);
    try {
      const rows = [
        { _id: VALID_ID, partial_balance: false },
        { _id: CATEGORY_ID, partial_balance: true },
      ];
      service.getAllCustomers.mockResolvedValue({ status: true, data: { data: rows } });
      const req = makeReq({ includeDues: '1', branch_id: CATEGORY_ID });
      req.user = { ...adminUser, usertype: 'admin' };
      req.session.selectedBranchId = BRANCH_ID;
      const res = mockResponse();
      await ctrl.getCustomers(req, res);
      expect(balances).toHaveBeenCalledTimes(1);
      expect(balances).toHaveBeenCalledWith({
        branchId: BRANCH_ID,
        customerIds: [VALID_ID, CATEGORY_ID],
      });
      expect(res.json.mock.calls[0][0].data.list.map((row) => row.credit_due)).toEqual([5, 0]);
      expect(rows[0]).not.toHaveProperty('credit_due');
      balances.mockResolvedValue([
        { _id: VALID_ID, currencyReview: true, due: null },
        { _id: CATEGORY_ID, due: 1.001, currencyCode: 'KWD', currencyDigits: 3 },
      ]);
      const reviewed = mockResponse();
      await ctrl.getCustomers(req, reviewed);
      const result = reviewed.json.mock.calls[0][0].data.list;
      expect(result[0]).toMatchObject({ credit_due: null, credit_currency_review: true });
      expect(result[1]).toMatchObject({
        credit_due: 1.001,
        credit_currency: 'KWD',
        credit_digits: 3,
      });
    } finally {
      balances.mockRestore();
    }
  });

  it.each([
    [true, false],
    [false, true],
  ])('omits dues without both customer and financial access (%s, %s)', async (read, financials) => {
    const row = { _id: VALID_ID, partial_balance: true };
    service.getAllCustomers.mockResolvedValue({ status: true, data: { data: [row] } });
    service.getCustomerById.mockResolvedValue({ status: true, data: row });
    const req = makeReq({ includeDues: '1' });
    req.user = {
      usertype: 'staff',
      branch_id: BRANCH_ID,
      access: { customer: { read }, dashboard: { financials } },
    };
    req.params.id = VALID_ID;
    const list = mockResponse(),
      detail = mockResponse();
    await ctrl.getCustomers(req, list);
    await ctrl.getCustomer(req, detail);
    expect(list.json.mock.calls[0][0].data.list[0]).not.toHaveProperty('credit_due');
    expect(detail.json.mock.calls[0][0].data).not.toHaveProperty('credit_due');
  });

  it('returns 400 when validation fails', async () => {
    withValidationErrors();
    const req = makeReq();
    const res = mockResponse();
    await ctrl.getCustomers(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
  });

  it('returns paginated list on success with default pagination', async () => {
    const serviceData = { data: [{ name: 'Test' }], total: 1, limit: 10, page: 1, totalPages: 1 };
    service.getAllCustomers.mockResolvedValue({ status: true, data: serviceData, message: 'ok' });
    const req = makeReq();
    const res = mockResponse();
    await ctrl.getCustomers(req, res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'success',
        data: expect.objectContaining({ list: expect.any(Array), total: 1 }),
      })
    );
  });

  it('uses default page=1 when page is 0 or negative', async () => {
    service.getAllCustomers.mockResolvedValue({
      status: true,
      data: { data: [], total: 0, limit: 10, page: 1, totalPages: 0 },
      message: 'ok',
    });
    const req = makeReq({ page: '0' });
    const res = mockResponse();
    await ctrl.getCustomers(req, res);
    const [, options] = service.getAllCustomers.mock.calls[0];
    expect(options.page).toBe(1);
  });

  it('uses custom page and limit from query', async () => {
    service.getAllCustomers.mockResolvedValue({
      status: true,
      data: { data: [], total: 0, limit: 20, page: 3, totalPages: 0 },
      message: 'ok',
    });
    const req = makeReq({ page: '3', limit: '20' });
    const res = mockResponse();
    await ctrl.getCustomers(req, res);
    const [, options] = service.getAllCustomers.mock.calls[0];
    expect(options.page).toBe(3);
    expect(options.limit).toBe(20);
  });

  it('applies search, tier, and branch_id filters', async () => {
    service.getAllCustomers.mockResolvedValue({
      status: true,
      data: { data: [], total: 0 },
      message: 'ok',
    });
    const req = makeReq({ search: 'john', tier: 'gold', branch_id: BRANCH_ID });
    const res = mockResponse();
    await ctrl.getCustomers(req, res);
    const [filters] = service.getAllCustomers.mock.calls[0];
    expect(filters.search).toBe('john');
    expect(filters.tier).toBe('gold');
    expect(filters.branch_id).toBe(BRANCH_ID);
  });

  it('parses filters JSON from query string', async () => {
    service.getAllCustomers.mockResolvedValue({
      status: true,
      data: { data: [], total: 0 },
      message: 'ok',
    });
    const req = makeReq({ filters: JSON.stringify({ category: 'vip' }) });
    const res = mockResponse();
    await ctrl.getCustomers(req, res);
    const [filters] = service.getAllCustomers.mock.calls[0];
    expect(filters.category).toBe('vip');
  });

  it('returns 400 when service returns status=false', async () => {
    service.getAllCustomers.mockResolvedValue({ status: false, message: 'Error', data: null });
    const req = makeReq();
    const res = mockResponse();
    await ctrl.getCustomers(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
  });

  it('falls back to user.branch_id when no branch in query/session', async () => {
    service.getAllCustomers.mockResolvedValue({
      status: true,
      data: { data: [], total: 0 },
      message: 'ok',
    });
    const req = makeReq({});
    req.user = { ...adminUser, branch_id: BRANCH_ID };
    const res = mockResponse();
    await ctrl.getCustomers(req, res);
    const [filters] = service.getAllCustomers.mock.calls[0];
    expect(filters.branch_id).toBe(BRANCH_ID);
  });
});

// ─── getCustomer ──────────────────────────────────────────────────────────────

describe('CustomerController — getCustomer', () => {
  it('returns 400 when no id in params or query', async () => {
    const req = mockRequest({ params: {}, query: {} });
    const res = mockResponse();
    await ctrl.getCustomer(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('returns 200 on success with id from params', async () => {
    service.getCustomerById.mockResolvedValue({
      status: true,
      data: { name: 'John' },
      message: 'ok',
    });
    const req = mockRequest({ params: { id: VALID_ID } });
    const res = mockResponse();
    await ctrl.getCustomer(req, res);
    expect(service.getCustomerById).toHaveBeenCalledWith(VALID_ID);
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('reads id from query when params.id is absent', async () => {
    service.getCustomerById.mockResolvedValue({
      status: true,
      data: { name: 'John' },
      message: 'ok',
    });
    const req = mockRequest({ params: {}, query: { id: VALID_ID } });
    const res = mockResponse();
    await ctrl.getCustomer(req, res);
    expect(service.getCustomerById).toHaveBeenCalledWith(VALID_ID);
  });

  it('returns 404 when service returns status=false', async () => {
    service.getCustomerById.mockResolvedValue({ status: false, message: 'Not found', data: null });
    const req = mockRequest({ params: { id: VALID_ID } });
    const res = mockResponse();
    await ctrl.getCustomer(req, res);
    expect(res.status).toHaveBeenCalledWith(404);
  });
});

// ─── createCustomer ───────────────────────────────────────────────────────────

describe('CustomerController — createCustomer', () => {
  const baseBody = { name: 'Alice', email: 'alice@test.com', phone: '9876543210' };

  it('returns 400 when validation fails', async () => {
    withValidationErrors();
    const req = mockRequest({ body: baseBody });
    const res = mockResponse();
    await ctrl.createCustomer(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(service.createCustomer).not.toHaveBeenCalled();
  });

  it('returns 201 on successful creation', async () => {
    service.createCustomer.mockResolvedValue({
      status: true,
      data: { _id: VALID_ID },
      message: 'created',
    });
    const req = mockRequest({ body: baseBody });
    const res = mockResponse();
    await ctrl.createCustomer(req, res);
    expect(res.status).toHaveBeenCalledWith(201);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ type: 'success' }));
  });

  it('passes name, email, phone to service', async () => {
    service.createCustomer.mockResolvedValue({ status: true, data: {}, message: 'ok' });
    const req = mockRequest({ body: baseBody });
    const res = mockResponse();
    await ctrl.createCustomer(req, res);
    const [customerData] = service.createCustomer.mock.calls[0];
    expect(customerData.name).toBe('Alice');
    expect(customerData.email).toBe('alice@test.com');
    expect(customerData.phone).toBe('9876543210');
  });

  it('sets country to default India when not provided', async () => {
    service.createCustomer.mockResolvedValue({ status: true, data: {}, message: 'ok' });
    const req = mockRequest({ body: { name: 'Bob' } });
    const res = mockResponse();
    await ctrl.createCustomer(req, res);
    const [customerData] = service.createCustomer.mock.calls[0];
    expect(customerData.country).toBe('India');
  });

  it('enables gst when gst_type is not consumer', async () => {
    service.createCustomer.mockResolvedValue({ status: true, data: {}, message: 'ok' });
    const req = mockRequest({
      body: { name: 'Tax Co', gst_type: 'regular', gstin_number: '12ABCDE1234F1Z5' },
    });
    const res = mockResponse();
    await ctrl.createCustomer(req, res);
    const [customerData] = service.createCustomer.mock.calls[0];
    expect(customerData.gst).toBe('enable');
  });

  it('sets gst=disable when no gst info', async () => {
    service.createCustomer.mockResolvedValue({ status: true, data: {}, message: 'ok' });
    const req = mockRequest({ body: { name: 'Bob' } });
    const res = mockResponse();
    await ctrl.createCustomer(req, res);
    const [customerData] = service.createCustomer.mock.calls[0];
    expect(customerData.gst).toBe('disable');
  });

  it('sets created_by from user.username', async () => {
    service.createCustomer.mockResolvedValue({ status: true, data: {}, message: 'ok' });
    const req = mockRequest({ body: { name: 'Bob' } });
    const res = mockResponse();
    await ctrl.createCustomer(req, res);
    const [customerData] = service.createCustomer.mock.calls[0];
    expect(customerData.created_by).toBe('admin');
  });

  it('adds loyalty data when enableLoyalty is true', async () => {
    service.createCustomer.mockResolvedValue({ status: true, data: {}, message: 'ok' });
    const req = mockRequest({ body: { name: 'Bob', enableLoyalty: true } });
    const res = mockResponse();
    await ctrl.createCustomer(req, res);
    const [customerData] = service.createCustomer.mock.calls[0];
    expect(customerData.loyalty).toBeDefined();
    expect(customerData.loyalty.tier).toBe('bronze');
  });

  it('normalizes partial_balance via normalizeBoolean', async () => {
    service.createCustomer.mockResolvedValue({ status: true, data: {}, message: 'ok' });
    const req = mockRequest({ body: { name: 'Bob', partial_balance: 'on' } });
    const res = mockResponse();
    await ctrl.createCustomer(req, res);
    const [customerData] = service.createCustomer.mock.calls[0];
    expect(customerData.partial_balance).toBe(true);
  });

  it('returns 400 when service returns status=false', async () => {
    service.createCustomer.mockResolvedValue({ status: false, message: 'Duplicate', data: null });
    const req = mockRequest({ body: baseBody });
    const res = mockResponse();
    await ctrl.createCustomer(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });
});

// ─── updateCustomer ───────────────────────────────────────────────────────────

describe('CustomerController — updateCustomer', () => {
  it('returns 400 when validation fails', async () => {
    withValidationErrors();
    const req = mockRequest({ params: { id: VALID_ID }, body: { name: 'X' } });
    const res = mockResponse();
    await ctrl.updateCustomer(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(service.updateCustomer).not.toHaveBeenCalled();
  });

  it('returns 200 on successful update', async () => {
    service.updateCustomer.mockResolvedValue({
      status: true,
      data: { name: 'Updated' },
      message: 'ok',
    });
    const req = mockRequest({ params: { id: VALID_ID }, body: { name: 'Updated' } });
    const res = mockResponse();
    await ctrl.updateCustomer(req, res);
    expect(service.updateCustomer).toHaveBeenCalledWith(
      VALID_ID,
      expect.objectContaining({ name: 'Updated' })
    );
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('maps gstin_number to gst_number', async () => {
    service.updateCustomer.mockResolvedValue({ status: true, data: {}, message: 'ok' });
    const req = mockRequest({ params: { id: VALID_ID }, body: { gstin_number: 'GST123' } });
    const res = mockResponse();
    await ctrl.updateCustomer(req, res);
    const [, updateData] = service.updateCustomer.mock.calls[0];
    expect(updateData.gst_number).toBe('GST123');
    expect(updateData.gstin_number).toBeUndefined();
  });

  it('strips _id, license, created_date, created_by from update payload', async () => {
    service.updateCustomer.mockResolvedValue({ status: true, data: {}, message: 'ok' });
    const req = mockRequest({
      params: { id: VALID_ID },
      body: {
        name: 'X',
        _id: VALID_ID,
        license: LICENSE_ID,
        created_date: new Date(),
        created_by: 'user',
      },
    });
    const res = mockResponse();
    await ctrl.updateCustomer(req, res);
    const [, updateData] = service.updateCustomer.mock.calls[0];
    expect(updateData._id).toBeUndefined();
    expect(updateData.license).toBeUndefined();
    expect(updateData.created_date).toBeUndefined();
    expect(updateData.created_by).toBeUndefined();
  });

  it('normalizes partial_balance via normalizeBoolean', async () => {
    service.updateCustomer.mockResolvedValue({ status: true, data: {}, message: 'ok' });
    const req = mockRequest({ params: { id: VALID_ID }, body: { partial_balance: 'on' } });
    const res = mockResponse();
    await ctrl.updateCustomer(req, res);
    const [, updateData] = service.updateCustomer.mock.calls[0];
    expect(updateData.partial_balance).toBe(true);
  });

  it('returns 400 when service returns status=false', async () => {
    service.updateCustomer.mockResolvedValue({
      status: false,
      message: 'Update failed',
      data: null,
    });
    const req = mockRequest({ params: { id: VALID_ID }, body: { name: 'X' } });
    const res = mockResponse();
    await ctrl.updateCustomer(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });
});

// ─── deleteCustomer ───────────────────────────────────────────────────────────

describe('CustomerController — deleteCustomer', () => {
  it('returns 200 on successful delete', async () => {
    service.deleteCustomer.mockResolvedValue({ status: true, data: null, message: 'deleted' });
    const req = mockRequest({ params: { id: VALID_ID } });
    const res = mockResponse();
    await ctrl.deleteCustomer(req, res);
    expect(service.deleteCustomer).toHaveBeenCalledWith(VALID_ID);
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('returns 404 when customer not found', async () => {
    service.deleteCustomer.mockResolvedValue({ status: false, message: 'Not found', data: null });
    const req = mockRequest({ params: { id: VALID_ID } });
    const res = mockResponse();
    await ctrl.deleteCustomer(req, res);
    expect(res.status).toHaveBeenCalledWith(404);
  });
});

// ─── bulkDelete ───────────────────────────────────────────────────────────────

describe('CustomerController — bulkDelete', () => {
  it('returns 400 when ids are missing', async () => {
    const req = mockRequest({ body: {} });
    const res = mockResponse();
    await ctrl.bulkDelete(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
  });

  it('returns 400 when ids is not an array', async () => {
    const req = mockRequest({ body: { data: 'id1' } });
    const res = mockResponse();
    await ctrl.bulkDelete(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('returns 400 when ids array is empty', async () => {
    const req = mockRequest({ body: { data: [] } });
    const res = mockResponse();
    await ctrl.bulkDelete(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('accepts body.ids as well as body.data', async () => {
    service.bulkDeleteCustomers.mockResolvedValue({ status: true, data: null, message: 'ok' });
    const req = mockRequest({ body: { ids: [VALID_ID] } });
    const res = mockResponse();
    await ctrl.bulkDelete(req, res);
    expect(service.bulkDeleteCustomers).toHaveBeenCalledWith([VALID_ID]);
  });

  it('returns 200 on successful bulk delete', async () => {
    service.bulkDeleteCustomers.mockResolvedValue({
      status: true,
      data: { deletedCount: 2 },
      message: 'ok',
    });
    const req = mockRequest({ body: { data: [VALID_ID, BRANCH_ID] } });
    const res = mockResponse();
    await ctrl.bulkDelete(req, res);
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('returns 400 when service returns status=false', async () => {
    service.bulkDeleteCustomers.mockResolvedValue({ status: false, message: 'Error', data: null });
    const req = mockRequest({ body: { data: [VALID_ID] } });
    const res = mockResponse();
    await ctrl.bulkDelete(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });
});

// ─── searchCustomers ──────────────────────────────────────────────────────────

describe('CustomerController — searchCustomers', () => {
  it('returns 400 when search term is missing', async () => {
    const req = mockRequest({ query: {} });
    const res = mockResponse();
    await ctrl.searchCustomers(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('accepts q param as search term', async () => {
    service.searchCustomers.mockResolvedValue({
      status: true,
      data: { data: [], total: 0 },
      message: 'ok',
    });
    const req = mockRequest({ query: { q: 'alice' } });
    const res = mockResponse();
    await ctrl.searchCustomers(req, res);
    expect(service.searchCustomers).toHaveBeenCalledWith('alice', expect.any(Object));
  });

  it('accepts search param as search term', async () => {
    service.searchCustomers.mockResolvedValue({
      status: true,
      data: { data: [], total: 0 },
      message: 'ok',
    });
    const req = mockRequest({ query: { search: 'bob' } });
    const res = mockResponse();
    await ctrl.searchCustomers(req, res);
    expect(service.searchCustomers).toHaveBeenCalledWith('bob', expect.any(Object));
  });

  it('returns 200 with list and total on success', async () => {
    service.searchCustomers.mockResolvedValue({
      status: true,
      data: { data: [{ name: 'Alice' }], total: 1 },
      message: 'ok',
    });
    const req = mockRequest({ query: { q: 'alice' } });
    const res = mockResponse();
    await ctrl.searchCustomers(req, res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ list: expect.any(Array), total: 1 }),
      })
    );
  });

  it('returns 400 when service returns status=false', async () => {
    service.searchCustomers.mockResolvedValue({ status: false, message: 'Error', data: null });
    const req = mockRequest({ query: { q: 'alice' } });
    const res = mockResponse();
    await ctrl.searchCustomers(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });
});

// ─── getCustomersAjaxList ─────────────────────────────────────────────────────

describe('Checkout customer picker', () => {
  it('uses the current branch and returns only selectable fields', async () => {
    jest.spyOn(ctrl, 'checkPermission').mockReturnValueOnce(true);
    service.searchCustomers.mockResolvedValueOnce({
      status: true,
      data: {
        data: [{ _id: VALID_ID, name: 'Sam', phone: '123', address: 'Private' }],
        more: true,
      },
    });
    const res = mockResponse();
    await ctrl.getCustomersAjaxList(
      mockRequest({
        query: {
          picker: '1',
          page: '2',
          branch_id: 'ignored',
          limit: '95',
          expectedBranch: BRANCH_ID,
        },
      }),
      res
    );
    expect(service.searchCustomers).toHaveBeenCalledWith('', {
      picker: true,
      branchId: BRANCH_ID,
      page: 2,
      limit: 12,
    });
    expect(res.json).toHaveBeenCalledWith({
      suggestions: [{ id: VALID_ID, name: 'Sam', phone: '123' }],
      more: true,
    });
  });

  it('rejects stale till context after changing branches', async () => {
    jest.spyOn(ctrl, 'checkPermission').mockReturnValue(true);
    const res = { ...mockResponse(), sendStatus: jest.fn() };
    const req = mockRequest({
      session: { selectedBranchId: CATEGORY_ID },
      query: { picker: '1', expectedBranch: BRANCH_ID },
    });
    await ctrl.getCustomersAjaxList(req, res);
    expect(res.sendStatus).toHaveBeenCalledWith(409);
    expect(service.searchCustomers).not.toHaveBeenCalled();
  });

  it('requires customer read access before listing any names', async () => {
    jest.spyOn(ctrl, 'checkPermission').mockReturnValue(false);
    const res = { ...mockResponse(), sendStatus: jest.fn() };
    await ctrl.getCustomersAjaxList(mockRequest({ query: { picker: '1' } }), res);
    expect(res.sendStatus).toHaveBeenCalledWith(403);
    expect(service.searchCustomers).not.toHaveBeenCalled();
  });
});

describe('CustomerController — getCustomersAjaxList', () => {
  it('returns 400 when search term is missing', async () => {
    const req = mockRequest({ query: {} });
    const res = mockResponse();
    await ctrl.getCustomersAjaxList(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('returns { query, suggestions } via res.json directly on success', async () => {
    const customer = {
      _id: { toString: () => VALID_ID },
      name: 'Alice',
      email: 'a@b.com',
      phone: '123',
      country: 'India',
      state: 'TN',
      gst_type: 'consumer',
      gst_number: '',
      address: '',
      balance: 0,
      partial_balance: false,
    };
    service.searchCustomers.mockResolvedValue({
      status: true,
      data: { data: [customer], total: 1 },
      message: 'ok',
    });
    const req = mockRequest({ query: { query: 'ali' } });
    const res = mockResponse();
    await ctrl.getCustomersAjaxList(req, res);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        query: 'ali',
        suggestions: expect.arrayContaining([expect.objectContaining({ name: 'Alice' })]),
      })
    );
    // Must NOT use res.status(200).json
    expect(res.status).not.toHaveBeenCalled();
  });

  it('maps customer fields to suggestion format', async () => {
    const customer = {
      _id: { toString: () => VALID_ID },
      name: 'Bob',
      email: 'bob@x.com',
      phone: '9999',
      country: 'India',
      state: '',
      gst_type: 'regular',
      gst_number: 'GST',
      address: 'Addr',
      balance: 100,
      partial_balance: true,
    };
    service.searchCustomers.mockResolvedValue({
      status: true,
      data: { data: [customer], total: 1 },
      message: 'ok',
    });
    const req = mockRequest({ query: { q: 'bob' } });
    const res = mockResponse();
    await ctrl.getCustomersAjaxList(req, res);
    const { suggestions } = res.json.mock.calls[0][0];
    expect(suggestions[0]).toMatchObject({
      id: VALID_ID,
      name: 'Bob',
      gst_type: 'regular',
      balance: 100,
    });
  });

  it('returns 400 when service returns status=false', async () => {
    service.searchCustomers.mockResolvedValue({ status: false, message: 'Error', data: null });
    const req = mockRequest({ query: { q: 'x' } });
    const res = mockResponse();
    await ctrl.getCustomersAjaxList(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });
});

// ─── getCustomerSummary ───────────────────────────────────────────────────────

describe('CustomerController — getCustomerSummary', () => {
  it('returns 200 with summary data on success', async () => {
    service.getCustomerSummary.mockResolvedValue({
      status: true,
      data: { totalSales: 5 },
      message: 'ok',
    });
    const req = mockRequest({ params: { id: VALID_ID } });
    const res = mockResponse();
    await ctrl.getCustomerSummary(req, res);
    expect(service.getCustomerSummary).toHaveBeenCalledWith(VALID_ID);
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('returns 404 when customer not found', async () => {
    service.getCustomerSummary.mockResolvedValue({
      status: false,
      message: 'Not found',
      data: null,
    });
    const req = mockRequest({ params: { id: VALID_ID } });
    const res = mockResponse();
    await ctrl.getCustomerSummary(req, res);
    expect(res.status).toHaveBeenCalledWith(404);
  });
});

// ─── getCustomersByTier ───────────────────────────────────────────────────────

describe('CustomerController — getCustomersByTier', () => {
  it('returns 200 with customer list for valid tier', async () => {
    service.getCustomersByTier.mockResolvedValue({
      status: true,
      data: { data: [], total: 0 },
      message: 'ok',
    });
    const req = mockRequest({ params: { tier: 'gold' }, query: {} });
    const res = mockResponse();
    await ctrl.getCustomersByTier(req, res);
    expect(service.getCustomersByTier).toHaveBeenCalledWith(
      'gold',
      expect.objectContaining({ page: 1, limit: 10 })
    );
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('uses custom pagination for tier query', async () => {
    service.getCustomersByTier.mockResolvedValue({
      status: true,
      data: { data: [], total: 0 },
      message: 'ok',
    });
    const req = mockRequest({ params: { tier: 'silver' }, query: { page: '2', limit: '5' } });
    const res = mockResponse();
    await ctrl.getCustomersByTier(req, res);
    const [, options] = service.getCustomersByTier.mock.calls[0];
    expect(options.page).toBe(2);
    expect(options.limit).toBe(5);
  });

  it('returns 400 when service returns status=false', async () => {
    service.getCustomersByTier.mockResolvedValue({ status: false, message: 'Error', data: null });
    const req = mockRequest({ params: { tier: 'gold' }, query: {} });
    const res = mockResponse();
    await ctrl.getCustomersByTier(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });
});

// ─── addLoyaltyPoints ─────────────────────────────────────────────────────────

describe('CustomerController — addLoyaltyPoints', () => {
  it('returns 200 on successful add', async () => {
    service.addLoyaltyPoints.mockResolvedValue({
      status: true,
      data: { points: 50 },
      message: 'ok',
    });
    const req = mockRequest({ params: { id: VALID_ID }, body: { points: 50, reason: 'purchase' } });
    const res = mockResponse();
    await ctrl.addLoyaltyPoints(req, res);
    expect(service.addLoyaltyPoints).toHaveBeenCalledWith(VALID_ID, 50, 'purchase');
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('returns 400 when service returns status=false', async () => {
    service.addLoyaltyPoints.mockResolvedValue({ status: false, message: 'Failed', data: null });
    const req = mockRequest({ params: { id: VALID_ID }, body: { points: 50 } });
    const res = mockResponse();
    await ctrl.addLoyaltyPoints(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });
});

// ─── redeemPoints ─────────────────────────────────────────────────────────────

describe('CustomerController — redeemPoints', () => {
  it('returns 200 on successful redeem', async () => {
    service.redeemLoyaltyPoints.mockResolvedValue({
      status: true,
      data: { points: 30 },
      message: 'ok',
    });
    const req = mockRequest({ params: { id: VALID_ID }, body: { points: 30 } });
    const res = mockResponse();
    await ctrl.redeemPoints(req, res);
    expect(service.redeemLoyaltyPoints).toHaveBeenCalledWith(VALID_ID, 30);
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('returns 400 when service returns status=false (e.g. insufficient points)', async () => {
    service.redeemLoyaltyPoints.mockResolvedValue({
      status: false,
      message: 'Insufficient points',
      data: null,
    });
    const req = mockRequest({ params: { id: VALID_ID }, body: { points: 9999 } });
    const res = mockResponse();
    await ctrl.redeemPoints(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });
});

// ─── customerOutstandingReport ────────────────────────────────────────────────

describe('CustomerController — customerOutstandingReport', () => {
  it('returns 200 with report data on success', async () => {
    service.getOutstandingReport.mockResolvedValue({
      status: true,
      data: { list: [] },
      message: 'ok',
    });
    const req = mockRequest({ query: {} });
    const res = mockResponse();
    await ctrl.customerOutstandingReport(req, res);
    expect(service.getOutstandingReport).toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('parses branch_ids JSON from query', async () => {
    service.getOutstandingReport.mockResolvedValue({ status: true, data: {}, message: 'ok' });
    const req = mockRequest({ query: { branch_ids: JSON.stringify([BRANCH_ID]) } });
    const res = mockResponse();
    await ctrl.customerOutstandingReport(req, res);
    const [, options] = service.getOutstandingReport.mock.calls[0];
    expect(options.branchIds).toEqual([BRANCH_ID]);
  });

  it('returns 400 when service returns status=false', async () => {
    service.getOutstandingReport.mockResolvedValue({ status: false, message: 'Error', data: null });
    const req = mockRequest({ query: {} });
    const res = mockResponse();
    await ctrl.customerOutstandingReport(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });
});

// ─── getDataChanges ───────────────────────────────────────────────────────────

describe('CustomerController — getDataChanges', () => {
  it('returns 200 with sync data on success', async () => {
    service.getDataChanges.mockResolvedValue({ status: true, data: [], message: 'ok' });
    const req = mockRequest({ query: { from: '2024-01-01T00:00:00.000Z' } });
    const res = mockResponse();
    await ctrl.getDataChanges(req, res);
    expect(service.getDataChanges).toHaveBeenCalledWith('2024-01-01T00:00:00.000Z');
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('uses epoch default when from is absent', async () => {
    service.getDataChanges.mockResolvedValue({ status: true, data: [], message: 'ok' });
    const req = mockRequest({ query: {} });
    const res = mockResponse();
    await ctrl.getDataChanges(req, res);
    const [fromDate] = service.getDataChanges.mock.calls[0];
    expect(fromDate).toBe(new Date(0).toISOString());
  });

  it('returns 400 when service returns status=false', async () => {
    service.getDataChanges.mockResolvedValue({ status: false, message: 'Error', data: null });
    const req = mockRequest({ query: {} });
    const res = mockResponse();
    await ctrl.getDataChanges(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });
});

// ─── importCustomers ─────────────────────────────────────────────────────────

describe('CustomerController — importCustomers', () => {
  const mockBranchesCollection = { findOne: jest.fn().mockResolvedValue(null) };

  beforeEach(() => {
    mockGetCollection.mockResolvedValue(mockBranchesCollection);
  });

  it('returns 400 when no customers array provided', async () => {
    const req = mockRequest({ body: {} });
    const res = mockResponse();
    await ctrl.importCustomers(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('returns 400 when customers array is empty', async () => {
    const req = mockRequest({ body: { result: [] } });
    const res = mockResponse();
    await ctrl.importCustomers(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('accepts body.result, body.customers, body.data formats', async () => {
    service.importCustomers.mockResolvedValue({
      status: true,
      data: { imported: 1 },
      message: 'ok',
    });
    const customer = { name: 'Alice' };
    for (const field of ['result', 'customers', 'data']) {
      jest.clearAllMocks();
      mockGetCollection.mockResolvedValue(mockBranchesCollection);
      service.importCustomers.mockResolvedValue({
        status: true,
        data: { imported: 1 },
        message: 'ok',
      });
      const req = mockRequest({ body: { [field]: [customer] } });
      const res = mockResponse();
      await ctrl.importCustomers(req, res);
      expect(service.importCustomers).toHaveBeenCalled();
    }
  });

  it('returns 200 on successful import', async () => {
    service.importCustomers.mockResolvedValue({
      status: true,
      data: { imported: 2 },
      message: 'ok',
    });
    const req = mockRequest({ body: { result: [{ name: 'A' }, { name: 'B' }] } });
    const res = mockResponse();
    await ctrl.importCustomers(req, res);
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('returns 400 when service returns status=false', async () => {
    service.importCustomers.mockResolvedValue({
      status: false,
      message: 'Import failed',
      data: null,
    });
    const req = mockRequest({ body: { result: [{ name: 'A' }] } });
    const res = mockResponse();
    await ctrl.importCustomers(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('adds branch context (country, state, city) from branchDoc if found', async () => {
    const branchDoc = { country: 'USA', state: 'CA', city: 'LA' };
    mockBranchesCollection.findOne.mockResolvedValueOnce(branchDoc);
    service.importCustomers.mockResolvedValue({ status: true, data: {}, message: 'ok' });
    const req = mockRequest({ body: { result: [{ name: 'A' }] } });
    const res = mockResponse();
    await ctrl.importCustomers(req, res);
    const [customersWithContext] = service.importCustomers.mock.calls[0];
    expect(customersWithContext[0].country).toBe('USA');
    expect(customersWithContext[0].state).toBe('CA');
  });
});

// ─── customersImport (alias) ──────────────────────────────────────────────────

describe('CustomerController — customersImport (alias)', () => {
  it('delegates to importCustomers', async () => {
    const mockBranchesCollection = { findOne: jest.fn().mockResolvedValue(null) };
    mockGetCollection.mockResolvedValue(mockBranchesCollection);
    service.importCustomers.mockResolvedValue({ status: true, data: {}, message: 'ok' });
    const req = mockRequest({ body: { result: [{ name: 'X' }] } });
    const res = mockResponse();
    await ctrl.customersImport(req, res);
    expect(service.importCustomers).toHaveBeenCalled();
  });
});

// ─── exportCustomers ─────────────────────────────────────────────────────────

describe('CustomerController — exportCustomers', () => {
  it('returns 200 on success with array body', async () => {
    service.exportCustomers.mockResolvedValue({
      status: true,
      data: [{ name: 'Alice' }],
      message: 'ok',
    });
    const req = mockRequest({ body: [VALID_ID, BRANCH_ID] });
    const res = mockResponse();
    await ctrl.exportCustomers(req, res);
    expect(service.exportCustomers).toHaveBeenCalledWith(
      expect.objectContaining({ ids: [VALID_ID, BRANCH_ID] })
    );
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('exports with { data: [...] } body format', async () => {
    service.exportCustomers.mockResolvedValue({ status: true, data: [], message: 'ok' });
    const req = mockRequest({ body: { data: [VALID_ID] } });
    const res = mockResponse();
    await ctrl.exportCustomers(req, res);
    const [filters] = service.exportCustomers.mock.calls[0];
    expect(filters.ids).toContain(VALID_ID);
  });

  it('exports with empty object body (no ids) — calls service with empty filters', async () => {
    service.exportCustomers.mockResolvedValue({ status: true, data: [], message: 'ok' });
    const req = mockRequest({ body: {} });
    const res = mockResponse();
    await ctrl.exportCustomers(req, res);
    expect(service.exportCustomers).toHaveBeenCalledWith(expect.objectContaining({}));
  });

  it('returns 400 when service returns status=false', async () => {
    service.exportCustomers.mockResolvedValue({ status: false, message: 'Error', data: null });
    const req = mockRequest({ body: [] });
    const res = mockResponse();
    await ctrl.exportCustomers(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });
});

// ─── getPaymentDetails ────────────────────────────────────────────────────────

describe('CustomerController — getPaymentDetails', () => {
  it('returns 200 with payment data on success', async () => {
    service.getPaymentDetails.mockResolvedValue({
      status: true,
      data: { balance: 500 },
      message: 'ok',
    });
    const req = mockRequest({ params: { id: VALID_ID } });
    const res = mockResponse();
    await ctrl.getPaymentDetails(req, res);
    expect(service.getPaymentDetails).toHaveBeenCalledWith(VALID_ID);
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('returns 404 when service returns status=false', async () => {
    service.getPaymentDetails.mockResolvedValue({
      status: false,
      message: 'Not found',
      data: null,
    });
    const req = mockRequest({ params: { id: VALID_ID } });
    const res = mockResponse();
    await ctrl.getPaymentDetails(req, res);
    expect(res.status).toHaveBeenCalledWith(404);
  });
});

// ─── customerPaymentDetails ───────────────────────────────────────────────────

describe('CustomerController — customerPaymentDetails', () => {
  it('returns 400 when customer_id is missing from query', async () => {
    const req = mockRequest({ query: {} });
    const res = mockResponse();
    await ctrl.customerPaymentDetails(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'error', message: 'Customer ID is required' })
    );
  });

  it('limits bill browsing to the assigned branch', async () => {
    service.getPaymentDetails.mockResolvedValue({ status: true, data: { sales: [] } });
    const req = mockRequest({
      query: { customer_id: VALID_ID, browse: '1', search: ' XY ', after: CATEGORY_ID },
    });
    await ctrl.customerPaymentDetails(req, mockResponse());
    expect(service.getPaymentDetails).toHaveBeenCalledWith(VALID_ID, {
      branchId: expect.any(Object),
      browse: true,
      search: 'XY',
      after: CATEGORY_ID,
    });
    expect(String(service.getPaymentDetails.mock.calls[0][1].branchId)).toBe(BRANCH_ID);
  });

  it('withholds bill browsing without financial access', async () => {
    const req = mockRequest({
      user: {
        ...adminUser,
        role: 'staff',
        access: { customer: { read: true }, report: { read: false } },
      },
      query: { customer_id: VALID_ID, browse: '1' },
    });
    const res = mockResponse();
    await ctrl.customerPaymentDetails(req, res);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(service.getPaymentDetails).not.toHaveBeenCalled();
  });

  it.each([{ after: 'bad' }, { search: 'a'.repeat(129) }, { search: [] }])(
    'rejects invalid bill search %j',
    async (params) => {
      const req = mockRequest({ query: { customer_id: VALID_ID, browse: '1', ...params } });
      const res = mockResponse();
      await ctrl.customerPaymentDetails(req, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(service.getPaymentDetails).not.toHaveBeenCalled();
    }
  );

  it('returns 200 with payment data on success', async () => {
    service.getPaymentDetails.mockResolvedValue({
      status: true,
      data: { balance: 100 },
      message: 'ok',
    });
    const req = mockRequest({ query: { customer_id: VALID_ID } });
    const res = mockResponse();
    await ctrl.customerPaymentDetails(req, res);
    expect(service.getPaymentDetails).toHaveBeenCalledWith(VALID_ID);
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('returns 404 when service returns status=false', async () => {
    service.getPaymentDetails.mockResolvedValue({
      status: false,
      message: 'Not found',
      data: null,
    });
    const req = mockRequest({ query: { customer_id: VALID_ID } });
    const res = mockResponse();
    await ctrl.customerPaymentDetails(req, res);
    expect(res.status).toHaveBeenCalledWith(404);
  });
});

// ─── getTransactions ──────────────────────────────────────────────────────────

describe('CustomerController — getTransactions', () => {
  it('returns 200 with transactions on success', async () => {
    service.getTransactions.mockResolvedValue({
      status: true,
      data: { list: [], total: 0 },
      message: 'ok',
    });
    const req = mockRequest({ params: { id: VALID_ID }, query: {} });
    const res = mockResponse();
    await ctrl.getTransactions(req, res);
    expect(service.getTransactions).toHaveBeenCalledWith(
      VALID_ID,
      expect.objectContaining({ page: 1, limit: 10 })
    );
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('returns 404 when service returns status=false', async () => {
    service.getTransactions.mockResolvedValue({ status: false, message: 'Not found', data: null });
    const req = mockRequest({ params: { id: VALID_ID }, query: {} });
    const res = mockResponse();
    await ctrl.getTransactions(req, res);
    expect(res.status).toHaveBeenCalledWith(404);
  });
});

// ─── updatePreferences ────────────────────────────────────────────────────────

describe('CustomerController — updatePreferences', () => {
  it('returns 200 on successful preferences update', async () => {
    service.updatePreferences.mockResolvedValue({ status: true, data: {}, message: 'ok' });
    const req = mockRequest({
      params: { id: VALID_ID },
      body: { preferences: { newsletter: true } },
    });
    const res = mockResponse();
    await ctrl.updatePreferences(req, res);
    expect(service.updatePreferences).toHaveBeenCalledWith(VALID_ID, { newsletter: true });
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('returns 404 when service returns status=false', async () => {
    service.updatePreferences.mockResolvedValue({
      status: false,
      message: 'Not found',
      data: null,
    });
    const req = mockRequest({ params: { id: VALID_ID }, body: { preferences: {} } });
    const res = mockResponse();
    await ctrl.updatePreferences(req, res);
    expect(res.status).toHaveBeenCalledWith(404);
  });
});

// ─── Aliases ──────────────────────────────────────────────────────────────────

describe('CustomerController — getAll (alias for getCustomers)', () => {
  it('delegates to getCustomers and returns paginated list', async () => {
    service.getAllCustomers.mockResolvedValue({
      status: true,
      data: { data: [], total: 0 },
      message: 'ok',
    });
    const req = mockRequest({ query: {} });
    const res = mockResponse();
    await ctrl.getAll(req, res);
    expect(service.getAllCustomers).toHaveBeenCalled();
  });
});

describe('CustomerController — delete (alias for bulkDelete)', () => {
  it('delegates to bulkDelete and returns 200', async () => {
    service.bulkDeleteCustomers.mockResolvedValue({ status: true, data: null, message: 'ok' });
    const req = mockRequest({ body: { data: [VALID_ID] } });
    const res = mockResponse();
    await ctrl.delete(req, res);
    expect(service.bulkDeleteCustomers).toHaveBeenCalledWith([VALID_ID]);
  });
});

// ─── customerGraphicalReports ────────────────────────────────────────────────

describe('CustomerController — customerGraphicalReports', () => {
  it('returns 403 when user lacks report read permission', async () => {
    const req = mockRequest({
      query: {},
      user: { ...adminUser, access: { report: { read: false } } },
    });
    const res = mockResponse();
    await ctrl.customerGraphicalReports(req, res);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'error', message: 'Unauthorized' })
    );
  });

  it('returns 200 with report data on success (no date filters)', async () => {
    service.getCustomerGraphicalReports.mockResolvedValue({
      status: true,
      data: { days: [] },
      message: 'ok',
    });
    const req = mockRequest({ query: {} });
    const res = mockResponse();
    await ctrl.customerGraphicalReports(req, res);
    expect(service.getCustomerGraphicalReports).toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ type: 'success' }));
  });

  it('applies session filter when dates are provided', async () => {
    const filteredRange = {
      start_date: new Date('2024-01-01'),
      end_date: new Date('2024-01-31'),
      session_applied: true,
    };
    sessionFilterUtil.applySessionFilter.mockResolvedValue(filteredRange);
    service.getCustomerGraphicalReports.mockResolvedValue({
      status: true,
      data: {},
      message: 'ok',
    });
    const req = mockRequest({ query: { starting_date: '2024-01-01', ending_date: '2024-01-31' } });
    const res = mockResponse();
    await ctrl.customerGraphicalReports(req, res);
    expect(sessionFilterUtil.applySessionFilter).toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('returns 404 when service returns status=false', async () => {
    service.getCustomerGraphicalReports.mockResolvedValue({
      status: false,
      message: 'Not found',
      data: null,
    });
    const req = mockRequest({ query: {} });
    const res = mockResponse();
    await ctrl.customerGraphicalReports(req, res);
    expect(res.status).toHaveBeenCalledWith(404);
  });

  it('returns 500 on thrown error', async () => {
    service.getCustomerGraphicalReports.mockRejectedValue(new Error('DB error'));
    const req = mockRequest({ query: {} });
    const res = mockResponse();
    await ctrl.customerGraphicalReports(req, res);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
  });
});

// ─── customerOutstandingReportTable ───────────────────────────────────────────

describe('CustomerController — customerOutstandingReportTable', () => {
  const staff = (access = {}) => ({
    ...adminUser,
    role: 'cashier',
    usertype: 'cashier',
    branch_access: [{ branch_id: BRANCH_ID }],
    access: {
      customer: { read: true },
      dashboard: { financials: true },
      report: { read: true },
      ...access,
    },
  });
  it.each([
    [{ customer: { read: false } }, [BRANCH_ID]],
    [{ dashboard: { financials: false } }, [BRANCH_ID]],
    [{ customers: { read: false } }, [BRANCH_ID]],
    [{}, [BRANCH_ID, VALID_ID]],
  ])(
    'keeps the report within customer, financial and outlet grants %j %j',
    async (access, branch) => {
      const res = mockResponse();
      await ctrl.customerOutstandingReportTable(
        mockRequest({ user: staff(access), query: { branch } }),
        res
      );
      expect(res.status).toHaveBeenCalledWith(403);
      expect(service.getCustomerOutstandingReport).not.toHaveBeenCalled();
    }
  );
  it.each([[VALID_ID], [BRANCH_ID, VALID_ID], [], ['bad']].map((ids) => [ids]))(
    'refuses unassigned or invalid outlet filters %j',
    async (outlets) => {
      const res = mockResponse();
      await ctrl.customerOutstandingReportTable(
        mockRequest({ user: staff(), query: { branch: BRANCH_ID, outlets: outlets.join(',') } }),
        res
      );
      expect(res.status).toHaveBeenCalledWith(403);
      expect(service.getCustomerOutstandingReport).not.toHaveBeenCalled();
    }
  );

  it('uses the authorized report selection while retaining tenant scope', async () => {
    const res = mockResponse();
    const user = staff();
    user.branch_access.push({ branch_id: VALID_ID });
    service.getCustomerOutstandingReport.mockResolvedValue({ status: false, unitConflict: true });
    await ctrl.customerOutstandingReportTable(
      mockRequest({ user, query: { branch: BRANCH_ID, outlets: [VALID_ID, VALID_ID].join(',') } }),
      res
    );
    const [params] = service.getCustomerOutstandingReport.mock.calls[0];
    expect(params.branchIds).toEqual([VALID_ID]);
    expect(String(params.reportLicense)).toBe(LICENSE_ID);
    expect(res.status).toHaveBeenCalledWith(409);
  });

  it('uses the selected assigned outlet for a permitted cashier', async () => {
    const res = mockResponse();
    service.getCustomerOutstandingReport.mockResolvedValue({ status: true, data: { list: [] } });
    await ctrl.customerOutstandingReportTable(
      mockRequest({ user: staff(), query: { 'branch[]': BRANCH_ID } }),
      res
    );
    expect(res.status).toHaveBeenCalledWith(200);
    expect(service.getCustomerOutstandingReport).toHaveBeenCalledWith(
      expect.objectContaining({ branchIds: [BRANCH_ID] })
    );
  });

  it('returns 403 when user lacks report read permission', async () => {
    const req = mockRequest({
      query: {},
      user: { ...adminUser, access: { report: { read: false } } },
    });
    const res = mockResponse();
    await ctrl.customerOutstandingReportTable(req, res);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'error', message: 'Unauthorized' })
    );
  });

  it('returns 200 with report data on success', async () => {
    service.getCustomerOutstandingReport.mockResolvedValue({
      status: true,
      data: { list: [] },
      message: 'ok',
    });
    const req = mockRequest({ query: {} });
    const res = mockResponse();
    await ctrl.customerOutstandingReportTable(req, res);
    expect(service.getCustomerOutstandingReport).toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ type: 'success' }));
  });

  it('passes pagination and filter params to service', async () => {
    service.getCustomerOutstandingReport.mockResolvedValue({
      status: true,
      data: {},
      message: 'ok',
    });
    const req = mockRequest({
      query: {
        page: '2',
        limit: '5',
        starting_date: '2024-01-01',
        ending_date: '2024-01-31',
        field_input: VALID_ID,
      },
    });
    const res = mockResponse();
    await ctrl.customerOutstandingReportTable(req, res);
    const [params] = service.getCustomerOutstandingReport.mock.calls[0];
    expect(params.page).toBe(2);
    expect(params.limit).toBe(5);
    expect(params.customerId).toBe(VALID_ID);
  });

  it('returns 404 when service returns status=false', async () => {
    service.getCustomerOutstandingReport.mockResolvedValue({
      status: false,
      message: 'Not found',
      data: null,
    });
    const req = mockRequest({ query: {} });
    const res = mockResponse();
    await ctrl.customerOutstandingReportTable(req, res);
    expect(res.status).toHaveBeenCalledWith(404);
  });

  it('returns 500 on thrown error', async () => {
    service.getCustomerOutstandingReport.mockRejectedValue(new Error('Crash'));
    const req = mockRequest({ query: {} });
    const res = mockResponse();
    await ctrl.customerOutstandingReportTable(req, res);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
  });
});

// ─── transaction ─────────────────────────────────────────────────────────────

describe('CustomerController — transaction (direct DB method)', () => {
  it('returns 400 when id is missing', async () => {
    const req = mockRequest({ body: { amount: 100 } });
    const res = mockResponse();
    await ctrl.transaction(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'error',
        message: 'Customer ID and amount are required',
      })
    );
  });

  it('returns 400 when amount is missing', async () => {
    const req = mockRequest({ body: { id: VALID_ID } });
    const res = mockResponse();
    await ctrl.transaction(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('returns 404 when customer not found in DB', async () => {
    const mockCustomerCollection = {
      findOne: jest.fn().mockResolvedValue(null),
      updateOne: jest.fn(),
    };
    mockGetCollection.mockResolvedValue(mockCustomerCollection);
    const req = mockRequest({ body: { id: VALID_ID, amount: 100 } });
    const res = mockResponse();
    await ctrl.transaction(req, res);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Customer not found' })
    );
  });

  it('returns 500 on unexpected error', async () => {
    mockGetCollection.mockRejectedValue(new Error('DB crash'));
    const req = mockRequest({ body: { id: VALID_ID, amount: 100 } });
    const res = mockResponse();
    await ctrl.transaction(req, res);
    expect(res.status).toHaveBeenCalledWith(500);
  });
});

// ─── uploadTransactionImage ───────────────────────────────────────────────────

describe('CustomerController — uploadTransactionImage', () => {
  it('returns 400 when no file uploaded', async () => {
    const req = mockRequest({ file: null });
    const res = mockResponse();
    await ctrl.uploadTransactionImage(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'error', message: 'No file uploaded' })
    );
  });

  it('returns 400 for disallowed file extension', async () => {
    const mockFs = require('fs');
    const mockUnlink = jest.spyOn(mockFs, 'unlinkSync').mockImplementation(() => {});
    const req = mockRequest({
      file: { originalname: 'test.exe', path: '/tmp/test.exe' },
      protocol: 'http',
      get: jest.fn().mockReturnValue('localhost:5000'),
    });
    const res = mockResponse();
    await ctrl.uploadTransactionImage(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('Invalid file type') })
    );
    mockUnlink.mockRestore();
  });

  it('returns 200 with image URL on successful upload', async () => {
    const fs = require('fs');
    jest.spyOn(fs, 'existsSync').mockReturnValue(true);
    jest.spyOn(fs, 'renameSync').mockImplementation(() => {});
    const req = {
      ...mockRequest(),
      file: { originalname: 'photo.jpg', path: '/tmp/upload-123' },
      protocol: 'http',
      get: jest.fn().mockReturnValue('localhost:5000'),
    };
    const res = mockResponse();
    await ctrl.uploadTransactionImage(req, res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'success',
        message: 'Image uploaded successfully',
        data: expect.stringContaining('http://localhost:5000/uploads/transaction_images/'),
      })
    );
  });

  it('creates upload directory when it does not exist', async () => {
    const fs = require('fs');
    jest.spyOn(fs, 'existsSync').mockReturnValue(false);
    jest.spyOn(fs, 'mkdirSync').mockImplementation(() => {});
    jest.spyOn(fs, 'renameSync').mockImplementation(() => {});
    const req = {
      ...mockRequest(),
      file: { originalname: 'pic.png', path: '/tmp/upload-456' },
      protocol: 'https',
      get: jest.fn().mockReturnValue('example.com'),
    };
    const res = mockResponse();
    await ctrl.uploadTransactionImage(req, res);
    expect(fs.mkdirSync).toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('returns 500 when file system operation throws (lines 1258-1259 catch)', async () => {
    const fs = require('fs');
    jest.spyOn(fs, 'existsSync').mockReturnValue(true);
    jest.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw new Error('rename failed');
    });
    const req = {
      ...mockRequest(),
      file: { originalname: 'test.jpg', path: '/tmp/fail.jpg' },
      protocol: 'http',
      get: jest.fn().mockReturnValue('localhost:5000'),
    };
    const res = mockResponse();
    await ctrl.uploadTransactionImage(req, res);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'error', message: 'rename failed' })
    );
  });
});

// ─── Additional coverage: getCustomers filter parse error ─────────────────────

describe('CustomerController — getCustomers filter parse error (line 102)', () => {
  it('swallows malformed filters JSON and continues', async () => {
    service.getAllCustomers.mockResolvedValue({
      status: true,
      data: { data: [], total: 0 },
      message: 'ok',
    });
    const req = mockRequest({ query: { filters: 'not-valid-{json' } });
    const res = mockResponse();
    await ctrl.getCustomers(req, res);
    expect(service.getAllCustomers).toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
  });
});

// ─── Additional coverage: createCustomer branch DB lookup (lines 236-244) ────

describe('CustomerController — createCustomer branch DB lookup', () => {
  it('fetches branch name from DB when branchId present but branchName empty', async () => {
    const mockBranchColl = { findOne: jest.fn().mockResolvedValue({ name: 'DB Branch' }) };
    mockGetCollection.mockResolvedValue(mockBranchColl);
    service.createCustomer.mockResolvedValue({ status: true, data: {}, message: 'ok' });
    const req = mockRequest({ body: { name: 'Bob' } });
    req.user = { ...adminUser, branch_name: '', branch_id: BRANCH_ID };
    const res = mockResponse();
    await ctrl.createCustomer(req, res);
    expect(mockGetCollection).toHaveBeenCalled();
    const [customerData] = service.createCustomer.mock.calls[0];
    expect(customerData.branch_name).toBe('DB Branch');
  });

  it('leaves branch_name empty when DB lookup returns no branch', async () => {
    const mockBranchColl = { findOne: jest.fn().mockResolvedValue(null) };
    mockGetCollection.mockResolvedValue(mockBranchColl);
    service.createCustomer.mockResolvedValue({ status: true, data: {}, message: 'ok' });
    const req = mockRequest({ body: { name: 'Bob' } });
    req.user = { ...adminUser, branch_name: '', branch_id: BRANCH_ID };
    const res = mockResponse();
    await ctrl.createCustomer(req, res);
    const [customerData] = service.createCustomer.mock.calls[0];
    expect(customerData.branch_name).toBe('');
  });

  it('continues normally when branch DB lookup throws (line 244 catch)', async () => {
    mockGetCollection.mockRejectedValueOnce(new Error('DB error'));
    service.createCustomer.mockResolvedValue({ status: true, data: {}, message: 'ok' });
    const req = mockRequest({ body: { name: 'Bob' } });
    req.user = { ...adminUser, branch_name: '', branch_id: BRANCH_ID };
    const res = mockResponse();
    await ctrl.createCustomer(req, res);
    // catch swallows error, createCustomer still called with empty branch_name
    expect(service.createCustomer).toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(201);
  });
});

// ─── Additional coverage: updateCustomer ObjectId conversions (lines 299-315) ─

describe('CustomerController — updateCustomer ObjectId conversions', () => {
  it('converts branch_id, customer_category, customer_referrer_id to ObjectId', async () => {
    service.updateCustomer.mockResolvedValue({ status: true, data: {}, message: 'ok' });
    const req = mockRequest({
      params: { id: VALID_ID },
      body: {
        branch_id: BRANCH_ID,
        customer_category: CATEGORY_ID,
        customer_referrer_id: REFERRER_ID,
        customer_referrer_name: 'Ref Name',
      },
    });
    const res = mockResponse();
    await ctrl.updateCustomer(req, res);
    const [, updateData] = service.updateCustomer.mock.calls[0];
    expect(updateData.branch_id).toBeDefined();
    expect(updateData.category_id).toBeDefined();
    expect(updateData.referrer_id).toBeDefined();
    expect(updateData.referrer_name).toBe('Ref Name');
    expect(updateData.customer_category).toBeUndefined();
    expect(updateData.customer_referrer_id).toBeUndefined();
    expect(updateData.customer_referrer_name).toBeUndefined();
  });

  it('sets category_id to empty string when customer_category is falsy', async () => {
    service.updateCustomer.mockResolvedValue({ status: true, data: {}, message: 'ok' });
    const req = mockRequest({
      params: { id: VALID_ID },
      body: { customer_category: '' },
    });
    const res = mockResponse();
    await ctrl.updateCustomer(req, res);
    const [, updateData] = service.updateCustomer.mock.calls[0];
    expect(updateData.category_id).toBe('');
  });

  it('sets referrer_id to empty string when referrer_id is falsy', async () => {
    service.updateCustomer.mockResolvedValue({ status: true, data: {}, message: 'ok' });
    const req = mockRequest({
      params: { id: VALID_ID },
      body: { referrer_id: '' },
    });
    const res = mockResponse();
    await ctrl.updateCustomer(req, res);
    const [, updateData] = service.updateCustomer.mock.calls[0];
    expect(updateData.referrer_id).toBe('');
  });
});

// ─── Additional coverage: importCustomers catch (line 653) ────────────────────

describe('CustomerController — importCustomers branch fetch error', () => {
  it('continues with default country=India when branch collection throws', async () => {
    mockGetCollection.mockRejectedValueOnce(new Error('DB unavailable'));
    service.importCustomers.mockResolvedValue({
      status: true,
      data: { imported: 1 },
      message: 'ok',
    });
    const req = mockRequest({ body: { result: [{ name: 'A' }] } });
    const res = mockResponse();
    await ctrl.importCustomers(req, res);
    expect(service.importCustomers).toHaveBeenCalled();
    const [customersWithContext] = service.importCustomers.mock.calls[0];
    expect(customersWithContext[0].country).toBe('India');
    expect(res.status).toHaveBeenCalledWith(200);
  });
});

// ─── Additional coverage: transaction success (lines 1096-1173) ───────────────

describe('CustomerController — transaction success path', () => {
  beforeEach(() => {
    mockGetCollection.mockResolvedValue({ findOne: async () => ({ currency: 'INR' }) });
  });

  it.each(['remote', 'issuer'])(
    'protects the wallet copied from %s before recording a deposit',
    async (src) => {
      const customer = { _id: VALID_ID, balance: -5, _syncMeta: { src } };
      const customers = { findOne: jest.fn().mockResolvedValue(customer), updateOne: jest.fn() };
      const txn = {
        insertOne: jest.fn(),
        aggregate: jest.fn().mockReturnValue({ toArray: async () => [] }),
      };
      mockGetCollection.mockResolvedValueOnce(customers).mockResolvedValueOnce(txn);
      const res = mockResponse();
      await ctrl.transaction(mockRequest({ body: { id: VALID_ID, amount: 2, type: 'in' } }), res);
      expect(res.status).toHaveBeenCalledWith(409);
      expect(txn.insertOne).not.toHaveBeenCalled();
      expect(customers.updateOne).not.toHaveBeenCalled();
    }
  );

  it.each([
    ['in', '', BRANCH_ID, true],
    ['out', '', BRANCH_ID, false],
    ['in', VALID_ID, BRANCH_ID, false],
    ['in', '', null, false],
  ])(
    'derives a parent only for a local manual deposit (%s, %s, %s)',
    async (type, sale_id, branch_id, eligible) => {
      const deposit = { _id: VALID_ID, branch_id: BRANCH_ID, type: 'in', amount: 5 };
      const digest = require('node:crypto')
        .createHash('sha256')
        .update(JSON.stringify([VALID_ID, BRANCH_ID, 'in', 5]) + '\n')
        .digest('hex');
      const customers = {
        findOne: jest.fn().mockResolvedValue({
          _id: VALID_ID,
          branch_id,
          balance: 5,
          wallet_history: { entries: 1, highest: VALID_ID, manual_v1: digest },
        }),
        updateOne: jest.fn(),
      };
      const ledger = {
        findOne: async () => null,
        insertOne: jest.fn(),
        find: () => [deposit],
        aggregate: () => ({ toArray: async () => [{ balance: 5, entries: 1, highest: VALID_ID }] }),
      };
      mockGetCollection.mockResolvedValueOnce(customers).mockResolvedValueOnce(ledger);
      const req = mockRequest({
        body: {
          id: VALID_ID,
          amount: 2,
          type,
          sale_id,
          currencyCode: 'USD',
          wallet_parent_v1: 'b'.repeat(64),
        },
      });
      req.user = { ...adminUser, branch_id: BRANCH_ID, branch_name: 'Test' };
      const res = mockResponse();
      await ctrl.transaction(req, res);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(ledger.insertOne.mock.calls[0][0]).toMatchObject({
        wallet_unit_v1: true,
        currencyCode: 'INR',
        currencyDigits: 2,
      });
      expect(ledger.insertOne.mock.calls[0][0].wallet_parent_v1).toBe(
        eligible ? digest : undefined
      );
    }
  );

  it('inserts transaction and returns updated balance', async () => {
    const mockCustomerCol = {
      findOne: jest.fn().mockResolvedValue({ _id: VALID_ID, name: 'Alice', phone: '123' }),
      updateOne: jest.fn().mockResolvedValue({}),
    };
    const mockTransactionCol = {
      findOne: async () => null,
      insertOne: jest.fn().mockResolvedValue({ insertedId: 'newId' }),
      aggregate: jest.fn().mockReturnValue({
        toArray: jest.fn().mockResolvedValue([{ balance: 500, totalIn: 500, totalOut: 0 }]),
      }),
    };
    mockGetCollection
      .mockResolvedValueOnce(mockCustomerCol)
      .mockResolvedValueOnce(mockTransactionCol);
    const req = mockRequest({
      body: { id: VALID_ID, amount: 100, type: 'in', description: 'deposit' },
    });
    const res = mockResponse();
    await ctrl.transaction(req, res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'success',
        message: 'Add transaction successfully',
        data: 500,
      })
    );
  });

  it('defaults balance to 0 when aggregate returns empty array', async () => {
    const mockCustomerCol = {
      findOne: jest.fn().mockResolvedValue({ name: 'Alice' }),
      updateOne: jest.fn().mockResolvedValue({}),
    };
    const mockTransactionCol = {
      findOne: async () => null,
      insertOne: jest.fn().mockResolvedValue({}),
      aggregate: jest.fn().mockReturnValue({ toArray: jest.fn().mockResolvedValue([]) }),
    };
    mockGetCollection
      .mockResolvedValueOnce(mockCustomerCol)
      .mockResolvedValueOnce(mockTransactionCol);
    const req = mockRequest({ body: { id: VALID_ID, amount: 50 } });
    const res = mockResponse();
    await ctrl.transaction(req, res);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ data: 0 }));
  });

  it('fetches branch_name from Branch model when user has branch_id but no branch_name', async () => {
    const mockCustomerCol = {
      findOne: jest.fn().mockResolvedValue({ name: 'Alice' }),
      updateOne: jest.fn().mockResolvedValue({}),
    };
    const mockTransactionCol = {
      findOne: async () => null,
      insertOne: jest.fn().mockResolvedValue({}),
      aggregate: jest
        .fn()
        .mockReturnValue({ toArray: jest.fn().mockResolvedValue([{ balance: 0 }]) }),
    };
    mockGetCollection
      .mockResolvedValueOnce(mockCustomerCol)
      .mockResolvedValueOnce(mockTransactionCol);
    Branch.findById.mockReturnValue({
      select: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue({ branch_name: '  Main  ' }),
      }),
    });
    const req = mockRequest({ body: { id: VALID_ID, amount: 50 } });
    req.user = { ...adminUser, branch_name: '', branch_id: BRANCH_ID };
    const res = mockResponse();
    await ctrl.transaction(req, res);
    expect(Branch.findById).toHaveBeenCalledWith(BRANCH_ID);
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('swallows Branch.findById error and continues (line 1114 catch)', async () => {
    const mockCustomerCol = {
      findOne: jest.fn().mockResolvedValue({ name: 'Alice' }),
      updateOne: jest.fn().mockResolvedValue({}),
    };
    const mockTransactionCol = {
      findOne: async () => null,
      insertOne: jest.fn().mockResolvedValue({}),
      aggregate: jest
        .fn()
        .mockReturnValue({ toArray: jest.fn().mockResolvedValue([{ balance: 0 }]) }),
    };
    mockGetCollection
      .mockResolvedValueOnce(mockCustomerCol)
      .mockResolvedValueOnce(mockTransactionCol);
    Branch.findById.mockReturnValue({
      select: jest.fn().mockReturnValue({
        lean: jest.fn().mockRejectedValue(new Error('Mongoose error')),
      }),
    });
    const req = mockRequest({ body: { id: VALID_ID, amount: 50 } });
    req.user = { ...adminUser, branch_name: '', branch_id: BRANCH_ID };
    const res = mockResponse();
    await ctrl.transaction(req, res);
    // catch swallows error, transaction still succeeds
    expect(res.status).toHaveBeenCalledWith(200);
  });
});

// ─── Additional coverage: transactionDetails (lines 875-1043) ────────────────

describe('CustomerController — transactionDetails', () => {
  const makeTxnCollection = (overrides = {}) => ({
    find: jest.fn().mockReturnValue({
      sort: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      toArray: jest.fn().mockResolvedValue([]),
    }),
    countDocuments: jest.fn().mockResolvedValue(0),
    aggregate: jest.fn().mockReturnValue({ toArray: jest.fn().mockResolvedValue([]) }),
    findOne: jest.fn().mockResolvedValue(null),
    ...overrides,
  });

  it.each([
    ['staff with report access', 'review', {}, BRANCH_ID],
    ['staff requesting all branches', 'review', {}, undefined],
    ['hidden financials', 'view', { dashboard: { financials: false } }, BRANCH_ID],
    ['no customer read', 'view', { customer: { read: false } }, BRANCH_ID],
    ['no report read', 'csv', { report: { read: false } }, BRANCH_ID],
    ['unassigned outlet', 'csv', {}, REFERRER_ID],
  ])('withholds customer history for %s', async (_, history, override, branch) => {
    const tx = makeTxnCollection();
    mockGetCollection.mockResolvedValue(tx);
    const access = {
      dashboard: { financials: true },
      customer: { read: true },
      report: { read: true },
      ...override,
    };
    const res = mockResponse();
    await ctrl.transactionDetails(
      mockRequest({
        user: { ...adminUser, role: 'staff', access },
        query: { customer_id: VALID_ID, history, branch },
      }),
      res
    );
    expect(res.status).toHaveBeenCalledWith(403);
    expect(tx.find).not.toHaveBeenCalled();
  });

  it.each([
    [0, null, true],
    [2, REFERRER_ID, true],
    [2, VALID_ID, false],
  ])(
    'checks zero-net history with %i entries and highest ID %s',
    async (entries, highest, mismatch) => {
      const repo = require('../../../src/repositories/customer.repository');
      jest.spyOn(repo.prototype, 'findById').mockResolvedValue({
        _id: VALID_ID,
        balance: 0,
        _syncMeta: { src: 'remote' },
        wallet_history: { entries: 2, highest: VALID_ID },
      });
      const tx = makeTxnCollection();
      tx.aggregate.mockReturnValueOnce({ toArray: async () => [{ balance: 0, entries, highest }] });
      mockGetCollection.mockImplementation(async (name) =>
        name === 'branches' ? { findOne: async () => ({ currency: 'INR' }) } : tx
      );
      const res = mockResponse();
      await ctrl.transactionDetails(
        mockRequest({ query: { customer_id: VALID_ID, history: 'view' } }),
        res
      );
      expect(res.json.mock.calls[0][0].data).toMatchObject({
        wallet_mismatch: mismatch,
        can_export: !mismatch,
      });
    }
  );

  it('checks the active outlet before offering checkout credit without reading history rows', async () => {
    const repo = require('../../../src/repositories/customer.repository');
    const customer = { _id: VALID_ID, balance: 5.125 };
    jest.spyOn(repo.prototype, 'findById').mockResolvedValue(customer);
    const tx = makeTxnCollection();
    const totals = [{ totalAmountDue: 5.125, totalPendingAmount: 1.005 }];
    tx.aggregate.mockReturnValue({ toArray: async () => totals });
    mockGetCollection.mockImplementation(async (name) =>
      name === 'branches'
        ? { findOne: async () => ({ currencyCode: 'KWD', currencyDigits: 3 }) }
        : tx
    );
    const read = async (branch) => {
      const res = mockResponse();
      res.set = jest.fn();
      await ctrl.transactionDetails(
        mockRequest({ query: { customer_id: VALID_ID, branch, history: 'checkout' } }),
        res
      );
      return res;
    };
    for (const invalid of [undefined, REFERRER_ID, [BRANCH_ID, REFERRER_ID]]) {
      expect((await read(invalid)).status).toHaveBeenCalledWith(403);
    }
    const valid = await read([BRANCH_ID]);
    expect(valid.set).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
    expect(valid.json).toHaveBeenCalledWith({
      type: 'success',
      data: {
        wallet: 5.125,
        pending: 1.005,
        currencyCode: 'KWD',
        currencyDigits: 3,
        currencySymbol: expect.any(String),
      },
    });
    const match = tx.aggregate.mock.calls[0][0][0].$match;
    expect(Object.keys(match).sort()).toEqual(['branch_id', 'customer_id', 'license']);
    expect(String(match.branch_id)).toBe(BRANCH_ID);
    customer.balance = 6;
    expect((await read(BRANCH_ID)).json.mock.calls[0][0].code).toBe('WALLET_HISTORY_MISMATCH');
    tx.findOne.mockResolvedValue({ wallet_unit_v1: true, currencyCode: 'USD', currencyDigits: 2 });
    expect((await read(BRANCH_ID)).json.mock.calls[0][0]).toMatchObject({
      code: 'WALLET_UNIT_CONFLICT',
      data: null,
    });
    expect(tx.find).not.toHaveBeenCalled();
    expect(tx.countDocuments).not.toHaveBeenCalled();
  });

  it('only compares a current, known currency pair on explicit owner request', async () => {
    const repo = require('../../../src/repositories/customer.repository');
    jest.spyOn(repo.prototype, 'findById').mockResolvedValue({ _id: VALID_ID });
    const tx = makeTxnCollection();
    tx.findOne.mockResolvedValue({ wallet_unit_v1: true, currencyCode: 'USD', currencyDigits: 2 });
    mockGetCollection.mockImplementation(async (name) =>
      name === 'branches' ? { findOne: async () => ({ currency: 'INR' }) } : tx
    );
    const reference = { from: 'USD', to: 'INR', date: '2026-01-01', rate: 90 };
    const provider = jest
      .spyOn(require('../../../src/helpers/currency-reference'), 'compare')
      .mockResolvedValue(reference);
    const read = async (query, user = adminUser) => {
      const res = mockResponse();
      res.set = jest.fn();
      await ctrl.transactionDetails(
        mockRequest({
          user,
          query: {
            customer_id: VALID_ID,
            history: 'reference',
            branch: BRANCH_ID,
            from: 'USD',
            to: 'INR',
            ...query,
          },
        }),
        res
      );
      return res;
    };
    try {
      const view = await read({ history: 'view' });
      expect(view.json.mock.calls[0][0].data.walletCurrencyConflict.canCompare).toBe(true);
      expect((await read({ branch: [] })).status).toHaveBeenCalledWith(403);
      expect(
        (await read({}, { ...adminUser, access: { report: { read: false } } })).status
      ).toHaveBeenCalledWith(403);
      expect((await read({ from: 'EUR' })).status).toHaveBeenCalledWith(409);
      expect(provider).not.toHaveBeenCalled();
      const result = await read({});
      expect(result.json).toHaveBeenCalledWith({ type: 'success', data: { reference } });
      expect(provider).toHaveBeenCalledWith('USD', 'INR');
      // A foreign entry is still present, but an older deposit now needs review.
      tx.aggregate.mockReturnValue({ toArray: async () => [{ invalid: 0 }] });
      const mixed = await read({ history: 'view' });
      const conflict = mixed.json.mock.calls[0][0].data.walletCurrencyConflict;
      expect(conflict.canReview).toBe(true);
      expect(conflict.canCompare).toBeUndefined();
      expect((await read({})).status).toHaveBeenCalledWith(409);
      expect(provider).toHaveBeenCalledTimes(1);
      tx.findOne.mockResolvedValue(null);
      expect((await read({})).status).toHaveBeenCalledWith(409);
      expect(provider).toHaveBeenCalledTimes(1);
    } finally {
      provider.mockRestore();
    }
  });

  it('limits unverified amounts to a read-only active outlet page and rechecks the hold', async () => {
    const repo = require('../../../src/repositories/customer.repository');
    jest.spyOn(repo.prototype, 'findById').mockResolvedValue({ _id: VALID_ID });
    const tx = makeTxnCollection();
    const rows = tx.find();
    tx.find.mockClear();
    const date = new Date('2024-07-11T12:00:00Z');
    rows.toArray.mockResolvedValue(
      Array(6).fill({
        _id: VALID_ID,
        amount: 12.25,
        type: 'in',
        date,
        currencyCode: 'USD',
        description: 'private',
        wallet_attachment: { content: 'private' },
      })
    );
    tx.findOne.mockResolvedValue({});
    tx.aggregate.mockReturnValue({ toArray: async () => [{ invalid: 0 }] });
    mockGetCollection.mockImplementation(async (name) =>
      name === 'branches' ? { findOne: async () => ({ currency: 'INR' }) } : tx
    );
    const read = async (history, branch = BRANCH_ID, user = adminUser) => {
      const res = mockResponse();
      res.set = jest.fn();
      await ctrl.transactionDetails(
        mockRequest({
          user,
          query: { customer_id: VALID_ID, history, branch, page: '2', limit: '999' },
        }),
        res
      );
      return res;
    };
    for (const branch of [[], [BRANCH_ID, REFERRER_ID], REFERRER_ID]) {
      expect((await read('review', branch)).status).toHaveBeenCalledWith(403);
    }
    expect(
      (await read('review', BRANCH_ID, { ...adminUser, access: { report: { read: false } } }))
        .status
    ).toHaveBeenCalledWith(403);
    const view = await read('view');
    expect(view.json.mock.calls[0][0].data.walletCurrencyConflict.canReview).toBe(true);
    expect((await read('reference')).status).toHaveBeenCalledWith(409);
    expect(tx.find).not.toHaveBeenCalled();
    const review = await read('review');
    expect(review.set).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
    expect(review.json).toHaveBeenCalledWith({
      type: 'success',
      data: {
        entries: Array(5).fill({ amount: 12.25, date, type: 'in' }),
        page: 2,
        more: true,
      },
    });
    const [scope, options] = tx.find.mock.calls[0];
    expect(String(scope.branch_id)).toBe(BRANCH_ID);
    expect(String(scope.customer_id)).toBe(VALID_ID);
    expect(scope.license.$in.map(String)).toEqual([LICENSE_ID, LICENSE_ID]);
    expect(scope.wallet_unit_v1).toEqual({ $ne: true });
    expect(options.projection).toEqual({ date: 1, created_date: 1, type: 1, amount: 1, _id: 0 });
    expect(rows.skip).toHaveBeenCalledWith(5);
    expect(rows.limit).toHaveBeenCalledWith(6);
    tx.findOne.mockResolvedValue(null);
    expect((await read('review')).status).toHaveBeenCalledWith(409);
    expect(tx.find).toHaveBeenCalledTimes(1);
  });

  it('rechecks the synced wallet before exporting, even after a successful view', async () => {
    const repo = require('../../../src/repositories/customer.repository');
    const customer = { _id: VALID_ID, balance: 0, _syncMeta: { src: 'peer' } };
    jest.spyOn(repo.prototype, 'findById').mockResolvedValue(customer);
    const tx = makeTxnCollection();
    mockGetCollection.mockImplementation(async (name) =>
      name === 'branches' ? { findOne: async () => ({ currency: 'INR' }) } : tx
    );
    const read = async (history) => {
      const res = mockResponse();
      await ctrl.transactionDetails(
        mockRequest({ query: { customer_id: VALID_ID, history } }),
        res
      );
      return res.json.mock.calls[0][0];
    };
    expect((await read('view')).data).toMatchObject({ can_export: true, wallet_mismatch: false });
    customer.balance = -5;
    expect((await read('csv')).code).toBe('WALLET_HISTORY_MISMATCH');
    expect((await read('view')).data).toMatchObject({ can_export: false, wallet_mismatch: true });
    expect(tx.find).toHaveBeenCalledTimes(2);
  });

  it('returns 200 when customer_id is undefined (ObjectId generates new id)', async () => {
    mockGetCollection.mockResolvedValue(makeTxnCollection());
    const req = mockRequest({ query: {} }); // no customer_id — ObjectId(undefined) generates new id
    const res = mockResponse();
    await ctrl.transactionDetails(req, res);
    // ObjectId(undefined) does not throw in modern driver — query proceeds
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('returns 500 when collection operation throws', async () => {
    mockGetCollection.mockRejectedValue(new Error('DB crash'));
    const req = mockRequest({ query: { customer_id: VALID_ID } });
    const res = mockResponse();
    await ctrl.transactionDetails(req, res);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
  });

  it('returns 200 with transaction data on success', async () => {
    const txnCol = makeTxnCollection({
      countDocuments: jest.fn().mockResolvedValue(2),
      aggregate: jest.fn().mockReturnValue({
        toArray: jest.fn().mockResolvedValue([
          {
            totalInAmount: 500,
            totalOutAmount: 100,
            totalAmountDue: 400,
            totalPendingAmount: 0,
          },
        ]),
      }),
    });
    mockGetCollection.mockResolvedValue(txnCol);
    const req = mockRequest({ query: { customer_id: VALID_ID } });
    const res = mockResponse();
    await ctrl.transactionDetails(req, res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ type: 'success' }));
  });

  it('uses branch[] array query param', async () => {
    const txnCol = makeTxnCollection();
    mockGetCollection.mockResolvedValue(txnCol);
    const req = mockRequest({ query: { customer_id: VALID_ID, 'branch[]': [BRANCH_ID] } });
    const res = mockResponse();
    await ctrl.transactionDetails(req, res);
    // branch filter is applied — just ensure it completes without error
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('counts once and excludes attachment bytes and reconciliation metadata from the history query', async () => {
    const txnCol = makeTxnCollection({
      countDocuments: jest.fn().mockResolvedValue(1),
      findOne: jest.fn().mockResolvedValue({ _id: VALID_ID, type: 'in', amount: 100 }),
      aggregate: jest.fn().mockReturnValue({ toArray: jest.fn().mockResolvedValue([]) }),
    });
    mockGetCollection.mockResolvedValue(txnCol);
    const req = mockRequest({ query: { customer_id: VALID_ID } });
    const res = mockResponse();
    await ctrl.transactionDetails(req, res);
    expect(txnCol.findOne).not.toHaveBeenCalled();
    expect(txnCol.countDocuments).toHaveBeenCalledTimes(1);
    expect(txnCol.find).toHaveBeenCalledWith(expect.any(Object), {
      projection: { 'wallet_attachment.content': 0, wallet_parent_v1: 0 },
    });
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('formats transaction dates with string_date field', async () => {
    const txnDate = new Date('2024-06-15T10:30:00.000Z');
    const txnCol = makeTxnCollection({
      find: jest.fn().mockReturnValue({
        sort: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        toArray: jest
          .fn()
          .mockResolvedValue([{ _id: VALID_ID, type: 'in', amount: 100, date: txnDate }]),
      }),
      countDocuments: jest.fn().mockResolvedValue(1),
      aggregate: jest.fn().mockReturnValue({ toArray: jest.fn().mockResolvedValue([]) }),
    });
    mockGetCollection.mockResolvedValue(txnCol);
    const req = mockRequest({ query: { customer_id: VALID_ID } });
    const res = mockResponse();
    await ctrl.transactionDetails(req, res);
    const { data } = res.json.mock.calls[0][0];
    expect(data.table.data.list[0].string_date).toMatch(/\d{2}\/\d{2}\/\d{4}/);
  });

  it('uses limit and page from query params', async () => {
    mockGetCollection.mockResolvedValue(makeTxnCollection());
    const req = mockRequest({ query: { customer_id: VALID_ID, limit: '20', page: '2' } });
    const res = mockResponse();
    await ctrl.transactionDetails(req, res);
    expect(res.status).toHaveBeenCalledWith(200);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// deleteTransaction — the route was live and the method did not exist
// ═══════════════════════════════════════════════════════════════════════════════
describe('CustomerController — deleteTransaction', () => {
  const OID = '64b000000000000000000001';
  const CUST = '64b000000000000000000002';

  const mkRes = () => {
    const res = {};
    res.status = jest.fn().mockReturnValue(res);
    res.json = jest.fn().mockReturnValue(res);
    return res;
  };

  const wire = (txnDoc, balance = 0) => {
    const txn = {
      findOne: jest.fn().mockResolvedValue(txnDoc),
      deleteOne: jest.fn().mockResolvedValue({ deletedCount: txnDoc ? 1 : 0 }),
      aggregate: jest.fn().mockReturnValue({
        toArray: jest.fn().mockResolvedValue(balance === null ? [] : [{ balance }]),
      }),
    };
    const customers = {
      findOne: jest.fn().mockResolvedValue({ _id: CUST }),
      updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
    };
    const removals = {
      findOne: jest.fn().mockResolvedValue(null),
      updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
    };
    mockGetCollection.mockReset();
    mockGetCollection
      .mockResolvedValueOnce(txn)
      .mockResolvedValueOnce(customers)
      .mockResolvedValueOnce(removals);
    return { txn, customers, removals };
  };

  test('it exists at all - the route had been calling a missing method', () => {
    expect(typeof ctrl.deleteTransaction).toBe('function');
  });

  test('both ids are required, so an id alone cannot delete anything', async () => {
    const res = mkRes();
    await ctrl.deleteTransaction({ user: adminUser, body: { id: OID } }, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  test('the lookup is scoped by customer AND license, never by id alone', async () => {
    const { txn } = wire({ _id: OID, amount: 50, type: 'in' }, 120);
    await ctrl.deleteTransaction(
      { user: adminUser, body: { id: OID, customer_id: CUST } },
      mkRes()
    );

    const scope = txn.findOne.mock.calls[0][0];
    expect(scope).toHaveProperty('customer_id');
    expect(scope).toHaveProperty('license');
    // and the delete uses the same scope, not a looser one
    expect(String(scope.branch_id)).toBe(BRANCH_ID);
    expect(txn.deleteOne.mock.calls[0][0]).toEqual({
      ...scope,
      sale_id: { $in: ['', null] },
      updated_date: null,
    });
  });

  test('rejects a read-only user before touching the ledger', async () => {
    const { txn } = wire({ _id: OID });
    const res = mkRes();
    await ctrl.deleteTransaction(
      {
        user: { ...adminUser, role: 'staff', access: { customer: { read: true } } },
        body: { id: OID, customer_id: CUST },
      },
      res
    );
    expect(res.status).toHaveBeenCalledWith(403);
    expect(txn.findOne).not.toHaveBeenCalled();
  });

  test('a failed reservation leaves the deposit and balance untouched', async () => {
    const { txn, customers, removals } = wire({ _id: OID, amount: 50 });
    removals.updateOne.mockRejectedValueOnce(Error('storage unavailable'));
    const res = mkRes();
    await ctrl.deleteTransaction({ user: adminUser, body: { id: OID, customer_id: CUST } }, res);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(txn.deleteOne).not.toHaveBeenCalled();
    expect(customers.updateOne).not.toHaveBeenCalled();
  });

  test('a changed deposit never publishes a removal', async () => {
    const { txn, customers, removals } = wire({ _id: OID, amount: 50 });
    txn.deleteOne.mockResolvedValueOnce({ deletedCount: 0 });
    const res = mkRes();
    await ctrl.deleteTransaction({ user: adminUser, body: { id: OID, customer_id: CUST } }, res);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(removals.updateOne).toHaveBeenCalledTimes(1);
    expect(removals.updateOne.mock.calls[0][1].$setOnInsert.document_name).toBeUndefined();
    expect(customers.updateOne).not.toHaveBeenCalled();
  });

  test('a transaction belonging to a sale is refused, not deleted', async () => {
    /* The UI shows a link icon rather than a trash for these, but the server
       must not trust that: deleting one would leave the sale believing it was
       paid while the ledger disagrees, with nothing flagging the gap. */
    const { txn } = wire({ _id: OID, sale_id: 'S-1', amount: 50, type: 'out' });
    const res = mkRes();
    await ctrl.deleteTransaction({ user: adminUser, body: { id: OID, customer_id: CUST } }, res);

    expect(txn.deleteOne).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json.mock.calls[0][0].message).toMatch(/belongs to a sale/i);
  });

  test('a missing transaction is a 404, not a silent recalculation', async () => {
    const { txn, customers } = wire(null);
    const res = mkRes();
    await ctrl.deleteTransaction({ user: adminUser, body: { id: OID, customer_id: CUST } }, res);

    expect(res.status).toHaveBeenCalledWith(404);
    expect(txn.deleteOne).not.toHaveBeenCalled();
    expect(customers.updateOne).not.toHaveBeenCalled();
  });

  test('the balance is re-derived after the delete, not adjusted by hand', async () => {
    const { txn, customers } = wire({ _id: OID, amount: 50, type: 'in' }, 70);
    const res = mkRes();
    await ctrl.deleteTransaction({ user: adminUser, body: { id: OID, customer_id: CUST } }, res);

    // it re-runs the same sum(in) - sum(out) aggregate the add path uses
    const pipeline = txn.aggregate.mock.calls[0][0];
    const group = pipeline.find((s) => s.$group);
    expect(group.$group.totalIn).toBeDefined();
    expect(group.$group.totalOut).toBeDefined();

    expect(customers.updateOne.mock.calls[0][1].$set.balance).toBe(70);
    expect(res.json.mock.calls[0][0].data).toBe(70);
  });

  test('keeps a local entry when the synced wallet is missing history', async () => {
    const { customers, txn } = wire({ _id: OID, amount: 2, type: 'in' }, 2);
    customers.findOne.mockResolvedValue({ _id: CUST, balance: -3, _syncMeta: { src: 'remote' } });
    const res = mkRes();
    await ctrl.deleteTransaction({ user: adminUser, body: { id: OID, customer_id: CUST } }, res);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(txn.deleteOne).not.toHaveBeenCalled();
    expect(customers.updateOne).not.toHaveBeenCalled();
  });

  test('deleting the last transaction leaves a balance of zero, not undefined', async () => {
    const { customers } = wire({ _id: OID, amount: 50, type: 'in' }, null);
    await ctrl.deleteTransaction(
      { user: adminUser, body: { id: OID, customer_id: CUST } },
      mkRes()
    );
    expect(customers.updateOne.mock.calls[0][1].$set.balance).toBe(0);
  });
});

describe('wallet evidence', () => {
  const query = { customer_id: VALID_ID, attachmentId: CATEGORY_ID };
  const response = () => ({ ...mockResponse(), set: jest.fn(), sendStatus: jest.fn() });

  it('requires customer read access for a wallet image', async () => {
    const txn = { findOne: jest.fn() };
    mockGetCollection.mockResolvedValueOnce(txn);
    jest.spyOn(ctrl, 'checkPermission').mockReturnValue(false);
    const res = response();
    await ctrl.transactionDetails(mockRequest({ query }), res);
    expect(res.sendStatus).toHaveBeenCalledWith(403);
    expect(txn.findOne).not.toHaveBeenCalled();
  });

  it('reads only the named image for this customer, tenant and active branch', async () => {
    const image = { type: 'image/png', content: 'sample' };
    const txn = { findOne: jest.fn().mockResolvedValue({ wallet_attachment: image }) };
    mockGetCollection.mockResolvedValueOnce(txn);
    jest.spyOn(ctrl, 'checkPermission').mockReturnValue(true);
    const res = response();
    await ctrl.transactionDetails(mockRequest({ query: { ...query, branch: REFERRER_ID } }), res);
    expect(txn.findOne).toHaveBeenCalledTimes(1);
    const [filter, options] = txn.findOne.mock.calls[0];
    expect(String(filter._id)).toBe(CATEGORY_ID);
    expect(String(filter.customer_id)).toBe(VALID_ID);
    expect(String(filter.license)).toBe(LICENSE_ID);
    expect(String(filter.branch_id)).toBe(BRANCH_ID);
    expect(options.projection).toEqual({ wallet_attachment: 1 });
    expect(res.set).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
    expect(res.json).toHaveBeenCalledWith({ type: 'success', data: image });
  });

  it('rejects an attachment without customer write permission before saving', async () => {
    jest.spyOn(ctrl, 'checkPermission').mockReturnValue(false);
    const res = response();
    await ctrl.transaction(mockRequest({ body: { id: VALID_ID, amount: 2 }, file: {} }), res);
    expect(res.sendStatus).toHaveBeenCalledWith(403);
    expect(mockGetCollection).not.toHaveBeenCalled();
  });
});
