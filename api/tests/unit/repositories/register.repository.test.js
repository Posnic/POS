'use strict';

/**
 * Unit tests for src/repositories/register.repository.js
 * CLASS export, 1785 lines, 21 methods, receives model via constructor
 */

jest.mock('../../../src/constants/registers.constants', () => ({
  REGISTER_STATUS: { OPENED: 'Opened', CLOSED: 'Closed' },
  ERROR_MESSAGES: {
    DOCUMENT_NOT_FOUND: 'Document Not Found',
    REGISTER_NOT_FOUND: 'Register Not Found',
    REGISTER_NOT_OPENED: 'Register is not opened',
    INVALID_REGISTER_ID: 'Invalid register ID',
    REGISTER_SESSION_LOCKED: 'This register is already open on another device or by another user',
    FAILED_FETCH_REGISTER_REPORT: 'Failed to fetch register report',
    FAILED_FETCH_REGISTER_SALE_DETAILS: 'Failed to fetch register sale details',
    NOT_VALID_INPUT: 'Not valid Input',
    UNAUTHORIZED: 'Unauthorized',
    SALES_DETAILS_NOT_FOUND: 'Sales Details Not Found',
  },
  SUCCESS_MESSAGES: {
    REGISTER_OPENED: 'Register Opened successfully',
    REGISTER_CLOSED: 'Register Closed successfully',
    REGISTER_FETCHED: 'Register get successfully',
    REGISTER_CASHDETAIL_UPDATED: 'Register Cashdetail update successfully',
    REGISTER_CASH_ENTRY_DELETED: 'Cash In/Out entry deleted successfully',
    PAYMENT_NOTE_UPDATED: 'Payment note updated successfully',
    AMOUNT_UPDATED: 'Amount Updated successfully',
    CASH_ADDED: 'Cash added successfully',
    CHANGES_RETRIEVED: 'Changes Retrieved',
    REGISTER_REPORT_DETAILS_RETRIEVED: 'Register report details retrieved successfully',
    DELETE_SUCCESS: 'Delete Successfully',
  },
}));

jest.mock('../../../src/helpers/registers.helper', () => ({
  formatRegisterDate: jest.fn((d) => (d ? new Date(d).toISOString() : null)),
}));

jest.mock('mongodb', () => {
  const m = jest.fn((id) => ({ toString: () => String(id), toHexString: () => String(id) }));
  m.isValid = jest.fn(() => true);
  return { ObjectId: m };
});

jest.mock('../../../src/repositories/base.repository', () => ({
  getAllDataChanges: jest.fn().mockResolvedValue({ status: true, data: [] }),
}));

jest.mock('../../../src/models/base.model', () => {
  function MockBaseModel(c) {
    this.collectionName = c;
  }
  MockBaseModel.prototype.toObjectId = jest.fn((id) => id);
  MockBaseModel.prototype.checkPlan = jest.fn().mockResolvedValue(0);
  MockBaseModel.prototype.assignFilterObjects = jest.fn((f) => f);
  MockBaseModel.prototype.startingDate = jest.fn((d) => (d ? new Date(d) : new Date('2026-01-01')));
  MockBaseModel.prototype.endingDate = jest.fn((d) => (d ? new Date(d) : new Date('2026-12-31')));
  MockBaseModel.prototype.getCollection = jest.fn().mockResolvedValue({
    find: jest.fn().mockReturnValue({
      sort: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      toArray: jest.fn().mockResolvedValue([]),
    }),
    findOne: jest.fn().mockResolvedValue(null),
    insertOne: jest.fn().mockResolvedValue({ insertedId: 'fake' }),
    updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
    countDocuments: jest.fn().mockResolvedValue(0),
    aggregate: jest.fn().mockReturnValue({ toArray: jest.fn().mockResolvedValue([]) }),
  });
  MockBaseModel.startingDate = jest.fn((d) => (d ? new Date(d) : new Date('2026-01-01')));
  MockBaseModel.endingDate = jest.fn((d) => (d ? new Date(d) : new Date('2026-12-31')));
  MockBaseModel.simplifyFields = jest.fn((d) => d);
  MockBaseModel.getSelectFields = jest.fn(() => ({}));
  MockBaseModel.getAllDataChanges = jest.fn().mockResolvedValue([]);
  MockBaseModel.deletedDocumentBackup = jest.fn().mockResolvedValue({});
  MockBaseModel.currentTimeZone = 'Asia/Kolkata';
  MockBaseModel.license = null;
  MockBaseModel.currentBranch = null;
  MockBaseModel.loggedUser = null;
  MockBaseModel.loggedUserName = null;
  return MockBaseModel;
});

jest.mock(
  '../../../src/models/register.model',
  () =>
    class RegisterModel {
      constructor() {
        this.collectionName = 'cashregister';
        this.fields = { register_name: {}, register_status: {} };
        this.branchId = null;
        this.licenseId = null;
        this.user = null;
        this.branchName = null;
        this.timeZone = 'Asia/Kolkata';
        this.loggedUserId = null;
      }
      getCollection(name) {
        return Promise.resolve({});
      }
      getSelectFields(fields) {
        return fields;
      }
    }
);

const RegisterRepository = require('../../../src/repositories/register.repository');
const BaseModel = require('../../../src/models/base.model');
const baseRepository = require('../../../src/repositories/base.repository');
const { ObjectId } = require('mongodb');
require('../../../src/helpers/registers.helper');
const {
  REGISTER_STATUS,
  ERROR_MESSAGES,
  SUCCESS_MESSAGES,
} = require('../../../src/constants/registers.constants');

const FAKE_ID = '64f9a1c2e3b4d5e6f7000001';
const FAKE_BRANCH = '64f9a1c2e3b4d5e6f7000002';
const FAKE_LICENSE = '64f9a1c2e3b4d5e6f7000003';
const FAKE_REG = '64f9a1c2e3b4d5e6f7000004';
const FAKE_USER = '64f9a1c2e3b4d5e6f7000005';

const mkChain = (result) => ({
  sort: jest.fn().mockReturnThis(),
  skip: jest.fn().mockReturnThis(),
  limit: jest.fn().mockReturnThis(),
  select: jest.fn().mockReturnThis(),
  toArray: jest.fn().mockResolvedValue(result),
});
const mkAgg = (result) => ({ toArray: jest.fn().mockResolvedValue(result) });
const mkIter = (docs) => ({
  [Symbol.asyncIterator]: async function* () {
    for (const d of docs) yield d;
  },
});

