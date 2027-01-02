jest.mock('../../../src/models/base.model', () => class {});
jest.mock('../../../src/services/messaging.service', () => jest.fn());
jest.mock('../../../src/services/ask-posnic-schedule.service', () => ({
  COLLECTION: 'ask_posnic_schedules',
  list: jest.fn(),
  save: jest.fn(),
}));
jest.mock('../../../src/services/ask-posnic-runner.service', () => ({
  buildReport: jest.fn(),
  authorize: jest.fn().mockResolvedValue(undefined),
  deliver: jest.fn(),
}));
const schedules = require('../../../src/services/ask-posnic-schedule.service');
const controller = require('../../../src/controllers/messaging.controller');
const req = () => ({
  user: { _id: 'owner', license: 'shop', usertype: 'super_admin', branch_id: 'branch' },
  body: {
    channel: 'email',
    destination: 'owner@example.com',
    timezone: 'Asia/Kolkata',
    frequency: 'monthly',
    report: 'sales',
    revision: new Date(100).toISOString(),
  },
});
beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(controller, 'success').mockImplementation((res, data) => data);
  jest
    .spyOn(controller, 'error')
    .mockImplementation((res, message, status) => ({ message, status }));
});
afterEach(() => jest.restoreAllMocks());
test('new report is off unless explicitly enabled and scope comes from authenticated user', async () => {
  const request = req();
  request.body.source = 'other';
  request.body.license = 'other';
  schedules.save.mockResolvedValue({});
  await controller.saveReportSchedule(request, {});
  expect(schedules.save).toHaveBeenCalledWith(
    { branchId: 'branch', licenseId: 'shop', userId: 'owner', source: 'messaging' },
    expect.objectContaining({ enabled: false })
  );
});
test('cashier cannot create report deliveries', async () => {
  const request = req();
  request.user.usertype = 'cashier';
  expect((await controller.saveReportSchedule(request, {})).status).toBe(403);
  expect(schedules.save).not.toHaveBeenCalled();
});
test('other outlet or non-messaging schedule cannot be edited', async () => {
  const request = req();
  request.body.id = 'some-id';
  schedules.list.mockResolvedValue([{ _id: 'some-id', source: 'ask_posnic' }]);
  expect((await controller.saveReportSchedule(request, {})).status).toBe(404);
  expect(schedules.save).not.toHaveBeenCalled();
});
test('invalid channel and time zone are rejected before writing', async () => {
  const request = req();
  request.body.channel = 'unknown';
  expect((await controller.saveReportSchedule(request, {})).status).toBe(400);
  request.body.channel = 'email';
  request.body.timezone = 'not-a-zone';
  expect((await controller.saveReportSchedule(request, {})).status).toBe(400);
  expect(schedules.save).not.toHaveBeenCalled();
});
test('report test checks scope and does not enable or save a schedule', async () => {
  const request = req();
  request.params = { id: 'test' };
  const saved = {
    _id: 'test',
    user_id: 'owner',
    report: 'sales',
    source: 'messaging',
    channel: 'email',
    enabled: false,
    destination: 'owner@example.com',
    updated_at: new Date(100),
  };
  schedules.list.mockResolvedValue([saved]);
  const findOne = jest.fn().mockResolvedValue({ ...saved, updated_at: new Date(100) });
  const collection = jest.fn(() => ({ findOne }));
  require('../../../src/models/base.model').getDb = jest.fn().mockResolvedValue({ collection });
  const runner = require('../../../src/services/ask-posnic-runner.service');
  runner.buildReport.mockResolvedValue({ answer: 'Sales summary' });
  runner.deliver.mockResolvedValue({ status: 'sent' });
  await controller.testReport(request, {});
  expect(runner.authorize).toHaveBeenCalledTimes(1);
  expect(collection).toHaveBeenCalledWith('ask_posnic_schedules');
  expect(findOne).toHaveBeenCalledWith(
    { _id: 'test', license: 'shop', branch_id: 'branch', source: 'messaging' },
    expect.any(Object)
  );
  expect(findOne.mock.invocationCallOrder[0]).toBeGreaterThan(
    runner.authorize.mock.invocationCallOrder[0]
  );
  expect(findOne.mock.invocationCallOrder[0]).toBeLessThan(
    runner.deliver.mock.invocationCallOrder[0]
  );
  expect(runner.authorize.mock.invocationCallOrder[0]).toBeLessThan(
    runner.deliver.mock.invocationCallOrder[0]
  );
  expect(runner.deliver).toHaveBeenCalledWith(
    expect.objectContaining({ test: true, enabled: false }),
    expect.objectContaining({ answer: expect.stringContaining('POSNIC TEST') })
  );
  expect(schedules.save).not.toHaveBeenCalled();
  schedules.list.mockResolvedValue([]);
  expect((await controller.testReport(request, {})).status).toBe(404);
});

