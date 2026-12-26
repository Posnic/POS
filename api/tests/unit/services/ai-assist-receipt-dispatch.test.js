'use strict';

const { ObjectId } = require('mongodb');
jest.mock('../../../src/models/base.model', () => ({ getDb: jest.fn() }));
jest.mock('../../../src/services/ask-posnic-platform.service', () => ({
  getPreferences: jest.fn(),
  capabilityAllowed: (prefs) => prefs.actions,
}));
jest.mock('../../../src/services/ai-assist-operator', () => ({
  allowed: (user, module, grant) => user.access[module]?.[grant] === true,
}));
jest.mock('../../../src/services/ai-assist-access', () => ({
  requireMode: jest.fn(),
  get: jest.fn(),
}));
jest.mock('../../../src/services/ai-assist-verified-read', () => ({ begin: jest.fn() }));
jest.mock('../../../src/services/till-receipt-queue', () => ({ enqueue: jest.fn() }));
jest.mock('../../../src/services/ask-posnic-retention.service', () => ({}));

const Base = require('../../../src/models/base.model');
const platform = require('../../../src/services/ask-posnic-platform.service');
const access = require('../../../src/services/ai-assist-access');
const verified = require('../../../src/services/ai-assist-verified-read');
const mobile = require('../../../src/services/mobile-pos');
const queue = require('../../../src/services/till-receipt-queue');
const receipts = require('../../../src/services/ai-assist-receipts');

let req, res, sales, jobs, shifts, sale, login, prefs;
beforeEach(() => {
  jest.resetAllMocks();
  const licenseId = new ObjectId(),
    branchId = new ObjectId();
  login = new Date(Date.now() - 60000);
  sale = {
    _id: new ObjectId(),
    sales_id: 'REG-501',
    payment_status: 'Paid',
    payment_mode: 'Cash',
    sale_process: 'Add',
    sales_total: 70,
    items_total: 70,
    items: [],
  };
  req = {
    params: { id: String(sale._id), requestId: String(new ObjectId()) },
    user: {
      _id: new ObjectId(),
      access: { sales: { session_filter: true, read: true }, pos: { reprint_receipt: true } },
    },
    tenantContext: { licenseId, branchId },
    handsetDevice: 'register-A',
    assistAccess: { cloud: true },
    body: { confirmed: true },
  };
  res = { status: jest.fn().mockReturnThis(), json: jest.fn(), sendStatus: jest.fn() };
  prefs = { actions: true, allowed_actions: ['sale_checkout'] };
  platform.getPreferences.mockResolvedValue(prefs);
  access.requireMode.mockResolvedValue('ask');
  access.get.mockResolvedValue('ask');
  verified.begin.mockReturnValue(jest.fn().mockResolvedValue(undefined));
  shifts = jest.fn().mockResolvedValue({ login_time: login });
  jobs = jest.fn().mockResolvedValue({ status: 'queued' });
  sales = jest.fn().mockResolvedValue(sale);
  Base.getDb.mockResolvedValue({
    collection: (name) => ({ findOne: { sales, printjobs: jobs, user_sessions: shifts }[name] }),
  });
  jest.spyOn(mobile, 'context').mockResolvedValue({ branchId, branch: {} });
  queue.enqueue.mockResolvedValue({ status: 'queued' });
});
afterEach(() => jest.restoreAllMocks());

test.each(['dispatch', 'printStatus'])(
  '%s requires both current grants and shop approval',
  async (method) => {
    for (const [target, key] of [
      [req.user.access.sales, 'read'],
      [req.user.access.pos, 'reprint_receipt'],
      [prefs, 'actions'],
    ]) {
      target[key] = false;
      await expect(receipts[method](req, res)).rejects.toMatchObject({ statusCode: 403 });
      target[key] = true;
    }
    prefs.allowed_actions = [];
    await expect(receipts[method](req, res)).rejects.toMatchObject({ statusCode: 403 });
    expect(Base.getDb).not.toHaveBeenCalled();
  }
);

test.each([null, {}, { login_time: 'invalid' }, { login_time: new Date(Date.now() + 86400000) }])(
  'status rejects an unavailable current shift %p',
  async (shift) => {
    shifts.mockResolvedValue(shift);
    await expect(receipts.printStatus(req, res)).rejects.toMatchObject({ statusCode: 403 });
    expect(sales).not.toHaveBeenCalled();
  }
);

test.each([null, { login_time: new Date(100) }])(
  'status withholds a loaded job after shift turnover %p',
  async (next) => {
    shifts.mockResolvedValueOnce({ login_time: login }).mockResolvedValueOnce(next);
    await expect(receipts.printStatus(req, res)).rejects.toMatchObject({ statusCode: 403 });
    expect(jobs).toHaveBeenCalledTimes(1);
    expect(res.json).not.toHaveBeenCalled();
  }
);