describe('RegisterRepository', () => {
  let repo, col, modelMock;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    BaseModel.license = FAKE_LICENSE;
    BaseModel.currentBranch = FAKE_BRANCH;
    BaseModel.loggedUser = FAKE_USER;
    BaseModel.loggedUserName = 'Test User';
    BaseModel.simplifyFields.mockImplementation((d) => d);
    BaseModel.getSelectFields.mockReturnValue({});

    col = {
      find: jest.fn().mockReturnValue(mkChain([])),
      findOne: jest.fn().mockResolvedValue(null),
      insertOne: jest.fn().mockResolvedValue({ insertedId: FAKE_ID }),
      updateOne: jest.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
      updateMany: jest.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
      deleteOne: jest.fn().mockResolvedValue({ deletedCount: 1 }),
      countDocuments: jest.fn().mockResolvedValue(0),
      createIndex: jest.fn().mockResolvedValue('one_open_session_per_register'),
      aggregate: jest.fn().mockReturnValue(mkAgg([])),
    };

    BaseModel.prototype.getCollection = jest.fn().mockResolvedValue(col);

    modelMock = {
      collectionName: 'cashregister',
      fields: { register_name: {}, register_status: {} },
      branchId: FAKE_BRANCH,
      licenseId: FAKE_LICENSE,
      user: { _id: FAKE_USER, username: 'admin', firstname: 'Admin' },
      branchName: 'Main Branch',
      timeZone: 'Asia/Kolkata',
      loggedUserId: FAKE_USER,
      getCollection: jest.fn().mockResolvedValue(col),
      getSelectFields: jest.fn().mockReturnValue({}),
    };

    repo = new RegisterRepository(modelMock);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('constructor', () => {
    test('uses injected model', () => {
      expect(repo.model).toBe(modelMock);
    });
    test('creates default model when none provided', () => {
      const r = new RegisterRepository();
      expect(r.model).toBeDefined();
    });
  });

  describe('getDataChanges', () => {
    test('delegates to baseRepository', async () => {
      await repo.getDataChanges('registers', '2026-01-01');
      expect(baseRepository.getAllDataChanges).toHaveBeenCalledWith(
        'cashregister',
        'registers',
        '2026-01-01',
        expect.any(Object)
      );
    });
    test('returns error on exception', async () => {
      baseRepository.getAllDataChanges.mockRejectedValueOnce(new Error('fail'));
      const r = await repo.getDataChanges('registers', '2026-01-01');
      expect(r.status).toBe(false);
      expect(r.message).toBe('fail');
    });
  });

  describe('getcashFieldData', () => {
    test('returns denomination data', async () => {
      const dc = {
        aggregate: jest
          .fn()
          .mockReturnValue(mkAgg([{ _id: FAKE_ID, cash_fields: { field_value: 100 } }])),
      };
      BaseModel.prototype.getCollection = jest.fn().mockResolvedValue(dc);
      const r = await repo.getcashFieldData();
      expect(r.status).toBe(true);
      expect(r.data).toEqual([{ cashfield: 100, cashfiled_id: FAKE_ID }]);
    });
    test('skips null cash fields', async () => {
      const dc = {
        aggregate: jest
          .fn()
          .mockReturnValue(mkAgg([{ _id: FAKE_ID, cash_fields: { field_value: null } }])),
      };
      BaseModel.prototype.getCollection = jest.fn().mockResolvedValue(dc);
      const r = await repo.getcashFieldData();
      expect(r.data).toEqual([]);
    });
    test('returns error on exception', async () => {
      BaseModel.prototype.getCollection = jest.fn().mockRejectedValue(new Error('fail'));
      const r = await repo.getcashFieldData();
      expect(r.status).toBe(false);
    });
  });

  describe('registerReportPage', () => {
    test('returns paginated report with payment data', async () => {
      const doc = {
        _id: FAKE_ID,
        register_name: 'Reg1',
        opening_float: 100,
        cashin_amount: 50,
        cashout_amount: 20,
        register_sales: [
          { register_amount: 200, grand_total: 200, return_total: 0, payment_mode: 'Cash' },
        ],
        register_opendate: new Date('2026-01-01'),
        register_closedate: new Date('2026-01-02'),
      };
      col.find.mockReturnValue(mkChain([doc]));
      col.countDocuments.mockResolvedValue(1);
      modelMock.getCollection = jest.fn().mockResolvedValue(col);
      const r = await repo.registerReportPage({}, {});
      expect(r.status).toBe(true);
      expect(r.total).toBe(1);
      expect(r.list).toHaveLength(1);
    });
    test('provides default Cash payment when empty', async () => {
      const doc = { _id: FAKE_ID, register_name: 'Reg1', register_sales: [] };
      col.find.mockReturnValue(mkChain([doc]));
      col.countDocuments.mockResolvedValue(1);
      modelMock.getCollection = jest.fn().mockResolvedValue(col);
      const r = await repo.registerReportPage({}, {});
      expect(r.data).toEqual([{ payment_mode: 'Cash', sale_total: 0, return_total: 0, count: 0 }]);
    });
    test('uses default pagination', async () => {
      col.find.mockReturnValue(mkChain([]));
      col.countDocuments.mockResolvedValue(0);
      modelMock.getCollection = jest.fn().mockResolvedValue(col);
      const r = await repo.registerReportPage({}, {});
      expect(r.current_page).toBe(1);
      expect(r.per_page).toBe(5);
    });
    test('returns error on exception', async () => {
      BaseModel.prototype.getCollection = jest.fn().mockRejectedValue(new Error('fail'));
      const r = await repo.registerReportPage({}, {});
      expect(r.status).toBe(false);
    });
  });

  describe('registeropendateFilterPage', () => {
    test('returns date range for valid register', async () => {
      col.aggregate.mockReturnValue(
        mkAgg([
          {
            startingDate: new Date('2026-01-01'),
            endingDate: new Date('2026-01-02'),
            register_name: 'Reg1',
            branch_name: 'Main',
          },
        ])
      );
      modelMock.getCollection = jest.fn().mockResolvedValue(col);
      const r = await repo.registeropendateFilterPage({ registerid: FAKE_ID });
      expect(r.status).toBe(true);
      expect(r.data.register_name).toBe('Reg1');
    });
    test('returns error for invalid id', async () => {
      ObjectId.isValid.mockReturnValueOnce(false);
      const r = await repo.registeropendateFilterPage({ registerid: 'bad' });
      expect(r.status).toBe(false);
      expect(r.message).toBe(ERROR_MESSAGES.INVALID_REGISTER_ID);
    });
    test('returns not found when empty', async () => {
      col.aggregate.mockReturnValue(mkAgg([]));
      modelMock.getCollection = jest.fn().mockResolvedValue(col);
      const r = await repo.registeropendateFilterPage({ registerid: FAKE_ID });
      expect(r.status).toBe(false);
      expect(r.message).toBe(ERROR_MESSAGES.REGISTER_NOT_FOUND);
    });
    test('returns error on exception', async () => {
      modelMock.getCollection = jest.fn().mockRejectedValue(new Error('fail'));
      const r = await repo.registeropendateFilterPage({ registerid: FAKE_ID });
      expect(r.status).toBe(false);
    });
  });

  describe('userFindStatus', () => {
    test('returns register data and updates current register', async () => {
      const docs = [
        {
          _id: {
            register_id: FAKE_ID,
            register_name: 'Reg1',
            register_status: 'Opened',
            current_registerId: FAKE_REG,
          },
        },
      ];
      const uc = {
        aggregate: jest.fn().mockReturnValue(mkIter(docs)),
        updateOne: jest.fn().mockResolvedValue({}),
      };
      modelMock.getCollection = jest
        .fn()
        .mockImplementation((n) => (n === 'users' ? Promise.resolve(uc) : Promise.resolve(col)));
      const r = await repo.userFindStatus({ registerid: FAKE_ID });
      expect(r.status).toBe(true);
      expect(r.data.register_data).toHaveLength(1);
      expect(uc.updateOne).toHaveBeenCalled();
    });
    test('returns empty data when no matches', async () => {
      const uc = {
        aggregate: jest.fn().mockReturnValue(mkIter([])),
        updateOne: jest.fn().mockResolvedValue({}),
      };
      modelMock.getCollection = jest
        .fn()
        .mockImplementation((n) => (n === 'users' ? Promise.resolve(uc) : Promise.resolve(col)));
      const r = await repo.userFindStatus({ registerid: FAKE_ID });
      expect(r.status).toBe(true);
      expect(r.data.register_data).toEqual([]);
    });
    test('returns error on exception', async () => {
      modelMock.getCollection = jest.fn().mockRejectedValue(new Error('fail'));
      const r = await repo.userFindStatus({ registerid: FAKE_ID });
      expect(r.status).toBe(false);
    });
  });

  describe('registeraddInsert', () => {
    test('rejects non-scalar opening identities before looking up a shift', async () => {
      for (const field of ['branchId', 'licenseId', 'user', 'register_Id']) {
        const invalid = { value: FAKE_ID };
        const data = { register_Id: FAKE_ID };
        const original = modelMock[field];
        if (field === 'register_Id') data.register_Id = invalid;
        else modelMock[field] = field === 'user' ? { _id: invalid } : invalid;
        expect((await repo.registeraddInsert(data)).statusCode).toBe(403);
        modelMock[field] = original;
      }
      expect(col.findOne).not.toHaveBeenCalled();
    });
    test.each([
      [2, '12.50', 12.5],
      [0, '0.00', 0],
      [0, '100', 100],
      [3, '1.234', 1.234],
      [4, '0.0001', 0.0001],
      [0, '1.5', null],
      [2, '0.005', null],
      [2, '900719925474099.99', null],
      [2, '-35', null],
      [2, '1e3', null],
      [2, '', null],
      [2, [35], null],
    ])(
      'stores exact opening amounts only (%i digits, %p)',
      async (currencyDigits, raw, expected) => {
        modelMock.getCollection = jest.fn(async (name) =>
          name === 'branches'
            ? {
                findOne: async () => ({
                  currencyDigits,
                  register: [{ register_id: FAKE_ID, register_name: 'Main' }],
                }),
              }
            : col
        );
        const result = await repo.registeraddInsert({ register_Id: FAKE_ID, opening_float: raw });
        if (expected === null) {
          expect(result.statusCode).toBe(400);
          expect(result.data).toEqual({ field: 'opening_float', digits: currencyDigits });
          expect(col.insertOne).not.toHaveBeenCalled();
        } else {
          expect(result.status).toBe(true);
          expect(col.insertOne.mock.calls[0][0].opening_float).toBe(expected);
        }
      }
    );
    test('creates new register', async () => {
      modelMock.getCollection = jest.fn(async (name) =>
        name === 'branches'
          ? {
              findOne: async () => ({
                register: [{ register_id: FAKE_ID, register_name: 'Main' }],
              }),
            }
          : col
      );
      const r = await repo.registeraddInsert({ register_Id: FAKE_ID, opening_float: '100' });
      expect(r.status).toBe(true);
      expect(r.message).toBe(SUCCESS_MESSAGES.REGISTER_OPENED);
      expect(col.insertOne).toHaveBeenCalled();
    });
    test('rejects unlisted registers and another cashier’s assigned till', async () => {
      for (const restricted of [true, false]) {
        modelMock.getCollection = jest.fn(async (name) =>
          name === 'cashregister'
            ? col
            : {
                findOne: async () =>
                  name === 'users'
                    ? { registers: restricted ? [FAKE_REG] : [] }
                    : { register: [{ register_id: restricted ? FAKE_ID : FAKE_REG }] },
              }
        );
        expect(
          (await repo.registeraddInsert({ register_Id: FAKE_ID, opening_float: 0 })).statusCode
        ).toBe(403);
      }
      expect(col.insertOne).not.toHaveBeenCalled();
    });
    test('updates existing opened register', async () => {
      col.findOne.mockResolvedValue({ _id: FAKE_ID, register_status: 'Opened' });
      modelMock.getCollection = jest.fn().mockResolvedValue(col);
      const r = await repo.registeraddInsert({ register_Id: FAKE_ID, opening_float: '200' });
      expect(r.status).toBe(true);
      expect(col.updateOne).toHaveBeenCalled();
    });
    test('returns error on exception', async () => {
      modelMock.getCollection = jest.fn().mockRejectedValue(new Error('fail'));
      const r = await repo.registeraddInsert({ register_Id: FAKE_ID });
      expect(r.status).toBe(false);
    });
  });

  describe('registerUpdateList', () => {
    test('updates the name without changing the recorded opening float', async () => {
      modelMock.getCollection = jest.fn().mockResolvedValue(col);
      const r = await repo.registerUpdateList({
        cash_register_id: FAKE_ID,
        register_name: '  New Name  ',
        opening_float: '150.50',
      });
      expect(r.status).toBe(true);
      expect(r.data.register_name).toBe('New Name');
      expect(r.data).not.toHaveProperty('opening_float');
      expect(col.updateOne.mock.calls[0][1].$set).not.toHaveProperty('opening_float');
    });
    test('returns error for invalid id', async () => {
      ObjectId.isValid.mockReturnValueOnce(false);
      const r = await repo.registerUpdateList({ cash_register_id: 'bad' });
      expect(r.status).toBe(false);
      expect(r.message).toBe(ERROR_MESSAGES.INVALID_REGISTER_ID);
    });
    test('returns error when no fields', async () => {
      modelMock.getCollection = jest.fn().mockResolvedValue(col);
      const r = await repo.registerUpdateList({ cash_register_id: FAKE_ID });
      expect(r.status).toBe(false);
      expect(r.message).toBe(ERROR_MESSAGES.NOT_VALID_INPUT);
    });
    test('returns not found when no match', async () => {
      col.updateOne.mockResolvedValue({ matchedCount: 0 });
      modelMock.getCollection = jest.fn().mockResolvedValue(col);
      const r = await repo.registerUpdateList({ cash_register_id: FAKE_ID, register_name: 'X' });
      expect(r.status).toBe(false);
      expect(r.message).toBe(ERROR_MESSAGES.REGISTER_NOT_FOUND);
    });
    test('returns error on exception', async () => {
      modelMock.getCollection = jest.fn().mockRejectedValue(new Error('fail'));
      const r = await repo.registerUpdateList({ cash_register_id: FAKE_ID, register_name: 'X' });
      expect(r.status).toBe(false);
    });
  });

  describe('registerInOutDetail', () => {
    test('pushes cash detail', async () => {
      col.findOne.mockResolvedValue({ opening_float: 100 });
      modelMock.getCollection = jest.fn().mockResolvedValue(col);
      const r = await repo.registerInOutDetail({
        cash_register_id: FAKE_ID,
        movement_id: 'test-movement-01',
        in_amount: '50',
        out_amount: '20',
        in_description: 'Deposit',
        out_description: 'Withdrawal',
      });
      expect(r.status).toBe(true);
      expect(r.message).toBe(SUCCESS_MESSAGES.REGISTER_CASHDETAIL_UPDATED);
      expect(col.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ _id: expect.anything() }),
        expect.objectContaining({ $push: expect.any(Object) })
      );
    });
    test('returns error on exception', async () => {
      modelMock.getCollection = jest.fn().mockRejectedValue(new Error('fail'));
      const r = await repo.registerInOutDetail({ cash_register_id: FAKE_ID });
      expect(r.status).toBe(false);
    });
  });

  describe('deleteCashInOut', () => {
    test('appends one reversal without deleting the original', async () => {
      col.findOne.mockResolvedValue({ cashInOutDetail: [{ cashin_amount: 10 }] });
      modelMock.getCollection = jest.fn().mockResolvedValue(col);
      const r = await repo.deleteCashInOut({
        register_id: FAKE_ID,
        index: 0,
        reason: 'Duplicate entry',
      });
      expect(r.status).toBe(true);
      expect(r.data.cashout_amount).toBe(10);
      expect(col.updateOne).toHaveBeenCalledTimes(1);
    });
    test('returns error on exception', async () => {
      modelMock.getCollection = jest.fn().mockRejectedValue(new Error('fail'));
      const r = await repo.deleteCashInOut({ register_id: FAKE_ID, index: 0 });
      expect(r.status).toBe(false);
    });
  });

  describe('registercloseUpdate', () => {
    test('an unbalanced split keeps the session open', async () => {
      col.findOne.mockResolvedValue({
        register_sales: [{ multi_payment: { cash: 1 }, register_amount: 2 }],
      });
      expect((await repo.registercloseUpdate({ cash_register_id: FAKE_ID })).statusCode).toBe(409);
      expect(col.updateOne).not.toHaveBeenCalled();
    });

    test('closes register', async () => {
      col.findOne.mockResolvedValue({ _id: FAKE_ID });
      modelMock.getCollection = jest.fn().mockResolvedValue(col);
      const r = await repo.registercloseUpdate({ cash_register_id: FAKE_ID });
      expect(r.status).toBe(true);
      expect(r.message).toBe(SUCCESS_MESSAGES.REGISTER_CLOSED);
      expect(r.data.register_status).toBe(REGISTER_STATUS.CLOSED);
    });

    test('persists expected/counted/over_short from the session at close', async () => {
      col.findOne.mockResolvedValue({
        _id: FAKE_ID,
        register_status: REGISTER_STATUS.OPENED,
        opening_float: '100',
        register_sales: [
          { register_paymentmode: 'Cash', register_amount: '250' },
          { register_paymentmode: 'Card', register_amount: '400' },
          { multi_payment: { cash: 50, card: 30 } },
        ],
        cashInOutDetail: [{ cashin_amount: '20' }, { cashout_amount: '70' }],
        countedAmount: [{ paymenttype: 'Cash', value: '340' }],
      });
      modelMock.getCollection = jest.fn().mockResolvedValue(col);
      const r = await repo.registercloseUpdate({ cash_register_id: FAKE_ID });
      expect(r.status).toBe(true);
      // 100 float + 250 cash + 50 multi-cash + 20 in - 70 out = 350 expected
      expect(r.data.closing_expected).toBe(350);
      expect(r.data.closing_counted).toBe(340);
      expect(r.data.over_short).toBe(-10);
    });

    test('a later partial payment carries the old bill once and counts only the price change', () => {
      const { reconciliation, rangeSummary } = require('../../../src/helpers/register-tally');
      const first = {
        opening_float: 0,
        register_sales: [
          { sales_id: FAKE_ID, register_paymentmode: 'Pending', register_amount: 40 },
        ],
      };
      const next = {
        opening_float: 0,
        register_sales: [
          {
            sales_id: String(FAKE_ID),
            register_paymentmode: 'Cash',
            register_amount: 15,
            prior_register_total: 40,
            register_pending: 27,
          },
        ],
      };
      expect(reconciliation(next)).toMatchObject({ total: 2, received: 15, previouslyBilled: 40 });
      for (const shifts of [[first, next], [next, first], [next]]) {
        const report = rangeSummary(shifts);
        expect(report.common_details.billedTotal).toBe(shifts.length === 2 ? 42 : 2);
        expect(report.sale_details).toEqual(
          expect.arrayContaining([
            { payment_mode: 'Cash', sale_total: 15 },
            { payment_mode: 'Pending', sale_total: 27 },
          ])
        );
      }
    });

    test('partial cash and unpaid bills retain the full sale value through close and reprint', async () => {
      const { reconciliation, rangeSummary } = require('../../../src/helpers/register-tally');
      const session = {
        _id: FAKE_ID,
        register_status: REGISTER_STATUS.OPENED,
        opening_float: 100,
        register_sales: [
          {
            register_paymentmode: 'Cash',
            register_amount: 75,
            multi_payment: { Cash: 75 },
            register_pending: 5,
          },
          { register_paymentmode: 'Pending', register_amount: 40 },
        ],
        countedAmount: [{ paymenttype: 'Cash', value: '175' }],
      };
      col.findOne.mockResolvedValue(session);
      modelMock.getCollection = jest.fn().mockResolvedValue(col);
      const closed = await repo.registercloseUpdate({ cash_register_id: FAKE_ID });
      expect(closed.status).toBe(true);
      expect(closed.data).toMatchObject({
        closing_expected: 175,
        closing_counted: 175,
        over_short: 0,
      });
      for (const shift of [session, { ...session, ...closed.data }]) {
        expect(reconciliation(shift)).toMatchObject({ total: 120, received: 75, transactions: 2 });
        expect(rangeSummary([shift]).sale_details).toEqual(
          expect.arrayContaining([
            { payment_mode: 'Cash', sale_total: 75 },
            { payment_mode: 'Pending', sale_total: 45 },
          ])
        );
      }
    });

    test('the open report identifies legacy card counts without changing the stored label', async () => {
      const countedAmount = [{ paymenttype: 'Credit Card', value: 50 }];
      col.findOne.mockResolvedValue({
        register_status: 'Opened',
        register_sales: [{ register_paymentmode: 'Debit Card', register_amount: 55 }],
        countedAmount,
      });
      modelMock.getCollection = jest.fn().mockResolvedValue(col);
      const opened = await repo.cashRegisterOpenManualModel(FAKE_ID);
      expect(opened.data.paymentTally.Card).toBe(55);
      expect(opened.data.countedAmount).toEqual([
        { paymenttype: 'Credit Card', value: 50, tenderKey: 'card' },
      ]);
      expect(countedAmount).toEqual([{ paymenttype: 'Credit Card', value: 50 }]);
    });

    test('legacy sessions retain hundredths and custom tender labels remain distinct', async () => {
      const session = {
        register_status: 'Opened',
        register_sales: [
          { register_paymentmode: 'Cash', register_amount: '1.005' },
          { register_paymentmode: 'Cash', register_amount: '-0.005' },
          { register_paymentmode: 'Gift card', register_amount: 7 },
          { register_paymentmode: 'Giftcard', register_amount: 8 },
        ],
      };
      col.findOne.mockResolvedValue(session);
      modelMock.getCollection = jest.fn().mockResolvedValue(col);
      const opened = await repo.cashRegisterOpenManualModel(FAKE_ID);
      expect(opened.data.paymentTally).toEqual({ Cash: 1, 'Gift card': 7, Giftcard: 8 });
      expect(repo._expectedCashAtClose(session)).toBe(1);
    });

    test('a register cannot report a total from entries with a different currency precision', () => {
      expect(() =>
        repo._expectedCashAtClose({
          currencyCode: 'KWD',
          currencyDigits: 3,
          register_sales: [{ register_paymentmode: 'Cash', register_amount: 3, currencyDigits: 2 }],
        })
      ).toThrow('Precision mismatch');
    });

    test('close requires the same reviewed noncash totals, methods and saved counts', async () => {
      const session = {
        _id: FAKE_ID,
        register_status: REGISTER_STATUS.OPENED,
        opening_float: 100,
        register_sales: [
          { register_paymentmode: 'Debit Card', register_amount: 55 },
          { register_paymentmode: 'Gift / 店', register_amount: 4 },
        ],
        countedAmount: [{ paymenttype: 'Credit Card', value: 0 }],
      };
      col.findOne.mockResolvedValue(session);
      modelMock.getCollection = jest.fn().mockResolvedValue(col);
      const card = { method: 'card', expected: 55, counted: 0 };
      const gift = { method: 'gift / 店', expected: 4, counted: null };
      const close = (review) =>
        repo.registercloseUpdate({
          cash_register_id: FAKE_ID,
          reviewed_cash: { expected: 100, counted: null },
          reviewed_tenders: review,
        });
      for (const stale of [
        [gift, { ...card, counted: null }],
        [card, { ...gift, expected: 3 }],
        [card, { ...gift, counted: 0 }],
        [gift, gift],
        [card],
        [card, gift, { method: 'upi', expected: 0, counted: null }],
        null,
      ]) {
        expect(await close(stale)).toMatchObject({ status: false, statusCode: 409 });
      }
      expect(col.updateOne).not.toHaveBeenCalled();
      expect(await close([gift, card])).toMatchObject({ status: true });
      expect(col.updateOne).toHaveBeenCalledTimes(1);
    });

    test('a corrected payment keeps its count visible and distinct from similarly named methods', async () => {
      const session = {
        register_status: REGISTER_STATUS.OPENED,
        register_sales: [{ register_paymentmode: 'ss card', register_amount: 4 }],
        countedAmount: [{ paymenttype: 'ß card', value: 3 }],
      };
      col.findOne.mockResolvedValue(session);
      modelMock.getCollection = jest.fn().mockResolvedValue(col);
      const report = await repo.cashRegisterOpenManualModel(FAKE_ID);
      expect(report.data.paymentTally).toEqual({ Cash: 0, 'Ss card': 4, 'ß card': 0 });
    });

    test('a blind close (nothing counted) stores expected with null counted', async () => {
      col.findOne.mockResolvedValue({
        _id: FAKE_ID,
        register_status: REGISTER_STATUS.OPENED,
        opening_float: 100,
        register_sales: [],
        cashInOutDetail: [],
        countedAmount: [],
      });
      modelMock.getCollection = jest.fn().mockResolvedValue(col);
      const r = await repo.registercloseUpdate({ cash_register_id: FAKE_ID });
      expect(r.status).toBe(true);
      expect(r.data.closing_expected).toBe(100);
      expect(r.data.closing_counted).toBeNull();
      expect(r.data.over_short).toBeNull();
    });
    test('returns error on exception', async () => {
      modelMock.getCollection = jest.fn().mockRejectedValue(new Error('fail'));
      const r = await repo.registercloseUpdate({ cash_register_id: FAKE_ID });
      expect(r.status).toBe(false);
    });
  });

  describe('cashRegisterOpenManualModel', () => {
    test('error when not found', async () => {
      col.findOne.mockResolvedValue(null);
      modelMock.getCollection = jest.fn().mockResolvedValue(col);
      const r = await repo.cashRegisterOpenManualModel(FAKE_ID);
      expect(r.status).toBe(false);
      expect(r.message).toBe(ERROR_MESSAGES.DOCUMENT_NOT_FOUND);
    });
    test('error when not opened', async () => {
      col.findOne.mockResolvedValue({ _id: FAKE_ID, register_status: 'Closed' });
      modelMock.getCollection = jest.fn().mockResolvedValue(col);
      const r = await repo.cashRegisterOpenManualModel(FAKE_ID);
      expect(r.status).toBe(false);
      expect(r.message).toBe(ERROR_MESSAGES.REGISTER_NOT_OPENED);
    });
    test('returns with payment tally', async () => {
      const doc = {
        _id: FAKE_ID,
        register_status: 'Opened',
        register_sales: [
          { register_paymentmode: 'Cash', register_amount: '100' },
          { register_paymentmode: 'Card', register_amount: '50' },
        ],
        cashInOutDetail: [],
        opening_float: 50,
      };
      col.findOne.mockResolvedValue(doc);
      modelMock.getCollection = jest.fn().mockResolvedValue(col);
      const r = await repo.cashRegisterOpenManualModel(FAKE_ID);
      expect(r.status).toBe(true);
      expect(r.data.paymentTally.Cash).toBe(150);
      expect(r.data.paymentTally.Card).toBe(50);
    });
    test('handles multi_payment', async () => {
      const doc = {
        _id: FAKE_ID,
        register_status: 'Opened',
        register_sales: [{ multi_payment: JSON.stringify({ cash: 80, card: 20 }) }],
        cashInOutDetail: [],
        opening_float: 0,
      };
      col.findOne.mockResolvedValue(doc);
      modelMock.getCollection = jest.fn().mockResolvedValue(col);
      const r = await repo.cashRegisterOpenManualModel(FAKE_ID);
      expect(r.status).toBe(true);
      expect(r.data.paymentTally.Cash).toBe(80);
      expect(r.data.paymentTally.Card).toBe(20);
    });
    test('handles cashInOutDetail', async () => {
      const doc = {
        _id: FAKE_ID,
        register_status: 'Opened',
        register_sales: [{ register_paymentmode: 'Cash', register_amount: '100' }],
        cashInOutDetail: [{ cashin_amount: 30, cashout_amount: 10 }],
        opening_float: 0,
      };
      col.findOne.mockResolvedValue(doc);
      modelMock.getCollection = jest.fn().mockResolvedValue(col);
      const r = await repo.cashRegisterOpenManualModel(FAKE_ID);
      expect(r.status).toBe(true);
      expect(r.data.paymentTally.Cash).toBe(120);
    });
    test('normalizes Creditcard to Card', async () => {
      const doc = {
        _id: FAKE_ID,
        register_status: 'Opened',
        register_sales: [{ register_paymentmode: 'CreditCard', register_amount: '100' }],
        cashInOutDetail: [],
        opening_float: 0,
      };
      col.findOne.mockResolvedValue(doc);
      modelMock.getCollection = jest.fn().mockResolvedValue(col);
      const r = await repo.cashRegisterOpenManualModel(FAKE_ID);
      expect(r.status).toBe(true);
      expect(r.data.paymentTally.Card).toBe(100);
    });
    test('returns error on exception', async () => {
      modelMock.getCollection = jest.fn().mockRejectedValue(new Error('fail'));
      const r = await repo.cashRegisterOpenManualModel(FAKE_ID);
      expect(r.status).toBe(false);
    });
  });

  describe('getCashRegisterModel', () => {
    test('returns register', async () => {
      col.findOne.mockResolvedValue({ _id: FAKE_ID, register_name: 'Reg1' });
      modelMock.getCollection = jest.fn().mockResolvedValue(col);
      const r = await repo.getCashRegisterModel(FAKE_ID);
      expect(r.status).toBe(true);
      expect(r.data.register_name).toBe('Reg1');
    });
    test('error when not found', async () => {
      col.findOne.mockResolvedValue(null);
      modelMock.getCollection = jest.fn().mockResolvedValue(col);
      const r = await repo.getCashRegisterModel(FAKE_ID);
      expect(r.status).toBe(false);
      expect(r.message).toBe(ERROR_MESSAGES.DOCUMENT_NOT_FOUND);
    });
    test('returns error on exception', async () => {
      modelMock.getCollection = jest.fn().mockRejectedValue(new Error('fail'));
      const r = await repo.getCashRegisterModel(FAKE_ID);
      expect(r.status).toBe(false);
    });
  });

  describe('registerCountedAmount', () => {
    test('pushes new counted amount', async () => {
      col.findOne.mockResolvedValue({ countedAmount: [] });
      modelMock.getCollection = jest.fn().mockResolvedValue(col);
      const r = await repo.registerCountedAmount({
        register_row_Id: FAKE_ID,
        payment_Type: 'Cash',
        countedAmount: '500',
      });
      expect(r.status).toBe(true);
      expect(r.message).toBe(SUCCESS_MESSAGES.AMOUNT_UPDATED);
      expect(col.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ _id: expect.anything() }),
        expect.objectContaining({ $push: expect.any(Object) })
      );
    });
    test('updates existing counted amount', async () => {
      col.findOne.mockResolvedValue({
        _id: FAKE_ID,
        countedAmount: [{ paymenttype: 'cash', value: 2 }],
      });
      modelMock.getCollection = jest.fn().mockResolvedValue(col);
      const r = await repo.registerCountedAmount({
        register_row_Id: FAKE_ID,
        payment_Type: 'Cash',
        countedAmount: '500',
      });
      expect(r.status).toBe(true);
      expect(col.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({
          _id: expect.anything(),
          register_status: 'Opened',
          countedAmount: [{ paymenttype: 'cash', value: 2 }],
        }),
        { $currentDate: { updated_date: true }, $set: { 'countedAmount.0.value': 500 } }
      );
    });
    test('returns error on exception', async () => {
      modelMock.getCollection = jest.fn().mockRejectedValue(new Error('fail'));
      const r = await repo.registerCountedAmount({
        register_row_Id: FAKE_ID,
        payment_Type: 'Cash',
        countedAmount: '500',
      });
      expect(r.status).toBe(false);
    });
  });

  describe('registerPaymentNoteModel', () => {
    test('updates payment note', async () => {
      modelMock.getCollection = jest.fn().mockResolvedValue(col);
      const r = await repo.registerPaymentNoteModel({ id: FAKE_ID, note: 'Test note' });
      expect(r.status).toBe(true);
      expect(r.message).toBe(SUCCESS_MESSAGES.PAYMENT_NOTE_UPDATED);
      expect(col.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ _id: expect.anything() }),
        expect.objectContaining({ $set: { payment_note: 'Test note' } })
      );
    });
    test('returns error on exception', async () => {
      modelMock.getCollection = jest.fn().mockRejectedValue(new Error('fail'));
      const r = await repo.registerPaymentNoteModel({ id: FAKE_ID, note: 'Test' });
      expect(r.status).toBe(false);
    });
  });

  describe('registerSaleDetailsPage', () => {
    test.each([
      ['JPY', 0, 10, 9, -1],
      ['INR', 2, 10.05, 10, -0.05],
      ['KWD', 3, 10.005, 10, -0.005],
    ])(
      'reports %s at its saved precision',
      async (currencyCode, currencyDigits, expected, counted, difference) => {
        col.findOne.mockResolvedValue({
          currencyCode,
          currencyDigits,
          opening_float: expected,
          countedAmount: [{ paymenttype: 'Cash', value: counted }],
        });
        const result = await repo.registerSaleDetailsPage({ id: FAKE_ID }, {});
        expect(result.reconciliation.digits).toBe(currencyDigits);
        expect(result.paymentTally['cash-difference-amount']).toBe(difference);
      }
    );

    test('returns paginated sales', async () => {
      const reg = {
        _id: FAKE_ID,
        register_name: 'Reg1',
        register_sales: [
          { sale_no: 'S001', register_amount: 100, register_paymentmode: 'Cash', date: new Date() },
        ],
        register_opendate: new Date(),
        register_closedate: null,
        current_user: 'Admin',
        branch_name: 'Main',
        register_status: 'Opened',
      };
      col.findOne.mockResolvedValue(reg);
      modelMock.getCollection = jest.fn().mockResolvedValue(col);
      const r = await repo.registerSaleDetailsPage({ id: FAKE_ID }, {});
      expect(r.status).toBe(true);
      expect(r.list).toHaveLength(1);
      expect(r.details.register_name).toBe('Reg1');
    });
    test('returns error for invalid id', async () => {
      ObjectId.isValid.mockReturnValueOnce(false);
      const r = await repo.registerSaleDetailsPage({ id: 'bad' }, {});
      expect(r.status).toBe(false);
      expect(r.message).toBe(ERROR_MESSAGES.INVALID_REGISTER_ID);
    });
    test('returns not found', async () => {
      col.findOne.mockResolvedValue(null);
      modelMock.getCollection = jest.fn().mockResolvedValue(col);
      const r = await repo.registerSaleDetailsPage({ id: FAKE_ID }, {});
      expect(r.status).toBe(false);
      expect(r.message).toBe(ERROR_MESSAGES.REGISTER_NOT_FOUND);
    });
    test('returns error on exception', async () => {
      modelMock.getCollection = jest.fn().mockRejectedValue(new Error('fail'));
      const r = await repo.registerSaleDetailsPage({ id: FAKE_ID }, {});
      expect(r.status).toBe(false);
    });
  });

  describe('getRegisterReportDetailsPage', () => {
    test('returns report details', async () => {
      col.aggregate.mockImplementation(() =>
        mkAgg([
          {
            _id: { register_id: FAKE_ID, register_paymentmode: 'Cash' },
            register_amount: 100,
            register_return_total: 0,
            count: 1,
          },
        ])
      );
      modelMock.getCollection = jest.fn().mockResolvedValue(col);
      const r = await repo.getRegisterReportDetailsPage({
        starting_date: '2026-01-01',
        ending_date: '2026-12-31',
        register_id: FAKE_ID,
      });
      expect(r.status).toBe(true);
      expect(r.data.sale_details).toBeDefined();
    });
    test('returns error on exception', async () => {
      modelMock.getCollection = jest.fn().mockRejectedValue(new Error('fail'));
      const r = await repo.getRegisterReportDetailsPage({
        starting_date: '2026-01-01',
        ending_date: '2026-12-31',
        register_id: FAKE_ID,
      });
      expect(r.status).toBe(false);
    });
  });

  describe('registerDenomsubmitModel', () => {
    test('submits denomination', async () => {
      col.updateOne.mockResolvedValue({ matchedCount: 1 });
      modelMock.getCollection = jest.fn().mockResolvedValue(col);
      const r = await repo.registerDenomsubmitModel({
        register_id: FAKE_ID,
        denomination_values: [100, 200],
      });
      expect(r.status).toBe(true);
      expect(r.message).toBe('Saved');
      expect(col.updateOne).toHaveBeenCalledTimes(1);
      expect(r.data.cashfield[0]).toEqual([100]);
      expect(r.data.cashfield[1]).toEqual([200]);
    });
    test('returns error on exception', async () => {
      modelMock.getCollection = jest.fn().mockRejectedValue(new Error('fail'));
      const r = await repo.registerDenomsubmitModel({ register_id: FAKE_ID });
      expect(r.status).toBe(false);
    });
  });

  describe('editCashDenominationModel', () => {
    test('returns denomination data', async () => {
      col.aggregate.mockReturnValue(
        mkAgg([{ cashDenomDetail: { remove_id: FAKE_ID, 0: [{ value: 100 }] } }])
      );
      modelMock.getCollection = jest.fn().mockResolvedValue(col);
      const r = await repo.editCashDenominationModel(FAKE_ID);
      expect(r.status).toBe(true);
      expect(r.data.cashfield).toBeDefined();
    });
    test('returns empty when none', async () => {
      col.aggregate.mockReturnValue(mkAgg([]));
      modelMock.getCollection = jest.fn().mockResolvedValue(col);
      const r = await repo.editCashDenominationModel(FAKE_ID);
      expect(r.status).toBe(true);
      expect(r.data).toEqual({});
    });
    test('returns error on exception', async () => {
      modelMock.getCollection = jest.fn().mockRejectedValue(new Error('fail'));
      const r = await repo.editCashDenominationModel(FAKE_ID);
      expect(r.status).toBe(false);
    });
  });

  describe('deleteCashDenominationModel', () => {
    test('deletes denomination', async () => {
      modelMock.getCollection = jest.fn().mockResolvedValue(col);
      const r = await repo.deleteCashDenominationModel({ register_id: FAKE_ID });
      expect(r.status).toBe(true);
      expect(r.message).toBe(SUCCESS_MESSAGES.DELETE_SUCCESS);
    });
    test('returns error for invalid id', async () => {
      ObjectId.isValid.mockReturnValueOnce(false);
      const r = await repo.deleteCashDenominationModel({ register_id: 'bad' });
      expect(r.status).toBe(false);
      expect(r.message).toBe(ERROR_MESSAGES.INVALID_REGISTER_ID);
    });
    test('returns error on exception', async () => {
      modelMock.getCollection = jest.fn().mockRejectedValue(new Error('fail'));
      const r = await repo.deleteCashDenominationModel({ register_id: FAKE_ID });
      expect(r.status).toBe(false);
    });
  });

  describe('addSaleRegisterEntry', () => {
    test('pushes sale entry', async () => {
      modelMock.getCollection = jest.fn().mockResolvedValue(col);
      const r = await repo.addSaleRegisterEntry({
        registerId: FAKE_ID,
        licenseId: FAKE_LICENSE,
        registerData: { sale_id: FAKE_ID },
      });
      expect(r.status).toBe(true);
      expect(r.message).toBe(SUCCESS_MESSAGES.CHANGES_RETRIEVED);
      expect(col.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ _id: expect.anything(), license: FAKE_LICENSE }),
        expect.objectContaining({ $push: expect.any(Object) })
      );
    });
    test('returns error on exception', async () => {
      modelMock.getCollection = jest.fn().mockRejectedValue(new Error('fail'));
      const r = await repo.addSaleRegisterEntry({
        registerId: FAKE_ID,
        licenseId: FAKE_LICENSE,
        registerData: {},
      });
      expect(r.status).toBe(false);
    });
  });

  describe('updateSaleRegisterEntry', () => {
    test('updates sale entry', async () => {
      modelMock.getCollection = jest.fn().mockResolvedValue(col);
      const r = await repo.updateSaleRegisterEntry({
        saleId: FAKE_ID,
        licenseId: FAKE_LICENSE,
        registerData: {
          date: new Date(),
          register_amount: 100,
          register_discount: 0,
          register_tax: 0,
          register_paymentmode: 'Cash',
          multi_payment: [],
        },
      });
      expect(r.status).toBe(true);
      expect(r.message).toBe(SUCCESS_MESSAGES.CHANGES_RETRIEVED);
      expect(col.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({
          register_status: 'Opened',
          register_sales: {
            $elemMatch: {
              $or: [
                { sales_id: { $in: [expect.anything(), String(FAKE_ID)] } },
                { sale_id: { $in: [expect.anything(), String(FAKE_ID)] } },
              ],
            },
          },
          license: FAKE_LICENSE,
        }),
        expect.objectContaining({ $set: expect.any(Object) })
      );
    });
    test('returns error on exception', async () => {
      modelMock.getCollection = jest.fn().mockRejectedValue(new Error('fail'));
      const r = await repo.updateSaleRegisterEntry({
        saleId: FAKE_ID,
        licenseId: FAKE_LICENSE,
        registerData: {},
      });
      expect(r.status).toBe(false);
    });
  });

  /*
   * The session lock protects a register from OTHER USERS, never from its own
   * holder: web device ids derive from ip+user-agent, so the same person on a
   * new browser or network looked like "another device" and was locked out of
   * their own session (field report: single-user shop, Resume refused).
   */
  describe('registeraddInsert session lock', () => {
    const openSession = (owner) => ({
      _id: FAKE_ID,
      register_id: FAKE_REG,
      register_status: REGISTER_STATUS.OPENED,
      current_user_id: owner,
      current_user: 'Priya',
      lock_device_id: 'device-A',
      lock_acquired_at: new Date('2026-08-18T00:00:00Z'),
    });

    test('losing a legacy lock race refuses the sale', async () => {
      col.findOne.mockResolvedValue({ ...openSession(FAKE_USER), lock_device_id: null });
      col.updateOne.mockResolvedValue({ matchedCount: 0 });
      expect((await repo.validateSessionOwner(FAKE_ID, FAKE_USER, 'device-B')).status).toBe(false);
    });

    test('a close during resume cannot return a closed session', async () => {
      col.findOne.mockResolvedValue(openSession(FAKE_USER));
      col.updateOne.mockResolvedValue({ matchedCount: 0 });
      expect((await repo.registeraddInsert({ register_Id: FAKE_REG })).statusCode).toBe(409);
    });

    test('a stale resume cannot open a replacement or take over a newer shift', async () => {
      for (const row of [null, openSession(FAKE_USER)]) {
        col.findOne.mockResolvedValue(row);
        const result = await repo.registeraddInsert({
          register_Id: FAKE_REG,
          resume_session_id: FAKE_REG,
        });
        expect(result.statusCode).toBe(409);
      }
      expect(col.insertOne).not.toHaveBeenCalled();
      expect(col.updateOne).not.toHaveBeenCalled();
    });

    test('duplicate sessions preventing index creation block unprotected inserts', async () => {
      col.createIndex.mockRejectedValue({ code: 11000 });
      expect((await repo.registeraddInsert({ register_Id: FAKE_REG })).statusCode).toBe(409);
      expect(col.insertOne).not.toHaveBeenCalled();
    });

    test('the current device can save without changing the session', async () => {
      col.findOne.mockResolvedValue(openSession(FAKE_USER));
      const result = await repo.validateSessionOwner(FAKE_ID, FAKE_USER, 'device-A');
      expect(result.status).toBe(true);
      expect(col.updateOne).not.toHaveBeenCalled();
    });

    test('a decision preview checks a legacy register without acquiring its device lock', async () => {
      const session = openSession(FAKE_USER);
      delete session.lock_device_id;
      col.findOne.mockResolvedValue(session);
      const result = await repo.validateSessionOwner(FAKE_ID, FAKE_USER, 'device-A', {
        acquire: false,
      });
      expect(result.status).toBe(true);
      expect(col.updateOne).not.toHaveBeenCalled();
      await repo.validateSessionOwner(FAKE_ID, FAKE_USER, 'device-A');
      expect(col.updateOne).toHaveBeenCalledTimes(1);
    });

    test('a stale device cannot save and is told how to resume', async () => {
      col.findOne.mockResolvedValue(openSession(FAKE_USER));
      const result = await repo.validateSessionOwner(FAKE_ID, FAKE_USER, 'device-B');
      expect(result.status).toBe(false);
      expect(result.message).toContain('Open Cash Register and choose Resume');
      expect(col.updateOne).not.toHaveBeenCalled();
    });

    test('another cashier cannot save even with the same device ID', async () => {
      col.findOne.mockResolvedValue(openSession('64f9a1c2e3b4d5e6f7000099'));
      const result = await repo.validateSessionOwner(FAKE_ID, FAKE_USER, 'device-A');
      expect(result.status).toBe(false);
      expect(result.message).toContain('opened by Priya');
      expect(col.updateOne).not.toHaveBeenCalled();
    });

    test('same user on a DIFFERENT device resumes, and the lock transfers', async () => {
      col.findOne.mockResolvedValue(openSession(FAKE_USER));
      const r = await repo.registeraddInsert({
        register_Id: FAKE_REG,
        register_name: 'test 1',
        opening_float: '200',
        lock_device_id: 'device-B',
      });
      expect(r.status).toBe(true);
      expect(String(r.data)).toBe(FAKE_ID);
      expect(col.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ register_status: REGISTER_STATUS.OPENED }),
        expect.objectContaining({
          $set: expect.objectContaining({ lock_device_id: 'device-B' }),
        })
      );
      expect(col.insertOne).not.toHaveBeenCalled();
    });

    test('explicit resume keeps the cash session and float; only the resumed device can save', async () => {
      const session = { ...openSession(FAKE_USER), opening_float: 200 };
      col.findOne.mockImplementation(async () => session);
      col.updateOne.mockImplementation(async (_filter, update) => {
        Object.assign(session, update.$set);
        return { matchedCount: 1, modifiedCount: 1 };
      });
      const resumed = await repo.registeraddInsert({
        register_Id: FAKE_REG,
        register_name: 'Main',
        opening_float: '0',
        lock_device_id: 'device-B',
      });
      expect(resumed.status).toBe(true);
      expect(resumed.data).toBe(FAKE_ID);
      expect(session.opening_float).toBe(200);
      expect((await repo.validateSessionOwner(FAKE_ID, FAKE_USER, 'device-B')).status).toBe(true);
      expect((await repo.validateSessionOwner(FAKE_ID, FAKE_USER, 'device-A')).status).toBe(false);
      expect(col.insertOne).not.toHaveBeenCalled();
    });

    test('a DIFFERENT user is refused with the holder named', async () => {
      col.findOne.mockResolvedValue(openSession('64f9a1c2e3b4d5e6f7000099'));
      const r = await repo.registeraddInsert({
        register_Id: FAKE_REG,
        register_name: 'test 1',
        opening_float: '0',
        lock_device_id: 'device-B',
      });
      expect(r.status).toBe(false);
      expect(r.statusCode).toBe(409);
      expect(r.message).toContain('opened by Priya');
      expect(col.updateOne).not.toHaveBeenCalled();
    });
  });
});