test('SMS report configuration remains off until explicitly enabled', async () => {
  const request = req();
  request.body.channel = 'sms';
  request.body.destination = '+919494111161';
  schedules.save.mockResolvedValue({});
  await controller.saveReportSchedule(request, {});
  expect(schedules.save).toHaveBeenCalledWith(
    expect.objectContaining({ branchId: 'branch', licenseId: 'shop' }),
    expect.objectContaining({ channel: 'sms', enabled: false })
  );
});

test.each([
  ['missing version', { revision: undefined }],
  ['old version', { revision: new Date(99).toISOString() }],
  ['different recipient', { destination: 'other@example.com' }],
  ['different report', { report: 'profit' }],
  ['different channel', { channel: 'sms' }],
])('test rejects a stale screen before preparation: %s', async (_, change) => {
  const request = req();
  request.params = { id: 'shown' };
  Object.assign(request.body, change);
  schedules.list.mockResolvedValue([
    {
      _id: 'shown',
      user_id: 'owner',
      source: 'messaging',
      channel: 'email',
      report: 'sales',
      destination: 'owner@example.com',
      updated_at: new Date(100),
    },
  ]);
  const runner = require('../../../src/services/ask-posnic-runner.service');
  expect((await controller.testReport(request, {})).status).toBe(409);
  expect(runner.buildReport).not.toHaveBeenCalled();
  expect(runner.deliver).not.toHaveBeenCalled();
});

test.each(['creator', 'requester'])(
  'delivery stops when %s loses access after preparation',
  async (denied) => {
    const request = req();
    request.params = { id: 'monthly' };
    const row = {
      _id: 'monthly',
      user_id: 'creator',
      updated_at: new Date(100),
      destination: 'owner@example.com',
      report: 'sales',
      source: 'messaging',
      channel: 'email',
    };
    schedules.list.mockResolvedValue([row]);
    require('../../../src/models/base.model').getDb = jest.fn().mockResolvedValue({});
    const runner = require('../../../src/services/ask-posnic-runner.service');
    runner.buildReport.mockResolvedValue({ answer: 'Prepared' });
    if (denied === 'requester') runner.authorize.mockResolvedValueOnce(undefined);
    runner.authorize.mockRejectedValueOnce(Object.assign(new Error('Revoked'), { status: 403 }));
    expect((await controller.testReport(request, {})).status).toBe(403);
    expect(runner.authorize.mock.calls.map(([, job]) => job.user_id)).toEqual(
      denied === 'creator' ? ['creator'] : ['creator', request.user._id]
    );
    expect(runner.deliver).not.toHaveBeenCalled();
    expect(schedules.save).not.toHaveBeenCalled();
  }
);

test.each([
  ['deleted', null],
  ['recipient', { destination: 'changed@example.com' }],
  ['channel', { channel: 'sms' }],
  ['report', { report: 'profit' }],
  ['owner', { user_id: 'another' }],
  ['revision', { updated_at: new Date(200) }],
  ['missing revision', { updated_at: undefined }],
  ['enabled', { enabled: true }],
])('a %s change during report preparation cancels the test delivery', async (_, change) => {
  const request = req();
  request.params = { id: 'test' };
  const row = {
    _id: 'test',
    source: 'messaging',
    user_id: 'owner',
    report: 'sales',
    channel: 'email',
    destination: 'owner@example.com',
    enabled: false,
    updated_at: new Date(100),
  };
  schedules.list.mockResolvedValue([row]);
  const findOne = jest.fn().mockResolvedValue(change && { ...row, ...change });
  require('../../../src/models/base.model').getDb = jest.fn().mockResolvedValue({
    collection: () => ({ findOne }),
  });
  const runner = require('../../../src/services/ask-posnic-runner.service');
  runner.buildReport.mockResolvedValue({ answer: 'Prepared' });
  expect((await controller.testReport(request, {})).status).toBe(409);
  expect(runner.deliver).not.toHaveBeenCalled();
  expect(schedules.save).not.toHaveBeenCalled();
});