test('status reads only the outlet sale and the paired job, never the receipt payload', async () => {
  req.sessionID = 'training-till';
  await receipts.printStatus(req, res);
  const { branchId, licenseId } = req.tenantContext;
  expect(sales.mock.calls[0][0]).toMatchObject({
    _id: sale._id,
    branch_id: branchId,
    license: licenseId,
    date: { $gte: login },
  });
  expect(shifts.mock.calls[0][0]).toEqual({
    license: licenseId,
    branch_id: branchId,
    user_id: req.user._id,
    session_id: 'training-till',
    is_active: true,
    logout_time: null,
  });
  expect(jobs).toHaveBeenCalledWith(
    { _id: expect.any(ObjectId), branch_id: branchId },
    { projection: { status: 1 } }
  );
  expect(res.json).toHaveBeenCalledWith({
    type: 'success',
    data: { id: req.params.id, status: 'queued' },
  });
  const first = String(jobs.mock.calls[0][0]._id);
  req.handsetDevice = 'register-B';
  await receipts.printStatus(req, res);
  expect(String(jobs.mock.calls[1][0]._id)).not.toBe(first);
});

test.each(['dispatch', 'printStatus'])(
  '%s hides missing sales without loading a job',
  async (method) => {
    sales.mockResolvedValue(null);
    await receipts[method](req, res);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(jobs).not.toHaveBeenCalled();
    expect(queue.enqueue).not.toHaveBeenCalled();
  }
);

test.each([
  ['ask', 'auto', true],
  ['auto', 'ask', true],
  ['auto', 'auto', false],
])('approval stays conservative from %s to %s', async (initial, current, confirmationRequired) => {
  req.body.confirmed = false;
  access.get.mockResolvedValue(initial);
  access.requireMode.mockResolvedValueOnce(initial).mockResolvedValueOnce(current);
  await receipts.dispatch(req, res);
  expect(res.json).toHaveBeenCalledWith({
    type: 'success',
    data: { id: req.params.id, confirmationRequired },
  });
});

test('dispatch stops if the shift closes while the final approval mode loads', async () => {
  req.body = { destination: 'till', confirmed: true, requestId: req.params.requestId };
  access.requireMode.mockResolvedValueOnce('ask').mockImplementationOnce(async () => {
    shifts.mockResolvedValue(null);
    return 'ask';
  });
  await expect(receipts.dispatch(req, res)).rejects.toMatchObject({ statusCode: 403 });
  expect(queue.enqueue).not.toHaveBeenCalled();
});

test.each(['printStatus', 'dispatch'])(
  '%s withholds a withdrawn sale after loading till data',
  async (method) => {
    req.body = { destination: 'till', confirmed: true, requestId: req.params.requestId };
    sales.mockResolvedValueOnce(sale).mockResolvedValueOnce(null);
    await receipts[method](req, res);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(sales.mock.calls[1]).toEqual(sales.mock.calls[0]);
    expect(queue.enqueue).not.toHaveBeenCalled();
    expect(res.json.mock.calls[0][0].data).toBeUndefined();
  }
);

test('a payment correction during approval requires a fresh print review', async () => {
  req.body = { destination: 'till', confirmed: true, requestId: req.params.requestId };
  sales.mockResolvedValueOnce(sale).mockResolvedValueOnce({ ...sale, payment_mode: 'Card' });
  await receipts.dispatch(req, res);
  expect(res.status).toHaveBeenCalledWith(409);
  expect(queue.enqueue).not.toHaveBeenCalled();
});

test('a confirmed paired cash receipt uses the same job for retries and status', async () => {
  req.body = { destination: 'till', confirmed: true, requestId: req.params.requestId };
  await receipts.dispatch(req, res);
  await receipts.dispatch(req, res);
  await receipts.printStatus(req, res);
  const [[, , payload, first], [, , , second]] = queue.enqueue.mock.calls;
  expect(payload).toMatchObject({
    title: 'RECEIPT',
    billNo: sale.sales_id,
    total: 70,
    payments: [{ label: 'Cash', amount: 70 }],
  });
  expect(String(second)).toBe(String(first));
  expect(jobs.mock.calls[0][0]._id).toEqual(first);
  expect(res.json.mock.calls[0][0].data).toEqual({
    id: req.params.id,
    jobId: String(first),
    status: 'queued',
    confirmationRequired: false,
  });
});

test.each(['dispatch', 'printStatus'])(
  '%s refuses a missing handset before reading the sale',
  async (method) => {
    req.body = { destination: 'till', confirmed: true, requestId: req.params.requestId };
    delete req.handsetDevice;
    await receipts[method](req, res);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(sales).not.toHaveBeenCalled();
    expect(queue.enqueue).not.toHaveBeenCalled();
  }
);

test('an unpaired status reference cannot be used to identify a receipt', async () => {
  req.params.requestId = 'incomplete';
  await receipts.printStatus(req, res);
  expect(res.status).toHaveBeenCalledWith(400);
  expect(Base.getDb).not.toHaveBeenCalled();
});

test('a missing job returns no sale data', async () => {
  jobs.mockResolvedValue(null);
  await receipts.printStatus(req, res);
  expect(res.status).toHaveBeenCalledWith(404);
  expect(res.json.mock.calls[0][0].data).toBeUndefined();
});

test('status without a browser session excludes other tills on the account', async () => {
  await receipts.printStatus(req, res);
  expect(shifts.mock.calls[0][0].session_id).toEqual({ $exists: false });
});
